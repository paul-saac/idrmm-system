import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
import * as model from './purchases-model.ts';

const current={id:8,project_id:1,purchase_date:'2026-11-01',supplier:'Hardware',invoice_number:'INV-8',material_name:'Cement',unit:'bags',quantity:10,received_quantity:3,unit_price:100,price_amount:1000,replenishment_days:3,expected_delivery_date:'2026-11-04',recorded_by:'original',created_at:'2026-11-01T01:00Z',attachments:[{path:'1/invoice.pdf'}],deliveries:[{id:2,quantity:3,received_date:'2026-11-02'}]};
function fixture({authorized=true,read=current,result,error=null}={}) {
 const exports={},updates=[],filters=[];let writing=false,reads=0;
 const query={select(){return this;},eq(key,value){filters.push([writing?'write':'read',key,value]);return this;},is(key,value){filters.push(['write',key,value]);return this;},update(patch){writing=true;updates.push(patch);return this;},async maybeSingle(){if(!writing){reads++;return {data:read,error:null};}return {data:result===undefined?{...current,...updates[0]}:result,error};}};
 const mocks={'@/lib/supabase/server':{createClient:async()=>({from:()=>query})},'@/lib/auth/project-access':{requireProjectPurchaseAccess:async()=>authorized?{id:'admin'}:null},'@/lib/projects/revalidate':{revalidateProjectPaths(){},revalidateReports(){}},'./purchases':{},'./purchases-model':model,'./usage-stock':{},'@/lib/progress-logs/work-date':{},'./purchase-attachments':{}};
 runInNewContext(ts.transpileModule(readFileSync('lib/materials/purchase-actions.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports,FormData,Error,require:key=>{assert.ok(key in mocks,key);return mocks[key];}});
 return {api:exports,updates,filters,reads:()=>reads};
}
function form(purchase=current){
 const f=new FormData();for(const [key,value] of Object.entries({originalVersion:model.purchaseEditVersion(purchase),date:'2026-11-01',item_0_supplier:'Updated supplier',item_0_invoice:'INV-9',item_0_material:'Cement',item_0_unit:'bags',item_0_quantity:'12',item_0_unitPrice:'110',item_0_replenishmentDays:'4',item_0_expectedDate:'2026-12-01'}))f.set(key,value);return f;
}

test('edit updates purchase fields only and returns receipt history without a second purchase or stock deduction',async()=>{
 const f=fixture(),value=form();value.set('item_0_received','999');
 const r=await f.api.editMaterialPurchase(1,8,value);assert.equal(r.success,true);assert.equal(r.purchases[0].amount,1320);
 assert.equal(r.purchases[0].received_quantity,3);assert.equal(r.purchases[0].deliveries,current.deliveries);
 assert.equal(f.updates.length,1);assert.equal(f.updates[0].expected_delivery_date,'2026-12-01');
 for(const field of ['received_quantity','initial_received_date','attachments','receipt_url','receipt_path','recorded_by','created_at','batch_id','project_id'])assert.equal(field in f.updates[0],false,field);
 for(const field of model.PURCHASE_EDIT_FIELDS)assert.ok(f.filters.some(([mode,key])=>mode==='write'&&key===field),field);
 assert.ok(f.filters.some(([mode,key,value])=>mode==='write'&&key==='project_id'&&value===1));
});

test('permissions, missing rows, stale forms and races cannot overwrite another change',async()=>{
 const denied=fixture({authorized:false});assert.match((await denied.api.editMaterialPurchase(1,8,form())).error,/denied/);assert.equal(denied.reads(),0);
 const missing=fixture({read:null});assert.match((await missing.api.editMaterialPurchase(1,8,form())).error,/not found/);
 const stale=fixture(),f=form({...current,quantity:9});assert.match((await stale.api.editMaterialPurchase(1,8,f)).error,/has changed/);assert.equal(stale.updates.length,0);
 const race=fixture({result:null});assert.match((await race.api.editMaterialPurchase(1,8,form())).error,/has changed/);
});

test('invalid edits are rejected without altering received quantities or identities',async()=>{
 for(const [key,value,pattern] of [['item_0_quantity','2',/less than/],['item_0_material','Different material',/cannot be changed/],['item_0_unit','kg',/cannot be changed/],['item_0_replenishmentDays','0',/replenishment/],['item_0_expectedDate','2026-10-31',/expected receipt/],['date','2099-01-01',/future/]]){
  const f=fixture(),data=form();data.set(key,value);assert.match((await f.api.editMaterialPurchase(1,8,data)).error,pattern);assert.equal(f.updates.length,0);
 }
 const f=fixture({error:{code:'22023',message:'Purchase date cannot be after an existing delivery.'}});
 assert.equal((await f.api.editMaterialPurchase(1,8,form())).error,'Purchase date cannot be after an existing delivery.');
});

test('only purchases without receipts may change material identity; full receipt retains original expected date',async()=>{
 const pending={...current,received_quantity:0},f=fixture({read:pending}),data=form(pending);data.set('item_0_material','Sand');data.set('item_0_unit','cu.m.');
 assert.equal((await f.api.editMaterialPurchase(1,8,data)).success,true);assert.equal(f.updates[0].material_name,'Sand');
 const full={...current,received_quantity:10},g=fixture({read:full}),finished=form(full);finished.set('item_0_quantity','10');finished.set('item_0_expectedDate','');
 assert.equal((await g.api.editMaterialPurchase(1,8,finished)).success,true);assert.equal(g.updates[0].expected_delivery_date,current.expected_delivery_date);
});
