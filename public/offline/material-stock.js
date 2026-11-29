export const stockKey = row => `${row.name.trim().toLowerCase()}:${(row.unit ?? "").trim().toLowerCase()}`;
export const usageRows = input => [...(input?.materialsUsed ?? []), ...(input?.unplannedMaterials ?? [])];
const totals = rows => {
  const result = new Map();
  for (const row of rows) result.set(stockKey(row), (result.get(stockKey(row)) ?? 0) + Number(row.quantity || 0));
  return result;
};

/** Deduct local queued changes across tasks, including confirmed saves after the snapshot. */
export function offlineStockLimits(project, entries, itemKey, date) {
  const balance = new Map((project.materialStocks ?? []).map(row => [stockKey(row), { ...row }]));
  const baseline = (key, day) => totals((project.stockUsage ?? []).filter(row => row.itemKey === key && row.entryDate === day));
  const own = baseline(itemKey, date);
  for (const [key, quantity] of own) if (balance.has(key)) balance.get(key).balance += quantity;
  const latest = new Map();
  for (const entry of entries) {
    if (entry.ownerId !== project.ownerId || entry.projectId !== (project.projectId ?? project.id)) continue;
    const key = `${entry.kind}-${entry.itemId}`;
    if (key === itemKey && entry.workDate === date) continue;
    if (entry.status === "synced" && entry.synchronizedAt <= project.preparedAt) continue;
    const id = `${key}:${entry.workDate}`, previous = latest.get(id);
    if (!previous || previous.capturedAt < entry.capturedAt) latest.set(id, entry);
  }
  if (project.stockReceipts) {
    const movements = new Map();
    const add = (key, day, quantity) => {
      const days = movements.get(key) ?? new Map();
      days.set(day, (days.get(day) ?? 0) + quantity); movements.set(key, days);
    };
    for (const receipt of project.stockReceipts) add(stockKey(receipt), receipt.date, receipt.quantity);
    for (const usage of project.stockUsage ?? []) {
      if (usage.itemKey !== itemKey || usage.entryDate !== date) add(stockKey(usage), usage.entryDate, -usage.quantity);
    }
    for (const entry of latest.values()) {
      const before = baseline(`${entry.kind}-${entry.itemId}`, entry.workDate), after = totals(usageRows(entry.input));
      for (const key of new Set([...before.keys(), ...after.keys()])) {
        const delta = (after.get(key) ?? 0) - (before.get(key) ?? 0);
        add(key, entry.workDate, -(entry.status === "synced" ? delta : Math.max(0, delta)));
      }
    }
    return [...balance.values()].map(row => {
      let available = 0;
      const days = [...movements.get(stockKey(row)) ?? []].sort(([a], [b]) => a.localeCompare(b));
      for (const [day, delta] of days) if (day <= date) available += delta;
      let running = available;
      for (const [day, delta] of days) if (day > date) { running += delta; available = Math.min(available, running); }
      return { ...row, received: project.stockReceipts.filter(receipt => stockKey(receipt) === stockKey(row) && receipt.date <= date).reduce((sum, receipt) => sum + receipt.quantity, 0), balance: Math.max(0, Math.round(available * 1000) / 1000) };
    });
  }
  for (const entry of latest.values()) {
    const before = baseline(`${entry.kind}-${entry.itemId}`, entry.workDate), after = totals(usageRows(entry.input));
    for (const key of new Set([...before.keys(), ...after.keys()])) if (balance.has(key)) {
      // A pending reduction cannot release stock until confirmed by the server.
      const delta = (after.get(key) ?? 0) - (before.get(key) ?? 0);
      balance.get(key).balance -= entry.status === "synced" ? delta : Math.max(0, delta);
    }
  }
  return [...balance.values()].map(row => ({ ...row, balance: Math.max(0, Math.round(row.balance * 1000) / 1000) }));
}

export function offlineStockError(stocks, input) {
  for (const row of usageRows(input)) if (!Number.isFinite(row.quantity) || row.quantity < 0 || Math.abs(row.quantity * 1000 - Math.round(row.quantity * 1000)) > 0.000001) return "Material quantities must be nonnegative with up to 3 decimal places.";
  for (const [key, quantity] of totals(usageRows(input))) {
    if (!quantity) continue;
    const stock = stocks.find(row => stockKey(row) === key);
    const name = usageRows(input).find(row => stockKey(row) === key).name;
    if (!stock || !(stock.received > 0)) return `${name}: not recorded in downloaded project stock. Update the offline copy after recording the receipt.`;
    if (Math.round(quantity * 1000) > Math.round(stock.balance * 1000)) return `${name}: only ${stock.balance} ${stock.unit} available in the offline copy. Your draft is kept; review stock before saving.`;
  }
  return null;
}
