import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
function compile(file, deps = {}) {
  const exports = {};
  runInNewContext(ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, require: name => deps[name] });
  return exports;
}
const dates = compile('./schedule-dates.ts');
const { calculateCriticalPath: cpm } = compile('./critical-path.ts', { './schedule-dates': dates });
const row = (id, start, end, patch = {}) => ({ key: `task:${id}`, parent: null, name: `Task ${id}`, start, end, milestone: false, completed: false, ...patch });
const context = (rows, links = [], holidays = []) => ({ rows, links: links.map(([from, to]) => ({ from: `task:${from}`, to: `task:${to}` })), workingDays: [1, 2, 3, 4, 5], holidays });

test('parallel paths: backward pass gives shorter path float; analysis never mutates dates', () => {
  const input = context([row(1, '2026-11-02', '2026-11-06'), row(2, '2026-11-02', '2026-11-04'), row(3, '2026-11-09', '2026-11-10')], [[1,3], [2,3]]);
  const before = JSON.stringify(input), result = cpm(input);
  assert.equal(result.error, null);
  assert.equal(result.float['task:1'], 0); assert.equal(result.float['task:2'], 2); assert.equal(result.float['task:3'], 0);
  assert.equal(JSON.stringify(result.criticalLinks), JSON.stringify([{from:'task:1',to:'task:3'}]));
  assert.equal(JSON.stringify(input), before);
});
test('equal parallel paths are both critical', () => {
  const result = cpm(context([row(1, '2026-11-02', '2026-11-04'), row(2, '2026-11-02', '2026-11-04')]));
  assert.equal(result.criticalKeys.length, 2);
});

test('CPM date columns share the forward/backward passes and float on parallel paths', () => {
  const result = cpm(context([row(1,'2026-11-02','2026-11-06'), row(2,'2026-11-02','2026-11-04'), row(3,'2026-11-09','2026-11-10')], [[1,3],[2,3]]));
  assert.equal(result.error,null);
  assert.equal(JSON.stringify(result.dates['task:2']),JSON.stringify({earlyStart:'2026-11-02',earlyFinish:'2026-11-04',lateStart:'2026-11-04',lateFinish:'2026-11-06'}));
  assert.equal(result.float['task:2'],2);
  assert.equal(result.dates['task:3'].earlyStart,'2026-11-09');
  assert.equal(result.dates['task:3'].lateFinish,'2026-11-10');
});

test('calculated dates extend beyond plotted dates and skip holidays and weekends', () => {
  const result = cpm(context([row(1,'2026-11-02','2026-11-06'),row(2,'2026-11-02','2026-11-03')],[[1,2]],['2026-11-09']));
  assert.equal(result.error,null);
  assert.equal(result.dates['task:2'].earlyStart,'2026-11-10');
  assert.equal(result.dates['task:2'].earlyFinish,'2026-11-11');
  assert.equal(result.dates['task:2'].lateFinish,'2026-11-11');
});

test('milestones retain a single event date and summary/error rows have no invented dates', () => {
  const result=cpm(context([row(10,null,null,{key:'category:10'}),row(1,'2026-11-02','2026-11-06',{parent:'category:10'}),row(2,'2026-11-06','2026-11-06',{milestone:true})],[[1,2]]));
  assert.equal(result.error,null);
  assert.equal(result.dates['task:2'].earlyStart,'2026-11-06');
  assert.equal(result.dates['task:2'].earlyFinish,'2026-11-06');
  assert.equal(result.dates['task:2'].lateFinish,'2026-11-06');
  assert.equal(result.dates['category:10'],undefined);
  assert.equal(Object.keys(cpm(context([row(1,null,null)])).dates).length,0);
});
test('only driving links are critical, even when both endpoints have zero float', () => {
  const result = cpm(context([
    row(1,'2026-11-02','2026-11-03'), row(2,'2026-11-04','2026-11-05'), row(3,'2026-11-06','2026-11-09'),
  ], [[1,2],[2,3],[1,3]]));
  assert.equal(result.criticalKeys.length,3);
  assert.equal(JSON.stringify(result.criticalLinks),JSON.stringify([{from:'task:1',to:'task:2'},{from:'task:2',to:'task:3'}]));
});
test('phase dates roll up from subtasks even when stored phase dates are missing or stale', () => {
  const children = [row(1,'2026-11-02','2026-11-06',{parent:'category:10'}),row(2,'2026-11-02','2026-11-04',{parent:'category:10'})];
  for (const parent of [row(10,null,null,{key:'category:10'}),row(10,'2026-10-01','2027-04-15',{key:'category:10'})]) {
    const input=context([parent,...children]), before=JSON.stringify(input), result=cpm(input);
    assert.equal(result.error,null); assert.equal(result.float['task:1'],0); assert.equal(result.float['task:2'],2);
    assert.equal(JSON.stringify(input),before);
  }
  const result=cpm(context([row(1,null,null,{name:'Missing task dates'})]));
  assert.match(result.error,/Missing task dates/);
});
test('plotted waiting time is respected; holidays and weekends are excluded from float', () => {
  const input = context([row(1, '2026-11-02', '2026-11-03'), row(2, '2026-11-09', '2026-11-10')], [[1,2]], ['2026-11-05']);
  assert.equal(cpm(input).float['task:1'], 2);
});
test('summary gates do not double count phase duration; milestones are zero duration', () => {
  const rows = [row(10, '2026-11-02', '2026-11-06', {key:'category:10'}), row(1, '2026-11-02', '2026-11-06', {parent:'category:10'}), row(2, '2026-11-02', '2026-11-04', {parent:'category:10'}), row(3, '2026-11-06', '2026-11-06', {milestone:true})];
  const input = context(rows); input.links = [{from:'category:10',to:'task:3'}];
  const result = cpm(input);
  assert.equal(result.error, null); assert.equal(result.float['task:2'], 2);
  assert.equal(result.float['task:3'], 0); assert.equal(result.criticalKeys.includes('category:10'), false);
});
test('cycles, missing dependencies, invalid dates and empty work calendars never highlight tasks', () => {
  const rows = [row(1, '2026-11-02', '2026-11-03'), row(2, '2026-11-04', '2026-11-05')];
  for (const input of [context(rows, [[1,2],[2,1]]), context(rows, [[8,2]]), context([row(1,null,null)]), {...context(rows),workingDays:[]}]) {
    const result = cpm(input); assert.ok(result.error); assert.equal(result.criticalKeys.length, 0);
  }
  assert.equal(cpm(context([])).error, null);
});
test('schedule changes recalculate float and completed progress does not alter planned CPM', () => {
  const a = row(1,'2026-11-02','2026-11-04'), b = row(2,'2026-11-02','2026-11-06');
  assert.equal(cpm(context([a,b])).float[a.key],2);
  assert.equal(cpm(context([{...a,end:'2026-11-09'},b])).float[b.key],1);
  assert.equal(cpm(context([{...a,completed:true},b])).float[a.key],2);
});
test('toolbar marks critical live bars and driving connectors for full red styling', () => {
  const source = readFileSync(new URL('../../components/projects/progress/gantt-chart-view.tsx',import.meta.url),'utf8');
  assert.match(source,/Show critical path/);
  assert.match(source,/type="checkbox" checked=\{showCriticalPath\}/);
  assert.match(source,/checked:border-zinc-900 focus-visible:ring-2/);
  assert.match(source,/h-\[6px\] w-\[6px\].*bg-zinc-900 opacity-0 peer-checked:opacity-100/);
  assert.match(source,/node.toggleAttribute\("data-gantt-critical"/);
  assert.match(source,/\[selectedBarIds, calendarView, baselineView, criticalPath\]/);
  const css=readFileSync(new URL('../../app/globals.css',import.meta.url),'utf8');
  assert.match(css,/\[data-critical-path\] \[data-gantt-critical\] rect\._31ERP/);
  assert.match(css,/stroke: #dc2626 !important/);
  assert.match(css,/fill: #dc2626 !important/);
  assert.match(css,/\[data-gantt-critical-link\] > path/);
  assert.match(css,/marker-end: var\(--gantt-critical-arrow\)/);
  assert.match(source,/node.toggleAttribute\("data-gantt-critical-link"/);
  assert.match(source,/data-critical-path=\{showCriticalPath \? successorArrowId : undefined\}/);
});
