import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
function load(file,mocks={}){const exports={};runInNewContext(ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports,require:name=>{assert.ok(name in mocks,name);return mocks[name];}});return exports;}
const progress=load('lib/task-progress/calculate.ts');
const {taskMaterialShortages:calculate}=load('lib/materials/task-availability.ts',{'../task-progress/calculate':progress});
const line=(quantity=20,unit='bags')=>({materialName:'Cement',unit,plannedQuantity:quantity,unitCost:100,amountOverride:null});
const task=(id,lines=[line()])=>({id,name:`Task ${id}`,isMilestone:false,percentComplete:0,plannedStartDate:'2026-11-02',plannedEndDate:'2026-11-04',materialAssignments:lines});
const category=(tasks)=>({...task(1),tasks});
const stock=(balance,unit='bags')=>[{name:'Cement',unit,balance}];
test('shared stock is counted once, not promised to each task',()=>{
 const result=calculate([category([task(1),task(2)])],stock(25),{},{});
 assert.equal(result.length,1);assert.equal(result[0].required,40);assert.equal(result[0].shortage,15);assert.equal(result[0].tasks.length,2);
});
test('saved usage reduces remaining requirement; duplicate planned lines grouped',()=>{
 const result=calculate([category([task(1,[line(10),line(10)])])],stock(8),{1:{cumulativeMaterialUsage:{'cement|bags':5}}},{});
 assert.equal(result[0].required,15);assert.equal(result[0].shortage,7);
});
test('exclude completed work, milestones and parent summaries; include standalone tasks',()=>{
 const done={...task(2),percentComplete:100},milestone={...task(3),isMilestone:true};
 const result=calculate([category([task(4),done,milestone]),{...task(5),tasks:[]}],stock(0),{},{5:{cumulativeMaterialUsage:{'cement|bags':10}}});
 assert.equal(result[0].required,30);assert.equal(result[0].tasks.length,2);
});
test('different units never share stock; receipts without stock do not count; sufficient stock has no alert',()=>{
 assert.equal(calculate([category([task(1)])],stock(100,'kg'),{},{} )[0].shortage,20);
 assert.equal(calculate([category([task(1)])],[],{},{} )[0].stock,0);
 assert.equal(calculate([category([task(1)])],stock(20),{},{} ).length,0);
});


test('potential delay requires overdue pending receipts AND insufficient stock for due unfinished work',()=>{
 const due='2026-11-03',receipts=[{purchaseId:1,expectedDate:due,quantity:20,supplier:'Hardware'}];
 const stocks=[{...stock(5)[0],outstandingReceipts:receipts}];
 const run=(rows=[task(1)],balance=stocks,today='2026-11-04',records={})=>calculate([category(rows)],balance,records,{},today);
 assert.deepEqual([...run()[0].affectedTaskKeys],['task:1']);
 assert.equal(run()[0].overdueReceipts[0].quantity,20);
 assert.equal(run(undefined,undefined,due)[0].affectedTaskKeys.length,0,'due today is not overdue');
 assert.equal(run(undefined,stock(5))[0].affectedTaskKeys.length,0,'no promised date means unknown lateness');
 assert.equal(run([{...task(1),plannedStartDate:'2026-12-01'}])[0].affectedTaskKeys.length,0,'future shortage is not current disruption');
 assert.equal(run([{...task(1),plannedStartDate:null}])[0].affectedTaskKeys.length,0,'unknown task date cannot establish current disruption');
 assert.equal(run(undefined,[{...stocks[0],balance:20}]).length,0,'sufficient stock suppresses the warning even with overdue purchases');
 assert.equal(run([{...task(1),percentComplete:100}]).length,0);
 assert.equal(run(undefined,undefined,undefined,{1:{cumulativeMaterialUsage:{'cement|bags':15}}}).length,0,'saved usage reduces requirement');
 const covered=run([task(1,[line(3)]),{...task(2),plannedStartDate:'2026-12-01'}]);
 assert.equal(covered[0].affectedTaskKeys.length,0,'covering due demand prevents future shortage from producing a current warning');
 const shared=run([task(1,[line(4)]),task(2,[line(4)])]);
 assert.equal(shared[0].affectedTaskKeys.length,2,'shared stock is compared once across simultaneous work');
 assert.equal(run(undefined,[{...stocks[0],unit:'kg'}])[0].affectedTaskKeys.length,0,'never match pending orders with another unit');
});
