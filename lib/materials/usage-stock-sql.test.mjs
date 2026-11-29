import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:net';
import pg from 'pg';

const bin=process.env.IDRMM_TEST_PG_BIN??'C:\\Program Files\\PostgreSQL\\18\\bin';
const actor='00000000-0000-4000-8000-000000000001';
const other='00000000-0000-4000-8000-000000000002';
test('material stock SQL: atomic saves, replacements, receipts, chronology, offline validation and concurrent users',{
 skip:!existsSync(join(bin,'initdb.exe')),timeout:150000,
},async()=>{
 const temporary=mkdtempSync(join(tmpdir(),'idrmm-stock-sql-')),data=join(temporary,'data');
 assert.ok(resolve(data).startsWith(resolve(temporary)+ '\\'));
 const probe=createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r));
 const run=(exe,args)=>execFileSync(join(bin,exe),args,{windowsHide:true,timeout:90000,stdio:exe==='pg_ctl.exe'?'ignore':'pipe'});
 let started=false;const clients=[];
 try{
  run('initdb.exe',['-D',data,'-U','postgres','-A','trust','--no-locale','--encoding=UTF8','--no-sync']);
  run('pg_ctl.exe',['-D',data,'-l',join(temporary,'server.log'),'-o',`-h 127.0.0.1 -p ${port} -F`,'-w','start']);started=true;
  const connect=async()=>{const c=new pg.Client({host:'127.0.0.1',port,user:'postgres',database:'postgres'});await c.connect();clients.push(c);return c;};
  const db=await connect();
  await db.query(`create role anon;create role authenticated;create schema auth;
   create function auth.uid() returns uuid language sql as $$select nullif(current_setting('test.actor',true),'')::uuid$$;
   create function app_session_is_active() returns boolean language sql as $$select coalesce(current_setting('test.active',true),'yes')='yes'$$;
   create function invitation_setup_complete() returns boolean language sql as $$select coalesce(current_setting('test.invite',true),'yes')='yes'$$;
   create function get_my_role() returns text language sql as $$select coalesce(current_setting('test.role',true),'foreman')$$;
   create table profiles(id uuid primary key,first_name text,last_name text);insert into profiles values('${actor}','Field','Member'),('${other}','Other','Member');
   create table projects(id bigint primary key,access text);insert into projects values(1,'edit'),(2,'view'),(3,'none');
   create function project_access_level(bigint) returns text language sql security definer as $$select access from projects where id=$1$$;
   create function system_backup_maintenance() returns boolean language sql as $$select coalesce(current_setting('test.maintenance',true),'off')='on'$$;
   create function system_backup_write_guard() returns trigger language plpgsql as $$begin if system_backup_maintenance() then raise exception 'Paused';end if;return coalesce(new,old);end$$;
   create table workers(id bigint primary key,full_name text,category text,employment_type text,hourly_rate numeric);
   insert into workers values(5,'Hourly Worker','skilled','employee',100),(6,'Subcontractor','skilled','subcontractor',null);
   create table estimate_categories(id bigint primary key,project_id bigint,estimated_quantity numeric,is_milestone boolean default false);
   create table estimate_tasks(id bigint primary key,project_id bigint,category_id bigint,estimated_quantity numeric,is_milestone boolean default false);
   insert into estimate_categories(id,project_id,estimated_quantity) values(1,1,100),(2,1,100);
   insert into estimate_tasks(id,project_id,category_id,estimated_quantity) values(1,1,1,100),(2,1,1,100);
   insert into estimate_tasks values(3,1,1,0,true);
   create table progress_override_logs(id bigint generated always as identity primary key,project_id bigint,task_id bigint,category_id bigint,entry_date date,action text,quantity_completed numeric,labor_cost numeric,material_cost numeric,equipment_cost numeric,other_cost numeric,materials_used jsonb default '[]',attendance jsonb default '[]',equipment_costs jsonb default '[]',other_costs jsonb default '[]',saved_by uuid,saved_by_name text,created_at timestamptz default now());`);
  for(const kind of ['task','category'])await db.query(`
   create table ${kind}_progress_entries(id bigint generated always as identity primary key,${kind}_id bigint,entry_date date,quantity_completed numeric,labor_cost numeric default 0,material_cost numeric default 0,equipment_cost numeric default 0,other_cost numeric default 0,recorded_by uuid,created_at timestamptz default now(),unique(${kind}_id,entry_date));
   create table ${kind}_progress_attendance(id bigint generated always as identity primary key,progress_entry_id bigint,worker_id bigint,worker_name text,hours numeric,hourly_rate numeric);
   create table ${kind}_progress_material_entries(id bigint generated always as identity primary key,progress_entry_id bigint,material_name text,unit text,quantity_used numeric,unit_cost numeric);
   create table ${kind}_progress_equipment_cost_entries(id bigint generated always as identity primary key,progress_entry_id bigint,cost_name text,amount numeric,unplanned boolean);
   create table ${kind}_progress_other_cost_entries(id bigint generated always as identity primary key,progress_entry_id bigint,cost_name text,amount numeric,unplanned boolean);`);
  await db.query(`create function attendance_elsewhere(d date,w bigint[],t bigint,c bigint) returns table(hours numeric) language sql as $$
    select a.hours from task_progress_attendance a join task_progress_entries e on e.id=a.progress_entry_id where e.entry_date=d and a.worker_id=any(w) and (t is null or e.task_id<>t)
    union all select a.hours from category_progress_attendance a join category_progress_entries e on e.id=a.progress_entry_id where e.entry_date=d and a.worker_id=any(w) and (c is null or e.category_id<>c)$$;`);
  for(const file of ['0122_progress_quantity_limits.sql','0127_edit_saved_progress_logs.sql','0128_project_members_edit_progress_logs.sql','0129_subcontractor_daily_labor_amounts.sql','0145_offline_progress_synchronization.sql'])await db.query(readFileSync('supabase/migrations/'+file,'utf8'));
  await db.query(`create schema storage; create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);create table storage.objects(bucket_id text,name text,metadata jsonb);
    create table material_purchases(id bigint generated always as identity primary key,project_id bigint,material_name text,unit text,quantity numeric,received_quantity numeric,purchase_date date);`);
  for(const file of ['0146_progress_log_remarks_and_photos.sql','0147_confirmed_progress_log_identity.sql','0153_material_usage_stock_limits.sql','0163_late_daily_progress_logs.sql','0164_optional_late_log_reason.sql','0165_progress_log_start_date_guard.sql','0166_allow_actual_work_before_planned_start.sql'])await db.query(readFileSync('supabase/migrations/'+file,'utf8'));
  await db.query("insert into material_purchases(project_id,material_name,unit,quantity,received_quantity,purchase_date) values(1,'Sand','bags',10,10,'2025-01-01'),(1,'Water','liters',10,10,'2025-01-01')");
  await db.query(`grant usage on schema public,auth to authenticated;grant select on all tables in schema public to authenticated;
   alter table estimate_tasks enable row level security;create policy readonly on estimate_tasks for select to authenticated using(true);`);
  const setup=async(c)=>c.query(`set test.actor='${actor}';set role authenticated`);await setup(db);

  const input=(quantity=2,name='Sand',unit='bags')=>({quantityCompletedToday:1,costs:{labor:0,material:0,equipment:0,other:0},attendance:[],materialsUsed:[{name,unit,quantity}],unplannedMaterials:[],equipmentCostsUsed:[],unplannedEquipmentCosts:[],otherCostsUsed:[],unplannedOtherCosts:[],remarks:'Stock test',photos:[]});
  const current=(c,item=1,payload=input(),kind='task',project=1)=>c.query('select save_current_progress_log($1,$2,$3,$4) result',[project,kind,item,payload]).then(r=>r.rows[0].result);
  const total=async()=>Number((await db.query(`select sum(q) n from (select sum(quantity_used) q from task_progress_material_entries where lower(trim(material_name))='sand' union all select sum(quantity_used) from category_progress_material_entries where lower(trim(material_name))='sand') u`)).rows[0].n??0);
  const count=async(table)=>Number((await db.query(`select count(*) n from ${table}`)).rows[0].n);
  const first=await current(db);
  assert.ok(first.id);assert.equal(await total(),2);assert.equal(await count('progress_override_logs'),1,'seed is removed');
  assert.equal((await db.query('select remarks from task_progress_entries')).rows[0].remarks,'Stock test');
  const changed=await current(db,1,input(7));assert.equal(await total(),7,'replacement credits its own original stock');
  await assert.rejects(current(db,1,input(11)),/exceeds received/);assert.equal(await total(),7);assert.equal(await count('progress_override_logs'),2);
  await assert.rejects(current(db,2,input(4)),/exceeds received/);assert.equal(await count('task_progress_entries'),1,'failed new log must not persist partial progress');
  await assert.rejects(current(db,2,input(1,'Missing','pcs')),/exceeds received/);
  await assert.rejects(current(db,2,input(1,'Sand','kg')),/exceeds received/,'units must match');
  const duplicate={...input(2),unplannedMaterials:[{name:'sand',unit:'BAGS',quantity:2,unitCost:100}]};
  await assert.rejects(current(db,2,duplicate),/exceeds received/,'duplicate rows share the same limit');
  await current(db,2,input(3),'category');assert.equal(await total(),10,'task and standalone category share project stock');
  const edit=(id,payload)=>db.query('select edit_progress_log_with_evidence_result(1,\'task\',1,$1,$2)',[id,payload]);
  await edit(changed.id,input(6));assert.equal(await total(),9);await assert.rejects(edit(changed.id,input(5)),/changed/,'stale history remains protected');
  await db.query('reset role');
  await assert.rejects(db.query('delete from material_purchases where id=1'),/exceeds received/);
  await assert.rejects(db.query('update material_purchases set received_quantity=8 where id=1'),/exceeds received/);
  await assert.rejects(db.query('update material_purchases set purchase_date=current_date+10 where id=1'),/insufficient recorded stock/,'later receipts cannot justify earlier usage');
  await db.query('update material_purchases set received_quantity=9 where id=1');
  assert.equal(await total(),9);
  await setup(db);
  await assert.rejects(current(db,2,input(1.0001,'Water','liters')),/3 decimal/);
  const offlineId=crypto.randomUUID();
  await assert.rejects(db.query('select synchronize_offline_progress($1,$2,1,\'task\',2,\'2026-01-02\',\'2026-01-03T00:00Z\',null,$3)',[offlineId,actor,input(1)]),/exceeds received/);
  assert.equal(await count('offline_progress_submissions'),0,'failed sync keeps server unchanged so device can review');
  await assert.rejects(current(db,1,input(1),'task',2),/permission/);
  await db.query("set test.active='no'");await assert.rejects(current(db),/permission/);await db.query("set test.active='yes';set test.maintenance='on'");await assert.rejects(current(db),/paused/);await db.query("set test.maintenance='off'");
  await db.query('reset role');await db.query('update material_purchases set received_quantity=10 where id=1');
  await db.query("insert into estimate_tasks values(4,1,1,100,false),(5,1,1,100,false)");
  const a=await connect(),b=await connect();await setup(a);await setup(b);
  const results=await Promise.allSettled([current(a,4,input(1)),current(b,5,input(1))]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1,'only one simultaneous user can claim the last bag');
  assert.match(results.find(r=>r.status==='rejected').reason.message,/exceeds received/);assert.equal(await total(),10);
  // Raw inserts are guarded too; no client can bypass the stock limit.
  await assert.rejects(db.query("insert into task_progress_material_entries(progress_entry_id,material_name,unit,quantity_used) values(1,'Sand','bags',1)"),/exceeds received/);

  // Exercise actual dated saves with the same roles, resource validation and transaction guards.
  await db.query('reset role');
  await db.query("insert into estimate_tasks values(6,1,1,100,false),(7,1,1,100,false),(8,1,1,100,false),(9,1,1,100,false)");
  const dates=(await db.query("select (now() at time zone 'Asia/Manila')::date::text today,((now() at time zone 'Asia/Manila')::date-2)::text work,((now() at time zone 'Asia/Manila')::date+1)::text future")).rows[0];
  await db.query("insert into material_purchases(project_id,material_name,unit,quantity,received_quantity,purchase_date) values(1,'Late stock','bags',10,10,$1::date+1)",[dates.work]);
  await setup(db);
  const late={...input(1,'Water','liters'),workDate:dates.work,lateEntryReason:'Recorded after connection returned.',remarks:'Site inspection completed.'};
  await assert.rejects(current(db,6,{...late,workDate:dates.future}),/no later than today/);
  await assert.rejects(current(db,6,{...late,workDate:'2026-02-30'}),/out of range/);
  await assert.rejects(current(db,6,{...late,lateEntryReason:'x'.repeat(501)}),/500/);
  await assert.rejects(current(db,6,{...late,...input(1,'Late stock','bags')}),/insufficient recorded stock/);
  assert.equal(Number((await db.query('select count(*) n from task_progress_entries where task_id=6')).rows[0].n),0,'failed late entry leaves no partial records');
  const withoutReason={...late};delete withoutReason.lateEntryReason;
  const simple=await current(db,9,withoutReason);
  const simpleAudit=(await db.query('select late_entry_reason,remarks from progress_override_logs where id=$1',[simple.id])).rows[0];
  assert.equal(simpleAudit.late_entry_reason,'');assert.equal(simpleAudit.remarks,late.remarks,'remarks are accepted without a second mandatory field');
  const dated=await current(db,6,late);
  const audit=(await db.query('select *,entry_date::text as work_date from progress_override_logs where id=$1',[dated.id])).rows[0];
  assert.equal(audit.work_date,dates.work);
  assert.equal(audit.created_at.toISOString().slice(0,10),new Date(dated.createdAt).toISOString().slice(0,10),'submission is the real current timestamp, never backdated');
  assert.ok(Math.abs(Date.now()-audit.created_at.getTime())<60000);
  assert.equal(audit.late_entry_reason,late.lateEntryReason);
  await assert.rejects(current(db,6,late),/already exists/,'existing past logs must use correction, never silent replacement');
  const corrected=(await db.query("select edit_progress_log_with_evidence_result(1,'task',6,$1,$2) result",[dated.id,{...late,quantityCompletedToday:2,lateEntryReason:''}])).rows[0].result;
  assert.equal((await db.query('select late_entry_reason from progress_override_logs where id=$1',[corrected.id])).rows[0].late_entry_reason,late.lateEntryReason,'reason survives later corrections');
  assert.equal(Number((await db.query('select quantity_completed from progress_override_logs where id=$1',[dated.id])).rows[0].quantity_completed),1,'earlier version stays unchanged');
  const standalone=await current(db,2,{...late,materialsUsed:[],attendance:[{workerId:6,hours:0,amount:500}]},'category');
  assert.equal(Number((await db.query('select labor_cost from progress_override_logs where id=$1',[standalone.id])).rows[0].labor_cost),500);
  const lateHours={...late,materialsUsed:[],attendance:[{workerId:5,hours:25}]};
  await assert.rejects(current(db,7,lateHours),/hours/);
  const concurrent=await Promise.allSettled([current(a,8,late),current(b,8,late)]);
  assert.equal(concurrent.filter(r=>r.status==='fulfilled').length,1,'only one simultaneous submission creates a given past daily log');
  assert.match(concurrent.find(r=>r.status==='rejected').reason.message,/already exists/);
  await db.query('reset role');
  await db.query('alter table estimate_tasks add column planned_start_date date;alter table estimate_tasks add column planned_end_date date;alter table estimate_categories add column planned_start_date date');
  await db.query("insert into estimate_tasks(id,project_id,category_id,estimated_quantity,planned_start_date,planned_end_date) values(10,1,1,100,$1::date,$1::date)",[dates.work]);
  await db.query("update estimate_categories set planned_start_date=$1 where id=2",[dates.today]);
  await setup(db);
  const earlyDate=(await db.query('select ($1::date-1)::text d',[dates.work])).rows[0].d;
  const early=await current(db,10,{...late,workDate:earlyDate,materialsUsed:[]});assert.ok(early.id,'early actual work is allowed before planned start');
  assert.equal((await db.query('select planned_start_date::text d from estimate_tasks where id=10')).rows[0].d,dates.work,'actual log does not rewrite the schedule');
  await assert.rejects(current(db,10,{...late,workDate:dates.future,materialsUsed:[]}),/no later than today/);
  const delayed=await current(db,10,{...late,workDate:dates.today,materialsUsed:[]});assert.ok(delayed.id,'delayed actual work is allowed after planned finish');
  assert.ok((await current(db,2,{...late,workDate:earlyDate,materialsUsed:[]},'category')).id,'standalone main-task work can also start early');
  await db.query('reset role');await db.query('update estimate_tasks set planned_start_date=current_date+10 where id=10');await setup(db);
  const correction=(await db.query("select edit_progress_log_with_evidence_result(1,'task',10,$1,$2) result",[delayed.id,{...late,workDate:dates.today,materialsUsed:[],quantityCompletedToday:2}])).rows[0].result;
  assert.ok(correction.id,'schedule revisions never block correcting existing actual records');

 }finally{
  await Promise.allSettled(clients.map(c=>c.end()));if(started)run('pg_ctl.exe',['-D',data,'-m','immediate','-w','stop']);
  if(resolve(temporary).startsWith(resolve(tmpdir())+'\\'))rmSync(temporary,{recursive:true,force:true});
 }
});
