import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
function load(file, imports={}) {
 const exports={};
 runInNewContext(ts.transpileModule(readFileSync(new URL(file,import.meta.url),'utf8'),
  {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,
  {exports,setTimeout,require:name=>{assert.ok(name in imports, `Unexpected dependency ${name}`);return imports[name];}});
 return exports;
}
const model=load('../cost-estimate/dependency-model.ts');
const dates=load('../cost-estimate/schedule-dates.ts');
const cpm=load('../cost-estimate/critical-path.ts',{'./schedule-dates':dates});
const linked=load('../cost-estimate/linked-schedules.ts',{'./dependency-model':model,'./schedule-dates':dates});
const {assessProjectSchedule:assess,prepareCompletionSimulation:prepareSimulation}=load('./schedule-assessment.ts',{
 '@/lib/cost-estimate/dependency-model':model,'@/lib/cost-estimate/critical-path':cpm,
 '@/lib/cost-estimate/linked-schedules':linked,
});
const row=(id,props={})=>({id,name:`Task ${id}`,plannedStartDate:'2026-01-05',plannedEndDate:'2026-01-16',percentComplete:50,isMilestone:false,weight:100,tasks:[],...props});
const project={startDate:'2026-01-05',targetEndDate:'2026-01-30',actualEndDate:null,workingDays:[1,2,3,4,5],holidays:[]};
const fixture=(props={})=>{
 const input={project:{...project},categories:[row(1)],taskRecords:{},categoryRecords:{1:{loggedDates:['2026-01-09']}},today:'2026-01-09',...props};
 return {baseline:{slot:0,snapshot:{workingDays:[...input.project.workingDays],holidays:[...input.project.holidays],rows:input.categories.flatMap(category=>[
  {key:`category:${category.id}`,start:category.plannedStartDate,end:category.plannedEndDate},
  ...category.tasks.map(task=>({key:`task:${task.id}`,parent:`category:${category.id}`,start:task.plannedStartDate,end:task.plannedEndDate})),
 ])}},...input};
};

test('Monte Carlo can run before progress and compares with the current finish using calendar and dependency joins',async()=>{
 const input=fixture({today:'2026-01-02',project:{...project,holidays:['2026-01-07']},categoryRecords:{},categories:[
  row(1,{percentComplete:0,plannedEndDate:'2026-01-06'}),
  row(2,{percentComplete:0,plannedEndDate:'2026-01-06'}),
  row(3,{percentComplete:0,plannedStartDate:'2026-01-08',plannedEndDate:'2026-01-08',
   predecessors:[{kind:'category',id:1},{kind:'category',id:2}]}),
 ]});
 input.baseline.snapshot.rows[2].end='2026-01-09';
 const before=JSON.stringify(input);
 const simulation=prepareSimulation(input);
 assert.equal(assess(input).forecastDate,null);
 assert.equal(simulation.referenceDate,'2026-01-08');
 let draws=0;
 const result=await simulation.run(new Map([['category:1',{optimistic:1,likely:2,pessimistic:4}]]),
  ()=>++draws<=720?0:0.999999);
 assert.equal(result.runs,1000);
 assert.equal(result.onTime,720);
 assert.equal(result.rangedTasks,1);
 assert.equal(result.unfinishedTasks,3);
 assert.equal(JSON.stringify(input),before);
});

test('simulation estimates remaining days from saved progress and offers ranges only for unfinished work',async()=>{
 const input=fixture({today:'2026-01-08',categories:[
  row(1,{name:'Phase',tasks:[
   row(2,{percentComplete:100,plannedEndDate:'2026-01-06'}),
   row(3,{percentComplete:50,plannedStartDate:'2026-01-07',plannedEndDate:'2026-01-09'}),
   row(4,{percentComplete:0,isMilestone:true,plannedStartDate:'2026-01-09',plannedEndDate:'2026-01-09'}),
  ]}),
 ],categoryRecords:{},taskRecords:{2:{loggedDates:['2026-01-06']},3:{loggedDates:['2026-01-08']}}});
 const simulation=prepareSimulation(input);
 assert.equal(simulation.tasks.length,1);
 assert.equal(simulation.tasks[0].key,'task:3');
 assert.equal(simulation.tasks[0].duration,2);
 assert.equal(simulation.tasks[0].groupName,'Phase');
 const days={optimistic:1,likely:2,pessimistic:3};
 assert.equal((await simulation.run(new Map([['task:3',days]]),()=>0)).onTime,1000);
 assert.equal((await simulation.run(new Map([['task:3',days]]),()=>0.999999)).onTime,0);
 await assert.rejects(simulation.run(new Map([['task:2',days]])),/duration range/);
 await assert.rejects(simulation.run(new Map([['task:3',{...days,likely:5}]])),/duration range/);
 await assert.rejects(simulation.run(new Map()),/At least one/);
});

test('simulation requires Baseline 0, a valid network and dated, current progress when used',()=>{
 assert.match(prepareSimulation({...fixture(),baseline:null}).reason,/Baseline 0/);
 assert.match(prepareSimulation(fixture({today:'2026-01-20'})).reason,/two working days/);
 assert.match(prepareSimulation(fixture({categoryRecords:{}})).reason,/dated logs/);
 assert.match(prepareSimulation(fixture({categories:[
  row(1,{predecessors:[{kind:'category',id:2}]}),
  row(2,{predecessors:[{kind:'category',id:1}]}),
 ]})).reason,/circular dependency/);
});

test('no Baseline 0 means no rating or forecast, even with target and saved accomplishments',()=>{
 for(const baseline of [null,undefined,{slot:1,snapshot:{workingDays:[1,2,3,4,5],holidays:[],rows:[{end:'2026-01-16'}]}}]){
  const result=assess({...fixture(),baseline});
  assert.equal(result.risk,'unassessed');assert.equal(result.forecastDate,null);assert.match(result.reason,/Baseline 0/);
 }
});

test('current task finish is the reference with or without an optional target',()=>{
 const input=fixture({project:{...project,targetEndDate:null}});
 const result=assess(input);
 assert.equal(result.forecastDate,'2026-01-16');assert.equal(result.referenceKind,'schedule');
 assert.equal(result.referenceDate,'2026-01-16');assert.equal(result.differenceDays,0);
 assert.equal(result.baselineDifferenceDays,0);assert.equal(result.targetDifferenceDays,null);
 input.project.targetEndDate='2026-01-30';
 const withTarget=assess(input);
 assert.equal(withTarget.referenceDate,result.referenceDate);assert.equal(withTarget.risk,result.risk);
 assert.equal(withTarget.differenceDays,0);assert.equal(withTarget.targetDifferenceDays,-14);
});

test('replanning uses current dates and calendar without modifying the saved baseline or accomplishments',()=>{
 const input=fixture({categories:[row(1,{percentComplete:40})]});
 const before=JSON.stringify(input.baseline);
 input.categories[0].plannedStartDate='2026-01-12';input.categories[0].plannedEndDate='2026-01-23';
 input.project.workingDays=[1,2,3,4,5,6,7];
 const result=assess(input);
 assert.equal(result.delayedTasks,0);assert.equal(result.baselineFinish,'2026-01-16');
 assert.equal(result.referenceDate,'2026-01-23');
 assert.equal(JSON.stringify(input.baseline),before);
 assert.equal(result.baselineDifferenceDays,(Date.parse(result.forecastDate)-Date.parse('2026-01-16'))/86400000);
});

test('repeated dependency forecasts leave frozen planned dates, target and saved records unchanged',()=>{
  const input=fixture({categories:[row(1,{percentComplete:20}),row(2,{
    plannedStartDate:'2026-01-19',plannedEndDate:'2026-01-20',percentComplete:0,
    predecessors:[{kind:'category',id:1}],
  })]});
  const before=JSON.stringify(input);
  function freeze(value){if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}return value;}
  freeze(input);
  const first=assess(input);
  const later=assess({...input,today:'2026-01-13'});
  assert.ok(first.taskForecasts['category:2'].forecastStartDate>input.categories[1].plannedStartDate);
  assert.ok(later.forecastDate>first.forecastDate);
  assert.equal(JSON.stringify(input),before);
  assert.equal(input.project.targetEndDate,'2026-01-30');
  assert.equal(input.categories[0].percentComplete,20);
});

test('on-track work forecasts from saved progress without changing the baseline or actual progress',()=>{
  const input=fixture(),before=JSON.stringify(input),result=assess(input);
  assert.equal(result.risk,'low');assert.equal(result.forecastDate,'2026-01-16');assert.equal(result.differenceDays,0);
  assert.equal(JSON.stringify(input),before);
});
test('a delayed task is medium when float is exhausted, and high when it exceeds the schedule',()=>{
  const input=fixture({categories:[row(1,{percentComplete:40}),row(2,{plannedStartDate:'2026-01-21',plannedEndDate:'2026-01-21',isMilestone:true,percentComplete:0})]});
  assert.equal(assess(input).risk,'medium');assert.equal(assess(input).forecastDate,'2026-01-21');
  input.categories.pop();
  assert.equal(assess(input).risk,'high');assert.equal(assess(input).differenceDays,5);
});

test('saving another snapshot or replacing Baseline 0 does not change the current schedule reference or forecast',()=>{
 const input=fixture();const before=assess(input);
 input.baseline.snapshot.rows[0].end='2026-02-27';
 input.baseline.snapshot.workingDays=[6];input.baseline.snapshot.holidays=['2026-01-09'];
 const after=assess(input);
 for(const key of ['risk','forecastDate','differenceDays','referenceDate','delayedTasks'])assert.equal(after[key],before[key]);
 assert.equal(after.baselineFinish,'2026-02-27');
});

test('revised working calendar drives expected task progress rather than the snapshot calendar',()=>{
 const input=fixture({today:'2026-01-06',categories:[row(1,{plannedEndDate:'2026-01-09',percentComplete:35})],categoryRecords:{1:{loggedDates:['2026-01-06']}}});
 assert.equal(assess(input).delayedTasks,0); // 40% expected, gap exactly five points.
 input.project.holidays=['2026-01-09'];
 assert.equal(assess(input).delayedTasks,1); // 50% expected with only four working days.
 assert.equal(input.baseline.snapshot.holidays.length,0);
});
test('successor windows absorb an upstream slip until delays snowball past the available buffer',()=>{
  const input=fixture({today:'2026-01-07',project:{...project,targetEndDate:'2026-01-16'},categories:[
    row(1,{plannedEndDate:'2026-01-08',percentComplete:50}),
    row(2,{plannedStartDate:'2026-01-14',plannedEndDate:'2026-01-16',percentComplete:0,predecessorCategoryId:1}),
  ],categoryRecords:{1:{loggedDates:['2026-01-07']}}});
  assert.equal(assess(input).forecastDate,'2026-01-16');assert.equal(assess(input).risk,'low');
  input.categories[0].percentComplete=20;
  assert.equal(assess(input).forecastDate,'2026-01-28');assert.equal(assess(input).risk,'high');
  assert.equal(input.categories[1].plannedStartDate,'2026-01-14');
});
test('summary finish gates wait for every subtask and start gates do not add a phantom day',()=>{
  const input=fixture({today:'2026-01-05',categories:[row(1,{tasks:[row(11,{plannedEndDate:'2026-01-09',percentComplete:0})]}),
    row(2,{isMilestone:true,plannedEndDate:'2026-01-05',percentComplete:100})],categoryRecords:{2:{loggedDates:['2026-01-05']}}});
  assert.equal(assess(input).forecastDate,'2026-01-09');
  input.categories.push(row(3,{plannedStartDate:'2026-01-12',plannedEndDate:'2026-01-16',percentComplete:0,predecessorCategoryId:1}));
  assert.equal(assess(input).forecastDate,'2026-01-16');
});
test('working days, holidays and zero-duration milestones preserve date semantics',()=>{
  const input=fixture({project:{...project,holidays:['2026-01-12']}});
  assert.equal(assess(input).forecastDate,'2026-01-19');
  input.project.holidays=[];input.categories.push(row(2,{isMilestone:true,percentComplete:0,predecessorCategoryId:1}));
  assert.equal(assess(input).forecastDate,'2026-01-16');
});
test('no records, stale records, missing dates and future entries never produce reassuring ratings or made-up dates',()=>{
  for(const input of [fixture({categoryRecords:{}}),fixture({today:'2026-01-14'}),
    fixture({categories:[row(1,{plannedEndDate:null})]}),fixture({categoryRecords:{1:{loggedDates:['2026-01-12']}}}),
    fixture({project:{...project,workingDays:[]}})]){
    const result=assess(input);assert.equal(result.risk,'unassessed');assert.equal(result.forecastDate,null);
  }
});
test('missing dependencies, cycles, and child-to-containing-group dependencies are explicitly rejected',()=>{
  for(const categories of [[row(1,{predecessorCategoryId:99})],
    [row(1,{predecessorCategoryId:2}),row(2,{predecessorCategoryId:1})],
    [row(1,{tasks:[row(11,{predecessorCategoryId:1})]})]]){
    const result=assess(fixture({categories}));assert.equal(result.risk,'unassessed');assert.equal(result.forecastDate,null);
  }
});
test('zero progress is not automatic accomplishment; fresh zero logs use planned remaining durations',()=>{
  const input=fixture({categories:[row(1,{percentComplete:0})]});
  const result=assess(input);assert.equal(result.forecastDate,'2026-01-23');assert.equal(input.categories[0].percentComplete,0);
  assert.equal(assess(fixture({categories:[row(1,{percentComplete:0})],categoryRecords:{}})).forecastDate,null);
});
test('completed projects use recorded completion and a very slow pace fails safely',()=>{
  const complete=assess(fixture({categories:[row(1,{percentComplete:100})],project:{...project,actualEndDate:'2026-01-09'}}));
  assert.equal(complete.risk,'completed');assert.equal(complete.forecastDate,'2026-01-09');
  const slow=assess(fixture({categories:[row(1,{percentComplete:0.001})]}));
  assert.equal(slow.risk,'unassessed');assert.equal(slow.forecastDate,null);assert.match(slow.reason,/ten years/);
});
test('a large project assesses 1,000 subtasks without treating summary rows as extra work',t=>{
  const tasks=Array.from({length:1000},(_,i)=>row(i+1,{plannedEndDate:'2026-01-09',percentComplete:20}));
  const records=Object.fromEntries(tasks.map(task=>[task.id,{loggedDates:['2026-01-05']}]));
  const start=performance.now();const result=assess(fixture({today:'2026-01-05',categories:[row(1,{tasks})],taskRecords:records,categoryRecords:{}}));
  assert.equal(result.forecastDate,'2026-01-09');assert.equal(result.delayedTasks,0);
  t.diagnostic(`1,000-task calculation: ${Math.round(performance.now()-start)} ms on this test machine`);
});


test('a join waits for the latest of multiple predecessors without summing parallel durations',()=>{
 const input=fixture({today:'2026-01-05',categories:[
  row(1,{plannedEndDate:'2026-01-06',percentComplete:0}),
  row(2,{plannedEndDate:'2026-01-09',percentComplete:0}),
  row(3,{plannedEndDate:'2026-01-06',percentComplete:0,predecessors:[{kind:'category',id:1},{kind:'category',id:2}]}),
 ],categoryRecords:{1:{loggedDates:['2026-01-05']},2:{loggedDates:['2026-01-05']},3:{loggedDates:['2026-01-05']}}});
 assert.equal(assess(input).forecastDate,'2026-01-14');
 assert.equal(input.categories[2].plannedStartDate,'2026-01-05');
});


test('per-task forecasts expose dependency delay and summary rollups using inclusive planned ends',()=>{
 const input=fixture({today:'2026-01-05',categories:[
  row(1,{tasks:[row(11,{plannedEndDate:'2026-01-09',percentComplete:0})]}),
  row(2,{plannedEndDate:'2026-01-06',percentComplete:0,predecessors:[{kind:'category',id:1}]}),
 ],taskRecords:{11:{loggedDates:['2026-01-05']}},categoryRecords:{}});
 const result=assess(input);
 assert.equal(result.taskForecasts['task:11'].forecastDate,'2026-01-12');
 assert.equal(result.taskForecasts['task:11'].differenceDays,3);
 assert.equal(result.taskForecasts['category:1'].forecastDate,'2026-01-12');
 assert.equal(result.taskForecasts['category:1'].differenceDays,3);
 assert.equal(result.taskForecasts['category:2'].forecastDate,result.forecastDate);
 assert.equal(result.taskForecasts['category:2'].differenceDays,8);
 assert.equal(result.taskForecasts['category:1:start'],undefined);
});

test('per-task forecasts stay unavailable for insufficient records and retain recorded completion dates',()=>{
 assert.equal(Object.keys(assess(fixture({categoryRecords:{}})).taskForecasts).length,0);
 const result=assess(fixture({categories:[row(1,{percentComplete:100})]}));
 assert.equal(result.taskForecasts['category:1'].forecastDate,'2026-01-09');
 assert.equal(result.taskForecasts['category:1'].differenceDays,-7);
});


test('forecast starts wait for predecessors and skip holidays; started tasks retain their first log',()=>{
 const input=fixture({today:'2026-01-05',project:{...project,holidays:['2026-01-13']},categories:[
  row(1,{tasks:[row(11,{plannedEndDate:'2026-01-09',percentComplete:0})]}),
  row(2,{plannedEndDate:'2026-01-06',percentComplete:0,predecessors:[{kind:'category',id:1}]}),
 ],taskRecords:{11:{loggedDates:['2026-01-05']}},categoryRecords:{}});
 const result=assess(input);
 assert.equal(result.taskForecasts['category:2'].forecastStartDate,'2026-01-14');
 assert.equal(result.taskForecasts['category:2'].firstRecordedDate,null);
 assert.equal(result.taskForecasts['task:11'].firstRecordedDate,'2026-01-05');
 assert.equal(result.taskForecasts['task:11'].forecastStartDate,null);
 assert.equal(result.taskForecasts['category:1'].firstRecordedDate,'2026-01-05');
 const complete=assess(fixture({categories:[row(1,{percentComplete:100})]}));
 assert.equal(complete.taskForecasts['category:1'].firstRecordedDate,'2026-01-09');
 assert.equal(complete.taskForecasts['category:1'].forecastStartDate,null);
});

// Four days of work plus three days of float, with a separate terminal milestone.
function floatFixture(percent=50) {
 return fixture({today:'2026-01-07',categories:[
  row(1,{name:'Site Clearing',plannedEndDate:'2026-01-08',percentComplete:percent}),
  row(2,{name:'Completion',plannedStartDate:'2026-01-13',plannedEndDate:'2026-01-13',isMilestone:true,percentComplete:0}),
 ],categoryRecords:{1:{loggedDates:['2026-01-07']}}});
}
test('recorded lag absorbed by float is Low, exhausted float is Medium, and a newly controlling path is High',()=>{
 const low=assess(floatFixture());
 assert.equal(low.risk,'low');assert.equal(low.delayedTasks,1);
 assert.equal(low.forecastDate,'2026-01-13');
 assert.deepEqual(JSON.parse(JSON.stringify(low.taskFloat['category:1'])),{
  totalWorkingDays:3,remainingWorkingDays:1,critical:false,delayed:true,
 });
 assert.match(low.reason,/Site Clearing.*within available float/);
 const medium=assess(floatFixture(43));
 assert.equal(medium.risk,'medium');assert.equal(medium.taskFloat['category:1'].remainingWorkingDays,0);
 assert.match(medium.reason,/Site Clearing.*exhausted its float/);
 const high=assess(floatFixture(40));
 assert.equal(high.risk,'high');assert.equal(high.forecastDate,'2026-01-14');
 assert.equal(high.taskFloat['category:1'].remainingWorkingDays,-1);
 assert.equal(high.taskFloat['category:1'].critical,false); // Originally noncritical, now controls completion.
 assert.match(high.reason,/path ending at.*Site Clearing.*beyond/);
});
test('criticality alone does not increase risk; recorded lag on critical work gives Medium if recovery still fits',()=>{
 const input=fixture({today:'2026-01-06',categories:[row(1,{plannedEndDate:'2026-01-09',percentComplete:40})],categoryRecords:{1:{loggedDates:['2026-01-06']}}});
 const low=assess(input);
 assert.equal(low.risk,'low');assert.equal(low.taskFloat['category:1'].critical,true);
 input.categories[0].percentComplete=20;
 input.categoryRecords[1].loggedDates=['2026-01-05']; // Yesterday's pace still finishes Friday, but today's expected progress is 40%.
 const medium=assess(input);
 assert.equal(medium.forecastDate,'2026-01-09');assert.equal(medium.risk,'medium');
 assert.equal(medium.taskFloat['category:1'].critical,true);
 assert.equal(medium.taskFloat['category:1'].remainingWorkingDays,0);
});
test('remaining float excludes weekends and holidays instead of subtracting calendar days',()=>{
 const input=floatFixture();input.project.holidays=['2026-01-12'];
 const result=assess(input);
 assert.equal(result.taskForecasts['category:1'].forecastDate,'2026-01-13');
 assert.equal(result.taskFloat['category:1'].totalWorkingDays,2);
 assert.equal(result.taskFloat['category:1'].remainingWorkingDays,0);
 assert.equal(result.risk,'medium');assert.equal(result.differenceDays,0);
});
test('parallel overruns take the latest finish, never the sum of their delays',()=>{
 const input=floatFixture(40);
 input.categories.push(row(3,{name:'Parallel work',plannedEndDate:'2026-01-08',percentComplete:40}));
 input.categoryRecords[3]={loggedDates:['2026-01-07']};
 const result=assess(input);
 assert.equal(result.risk,'high');assert.equal(result.forecastDate,'2026-01-14');
 assert.equal(result.differenceDays,1);assert.equal(result.taskFloat['category:3'].remainingWorkingDays,-1);
 assert.match(result.reason,/Site Clearing.*Parallel work/);
});
test('completed work cannot create a new Medium warning just because it used to be critical or late',()=>{
 const input=floatFixture(100);
 const result=assess(input);
 assert.equal(result.risk,'low');assert.equal(result.taskFloat['category:1'],undefined);
 assert.equal(result.taskFloat['category:2'].critical,true);
});

test('forecast explanation follows the latest binding predecessor, including a newly slower parallel path',()=>{
 const input=fixture({today:'2026-01-05',categories:[
  row(1,{name:'Slow work',plannedEndDate:'2026-01-06',percentComplete:25}),
  row(2,{name:'Parallel work',plannedEndDate:'2026-01-07',percentComplete:0}),
  row(3,{name:'Final work',plannedStartDate:'2026-01-06',plannedEndDate:'2026-01-07',percentComplete:0,predecessors:[{kind:'category',id:1},{kind:'category',id:2}]}),
 ],categoryRecords:{1:{loggedDates:['2026-01-05']}}});
 const result=assess(input);
 assert.equal(result.forecastDate,'2026-01-12');
 assert.deepEqual(Array.from(result.forecastActivities,row=>row.key),['category:1','category:3']);
 const [slow,final]=result.forecastActivities;
 assert.equal(slow.remainingStartDate,'2026-01-06');assert.equal(slow.forecastDate,'2026-01-08');
 assert.deepEqual(Array.from(final.predecessorKeys),['category:1']);
 assert.equal(final.remainingStartDate,'2026-01-09');assert.equal(final.finishesProject,true);
 assert.equal(slow.finishesProject,false);
});

test('tied parallel branches and multiple final activities all remain visible without serializing their durations',()=>{
 const input=fixture({today:'2026-01-05',categories:[
  row(1,{plannedEndDate:'2026-01-07',percentComplete:0}),
  row(2,{plannedEndDate:'2026-01-07',percentComplete:0}),
  row(3,{plannedStartDate:'2026-01-06',plannedEndDate:'2026-01-07',percentComplete:0,predecessors:[{kind:'category',id:1},{kind:'category',id:2}]}),
  row(4,{plannedEndDate:'2026-01-05',percentComplete:100}),
  row(5,{plannedStartDate:'2026-01-09',plannedEndDate:'2026-01-09',percentComplete:0,isMilestone:true}),
 ],categoryRecords:{4:{loggedDates:['2026-01-05']}}});
 const result=assess(input);
 assert.equal(result.forecastDate,'2026-01-09');
 assert.deepEqual(Array.from(result.forecastActivities,row=>row.key).sort(),['category:1','category:2','category:3','category:5']);
 const join=result.forecastActivities.find(row=>row.key==='category:3');
 assert.deepEqual(Array.from(join.predecessorKeys),['category:1','category:2']);
 assert.deepEqual(Array.from(result.forecastActivities.filter(row=>row.finishesProject),row=>row.key).sort(),['category:3','category:5']);
});

test('a later planned start absorbs an earlier predecessor so that predecessor is not a forecast driver',()=>{
 const input=fixture({today:'2026-01-05',categories:[
  row(1,{plannedEndDate:'2026-01-05',percentComplete:50}),
  row(2,{plannedStartDate:'2026-01-12',plannedEndDate:'2026-01-13',percentComplete:0,predecessors:[{kind:'category',id:1}]}),
 ],categoryRecords:{1:{loggedDates:['2026-01-05']}}});
 const result=assess(input);
 assert.equal(result.forecastDate,'2026-01-13');
 assert.deepEqual(Array.from(result.forecastActivities,row=>row.key),['category:2']);
 assert.equal(result.forecastActivities[0].predecessorKeys.length,0);
});

test('forecast explanation collapses group gates and excludes completed work and non-controlling siblings',()=>{
 const input=fixture({today:'2026-01-05',categories:[
  row(1,{plannedEndDate:'2026-01-05',percentComplete:50}),
  row(2,{plannedStartDate:'2026-01-07',plannedEndDate:'2026-01-08',predecessors:[{kind:'category',id:1}],tasks:[
   row(21,{plannedStartDate:'2026-01-07',plannedEndDate:'2026-01-08',percentComplete:0}),
   row(22,{plannedStartDate:'2026-01-07',plannedEndDate:'2026-01-07',percentComplete:0}),
  ]}),
  row(3,{plannedStartDate:'2026-01-09',plannedEndDate:'2026-01-09',percentComplete:0,predecessors:[{kind:'category',id:2}]}),
 ],categoryRecords:{1:{loggedDates:['2026-01-05']}}});
 const result=assess(input);
 assert.equal(result.forecastDate,'2026-01-09');
 assert.deepEqual(Array.from(result.forecastActivities,row=>row.key),['category:1','task:21','category:3']);
 assert.deepEqual(Array.from(result.forecastActivities[1].predecessorKeys),['category:1']);
 assert.deepEqual(Array.from(result.forecastActivities[2].predecessorKeys),['task:21']);
 input.categories[0].percentComplete=100;
 const completed=assess(input);
 assert.ok(completed.forecastActivities.every(row=>row.key!=='category:1'));
 assert.equal(completed.forecastActivities.find(row=>row.key==='task:21').predecessorKeys.length,0);
});

test('forecast explanation retains predecessors that tie after the non-working-day calendar is applied',()=>{
 // Saturday and Sunday milestones both release their successor on Monday.
 const input=fixture({today:'2026-01-05',categories:[
  row(1,{plannedStartDate:'2026-01-10',plannedEndDate:'2026-01-10',percentComplete:0,isMilestone:true}),
  row(2,{plannedStartDate:'2026-01-11',plannedEndDate:'2026-01-11',percentComplete:0,isMilestone:true}),
  row(3,{plannedStartDate:'2026-01-12',plannedEndDate:'2026-01-12',percentComplete:0,predecessors:[{kind:'category',id:1},{kind:'category',id:2}]}),
  row(4,{plannedEndDate:'2026-01-05',percentComplete:100}),
 ],categoryRecords:{4:{loggedDates:['2026-01-05']}}});
 const result=assess(input);
 assert.equal(result.forecastDate,'2026-01-12');
 assert.deepEqual(Array.from(result.forecastActivities.find(row=>row.key==='category:3').predecessorKeys),['category:1','category:2']);
});

test('unavailable and completed forecasts never invent a remaining controlling chain',()=>{
 for(const input of [fixture({baseline:null}),fixture({categoryRecords:{}}),fixture({categories:[row(1,{percentComplete:100})]})]){
  assert.equal(assess(input).forecastActivities.length,0);
 }
});

test('a same-day finish milestone and its predecessor form one controlling path, not two parallel endpoints',()=>{
 const input=fixture({today:'2026-01-05',categories:[
  row(1,{plannedEndDate:'2026-01-05',percentComplete:50}),
  row(2,{plannedStartDate:'2026-01-05',plannedEndDate:'2026-01-05',percentComplete:0,isMilestone:true,predecessors:[{kind:'category',id:1}]}),
 ],categoryRecords:{1:{loggedDates:['2026-01-05']}}});
 const result=assess(input);
 assert.equal(result.forecastDate,'2026-01-06');
 assert.deepEqual(Array.from(result.forecastActivities,row=>row.key),['category:1','category:2']);
 assert.deepEqual(Array.from(result.forecastActivities.filter(row=>row.finishesProject),row=>row.key),['category:2']);
});
