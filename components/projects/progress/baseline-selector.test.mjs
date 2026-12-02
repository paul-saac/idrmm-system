import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';

function load(path, imports = {}) {
 const exports = {};
 const source = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
 }).outputText;
 runInNewContext(source, { exports, Date, document: { addEventListener(){}, removeEventListener(){} }, require: name => {
  assert.ok(name in imports, `Unexpected dependency ${name}`);
  return imports[name];
 }});
 return exports;
}
const model = load('../../../lib/cost-estimate/baseline-model.ts');
function elements(tree) {
 if (!tree || typeof tree !== 'object') return [];
 if (Array.isArray(tree)) return tree.flatMap(elements);
 return [tree, ...elements(tree.props?.children)];
}
function harness(initialBaselines, clearAction = async () => ({cleared:true})) {
 const states = [], effects = [], selections = [], updates = [], clears = [];
 let cursor = 0, reads = 0, writes = 0;
 const { BaselineComparisonView } = load('./baseline-comparison-view.tsx', {
  react: {
   useState(value) { const index = cursor++; if (!(index in states)) states[index] = typeof value === 'function' ? value() : value;
    return [states[index], next => { states[index] = typeof next === 'function' ? next(states[index]) : next; }]; },
   useEffect(callback) { effects.push(callback); }, useMemo: callback => callback(),
   useRef(value) { const index=cursor++; if (!(index in states)) states[index]={current:value}; return states[index]; },
  },
  'react/jsx-runtime': jsx, 'react-dom': {createPortal: children => children},
  'lucide-react': {}, '@/components/ui/modal': {},
  '@/components/ui/confirm-dialog': {ConfirmDialog:'confirm-dialog'},
  '@/lib/cost-estimate/baseline-actions': {
   listScheduleBaselines() { reads++; return Promise.resolve(initialBaselines); },
   saveScheduleBaseline() { writes++; throw new Error('Viewing must not save'); },
   clearScheduleBaseline(...args) { clears.push(args); return clearAction(...args); },
  },
  '@/lib/cost-estimate/baseline-model': model,
 });
 const props = { projectId:1, initialBaselines, hasScheduleRows:false, visible:false, manageOpen:false,
  canSave:true, busy:false, controlsContainer:{}, viewedBaseline:null,
  onManageClose(){props.manageOpen=false;}, onBaselinesChange(value){updates.push(value);}, onViewBaseline(value){ selections.push(value); props.viewedBaseline=value; } };
 const render = () => { cursor=0; effects.length=0; return elements(BaselineComparisonView(props)); };
 const open = () => { const tree=render(); tree.find(node=>node.props?.['aria-haspopup']==='menu').props.onClick(); return render(); };
 return { render, open, selections, effects, updates, clears, props, calls:()=>({reads,writes}) };
}
const saved = { id:9, project_id:1, slot:0, name:'Baseline', created_at:'2026-11-25T09:47:00Z', snapshot:{rows:[]} };

test('saved slots are selectable on the first render after reload, without a client fetch', () => {
 const ui=harness({baselines:[saved]});
 const menu=ui.open().filter(node=>node.props?.role==='menuitemcheckbox');
 assert.equal(menu.length,11);
 assert.equal(menu[0].props.disabled,false);
 assert.equal(menu[1].props.disabled,true);
 for(const effect of ui.effects) effect();
 assert.deepEqual(ui.calls(),{reads:0,writes:0});
});
test('selecting and deselecting a baseline only changes the displayed overlay', () => {
 const ui=harness({baselines:[saved]});
 ui.open().find(node=>node.props?.role==='menuitemcheckbox').props.onClick();
 assert.equal(ui.selections[0],saved);
 const selected=ui.open().find(node=>node.props?.role==='menuitemcheckbox');
 assert.equal(selected.props['aria-checked'],true);
 selected.props.onClick();
 assert.equal(ui.selections[1],null);
 assert.deepEqual(ui.calls(),{reads:0,writes:0});
});

test('comparison displays only numbered baselines, keeps each slot color, and changes the calendar at every zoom',()=>{
 const rows = [
  {key:'task:1',name:'Footings',parent:null,start:'2026-11-03',end:'2026-11-05',milestone:false},
  {key:'task:2',name:'Rebar',parent:null,start:'2026-11-05',end:'2026-11-06',milestone:false},
 ];
 const baseline0 = {...saved,snapshot:{rows}};
 const baseline1 = {...baseline0,id:10,slot:1,name:'Baseline 1'};
 const legacy = {...baseline0,id:11,slot:null,name:'Unnumbered'};
 const ui = harness({baselines:[legacy,baseline1,baseline0]});
 ui.props.visible = true;
 const compare = () => elements(ui.render().find(node=>node.props?.['aria-label']==='Baseline comparison'));
 const bars = (slot) => compare().filter(node=>node.type==='button' && node.props['aria-label']?.startsWith(`Baseline ${slot}:`));
 const text = (nodes) => nodes.flatMap(node=>[node.props.children].flat().filter(value=>typeof value==='string')).join(' ');
 const zoom = label => compare().find(node=>node.type==='button' && node.props.children===label);

 assert.equal(ui.render().some(node=>node.props?.['aria-label']==='Show baseline'),false);
 assert.equal(compare().filter(node=>node.type==='input').length,2);
 assert.doesNotMatch(text(compare()),/Current schedule|Unnumbered|\? Dec/);
 assert.match(text(compare()),/Baseline 0.*Saved/);
 const savedColor = bars(1)[0].props.style.backgroundColor;
 compare().find(node=>node.type==='input' && !node.props.checked).props.onChange();
 assert.equal(bars(0).length,2);
 assert.equal(bars(1).length,2);
 assert.equal(bars(0)[0].props.style.backgroundColor,bars(0)[1].props.style.backgroundColor);
 assert.notEqual(bars(0)[0].props.style.backgroundColor,savedColor);
 assert.ok(bars(1).every(node=>node.props.style.backgroundColor===savedColor));

 for (const [mode, label] of [['Day','Nov 3'],['Year','2026'],['Month','Nov 2026']]) {
  zoom(mode).props.onClick();
  assert.equal(zoom(mode).props['aria-pressed'],true);
  assert.ok(compare().some(node=>node.type==='span' && node.props.children===label && node.props.title));
  assert.equal(bars(1)[0].props.style.backgroundColor,savedColor);
 }
 assert.deepEqual(ui.calls(),{reads:0,writes:0});
});

const clearButton=ui=>ui.render().find(node=>node.type==='button' && node.props.children==='Clear baseline');
const confirmation=ui=>ui.render().find(node=>node.type==='confirm-dialog');
test('clearing asks for confirmation, clears only the chosen slot and immediately removes its overlay',async()=>{
 const other={...saved,id:10,slot:1};
 const ui=harness({baselines:[saved,other]}); ui.props.manageOpen=true; ui.props.viewedBaseline=saved;
 clearButton(ui).props.onClick();
 assert.equal(ui.clears.length,0,'opening confirmation never writes');
 assert.match(confirmation(ui).props.message,/forecasts will be unavailable/);
 confirmation(ui).props.onCancel(); assert.equal(confirmation(ui).props.open,false);
 clearButton(ui).props.onClick(); await confirmation(ui).props.onConfirm();
 assert.deepEqual(ui.clears,[[1,0,9]]);
 assert.equal(ui.updates[0].length,1); assert.equal(ui.updates[0][0],other);
 assert.equal(ui.selections.at(-1),null);
 const menu=ui.open().filter(node=>node.props.role==='menuitemcheckbox');
 assert.equal(menu[0].props.disabled,true);assert.equal(menu[1].props.disabled,false);
 assert.deepEqual(ui.calls(),{reads:0,writes:0});
});
test('failed clear preserves the baseline and repeated clicks while pending send only one request',async()=>{
 let resolve;
 const ui=harness({baselines:[saved]},()=>new Promise(r=>{resolve=r;}));ui.props.manageOpen=true;
 clearButton(ui).props.onClick();const pending=confirmation(ui).props.onConfirm();
 assert.equal(confirmation(ui).props.pending,true);
 await confirmation(ui).props.onConfirm();confirmation(ui).props.onCancel();
 assert.equal(ui.clears.length,1);assert.equal(confirmation(ui).props.open,true);
 resolve({error:'This baseline slot changed.'});await pending;
 assert.equal(confirmation(ui).props.pending,false);assert.match(confirmation(ui).props.error,/slot changed/);
 assert.equal(ui.updates.length,0);assert.equal(ui.selections.length,0);
 assert.equal(clearButton(ui).props.disabled,false);
});
test('read-only users have no clear action and empty slots cannot be cleared',()=>{
 const ui=harness({baselines:[]});assert.equal(clearButton(ui).props.disabled,true);
 ui.props.canSave=false;assert.equal(clearButton(ui),undefined);
});
