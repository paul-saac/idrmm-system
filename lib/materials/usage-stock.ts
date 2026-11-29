import { computeMaterialStocks, materialReceipts, type MaterialPurchase } from "./purchases-model";

/** Past logs cannot borrow a later delivery or stock already committed to later logs. */
export function materialStocksForWorkDate(purchases: readonly MaterialPurchase[], usage: readonly {
  materialName: string; unit: string | null; quantity: number; entryDate: string;
}[], workDate: string) {
  const stocks = computeMaterialStocks(purchases.filter(row => row.purchase_date <= workDate || materialReceipts(row).some(receipt => receipt.date <= workDate)).map(row => ({ ...row,
    received_quantity: materialReceipts(row).filter(receipt => receipt.date <= workDate).reduce((sum, receipt) => sum + receipt.quantity, 0),
    deliveries: row.deliveries?.filter(receipt => receipt.received_date <= workDate),
  })), usage.filter(row => row.entryDate <= workDate));
  const future = new Map<string, Map<string, number>>();
  function add(name: string, unit: string | null, date: string, delta: number) {
    if (date <= workDate) return;
    const key = materialStockKey(name, unit), days = future.get(key) ?? new Map<string, number>();
    days.set(date, (days.get(date) ?? 0) + delta); future.set(key, days);
  }
  for (const row of purchases) for (const receipt of materialReceipts(row)) add(row.material_name, row.unit, receipt.date, receipt.quantity);
  for (const row of usage) add(row.materialName, row.unit, row.entryDate, -row.quantity);
  return stocks.map(stock => {
    let balance = stock.balance, available = balance;
    for (const [, delta] of [...future.get(stock.key) ?? []].sort(([a], [b]) => a.localeCompare(b))) {
      balance += delta; available = Math.min(available, balance);
    }
    return { ...stock, balance: Math.round(Math.max(0, available) * 1000) / 1000 };
  });
}

/** Shared project stock limits. A replacement can reuse its own saved quantity. */
export function materialStockKey(name: string, unit?: string | null) {
  return `${name.trim().toLowerCase()}:${(unit ?? "").trim().toLowerCase()}`;
}

export type StockUsage = { name: string; unit?: string | null; quantity: number };
export type UsageStock = { name: string; unit: string; received: number; balance: number };

export function materialUsageLimit(stocks: readonly UsageStock[], name: string, unit: string | null | undefined, original: readonly StockUsage[] = []) {
  const key = materialStockKey(name, unit);
  const stock = stocks.find(row => materialStockKey(row.name, row.unit) === key);
  const own = original.filter(row => materialStockKey(row.name, row.unit) === key).reduce((sum, row) => sum + row.quantity, 0);
  return { recorded: !!stock && stock.received > 0, available: Math.max(0, Math.round(((stock?.balance ?? 0) + own) * 1000) / 1000) };
}

export function validateMaterialUsage(stocks: readonly UsageStock[], usage: readonly StockUsage[], original: readonly StockUsage[] = []): string | null {
  const totals = new Map<string, StockUsage>();
  for (const row of usage) {
    if (!Number.isFinite(row.quantity) || row.quantity < 0 || Math.abs(row.quantity * 1000 - Math.round(row.quantity * 1000)) > 0.000001) return "Material quantities must be nonnegative with up to 3 decimal places.";
    if (!row.quantity) continue;
    const key = materialStockKey(row.name, row.unit);
    const previous = totals.get(key);
    totals.set(key, { ...row, quantity: (previous?.quantity ?? 0) + row.quantity });
  }
  for (const row of totals.values()) {
    const limit = materialUsageLimit(stocks, row.name, row.unit, original);
    if (!limit.recorded) return `${row.name}: not recorded in project stock. Record the received material first.`;
    if (Math.round(row.quantity * 1000) > Math.round(limit.available * 1000)) return `${row.name}: only ${limit.available.toLocaleString("en-PH", { maximumFractionDigits: 3 })}${row.unit ? ` ${row.unit}` : ""} available for this log.`;
  }
  return null;
}
