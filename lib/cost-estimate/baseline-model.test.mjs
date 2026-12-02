import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
const exports = {};
runInNewContext(ts.transpileModule(readFileSync(new URL('./baseline-model.ts',import.meta.url),'utf8'), {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports});
const {baselineRows,baselineComparison,baselineComparisonTimeline,baselineDay}=exports;
const row=(key,patch={})=>({key,parent:null,name:key,start:'2026-11-03',end:'2026-11-04',milestone:false,...patch});

test('summary dates follow children without changing original snapshot',()=>{
 const original=[row('category:1'),row('task:1',{parent:'category:1',start:'2026-11-02',end:'2026-11-06'})];
 const result=baselineRows(original);
 assert.equal(result[0].start,'2026-11-02');assert.equal(result[0].end,'2026-11-06');
 assert.equal(original[0].start,'2026-11-03');assert.equal(original[0].end,'2026-11-04');
});
test('stable keys compare saved versions, including renamed tasks and tasks found in only one snapshot',()=>{
 const saved=[{snapshot:{rows:[row('task:1'),row('task:2')]}},{snapshot:{rows:[row('task:1',{name:'Renamed'}),row('task:4',{milestone:true})]}}];
 const result=baselineComparison(saved);
 assert.equal(result[0].saved[0].name,'task:1');
 assert.equal(result[0].saved[1].name,'Renamed');
 assert.equal(result.find(item=>item.row.key==='task:2').saved[1],undefined);
 assert.equal(result.find(item=>item.row.key==='task:4').saved[1].milestone,true);
 assert.equal(new Set(result.map(item=>item.row.key)).size,result.length);
 assert.equal(baselineComparison([]).length,0);
});

test('Day, Month and Year generate different calendar ticks even when the chart hits its minimum width',()=>{
 const rows = [row('task:1',{start:'2026-12-28',end:'2027-01-05'}),row('task:2',{start:'2028-10-01',end:null})];
 const day = baselineComparisonTimeline(rows,'Day');
 const month = baselineComparisonTimeline(rows,'Month');
 const year = baselineComparisonTimeline(rows,'Year');
 assert.equal(day.start,baselineDay('2026-12-27'));
 assert.equal(day.ticks[0].next-day.ticks[0].day,1);
 assert.deepEqual(Array.from(month.ticks,tick=>tick.day),['2026-12-01','2027-01-01'].map(baselineDay));
 assert.deepEqual(Array.from(year.ticks,tick=>tick.day),['2026-01-01','2027-01-01'].map(baselineDay));
 assert.equal(month.width,year.width);
 assert.equal(month.start+month.days,baselineDay('2027-02-01'));
 assert.equal(year.start+year.days,baselineDay('2028-01-01'));
 assert.equal(baselineComparisonTimeline([rows[1]],'Day'),null);
});
test('date comparison uses UTC calendar days across month and year boundaries',()=>{
 assert.equal(baselineDay('2027-01-02')-baselineDay('2026-12-30'),3);
 assert.equal(baselineDay('2026-11-06')-baselineDay('2026-11-04'),2);
});

test('eleven slots start with Baseline 0 and latest version is chosen by identity',()=>{
 assert.equal(exports.baselineSlotName(0),'Baseline 0');assert.equal(exports.baselineSlotName(10),'Baseline 10');
 const records=[{id:4,slot:1},{id:8,slot:0},{id:2,slot:0},{id:9,slot:null}];
 assert.equal(exports.latestBaselineSlot(records,0).id,8);
 assert.equal(exports.latestBaselineSlot(records,10),undefined);
});

test('schedule labels match full saved schedules and ignore live actual progress',()=>{
 const current={rows:[row('category:1'),row('task:1',{parent:'category:1',completed:true})],links:[{from:'category:2',to:'task:1'}],workingDays:[1,2,3,4,5],holidays:['2026-11-30']};
 const saved={id:2,slot:1,snapshot:{...current,rows:current.rows.map(({completed:_completed,...rest})=>rest)}};
 const newer={...saved,id:3,slot:2,snapshot:{...current,workingDays:[1,2,3,4,5,6]}};
 const pick=value=>exports.matchingScheduleBaseline(value,[saved,newer]);
 assert.equal(pick(current).slot,1);
 assert.equal(pick({...current,rows:[...current.rows].reverse(),workingDays:[5,4,3,2,1]}).slot,1);
 for(const patch of [{links:[]},{holidays:[]},{rows:[row('category:1')]},
  {rows:current.rows.map(item=>({...item,end:'2026-11-06'}))}])assert.equal(pick({...current,...patch}),undefined);
 assert.equal(exports.matchingScheduleBaseline(current,[saved,{...saved,id:4,slot:3}]).slot,3);
 assert.equal(saved.id,2);
});
