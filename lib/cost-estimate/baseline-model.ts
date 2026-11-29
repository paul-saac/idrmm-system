export type BaselineRow = { key: string; parent: string | null; name: string; start: string | null; end: string | null; milestone: boolean; plannedCost?: number; plannedQuantity?: number; unit?: string | null };
export type ScheduleBaseline = {
 id: number; project_id: number; slot: number | null; name: string; reason: string; creator_name: string; created_at: string;
 snapshot: { schemaVersion: number; rows: BaselineRow[]; links: { from: string; to: string }[]; workingDays: number[]; holidays: string[] };
};
export const baselineDay = (value: string) => Date.parse(`${value}T00:00:00Z`) / 86400000;
export const baselineSlotName = (slot: number) => `Baseline ${slot}`;
export function latestBaselineSlot(records: ScheduleBaseline[], slot: number) {
 return records.filter(record => record.slot === slot).sort((a,b) => b.id-a.id)[0];
}
export function baselineRows(rows: BaselineRow[]): BaselineRow[] {
 return rows.map(row => {
  const children = rows.filter(child => child.parent === row.key);
  if (!children.length) return row;
  const starts = children.flatMap(child => child.start ? [child.start] : []).sort();
  const ends = children.flatMap(child => child.end ? [child.end] : []).sort();
  return { ...row, start: starts[0] ?? row.start, end: ends.at(-1) ?? row.end };
 });
}
/** Identify matching saved plans without turning a selected or latest slot into an active baseline. */
export function matchingScheduleBaseline(current: Omit<ScheduleBaseline["snapshot"], "schemaVersion">, records: ScheduleBaseline[]) {
 const signature = (schedule: typeof current) => JSON.stringify({
  rows: baselineRows(schedule.rows).map(row => [row.key, row.parent, row.name, row.start, row.end, row.milestone])
   .sort((a,b) => String(a[0]).localeCompare(String(b[0]))),
  links: [...new Set(schedule.links.map(link => JSON.stringify([link.from, link.to])))].sort(),
  workingDays: [...new Set(schedule.workingDays)].sort((a,b) => a-b),
  holidays: [...new Set(schedule.holidays)].sort(),
 });
 const currentSignature = signature(current);
 return records.filter(record => record.slot !== null && record.slot >= 0 && record.slot <= 10)
  .sort((a,b) => b.id-a.id).find(record => signature(record.snapshot) === currentSignature);
}
export function baselineComparison(current: BaselineRow[], baselines: ScheduleBaseline[]) {
 const keys = new Map(current.map(row => [row.key, row]));
 for (const baseline of baselines) for (const row of baseline.snapshot.rows) if (!keys.has(row.key)) keys.set(row.key, row);
 return [...keys.values()].map(row => ({ row, current: current.find(item => item.key === row.key),
  saved: baselines.map(baseline => baseline.snapshot.rows.find(item => item.key === row.key)) }));
}

