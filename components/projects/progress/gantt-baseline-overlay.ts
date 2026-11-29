import { baselineRows, type ScheduleBaseline } from "@/lib/cost-estimate/baseline-model";

type ChartRow = { id: string };

/** Stable database identity, independent of task names, order, and date edits. */
export function baselineRowKey(id: string): string | null {
  if (/^phase-\d+$/.test(id)) return `category:${id.slice(6)}`;
  return /^\d+$/.test(id) ? `task:${id}` : null;
}

function matchingRows(baseline: ScheduleBaseline | null, rows: readonly ChartRow[]) {
  if (!baseline) return [];
  const keys = new Set(rows.map(row => baselineRowKey(row.id)));
  return baselineRows(baseline.snapshot.rows).filter(row => keys.has(row.key) && row.start && row.end &&
    Number.isFinite(Date.parse(row.start)) && Number.isFinite(Date.parse(row.end)) && row.end >= row.start);
}

function datesFor(row: { start: string | null; end: string | null; milestone: boolean }) {
  const start = new Date(`${row.start}T00:00:00`);
  const finish = new Date(`${row.end}T00:00:00`);
  // Match the live chart's inclusive finishes and end-of-day milestone position.
  finish.setDate(finish.getDate() + 1);
  return { start, finish };
}

/** Extend only the displayed time axis; never insert, move, or replace live tasks. */
export function baselineOverlayExtent(baseline: ScheduleBaseline | null, rows: readonly ChartRow[]) {
  const matched = matchingRows(baseline, rows);
  if (!matched.length) return null;
  const ranges = matched.map(datesFor);
  return { min: new Date(Math.min(...ranges.map(range => range.start.getTime()))),
    max: new Date(Math.max(...ranges.map(range => range.finish.getTime()))) };
}

/** Interpolate against the chart's actual calendar columns, including unequal months. */
function timelineX(date: Date, dates: readonly Date[], columnWidth: number): number | null {
  const value = date.getTime();
  for (let index = 0; index < dates.length - 1; index++) {
    const start = dates[index].getTime(), end = dates[index + 1].getTime();
    if (value >= start && value <= end && end > start) {
      return (index + (value - start) / (end - start)) * columnWidth;
    }
  }
  return null;
}

export function baselineOverlayGeometry(baseline: ScheduleBaseline | null, rows: readonly ChartRow[],
  dates: readonly Date[], columnWidth: number, rowHeight: number) {
  if (!baseline || dates.length < 2) return [];
  const saved = new Map(matchingRows(baseline, rows).map(row => [row.key, row]));
  const parents = new Set(baseline.snapshot.rows.map(row => row.parent));
  return rows.flatMap((current, index) => {
    const key = baselineRowKey(current.id), row = key ? saved.get(key) : undefined;
    if (!row) return [];
    const range = datesFor(row);
    const x1 = timelineX(row.milestone ? range.finish : range.start, dates, columnWidth);
    const x2 = timelineX(range.finish, dates, columnWidth);
    if (x1 === null || x2 === null) return [];
    return [{ id: current.id, name: row.name, start: row.start!, end: row.end!,
      milestone: row.milestone, summary: parents.has(row.key), x1, x2,
      y: index * rowHeight + rowHeight * 0.62 }];
  });
}
