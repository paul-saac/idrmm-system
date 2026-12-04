import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
import * as attachmentsModel from './purchase-attachments.ts';
import {validatePurchaseLines,validatePurchaseDelivery,validateExpectedReceiptDate,validateActualReceiptDate} from './purchases-model.ts';

function actions({authorized=true,replies=[],uploadFailureAt=0}={}) {
 const exports={},writes=[],calls=[],uploads=[],removed=[];
 const storage={upload:async(path,file)=>{uploads.push({path,file});return {error:uploads.length===uploadFailureAt?{message:'upload failed'}:null};},getPublicUrl:path=>({data:{publicUrl:`https://example.com/${path}`}}),remove:async paths=>{removed.push(...paths);return {error:null};}};
 const query={insert(rows){writes.push(rows);return this;},select(){return this;},
  delete(){return this;},eq(){return this;},then(resolve){return Promise.resolve(replies.shift()).then(resolve);}};
 const mocks={
  './purchase-attachments':attachmentsModel,
  '@/lib/supabase/server':{createClient:async()=>({from:()=>query,storage:{from:()=>storage},rpc:async(name,args)=>{calls.push({name,args});return replies.shift();}})},
  '@/lib/auth/project-access':{requireProjectPurchaseAccess:async()=>authorized?{id:'user'}:null},
  '@/lib/projects/revalidate':{revalidateProjectPaths(){},revalidateReports(){}},
  './purchases':{listMaterialPurchases:()=>{throw Error('Unexpected list reload');}},
  './purchases-model':{validatePurchaseLines,validatePurchaseDelivery,validateExpectedReceiptDate,validateActualReceiptDate},
  './usage-stock':{},
  '@/lib/progress-logs/work-date':{},
 };
 runInNewContext(ts.transpileModule(readFileSync(new URL('./purchase-actions.ts',import.meta.url),'utf8'),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
 }).outputText,{exports,FormData,crypto,Error,console:{error(){}},require:name=>{assert.ok(name in mocks,name);return mocks[name];}});
 return {api:exports,writes,calls,uploads,removed};
}
function form() {
 const value=new FormData();
 for(const [key,data] of Object.entries({date:'2026-11-27',itemsCount:'1',item_0_supplier:'Hardware',item_0_material:'Debris sacks',
  item_0_unit:'pcs',item_0_quantity:'4',item_0_unitPrice:'15',item_0_price:'60',item_0_replenishmentDays:'3'}))value.set(key,data);
 return value;
}

test('offline purchase retries recover the original batch without uploading or inserting it again', async () => {
 const offline={ownerId:'user',batchId:crypto.randomUUID()};
 const saved={id:42,amount:60,batch_id:offline.batchId};
 const created=actions({replies:[{data:[],error:null},{data:[saved],error:null}]});
 assert.equal((await created.api.saveMaterialPurchase(1,form(),offline)).success,true);
 assert.equal(created.writes[0][0].batch_id,offline.batchId);

 const replay=actions({replies:[{data:[saved],error:null}]});
 assert.equal((await replay.api.saveMaterialPurchase(1,form(),offline)).purchases[0].id,42);
 assert.equal(replay.writes.length,0);
 assert.equal(replay.uploads.length,0);

 const concurrent=actions({replies:[{data:[],error:null},{data:null,error:{code:'23505'}},{data:[saved],error:null}]});
 assert.equal((await concurrent.api.saveMaterialPurchase(1,form(),offline)).purchases[0].id,42);
 assert.equal((await replay.api.saveMaterialPurchase(1,form(),{...offline,ownerId:'other'})).error,'Project access denied.');
});
test('save returns committed database identities and amounts without reloading the cost estimate or purchases',async()=>{
 const row={id:42,project_id:1,material_name:'Debris sacks',amount:99,price_amount:60};
 const {api,writes}=actions({replies:[{data:[row],error:null}]});
 const result=await api.saveMaterialPurchase(1,form());
 assert.equal(result.success,true);assert.equal(result.purchases[0].id,42);assert.equal(result.purchases[0].amount,60);
 assert.equal(writes.length,1);assert.equal(writes[0][0].received_quantity,4);
});

test('multiple purchase attachments save together with metadata and a compatible first attachment',async()=>{
 const f=actions({replies:[{data:[{id:8,amount:60}],error:null}]}),value=form();
 value.append('item_0_receipt',new File(['pdf'],'invoice.pdf',{type:'application/pdf'}));
 value.append('item_0_receipt',new File(['photo'],'site.png',{type:'image/png'}));
 assert.equal((await f.api.saveMaterialPurchase(1,value)).success,true);
 assert.equal(f.uploads.length,2);assert.equal(f.writes.length,1);assert.equal(f.removed.length,0);
 const row=f.writes[0][0];assert.equal(row.attachments.length,2);assert.equal(row.attachments[0].name,'invoice.pdf');assert.equal(row.attachments[1].type,'image/png');
 assert.equal(row.receipt_url,row.attachments[0].url);assert.equal(row.receipt_path,row.attachments[0].path);
});

test('failed uploads or rejected inserts never silently save purchases without their attachments',async()=>{
 const files=()=>{const value=form();value.append('item_0_receipt',new File(['a'],'a.pdf',{type:'application/pdf'}));value.append('item_0_receipt',new File(['b'],'b.pdf',{type:'application/pdf'}));return value;};
 const upload=actions({uploadFailureAt:2});assert.match((await upload.api.saveMaterialPurchase(1,files())).error,/Could not upload/);
 assert.equal(upload.writes.length,0);assert.deepEqual(upload.removed,[upload.uploads[0].path]);
 const insert=actions({replies:[{data:null,error:{code:'42703',message:'attachments column missing'}}]});
 assert.match((await insert.api.saveMaterialPurchase(1,files())).error,/0172/);assert.equal(insert.writes.length,1);assert.equal(insert.removed.length,2);
 const uncertain=actions({replies:[{data:null,error:{message:'fetch failed'}}]});assert.ok((await uncertain.api.saveMaterialPurchase(1,files())).error);assert.equal(uncertain.removed.length,0,'preserve files if the database commit is uncertain');
 const denied=actions({authorized:false});await denied.api.saveMaterialPurchase(1,files());assert.equal(denied.uploads.length,0);
 const invalid=actions(),value=form();value.append('item_0_receipt',new File(['code'],'bad.html',{type:'text/html'}));assert.match((await invalid.api.saveMaterialPurchase(1,value)).error,/JPG/);assert.equal(invalid.uploads.length,0);
});
test('fallback returns only the successful insert and failures do not produce saved rows',async()=>{
 const {api,writes}=actions({replies:[{data:null,error:{code:'42703',message:'receipt_url missing'}},
  {data:[{id:43,amount:60}],error:null}]});
 const result=await api.saveMaterialPurchase(1,form());
 assert.equal(writes.length,2);assert.equal(result.purchases[0].id,43);
 const failed=actions({replies:[{data:null,error:{code:'23505',message:'duplicate'}}]});
 assert.ok((await failed.api.saveMaterialPurchase(1,form())).error);
});
test('purchase permissions, validation and server stock errors are preserved',async()=>{
 const denied=actions({authorized:false});
 assert.ok((await denied.api.saveMaterialPurchase(1,form())).error);
 assert.ok((await denied.api.deleteMaterialPurchase(1,42)).error);
 assert.equal(denied.writes.length,0);
 const invalid=actions(),value=form();value.set('item_0_quantity','-1');
 assert.ok((await invalid.api.saveMaterialPurchase(1,value)).error);assert.equal(invalid.writes.length,0);
 const guarded=actions({replies:[{error:{code:'22023',message:'Recorded usage depends on this purchase.'}}]});
 assert.equal((await guarded.api.deleteMaterialPurchase(1,42)).error,'Recorded usage depends on this purchase.');
});
test('pending and partial purchase lines do not silently become fully received',async()=>{
 for(const [choice,received] of [['awaiting',0],['partial',2]]){
  const {api,writes}=actions({replies:[{data:[{id:1,amount:60}],error:null}]});const value=form();
  value.set('item_0_deliveryChoice',choice);value.set('item_0_receivedDate','2026-11-27');value.set('item_0_received','2');value.set('item_0_expectedDate','2026-12-01');
  assert.equal((await api.saveMaterialPurchase(1,value)).success,true);
  assert.equal(writes[0][0].received_quantity,received);assert.equal(writes[0][0].initial_received_date,choice==='awaiting'?null:'2026-11-27');
  assert.equal(writes[0][0].expected_delivery_date,'2026-12-01');
 }
 const {api,writes}=actions();const value=form();value.set('item_0_deliveryChoice','invalid');assert.ok((await api.saveMaterialPurchase(1,value)).error);assert.equal(writes.length,0);
});
test('delivery action returns confirmed stock immediately and preserves request identity on retries',async()=>{
 const purchase={id:4,amount:20,price_amount:60,received_quantity:2};
 const {api,calls}=actions({replies:[{data:purchase,error:null},{data:null,error:{code:'40001',message:'This purchase has changed.'}}]});
 const input={quantity:2,previous:0,date:'2026-11-27',requestId:crypto.randomUUID()};
 const result=await api.recordMaterialDelivery(1,4,input);assert.equal(result.purchase.amount,60);assert.equal(result.purchase.received_quantity,2);
 assert.equal(calls[0].args.p_request_id,input.requestId);assert.equal(calls[0].args.p_previous,0);
 assert.equal('p_expected_date' in calls[0].args,false);
 assert.equal((await api.recordMaterialDelivery(1,4,input)).error,'This purchase has changed.');
 assert.ok((await actions({authorized:false}).api.recordMaterialDelivery(1,4,input)).error);
});


test('outstanding purchase expected dates are validated before uploads or writes',async()=>{
 for(const expected of ['', '2026-02-30', '2026-11-26']) {
  const f=actions(),value=form();value.set('item_0_deliveryChoice','awaiting');value.set('item_0_expectedDate',expected);
  value.append('item_0_receipt',new File(['pdf'],'invoice.pdf',{type:'application/pdf'}));
  assert.match((await f.api.saveMaterialPurchase(1,value)).error,/expected receipt date/);
  assert.equal(f.writes.length,0);assert.equal(f.uploads.length,0);
 }
 const f=actions({replies:[{data:[{id:99}],error:null}]}),value=form();value.set('item_0_expectedDate','invalid');
 assert.equal((await f.api.saveMaterialPurchase(1,value)).success,true);
 assert.equal(f.writes[0][0].expected_delivery_date,null,'fully received purchases do not retain hidden expected dates');
});
