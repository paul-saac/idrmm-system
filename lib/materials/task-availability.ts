import type { CostCategory } from "../cost-estimate/data";
import type { MaterialStockItem, OutstandingMaterialReceipt } from "./purchases-model";
import { groupPlannedMaterials, materialKey } from "../task-progress/calculate";

type Records = Record<number, { cumulativeMaterialUsage: Record<string, number> }>;
export type MaterialShortage = {
  key: string; name: string; unit: string; stock: number; required: number; shortage: number;
  tasks: { key: string; name: string; required: number; start: string | null; end: string | null }[];
  overdueReceipts: OutstandingMaterialReceipt[];
  affectedTaskKeys: string[];
};
/** Advisory coverage of all unfinished planned work, not a stock reservation.
 * A material's shared balance is compared once with combined remaining demand.
 * Actual recorded usage reduces demand; task percent never implies usage. */
export function taskMaterialShortages(categories: CostCategory[], stocks: MaterialStockItem[], taskRecords: Records, categoryRecords: Records, today?: string): MaterialShortage[] {
  const balances = new Map(stocks.map(stock => [materialKey(stock.name, stock.unit), Math.max(0, stock.balance)]));
  const materials = new Map<string, MaterialShortage>();
  for (const category of categories) {
    const children = category.tasks.length > 0;
    for (const task of children ? category.tasks : [category]) {
      if (task.isMilestone || task.percentComplete >= 100) continue;
      const usage = (children ? taskRecords : categoryRecords)[task.id]?.cumulativeMaterialUsage ?? {};
      for (const material of groupPlannedMaterials(task.materialAssignments)) {
        const required = Math.max(0, material.plannedQuantity - (usage[material.key] ?? 0));
        if (!Number.isFinite(required) || required <= 0.000001) continue;
        let item = materials.get(material.key);
        if (!item) {
          item = { key: material.key, name: material.name, unit: material.unit ?? "", stock: balances.get(material.key) ?? 0, required: 0, shortage: 0, tasks: [], overdueReceipts: [], affectedTaskKeys: [] };
          materials.set(material.key, item);
        }
        item.required += required;
        item.tasks.push({ key: `${children ? "task" : "category"}:${task.id}`, name: task.name, required, start: task.plannedStartDate, end: task.plannedEndDate });
      }
    }
  }
  return [...materials.values()].map(item => {
    const overdueReceipts = today ? (stocks.find(stock => materialKey(stock.name, stock.unit) === item.key)?.outstandingReceipts ?? [])
      .filter(receipt => receipt.quantity > 0 && receipt.expectedDate < today) : [];
    const dueTasks = today ? item.tasks.filter(task => task.start && task.start <= today) : [];
    // Future demand alone cannot establish a current disruption. Shared stock is
    // compared once against started/due work; no per-task reservation is implied.
    const affectedTaskKeys = overdueReceipts.length && dueTasks.reduce((sum, task) => sum + task.required, 0) > item.stock + 0.000001
      ? dueTasks.map(task => task.key) : [];
    return { ...item, overdueReceipts, affectedTaskKeys, shortage: Math.max(0, Math.round((item.required - item.stock) * 1e6) / 1e6),
      tasks: item.tasks.sort((a,b) => (a.start ?? "9999").localeCompare(b.start ?? "9999") || a.key.localeCompare(b.key)) };
  })
    .filter(item => item.shortage > 0).sort((a,b) => a.name.localeCompare(b.name));
}

/** Links recorded late receipts to planned material on the current critical path. */
export function criticalTaskLateDeliveries(categories: CostCategory[], stocks: MaterialStockItem[], criticalKeys: readonly string[]) {
  const critical = new Set(criticalKeys);
  const tasksByMaterial = new Map<string, { key: string; name: string }[]>();
  for (const category of categories) {
    const children = category.tasks.length > 0;
    for (const task of children ? category.tasks : [category]) {
      const key = `${children ? "task" : "category"}:${task.id}`;
      if (task.isMilestone || !critical.has(key)) continue;
      for (const material of groupPlannedMaterials(task.materialAssignments)) {
        if (!Number.isFinite(material.plannedQuantity) || material.plannedQuantity <= 0) continue;
        const tasks = tasksByMaterial.get(material.key) ?? [];
        tasks.push({ key, name: task.name });
        tasksByMaterial.set(material.key, tasks);
      }
    }
  }
  return stocks.flatMap(stock => {
    const key = materialKey(stock.name, stock.unit);
    const tasks = tasksByMaterial.get(key);
    return tasks?.length && stock.lateReceipts?.length ? [{
      key, name: stock.name, unit: stock.unit, tasks,
      receipts: [...stock.lateReceipts].sort((a, b) => b.receivedDate.localeCompare(a.receivedDate)),
    }] : [];
  });
}
