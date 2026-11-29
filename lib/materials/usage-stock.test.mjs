import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
import {offlineStockLimits,offlineStockError} from '../../public/offline/material-stock.js';

function load(file, dependencies = {}) {
 const exports={};
 runInNewContext(ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports,Map,Number,Math,require:name=>{assert.ok(name in dependencies,name);return dependencies[name];}});
 return exports;
}
const {validateMaterialUsage,materialUsageLimit,materialStocksForWorkDate}=load('lib/materials/usage-stock.ts',{'./purchases-model':load('lib/materials/purchases-model.ts')});
const stocks=[{name:'Cement',unit:'bag',received:10,balance:3}];
const row=(quantity,name='Cement',unit='bag')=>({name,unit,quantity});

test('past-date availability excludes later receipts and reserves future recorded usage',()=>{
 const purchase=(date,quantity)=>({id:1,material_name:'Cement',unit:'bag',purchase_date:date,quantity,received_quantity:quantity});
 const usage=(date,quantity)=>({materialName:'Cement',unit:'bag',entryDate:date,quantity});
 assert.equal(materialStocksForWorkDate([purchase('2026-11-10',10)],[],'2026-11-08').length,0);
 const receipts=[purchase('2026-11-01',10),purchase('2026-11-10',10)];
 assert.equal(materialStocksForWorkDate(receipts,[],'2026-11-08')[0].balance,10);
 assert.equal(materialStocksForWorkDate(receipts,[usage('2026-11-09',8)],'2026-11-08')[0].balance,2);
 assert.equal(materialStocksForWorkDate(receipts,[usage('2026-11-11',15)],'2026-11-08')[0].balance,5);
 const saved=[usage('2026-11-08',5),usage('2026-11-09',3)];
 assert.equal(materialUsageLimit(materialStocksForWorkDate(receipts,saved,'2026-11-08'),'Cement','bag',[row(5)]).available,7);
});

test('usage requires received stock, matches units, combines duplicates and credits only the edited log',()=>{
 assert.equal(validateMaterialUsage(stocks,[row(3)]),null);
 assert.match(validateMaterialUsage(stocks,[row(4)]),/only 3/);
 assert.match(validateMaterialUsage(stocks,[row(1,'Cement','kg')]),/not recorded/);
 assert.match(validateMaterialUsage([{...stocks[0],received:0,balance:10}],[row(1)]),/not recorded/);
 assert.match(validateMaterialUsage(stocks,[row(2),row(2,' cement ',' BAG ')]),/only 3/);
 assert.equal(validateMaterialUsage(stocks,[row(8)],[row(5)]),null);
 assert.match(validateMaterialUsage(stocks,[row(9)],[row(5)]),/only 8/);
 assert.equal(materialUsageLimit(stocks,'Cement','bag',[row(5)]).available,8);
 assert.equal(validateMaterialUsage([], [row(0)]),null,'no material usage must not block other progress');
 for(const quantity of [-1,NaN,Infinity,0.0001]) assert.match(validateMaterialUsage(stocks,[row(quantity)]),/3 decimal/);
 assert.equal(validateMaterialUsage(stocks,[row(0.125)]),null);
});

test('multiple site arrivals use actual dates online and in downloaded copies',()=>{
 const p={id:1,material_name:'Cement',unit:'bag',purchase_date:'2026-11-01',quantity:100,received_quantity:60,
  deliveries:[{quantity:20,received_date:'2026-11-03'},{quantity:40,received_date:'2026-11-06'}]};
 assert.equal(materialStocksForWorkDate([p],[],'2026-11-02')[0].balance,0);
 assert.equal(materialStocksForWorkDate([p],[],'2026-11-03')[0].balance,20);
 assert.equal(materialStocksForWorkDate([p],[],'2026-11-06')[0].balance,60);
 const usage=[{materialName:'Cement',unit:'bag',entryDate:'2026-11-04',quantity:15}];
 assert.equal(materialStocksForWorkDate([p],usage,'2026-11-03')[0].balance,5,'future committed usage stays reserved');
 const project={id:1,ownerId:'owner',preparedAt:'2026-11-06T00:00Z',materialStocks:[{name:'Cement',unit:'bag',received:60,balance:45}],
  stockReceipts:p.deliveries.map(r=>({name:'Cement',unit:'bag',quantity:r.quantity,date:r.received_date})),
  stockUsage:[{name:'Cement',unit:'bag',entryDate:'2026-11-04',quantity:15,itemKey:'task-1'}]};
 const limit=(date,key='task-2',entries=[])=>offlineStockLimits(project,entries,key,date)[0];
 assert.equal(limit('2026-11-02').received,0);assert.equal(limit('2026-11-02').balance,0);
 assert.equal(limit('2026-11-03').balance,5);assert.equal(limit('2026-11-04','task-1').balance,20);
 assert.equal(limit('2026-11-06').balance,45);
 const queued={ownerId:'owner',projectId:1,kind:'task',itemId:3,workDate:'2026-11-03',capturedAt:'2026-11-06T01:00Z',status:'pending',input:{materialsUsed:[row(4)]}};
 assert.equal(limit('2026-11-03','task-2',[queued]).balance,1);
});

test('site receipts before invoice recording supply stock from arrival, never before arrival',()=>{
 const purchase={id:1,material_name:'Cement',unit:'bag',purchase_date:'2026-11-05',quantity:100,received_quantity:20,
  deliveries:[{quantity:20,received_date:'2026-11-03'}]};
 assert.equal(materialStocksForWorkDate([purchase],[],'2026-11-02').length,0);
 assert.equal(materialStocksForWorkDate([purchase],[],'2026-11-03')[0].balance,20);
 assert.equal(materialStocksForWorkDate([purchase],[{materialName:'Cement',unit:'bag',entryDate:'2026-11-04',quantity:5}],'2026-11-03')[0].balance,15);
});

test('offline stock reserves queued usage across tasks without releasing pending reductions',()=>{
 const project={id:'device-copy',projectId:1,ownerId:'owner',preparedAt:'2026-11-20T00:00Z',materialStocks:stocks,
  stockUsage:[{...row(5),itemKey:'task-1',entryDate:'2026-11-20'}]};
 const queued=(itemId,quantity,status='pending')=>({ownerId:'owner',projectId:1,kind:'task',itemId,workDate:'2026-11-20',capturedAt:'2026-11-21T00:00Z',synchronizedAt:'2026-11-21T00:00Z',status,input:{materialsUsed:[row(quantity)]}});
 const limits=(entries,key='task-2')=>offlineStockLimits(project,entries,key,'2026-11-20');
 assert.equal(limits([], 'task-1')[0].balance,8);
 assert.equal(limits([queued(1,2)])[0].balance,3,'unconfirmed reduction cannot release stock');
 assert.equal(limits([queued(1,2,'synced')])[0].balance,6);
 assert.equal(limits([queued(3,2)])[0].balance,1);
 assert.equal(limits([{...queued(3,2),ownerId:'different'}])[0].balance,3);
 assert.equal(limits([{...queued(3,2,'synced'),synchronizedAt:'2026-11-19T00:00Z'}])[0].balance,3);
 assert.match(offlineStockError(limits([queued(3,2)]),{materialsUsed:[row(2)]}),/only 1/);
 assert.match(offlineStockError(stocks,{materialsUsed:[row(2)],unplannedMaterials:[row(2)]}),/only 3/);
 assert.equal(offlineStockError(stocks,{materialsUsed:[row(3)]}),null);
});
