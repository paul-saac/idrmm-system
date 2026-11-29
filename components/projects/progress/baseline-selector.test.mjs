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
  '@/lib/cost-estimate/baseline-model': model, './gantt-bar-colors': {},
 });
 const props = { projectId:1, initialBaselines, currentRows:[], visible:false, manageOpen:false,
  canSave:true, busy:false, controlsContainer:{}, viewedBaseline:null,
  onManageClose(){props.manageOpen=false;}, onCompare(){}, onManageOpen(){}, onBaselinesChange(value){updates.push(value);}, onViewBaseline(value){ selections.push(value); props.viewedBaseline=value; } };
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
