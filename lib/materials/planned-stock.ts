import { countWorkingDays, isWorkingDay, toLocalDate } from "../task-progress/calculate";
import type { CostEstimate } from "../cost-estimate/data";
import { materialStockKey } from "./usage-stock";

/** Planned consumption only. No historical-usage averages or percentage fallback. */
export function plannedStockDemand(estimate: Pick<CostEstimate, "categories">, name: string, unit: string,
  lead: number | null | undefined, workingDays: readonly number[], holidays: readonly string[], today: string): number | null {
  if (!lead || !Number.isInteger(lead) || lead < 1 || lead > 365 || !workingDays.length) return null;
  const excluded = new Set(holidays);
  const window: Date[] = [];
  const date = toLocalDate(today);
  // Bound the search even for an invalid calendar configuration.
  for (let i=0; window.length < lead && i<3660; i++) {
    if (isWorkingDay(date,workingDays,excluded)) window.push(new Date(date));
    date.setDate(date.getDate()+1);
  }
  if (window.length < lead) return null;
  let found = false, total = 0;
  for (const category of estimate.categories) {
    for (const task of category.tasks.length ? category.tasks : [category]) {
      if (task.isMilestone) continue;
      const lines = task.materialAssignments.filter(line => materialStockKey(line.materialName,line.unit) === materialStockKey(name,unit));
      if (!lines.length) continue;
      found = true;
      if (task.percentComplete >= 100) continue;
      if (!task.plannedStartDate || !task.plannedEndDate || lines.some(line => !(line.plannedQuantity > 0))) return null;
      const start = toLocalDate(task.plannedStartDate), end = toLocalDate(task.plannedEndDate);
      if (!Number.isFinite(+start) || !Number.isFinite(+end)) return null;
      const duration = countWorkingDays(start,end,workingDays,excluded);
      if (!duration) return null;
      // Unfinished overdue work still needs replenishment cover. Future work
      // contributes only on scheduled working days inside the lead-time window.
      const days = end < toLocalDate(today) ? lead : window.filter(day => day >= start && day <= end).length;
      total += lines.reduce((sum,line) => sum + line.plannedQuantity,0) / duration * days;
    }
  }
  return found ? total : null;
}
