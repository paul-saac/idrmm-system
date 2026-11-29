import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
const jsx=(type,props)=>({type,props});
function load(file,imports={}){
 const exports={};
 const code=ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 runInNewContext(code,{exports,Date,Map,Set,Intl,require:name=>{
  assert.ok(name in imports,`Unexpected dependency ${name}`);return imports[name];
 }});
 return exports;
}
const dates=load('lib/cost-estimate/schedule-dates.ts');
const input=load('lib/projects/schedule-input.ts',{'@/lib/cost-estimate/schedule-dates':dates});
const baselineModel=load('lib/cost-estimate/baseline-model.ts');
const dependency=load('lib/cost-estimate/dependency-model.ts');
const linked=load('lib/cost-estimate/linked-schedules.ts',{'./dependency-model':dependency,'./schedule-dates':dates});
const cpm=load('lib/cost-estimate/critical-path.ts',{'./schedule-dates':dates});
const assessment=load('lib/projects/schedule-assessment.ts',{'@/lib/cost-estimate/dependency-model':dependency,'@/lib/cost-estimate/critical-path':cpm,'@/lib/cost-estimate/linked-schedules':linked});
const all=value=>!value||typeof value!=='object'?[]:Array.isArray(value)?value.flatMap(all):[value,...all(value.props?.children)];
const text=value=>value==null?'':typeof value==='string'||typeof value==='number'?String(value):Array.isArray(value)?value.map(text).join(''):text(value.props?.children);
const states=[];
const {ProjectHeader}=load('components/projects/project-header.tsx',{
 react:{useMemo:fn=>fn(),useState:value=>{const updates=[];states.push(updates);return [value,next=>updates.push(next)];}},'react/jsx-runtime':{jsx,jsxs:jsx},'lucide-react':{},
 '@/components/icons/edit-icon':{},'@/lib/projects/status':{projectStatusLabel:()=> 'Planning',projectStatusBadgeClasses:()=>''},
 '@/lib/projects/schedule-assessment':assessment,'@/lib/cost-estimate/baseline-model':baselineModel,
 '@/lib/cost-estimate/linked-schedules':linked,
 '@/components/admin/dashboard/calendar-model':{manilaToday:()=> '2026-01-09'},
 '@/components/ui/modal':{},'@/components/offline/offline-project-control':{},
 '@/components/projects/project-weather':{ProjectWeather:function ProjectWeather(){}},
});
const project={id:1,name:'Project',startDate:'2026-01-05',targetEndDate:'2026-01-30',workingDays:[1,2,3,4,5],holidays:[]};
const category={id:1,name:'Task',plannedStartDate:'2026-01-05',plannedEndDate:'2026-01-16',percentComplete:50,weight:100,isMilestone:false,tasks:[]};
const baseline={id:1,slot:0,snapshot:{rows:[{key:'category:1',name:'Task',milestone:false,parent:null,start:'2026-01-05',end:'2026-01-16'}],links:[],workingDays:project.workingDays,holidays:[]}};
test('weather sits between overall progress and project schedule and waits for saved project edits',()=>{
 const tree=ProjectHeader({project:{...project,locationCityId:1700926},categories:[category],categoryRecords:{},taskRecords:{},savingProject:true});
 const strip=all(tree).filter(node=>node.type?.name==='Stat'||node.type?.name==='ProjectWeather');
 assert.deepEqual(strip.map(node=>node.props.label??node.type.name),['Overall progress','ProjectWeather','Project schedule','Delay risk','Forecast completion']);
 assert.equal(strip[1].props.cityId,1700926);
 assert.equal(strip[1].props.savingProject,true);
});
function cards(baselines=[],overrides={}){
 const props={project,categories:[category],categoryRecords:{1:{loggedDates:['2026-01-09']}},taskRecords:{},baselines,...overrides};
 return all(ProjectHeader(props)).filter(node=>node.type?.name==='Stat');
}
test('project creation requires a valid start but permits an omitted target',()=>{
 assert.equal(input.projectScheduleInputError('2026-11-11',null),null);
 for(const start of [null,'','2026-02-30','invalid'])assert.match(input.projectScheduleInputError(start,null),/start date/);
 assert.match(input.projectScheduleInputError('2026-11-11','2026-11-10'),/before/);
 assert.match(input.projectScheduleInputError('2026-11-11','bad'),/target completion/);
 assert.equal(input.projectScheduleInputError('2026-11-11','2026-11-11'),null);
 assert.deepEqual(JSON.parse(JSON.stringify(dates.projectScheduleDates('2026-11-11',null))),{start:'2026-11-11',end:'2026-11-14'});
});
test('before Baseline 0 cards show a working schedule, optional target and explicit unassessed states',()=>{
 const result=cards();
 assert.equal(result[1].props.label,'Project schedule');
 assert.match(text(result[1].props.description),/Baseline not set.*Management target: Jan 30, 2026/);
 assert.match(text(result[2].props.value),/Not assessed/);
 assert.match(text(result[3].props.value),/Not available yet/);
 assert.equal(text(result[2].props.description),'Baseline not set');
 assert.equal(text(result[3].props.description),'Baseline not set');
 const noTarget=cards([],{project:{...project,targetEndDate:null}});
 assert.doesNotMatch(text(noTarget[1].props.description),/Target:/);
});
test('Baseline 0 enables cards but current schedule remains the reference regardless of saved slot dates',()=>{
 const other={...baseline,id:2,slot:1,snapshot:{...baseline.snapshot,rows:[{...baseline.snapshot.rows[0],end:'2026-02-27'}]}};
 assert.match(text(cards([other])[2].props.value),/Not assessed/);
 const result=cards([other,baseline]);
 assert.match(text(result[1].props.description),/Baseline 0 finish: Jan 16, 2026.*Management target: Jan 30, 2026/);
 assert.doesNotMatch(text(result[1].props.description),/Following:/);
 assert.match(text(result[3].props.value),/Jan 16, 2026/);
 assert.match(text(result[3].props.description),/Within the Baseline 0 schedule.*Target: Jan 30, 2026/);
 const missingLogs=cards([baseline],{categoryRecords:{}});
 assert.match(text(missingLogs[3].props.value),/Not available yet/);
});
test('without a management target, forecast cards still compare against the current schedule',()=>{
 const result=cards([baseline],{project:{...project,targetEndDate:null}});
 assert.match(text(result[3].props.description),/Within the Baseline 0 schedule/);
 assert.doesNotMatch(text(result[3].props.description),/Target:/);
});

test('revised task dates immediately update completion comparisons while the original baseline stays saved',()=>{
 const snapshot=JSON.stringify(baseline);
 const revised={...category,plannedEndDate:'2026-01-23'};
 const result=cards([baseline],{categories:[revised],project:{...project,targetEndDate:null}});
 assert.match(text(result[1].props.value),/Jan 23/);
 assert.match(text(result[1].props.description),/Revised schedule \(not saved as a baseline\)/);
 assert.doesNotMatch(text(result[1].props.description),/Following:|Baseline 0 finish/);
 assert.match(text(result[3].props.description),/revised schedule/);
 assert.equal(JSON.stringify(baseline),snapshot);
});

test('a matching revised baseline is named without selecting the newest nonmatching slot',()=>{
 const revised={...category,plannedEndDate:'2026-01-23'};
 const saved={...baseline,id:2,slot:1,snapshot:{...baseline.snapshot,rows:[{...baseline.snapshot.rows[0],end:'2026-01-23'}]}};
 const unrelated={...saved,id:3,slot:2,snapshot:{...saved.snapshot,holidays:['2026-01-19']}};
 const result=cards([baseline,saved,unrelated],{categories:[revised]});
 assert.match(text(result[1].props.description),/Baseline 1 finish: Jan 23, 2026/);
 assert.doesNotMatch(text(result[1].props.description),/Following:|Baseline 0 finish/);
 assert.match(text(result[3].props.description),/Baseline 1 schedule/);
});

test('assessment modal explains the live rating with task float instead of general methodology',()=>{
 function detail(categories,baselines=[baseline]) {
  const tree=ProjectHeader({project,categories,baselines,categoryRecords:{1:{loggedDates:['2026-01-09']}},taskRecords:{}});
  const modal=all(tree).find(node=>node.props?.title==='Project schedule assessment');
  return {content:text(modal.props.children),rows:all(modal.props.children).filter(node=>node.type==='tr')};
 }
 const delayed={...category,name:'Site Clearing',percentComplete:40};
 const terminal=end=>({...category,id:2,name:'Finish',isMilestone:true,percentComplete:0,plannedStartDate:end,plannedEndDate:end});
 const low=detail([delayed,terminal('2026-01-23')]);
 assert.match(low.content,/Why the project is at Low risk/);
 assert.match(low.content,/Forecast completion: Jan 23, 2026.*Scheduled completion: Jan 23, 2026/);
 assert.match(low.content,/Total Float.*Forecast Remaining Float.*Site Clearing.*5 working days.*2 working days/);
 assert.equal(low.rows.length,2); // Header and delayed task; no unrelated terminal activity.
 const medium=detail([delayed,terminal('2026-01-21')]);
 assert.match(medium.content,/Why the project is at Medium risk/);
 assert.match(medium.content,/Site Clearing.*3 working days.*0 working days/);
 const high=detail([delayed]);
 assert.match(high.content,/Why the project is at High risk/);
 assert.match(high.content,/5 calendar days later/);
 assert.match(high.content,/Site Clearing.*0 working days.*-3 working days/);
 for(const row of low.rows) assert.equal(all(row).filter(node=>node.type==='th'||node.type==='td').length,3);
 for(const content of [low.content,medium.content,high.content]) {
  assert.doesNotMatch(content,/How the forecast is calculated|Risk rules|Baseline 0 finish|Latest progress record/);
 }
 const unassessed=detail([delayed],[]);
 assert.match(unassessed.content,/Not assessed.*Baseline not set/);
 assert.equal(unassessed.rows.length,0);
 const onTrack=detail([category]);
 assert.match(onTrack.content,/No unfinished tasks are currently delayed/);
 assert.equal(onTrack.rows.length,0);
});

test('Forecast Completion opens its own explanation and shows remaining work with the binding links',()=>{
 states.length=0;
 const categories=[{...category,name:'Site Clearing'}, {...category,id:2,name:'Final inspection',percentComplete:0,
  plannedStartDate:'2026-01-19',plannedEndDate:'2026-01-20',predecessors:[{kind:'category',id:1}]}];
 const tree=ProjectHeader({project,categories,baselines:[baseline],categoryRecords:{1:{loggedDates:['2026-01-09']}},taskRecords:{}});
 const stats=all(tree).filter(node=>node.type?.name==='Stat');
 stats.find(node=>node.props.label==='Forecast completion').props.onClick();
 assert.deepEqual(states,[[],[true]]);
 stats.find(node=>node.props.label==='Delay risk').props.onClick();
 assert.deepEqual(states,[[true],[true]]);
 const modal=all(tree).find(node=>node.props?.title==='Forecast completion');
 const content=text(modal.props.children);
 assert.match(content,/Jan 20, 2026.*Completion is controlled by Final inspection/);
 assert.match(content,/parallel delays are not added together/);
 assert.match(content,/Activity.*Forecast completion/);
 assert.doesNotMatch(content,/Remaining start|Jan 12, 2026|Jan 19, 2026/);
 assert.match(content,/Site Clearing.*Jan 16, 2026/);
 assert.match(content,/Final inspection.*Waits for: Site Clearing.*Jan 20, 2026/);
 assert.match(content,/does not change the planned schedule or its CPM critical path/);
 assert.doesNotMatch(content,/Delayed task breakdown|Total Float/);
 const rows=all(modal.props.children).filter(node=>node.type==='tr');
 assert.equal(rows.length,3);
 for(const row of rows)assert.equal(all(row).filter(node=>node.type==='th'||node.type==='td').length,2);
 modal.props.onClose();assert.deepEqual(states[1],[true,false]);
});

test('forecast explanation handles missing baselines, missing logs and completed projects without fabricated activities',()=>{
 const detail=props=>{
  const tree=ProjectHeader({project,categories:[category],baselines:[baseline],categoryRecords:{1:{loggedDates:['2026-01-09']}},taskRecords:{},...props});
  const modal=all(tree).find(node=>node.props?.title==='Forecast completion');
  return {content:text(modal.props.children),rows:all(modal.props.children).filter(node=>node.type==='tr')};
 };
 const missing=detail({baselines:[]});assert.equal(missing.content,'Baseline not set');assert.equal(missing.rows.length,0);
 const noLogs=detail({categoryRecords:{}});assert.match(noLogs.content,/save a progress log first/);assert.equal(noLogs.rows.length,0);
 const completed=detail({categories:[{...category,percentComplete:100}]});
 assert.match(completed.content,/All tasks are complete.*No remaining activities to forecast/);assert.equal(completed.rows.length,0);
});
