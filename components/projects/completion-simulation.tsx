"use client";

import { useMemo, useState } from "react";
import { ChevronDown, Plus, X } from "lucide-react";
import {
  isDurationRangeValid,
  prepareCompletionSimulation,
  type DurationRange,
  type ScheduleForecastInput,
} from "@/lib/projects/schedule-assessment";

type RangeFields = Record<keyof DurationRange, string>;
type SimulationModel = ReturnType<typeof prepareCompletionSimulation>;
type SimulationResult = Awaited<ReturnType<NonNullable<SimulationModel["run"]>>>;

const durationFields = [
  { key: "optimistic", label: "Shortest" },
  { key: "likely", label: "Most likely" },
  { key: "pessimistic", label: "Longest" },
] as const;
const inputClass = "h-9 w-full min-w-0 rounded-sm border border-zinc-200 bg-white px-2.5 text-sm text-zinc-900 outline-none focus:border-zinc-500";
const secondaryButton = "inline-flex min-h-9 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-sm border border-zinc-200 bg-white px-3 text-sm font-medium text-zinc-800 hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-50";

function numericRange(fields: RangeFields): DurationRange {
  return { optimistic: Number(fields.optimistic), likely: Number(fields.likely), pessimistic: Number(fields.pessimistic) };
}

export function CompletionSimulation({ input, formatDate }: {
  input: ScheduleForecastInput;
  formatDate: (date: string) => string;
}) {
  const simulation = useMemo(() => prepareCompletionSimulation(input), [input]);
  const [taskKey, setTaskKey] = useState("");
  const [ranges, setRanges] = useState<Record<string, RangeFields>>({});
  const [outcome, setOutcome] = useState<{ model: SimulationModel; result: SimulationResult } | null>(null);
  const [error, setError] = useState("");
  const [running, setRunning] = useState(false);

  function updateRanges(next: Record<string, RangeFields>) {
    setRanges(next);
    setOutcome(null);
    setError("");
  }

  const rangeRows = simulation.tasks.filter(task => ranges[task.key]);
  const available = simulation.tasks.filter(task => !ranges[task.key]);
  const selected = available.find(task => task.key === taskKey);
  const validRanges = rangeRows.every(task => isDurationRangeValid(numericRange(ranges[task.key])));
  const hasVaryingTask = rangeRows.some(task => {
    const range = numericRange(ranges[task.key]);
    return range.optimistic < range.pessimistic;
  });

  async function runSimulation() {
    if (!simulation.run || !validRanges || !hasVaryingTask || running) return;
    setRunning(true);
    setOutcome(null);
    setError("");
    try {
      const result = await simulation.run(new Map(rangeRows.map(task => [task.key, numericRange(ranges[task.key])])));
      setOutcome({ model: simulation, result });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The schedule could not be simulated.");
    } finally {
      setRunning(false);
    }
  }

  const result = outcome?.model === simulation ? outcome.result : null;

  return (
    <section className="-mx-6 border-t border-zinc-200 bg-zinc-50 px-6 py-4" aria-label="Monte Carlo simulation">
      <h3 className="font-semibold text-zinc-900">Monte Carlo simulation</h3>
      {simulation.run ? (
        <fieldset className="mt-2 min-w-0 space-y-4" disabled={running} aria-label="Simulation settings">
          <div className="space-y-1">
            <p>Current scheduled finish <strong>{formatDate(simulation.referenceDate)}</strong></p>
            <p className="text-xs leading-relaxed text-zinc-500">Set a range for selected unfinished tasks. Tasks without a range use the current estimate in every run.</p>
          </div>

          <div className="flex items-end gap-2">
            <label className="min-w-0 flex-1">
              <span className="mb-1 block text-xs font-medium">Unfinished task</span>
              <span className="relative block">
                <select value={selected?.key ?? ""} onChange={event => setTaskKey(event.target.value)} className={`${inputClass} flex cursor-pointer appearance-none items-center pr-8`} disabled={!available.length}>
                  <option value="">{available.length ? "Choose a task" : "All unfinished tasks added"}</option>
                  {available.map(task => <option key={task.key} value={task.key}>{task.name}{task.key.startsWith("task:") ? ` (${task.groupName})` : ""}</option>)}
                </select>
                <ChevronDown aria-hidden className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-zinc-400" />
              </span>
            </label>
            <button type="button" disabled={!selected} className={secondaryButton} onClick={() => {
              if (!selected) return;
              updateRanges({ ...ranges, [selected.key]: { optimistic: "", likely: String(selected.duration), pessimistic: "" } });
              setTaskKey("");
            }}><Plus aria-hidden className="size-3.5" /> Add range</button>
          </div>

          {rangeRows.length > 0 && <div className="divide-y divide-zinc-200 border border-zinc-200">
            <h4 className="bg-zinc-50 px-3 py-2 font-medium">Duration ranges <span className="text-xs font-normal text-zinc-500">(working days)</span></h4>
            {rangeRows.map(task => {
              const fields = ranges[task.key];
              const invalid = Object.values(fields).every(Boolean) && !isDurationRangeValid(numericRange(fields));
              return <div key={task.key} className="space-y-2 px-3 py-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="break-words font-medium text-zinc-900">{task.name}</p>
                    <p className="text-xs text-zinc-500">{task.key.startsWith("task:") && `${task.groupName} · `}Current estimate {task.duration} {task.duration === 1 ? "day" : "days"}</p>
                  </div>
                  <button type="button" aria-label={`Remove range for ${task.name}`} className="cursor-pointer p-1 text-zinc-400 hover:text-red-600" onClick={() => {
                    const next = { ...ranges };
                    delete next[task.key];
                    updateRanges(next);
                  }}><X aria-hidden className="size-4" /></button>
                </div>
                <div className="grid gap-2 min-[380px]:grid-cols-3">
                  {durationFields.map(({ key, label }) => <label key={key} className="min-w-0">
                    <span className="mb-1 block text-xs">{label}<span className="sr-only"> (working days)</span></span>
                    <span className="relative block">
                      <input
                        className={`${inputClass} placeholder:text-xs placeholder:text-zinc-400 ${fields[key] ? "pr-10" : ""}`}
                        inputMode="numeric"
                        autoComplete="off"
                        placeholder="Working days"
                        value={fields[key]}
                        onChange={event => updateRanges({ ...ranges, [task.key]: { ...fields, [key]: event.target.value } })}
                      />
                      {fields[key] && <span aria-hidden className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center text-xs text-zinc-500">days</span>}
                    </span>
                  </label>)}
                </div>
                {invalid && <p className="text-xs text-red-600">Use positive whole days in shortest-to-longest order.</p>}
              </div>;
            })}
          </div>}

          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="min-h-9 cursor-pointer rounded-sm bg-zinc-800 px-3 text-sm font-medium text-white hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-50" disabled={!validRanges || !hasVaryingTask} onClick={runSimulation}>
              {running ? "Running simulation…" : "Run simulation"}
            </button>
            {validRanges && !hasVaryingTask && <p className="text-xs text-zinc-500">Give at least one task different shortest and longest durations.</p>}
          </div>
          {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
          {result && <div role="status" className="space-y-1 border border-zinc-200 bg-zinc-50 px-3 py-3">
            <p><strong className="text-zinc-900">{(100 * result.onTime / result.runs).toFixed(1).replace(/\.0$/, "")}%</strong> finished by {formatDate(result.referenceDate)}</p>
            <p>{result.onTime.toLocaleString("en-PH")} of {result.runs.toLocaleString("en-PH")} simulated schedules finished by the scheduled date.</p>
            <p className="text-xs text-zinc-500">Durations varied for {result.rangedTasks} of {result.unfinishedTasks} unfinished tasks.</p>
          </div>}
        </fieldset>
      ) : <p className="mt-2 text-xs text-zinc-500">{simulation.reason}</p>}
    </section>
  );
}
