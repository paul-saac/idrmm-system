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
export function baselineComparison(baselines: ScheduleBaseline[]) {
 const rows = new Map<string, BaselineRow>();
 const snapshots = baselines.map(({ snapshot }) => new Map(snapshot.rows.map(row => [row.key, row])));
 for (const snapshot of snapshots) for (const [key, row] of snapshot) if (!rows.has(key)) rows.set(key, row);
 return [...rows.values()].map(row => ({ row, saved: snapshots.map(snapshot => snapshot.get(row.key)) }));
}

export const baselineComparisonZooms = ["Day", "Month", "Year"] as const;
export type BaselineComparisonZoom = (typeof baselineComparisonZooms)[number];

const dayMs = 86_400_000;
const zoomWidths = { Day: 64, Month: 4, Year: 0.8 };

export function baselineComparisonTimeline(rows: BaselineRow[], zoom: BaselineComparisonZoom) {
 let first = Infinity;
 let last = -Infinity;
 for (const row of rows) {
  if (!row.start || !row.end) continue;
  const start = baselineDay(row.start), end = baselineDay(row.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) continue;
  first = Math.min(first, start);
  last = Math.max(last, end);
 }
 if (!Number.isFinite(first)) return null;
 const periodStart = (day: number, offset: number) => {
  const date = new Date(day * dayMs);
  if (zoom === "Month") date.setUTCMonth(date.getUTCMonth() + offset, 1);
  else date.setUTCFullYear(date.getUTCFullYear() + offset, 0, 1);
  return date.getTime() / dayMs;
 };
 const start = zoom === "Day" ? first - 1 : periodStart(first, 0);
 const end = zoom === "Day" ? last + 2 : periodStart(last, 1);
 const days = end - start;
 const width = Math.min(60_000, Math.max(650, Math.ceil(days * zoomWidths[zoom])));
 const dayStep = Math.max(1, Math.ceil((days * 56) / width));
 const ticks: { day: number; next: number }[] = [];
 for (let day = start; day < end;) {
  const next = Math.min(end, zoom === "Day" ? day + dayStep : periodStart(day, 1));
  ticks.push({ day, next });
  day = next;
 }
 return { start, days, width, ticks };
}

