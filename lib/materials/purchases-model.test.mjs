import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validateExpectedReceiptDate,isReceiptOverdue,validatePurchaseLines,validatePurchaseDelivery,deliveryStatus,stockBalance,computeMaterialStocks,getMaterialStockStatus,getMaterialLowStockThreshold} from './purchases-model.ts';
import { summarizeMaterialStocks } from './purchases-model.ts';
test('invoice lines validate separately from received stock',()=>{
  const rows=validatePurchaseLines([{material_name:' Cement ',unit:'bag',quantity:100,unit_price:250,received_quantity:40}]);
  assert.equal(rows[0].material_name,'Cement');
  assert.equal(rows[0].quantity*rows[0].unit_price,25000);
  assert.equal(stockBalance(0,rows[0].received_quantity,20),20);
});
test('invalid quantities, prices and over-receipts are rejected',()=>{
  const valid={material_name:'Cement',unit:'bag',quantity:100,unit_price:250,received_quantity:0};
  for(const patch of [{quantity:0},{quantity:-1},{unit_price:-1},{received_quantity:101},{received_quantity:NaN},{unit:''},{material_name:''},{unit_price:0.001},{quantity:0.0001}]) assert.throws(()=>validatePurchaseLines([{...valid,...patch}]));
  assert.throws(()=>validatePurchaseLines([]));
});
test('replacing a usage entry recalculates stock without repeat deductions',()=>{
  assert.equal(stockBalance(0,100,20),80);
  assert.equal(stockBalance(0,100,15),85);
  assert.equal(stockBalance(0,100,15),85);
  assert.equal(stockBalance(0,0,20),-20);
  assert.equal(stockBalance(0.1,0.2,0.1),0.2);
});

const receipt=(id,date,received,patch={})=>({id,project_id:1,batch_id:String(id),line_number:1,purchase_date:date,supplier:'Supplier',invoice_number:String(id),material_name:'Hollow blocks',unit:'pcs',quantity:received,received_quantity:received,unit_price:10,amount:received*10,recorded_by:'test',created_at:date+'T08:00:00Z',...patch});
const used=(date,quantity,patch={})=>({materialName:'Hollow blocks',unit:'pcs',quantity,entryDate:date,...patch});

test('stock summary counts each material and unit once regardless of purchase quantity', () => {
  const stocks = computeMaterialStocks([
    receipt(1, '2026-11-01', 100),
    receipt(2, '2026-11-02', 200),
    receipt(3, '2026-11-03', 0, { unit: 'kg', quantity: 25 }),
  ], []);

  assert.equal(stocks.find(stock => stock.unit === 'pcs').balance, 300);
  assert.equal(stocks.find(stock => stock.unit === 'kg').balance, 0);
  assert.equal(summarizeMaterialStocks(stocks).totalMaterials, 2);
  assert.equal(summarizeMaterialStocks([]).totalMaterials, 0);
});

test('planned thresholds replace percentage fallback and preserve stock arithmetic',()=>{
 const purchases=[receipt(1,'2026-11-01',100,{planned_stock_threshold:30,replenishment_days:3})];
 assert.equal(computeMaterialStocks(purchases,[used('2026-11-02',69)])[0].status,'available');
 assert.equal(computeMaterialStocks(purchases,[used('2026-11-02',70)])[0].status,'low_stock');
 assert.equal(computeMaterialStocks(purchases,[used('2026-11-02',100)])[0].status,'out_of_stock');
 assert.equal(computeMaterialStocks(purchases,[used('2026-11-02',101)])[0].status,'over_issued');
 const restocked=[...purchases,receipt(2,'2026-11-03',50,{planned_stock_threshold:30,replenishment_days:3})];
 assert.equal(computeMaterialStocks(restocked,[used('2026-11-02',70)])[0].lowStockThreshold,30);
 assert.equal(computeMaterialStocks([receipt(1,'2026-11-01',100)],[used('2026-11-02',99)])[0].lowStockThreshold,null);
 assert.equal(getMaterialStockStatus(100,99).status,'available');
});
test('whole units round up; measured units retain three decimal precision',()=>{
 assert.equal(getMaterialLowStockThreshold(13.2,'pcs'),14);
 assert.equal(getMaterialLowStockThreshold(0.1,'piece'),1);
 assert.equal(getMaterialLowStockThreshold(0.125,'liters'),0.125);
 assert.equal(getMaterialLowStockThreshold(1.00001,'cu.m.'),1.001);
 assert.equal(getMaterialLowStockThreshold(30,'bags'),30);
});

test('delivery choices validate separately per purchase and only receipts become stock',()=>{
 const validate=(choice,received='2025-01-02',partial=20)=>validatePurchaseDelivery(choice,'2025-01-01',received,100,partial);
 assert.equal(validate('awaiting').received_quantity,0);assert.equal(validate('awaiting').initial_received_date,null);
 assert.equal(validate('partial').received_quantity,20);assert.equal(validate('partial').initial_received_date,'2025-01-02');
 assert.equal(validate('received').received_quantity,100);assert.equal('expected_delivery_date' in validate('received'),false);
 for(const value of [0,-1,100,101,NaN,Infinity,0.0001])assert.throws(()=>validate('partial',undefined,value));
 assert.throws(()=>validate('unknown'));assert.equal(validate('awaiting','').received_quantity,0);
 assert.equal(validate('partial','2024-12-31').initial_received_date,'2024-12-31');assert.equal(validate('received','2024-12-31').initial_received_date,'2024-12-31');
 assert.throws(()=>validate('received','2099-01-01'));assert.throws(()=>validate('received','2025-02-30'));
 const awaiting=receipt(1,'2025-01-01',0,{quantity:100,expected_delivery_date:'2025-01-04',deliveries:[]});
 const arrived=receipt(2,'2025-01-01',20,{quantity:100,deliveries:[{quantity:10,received_date:'2025-01-02'},{quantity:10,received_date:'2025-01-03'}]});
 const stock=computeMaterialStocks([awaiting,arrived],[])[0];
 assert.equal(stock.purchased,200);assert.equal(stock.received,20);assert.equal(stock.balance,20);assert.equal(stock.lastReceived,'2025-01-03');
 assert.equal(deliveryStatus(awaiting).label,'Awaiting receipt');assert.equal(deliveryStatus(arrived).label,'Partially received');
 assert.equal(deliveryStatus({...arrived,received_quantity:100}).label,'Fully received');
});


test('expected receipt dates are per purchase; only outstanding receipts past the date are overdue',()=>{
 assert.equal(validateExpectedReceiptDate('awaiting','2026-11-01','2026-11-04'),'2026-11-04');
 assert.equal(validateExpectedReceiptDate('partial','2026-11-01','2026-11-01'),'2026-11-01');
 assert.equal(validateExpectedReceiptDate('received','2026-11-01',''),null);
 for(const date of ['', '2026-02-30','2026-10-31'])assert.throws(()=>validateExpectedReceiptDate('awaiting','2026-11-01',date));
 const purchase={quantity:10,received_quantity:3,expected_delivery_date:'2026-11-04'};
 assert.equal(isReceiptOverdue(purchase,'2026-11-04'),false);
 assert.equal(isReceiptOverdue(purchase,'2026-11-05'),true);
 assert.equal(isReceiptOverdue({...purchase,received_quantity:10},'2026-11-05'),false);
 assert.equal(isReceiptOverdue({...purchase,expected_delivery_date:null},'2026-11-05'),false);
 const stocks=computeMaterialStocks([{...purchase,id:1,material_name:'Cement',unit:'bags',supplier:'Hardware',purchase_date:'2026-11-01',initial_received_date:'2026-11-01'}],[]);
 assert.equal(stocks[0].balance,3,'pending seven bags cannot be consumed');
 assert.deepEqual(stocks[0].outstandingReceipts,[{purchaseId:1,expectedDate:'2026-11-04',quantity:7,supplier:'Hardware'}]);
 assert.equal(computeMaterialStocks([{...purchase,id:1,material_name:'Cement',unit:'bags',received_quantity:10}],[])[0].outstandingReceipts.length,0);
});
