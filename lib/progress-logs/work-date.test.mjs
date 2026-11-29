import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
const exports={};
const calendar={};
runInNewContext(ts.transpileModule(readFileSync('lib/task-progress/calculate.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{exports:calendar,Date,Set});
runInNewContext(ts.transpileModule(readFileSync('lib/progress-logs/work-date.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{exports,Date,Set,require:()=>calendar});
const {workDateError,taskLogDayLabel}=exports;
test('work dates accept today and past dates, but reject future, malformed and nonexistent days',()=>{
 for(const date of ['2026-11-27','2026-11-03','2024-02-29'])assert.equal(workDateError(date,'2026-11-27'),null,date);
 for(const date of ['2026-11-28','2026-02-29','2026-11-31','11/03/2026','','1979-12-31'])assert.ok(workDateError(date,'2026-11-27'),date);
});
test('task days count inclusively from planned start, including missed working days',()=>{
 const label=date=>taskLogDayLabel('Site Clearing','2026-11-23',date,[1,2,3,4,5],[]);
 assert.equal(label('2026-11-23'),'Day 1 - Site Clearing');
 assert.equal(label('2026-11-25'),'Day 3 - Site Clearing');
 assert.equal(label('2026-11-30'),'Day 6 - Site Clearing');
});

test('task days exclude project non-working weekdays and holidays',()=>{
 const label=date=>taskLogDayLabel('Footings','2026-11-23',date,[1,2,3,4,5],['2026-11-24']);
 assert.equal(label('2026-11-25'),'Day 2 - Footings');
 assert.equal(label('2026-11-30'),'Day 5 - Footings');
 assert.equal(taskLogDayLabel('Footings','2026-11-23','2026-11-29',[1,2,3,4,5],[]),'Day 5 - Footings');
});

test('missing, invalid or revised future starts never invent a Day 0 or negative task day',()=>{
 assert.equal(taskLogDayLabel('Task',null,'2026-11-25',[1,2,3,4,5],[]),'Task');
 assert.equal(taskLogDayLabel('Task','2026-02-30','2026-11-25',[1,2,3,4,5],[]),'Task');
 assert.match(taskLogDayLabel('Task','2026-11-26','2026-11-25',[1,2,3,4,5],[]),/Before planned start/);
 assert.match(taskLogDayLabel('Task','2026-11-29','2026-11-29',[1,2,3,4,5],[]),/Non-working day/);
});

test('past actual work is allowed before or after the plan, including non-working dates, but never in the future',()=>{
 assert.equal(workDateError('2026-11-22','2026-11-27'),null);
 assert.equal(workDateError('2026-11-23','2026-11-27'),null);
 assert.equal(workDateError('2026-11-27','2026-11-27'),null);
 assert.match(workDateError('2026-11-28','2026-11-27'),/future/);
});
