import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,sep,basename} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:net';
import {runInNewContext} from 'node:vm';
import pg from 'pg';
import ts from 'typescript';
const bin=process.env.IDRMM_TEST_PG_BIN??'C:\\Program Files\\PostgreSQL\\18\\bin';
const compile=(name,deps={})=>{const exports={};runInNewContext(ts.transpileModule(readFileSync(new URL(name,import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports,require:name=>deps[name]});return exports;};
const dates=compile('./schedule-dates.ts'),dependencies=compile('./dependency-model.ts');
const {linkedScheduleChanges}=compile('./linked-schedules.ts',{'./schedule-dates':dates,'./dependency-model':dependencies});
const migration=name=>readFileSync(new URL(`../../supabase/migrations/${name}.sql`,import.meta.url),'utf8');

test('linked moves are atomic, concurrency guarded, permission scoped and undo as one operation', {skip:!existsSync(join(bin,'initdb.exe')),timeout:60000},async()=>{
 const temporary=mkdtempSync(join(tmpdir(),'idrmm-linked-sql-')),data=join(temporary,'data');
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
  await client.query(`create table profiles(id uuid primary key,first_name text,last_name text);insert into profiles values(auth.uid(),'Test','Foreman');
    alter table projects add working_days integer[] default '{1,2,3,4,5}',add holidays date[] default '{}',add archived_at timestamptz;
    create table equipment(id bigint primary key,name text);insert into equipment values(1,'Shared mixer');
    alter table task_progress_entries add labor_cost numeric default 0,add material_cost numeric default 0,add equipment_cost numeric default 0,add other_cost numeric default 0;
    alter table category_progress_entries add labor_cost numeric default 0,add material_cost numeric default 0,add equipment_cost numeric default 0,add other_cost numeric default 0;
    create table task_progress_material_entries(progress_entry_id bigint,material_name text,unit text,quantity_used numeric,unit_cost numeric);
    create table category_progress_material_entries(progress_entry_id bigint,material_name text,unit text,quantity_used numeric,unit_cost numeric);
    alter table task_progress_entries add id bigint;
    alter table category_progress_entries add id bigint;
    update estimate_categories set estimated_quantity=100,predecessor_task_id=null;
    update estimate_tasks set estimated_quantity=100,planned_start_date='2026-11-02',planned_end_date='2026-11-03';
    update estimate_tasks set planned_start_date='2026-11-04',planned_end_date='2026-11-05' where id=2;
    insert into task_progress_entries(task_id,quantity_completed)values(1,20);`);
  await client.query(migration('0123_multiple_task_dependencies'));
  await client.query(migration('0109_gantt_group_schedule_move'));
  const complete=migration('0132_equipment_allocation_availability').match(/create or replace function public\._equipment_work_complete[\s\S]*?end \$\$;/)[0];
  await client.query(complete);
  await client.query(`insert into estimate_dependencies(project_id,predecessor_task_id,successor_task_id) values(1,1,2);
    select gantt_history(1,'reset');`);
  await client.query(migration('0155_linked_schedule_rescheduling'));
  await client.query(migration('0155_linked_schedule_rescheduling'));
  await client.query(migration('0156_schedule_baselines'));
  await client.query(migration('0157_numbered_baseline_slots'));
  await client.query(migration('0158_replace_baseline_slots'));
  const legacyBaseline=(await client.query("select save_schedule_baseline(1,'Baseline 2','Before tracking',2,null) value")).rows[0].value;
  await client.query(migration('0159_schedule_edit_audit'));
  assert.equal((await client.query('select list_baseline_schedule_edits(1,$1) value',[legacyBaseline.id])).rows[0].value.partial,true);
  await client.query(migration('0160_revert_schedule_edit_audit'));
  const reverted=(await client.query(`select to_regclass('public.schedule_edit_events') is null audit_removed,
    to_regprocedure('public.apply_linked_schedule_changes(bigint,text,jsonb,jsonb)') is null audit_api_removed,
    to_regprocedure('public._gantt_history_before_schedule_audit(bigint,text)') is null history_restored,
    not exists(select 1 from information_schema.columns where table_schema='public' and table_name='schedule_baselines' and column_name='audit_cursor') cursor_removed,
    has_function_privilege('authenticated','public.apply_linked_schedule_changes(bigint,text,jsonb)','execute') dates_allowed,
    not has_function_privilege('authenticated','public.save_schedule_baseline(bigint,text,text)','execute') internal_save_protected,
    to_regclass('public.schedule_baselines_project_slot_unique') is not null slots_preserved`)).rows[0];
  assert.ok(Object.values(reverted).every(Boolean),'rollback removes only audit objects and restores permissions');
  assert.equal((await client.query('select count(*)::int n from schedule_baselines where id=$1',[legacyBaseline.id])).rows[0].n,1,'saved baseline survives rollback');
  await client.query(`grant usage on schema public,auth to authenticated;
    grant select on all tables in schema public to authenticated;
    grant update,insert,delete on estimate_categories,estimate_tasks,estimate_dependencies,gantt_snapshots,
      estimate_task_material_assignments,estimate_category_material_assignments,estimate_task_other_costs,equipment_task_plans to authenticated;
    grant usage,select on all sequences in schema public to authenticated;`);
  const context=async(id=1)=>(await client.query('select linked_schedule_context($1) value',[id])).rows[0].value;
  const currentDates=async()=>(await client.query("select id,planned_start_date::text start,planned_end_date::text finish from estimate_tasks order by id")).rows;
  const original=await currentDates(),snapshot=await context();
  const baseline=(await client.query("select save_schedule_baseline(1,'Baseline','Initial schedule',0,null) value")).rows[0].value;
  assert.equal(baseline.name,'Baseline');
  const a=snapshot.context.rows.find(r=>r.key==='task:1');
  const expanded=linkedScheduleChanges(snapshot.context,[{kind:'task',id:1,start:'2026-11-04',end:'2026-11-05',previousStart:a.start,previousEnd:a.end}]);
  const apply=(version,changes=expanded,id=1,db=client)=>db.query('select apply_linked_schedule_changes($1,$2,$3::jsonb)',[id,version,JSON.stringify(changes)]);
  await assert.rejects(context(2),/permission/);
  await assert.rejects(apply(snapshot.version,expanded,2),/permission/);
  await client.query("set test.maintenance='on'");await assert.rejects(apply(snapshot.version),/paused/);await client.query("set test.maintenance='off'");
  await client.query("update projects set holidays='{2026-11-10}' where id=1");await assert.rejects(apply(snapshot.version),/changed/);await client.query("update projects set holidays='{}' where id=1");
  await assert.rejects(apply(snapshot.version,[...expanded,{kind:'task',id:999,start:'2026-11-02',end:'2026-11-03',previousStart:null,previousEnd:null}]),/unavailable/);
  assert.deepEqual(await currentDates(),original,'a later failed row rolls back the complete cascade');
  await client.query('set role authenticated');await apply(snapshot.version);
  const after=await currentDates();assert.equal(after[1].start,'2026-11-06');assert.equal(after[1].finish,'2026-11-09');
  assert.equal(Number((await client.query('select sum(quantity_completed) n from task_progress_entries')).rows[0].n),20);
  await client.query("select gantt_history(1,'undo')");assert.deepEqual(await currentDates(),original);
  await client.query("select gantt_history(1,'redo')");assert.deepEqual(await currentDates(),after);
  await client.query("select gantt_history(1,'undo')");
  await client.query('reset role');
  // Existing equipment allocations are checked after ALL dates have moved.
  await client.query("insert into equipment_task_plans values(1,'task-1',1),(1,'task-2',1)");
  let s=await context();await apply(s.version); // both move together, no intermediate overlap rejection
  await client.query("select gantt_history(1,'undo')");s=await context();
  const countBefore=(await client.query('select count(*) n from gantt_snapshots')).rows[0].n;
  await assert.rejects(apply(s.version,[expanded[0]]),/overlapping/);
  assert.deepEqual(await currentDates(),original);
  assert.equal((await client.query('select count(*) n from gantt_snapshots')).rows[0].n,countBefore,'failed move preserves Undo/Redo history');
  await client.query('delete from equipment_task_plans');
  // A competing commit while this operation waits on the project lock is detected.
  s=await context();other=new pg.Client(config);await other.connect();
  await client.query('begin');await client.query("select pg_advisory_xact_lock(hashtextextended('idrmm-gantt-project:1',0))");
  const waiting=apply(s.version,expanded,1,other);const rejected=assert.rejects(waiting,/changed/);
  await client.query("update estimate_tasks set planned_end_date='2026-11-04' where id=1");await client.query('commit');await rejected;
  assert.equal((await currentDates())[1].start,'2026-11-04','concurrent edit never partially moves the successor');
 }finally{
  if(client){await client.query('rollback').catch(()=>{});await client.end();}if(other)await other.end();
  if(started||existsSync(join(data,'postmaster.pid')))run('pg_ctl.exe',['-D',data,'-m','immediate','-w','stop']);
  const absolute=resolve(temporary);if(!absolute.startsWith(resolve(tmpdir())+sep)||!basename(absolute).startsWith('idrmm-linked-sql-'))throw Error('Unexpected test directory');
  rmSync(absolute,{recursive:true,force:true});
 }
});
