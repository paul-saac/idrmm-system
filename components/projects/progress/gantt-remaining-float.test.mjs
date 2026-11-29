import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
const source=readFileSync(new URL('./gantt-chart-view.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('gantt.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const declarations=[];
for(const node of ast.statements) if(ts.isVariableStatement(node)) {
 for(const declaration of node.declarationList.declarations) if(['CPM_COLUMN_IDS','RESIZABLE_COLUMN_IDS','COLUMN_LABEL','COLUMN_GROUP','DEFAULT_COLUMN_WIDTHS','MIN_COLUMN_WIDTH'].includes(declaration.name.getText(ast))) declarations.push(declaration.getText(ast));
}
let cell;
function visit(node) {
 if(ts.isCallExpression(node)&&node.expression.getText(ast)==='CPM_COLUMN_IDS.map')cell=node.getText(ast);
 ts.forEachChild(node,visit);
}
visit(ast);assert.ok(cell);
const compile=code=>ts.transpileModule(code,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const constants=declarations.map(text=>'const '+text+';').join('\n');
function render(remaining,options={}) {
 const exports={};
 runInNewContext(compile(constants+'exports.cells='+cell+';'),{
  exports,row:{id:'12'},baselineRowKey:()=> 'task:12',isFiller:false,isGroup:false,columnStyles:{},
  scheduleAnalysis:{dates:{'task:12':{earlyStart:'2026-11-02',earlyFinish:'2026-11-03',lateStart:'2026-11-07',lateFinish:'2026-11-09'}},float:{'task:12':5}},
  tooltipForecast:{taskFloat:remaining===undefined?{}:{'task:12':{remainingWorkingDays:remaining}},reason:'Update the saved progress logs.'},
  require:()=>({jsx:(type,props)=>({type,props}),jsxs:(type,props)=>({type,props})}),...options,
 });
 return exports.cells.find(cell=>cell.props.title?.startsWith('Forecast allowance')||cell.props.title==='Update the saved progress logs.');
}
test('remaining float column renders positive, zero and negative working-day allowance',()=>{
 for(const days of [3,0,-2]) {
  const result=render(days);assert.equal(result.props.children,`${days} days`);
  assert.match(result.props.title,/working days/);
 }
});
test('completed or unavailable forecasts leave remaining float blank with an explanation',()=>{
 assert.equal(render(undefined).props.children,'');
 assert.equal(render(undefined).props.title,'Update the saved progress logs.');
 const exports={};runInNewContext(compile(constants+'exports.labels=COLUMN_LABEL;exports.groups=COLUMN_GROUP;'),{exports});
 assert.equal(exports.labels.remainingFloat,'Forecast Remaining Float');
 assert.equal(exports.groups.remainingFloat,'Critical path');
});
test('existing column preferences keep their selections and hide the new column until selected',()=>{
 const start=source.indexOf('    let hidden: ResizableColumnId[]');
 const end=source.indexOf('    // Restore browser-only preferences',start);
 assert.ok(start>0&&end>start);
 const restore=source.slice(start,end);
 function hidden(stored) {
  const exports={};runInNewContext(compile(constants+restore+'exports.hidden=hidden;'),{
   exports,viewPreferencesKey:'project',window:{localStorage:{getItem:()=>JSON.stringify(stored)}}});return Array.from(exports.hidden);
 }
 assert.ok(hidden(null).includes('remainingFloat'));
 const previous=hidden({columnSettingsVersion:2,hiddenColumns:['priority']});
 assert.ok(previous.includes('remainingFloat'));assert.ok(previous.includes('priority'));assert.ok(!previous.includes('totalFloat'));
 const selected=hidden({columnSettingsVersion:3,hiddenColumns:['priority']});
 assert.ok(!selected.includes('remainingFloat'));assert.ok(selected.includes('priority'));
 assert.ok(hidden({columnSettingsVersion:3,hiddenColumns:['remainingFloat']}).includes('remainingFloat'));
});
