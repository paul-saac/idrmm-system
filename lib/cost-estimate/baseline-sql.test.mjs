import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,sep,basename} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:net';
import {runInNewContext} from 'node:vm';
import pg from 'pg';
const bin=process.env.IDRMM_TEST_PG_BIN??'C:\\Program Files\\PostgreSQL\\18\\bin';
const migration=name=>readFileSync(new URL(`../../supabase/migrations/${name}.sql`,import.meta.url),'utf8');

test('schedule baselines preserve schedule versions, enforce access and never overwrite actuals', {skip:!existsSync(join(bin,'initdb.exe')),timeout:60000},async()=>{
 const temporary=mkdtempSync(join(tmpdir(),'idrmm-baseline-sql-')),data=join(temporary,'data');
 const probe=createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r));
 const run=(exe,args)=>execFileSync(join(bin,exe),args,{encoding:'utf8',windowsHide:true,timeout:20000,stdio:exe==='pg_ctl.exe'?'ignore':'pipe'});
 let client,other,started=false;
 try{
  run('initdb.exe',['-D',data,'-U','postgres','-A','trust','--no-locale','--encoding=UTF8']);
  run('pg_ctl.exe',['-D',data,'-l',join(temporary,'server.log'),'-o',`-h 127.0.0.1 -p ${port} -F`,'-w','-t','10','start']);started=true;
  const config={host:'127.0.0.1',port,user:'postgres',database:'postgres'};
  client=new pg.Client(config);await client.connect();
  // Reuse the existing full history fixture, running it on this disposable local
  // PostgreSQL server. This test never reads or modifies Supabase project data.
  const sourceURL=new URL('./nesting.test.mjs',import.meta.url);
  const source=readFileSync(sourceURL,'utf8').match(/async function fixture\(\) \{[\s\S]*?\n\}/)[0].replaceAll('import.meta.url',JSON.stringify(sourceURL.href));
  const binding={};class Adapter{exec(sql){return client.query(sql);}query(sql,args){return client.query(sql,args);}}
  runInNewContext(source+';exports.fixture=fixture;',{exports:binding,PGlite:Adapter,readFileSync,URL});await binding.fixture();
  await client.query(`create table profiles(id uuid primary key,first_name text,last_name text);
    insert into profiles values(auth.uid(),'Test','Foreman');
    alter table projects add working_days integer[] default '{1,2,3,4,5}',add holidays date[] default '{}';
    update estimate_categories set planned_start_date='2026-11-02',planned_end_date='2026-11-05';
    update estimate_tasks set planned_start_date='2026-11-02',planned_end_date='2026-11-03';`);
  await client.query(migration('0123_multiple_task_dependencies'));
  await client.query("insert into estimate_dependencies(project_id,predecessor_task_id,successor_task_id) values(1,1,2)");
  await client.query(migration('0156_schedule_baselines'));
  await client.query('grant usage on schema public,auth to authenticated; set role authenticated');
  const capture=(name='Initial plan',reason='Approved initial schedule',id=1)=>client.query('select save_schedule_baseline($1,$2,$3) value',[id,name,reason]);
  await assert.rejects(capture('', 'Reason'),/name and reason/);
  await assert.rejects(capture('Plan','Reason',2),/cannot save/);
  await client.query("set test.active='no'"); await assert.rejects(capture(),/cannot save/);
  await client.query("set test.active='yes';set test.maintenance='on'");await assert.rejects(capture(),/paused/);
  await client.query("set test.maintenance='off'");
  const first=(await capture()).rows[0].value;
  assert.equal(first.creator_name,'Test Foreman');assert.equal(first.snapshot.schemaVersion,1);
  assert.equal(first.snapshot.links.length,1);assert.ok(first.snapshot.rows.length>0);
  assert.deepEqual(first.snapshot.workingDays,[1,2,3,4,5]);
  assert.ok(!JSON.stringify(first.snapshot).includes('labor_cost'));
  await assert.rejects(client.query("update schedule_baselines set name='Overwrite'"),/permission denied/);
  await assert.rejects(client.query('delete from schedule_baselines'),/permission denied/);
  await client.query('reset role');
  await client.query("update estimate_tasks set planned_end_date='2026-11-10' where id=1");
  await client.query('set role authenticated');
  await capture('Revised plan','Access restriction');
  let list=(await client.query('select list_schedule_baselines(1) value')).rows[0].value;
  assert.equal(list.length,2);assert.equal(list[0].name,'Revised plan');
  assert.deepEqual(list[1].snapshot,first.snapshot,'later edits cannot overwrite a saved baseline');
  assert.deepEqual((await client.query('select list_schedule_baselines(2) value')).rows[0].value,[]);
  await client.query("set test.active='no'");await assert.rejects(client.query('select list_schedule_baselines(1)'),/cannot view/);
  await client.query("set test.active='yes';reset role");
  await client.query(migration('0157_numbered_baseline_slots'));
  await client.query('set role authenticated');
  const slotSave=(slot=0,expected=null)=>client.query('select save_schedule_baseline($1,$2,$3,$4,$5) value',[1,'Ignored custom name','Agreed revised schedule',slot,expected]);
  await assert.rejects(capture(),/permission denied/,'old API cannot bypass slots');
  await assert.rejects(slotSave(11),/Choose Baseline/);await assert.rejects(slotSave(-1),/Choose Baseline/);
  const zero=(await slotSave()).rows[0].value;
  assert.equal(zero.slot,0);assert.equal(zero.name,'Baseline');
  await assert.rejects(slotSave(0,null),/slot changed/,'stale save cannot replace a newer version');
  const replacement=(await slotSave(0,zero.id)).rows[0].value;
  assert.notEqual(replacement.id,zero.id);
  assert.equal((await slotSave(10)).rows[0].value.name,'Baseline 10');
  const versions=(await client.query('select list_schedule_baselines(1) value')).rows[0].value;
  assert.equal(versions.filter(row=>row.slot===0).length,2,'previous slot snapshots remain intact');
  assert.deepEqual(versions.find(row=>row.id===zero.id).snapshot,zero.snapshot);
  await client.query('reset role');

  await client.query(migration('0158_replace_baseline_slots'));
  await client.query('set role authenticated');
  const afterMigration=(await client.query('select list_schedule_baselines(1) value')).rows[0].value;
  assert.equal(afterMigration.filter(row=>row.slot===0).length,1);
  assert.equal(afterMigration.find(row=>row.slot===0).id,replacement.id,'migration keeps latest save');
  assert.ok(afterMigration.some(row=>row.slot===10),'other slots are preserved');
  await assert.rejects(slotSave(0,zero.id),/slot changed/);
  await client.query("set test.maintenance='on'");
  await assert.rejects(slotSave(0,replacement.id),/paused/);
  await client.query("set test.maintenance='off'");
  assert.equal((await client.query('select list_schedule_baselines(1) value')).rows[0].value.find(row=>row.slot===0).id,replacement.id,'failed save preserves previous baseline');
  await assert.rejects(client.query('select save_schedule_baseline($1,$2,$3,$4,$5)',[1,'Baseline',' ',0,replacement.id]),/notes/);
  const overwritten=(await slotSave(0,replacement.id)).rows[0].value;
  const final=(await client.query('select list_schedule_baselines(1) value')).rows[0].value;
  assert.equal(final.filter(row=>row.slot===0).length,1);
  assert.equal(final.find(row=>row.slot===0).id,overwritten.id);
  assert.equal(final.some(row=>row.id===replacement.id),false,'first save is not retained in the slot');
  assert.equal(overwritten.creator_name,'Test Foreman');
  await assert.rejects(slotSave(0,replacement.id),/slot changed/,'stale client cannot replace the new save');
  await assert.rejects(client.query('delete from schedule_baselines'),/permission denied/);
  await client.query('reset role');

  // Baseline alerts are part of the save transaction and scoped to active project stakeholders.
  await client.query(`alter table profiles add role text default 'foreman',add status text default 'active',add invitation_pending boolean default false;
    alter table projects add project_name text default 'Test project',add project_manager_id uuid,add foreman_id uuid;
    create table project_account_access(project_id bigint,profile_id uuid);
    create table notifications(id bigint generated always as identity primary key,recipient_id uuid,actor_id uuid,actor_name text,kind text,
      project_id bigint,project_name text,item_kind text,item_id bigint,item_name text,entry_date date,
      constraint notifications_kind_check check(kind in ('progress_override')),
      constraint notifications_item_kind_check check(item_kind in ('task','category')));
    insert into profiles(id,first_name,role,status,invitation_pending) values
      ('00000000-0000-0000-0000-000000000002','Admin','admin','active',false),
      ('00000000-0000-0000-0000-000000000003','PM','project_manager','active',false),
      ('00000000-0000-0000-0000-000000000004','Foreman','foreman','active',false),
      ('00000000-0000-0000-0000-000000000005','Inactive','admin','inactive',false),
      ('00000000-0000-0000-0000-000000000006','Invited','admin','active',true),
      ('00000000-0000-0000-0000-000000000007','Custom','foreman','active',false),
      ('00000000-0000-0000-0000-000000000008','Unrelated','foreman','active',false);
    update projects set project_manager_id='00000000-0000-0000-0000-000000000003',foreman_id='00000000-0000-0000-0000-000000000004' where id=1;
    insert into project_account_access values(1,'00000000-0000-0000-0000-000000000007');`);
  await client.query(migration('0161_baseline_notifications'));
  await client.query('set role authenticated');
  const noticeSave=(await slotSave(5)).rows[0].value;
  await client.query('reset role');
  const alerts=(await client.query("select * from notifications where kind='baseline_saved' order by recipient_id")).rows;
  assert.equal(alerts.length,4,'notify Admin, PM, Foreman and custom project member only');
  assert.deepEqual(alerts.map(row=>row.recipient_id.slice(-1)),['2','3','4','7']);
  assert.ok(alerts.every(row=>Number(row.item_id)===noticeSave.id && row.actor_name==='Test Foreman' && row.item_name==='Baseline 5'));
  await client.query('set role authenticated');
  await slotSave(5,noticeSave.id);
  await client.query('reset role');
  assert.equal((await client.query('select count(*)::int n from notifications')).rows[0].n,4,'replacement clears obsolete alerts');
  await client.query("alter table notifications add constraint test_notification_failure check(item_name <> 'Baseline 6')");
  await client.query('set role authenticated');
  await assert.rejects(slotSave(6),/test_notification_failure/);
  await client.query('reset role');
  assert.equal((await client.query('select count(*)::int n from schedule_baselines where slot=6')).rows[0].n,0,'notification failure never leaves a partial saved baseline');

  await client.query('alter table notifications drop constraint test_notification_failure');
  await client.query(migration('0162_clear_schedule_baseline'));
  const clearSlot=(slot,id,project=1)=>client.query('select clear_schedule_baseline($1,$2,$3)',[project,slot,id]);
  const beforeTasks=(await client.query('select to_jsonb(t) value from estimate_tasks t order by id')).rows;
  const beforeCategories=(await client.query('select to_jsonb(c) value from estimate_categories c order by id')).rows;
  await client.query('set role authenticated');
  await assert.rejects(clearSlot(11,overwritten.id),/Choose a saved baseline/);
  await assert.rejects(clearSlot(0,null),/Choose a saved baseline/);
  await assert.rejects(clearSlot(0,overwritten.id,2),/cannot clear/,'read-only project is denied');
  await client.query("set test.active='no'");await assert.rejects(clearSlot(0,overwritten.id),/cannot clear/);
  await client.query("set test.active='yes';set test.maintenance='on'");await assert.rejects(clearSlot(0,overwritten.id),/paused/);
  await client.query("set test.maintenance='off'");
  await assert.rejects(clearSlot(0,replacement.id),/slot changed/,'stale confirmation cannot remove newer baseline');
  const remaining=(await client.query('select list_schedule_baselines(1) value')).rows[0].value;
  await clearSlot(0,overwritten.id);
  const afterClear=(await client.query('select list_schedule_baselines(1) value')).rows[0].value;
  assert.deepEqual(afterClear,remaining.filter(row=>row.id!==overwritten.id),'only selected slot is removed');
  await assert.rejects(clearSlot(0,overwritten.id),/slot changed/,'repeated clear does not affect other slots');
  // Every one of the eleven slots is independently clearable and reusable.
  for(let slot=0;slot<=10;slot++){
   const existing=(await client.query('select list_schedule_baselines(1) value')).rows[0].value.find(row=>row.slot===slot);
   const record=existing??(await slotSave(slot)).rows[0].value;
   await clearSlot(slot,record.id);
   assert.equal((await client.query('select list_schedule_baselines(1) value')).rows[0].value.some(row=>row.slot===slot),false);
  }
  await slotSave(0);
  await client.query('reset role');
  assert.deepEqual((await client.query('select to_jsonb(t) value from estimate_tasks t order by id')).rows,beforeTasks,'current schedules and progress are unchanged');
  assert.deepEqual((await client.query('select to_jsonb(c) value from estimate_categories c order by id')).rows,beforeCategories);
  assert.equal((await client.query("select count(*)::int n from notifications where kind='baseline_saved'")).rows[0].n,4,'only the newly saved slot retains alerts');

  await client.query('delete from estimate_tasks where id=1');
  list=(await client.query('select list_schedule_baselines(1) value')).rows[0].value;
  assert.ok(list.find(row=>row.id===first.id).snapshot.rows.some(row=>row.key==='task:1'),'deleted task is preserved in baseline');
  await client.query(migration('0173_baseline_earned_value_reference'));
  await client.query('set role authenticated');
  const prior=(await client.query('select list_schedule_baselines(1) value')).rows[0].value;
  const evmSave=(await slotSave(1)).rows[0].value;
  assert.equal(evmSave.snapshot.schemaVersion,2);
  assert.ok(evmSave.snapshot.rows.every(row=>Number.isFinite(Number(row.plannedCost))));
  assert.ok(evmSave.snapshot.rows.every(row=>'plannedQuantity' in row && 'unit' in row));
  const afterEvm=(await client.query('select list_schedule_baselines(1) value')).rows[0].value;
  for(const old of prior) if(old.slot!==1) assert.deepEqual(afterEvm.find(b=>b.id===old.id).snapshot,old.snapshot);
  await assert.rejects(capture(),/permission denied/,'old capture API remains private');
  await client.query('reset role');
 }finally{
  if(client){await client.query('rollback').catch(()=>{});await client.end();}if(other)await other.end();
  if(started||existsSync(join(data,'postmaster.pid')))run('pg_ctl.exe',['-D',data,'-m','immediate','-w','stop']);
  const absolute=resolve(temporary);if(!absolute.startsWith(resolve(tmpdir())+sep)||!basename(absolute).startsWith('idrmm-baseline-sql-'))throw Error('Unexpected test directory');
  rmSync(absolute,{recursive:true,force:true});
 }
});
