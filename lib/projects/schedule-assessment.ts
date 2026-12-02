import { dependencyKey, rowPredecessors, type DependencyFields } from "@/lib/cost-estimate/dependency-model";
import type { CostCategory } from "@/lib/cost-estimate/data";
import type { ProjectRow } from "@/lib/projects/data";
import type { ScheduleBaseline } from "@/lib/cost-estimate/baseline-model";
import { calculateCriticalPath } from "@/lib/cost-estimate/critical-path";
import { scheduleContext } from "@/lib/cost-estimate/linked-schedules";

type Records = Record<number, { loggedDates: readonly string[] }>;
export type ScheduleAssessment = {
  risk: "low" | "medium" | "high" | "unassessed" | "completed";
  reason: string;
  forecastDate: string | null;
  taskForecasts: Record<string, { forecastStartDate: string | null; firstRecordedDate: string | null; forecastDate: string; differenceDays: number }>;
  /** Unfinished activities on binding forecast paths; virtual summary gates are omitted. */
  forecastActivities: {
    key: string; name: string; remainingStartDate: string; forecastDate: string;
    predecessorKeys: string[]; finishesProject: boolean;
  }[];
  differenceDays: number | null;
  baselineFinish: string | null;
  referenceDate: string | null;
  referenceKind: "schedule";
  baselineDifferenceDays: number | null;
  targetDifferenceDays: number | null;
  delayedTasks: number;
  /** Unfinished activities only; allowance is measured against CPM latest finish. */
  taskFloat: Record<string, { totalWorkingDays: number; remainingWorkingDays: number; critical: boolean; delayed: boolean }>;
  lastRecordedDate: string | null;
  method: string;
};
type Node = {
  key: string; name: string; start: string; end: string; percent: number;
  milestone: boolean; virtual: boolean; dependencies: string[]; dates: string[];
};
const DAY = 86_400_000;
const ordinal = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / DAY;
const iso = (day: number) => new Date(day * DAY).toISOString().slice(0, 10);
function validDate(value: string | null | undefined): value is string {
  return !!value && value >= "1980-01-01" && value <= "2100-12-31" && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(ordinal(value)) && iso(ordinal(value)) === value;
}

export type ScheduleForecastInput = {
  project: Pick<ProjectRow, "startDate" | "targetEndDate" | "actualEndDate" | "workingDays" | "holidays">;
  categories: CostCategory[]; taskRecords: Records; categoryRecords: Records; today: string;
  /** Baseline 0 establishes the initial plan; viewing saved slots never changes the current schedule reference. */
  baseline?: ScheduleBaseline | null;
};

function prepareScheduleForecast({ project, categories, taskRecords, categoryRecords, today, baseline }: ScheduleForecastInput) {
  const baselineRows = baseline?.snapshot.rows ?? [];
  const parents = new Set(baselineRows.map(row => row.parent).filter(Boolean));
  const baselineEnds = baselineRows.filter(row => !parents.has(row.key)).map(row => row.end).filter(validDate).sort();
  const baselineFinish = baselineEnds.at(-1) ?? null;
  const referenceDate = categories.flatMap(category => (category.tasks.length ? category.tasks : [category])
    .map(row => row.plannedEndDate)).filter(validDate).sort().at(-1) ?? null;
  const result: ScheduleAssessment = { risk: "unassessed", reason: "Add a project schedule and task dates.", forecastDate: null, taskForecasts: {}, forecastActivities: [],
    baselineFinish, referenceDate, referenceKind: "schedule",
    baselineDifferenceDays: null, targetDifferenceDays: null,
    differenceDays: null, delayedTasks: 0, taskFloat: {}, lastRecordedDate: null,
    method: "Recorded progress per elapsed working day; unstarted work uses its planned duration. Finish-to-start dependencies and the project work calendar apply. Dates are estimates; the official schedule is unchanged." };
  const unavailable = (reason = result.reason) => ({ result: { ...result, reason }, network: null });
  if (!baseline || baseline.slot !== 0 || !baselineFinish)
    return unavailable("Save Baseline 0 to assess schedule delays and generate a forecast.");
  if (!validDate(today) || !validDate(project.startDate) || !referenceDate
    || (validDate(project.targetEndDate) && project.targetEndDate < project.startDate)) return unavailable();
  const weekdays = new Set(project.workingDays.filter(day => Number.isInteger(day) && day >= 1 && day <= 7));
  const holidays = new Set(project.holidays);
  const working = (day: number) => weekdays.has(new Date(day * DAY).getUTCDay() || 7) && !holidays.has(iso(day));
  if (!weekdays.size) return unavailable("Set at least one project working day.");
  const counts = new Map<string, number>();
  const count = (start: string, end: string) => {
    const key = `${start}/${end}`;
    if (!counts.has(key)) {
      let total = 0;
      for (let day = ordinal(start); day <= ordinal(end); day++) if (working(day)) total++;
      counts.set(key, total);
    }
    return counts.get(key)!;
  };
  const nextDates = new Map<number, string>();
  const nextWorking = (date: string, after = false) => {
    let day = ordinal(date) + Number(after);
    const firstDay = day;
    const cached = nextDates.get(firstDay);
    if (cached) return cached;
    for (let i = 0; i <= 3660; i++, day++) if (working(day)) {
      const next = iso(day);
      nextDates.set(firstDay, next);
      return next;
    }
    throw new Error("Calendar has no available working days.");
  };
  const workingDates = new Map<string, string[]>();
  const finishAfter = (start: string, duration: number) => {
    const dates = workingDates.get(start) ?? [start];
    if (!workingDates.has(start)) workingDates.set(start, dates);
    const lastDay = ordinal(start) + 3660;
    for (let day = ordinal(dates[dates.length - 1]) + 1; dates.length < duration && day <= lastDay; day++) {
      if (working(day)) dates.push(iso(day));
    }
    if (dates.length >= duration) return dates[duration - 1];
    throw new Error("The recorded pace projects more than ten years of remaining work.");
  };
  const nodes = new Map<string, Node>();
  let invalid = false;
  const dependency = (row: DependencyFields) => rowPredecessors(row).map(dependencyKey);
  function leaf(key: string, row: CostCategory | CostCategory["tasks"][number], records: Records, extra: string[] = []) {
    if (!validDate(row.plannedStartDate) || !validDate(row.plannedEndDate) || row.plannedEndDate < row.plannedStartDate
      || !Number.isFinite(row.percentComplete) || row.percentComplete < 0 || row.percentComplete > 100) { invalid = true; return; }
    const dates = [...new Set(records[row.id]?.loggedDates ?? [])].filter(validDate).sort();
    if (dates.some(date => date > today)) invalid = true;
    nodes.set(key, { key, name: row.name, start: row.plannedStartDate, end: row.plannedEndDate, percent: row.percentComplete,
      milestone: row.isMilestone, virtual: false, dependencies: [...dependency(row), ...extra], dates });
  }
  for (const category of categories) {
    const key = `category:${category.id}`;
    if (!category.tasks.length) leaf(key, category, categoryRecords);
    else {
      // Separate start/finish gates keep summary tasks out of progress totals,
      // while successors correctly wait for the whole group's completion.
      const start = `${key}:start`;
      const gate = { name: category.name, start: project.startDate, end: project.startDate, percent: 0,
        milestone: true, virtual: true, dates: [] };
      nodes.set(start, { ...gate, key: start, dependencies: dependency(category) });
      for (const task of category.tasks) leaf(`task:${task.id}`, task, taskRecords, [start]);
      nodes.set(key, { ...gate, key, dependencies: category.tasks.map(task => `task:${task.id}`) });
    }
  }
  if (invalid) return unavailable("Review missing/invalid task dates or future-dated progress records.");
  const leaves = [...nodes.values()].filter(node => !node.virtual);
  if (!leaves.length) return unavailable("Add scheduled tasks before assessing the project.");
  if (leaves.some(node => !node.milestone && count(node.start, node.end) === 0)) return unavailable("A task has no working days within its planned dates.");
  // Kahn's traversal also validates cycles and missing references in O(V+E).
  const remaining = new Map<string, number>(), successors = new Map<string, string[]>();
  for (const node of nodes.values()) {
    node.dependencies = [...new Set(node.dependencies)];
    remaining.set(node.key, node.dependencies.length);
    for (const predecessor of node.dependencies) {
      if (!nodes.has(predecessor)) return unavailable("A task dependency is missing. Review the task links.");
      const following = successors.get(predecessor) ?? [];
      following.push(node.key); successors.set(predecessor, following);
    }
  }
  const ready = [...nodes.keys()].filter(key => remaining.get(key) === 0), order: Node[] = [];
  for (let i = 0; i < ready.length; i++) {
    const node = nodes.get(ready[i])!; order.push(node);
    for (const next of successors.get(node.key) ?? []) {
      remaining.set(next, remaining.get(next)! - 1);
      if (!remaining.get(next)) ready.push(next);
    }
  }
  if (order.length !== nodes.size) return unavailable("A circular dependency prevents a reliable forecast.");
  const loggedDates = leaves.flatMap(node => node.dates).sort();
  result.lastRecordedDate = loggedDates.at(-1) ?? null;
  const remainingDuration = new Map<string, number>();
  for (const node of leaves) {
    if (node.milestone || node.percent >= 100) continue;
    const lastLog = node.dates.at(-1);
    const elapsed = lastLog ? Math.max(1, count([node.start, node.dates[0]].sort()[0], lastLog)) : 0;
    const duration = node.percent > 0 && elapsed > 0
      ? Math.max(1, Math.ceil((100 - node.percent) / (node.percent / elapsed)))
      : Math.max(1, count(node.start, node.end));
    remainingDuration.set(node.key, duration);
  }
  return { result, network: { nodes, leaves, order, count, working, nextWorking, finishAfter,
    startDate: project.startDate, today, baselineFinish, referenceDate, remainingDuration } };
}

type ForecastNetwork = NonNullable<ReturnType<typeof prepareScheduleForecast>["network"]>;

function projectRemainingSchedule(network: ForecastNetwork, sampleDuration?: (key: string, duration: number) => number) {
  const { order, leaves, startDate, today, nextWorking, finishAfter, remainingDuration } = network;
  const finishes = new Map<string, string>();
  const starts = new Map<string, string>();
  // Only the deterministic forecast needs to trace binding links for display.
  const binding = new Map<string, string[]>();
  for (const node of order) {
    let predecessorFinish = "";
    for (const key of node.dependencies) {
      const finish = finishes.get(key)!;
      if (finish > predecessorFinish) predecessorFinish = finish;
    }
    if (node.virtual) {
      const startGate = node.key.endsWith(":start");
      const date = startGate && predecessorFinish ? nextWorking(predecessorFinish, true) : predecessorFinish || startDate;
      finishes.set(node.key, date);
      if (!sampleDuration) binding.set(node.key, node.dependencies.filter(key => (startGate ? nextWorking(finishes.get(key)!, true) : finishes.get(key)!) === date));
      continue;
    }
    const lastLog = node.dates.at(-1);
    if (node.percent >= 100) {
      if (!lastLog) throw new Error("A completed task has no dated progress record.");
      finishes.set(node.key, lastLog);
      continue;
    }
    if (node.milestone) {
      const date = [node.end, today, predecessorFinish || node.start].sort().at(-1)!;
      starts.set(node.key, date);
      finishes.set(node.key, date);
      if (!sampleDuration) binding.set(node.key, node.dependencies.filter(key => finishes.get(key) === date));
      continue;
    }
    const afterLog = nextWorking(today, lastLog === today);
    const dependencyStart = (key: string) => key.endsWith(":start") ? finishes.get(key)! : nextWorking(finishes.get(key)!, true);
    let earliest = node.start > afterLog ? node.start : afterLog;
    for (const key of node.dependencies) {
      const date = dependencyStart(key);
      if (date > earliest) earliest = date;
    }
    const start = nextWorking(earliest);
    const duration = remainingDuration.get(node.key)!;
    starts.set(node.key, start);
    finishes.set(node.key, finishAfter(start, sampleDuration ? sampleDuration(node.key, duration) : duration));
    if (!sampleDuration) binding.set(node.key, node.dependencies.filter(key => nextWorking(dependencyStart(key)) === start));
  }
  let finish = "";
  for (const node of leaves) if (finishes.get(node.key)! > finish) finish = finishes.get(node.key)!;
  return { finishes, starts, binding, finish };
}

/** Read-only, dependency-aware remaining-duration projection. */
export function assessProjectSchedule(input: ScheduleForecastInput): ScheduleAssessment {
  const { project, categories, today } = input;
  const { result, network } = prepareScheduleForecast(input);
  if (!network) return result;
  const { nodes, leaves, order, working, count, referenceDate, baselineFinish } = network;
  if (!result.lastRecordedDate) return { ...result, reason: "Insufficient data — save a progress log first." };
  if (leaves.some(node => node.percent > 0 && !node.dates.length)) return { ...result, reason: "Recorded progress needs dated logs for each started task." };
  function taskForecasts(finishes: Map<string, string>, starts = new Map<string, string>()): ScheduleAssessment["taskForecasts"] {
    const forecasts: ScheduleAssessment["taskForecasts"] = {};
    for (const node of nodes.values()) {
      if (node.key.endsWith(":start")) continue;
      const plannedEnd = node.virtual ? node.dependencies.map(key => nodes.get(key)!.end).sort().at(-1)! : node.end;
      const finish = finishes.get(node.key) ?? (node.virtual ? node.dependencies.map(key => finishes.get(key)).filter((date): date is string => !!date).sort().at(-1) : undefined);
      const firstRecordedDate = (node.virtual ? node.dependencies.flatMap(key => nodes.get(key)!.dates) : node.dates).slice().sort()[0] ?? null;
      const forecastStartDate = firstRecordedDate ? null : starts.get(node.key) ?? (node.virtual
        ? node.dependencies.map(key => starts.get(key)).filter((date): date is string => !!date).sort()[0] ?? null : null);
      if (finish) forecasts[node.key] = { forecastStartDate, firstRecordedDate, forecastDate: finish, differenceDays: ordinal(finish) - ordinal(plannedEnd) };
    }
    return forecasts;
  }
  const allCompleted = leaves.every(node => node.percent >= 100);
  if (allCompleted) {
    if (leaves.some(node => !node.dates.length)) return { ...result, reason: "Completion needs saved progress records for every task." };
    const finish = validDate(project.actualEndDate) && project.actualEndDate <= today ? project.actualEndDate : result.lastRecordedDate;
    return { ...result, risk: "completed", reason: "All tasks are complete based on saved progress.", forecastDate: finish,
      differenceDays: ordinal(finish) - ordinal(referenceDate),
      baselineDifferenceDays: ordinal(finish) - ordinal(baselineFinish),
      targetDifferenceDays: validDate(project.targetEndDate) ? ordinal(finish) - ordinal(project.targetEndDate) : null,
      taskForecasts: taskForecasts(new Map(leaves.map(node => [node.key, node.dates.at(-1)!]))) };
  }
  if (count(result.lastRecordedDate, today) - Number(working(ordinal(result.lastRecordedDate))) > 2)
    return { ...result, reason: "Progress records are more than two working days old. Update the logs." };
  const behindProgress = new Set<string>();
  for (const node of leaves) {
    if (node.percent >= 100 || today < node.start) continue;
    const duration = count(node.start, node.end);
    const expected = today >= node.end ? 100 : node.milestone ? 0 : Math.min(100, count(node.start, today) / duration * 100);
    if (expected - node.percent > 5) { result.delayedTasks++; behindProgress.add(node.key); }
  }
  let projection: ReturnType<typeof projectRemainingSchedule>;
  try {
    projection = projectRemainingSchedule(network);
  } catch (error) {
    return { ...result, reason: error instanceof Error ? error.message : "The schedule cannot be projected reliably." };
  }
  const { finishes, starts, binding, finish } = projection;
  const difference = ordinal(finish) - ordinal(referenceDate);
  const cpm = calculateCriticalPath(scheduleContext(categories, project.workingDays, project.holidays));
  if (cpm.error) return { ...result, reason: cpm.error };
  // Both ends use the same work calendar. Never subtract a calendar-day delay
  // from working-day float, or add float to an already propagated forecast.
  const workingDifference = (from: string, to: string) => to >= from
    ? count(from, to) - Number(working(ordinal(from)))
    : -(count(to, from) - Number(working(ordinal(to))));
  const exposed: Node[] = [], absorbed: Node[] = [];
  for (const node of leaves) {
    if (node.percent >= 100) continue;
    const dates = cpm.dates[node.key], total = cpm.float[node.key];
    if (!dates || !Number.isFinite(total)) return { ...result, reason: "Complete valid task dates to assess available float." };
    const remaining = workingDifference(finishes.get(node.key)!, dates.lateFinish);
    const critical = total === 0;
    const delayed = behindProgress.has(node.key) || finishes.get(node.key)! > node.end;
    result.taskFloat[node.key] = { totalWorkingDays: total, remainingWorkingDays: remaining, critical, delayed };
    if (delayed) {
      if (critical || remaining <= 0) exposed.push(node);
      else absorbed.push(node);
    }
  }
  const risk = difference > 0 ? "high" : exposed.length ? "medium" : "low";
  const controlling = leaves.filter(node => finishes.get(node.key) === finish);
  // Trace the union of all tied controlling paths, not every possible path.
  // Completed work is historical evidence, not remaining work to perform.
  const endpoints = new Set(controlling.filter(node => node.percent < 100).map(node => node.key));
  const traced = new Set<string>(), pending = [...endpoints];
  while (pending.length) {
    const key = pending.pop()!;
    if (traced.has(key) || nodes.get(key)!.percent >= 100) continue;
    traced.add(key);
    pending.push(...binding.get(key) ?? []);
  }
  // Collapse summary start/finish gates into their real controlling activities.
  const visiblePredecessors = new Map<string, string[]>();
  const forecastActivities: ScheduleAssessment["forecastActivities"] = [];
  for (const node of order) {
    if (!traced.has(node.key)) continue;
    const predecessorKeys = [...new Set((binding.get(node.key) ?? []).flatMap(key => visiblePredecessors.get(key) ?? []))];
    visiblePredecessors.set(node.key, node.virtual ? predecessorKeys : [node.key]);
    if (!node.virtual) forecastActivities.push({ key: node.key, name: node.name,
      remainingStartDate: starts.get(node.key)!, forecastDate: finishes.get(node.key)!, predecessorKeys,
      finishesProject: endpoints.has(node.key) });
  }
  // A zero-duration finish milestone may share its predecessor's finish date.
  // That is one serial path, not two parallel paths ending on the same day.
  for (const activity of forecastActivities) for (const key of activity.predecessorKeys) endpoints.delete(key);
  for (const activity of forecastActivities) activity.finishesProject = endpoints.has(activity.key);
  const named = (rows: Node[]) => rows.slice(0, 2).map(node => `“${node.name}”`).join(", ") + (rows.length > 2 ? ` and ${rows.length - 2} more` : "");
  return { ...result, risk, forecastDate: finish, differenceDays: difference, taskForecasts: taskForecasts(finishes, starts), forecastActivities,
    baselineDifferenceDays: ordinal(finish) - ordinal(baselineFinish),
    targetDifferenceDays: validDate(project.targetEndDate) ? ordinal(finish) - ordinal(project.targetEndDate) : null,
    reason: risk === "high" ? `The dependency path ending at ${named(controlling)} projects completion beyond the current schedule.`
      : risk === "medium" ? `Delayed work on ${named(exposed)} is critical or has exhausted its float; projected completion still fits the current schedule.`
        : absorbed.length ? `Delayed work on ${named(absorbed)} remains within available float; projected completion fits the current schedule.`
          : "Recorded progress and remaining work fit within the current schedule." };
}

export type DurationRange = { optimistic: number; likely: number; pessimistic: number };
export const COMPLETION_SIMULATION_RUNS = 1_000;

export function isDurationRangeValid({ optimistic, likely, pessimistic }: DurationRange) {
  return [optimistic, likely, pessimistic].every(days => Number.isSafeInteger(days) && days > 0)
    && optimistic <= likely && likely <= pessimistic;
}

// Inverse CDF of a triangular distribution, rounded to the nearest working day.
function sampleWorkingDays({ optimistic, likely, pessimistic }: DurationRange, draw: number) {
  const width = pessimistic - optimistic;
  const left = likely - optimistic;
  const sampled = draw < left / width
    ? optimistic + Math.sqrt(draw * width * left)
    : pessimistic - Math.sqrt((1 - draw) * width * (pessimistic - likely));
  return Math.round(sampled);
}

export function prepareCompletionSimulation(input: ScheduleForecastInput) {
  const { result, network } = prepareScheduleForecast(input);
  const unavailable = (reason: string) => ({ reason, tasks: [], run: null });
  if (!network) return unavailable(result.reason);
  const { leaves, remainingDuration, referenceDate, order, today, count, working } = network;
  const { lastRecordedDate } = result;
  if (!remainingDuration.size) return unavailable("There are no unfinished tasks to simulate.");
  if (leaves.some(node => node.percent > 0 && !node.dates.length))
    return unavailable("Recorded progress needs dated logs for each started task.");
  if (lastRecordedDate && count(lastRecordedDate, today) - Number(working(ordinal(lastRecordedDate))) > 2)
    return unavailable("Progress records are more than two working days old. Update the logs.");

  const tasks = input.categories.flatMap(category => {
    const rows = category.tasks.length ? category.tasks : [category];
    return rows.flatMap(row => {
      const key = `${category.tasks.length ? "task" : "category"}:${row.id}`;
      const duration = remainingDuration.get(key);
      return duration === undefined ? [] : [{ key, name: row.name, groupId: category.id, groupName: category.name, duration }];
    });
  });
  const run = async (ranges: ReadonlyMap<string, DurationRange>, random = Math.random) => {
    const variable = new Map<string, DurationRange>();
    for (const [key, range] of ranges) {
      if (!remainingDuration.has(key) || !isDurationRangeValid(range))
        throw new Error("Enter ordered, positive whole working days for each duration range.");
      if (range.optimistic !== range.pessimistic) variable.set(key, range);
    }
    if (!variable.size) throw new Error("At least one task needs a range with different shortest and longest durations.");

    // Check the upper bounds before sampling so an unsupported duration
    // fails consistently, regardless of the random draws in a particular run.
    projectRemainingSchedule(network, (key, days) => ranges.get(key)?.pessimistic ?? days);
    let onTime = 0;
    const sampleDuration = (key: string, days: number) => {
      const range = variable.get(key);
      return range ? sampleWorkingDays(range, random()) : ranges.get(key)?.likely ?? days;
    };
    // Let the browser respond between batches even for large schedules.
    const batchSize = Math.max(1, Math.floor(25_000 / order.length));
    for (let i = 0; i < COMPLETION_SIMULATION_RUNS; i++) {
      if (i > 0 && i % batchSize === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      if (projectRemainingSchedule(network, sampleDuration).finish <= referenceDate) onTime++;
    }
    return { onTime, runs: COMPLETION_SIMULATION_RUNS, rangedTasks: variable.size, unfinishedTasks: tasks.length, referenceDate };
  };

  return { reason: null, referenceDate, tasks, run };
}
