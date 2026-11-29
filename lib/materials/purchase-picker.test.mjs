import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';

const jsx=(type,props)=>({type,props});
function load(file,imports={},globals={}) {
 const exports={};
 const code=ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 runInNewContext(code,{exports,FormData,URL,...globals,require:name=>{
  assert.ok(name in imports,`Unexpected dependency ${name}`);return imports[name];
 }});
 return exports;
}
const model=load('lib/materials/purchases-model.ts');
const attachmentsModel=load('lib/materials/purchase-attachments.ts');
const stockModel=load('lib/materials/usage-stock.ts',{'./purchases-model':model});
const nodes=value=>!value||typeof value!=='object'?[]:Array.isArray(value)?value.flatMap(nodes)
 :value.type==='modal'&&!value.props.open?[]:[value,...nodes(value.props?.children)];
const text=value=>value==null?'':typeof value==='string'||typeof value==='number'?String(value)
 :Array.isArray(value)?value.map(text).join(''):text(value.props?.children);
function hooks() {
 const states=[];let cursor=0;
 return {reset:()=>{cursor=0;},react:{useId:()=> 'purchase',useEffect(){},useMemo:fn=>fn(),useRef(initial){
  const slot=cursor++;if(!(slot in states))states[slot]={current:initial};return states[slot];
 },useState(initial){
  const slot=cursor++;if(!(slot in states))states[slot]=typeof initial==='function'?initial():initial;
  return [states[slot],value=>{states[slot]=typeof value==='function'?value(states[slot]):value;}];
 }}};
}
const line=(id,name,unit,plannedQuantity=2)=>({id,materialName:name,unit,plannedQuantity,unitCost:125.5});
const categories=[{id:1,name:'Site works',isMilestone:false,materialAssignments:[],tasks:[
 {id:2,name:'Demolition',isMilestone:false,materialAssignments:[line(1,'Diamond Cutting Discs (Concrete)','pcs'),line(2,'Heavy Duty Debris Sacks','pcs',80)]},
 {id:3,name:'Debris hauling',isMilestone:false,materialAssignments:[line(3,'Heavy Duty Debris Sacks','pcs',20)]},
 {id:4,name:'Complete',isMilestone:true,materialAssignments:[line(4,'Hidden milestone material','bag')]},
]},{id:2,name:'Mobilization',isMilestone:false,materialAssignments:[line(1,'Safety PPE','sets',4),line(2,'','bag'),line(3,'Missing unit',null)],tasks:[]}];
const stock={key:'heavy duty debris sacks:pcs',name:'Heavy Duty Debris Sacks',unit:'pcs',purchased:10,received:10,used:10,balance:0,status:'out_of_stock',statusLabel:'Out of stock',replenishmentDays:3};

test('planned picker uses exact breakdown materials, retains task context, and excludes milestones and blank descriptions',()=>{
 const before=JSON.stringify(categories),options=model.plannedPurchaseMaterials(categories);
 assert.equal(options.length,5);
 assert.equal(new Set(options.map(row=>row.key)).size,options.length);
 assert.equal(options[0].name,'Diamond Cutting Discs (Concrete)');
 assert.equal(options[0].unit,'pcs');
 assert.equal(options[0].unitPrice,125.5);
 assert.equal(options[0].taskName,'Demolition');
 assert.equal(options[0].phaseName,'Site works');
 assert.equal(options.find(row=>row.name==='Safety PPE').phaseName,null);
 assert.equal(options.filter(row=>row.name==='Heavy Duty Debris Sacks').length,2);
 assert.equal(JSON.stringify(categories),before);
});

test('picker searches planned task rows, prevents selecting a missing unit, and keeps stock-only callers working',()=>{
 const state=hooks(),chosen=[];
 const {MaterialStockPickerModal:Picker}=load('components/projects/materials/material-stock-picker-modal.tsx',{
  '@/lib/materials/purchase-attachments':attachmentsModel,
  react:state.react,'react/jsx-runtime':{jsx,jsxs:jsx},'lucide-react':{},
  '@/components/ui/modal':{Modal:'modal',ModalFooter:'footer'},'@/components/ui/empty-state':{EmptyState:'empty'},
 });
 const props={open:true,stocks:[stock],plannedMaterials:model.plannedPurchaseMaterials(categories),onSelectPlanned:row=>chosen.push(row),onSelect:row=>chosen.push(row),onClose(){}};
 const render=(value=props)=>{state.reset();return Picker(value);};
 let tree=render();
 assert.match(text(tree),/Planned materials.*From stock/);
 const missing=nodes(tree).find(node=>node.type==='tr'&&text(node).includes('Missing unit'));
 assert.equal(missing.props['aria-disabled'],true);missing.props.onClick();assert.equal(chosen.length,0);
 nodes(tree).find(node=>node.type==='input').props.onChange({target:{value:'demolition'}});
 tree=render();
 assert.equal(nodes(tree).filter(node=>node.type==='tr').length,3);
 const material=nodes(tree).find(node=>node.type==='tr'&&text(node).includes('Diamond Cutting'));
 material.props.onKeyDown({key:'Enter',preventDefault(){}});
 assert.equal(chosen[0].name,'Diamond Cutting Discs (Concrete)');
 nodes(tree).find(node=>node.type==='button'&&text(node).startsWith('From stock')).props.onClick();
 tree=render();
 assert.match(text(tree),/Out of stock/);
 nodes(tree).find(node=>node.type==='tr'&&text(node).includes(stock.name)).props.onClick();
 assert.equal(chosen[1],stock);
 tree=render({...props,plannedMaterials:undefined,onSelectPlanned:undefined});
 assert.doesNotMatch(text(tree),/Planned materials/);
 assert.match(text(tree),/Stock on hand/);
});

test('planned selection fills only its purchase row, locks identity, preserves replenishment and submits exact name/unit',async()=>{
 const state=hooks();let submitted,saveCalls=0,deleteCalls=0,resolveDelete;
 let saveResult={error:'Test completed'};
 const purchases=[{id:1,project_id:1,purchase_date:'2026-11-26',material_name:stock.name,unit:stock.unit,quantity:10,received_quantity:10,amount:100,unit_price:10,replenishment_days:3,supplier:'Supplier',invoice_number:''}];
 const {MaterialPurchasesView:View}=load('components/projects/materials/material-purchases-view.tsx',{
  '@/lib/materials/purchase-attachments':attachmentsModel,
  react:state.react,'react/jsx-runtime':{jsx,jsxs:jsx},'lucide-react':{},'next/navigation':{useRouter:()=>({refresh(){}})},
  '@/components/icons/edit-icon':{EditIcon:'edit-icon'},'@/components/ui/attachment-viewer':{},'@/components/ui/required-mark':{},
  '@/components/projects/project-access-context':{ProjectWriteButton:'write-button',useProjectCanEdit:()=>true},
  '@/components/portal/portal-context':{usePortal:()=>({isAdmin:true})},'@/components/ui/empty-state':{},
  '@/components/ui/modal':{Modal:'modal',ModalFooter:'footer'},'@/components/ui/date-picker':{DatePicker:'date-picker'},
  '@/components/ui/confirm-dialog':{ConfirmDialog:'confirm'},
  '@/components/ui/view-menu':{ViewMenu:'view-menu'},'./material-stock-picker-modal':{MaterialStockPickerModal:'picker'},'./material-delivery-modal':{MaterialDeliveryModal:'delivery-modal'},
  '@/lib/materials/purchases-model':model,'@/lib/materials/usage-stock':stockModel,
  '@/lib/materials/purchase-actions':{},
  '@/lib/materials/purchase-client':{
   saveMaterialPurchase:async(projectId,form)=>{saveCalls++;submitted={projectId,form};return saveResult;},
   deleteMaterialPurchase:async()=>{deleteCalls++;return new Promise(resolve=>{resolveDelete=resolve;});},
  },
 });
 const render=()=>{state.reset();return View({projectId:1,categories,usage:[],initialPurchases:purchases});};
 let tree=render();
 nodes(tree).find(node=>node.type==='write-button'&&text(node).includes('Record Purchase')).props.onClick();
 tree=render();
 nodes(tree).find(node=>node.type==='button'&&text(node).includes('Add item')).props.onClick();
 tree=render();
 const pickers=()=>nodes(tree).filter(node=>node.props['aria-label']==='Select material');
 pickers()[1].props.onClick();tree=render();
 const picker=nodes(tree).find(node=>node.type==='picker');
 assert.equal(picker.props.open,true);
 picker.props.onSelectPlanned(picker.props.plannedMaterials.find(row=>row.name===stock.name));
 tree=render();
 const field=id=>nodes(tree).find(node=>node.props.id===`purchase-item-${id}`);
 assert.equal(field('0-material').props.value,'');
 assert.equal(field('1-material').props.value,stock.name);
 assert.equal(field('1-unit').props.value,'pcs');
 assert.equal(field('1-material').props.readOnly,true);
 assert.equal(field('1-unit').props.readOnly,true);
 assert.equal(field('1-lead').props.value,3);
 assert.equal(field('1-quantity').props.value,'');
 assert.equal(field('1-unit-price').props.value,'');
 const referenceField=id=>nodes(tree).find(node=>node.props.htmlFor===`purchase-item-${id}`);
 assert.match(text(referenceField('1-quantity').props.hint),/Planned quantity: 80 pcs/);
 assert.match(text(referenceField('1-unit-price').props.hint),/Planned unit price: ₱125.50/);
 assert.doesNotMatch(text(referenceField('1-material')),/Planned/);
 // Same description in another task retains the exact selected row's plan.
 pickers()[1].props.onClick();tree=render();
 nodes(tree).find(node=>node.type==='picker').props.onSelectPlanned(model.plannedPurchaseMaterials(categories).find(row=>row.name===stock.name&&row.plannedQuantity===20));
 tree=render();assert.match(text(referenceField('1-quantity').props.hint),/Planned quantity: 20 pcs/);
 nodes(tree).find(node=>node.props['aria-label']==='Clear material selection').props.onClick();
 tree=render();assert.equal(field('1-material').props.readOnly,false);assert.equal(field('1-unit').props.value,'');
 assert.doesNotMatch(text(tree),/Planned quantity:/);
 assert.equal(referenceField('1-quantity').props.hint,undefined);
 assert.equal(referenceField('1-unit-price').props.hint,undefined);
 pickers()[0].props.onClick();tree=render();
 nodes(tree).find(node=>node.type==='picker').props.onSelect(stock);
 tree=render();assert.equal(field('0-lead').props.value,3);
 nodes(tree).filter(node=>node.props['aria-label']==='Remove item').at(-1).props.onClick();
 tree=render();
 for(const [id,value] of [['0-supplier','Hardware'],['0-quantity','4'],['0-unit-price','15']])field(id).props.onChange({target:{value}});
 tree=render();
 const choices=()=>nodes(tree).filter(node=>node.type==='input'&&node.props.type==='radio'&&node.props.name==='purchase-item-0-delivery');
 assert.equal(choices().length,3);assert.equal(choices().filter(node=>node.props.checked).length,1);
 assert.ok(field('0-received-date'));assert.equal(field('0-received-quantity'),undefined);
 choices().find(node=>node.props.value==='awaiting').props.onChange();tree=render();
 assert.equal(field('0-received-date'),undefined);assert.equal(field('0-received-quantity'),undefined);
 choices().find(node=>node.props.value==='partial').props.onChange();tree=render();
 // Invalid received quantities stay beneath their field and never reach the save action.
 const receivedError=()=>nodes(tree).find(node=>node.props.id==='purchase-item-0-received-error');
 for(const [value,message] of [['412',/Exceeds purchased quantity \(4 pcs\)/],['4',/select Fully received/],['0.0001',/3 decimal places/],['',/Enter quantity received/]]){
  field('0-received-quantity').props.onChange({target:{value}});tree=render();
  await nodes(tree).find(node=>node.type==='form').props.onSubmit({preventDefault(){}});tree=render();
  assert.equal(saveCalls,0);
  assert.equal(field('0-received-quantity').props['aria-invalid'],true);
  assert.equal(field('0-received-quantity').props.type,'text','native number popup is not used');
  assert.equal(field('0-received-quantity').props['aria-describedby'],receivedError().props.id);
  assert.match(text(receivedError()),message);
  assert.match(receivedError().props.className,/text-xs text-red-600/);
 }
 field('0-received-quantity').props.onChange({target:{value:'2'}});tree=render();
 await nodes(tree).find(node=>node.type==='form').props.onSubmit({preventDefault(){}});tree=render();
 assert.equal(saveCalls,0);assert.match(text(nodes(tree).find(n=>n.props.id==='purchase-item-0-expected-error')),/Enter the expected receipt date/);
 field('0-expected').props.onChange('2000-01-01');tree=render();
 assert.match(text(nodes(tree).find(n=>n.props.id==='purchase-item-0-expected-error')),/cannot be before the purchase date/);
 await nodes(tree).find(node=>node.type==='form').props.onSubmit({preventDefault(){}});assert.equal(saveCalls,0);
 assert.equal(field('0-expected').props.required,true);assert.equal(field('0-expected').props.floating,true);field('0-expected').props.onChange('2026-12-01');assert.equal(field('0-received-date').props.floating,true);
 tree=render();assert.equal(receivedError(),undefined);assert.equal(field('0-received-quantity').props['aria-invalid'],false);assert.equal(choices().filter(node=>node.props.checked).length,1);assert.equal(choices().find(node=>node.props.value==='partial').props.checked,true);
 const fileInput=()=>nodes(tree).find(node=>node.type==='input'&&node.props.type==='file');
 assert.equal(fileInput().props.multiple,true);
 const invoice=new File(['invoice'],'invoice.pdf',{type:'application/pdf'}),photo=new File(['photo'],'photo.png',{type:'image/png'});
 fileInput().props.onChange({target:{files:[invoice,photo],value:'selected'}});tree=render();
 assert.match(text(tree),/invoice.pdf/);assert.match(text(tree),/photo.png/);
 nodes(tree).find(node=>node.props.title==='Remove invoice.pdf').props.onClick();tree=render();
 assert.doesNotMatch(text(tree),/invoice.pdf/);assert.match(text(tree),/photo.png/);
 fileInput().props.onChange({target:{files:[invoice],value:'selected'}});tree=render();
 tree=render();await nodes(tree).find(node=>node.type==='form').props.onSubmit({preventDefault(){}});
 assert.equal(submitted.projectId,1);
 assert.equal(submitted.form.get('item_0_material'),stock.name);
 assert.equal(submitted.form.get('item_0_unit'),'pcs');
 assert.equal(submitted.form.get('item_0_quantity'),'4');
 assert.equal(submitted.form.get('item_0_unitPrice'),'15');
 assert.deepEqual(submitted.form.getAll('item_0_receipt').map(file=>file.name),['photo.png','invoice.pdf']);
 assert.equal(submitted.form.get('item_0_replenishmentDays'),'3');
 assert.equal(submitted.form.get('item_0_deliveryChoice'),'partial');assert.equal(submitted.form.get('item_0_received'),'2');assert.equal(submitted.form.get('item_0_expectedDate'),'2026-12-01');
 // Save applies committed rows immediately without fetching the whole list again.
 saveResult={success:true,purchases:[{...purchases[0],id:2,quantity:4,received_quantity:4,amount:60,unit_price:15}]};
 const submit=nodes(tree).find(node=>node.type==='form').props.onSubmit;
 const pendingSave=submit({preventDefault(){}});
 await submit({preventDefault(){}});
 assert.equal(saveCalls,2,'rapid repeat submit does not create another request');
 await pendingSave;
 tree=render();assert.equal(nodes(tree).some(node=>node.type==='form'),false);
 nodes(tree).find(node=>node.type==='view-menu').props.onChange('purchases');
 tree=render();assert.equal(nodes(tree).filter(node=>node.props.title==='Delete purchase').length,2);
 // Opening/cancelling confirmation never deletes anything.
 nodes(tree).find(node=>node.props.title==='Delete purchase').props.onClick();
 tree=render();let confirmation=nodes(tree).find(node=>node.type==='confirm');
 assert.equal(confirmation.props.open,true);assert.equal(deleteCalls,0);
 confirmation.props.onCancel();tree=render();
 assert.equal(nodes(tree).find(node=>node.type==='confirm').props.open,false);
 nodes(tree).find(node=>node.props.title==='Delete purchase').props.onClick();
 tree=render();confirmation=nodes(tree).find(node=>node.type==='confirm');
 const rejected=confirmation.props.onConfirm();
 await confirmation.props.onConfirm();assert.equal(deleteCalls,1);
 tree=render();assert.equal(nodes(tree).filter(node=>node.props.title==='Delete purchase').length,1);
 confirmation=nodes(tree).find(node=>node.type==='confirm');
 assert.equal(confirmation.props.pending,true);confirmation.props.onCancel();
 assert.equal(nodes(render()).find(node=>node.type==='confirm').props.open,true);
 resolveDelete({error:'Purchase stock has already been used.'});await rejected;
 tree=render();assert.equal(nodes(tree).filter(node=>node.props.title==='Delete purchase').length,2);
 confirmation=nodes(tree).find(node=>node.type==='confirm');
 assert.equal(confirmation.props.error,'Purchase stock has already been used.');
 const accepted=confirmation.props.onConfirm();
 resolveDelete({success:true});await accepted;
 tree=render();assert.equal(nodes(tree).filter(node=>node.props.title==='Delete purchase').length,1);
 assert.equal(nodes(tree).find(node=>node.type==='confirm').props.open,false);
});


test('Edit opens immediately with purchase values, preserves receipts and updates the row after confirmation',async()=>{
 const state=hooks();let request,resolveSave,calls=0;
 const purchase={id:8,project_id:1,purchase_date:'2026-11-26',material_name:'Cement',unit:'bags',quantity:10,received_quantity:3,unit_price:100,amount:1000,price_amount:1000,replenishment_days:3,expected_delivery_date:'2026-11-27',supplier:'Hardware',invoice_number:'INV-8',deliveries:[{id:1,quantity:3,received_date:'2026-11-26'}]};
 const {MaterialPurchasesView:View}=load('components/projects/materials/material-purchases-view.tsx',{
  react:state.react,'react/jsx-runtime':{jsx,jsxs:jsx},'lucide-react':{},'next/navigation':{useRouter:()=>({refresh(){}})},
  '@/components/icons/edit-icon':{EditIcon:'edit-icon'},'@/components/ui/attachment-viewer':{AttachmentLink:'attachment'},'@/components/ui/required-mark':{},
  '@/components/projects/project-access-context':{ProjectWriteButton:'write-button',useProjectCanEdit:()=>true},
  '@/components/portal/portal-context':{usePortal:()=>({isAdmin:true})},'@/components/ui/empty-state':{},
  '@/components/ui/modal':{Modal:'modal',ModalFooter:'footer'},'@/components/ui/date-picker':{DatePicker:'date-picker'},
  '@/components/ui/confirm-dialog':{},'@/components/ui/view-menu':{ViewMenu:'view-menu'},'./material-stock-picker-modal':{},'./material-delivery-modal':{},
  '@/lib/materials/purchase-attachments':attachmentsModel,'@/lib/materials/purchases-model':model,'@/lib/materials/usage-stock':stockModel,
  '@/lib/materials/purchase-actions':{},
  '@/lib/materials/purchase-client':{editMaterialPurchase:async(...args)=>{calls++;request=args;return new Promise(r=>{resolveSave=r;});},saveMaterialPurchase(){throw Error('Edit must not insert another purchase');}},
 });
 const render=()=>{state.reset();return View({projectId:1,categories:[],usage:[],initialPurchases:[purchase]});};
 let tree=render();nodes(tree).find(n=>n.type==='view-menu').props.onChange('purchases');tree=render();
 nodes(tree).find(n=>n.props.title==='Edit purchase').props.onClick();tree=render();
 assert.equal(nodes(tree).find(n=>n.type==='modal').props.title,'Edit purchase');
 const field=id=>nodes(tree).find(n=>n.props.id===`purchase-item-0-${id}`);
 assert.equal(field('supplier').props.value,'Hardware');assert.equal(field('quantity').props.value,10);
 assert.equal(field('material').props.value,'Cement');assert.equal(field('material').props.readOnly,true);
 assert.equal(nodes(tree).some(n=>n.type==='button'&&n.props.title==='Select material'),false);
 assert.equal(field('expected').props.value,'2026-11-27');assert.equal(field('lead').props.value,3);
 assert.equal(field('received-date'),undefined);assert.equal(field('received-quantity'),undefined);
 assert.equal(nodes(tree).some(n=>n.type==='button'&&text(n).includes('Add item')),false);
 assert.equal(nodes(tree).some(n=>n.type==='input'&&n.props.type==='file'),false);
 field('supplier').props.onChange({target:{value:'Updated hardware'}});field('expected').props.onChange('2026-12-01');tree=render();
 const submit=nodes(tree).find(n=>n.type==='form').props.onSubmit;
 const pending=submit({preventDefault(){}});await submit({preventDefault(){}});tree=render();
 assert.equal(calls,1);assert.equal(request[1],8);assert.equal(request[2].get('originalVersion'),model.purchaseEditVersion(purchase));
 assert.equal(request[2].get('item_0_expectedDate'),'2026-12-01');
 assert.equal(nodes(tree).find(n=>n.type==='write-button'&&n.props.type==='submit').props['aria-busy'],true);
 resolveSave({success:true,purchases:[{...purchase,supplier:'Updated hardware',expected_delivery_date:'2026-12-01'}]});await pending;tree=render();
 assert.equal(nodes(tree).some(n=>n.type==='modal'),false);assert.match(text(tree),/Updated hardware/);
});
