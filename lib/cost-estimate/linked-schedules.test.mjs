import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const compile=(file,deps={})=>{const exports={};runInNewContext(ts.transpileModule(readFileSync(new URL(file,import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports,require:name=>deps[name]});return exports;};
const dates=compile('./schedule-dates.ts'), dependency=compile('./dependency-model.ts');
const {linkedScheduleChanges: cascade}=compile('./linked-schedules.ts',{'./schedule-dates':dates,'./dependency-model':dependency});
const row=(id,start,end,patch={})=>({key:`task:${id}`,parent:null,name:`Task ${id}`,start,end,milestone:false,completed:false,...patch});
const context=(rows,links=[],holidays=[])=>({rows,links:links.map(([from,to])=>({from:`task:${from}`,to:`task:${to}`})),workingDays:[1,2,3,4,5],holidays});
const edit=(r,start,end)=>({kind:r.key.split(':')[0],id:Number(r.key.split(':')[1]),start,end,previousStart:r.start,previousEnd:r.end});
const plain=value=>JSON.parse(JSON.stringify(value));
test('chain moves immediately forward and backward, preserves durations and unrelated tasks',()=>{
 const a=row(1,'2026-11-02','2026-11-03'), b=row(2,'2026-11-04','2026-11-05'), c=row(3,'2026-11-06','2026-11-09'), detached=row(4,'2026-11-02','2026-11-12');
 const ctx=context([a,b,c,detached],[[1,2],[2,3]]), original=plain(ctx);
 const result=cascade(ctx,[edit(a,'2026-11-04','2026-11-05')]);
 assert.deepEqual(plain(result.map(r=>[r.id,r.start,r.end])),[[1,'2026-11-04','2026-11-05'],[2,'2026-11-06','2026-11-09'],[3,'2026-11-10','2026-11-11']]);
 assert.deepEqual(plain(ctx),original);
 const earlier=cascade(ctx,[edit(a,'2026-10-29','2026-10-30')]);
 assert.equal(earlier.find(r=>r.id===2).start,'2026-11-02');
});
test('parallel paths wait for latest predecessor and keep intentional gaps',()=>{
 const a=row(1,'2026-11-02','2026-11-03'), b=row(2,'2026-11-02','2026-11-06'), c=row(3,'2026-11-11','2026-11-12');
 const ctx=context([a,b,c],[[1,3],[2,3]]);
 assert.equal(cascade(ctx,[edit(a,'2026-11-03','2026-11-04')]).length,1);
 const result=cascade(ctx,[edit(b,'2026-11-03','2026-11-09')]);
 assert.equal(result.find(r=>r.id===3).start,'2026-11-12');
});
test('holidays, explicit multi-selection, milestones and earlier constraint snapping',()=>{
 const a=row(1,'2026-11-02','2026-11-05'),b=row(2,'2026-11-06','2026-11-09'),m=row(3,'2026-11-09','2026-11-09',{milestone:true});
 const ctx=context([a,b,m],[[1,2],[2,3]],['2026-11-10']);
 const result=cascade(ctx,[edit(a,'2026-11-03','2026-11-06'),edit(b,'2026-11-09','2026-11-11')]);
 assert.equal(result.find(r=>r.id===2).start,'2026-11-09','selected successor is not shifted twice');
 assert.equal(result.find(r=>r.id===3).start,'2026-11-11');
 const snapped=cascade(ctx,[edit(b,'2026-11-03','2026-11-04')]);
 assert.equal(snapped.length,0,'invalid early edit snaps back to the unchanged original schedule');
 const holiday=cascade(ctx,[edit(a,'2026-11-06','2026-11-09')]);
 assert.equal(holiday.find(r=>r.id===1).end,'2026-11-12','moving keeps all four original working days');
 assert.equal(holiday.find(r=>r.id===2).start,'2026-11-13');
 assert.equal(holiday.find(r=>r.id===2).end,'2026-11-16');
});
test('summary incoming gates shift children and outgoing gates wait for every child',()=>{
 const a=row(1,'2026-11-02','2026-11-03'), group=row(20,null,null,{key:'category:20'});
 const x=row(2,'2026-11-04','2026-11-05',{parent:group.key}),y=row(3,'2026-11-06','2026-11-09',{parent:group.key}),z=row(4,'2026-11-10','2026-11-11');
 const ctx=context([a,group,x,y,z]);ctx.links=[{from:a.key,to:group.key},{from:group.key,to:z.key}];
 const result=cascade(ctx,[edit(a,'2026-11-04','2026-11-05')]);
 assert.deepEqual(plain(result.map(r=>[r.id,r.start,r.end])),[[1,'2026-11-04','2026-11-05'],[2,'2026-11-06','2026-11-09'],[3,'2026-11-10','2026-11-11'],[4,'2026-11-12','2026-11-13']]);
});
test('completed work, cycles, missing dates and stale edits reject without changing source',()=>{
 const a=row(1,'2026-11-02','2026-11-03'),b=row(2,'2026-11-04','2026-11-05',{completed:true});
 assert.throws(()=>cascade(context([a,b],[[1,2]]),[edit(a,'2026-11-04','2026-11-05')]),/already complete/);
 assert.throws(()=>cascade(context([a,b],[[1,2],[2,1]]),[edit(a,'2026-11-04','2026-11-05')]),/circular/);
 assert.throws(()=>cascade(context([a,{...b,start:null}],[[1,2]]),[edit(a,'2026-11-04','2026-11-05')]),/Set the planned dates/);
 assert.throws(()=>cascade(context([a]),[{...edit(a,'2026-11-04','2026-11-05'),previousStart:'2026-11-01'}]),/changed/);
});
test('rapid queued moves recalculate from the optimistic successor positions',()=>{
 const a=row(1,'2026-11-02','2026-11-03'),b=row(2,'2026-11-04','2026-11-05'),ctx=context([a,b],[[1,2]]);
 const first=cascade(ctx,[edit(a,'2026-11-04','2026-11-05')]);
 for(const change of first){const r=ctx.rows.find(r=>r.key===`${change.kind}:${change.id}`);r.start=change.start;r.end=change.end;}
 const second=cascade(ctx,[edit(a,'2026-11-06','2026-11-09')]);
 assert.equal(second.find(r=>r.id===2).start,'2026-11-10');
 assert.equal(second.find(r=>r.id===2).previousStart,'2026-11-06');
});
test('unlinked parent rollups do not stop children or selected phases moving earlier',()=>{
 const group=row(20,null,null,{key:'category:20'}),a=row(1,'2026-11-09','2026-11-10',{parent:group.key}),b=row(2,'2026-11-11','2026-11-12',{parent:group.key});
 const ctx=context([group,a,b],[[1,2]]);
 const changes=cascade(ctx,[edit(a,'2026-11-02','2026-11-03'),edit(b,'2026-11-04','2026-11-05')]);
 assert.equal(changes.find(r=>r.id===1).start,'2026-11-02');assert.equal(changes.find(r=>r.id===2).start,'2026-11-04');
});
test('a thousand linked tasks reschedule without recursion or duplicate rows',()=>{
 const rows=Array.from({length:1000},(_,i)=>row(i+1,'2026-11-02','2026-11-02',{milestone:true}));
 const ctx=context(rows,rows.slice(1).map((_,i)=>[i+1,i+2]));
 const changes=cascade(ctx,[edit(rows[0],'2026-11-03','2026-11-03')]);
 assert.equal(changes.length,1000);assert.equal(new Set(changes.map(r=>r.id)).size,1000);
});

test('bar moves snap weekend starts forward and retain the original working duration',()=>{
 const a=row(1,'2026-11-02','2026-11-04'); // Three working days.
 for(const [start,end,expectedStart,expectedEnd] of [
  ['2026-11-06','2026-11-08','2026-11-06','2026-11-10'],
  ['2026-11-07','2026-11-09','2026-11-09','2026-11-11'],
  ['2026-11-08','2026-11-10','2026-11-09','2026-11-11'],
  ['2026-10-31','2026-11-02','2026-11-02','2026-11-04'],
 ]){
  const changes=cascade(context([a]),[edit(a,start,end)]);
  if(expectedStart===a.start&&expectedEnd===a.end) assert.equal(changes.length,0,'snapping back is a no-op');
  else assert.deepEqual(plain(changes.map(r=>[r.start,r.end])),[[expectedStart,expectedEnd]]);
 }
});

test('holiday and custom working-day settings are used for dropped tasks and milestones',()=>{
 const a=row(1,'2026-11-02','2026-11-04');
 const changes=cascade(context([a],[],['2026-11-09','2026-11-10']),[edit(a,'2026-11-07','2026-11-09')]);
 assert.deepEqual(plain(changes.map(r=>[r.start,r.end])),[['2026-11-11','2026-11-13']]);
 const m=row(2,'2026-11-02','2026-11-02',{milestone:true});
 assert.equal(cascade(context([m]),[edit(m,'2026-11-08','2026-11-08')])[0].start,'2026-11-09');
 const ctx=context([a]);ctx.workingDays=[2,4,6];
 assert.deepEqual(plain(cascade(ctx,[edit(a,'2026-11-08','2026-11-10')]).map(r=>[r.start,r.end])),[['2026-11-10','2026-11-10']]);
 const allDays=context([m]);allDays.workingDays=[1,2,3,4,5,6,7];
 assert.equal(cascade(allDays,[edit(m,'2026-11-08','2026-11-08')])[0].start,'2026-11-08','working Sundays stay selectable');
});

test('resizing trims a non-working finish and advances a non-working start',()=>{
 const a=row(1,'2026-11-02','2026-11-04');
 assert.equal(cascade(context([a]),[edit(a,'2026-11-02','2026-11-08')])[0].end,'2026-11-06');
 const b=row(2,'2026-11-02','2026-11-12');
 assert.deepEqual(plain(cascade(context([b]),[edit(b,'2026-11-08','2026-11-12')]).map(r=>[r.start,r.end])),[['2026-11-09','2026-11-12']]);
 const h=context([a],[],['2026-11-05']);
 assert.equal(cascade(h,[edit(a,'2026-11-02','2026-11-05')]).length,0,'a finish on a holiday snaps back without a new change');
});

test('snapped moves propagate dependencies and survive the server recalculation unchanged',()=>{
 const a=row(1,'2026-11-02','2026-11-04'),b=row(2,'2026-11-05','2026-11-06');
 const ctx=context([a,b],[[1,2]],['2026-11-09']);
 const preview=cascade(ctx,[edit(a,'2026-11-07','2026-11-09')]);
 assert.deepEqual(plain(preview.map(r=>[r.id,r.start,r.end])),[[1,'2026-11-10','2026-11-12'],[2,'2026-11-13','2026-11-16']]);
 const saved=cascade(ctx,preview.filter(r=>!r.automatic));
 assert.deepEqual(plain(saved),plain(preview));
});

test('server action normalizes raw non-working drops before the atomic save',async()=>{
 const a=row(1,'2026-11-02','2026-11-04'),b=row(2,'2026-11-05','2026-11-06');
 const ctx=context([a,b],[[1,2]],['2026-11-09']);
 const calls=[];
 const {moveSelectedSchedules}=compile('./schedule-actions.ts',{
  './schedule-dates':dates,'./linked-schedules':{linkedScheduleChanges:cascade},
  '@/lib/auth/project-access':{requireProjectAccess:async()=>({id:'pm'}),requireProjectPlanningAccess:async()=>({id:'pm'})},
  '@/lib/projects/revalidate':{revalidateProjectPaths(){}},
  '@/lib/supabase/server':{createClient:async()=>({rpc:async(name,args)=>{
   calls.push({name,args});
   return name==='linked_schedule_context'?{data:{context:ctx,version:'v1'}}:{error:null};
  }})},
 });
 const result=await moveSelectedSchedules(1,[edit(a,'2026-11-07','2026-11-09')]);
 assert.equal(result.success,true);
 assert.deepEqual(calls.map(call=>call.name),['linked_schedule_context','apply_linked_schedule_changes']);
 assert.deepEqual(plain(calls[1].args.p_changes.map(r=>[r.id,r.start,r.end])),[[1,'2026-11-10','2026-11-12'],[2,'2026-11-13','2026-11-16']]);
 assert.equal(calls[1].args.p_version,'v1');
});
