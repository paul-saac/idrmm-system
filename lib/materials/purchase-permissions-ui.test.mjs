import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import * as attachmentsModel from './purchase-attachments.ts';
import {deliveryStatus,isReceiptOverdue,purchaseEditVersion} from './purchases-model.ts';

const jsx = (type, props) => ({ type, props });
const nodes = value => !value || typeof value !== 'object' ? [] : Array.isArray(value) ? value.flatMap(nodes)
  : value.type === 'modal' && !value.props.open ? [] : [value, ...nodes(value.props?.children)];
const text = value => value == null ? '' : typeof value !== 'object' ? String(value)
  : Array.isArray(value) ? value.map(text).join('') : text(value.props?.children);

test('editable procurement controls distinguish assigned Project Managers from Administrators', () => {
  const roles = [
    { basePath: '/foreman' },
    { basePath: '/project-manager' },
    { basePath: '/project-manager', isAssignedProjectManager: true },
    { basePath: '/admin', isAdmin: true },
    { basePath: '/super-admin', isAdmin: true },
  ];
  for (const { basePath, isAdmin = false, isAssignedProjectManager = false } of roles) for (const canEdit of [true, false]) {
    const states = []; let cursor = 0;
    const mocks = {
      '@/lib/materials/purchase-attachments':attachmentsModel,
      react: {
        useEffect() {}, useId: () => 'purchase-form', useMemo: fn => fn(),
        useRef(initial) {
          const slot=cursor++;
          if (!(slot in states)) states[slot]={current:initial};
          return states[slot];
        },
        useState(initial) {
          const slot = cursor++;
          if (!(slot in states)) states[slot] = typeof initial === 'function' ? initial() : initial;
          return [states[slot], value => { states[slot] = typeof value === 'function' ? value(states[slot]) : value; }];
        },
      },
      'react/jsx-runtime': { jsx, jsxs: jsx },
      'next/navigation': { useRouter: () => ({}) },
      '@/components/portal/portal-context': { usePortal: () => ({ basePath, isAdmin }) },
      '@/components/projects/project-access-context': { useProjectCanEdit: () => canEdit, ProjectWriteButton: 'write-button' },
      '@/components/ui/modal': { Modal: 'modal', ModalFooter: 'footer' },
      '@/components/ui/view-menu': { ViewMenu: 'view-menu' },
      './material-delivery-modal': { MaterialDeliveryModal: 'delivery-modal' },
      '@/lib/materials/purchases-model': { computeMaterialStocks: () => [], plannedPurchaseMaterials: () => [], deliveryStatus, isReceiptOverdue, purchaseEditVersion },
    };
    const code = ts.transpileModule(readFileSync(new URL('../../components/projects/materials/material-purchases-view.tsx', import.meta.url), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
    const exports = {};
    runInNewContext(code, { exports, require: name => mocks[name] ?? {} });
    const render = () => { cursor = 0; return exports.MaterialPurchasesView({ projectId: 1, isAssignedProjectManager, usage: [], initialPurchases: [
      { id: 1, purchase_date: '2026-11-21', material_name: 'Cement', supplier: 'Supplier', unit: 'bags', quantity: 5, received_quantity: 2, unit_price: 250, amount: 1250 },
    ] }); };
    let tree = render();
    const canManage = canEdit && isAdmin;
    const canRecord = canEdit && (isAdmin || isAssignedProjectManager);
    assert.equal(nodes(tree).some(n => n.type === 'write-button' && text(n).includes('Record Purchase')), canRecord);
    nodes(tree).find(n => n.type === 'view-menu').props.onChange('purchases');
    tree = render();
    assert.match(text(tree), /Cement/);
    assert.equal(nodes(tree).some(n => n.props?.title === 'Delete purchase'), canManage);
    assert.equal(nodes(tree).some(n => n.props?.title === 'Edit purchase'), canManage);
    assert.equal(nodes(tree).some(n => n.type === 'th' && text(n) === 'Actions'), canRecord);
    assert.equal(nodes(tree).some(n => n.props?.title === 'Record received materials'), canRecord);
    const row=nodes(tree).find(n=>n.type==='tr'&&n.props.tabIndex===0);
    row.props.onClick();tree=render();
    let details=nodes(tree).find(n=>n.type==='delivery-modal');
    assert.equal(details.props.purchase.id,1);assert.equal(details.props.canUpdate,canRecord);assert.equal(details.props.startRecording,false);
    details.props.onClose();tree=render();
    assert.equal(nodes(tree).some(n=>n.type==='delivery-modal'),false);
    const keyboardRow=nodes(tree).find(n=>n.type==='tr'&&n.props.tabIndex===0),target={};let prevented=false;
    keyboardRow.props.onKeyDown({key:'Enter',target,currentTarget:target,preventDefault(){prevented=true;}});tree=render();
    assert.equal(prevented,true);details=nodes(tree).find(n=>n.type==='delivery-modal');assert.equal(details.props.startRecording,false);
    const actionsCell = nodes(tree).find(n => n.type === 'td' && n.props.onClick);
    assert.equal(Boolean(actionsCell), canRecord);
    if (actionsCell) {
      let stopped = false;
      actionsCell.props.onClick({ stopPropagation() { stopped = true; } });
      assert.equal(stopped, true);
      nodes(tree).find(n => n.props?.title === 'Record received materials').props.onClick();
      tree = render();
      assert.equal(nodes(tree).find(n => n.type === 'delivery-modal').props.startRecording, true);
    }
  }
});
