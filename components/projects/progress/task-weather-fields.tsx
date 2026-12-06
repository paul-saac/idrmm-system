"use client";

import { useState } from "react";

/** Weather is a planning label only; milestones cannot be weather-sensitive work. */
export function TaskWeatherFields({ id, isMilestone = false, weatherSensitive = false, showMilestone = true, milestoneReadOnly = false, onWeatherSensitiveChange }: {
  id: string; isMilestone?: boolean; weatherSensitive?: boolean; showMilestone?: boolean; milestoneReadOnly?: boolean; onWeatherSensitiveChange?: (checked: boolean) => void;
}) {
  const [milestone, setMilestone] = useState(isMilestone);
  const [sensitive, setSensitive] = useState(weatherSensitive);
  const checkbox = "peer m-0 block size-[14px] shrink-0 cursor-pointer appearance-none rounded-none border border-zinc-300 bg-white p-0 transition-colors checked:border-zinc-900 focus-visible:ring-2 focus-visible:ring-zinc-200 focus-visible:outline-none disabled:cursor-not-allowed disabled:bg-zinc-100";
  const indicator = <span className="pointer-events-none absolute inset-0 m-auto size-[6px] bg-zinc-900 opacity-0 peer-checked:opacity-100 peer-disabled:bg-zinc-400" />;
  return <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
    <input type="hidden" name="weatherSensitiveField" value="1" />
    {showMilestone && <>
      <input type="hidden" name="milestoneField" value="1" />
      <label htmlFor={`${id}-isMilestone`} className={`flex items-center gap-2 text-sm font-medium ${milestoneReadOnly ? "cursor-not-allowed text-zinc-400" : "cursor-pointer text-zinc-900"}`}>
        <span className="relative flex size-[14px] shrink-0">
          <input id={`${id}-isMilestone`} name="isMilestone" type="checkbox" checked={milestone} disabled={milestoneReadOnly} onChange={event => { if (!milestoneReadOnly) setMilestone(event.target.checked); }} className={checkbox} />
          {indicator}
        </span>
        Milestone
      </label>
    </>}
    {!milestone && <label htmlFor={`${id}-weatherSensitive`} className="flex cursor-pointer items-center gap-2 text-sm font-medium text-zinc-900">
      <span className="relative flex size-[14px] shrink-0">
        <input id={`${id}-weatherSensitive`} name="weatherSensitive" type="checkbox" checked={sensitive} onChange={event => { const next = event.target.checked; setSensitive(next); onWeatherSensitiveChange?.(next); }} className={checkbox} />
        {indicator}
      </span>
      Weather sensitive
    </label>}
  </div>;
}
