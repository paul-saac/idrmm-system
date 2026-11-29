import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';

const nodes=value=>!value||typeof value!=='object'?[]:Array.isArray(value)?value.flatMap(nodes):[value,...nodes(value.props?.children)];
const text=value=>value==null?'':typeof value==='string'||typeof value==='number'?String(value):Array.isArray(value)?value.map(text).join(''):text(value.props?.children);
function mount(props){
 const state=[];let cursor=0;
 const hooks={useState(initial){const i=cursor++;if(!(i in state))state[i]=typeof initial==='function'?initial():initial;return[state[i],value=>{state[i]=typeof value==='function'?value(state[i]):value;}];},useMemo:fn=>fn(),useRef:value=>({current:value}),useEffect(){},useLayoutEffect(){}};
 const exports={},jsx=(type,props)=>({type,props});
 const code=ts.transpileModule(readFileSync('components/ui/date-picker.tsx','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 runInNewContext(code,{exports,Date,Intl,require:name=>name==='react'?hooks:name==='react/jsx-runtime'?{jsx,jsxs:jsx}:{} });
 const render=()=>{cursor=0;return exports.DatePicker(props);};
 nodes(render()).find(n=>n.props?.['aria-label']===props.ariaLabel).props.onClick();
 return{render,calendar:()=>nodes(render()).find(n=>n.props?.role==='dialog')};
}

test('calendar disables dates outside its range and cannot bypass bounds through Today or a date handler',()=>{
 const chosen=[];const picker=mount({ariaLabel:'Work date',value:'2026-11-25',min:'2026-11-24',max:'2026-11-26',onChange:value=>chosen.push(value)});
 const days=nodes(picker.calendar()).filter(n=>n.type==='button'&&n.props['aria-pressed']!==undefined);
 assert.deepEqual(days.filter(n=>!n.props.disabled).map(text),['24','25','26']);
 const before=days.find(n=>text(n)==='23');before.props.onClick();assert.deepEqual(chosen,[]);
 days.find(n=>text(n)==='25').props.onClick();assert.deepEqual(chosen,['2026-11-25']);
 const restricted=mount({ariaLabel:'Work date',value:'1980-01-02',min:'1980-01-01',max:'1980-01-03',onChange:value=>chosen.push(value)});
 const today=nodes(restricted.calendar()).find(n=>n.type==='button'&&text(n)==='Today');
 assert.equal(today.props.disabled,true);today.props.onClick();assert.deepEqual(chosen,['2026-11-25']);
});

test('floating work-date calendar has standard text sizing and larger day targets without changing the input size',()=>{
 const picker=mount({ariaLabel:'Work date',value:'2026-11-25',floating:true,className:'h-9 w-full'});
 assert.match(picker.calendar().props.className,/w-72/);assert.match(picker.calendar().props.className,/--text-xs:0.75rem/);
 const day=nodes(picker.calendar()).find(n=>n.type==='button'&&n.props['aria-pressed']!==undefined);assert.match(day.props.className,/h-9/);
 assert.match(nodes(picker.render()).find(n=>n.props?.['aria-label']==='Work date').props.className,/h-9 w-full/);
});


test('empty or out-of-range calendars open within the allowed months, without blocking valid past receipt dates',()=>{
 const future=mount({ariaLabel:'Expected receipt date',value:'',min:'2099-03-10',onChange(){}});
 assert.equal(nodes(future.calendar()).find(n=>n.props['aria-label']==='Calendar month').props.value,2);
 assert.equal(nodes(future.calendar()).find(n=>n.props['aria-label']==='Calendar year').props.value,2099);
 const props={ariaLabel:'Expected receipt date',value:'2026-11-27',min:'2026-12-02',onChange(){}};
 const stale=mount(props);
 assert.equal(nodes(stale.calendar()).find(n=>n.props['aria-label']==='Calendar month').props.value,11);
 const chosen=[],past=mount({ariaLabel:'Expected receipt date',value:'2026-11-27',min:'2026-11-26',onChange:value=>chosen.push(value)});
 const days=nodes(past.calendar()).filter(n=>n.type==='button'&&n.props['aria-pressed']!==undefined);
 const enabled=days.find(n=>text(n)==='27');assert.equal(enabled.props.disabled,false);enabled.props.onClick();assert.deepEqual(chosen,['2026-11-27']);
 const adjacent=mount({ariaLabel:'Expected receipt date',value:'2026-11-28',min:'2026-11-28',onChange(){}});
 const nextMonth=nodes(adjacent.calendar()).filter(n=>n.type==='button'&&n.props['aria-pressed']!==undefined).find(n=>text(n)==='1'&&!n.props.disabled);
 assert.ok(nextMonth);assert.match(nextMonth.props.className,/text-zinc-500/);
});
