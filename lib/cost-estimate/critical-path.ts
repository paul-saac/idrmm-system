import type { ScheduleContext } from "./linked-schedules";
import { isScheduleDate } from "./schedule-dates";

export type CriticalPathDates = { earlyStart: string; earlyFinish: string; lateStart: string; lateFinish: string };
export type CriticalPathResult = { criticalKeys: string[]; criticalLinks: { from: string; to: string }[]; float: Record<string, number>; dates: Record<string, CriticalPathDates>; error: string | null };

/** Planned-network CPM, not a remaining-work forecast. Plotted starts are release
 * constraints; finishes supply working-day durations. Summary gates have no work
 * duration. All terminal activities share the calculated network finish. */
export function calculateCriticalPath(context: ScheduleContext): CriticalPathResult {
  const empty = { criticalKeys: [], criticalLinks: [], float: {}, dates: {} };
  const fail = (error: string): CriticalPathResult => ({ ...empty, error });
  if (!context.rows.length) return { ...empty, error: null };
  const weekdays = new Set(context.workingDays.filter(day => Number.isInteger(day) && day >= 1 && day <= 7));
  if (!weekdays.size) return fail("Set project working days to calculate the critical path.");
  const day = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86400000;
  const holidays = new Set(context.holidays);
  const working = (value: number) => weekdays.has(new Date(value * 86400000).getUTCDay() || 7)
    && !holidays.has(new Date(value * 86400000).toISOString().slice(0, 10));
  // Summary dates are derived in the Gantt, not necessarily stored on categories.
  // Ignore stale/empty parent dates and validate the real activities first.
  const parents = new Set(context.rows.map(row => row.parent).filter(Boolean));
  const invalid = context.rows.find(row => !parents.has(row.key)
    && (!isScheduleDate(row.start) || !isScheduleDate(row.end) || row.end! < row.start!));
  if (invalid) return fail(`Complete valid dates for "${invalid.name}" to calculate the critical path.`);
  const rows = context.rows.map(row => {
    if (!parents.has(row.key)) return row;
    const children = context.rows.filter(child => child.parent === row.key);
    return { ...row, milestone: false, start: children.map(child => child.start!).sort()[0],
      end: children.map(child => child.end!).sort().at(-1)! };
  });
  const origin = Math.min(...rows.map(row => day(row.start!)));
  const end = Math.max(...rows.map(row => day(row.end!)));
  const indices = new Map<number, number>();
  let index = 0;
  for (let date = origin; date <= end + 1; date++) { indices.set(date, index); if (working(date)) index++; }
  type Node = { key: string; release: number; duration: number; incoming: Set<string>; outgoing: Set<string>; early: number; late: number; summary: boolean };
  const nodes = new Map<string, Node>();
  for (const row of rows) {
    if (nodes.has(row.key)) return fail("Duplicate tasks prevent critical-path calculation.");
    const summary = parents.has(row.key);
    const duration = row.milestone || summary ? 0 : indices.get(day(row.end!) + 1)! - indices.get(day(row.start!))!;
    if (!summary && !row.milestone && duration <= 0) return fail("A task has no working days within its dates.");
    nodes.set(row.key, { key: row.key, release: row.milestone ? indices.get(day(row.end!) + 1)! : indices.get(day(row.start!))!,
      duration, incoming: new Set(), outgoing: new Set(), early: 0, late: 0, summary });
  }
  for (const key of parents) {
    if (!key || !nodes.has(key)) return fail("A task's parent is missing.");
    const parent = nodes.get(key)!;
    const children = rows.filter(row => row.parent === key);
    nodes.set(`${key}:start`, { ...parent, key: `${key}:start`, release: Math.min(...children.map(row => nodes.get(row.key)!.release)), incoming: new Set(), outgoing: new Set() });
    parent.release = 0;
  }
  const connect = (from: string, to: string) => {
    nodes.get(from)!.outgoing.add(to); nodes.get(to)!.incoming.add(from);
  };
  for (const row of rows) if (row.parent) { connect(`${row.parent}:start`, row.key); connect(row.key, row.parent); }
  for (const link of context.links) {
    if (!nodes.has(link.from) || !nodes.has(link.to)) return fail("A dependency references a missing task.");
    connect(link.from, parents.has(link.to) ? `${link.to}:start` : link.to);
  }
  const remaining = new Map([...nodes].map(([key, node]) => [key, node.incoming.size]));
  const order = [...nodes.keys()].filter(key => remaining.get(key) === 0);
  for (let i = 0; i < order.length; i++) {
    const node = nodes.get(order[i])!;
    node.early = Math.max(node.release, ...[...node.incoming].map(key => { const previous = nodes.get(key)!; return previous.early + previous.duration; }));
    for (const next of node.outgoing) { remaining.set(next, remaining.get(next)! - 1); if (remaining.get(next) === 0) order.push(next); }
  }
  if (order.length !== nodes.size) return fail("Circular dependencies prevent critical-path calculation.");
  const finish = Math.max(...[...nodes.values()].map(node => node.early + node.duration));
  for (let i = order.length - 1; i >= 0; i--) {
    const node = nodes.get(order[i])!;
    node.late = (node.outgoing.size ? Math.min(...[...node.outgoing].map(key => nodes.get(key)!.late)) : finish) - node.duration;
  }
  const float: Record<string, number> = {};
  const dates: Record<string, CriticalPathDates> = {};
  // CPM uses working-day boundaries. Activity finishes are inclusive dates;
  // a zero-duration milestone sits at its finish boundary, not the next start.
  const workDates: string[] = [];
  for (let value = origin, scanned = 0; workDates.length <= finish && scanned < 45000; value++, scanned++) {
    if (working(value)) workDates.push(new Date(value * 86400000).toISOString().slice(0, 10));
  }
  if (workDates.length <= finish) return fail("The schedule exceeds the supported calculation range.");
  for (const row of rows) if (!parents.has(row.key)) {
    const node = nodes.get(row.key)!;
    const eventDate = (boundary: number) => boundary === node.release ? row.end! : workDates[Math.max(0, boundary - 1)];
    dates[row.key] = row.milestone
      ? { earlyStart: eventDate(node.early), earlyFinish: eventDate(node.early), lateStart: eventDate(node.late), lateFinish: eventDate(node.late) }
      : { earlyStart: workDates[node.early], earlyFinish: workDates[node.early + node.duration - 1],
        lateStart: workDates[node.late], lateFinish: workDates[node.late + node.duration - 1] };
  }
  for (const row of rows) if (!parents.has(row.key)) { const node = nodes.get(row.key)!; float[row.key] = node.late - node.early; }
  const criticalLinks = context.links.filter(link => {
    const from = nodes.get(link.from)!;
    const to = nodes.get(parents.has(link.to) ? `${link.to}:start` : link.to)!;
    return from.late === from.early && to.late === to.early && from.early + from.duration === to.early;
  });
  return { criticalKeys: Object.keys(float).filter(key => float[key] === 0), criticalLinks, float, dates, error: null };
}
