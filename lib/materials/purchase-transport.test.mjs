import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';

function load(file,imports={},globals={}){
 const exports={};
 runInNewContext(ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,
  {exports,FormData,Response,Uint8Array,...globals,require:name=>{assert.ok(name in imports,name);return imports[name];}});
 return exports;
}
const routeFile='app/api/projects/[id]/material-purchases/route.ts';
function route(result={success:true,purchases:[{id:3}]}, profile={id:'user'}){
 const calls=[];
 const action=name=>async(...args)=>{calls.push({name,args});return typeof result==='function'?result():result;};
 const api=load(routeFile,{
  '@/lib/offline/http':{sameOfflineOrigin:r=>r.headers.get('origin')==='https://idrmm.test',offlineHeaders:{'Cache-Control':'private, no-store',Vary:'Cookie'}},
  '@/lib/auth/session':{getSessionProfile:async()=>profile},
  '@/lib/materials/purchase-actions':{saveMaterialPurchase:action('create'),editMaterialPurchase:action('edit'),deleteMaterialPurchase:action('delete'),recordMaterialDelivery:action('receive')},
 });
 return {calls,post:(request,id='1')=>api.POST(request,{params:Promise.resolve({id})})};
}
function request(operation='create',extra={}){
 const form=new FormData();form.set('operation',operation);
 if(operation!=='create')form.set('purchaseId','3');
 for(const [key,value] of Object.entries(extra))form.set(key,value);
 return new Request('https://idrmm.test/api/projects/1/material-purchases',{method:'POST',headers:{origin:'https://idrmm.test'},body:form});
}

test('all purchase operations return committed data directly and forward receipt retry identity',async()=>{
 const r=route();
 for(const operation of ['create','edit','delete','receive']){
  const response=await r.post(request(operation,{quantity:'4',previous:'2',date:'2026-11-27',requestId:'same-retry-id'}));
  assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'private, no-store');
  assert.equal((await response.json()).purchases[0].id,3);assert.equal(r.calls.at(-1).name,operation);
 }
 assert.deepEqual(JSON.parse(JSON.stringify(r.calls.at(-1).args)),[1,3,{quantity:4,previous:2,date:'2026-11-27',requestId:'same-retry-id'}]);
 assert.doesNotMatch(readFileSync(routeFile,'utf8'),/router\.refresh|renderTo|revalidatePath\(/);
});

test('offline purchase synchronization requires the original account and returns the batch acknowledgement',async()=>{
 const values={ownerId:'user',batchId:crypto.randomUUID()};
 const r=route();
 assert.equal((await r.post(request('offline-create',{...values,ownerId:'another-user'}))).status,403);
 assert.equal(r.calls.length,0);
 const unauthorized=route(undefined,null);
 assert.equal((await unauthorized.post(request('offline-create',values))).status,401);
 const accepted=await r.post(request('offline-create',values));
 assert.equal(accepted.status,200);
 assert.equal((await accepted.json()).batchId,values.batchId);
 assert.equal(r.calls[0].args[2].batchId,values.batchId);
 assert.equal((await route({error:'Unavailable',retryable:true}).post(request('offline-create',values))).status,503);
});

test('transport preserves attachments and invokes session-checked actions only for same-origin valid requests',async()=>{
 const r=route(),form=new FormData();form.set('operation','create');
 form.set('item_0_material','Cement');form.append('item_0_receipt',new File(['invoice'],'Invoice.pdf',{type:'application/pdf'}));
 const response=await r.post(new Request('https://idrmm.test/api/projects/1/material-purchases',{method:'POST',headers:{origin:'https://idrmm.test'},body:form}));
 assert.equal(response.status,200);const sent=r.calls[0].args[1];assert.equal(sent.get('item_0_material'),'Cement');assert.equal(await sent.get('item_0_receipt').text(),'invoice');
 const before=r.calls.length;
 const foreign=request();foreign.headers.set('origin','https://foreign.test');assert.equal((await r.post(foreign)).status,403);
 assert.equal((await r.post(request(),'NaN')).status,400);
 assert.equal((await r.post(request('unsupported'))).status,400);
 assert.equal((await r.post(request('edit',{purchaseId:'0'}))).status,400);
 assert.equal((await r.post(new Request('https://idrmm.test',{method:'POST',headers:{origin:'https://idrmm.test','content-type':'application/json'},body:'{}'}))).status,400);
 assert.equal(r.calls.length,before);
});

test('oversized multipart streams are rejected before mutation even without Content-Length',async()=>{
 const r=route();let sent=false,cancelled=false;
 const stream=new ReadableStream({pull(controller){if(!sent){sent=true;controller.enqueue(new Uint8Array(20*1024*1024+1));}else controller.close();},cancel(){cancelled=true;}},{highWaterMark:0});
 const req=new Request('https://idrmm.test',{method:'POST',headers:{origin:'https://idrmm.test','content-type':'multipart/form-data; boundary=test'},body:stream,duplex:'half'});
 assert.equal((await r.post(req)).status,413);assert.equal(cancelled,true);assert.equal(r.calls.length,0);
});

test('denied, conflicting and interrupted mutations never become a successful transport result',async()=>{
 for(const [result,status] of [[{error:'Project access denied.'},403],[{error:'Stock has already been used.'},422]]){
  const response=await route(result).post(request('delete'));assert.equal(response.status,status);assert.equal((await response.json()).error,result.error);
 }
 const response=await route(()=>{throw Error('connection failed');}).post(request('receive'));
 assert.equal(response.status,503);assert.match((await response.json()).error,/Check the purchases list/);
});

test('client mutations use independent fetches, retain files and ids, and do not retry uncertain writes',async()=>{
 const calls=[];let resolves=[];
 const api=load('lib/materials/purchase-client.ts',{}, {fetch:(url,options)=>{calls.push({url,options});return new Promise(resolve=>resolves.push(resolve));}});
 const form=new FormData();form.append('item_0_receipt',new File(['pdf'],'Invoice.pdf'));
 const create=api.saveMaterialPurchase(1,form),edit=api.editMaterialPurchase(1,3,new FormData());
 assert.equal(calls.length,2,'a second request does not queue behind a workspace refresh');
 assert.equal(calls[0].url,'/api/projects/1/material-purchases');assert.equal(calls[0].options.credentials,'same-origin');assert.equal(form.get('operation'),'create');
 assert.equal(await calls[0].options.body.get('item_0_receipt').text(),'pdf');assert.equal(calls[1].options.body.get('purchaseId'),'3');
 resolves[0](Response.json({success:true,purchases:[{id:3}]}));resolves[1](Response.json({error:'Stale edit'},{status:422}));
 assert.equal((await create).purchases[0].id,3);assert.equal((await edit).error,'Stale edit');
 const receipt=api.recordMaterialDelivery(1,3,{quantity:5,previous:2,date:'2026-11-27',requestId:'retry-id'});
 assert.equal(calls[2].options.body.get('requestId'),'retry-id');resolves[2](new Response('unavailable',{status:503}));
 assert.match((await receipt).error,/Check the purchases list/);assert.equal(calls.length,3);
 const deletion=api.deleteMaterialPurchase(1,3);assert.equal(calls[3].options.body.get('operation'),'delete');resolves[3](Response.json({success:true}));assert.equal((await deletion).success,true);
});
