import type { CostCategory } from "./data";
import { dependencyKey, rowPredecessors } from "./dependency-model";
import { isScheduleDate, type ScheduleDateChange } from "./schedule-dates";

export type ScheduleNode = {
  key: string; parent: string | null; name: string;
  start: string | null; end: string | null; milestone: boolean; completed: boolean;
};
export type ScheduleContext = {
  rows: ScheduleNode[]; links: { from: string; to: string }[];
  workingDays: number[]; holidays: string[];
};

/** Same compact model is used for the instant preview and the server calculation. */
export function scheduleContext(categories: CostCategory[], workingDays: number[], holidays: string[]): ScheduleContext {
  const rows: ScheduleNode[] = [], links: ScheduleContext["links"] = [];
  for (const category of categories) {
    for (const row of [category, ...category.tasks]) {
      const key = `${row === category ? "category" : "task"}:${row.id}`;
      rows.push({ key, parent: row === category ? null : `category:${category.id}`, name: row.name,
        start: row.plannedStartDate, end: row.plannedEndDate, milestone: row.isMilestone, completed: row.percentComplete >= 100 });
      for (const ref of rowPredecessors(row)) links.push({ from: dependencyKey(ref), to: key });
    }
  }
  return { rows, links, workingDays, holidays };
}

/** Finish-to-start rescheduling. Existing working-day gaps are retained; parallel
 * paths use the latest predecessor, and summary gates preserve child offsets.
 * This changes only the working schedule, never saved accomplishments. */
export function linkedScheduleChanges(context: ScheduleContext, edits: ScheduleDateChange[]): ScheduleDateChange[] {
  const DAY = 86400000;
  const day = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY;
  const iso = (value: number) => new Date(value * DAY).toISOString().slice(0, 10);
  const weekdays = new Set(context.workingDays), holidays = new Set(context.holidays);
  if (!weekdays.size) throw Error("Set at least one project working day before rescheduling linked tasks.");
  const working = (value: number) => weekdays.has(new Date(value * DAY).getUTCDay() || 7) && !holidays.has(iso(value));
  function advance(date: string, count = 0) {
    for (let value = day(date), i = 0; i < 45000; i++, value++) {
      if (working(value) && count-- <= 0) {
        const result = iso(value);
        if (!isScheduleDate(result)) break;
        return result;
      }
    }
    throw Error("The linked schedule exceeds the supported date range.");
  }
  function count(start: string, end: string) {
    let total = 0;
    for (let value = day(start); value <= day(end); value++) if (working(value)) total++;
    return total;
  }
  const max = (values: string[]) => values.length ? values.reduce((a, b) => a > b ? a : b) : null;
  type Node = ScheduleNode & { type: "leaf" | "start" | "finish"; incoming: string[]; children: string[] };
  const nodes = new Map<string, Node>();
  const requested = new Map(edits.map(edit => [`${edit.kind}:${edit.id}`, edit]));
  if (requested.size !== edits.length) throw Error("A schedule row was selected more than once.");
  for (const row of context.rows) {
    if (nodes.has(row.key)) throw Error("The schedule contains duplicate task records.");
    nodes.set(row.key, { ...row, type: "leaf", incoming: [], children: [] });
  }
  for (const row of context.rows) if (row.parent) {
    const parent = nodes.get(row.parent);
    if (!parent) throw Error("A task's main task is unavailable. Refresh the project.");
    parent.children.push(row.key);
  }
  for (const node of [...nodes.values()]) if (node.children.length) {
    node.type = "finish";
    const children = node.children.map(key => nodes.get(key)!);
    node.start = children.every(child => isScheduleDate(child.start)) ? children.map(child => child.start!).sort()[0] : null;
    node.end = children.every(child => isScheduleDate(child.end)) ? max(children.map(child => child.end!)) : null;
    nodes.set(`${node.key}:start`, { ...node, key: `${node.key}:start`, end: node.start, type: "start", incoming: [], children: [] });
    node.incoming = [...node.children];
    for (const child of children) child.incoming.push(`${node.key}:start`);
  }
  for (const link of context.links) {
    const from = nodes.get(link.from), target = nodes.get(link.to);
    if (!from || !target) throw Error("A linked task is unavailable. Refresh the project.");
    nodes.get(target.type === "finish" ? `${target.key}:start` : target.key)!.incoming.push(from.key);
  }
  for (const [key, edit] of requested) {
    const node = nodes.get(key);
    if (!node || node.type !== "leaf") throw Error("Move a main task through its subtasks.");
    if (node.start !== edit.previousStart || node.end !== edit.previousEnd) throw Error("A selected schedule changed. Refresh the project and retry.");
    if (!isScheduleDate(edit.start) || !isScheduleDate(edit.end) || edit.end < edit.start || (node.milestone && edit.start !== edit.end))
      throw Error("Selected schedules contain invalid dates.");
  }
  const outgoing = new Map<string, string[]>(), remaining = new Map<string, number>();
  for (const node of nodes.values()) {
    node.incoming = [...new Set(node.incoming)];
    remaining.set(node.key, node.incoming.length);
    for (const key of node.incoming) outgoing.set(key, [...(outgoing.get(key) ?? []), node.key]);
  }
  const ready = [...nodes.keys()].filter(key => !remaining.get(key)), order: Node[] = [];
  for (let i = 0; i < ready.length; i++) {
    const node = nodes.get(ready[i])!; order.push(node);
    for (const next of outgoing.get(node.key) ?? []) {
      remaining.set(next, remaining.get(next)! - 1);
      if (!remaining.get(next)) ready.push(next);
    }
  }
  if (order.length !== nodes.size) throw Error("A circular dependency prevents rescheduling. Review the task links.");
  const dates = new Map<string, { start: string | null; end: string | null }>();
  const changes: ScheduleDateChange[] = [];
  for (const node of order) {
    const edit = requested.get(node.key);
    let start = edit?.start ?? node.start, end = edit?.end ?? node.end;
    const changedParents = node.incoming.some(key => {
      const previous = nodes.get(key)!, next = dates.get(key)!;
      return previous.end !== next.end || (previous.type === "start" && previous.start !== next.start);
    });
    if (node.type === "finish") {
      const children = node.children.map(key => dates.get(key)!);
      start = children.every(child => child.start) ? children.map(child => child.start!).sort()[0] : null;
      end = children.every(child => child.end) ? max(children.map(child => child.end!)) : null;
    } else if (changedParents || edit) {
      const dependencies = node.incoming.filter(key => nodes.get(key)!.type !== "start");
      function boundary(current: boolean) {
        return max(dependencies.map(key => {
          const finish = current ? dates.get(key)!.end : nodes.get(key)!.end;
          if (!isScheduleDate(finish)) throw Error(`Set dates for the predecessors of "${node.name}" before rescheduling.`);
          return node.milestone && node.type === "leaf" ? finish : advance(iso(day(finish) + 1));
        }));
      }
      const oldBound = boundary(false), newBound = boundary(true);
      // An unlinked summary is a rollup, not a fixed release date for its children.
      const gate = node.incoming.find(key => nodes.get(key)!.type === "start" && nodes.get(key)!.incoming.length > 0);
      const oldGate = gate ? nodes.get(gate)!.start : null, newGate = gate ? dates.get(gate)!.start : null;
      if (changedParents && (!isScheduleDate(start) || !isScheduleDate(end)))
        throw Error(`Set the planned dates for "${node.name}" before rescheduling its predecessors.`);
      if (isScheduleDate(start) && isScheduleDate(end)) {
        // A bar-body move shifts both endpoints by the same calendar delta.
        // Count its original working days: the drop interval may cross a
        // different weekend/holiday and must not shorten or lengthen the work.
        const moving = edit && isScheduleDate(node.start) && isScheduleDate(node.end)
          && day(start) - day(node.start) === day(end) - day(node.end);
        const duration = Math.max(1, moving ? count(node.start!, node.end!) : count(start, end));
        let next = start;
        if (!edit && (oldBound !== newBound || oldGate !== newGate)) {
          const candidates: string[] = [];
          if (oldBound && newBound) {
            const gap = start > oldBound ? count(oldBound, iso(day(start) - 1)) : 0;
            candidates.push(node.milestone && !gap ? newBound : advance(newBound, gap));
          }
          if (oldGate && newGate) {
            const offset = start > oldGate ? count(oldGate, iso(day(start) - 1)) : 0;
            candidates.push(advance(newGate, offset));
          }
          next = max(candidates) ?? start;
        } else if (edit) {
          next = advance(max([start, ...(newBound ? [newBound] : []), ...(newGate ? [newGate] : [])])!);
        }
        if (!edit && node.completed) {
          if (next > start) throw Error(`"${node.name}" is already complete. Review its dependencies before moving its predecessor.`);
          next = start;
        }
        // Normalize edited endpoints even when the start did not move (e.g.
        // resizing a finish onto Sunday). Non-working days may lie inside a
        // bar, but neither endpoint of saved work may land on one.
        if (next !== start || edit) { start = next; end = node.milestone || node.type === "start" ? next : advance(next, duration - 1); }
      }
    }
    dates.set(node.key, { start, end });
    if (node.type === "leaf" && start && end && (start !== node.start || end !== node.end)) {
      const [kind, id] = node.key.split(":");
      changes.push({ kind: kind as ScheduleDateChange["kind"], id: Number(id), start, end,
        previousStart: node.start, previousEnd: node.end, ...(!edit ? { automatic: true } : {}) });
    }
  }
  return changes;
}
