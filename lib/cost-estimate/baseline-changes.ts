import { countWorkingDays, toLocalDate } from "@/lib/task-progress/calculate";
import { baselineRows, type BaselineRow, type ScheduleBaseline } from "./baseline-model";

type Schedule = ScheduleBaseline["snapshot"];
export type BaselineChange = { item: string; field: string; before: string; after: string };
const date = (value: string | null) => value ? new Date(`${value}T00:00:00Z`).toLocaleDateString("en-US", {
  timeZone: "UTC", month: "short", day: "numeric", year: "numeric",
}) : "Not scheduled";
const weekdayNames = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const setKey = (values: readonly (string | number)[]) => JSON.stringify([...new Set(values)].sort());

/** Compare saved plan to the live plan. This is a net difference, not an edit audit. */
export function baselineChanges(saved: Schedule, current: Pick<Schedule, "rows" | "links" | "workingDays" | "holidays">): BaselineChange[] {
  const changes: BaselineChange[] = [];
  const previous = new Map(baselineRows(saved.rows).map(row => [row.key, row]));
  const latest = new Map(baselineRows(current.rows).map(row => [row.key, row]));
  const push = (item: string, field: string, before: string, after: string) => changes.push({ item, field, before, after });
  const duration = (row: BaselineRow, calendar: typeof current) => {
    if (row.milestone) return "0 working days";
    if (!row.start || !row.end) return "Not scheduled";
    const count = countWorkingDays(toLocalDate(row.start), toLocalDate(row.end), calendar.workingDays, new Set(calendar.holidays));
    return `${count} working ${count === 1 ? "day" : "days"}`;
  };
  const predecessors = (schedule: typeof current, key: string) => schedule.links.filter(link => link.to === key).map(link => link.from);
  const names = (keys: string[], rows: Map<string, BaselineRow>) => [...new Set(keys)].sort().map(key => rows.get(key)?.name ?? key).join(", ") || "None";
  for (const row of latest.values()) {
    const old = previous.get(row.key);
    if (!old) { push(row.name, "Added task", "Not in this baseline", `${date(row.start)} – ${date(row.end)}`); continue; }
    if (old.name !== row.name) push(row.name, "Task name", old.name, row.name);
    if (old.parent !== row.parent) push(row.name, "Phase", old.parent ? previous.get(old.parent)?.name ?? old.parent : "No phase", row.parent ? latest.get(row.parent)?.name ?? row.parent : "No phase");
    if (old.start !== row.start) push(row.name, "Start date", date(old.start), date(row.start));
    if (old.end !== row.end) push(row.name, "End date", date(old.end), date(row.end));
    const beforeDuration = duration(old, saved), afterDuration = duration(row, current);
    if (beforeDuration !== afterDuration) push(row.name, "Duration", beforeDuration, afterDuration);
    if (old.milestone !== row.milestone) push(row.name, "Milestone", old.milestone ? "Yes" : "No", row.milestone ? "Yes" : "No");
    const beforeLinks = predecessors(saved, row.key), afterLinks = predecessors(current, row.key);
    if (setKey(beforeLinks) !== setKey(afterLinks)) push(row.name, "Predecessors", names(beforeLinks, previous), names(afterLinks, latest));
  }
  for (const row of previous.values()) if (!latest.has(row.key)) push(row.name, "Removed task", `${date(row.start)} – ${date(row.end)}`, "Not in current schedule");
  if (setKey(saved.workingDays) !== setKey(current.workingDays)) {
    const label = (days: number[]) => [...new Set(days)].sort((a,b) => a-b).map(day => weekdayNames[day]).join(", ") || "None";
    push("Project calendar", "Working days", label(saved.workingDays), label(current.workingDays));
  }
  if (setKey(saved.holidays) !== setKey(current.holidays)) {
    const label = (days: string[]) => [...new Set(days)].sort().map(date).join(", ") || "None";
    push("Project calendar", "Excluded holidays", label(saved.holidays), label(current.holidays));
  }
  return changes;
}
