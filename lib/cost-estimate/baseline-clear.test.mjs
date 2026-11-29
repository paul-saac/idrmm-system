import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';

function harness({allowed=true,result={error:null}}={}) {
 const exports={}, calls=[];
 const code=ts.transpileModule(readFileSync(new URL('./baseline-actions.ts',import.meta.url),'utf8'),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
 }).outputText;
 const imports={
  '@/lib/auth/project-access':{requireProjectAccess:async id=>{calls.push(['authorize',id]);return allowed;}},
  '@/lib/supabase/server':{createClient:async()=>({rpc:async(name,args)=>{calls.push([name,args]);return result;}})},
  './baseline-model':{baselineSlotName:slot=>`Baseline ${slot}`},
 };
 runInNewContext(code,{exports,require:name=>{assert.ok(name in imports);return imports[name];}});
 return {clear:exports.clearScheduleBaseline,calls};
}
test('baseline clearing authorizes the project before any mutation',async()=>{
 const h=harness({allowed:false});assert.match((await h.clear(1,0,9)).error,/cannot clear/);
 assert.deepEqual(h.calls,[['authorize',1]]);
});
test('baseline clearing rejects malformed slots and record IDs before database mutation',async()=>{
 for(const [slot,id] of [[-1,9],[11,9],[1.5,9],[0,null],[0,0],[0,NaN]]){
  const h=harness();assert.match((await h.clear(1,slot,id)).error,/Choose a saved baseline/);
  assert.equal(h.calls.length,1);
 }
});
test('baseline clearing sends exactly the selected project, slot and saved version',async()=>{
 const h=harness();assert.equal((await h.clear(4,10,42)).cleared,true);
 assert.equal(h.calls[1][0],'clear_schedule_baseline');
 assert.equal(JSON.stringify(h.calls[1][1]),JSON.stringify({p_project_id:4,p_slot:10,p_expected_id:42}));
});
test('stale confirmations and missing migrations return errors rather than success',async()=>{
 const stale=harness({result:{error:{code:'40001',message:'This baseline slot changed.'}}});
 assert.equal((await stale.clear(1,0,9)).error,'This baseline slot changed.');
 const missing=harness({result:{error:{code:'PGRST202',message:'missing'}}});
 assert.match((await missing.clear(1,0,9)).error,/0162_clear_schedule_baseline/);
});
