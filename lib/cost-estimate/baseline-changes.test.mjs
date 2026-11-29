import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
function load(path, imports = {}) {
 const exports = {};
 runInNewContext(ts.transpileModule(readFileSync(new URL(path,import.meta.url),'utf8'), {
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
 }).outputText, {exports,require:name=>{assert.ok(name in imports,name);return imports[name];}});
 return exports;
}
const model=load('./baseline-model.ts');
const calculate=load('../task-progress/calculate.ts');
const {baselineChanges}=load('./baseline-changes.ts',{'./baseline-model':model,'@/lib/task-progress/calculate':calculate});
const row=(key,patch={})=>({key,parent:null,name:key,start:'2026-11-02',end:'2026-11-04',milestone:false,...patch});
const snapshot=(rows,patch={})=>({schemaVersion:1,rows,links:[],workingDays:[1,2,3,4,5,6],holidays:[],...patch});
const changes=(before,after)=>Array.from(baselineChanges(before,after));

test('unchanged schedules, reordered rows, calendar sets and links produce no differences',()=>{
 const saved=snapshot([row('category:1'),row('task:1',{parent:'category:1'})],{links:[{from:'category:1',to:'task:1'}]});
 const current={...saved,rows:[...saved.rows].reverse(),workingDays:[6,5,4,3,2,1]};
 assert.equal(changes(saved,current).length,0);
});
test('date changes roll up summary dates and use each plan working calendar for duration',()=>{
 const saved=snapshot([row('category:1'),row('task:1',{parent:'category:1'})]);
 const current=snapshot([row('category:1'),row('task:1',{parent:'category:1',start:'2026-11-03',end:'2026-11-06'})]);
 const result=changes(saved,current);
 assert.equal(result.filter(change=>change.field==='Start date').length,2);
 assert.equal(result.find(change=>change.item==='task:1'&&change.field==='Duration').before,'3 working days');
 assert.equal(result.find(change=>change.item==='task:1'&&change.field==='Duration').after,'4 working days');
 assert.equal(saved.rows[0].end,'2026-11-04');
});
test('stable identities distinguish renames, new and removed tasks, milestone changes and phase moves',()=>{
 const saved=snapshot([row('category:1'),row('task:1',{parent:'category:1'}),row('task:2')]);
 const current=snapshot([row('category:1'),row('task:1',{name:'Renamed',milestone:true}),row('task:3')]);
 const result=changes(saved,current);
 for(const field of ['Task name','Phase','Milestone','Added task','Removed task']) assert.ok(result.some(change=>change.field===field),field);
 assert.equal(result.find(change=>change.field==='Milestone').after,'Yes');
 assert.equal(result.find(change=>change.item==='Renamed'&&change.field==='Duration').after,'0 working days');
});
test('dependency changes show predecessor names but a predecessor rename alone is not a new link',()=>{
 const rows=[row('task:1',{name:'Clearing'}),row('task:2',{name:'Excavation'}),row('task:3',{name:'Footings'})];
 const saved=snapshot(rows,{links:[{from:'task:1',to:'task:3'}]});
 const current=snapshot(rows,{links:[{from:'task:2',to:'task:3'}]});
 const result=changes(saved,current).find(change=>change.field==='Predecessors');
 assert.equal(result.before,'Clearing');assert.equal(result.after,'Excavation');
 const renamed={...saved,rows:rows.map(row=>row.key==='task:1'?{...row,name:'Site Clearing'}:row)};
 assert.equal(changes(saved,renamed).filter(change=>change.field==='Predecessors').length,0);
});
test('working days and excluded holidays are compared separately and change task durations',()=>{
 const saved=snapshot([row('task:1')]);
 const current=snapshot([row('task:1')],{workingDays:[1,2,3,4,5],holidays:['2026-11-03']});
 const result=changes(saved,current);
 assert.equal(result.find(change=>change.field==='Duration').after,'2 working days');
 assert.ok(result.some(change=>change.field==='Working days'));
 assert.equal(result.find(change=>change.field==='Excluded holidays').after,'Nov 3, 2026');
});
test('actual progress, costs and assignments do not alter a schedule-only comparison',()=>{
 const saved=snapshot([row('task:1')]);
 const current=snapshot([row('task:1',{completed:true,percentComplete:100,workers:[2],equipment:[4],actualCost:900})]);
 assert.equal(changes(saved,current).length,0);
});
