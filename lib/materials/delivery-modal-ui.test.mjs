import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
import * as purchasesModel from './purchases-model.ts';
import * as attachmentsModel from './purchase-attachments.ts';
import {attachmentKind} from '../attachments/preview.ts';

const jsx=(type,props)=>({type,props});
const nodes=value=>!value||typeof value!=='object'?[]:Array.isArray(value)?value.flatMap(nodes):[value,...nodes(value.props?.children)];
const text=value=>value==null?'':typeof value!=='object'?String(value):Array.isArray(value)?value.map(text).join(''):text(value.props?.children);
function fixture(canUpdate=true,startRecording=true,receiptUrl='https://example.com/invoice.pdf',attachments,purchaseUpdates={}){
 const states=[],calls=[],saved=[];let cursor=0,resolve,closed=0;
 const react={useId:()=> 'delivery-form',useRef(initial){const key=cursor++;if(!(key in states))states[key]={current:initial};return states[key];},useState(initial){const key=cursor++;if(!(key in states))states[key]=typeof initial==='function'?initial():initial;return [states[key],value=>{states[key]=typeof value==='function'?value(states[key]):value;}];}};
 const mocks={'@/lib/materials/purchase-attachments':attachmentsModel,react,'react/jsx-runtime':{jsx,jsxs:jsx},'lucide-react':{Loader2:'spinner',Package:'package',FileText:'file'},
  '@/components/ui/attachment-viewer':{AttachmentLink:'attachment'},
  'next/image':{default:'thumbnail'},'@/lib/attachments/preview':{attachmentKind},
  '@/components/ui/modal':{Modal:'modal',ModalFooter:'footer',ModalHeaderAddon:'header-addon'},'@/components/ui/date-picker':{DatePicker:'date'},'@/components/ui/required-mark':{RequiredMark:'required'},
  '@/lib/materials/purchases-model':purchasesModel,'@/lib/materials/purchase-client':{recordMaterialDelivery:async(...args)=>{calls.push(args);return new Promise(r=>{resolve=r;});}}};
 const exports={};runInNewContext(ts.transpileModule(readFileSync('components/projects/materials/material-delivery-modal.tsx','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,{exports,crypto,require:name=>{assert.ok(name in mocks,name);return mocks[name];}});
 const purchase={id:7,quantity:100,received_quantity:20,unit:'bag',material_name:'Cement',supplier:'Hardware',unit_price:250,amount:25000,replenishment_days:3,created_at:'2026-11-01T01:00Z',receipt_url:'https://example.com/invoice.pdf',purchase_date:'2026-11-01',expected_delivery_date:'2026-11-05',deliveries:[{id:1,quantity:20,received_date:'2026-11-03',received_by_name:'Stock Manager',created_at:'2026-11-03T01:00Z'}]};
 purchase.receipt_url=receiptUrl;
 purchase.attachments=attachments;
 Object.assign(purchase,purchaseUpdates);
 return {calls,saved,render(){cursor=0;return exports.MaterialDeliveryModal({projectId:1,purchase,canUpdate,startRecording,onSaved:p=>saved.push(p),onClose:()=>{closed++;}});},resolve(value){resolve(value);},closed:()=>closed};
}
test('delivery form locks repeat clicks, uses a spinner until confirmation, and preserves a safe retry id',async()=>{
 const f=fixture();let tree=f.render();assert.equal(tree.props.title,'Record received materials');
 assert.equal(tree.props.description,undefined);assert.equal(nodes(tree).some(n=>n.type==='header-addon'),false);
 assert.match(text(tree),/CementPartially receivedPurchased Nov 1, 2026/);
 assert.doesNotMatch(text(tree),/Expected date/);assert.equal(nodes(tree).find(n=>n.type==='date').props.floating,true);
 nodes(tree).find(n=>n.type==='input').props.onChange({target:{value:'30'}});tree=f.render();
 const submit=()=>nodes(f.render()).find(n=>n.type==='form').props.onSubmit({preventDefault(){}});
 const first=submit();await submit();assert.equal(f.calls.length,1);tree=f.render();assert.ok(nodes(tree).find(n=>n.type==='spinner'));
 f.resolve({error:'Could not confirm delivery.'});await first;tree=f.render();assert.match(text(tree),/Could not confirm delivery/);assert.equal(f.closed(),0);
 const retry=submit();assert.equal(f.calls[0][2].requestId,f.calls[1][2].requestId);
 f.resolve({success:true,purchase:{id:7,received_quantity:50}});await retry;assert.equal(f.saved[0].received_quantity,50);assert.equal(f.closed(),1);
});

test('procurement images have clickable thumbnails and section headings use gray backgrounds without quantity strip',()=>{
 const tree=fixture(false,false,'https://example.com/invoice.jpg?token=sample').render();
 const attachment=nodes(tree).find(n=>n.type==='attachment');
 const image=nodes(attachment).find(n=>n.type==='thumbnail');
 assert.equal(image.props.src,'https://example.com/invoice.jpg?token=sample');
 assert.equal(attachment.props.url,image.props.src);
 assert.equal(nodes(attachment).some(n=>n.type==='span'&&text(n)==='Purchase attachment'),false,'no caption beneath image');
 const headings=nodes(tree).filter(n=>n.type==='h3'&&['Purchase details','Attachments','Received materials history'].includes(text(n)));
 assert.equal(headings.length,3);headings.forEach(n=>assert.match(n.props.className,/bg-zinc-100/));
 assert.equal(nodes(tree).some(n=>n.type==='dt'&&['Purchased','Received','Awaiting receipt'].includes(text(n))),false);
});

test('all saved attachments are displayed separately and retain their original names and types',()=>{
 const files=[{name:'Invoice.pdf',url:'https://example.com/invoice.pdf',path:'1/a.pdf',type:'application/pdf',size:3},{name:'Photo.png',url:'https://example.com/photo.png',path:'1/b.png',type:'image/png',size:5}];
 const tree=fixture(false,false,files[0].url,files).render(),links=nodes(tree).filter(n=>n.type==='attachment');
 assert.equal(links.length,2);assert.equal(links[0].props.name,'Invoice.pdf');assert.equal(links[1].props.type,'image/png');
 assert.equal(nodes(links[1]).find(n=>n.type==='thumbnail').props.src,files[1].url);
});
test('read-only project members see delivery history but cannot submit a delivery',()=>{
 const f=fixture(false),tree=f.render();assert.equal(tree.props.title,'Cement');assert.match(text(tree),/Stock Manager/);assert.equal(nodes(tree).some(n=>n.type==='form'),false);
 assert.equal(tree.props.description,'Purchased Nov 1, 2026');
 assert.equal(text(nodes(tree).find(n=>n.type==='header-addon')),'Partially received');
 assert.equal(nodes(tree).some(n=>n.type==='button'&&n.props['aria-label']==='Record received materials'),false);
 assert.equal(nodes(tree).find(n=>n.type==='attachment').props.url,'https://example.com/invoice.pdf');
});

test('receipt history dates label only the quantities received after the expected date',()=>{
 const deliveries=[
  {id:1,quantity:20,received_date:'2026-11-05',received_by_name:'Stock Manager',created_at:'2026-11-05T01:00Z'},
  {id:2,quantity:80,received_date:'2026-11-08',received_by_name:'Stock Manager',created_at:'2026-11-08T01:00Z'},
 ];
 const tree=fixture(false,false,undefined,undefined,{received_quantity:100,deliveries}).render();
 const rows=nodes(tree).filter(n=>n.type==='tr');
 assert.match(text(rows[1]),/Nov 8, 20263 calendar days late80 bag/);
 assert.doesNotMatch(text(rows[2]),/late/);
});

test('procurement details show costs, replenishment, attachments and receipt history before recording',()=>{
 const f=fixture(true,false);let tree=f.render();
 assert.equal(tree.props.title,'Cement');
 assert.equal(tree.props.description,'Purchased Nov 1, 2026');
 const details=nodes(tree).find(n=>n.type==='dl');
 assert.match(text(details),/SupplierHardwareInvoice numberNot recorded/);
 assert.equal(nodes(tree).some(n=>n.type==='form'),false);
 assert.match(text(tree),/Unit price/);assert.match(text(tree),/25,000\.00/);assert.match(text(tree),/3 working days/);
 assert.match(text(tree),/Received materials history/);assert.match(text(tree),/Stock Manager/);
 assert.equal(nodes(tree).find(n=>n.type==='attachment').props.url,'https://example.com/invoice.pdf');
 const recordButton=nodes(tree).find(n=>n.type==='button'&&n.props['aria-label']==='Record received materials');
 assert.equal(recordButton.props.title,'Record received materials');assert.equal(text(recordButton),'');
 recordButton.props.onClick();tree=f.render();
 assert.equal(tree.props.title,'Record received materials');assert.equal(nodes(tree).some(n=>n.type==='form'),true);
});


test('receipt quantity errors appear below the field at the right and block invalid submissions without native popups',async()=>{
 const f=fixture();let tree=f.render();
 const input=()=>nodes(tree).find(n=>n.props['aria-label']==='Quantity received now');
 const submit=()=>nodes(tree).find(n=>n.type==='form').props.onSubmit({preventDefault(){}});
 assert.equal(input().props.type,'text');assert.equal(input().props.inputMode,'decimal');
 assert.equal(input().props.max,undefined);assert.equal(input().props.min,undefined);assert.equal(input().props.required,undefined);
 await submit();tree=f.render();assert.match(text(nodes(tree).find(n=>n.props.role==='alert')),/Enter quantity received/);assert.equal(f.calls.length,0);
 for(const [value,message] of [['12123',/Only 80 bag still awaiting receipt for this purchase/],['0',/greater than zero/],['-2',/greater than zero/],['not a number',/greater than zero/],['0.0001',/3 decimal places/]]){
  input().props.onChange({target:{value}});tree=f.render();
  const alert=nodes(tree).find(n=>n.props.role==='alert');assert.match(text(alert),message);assert.match(alert.props.className,/text-right text-xs text-red-600/);
  assert.equal(input().props['aria-invalid'],true);assert.equal(input().props['aria-describedby'],alert.props.id);
  await submit();assert.equal(f.calls.length,0);
 }
 input().props.onChange({target:{value:'80'}});tree=f.render();assert.equal(input().props['aria-invalid'],false);assert.equal(nodes(tree).some(n=>n.props.role==='alert'),false);
 const saving=submit();assert.equal(f.calls.length,1);assert.equal(f.calls[0][2].quantity,80);
 f.resolve({success:true,purchase:{id:7,received_quantity:100}});await saving;
});

test('actual receipt allows pre-purchase arrival and shows invalid dates below the field without saving',async()=>{
 const f=fixture();let tree=f.render();
 const picker=()=>nodes(tree).find(n=>n.type==='date');
 const submit=()=>nodes(tree).find(n=>n.type==='form').props.onSubmit({preventDefault(){}});
 assert.equal(picker().props.min,undefined);assert.match(picker().props.max,/^\d{4}-\d{2}-\d{2}$/);
 nodes(tree).find(n=>n.type==='input').props.onChange({target:{value:'5'}});
 for(const date of ['','2099-01-01','2026-02-30']){
  picker().props.onChange(date);tree=f.render();await submit();tree=f.render();
  const alert=nodes(tree).find(n=>n.props.role==='alert');assert.ok(alert);assert.match(alert.props.className,/text-right text-xs text-red-600/);assert.equal(f.calls.length,0);
 }
 picker().props.onChange('2026-10-31');tree=f.render();assert.equal(nodes(tree).some(n=>n.props.role==='alert'),false);
 const saving=submit();assert.equal(f.calls[0][2].date,'2026-10-31');
 f.resolve({success:true,purchase:{id:7,received_quantity:25}});await saving;
});
