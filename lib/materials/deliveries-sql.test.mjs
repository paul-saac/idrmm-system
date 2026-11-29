import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:net';
import {randomUUID} from 'node:crypto';
import pg from 'pg';

const bin=process.env.IDRMM_TEST_PG_BIN??'C:\\Program Files\\PostgreSQL\\18\\bin';
const actor='00000000-0000-4000-8000-000000000001';
const manager='00000000-0000-4000-8000-000000000002';
test('delivery SQL preserves old stock and enforces dated receipts, recorder permissions, idempotency and usage chronology',{
 skip:!existsSync(join(bin,'initdb.exe')),timeout:150000,
},async()=>{
 const temporary=mkdtempSync(join(tmpdir(),'idrmm-deliveries-')),data=join(temporary,'data');
 assert.ok(resolve(data).startsWith(resolve(temporary)+'\\'));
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
   create function get_my_role() returns text language sql as $$select coalesce(current_setting('test.role',true),'admin')$$;
   create function project_workflow_role_allows_write(text) returns boolean language sql as $$select app_session_is_active() and invitation_setup_complete() and get_my_role() in ('admin','super_admin')$$;
   create table profiles(id uuid primary key,first_name text,last_name text,email text);insert into profiles values('${actor}','Stock','Manager','stock@example.test');
   create table projects(id bigint primary key,access text);insert into projects values(1,'edit'),(2,'view'),(3,'none');
   create function project_access_level(bigint) returns text language sql security definer as $$select access from projects where id=$1$$;
   create function system_backup_maintenance() returns boolean language sql as $$select coalesce(current_setting('test.maintenance',true),'off')='on'$$;
   create function system_backup_write_guard() returns trigger language plpgsql as $$begin if system_backup_maintenance() then raise exception 'Paused';end if;return coalesce(new,old);end$$;
   create table estimate_categories(id bigint primary key,project_id bigint);create table estimate_tasks(id bigint primary key,project_id bigint);
   insert into estimate_tasks values(1,1),(2,1);insert into estimate_categories values(1,1);
   create table task_progress_entries(id bigint primary key,task_id bigint,entry_date date);
   create table category_progress_entries(id bigint primary key,category_id bigint,entry_date date);
   create table task_progress_material_entries(id bigint primary key,progress_entry_id bigint,material_name text,unit text,quantity_used numeric);
   create table category_progress_material_entries(id bigint primary key,progress_entry_id bigint,material_name text,unit text,quantity_used numeric);`);
  await db.query(readFileSync('supabase/migrations/0085_material_purchases.sql','utf8'));
  const guards=readFileSync('supabase/migrations/0153_material_usage_stock_limits.sql','utf8').split('do $$declare tab text;begin')[0];
  await db.query(guards+`create constraint trigger material_stock_limit after insert or update or delete on material_purchases deferrable initially deferred for each row execute function _check_material_stock_write();commit;`);
  const insert=async({project=1,received=0,date='2026-11-01',arrival=null,expected=null,name='Cement',quantity=100,recorder=actor,attachment=null}={})=>{
   const r=await db.query(`insert into material_purchases(project_id,batch_id,line_number,purchase_date,supplier,material_name,unit,quantity,unit_price,received_quantity,recorded_by,initial_received_date,expected_delivery_date,attachments)
    values($1,$2,1,$3,'Hardware',$4,'bag',$5,10,$6,$7,$8,$9,$10) returning id`,[project,randomUUID(),date,name,quantity,received,recorder,arrival,expected,JSON.stringify(attachment ? [attachment] : [])]);return Number(r.rows[0].id);
  };
  // This purchase predates delivery tracking and must not lose its received stock.
  await db.query(`insert into material_purchases(project_id,batch_id,line_number,purchase_date,supplier,material_name,unit,quantity,unit_price,received_quantity,recorded_by) values(1,$1,1,'2026-10-01','Hardware','Legacy','bag',10,10,10,$2)`,[randomUUID(),actor]);
  const migration=readFileSync('supabase/migrations/0170_material_purchase_deliveries.sql','utf8');
  await db.query(migration);await db.query(migration);
  const optionalDates=readFileSync('supabase/migrations/0171_optional_purchase_delivery_dates.sql','utf8');
  await db.query(optionalDates);await db.query(optionalDates);
  const actualDates=readFileSync('supabase/migrations/0174_actual_material_receipt_dates.sql','utf8');
  await db.query(actualDates);await db.query(actualDates);
  await db.query("alter table material_purchases add column receipt_url text default '',add column receipt_path text default ''");
  await db.query("update material_purchases set receipt_url='https://example.com/legacy.jpg',receipt_path='1/legacy.jpg'");
  const attachmentsMigration=readFileSync('supabase/migrations/0172_material_purchase_attachments.sql','utf8');
  await db.query(attachmentsMigration);await db.query(attachmentsMigration);
  assert.deepEqual((await db.query('select attachments,receipt_url from material_purchases')).rows[0],{attachments:[],receipt_url:'https://example.com/legacy.jpg'});
  const file={name:'Invoice.pdf',url:'https://example.com/a.pdf',path:'1/a.pdf',type:'application/pdf',size:10};
  const valid=await db.query('select material_purchase_attachments_valid($1::jsonb) valid',[JSON.stringify([file,{...file,path:'1/b.pdf'}])]);assert.equal(valid.rows[0].valid,true);
  for(const invalid of [null,{},[{...file,size:10485761}],[{...file,name:''}],[{...file,type:'text/html'}],[{...file,url:'javascript:alert(1)'}],Array.from({length:11},()=>file)]){
    assert.equal((await db.query('select material_purchase_attachments_valid($1::jsonb) valid',[JSON.stringify(invalid)])).rows[0].valid,false);
  }
  await assert.rejects(db.query('update material_purchases set attachments=$1::jsonb',[JSON.stringify([{...file,size:-1}])]),/material_purchase_attachments_valid_check/);
  assert.equal((await db.query('select count(*)::int n from material_purchase_receipts')).rows[0].n,1,'migration reruns must not duplicate receipts');
  assert.equal((await db.query('select received_date::text d from material_purchase_receipts')).rows[0].d,'2026-10-01');
  const pending=await insert(),partial=await insert({received:20,arrival:'2026-11-02',name:'Sand'}),full=await insert({received:100,name:'Gravel'});
  assert.equal((await db.query('select count(*)::int n from material_purchase_receipts where purchase_id=$1',[pending])).rows[0].n,0);
  assert.equal((await db.query('select initial_received_date::text d from material_purchases where id=$1',[full])).rows[0].d,'2026-11-01','old deployed fully-received inserts remain compatible');
  const earlyReceipt=await insert({received:20,arrival:'2026-10-31',name:'Early arrival'});
  assert.equal((await db.query('select received_date::text d from material_purchase_receipts where purchase_id=$1',[earlyReceipt])).rows[0].d,'2026-10-31');
  await assert.rejects(insert({received:20,arrival:'2099-01-01'}),/received date/);
  const awaitingWithoutDate=await insert({expected:null});
  assert.equal(Number((await db.query('select received_quantity from material_purchases where id=$1',[awaitingWithoutDate])).rows[0].received_quantity),0,'awaiting purchases require no promised arrival date');
  await assert.rejects(db.query('update material_purchases set received_quantity=10 where id=$1',[pending]),/Record a delivery/);
  // Purchase edits change metadata and ordered quantities, never receipt events.
  const receiptsBefore=(await db.query('select * from material_purchase_receipts where purchase_id=$1',[partial])).rows;
  await db.query('begin');
  await db.query("update material_purchases set supplier='Updated supplier',quantity=120,unit_price=12,expected_delivery_date='2026-12-01' where id=$1 and quantity=100 and received_quantity=20",[partial]);
  const edited=(await db.query('select quantity,received_quantity,amount,expected_delivery_date::text due from material_purchases where id=$1',[partial])).rows[0];
  assert.equal(Number(edited.quantity),120);assert.equal(Number(edited.received_quantity),20);assert.equal(Number(edited.amount),1440);assert.equal(edited.due,'2026-12-01');
  assert.deepEqual((await db.query('select * from material_purchase_receipts where purchase_id=$1',[partial])).rows,receiptsBefore);
  assert.equal((await db.query("update material_purchases set supplier='Stale edit' where id=$1 and quantity=100 and received_quantity=20",[partial])).rowCount,0,'compare-and-swap rejects a stale edit');
  await db.query('rollback');
  await assert.rejects(db.query('update material_purchases set quantity=19 where id=$1',[partial]),/check constraint/);
  await db.query("update material_purchases set purchase_date='2026-11-03' where id=$1",[partial]);
  assert.deepEqual((await db.query('select * from material_purchase_receipts where purchase_id=$1',[partial])).rows,receiptsBefore,'invoice-date edits do not move actual receipts or their audit timestamps');

  await db.query(`grant usage on schema public,auth to authenticated;grant select on projects,profiles to authenticated;set test.actor='${actor}';set role authenticated;`);
  const deliver=async(c,id,quantity,date,previous,request=randomUUID(),project=1)=>{
   return (await c.query('select record_material_delivery($1,$2,$3,$4,$5,$6) result',[project,id,quantity,date,previous,request])).rows[0].result;
  };
  const request=randomUUID();let updated=await deliver(db,pending,40,'2026-11-03',0,request);
  assert.equal(Number(updated.received_quantity),40);assert.equal(updated.deliveries.length,1);assert.equal(updated.deliveries[0].received_by_name,'Stock Manager');
  updated=await deliver(db,pending,40,'2026-11-03',0,request);assert.equal(Number(updated.received_quantity),40,'retry must not double-add stock');
  await assert.rejects(deliver(db,pending,41,'2026-11-03',0,request),/already used/);
  await assert.rejects(deliver(db,pending,1,'2026-11-04',0),/has changed/);
  await assert.rejects(deliver(db,pending,61,'2026-11-04',40),/Only 60/);
  await assert.rejects(deliver(db,pending,0,'2026-11-04',40),/positive received/);
  await assert.rejects(deliver(db,pending,0.0001,'2026-11-04',40),/3 decimal/);
  const beforeInvoice=await deliver(db,earlyReceipt,1,'2026-10-30',20);
  assert.equal(Number(beforeInvoice.received_quantity),21);assert.ok(beforeInvoice.deliveries.some(row=>row.received_date==='2026-10-30'));
  await assert.rejects(deliver(db,pending,1,'2099-01-01',40),/received date/);
  await assert.rejects(deliver(db,pending,1,'2026-11-04',40,randomUUID(),2),/permission/);
  await assert.rejects(deliver(db,pending,1,'2026-11-04',40,randomUUID(),999),/permission/);
  for(const role of ['foreman','project_manager']){await db.query(`set test.role='${role}'`);await assert.rejects(deliver(db,pending,1,'2026-11-04',40),/permission/);}
  await db.query("set test.role='admin';set test.active='no'");await assert.rejects(deliver(db,pending,1,'2026-11-04',40),/permission/);
  await db.query("set test.active='yes';set test.invite='no'");await assert.rejects(deliver(db,pending,1,'2026-11-04',40),/permission/);
  await db.query("set test.invite='yes';set test.maintenance='on'");await assert.rejects(deliver(db,pending,1,'2026-11-04',40),/paused/);await db.query("set test.maintenance='off'");
  await assert.rejects(db.query('delete from material_purchase_receipts where purchase_id=$1',[pending]),/permission denied/);
  // Two concurrent receivers cannot both spend the same previously outstanding quantity.
  const second=await connect();await second.query(`set test.actor='${actor}';set role authenticated`);
  const results=await Promise.allSettled([deliver(db,pending,35,'2026-11-04',40),deliver(second,pending,35,'2026-11-04',40)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  updated=await deliver(db,pending,25,'2026-11-05',75);assert.equal(Number(updated.received_quantity),100);assert.equal(updated.deliveries.length,3);
  updated=await deliver(db,partial,80,'2026-11-06',20);assert.equal(Number(updated.received_quantity),100);assert.equal(updated.deliveries.length,2);
  await db.query('reset role');
  await db.query("insert into task_progress_entries values(1,1,'2026-11-02');insert into task_progress_material_entries values(1,1,'Cement','bag',1)");
  await assert.rejects(db.query("select _assert_material_stock(1,'Cement','bag')"),/insufficient recorded stock/,'order date cannot justify usage before actual receipt');
  await db.query("update task_progress_entries set entry_date='2026-11-03';update task_progress_material_entries set quantity_used=40");
  await db.query("select _assert_material_stock(1,'Cement','bag')");
  await db.query("update task_progress_material_entries set quantity_used=41");await assert.rejects(db.query("select _assert_material_stock(1,'Cement','bag')"),/insufficient recorded stock/);
  await db.query('update task_progress_material_entries set quantity_used=40');
  await assert.rejects(db.query('delete from material_purchases where id=$1',[pending]),/exceeds received/,'consumed deliveries cannot be deleted through their purchase');
  assert.equal((await db.query('select count(*)::int n from material_purchase_receipts where purchase_id=$1',[pending])).rows[0].n,3,'failed deletion preserves delivery history');
  await db.query('delete from material_purchases where id=$1',[full]);
  assert.equal((await db.query('select count(*)::int n from material_purchase_receipts where purchase_id=$1',[full])).rows[0].n,0,'unconsumed purchase deletion removes only its receipts');

  await db.query(`reset test.actor;
    create table system_backup_state(maintenance boolean,recovery_required boolean);
    alter table projects add column project_manager_id uuid;
    update projects set project_manager_id='${manager}' where id in (1,2);
    insert into projects values(4,'edit',null);
    insert into profiles values('${manager}','Assigned','Manager','manager@example.test');
    create function _access_row_project(text,jsonb) returns bigint language sql as $$select ($2->>'project_id')::bigint$$;
    create table materials(id bigint primary key);
    create function set_updated_at() returns trigger language plpgsql as $$begin new.updated_at=now();return new;end$$;
    create schema storage;
    create table storage.objects(name text primary key,bucket_id text);
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    alter table storage.objects enable row level security;
    grant usage on schema storage to authenticated;
    grant select,insert,update,delete on storage.objects to authenticated;`);
  await db.query(readFileSync('supabase/migrations/0014_project_materials.sql','utf8'));
  await db.query(readFileSync('supabase/migrations/0090_material_purchases_receipts.sql','utf8'));
  const previousRoles=readFileSync('supabase/migrations/0144_project_planning_and_purchase_roles.sql','utf8').replaceAll('\r\n','\n');
  await db.query(previousRoles.slice(previousRoles.indexOf('create or replace function'),previousRoles.indexOf('do $$\ndeclare v_table')));
  await db.query(previousRoles.slice(previousRoles.indexOf('-- Purchase attachments'),previousRoles.lastIndexOf('commit;')));
  await db.query(`create policy "Workflow role update" on material_purchases as restrictive for update to authenticated
      using (project_workflow_role_allows_write('purchases')) with check (project_workflow_role_allows_write('purchases'));
    create policy "Workflow role delete" on material_purchases as restrictive for delete to authenticated
      using (project_workflow_role_allows_write('purchases'));
    grant select,insert,update,delete on project_materials to authenticated;
    create policy "Foremen can view project materials" on project_materials for select to authenticated using(get_my_role()='foreman');
    create policy "Foremen can create project materials" on project_materials for insert to authenticated with check(get_my_role()='foreman');
    create policy "Foremen can update project materials" on project_materials for update to authenticated using(get_my_role()='foreman');
    create policy "Foremen can delete project materials" on project_materials for delete to authenticated using(get_my_role()='foreman');
    insert into project_materials(project_id,material_code,material_name,recorded_by) values(1,'001','Legacy','${actor}');`);
  const recorderRoles=readFileSync('supabase/migrations/0175_material_procurement_recorders.sql','utf8');
  await db.query(recorderRoles);await db.query(recorderRoles);
  const as = (role, id) => db.query(`set test.actor='${id}';set test.role='${role}';set role authenticated`);
  await as('project_manager',manager);
  const ownPath=`1/${manager}/invoice.pdf`;
  const upload = path => db.query("insert into storage.objects values($1,'purchase-receipts')",[path]);
  await upload(ownPath);
  assert.equal((await db.query('delete from storage.objects where name=$1',[ownPath])).rowCount,1,'a failed save can clean up its upload');
  await upload(ownPath);
  await assert.rejects(upload(`4/${manager}/invoice.pdf`),/policy/);
  await assert.rejects(upload(`1/${actor}/invoice.pdf`),/policy/);
  await assert.rejects(insert({recorder:manager,attachment:file}),/uploaded for this purchase/);
  const managerPurchase=await insert({name:'Timber',recorder:manager,attachment:{...file,path:ownPath}});
  updated=await deliver(db,managerPurchase,40,'2026-11-03',0);
  assert.equal(updated.recorded_by,manager);
  assert.equal(updated.deliveries[0].received_by,manager);
  assert.equal(updated.deliveries[0].received_by_name,'Assigned Manager');
  assert.equal(Number(updated.received_quantity),40);
  await assert.rejects(insert({project:4,recorder:manager}),/policy|cannot make/,'edit access alone is insufficient');
  await assert.rejects(insert({project:2,recorder:manager}),/policy|cannot make/,'assignment alone cannot override view-only access');
  await assert.rejects(insert({recorder:actor}),/policy|cannot make/,'the recorded purchaser must be the signed-in user');
  assert.equal((await db.query('update material_purchases set unit_price=99 where id=$1',[managerPurchase])).rowCount,0);
  assert.equal((await db.query('delete from material_purchases where id=$1',[managerPurchase])).rowCount,0);
  assert.equal((await db.query('delete from storage.objects where name=$1',[ownPath])).rowCount,0,'saved receipt attachments cannot be removed by the Project Manager');
  await db.query("set test.active='no'");
  await assert.rejects(deliver(db,managerPurchase,1,'2026-11-04',40),/permission/);
  await db.query("set test.active='yes';set test.invite='no'");
  await assert.rejects(deliver(db,managerPurchase,1,'2026-11-04',40),/permission/);
  await db.query("set test.invite='yes'");
  await as('foreman',actor);
  assert.equal((await db.query('select id from project_materials')).rowCount,1);
  assert.equal((await db.query('update project_materials set quantity=99')).rowCount,0);
  assert.equal((await db.query('delete from project_materials')).rowCount,0);
  await assert.rejects(db.query(`insert into project_materials(project_id,material_code,material_name,recorded_by) values(1,'002','Manual','${actor}')`),/policy|cannot change/);
  await assert.rejects(insert(),/policy|cannot make/);
  await assert.rejects(deliver(db,managerPurchase,1,'2026-11-04',40),/permission/);
  await as('admin',actor);
  updated=await deliver(db,managerPurchase,20,'2026-11-04',40);
  assert.equal(updated.deliveries[1].received_by,actor,'an Administrator can record a receipt for the same purchase');
  assert.equal((await db.query('update project_materials set quantity=3')).rowCount,1);
 }finally{
  for(const c of clients)await c.end().catch(()=>{});
  if(started)run('pg_ctl.exe',['-D',data,'-m','immediate','-w','stop']);
  if(resolve(temporary).startsWith(resolve(tmpdir())+'\\'))rmSync(temporary,{recursive:true,force:true});
 }
});
