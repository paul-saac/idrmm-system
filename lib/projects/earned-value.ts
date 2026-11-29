import type { ScheduleBaseline } from "../cost-estimate/baseline-model";

type Actual = { quantity: number; unit: string | null; loggedDates: readonly string[] };
/** Linear planned earning over the saved working calendar; physical quantity
 * earns baseline cost. Spending and live estimate edits never earn value. */
export function calculateEarnedValue(baseline: ScheduleBaseline | undefined, actuals: Record<string, Actual>, today: string) {
  const unavailable = (reason: string) => ({ reason, pv: null, ev: null, sv: null, spi: null });
  if (!baseline) return unavailable("Baseline not set.");
  if (baseline.snapshot.schemaVersion < 2) return unavailable("This baseline has no saved cost reference. Save a cost-and-schedule baseline to calculate EVM.");
  const rows = baseline.snapshot.rows;
  const parents = new Set(rows.map(row => row.parent));
  const leaves = rows.filter(row => !parents.has(row.key));
  const issues: string[] = [];
  let pv = 0, ev = 0, total = 0;
  const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
  const weekdays = new Set(baseline.snapshot.workingDays);
  const holidays = new Set(baseline.snapshot.holidays);
  for (const row of leaves) {
    const cost = Number(row.plannedCost);
    if (!Number.isFinite(cost) || cost < 0) { issues.push(row.name); continue; }
    total += cost;
    if (cost === 0) continue;
    const actual = actuals[row.key];
    const quantity = Number(row.plannedQuantity);
    const start = day(row.start ?? ""), end = day(row.end ?? "");
    if (row.milestone || !Number.isFinite(quantity) || quantity <= 0 || !actual ||
      actual.unit !== (row.unit ?? null) || !Number.isFinite(actual.quantity) || actual.quantity < 0 ||
      actual.loggedDates.some(date => date > today) || !Number.isFinite(start) || !Number.isFinite(end) ||
      end < start || end - start > 3660 * 86400000) { issues.push(row.name); continue; }
    let duration = 0, elapsed = 0;
    for (let date = start; date <= end; date += 86400000) {
      if (!weekdays.has(new Date(date).getUTCDay() || 7) || holidays.has(new Date(date).toISOString().slice(0,10))) continue;
      duration++;
      if (date <= day(today)) elapsed++;
    }
    if (!duration) { issues.push(row.name); continue; }
    pv += cost * elapsed / duration;
    ev += cost * Math.min(1, actual.quantity / quantity);
  }
  if (issues.length) return unavailable(`EVM needs measurable quantities, valid dates and matching work items/units: ${issues.join(", ")}.`);
  if (Object.keys(actuals).some(key => !rows.some(row => row.key === key))) return unavailable("Work scope differs from this baseline. Review the baseline before using EVM.");
  if (!total) return unavailable("This baseline has no planned work cost.");
  return { reason: null, pv, ev, sv: ev - pv, spi: pv > 0 ? ev / pv : null };
}
