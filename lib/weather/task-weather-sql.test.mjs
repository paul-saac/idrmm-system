import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,sep} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:net';
import {runInNewContext} from 'node:vm';
import pg from 'pg';
const bin=process.env.IDRMM_TEST_PG_BIN??'C:\\Program Files\\PostgreSQL\\18\\bin';
test('weather task metadata saves atomically with dependencies, excludes milestones and survives history/nesting', {skip:!existsSync(join(bin,'initdb.exe')),timeout:90000},async()=>{
 const temporary=mkdtempSync(join(tmpdir(),'idrmm-task-weather-sql-')),data=join(temporary,'data');
 const probe=createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r));
 const run=(exe,args)=>execFileSync(join(bin,exe),args,{encoding:'utf8',windowsHide:true,timeout:30000,stdio:exe==='pg_ctl.exe'?'ignore':'pipe'});
 let client,started=false;
 try{
  run('initdb.exe',['-D',data,'-U','postgres','-A','trust','--no-locale','--encoding=UTF8']);
  run('pg_ctl.exe',['-D',data,'-l',join(temporary,'server.log'),'-o',`-h 127.0.0.1 -p ${port} -F`,'-w','start']);started=true;
  client=new pg.Client({host:'127.0.0.1',port,user:'postgres',database:'postgres'});await client.connect();
  const sourceURL=new URL('../cost-estimate/nesting.test.mjs',import.meta.url);
  const source=readFileSync(sourceURL,'utf8').match(/async function fixture\(\) \{[\s\S]*?\n\}/)[0].replaceAll('import.meta.url',JSON.stringify(sourceURL.href));
  const binding={};class Adapter{exec(sql){return client.query(sql);}query(sql,args){return client.query(sql,args);}}
  runInNewContext(source+';exports.fixture=fixture;',{exports:binding,PGlite:Adapter,readFileSync,URL});await binding.fixture();
  await client.query("create table profiles(id uuid primary key);insert into profiles values(auth.uid());update estimate_categories set predecessor_task_id=null;select gantt_history(1,'reset');");
  await client.query(readFileSync('supabase/migrations/0123_multiple_task_dependencies.sql','utf8'));
  const migration=readFileSync('supabase/migrations/0169_task_weather_sensitivity.sql','utf8');
  await client.query(migration);await client.query(migration);
  const flag=async(table,id)=>(await client.query(`select weather_sensitive from ${table} where id=$1`,[id])).rows[0]?.weather_sensitive;
  const save=(id,kind='task',milestone=false,sensitive=true,incoming=[])=>client.query('select save_estimate_task_details(1,$1,$2,$3::text[],array[]::text[],null,null,$4,null,$5)',[kind,id,incoming,milestone,sensitive]);
  assert.equal(await flag('estimate_tasks',1),false);
  const old=(await client.query('select snapshot from gantt_snapshots limit 1')).rows[0].snapshot;
  assert.ok(old.tasks.every(row=>row.weather_sensitive===false));
  await save(1);assert.equal(await flag('estimate_tasks',1),true);
  await client.query("select gantt_history(1,'checkpoint');select gantt_history(1,'undo')");assert.equal(await flag('estimate_tasks',1),false);
  await client.query("select gantt_history(1,'redo')");assert.equal(await flag('estimate_tasks',1),true);
  await assert.rejects(save(1,'task',true,true,['task:1']),/itself/);assert.equal(await flag('estimate_tasks',1),true);
  assert.equal((await client.query('select is_milestone from estimate_tasks where id=1')).rows[0].is_milestone,false);
  await save(1,'task',true,true);assert.equal(await flag('estimate_tasks',1),false);
  await client.query('update estimate_tasks set weather_sensitive=true where id=1');assert.equal(await flag('estimate_tasks',1),false);
  await save(1,'task',false,true);assert.equal(await flag('estimate_tasks',1),true);
  await save(3,'category',false,true);assert.equal(await flag('estimate_categories',3),true);
  const nested=(await client.query("select nest_estimate_row(1,'category',3,2,null) value")).rows[0].value;
  assert.equal(await flag('estimate_tasks',nested.task_id),true);
  const out=(await client.query('select outdent_estimate_row(1,$1,2,true) value',[nested.task_id])).rows[0].value;
  assert.equal(await flag('estimate_categories',out.category_id),true);
  await client.query("set test.active='no'");await assert.rejects(save(1),/not permitted/);await client.query("set test.active='yes'");
  await client.query("set test.maintenance='on'");await assert.rejects(save(1),/paused/);await client.query("set test.maintenance='off'");
  await assert.rejects(client.query("select save_estimate_task_details(2,'category',4,'{}','{}',null,null,false,null,true)"),/not permitted/);
  assert.equal((await client.query("select has_function_privilege('anon','save_estimate_task_details(bigint,text,bigint,text[],text[],text[],text[],boolean,text,boolean)','execute') allowed")).rows[0].allowed,false);
 }finally{
  await client?.end();if(started)run('pg_ctl.exe',['-D',data,'-m','immediate','-w','stop']);
  assert.ok(resolve(temporary).startsWith(resolve(tmpdir())+sep));rmSync(temporary,{recursive:true,force:true});
 }
});
