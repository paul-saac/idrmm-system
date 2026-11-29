import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
const exports={};
runInNewContext(ts.transpileModule(readFileSync('lib/projects/earned-value.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports});
const calc=exports.calculateEarnedValue;
const row={key:'task:1',parent:null,name:'Clearing',start:'2026-11-02',end:'2026-11-06',milestone:false,plannedCost:10000,plannedQuantity:250,unit:'sq.m.'};
const baseline=(rows=[row])=>({snapshot:{schemaVersion:2,rows,workingDays:[1,2,3,4,5],holidays:[]}});
const actual=(quantity=100)=>({'task:1':{quantity,unit:'sq.m.',loggedDates:['2026-11-04']}});
test('quantity earns frozen planned cost; linear PV follows saved calendar',()=>{
 const result=calc(baseline(),actual(),'2026-11-04');
 assert.equal(result.pv,6000);assert.equal(result.ev,4000);assert.equal(result.sv,-2000);assert.equal(result.spi,2/3);
 assert.equal(calc(baseline(),actual(999),'2026-11-06').ev,10000);
});
test('summary phase is not counted twice, holidays excluded, no spending used',()=>{
 const b=baseline([{...row,key:'category:1',plannedCost:50000},{...row,parent:'category:1'}]);b.snapshot.holidays=['2026-11-03'];
 const result=calc(b,actual(),'2026-11-04');assert.equal(result.pv,5000);assert.equal(result.ev,4000);
});
test('old references, missing quantities, changed scope and units are not fabricated',()=>{
 assert.ok(calc(undefined,actual(),'2026-11-04').reason);
 const old=baseline();old.snapshot.schemaVersion=1;assert.equal(calc(old,actual(),'2026-11-04').ev,null);
 assert.equal(calc(baseline([{...row,plannedQuantity:0}]),actual(),'2026-11-04').ev,null);
 const a=actual();a['task:1'].unit='bags';assert.equal(calc(baseline(),a,'2026-11-04').ev,null);
 assert.equal(calc(baseline(),{},'2026-11-04').ev,null);
});
test('before work starts SPI is unavailable, saved zero work earns zero',()=>{
 const a=actual(0);a['task:1'].loggedDates=[];
 const r=calc(baseline(),a,'2026-11-01');assert.equal(r.pv,0);assert.equal(r.ev,0);assert.equal(r.spi,null);
});
