"use client";

import { useEffect, useState } from "react";
import { DatePicker } from "@/components/ui/date-picker";
import { Modal, ModalFooter } from "@/components/ui/modal";
import { RequiredMark } from "@/components/ui/required-mark";
import { listScheduleDecisions, saveScheduleDecision, type ScheduleDecision, type ScheduleDecisionTarget } from "@/lib/cost-estimate/foreman-schedule-actions";

const FIELD = "w-full rounded border border-zinc-200 bg-white px-3 py-2 text-sm";
const SECONDARY = "cursor-pointer rounded border border-zinc-200 bg-white px-4 py-2 text-sm hover:bg-zinc-50 disabled:opacity-50";
const PRIMARY = "cursor-pointer rounded bg-zinc-900 px-4 py-2 text-sm font-semibold text-white hover:bg-zinc-800 disabled:opacity-50";

export function ScheduleDecisionModal({ projectId, target, onClose, onSaved }: {
  projectId: number;
  target: ScheduleDecisionTarget;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [start, setStart] = useState(target.start ?? "");
  const [end, setEnd] = useState(target.end ?? "");
  const [reason, setReason] = useState("");
  const [updateDates, setUpdateDates] = useState(!target.completed);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  return (
    <Modal open onClose={() => { if (!pending) onClose(); }} title="Record site decision" description={target.name} className="mobile-full-page">
      <form id="site-decision-form" className="grid gap-4" onSubmit={async event => {
        event.preventDefault();
        if (pending) return;
        setPending(true);
        setError("");
        try {
          const result = await saveScheduleDecision(projectId, {
            kind: target.kind, id: target.id, start, end, previousStart: target.start, previousEnd: target.end,
          }, reason, updateDates);
          if (result.error) setError(result.error);
          else onSaved();
        } catch {
          setError("Could not save the site decision. Try again.");
        } finally {
          setPending(false);
        }
      }}>
        {!target.completed && (
          <label className="flex items-center gap-2 text-sm">
            <span className="relative inline-flex size-4 shrink-0">
              <input type="checkbox" checked={updateDates} disabled={pending} onChange={event => setUpdateDates(event.target.checked)}
                className="peer size-4 appearance-none border border-zinc-300 bg-white checked:border-zinc-900 focus-visible:outline-2" />
              <span aria-hidden="true" className="pointer-events-none absolute inset-[4px] bg-zinc-900 opacity-0 peer-checked:opacity-100" />
            </span>
            Adjust planned dates
          </label>
        )}
        {updateDates && (
          <div className="grid grid-cols-2 gap-3">
            <div className="min-w-0">
              <label htmlFor="site-decision-start" className="text-sm">Planned start<RequiredMark /></label>
              <DatePicker id="site-decision-start" ariaLabel="Planned start" floating className={FIELD} value={start}
                min="1980-01-01" max="2100-12-31" disabled={pending} onChange={setStart} />
            </div>
            <div className="min-w-0">
              <label htmlFor="site-decision-end" className="text-sm">Planned end<RequiredMark /></label>
              <DatePicker id="site-decision-end" ariaLabel="Planned end" floating className={FIELD} value={end}
                min={start || "1980-01-01"} max="2100-12-31" disabled={pending} onChange={setEnd} />
            </div>
          </div>
        )}
        <label className="grid gap-1.5 text-sm">
          <span>Reason<RequiredMark /></span>
          <textarea className={FIELD} value={reason} onChange={event => setReason(event.target.value)}
            rows={3} required maxLength={1000} disabled={pending} />
        </label>
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      </form>
      <ModalFooter>
        <button type="button" onClick={onClose} disabled={pending} className={SECONDARY}>Cancel</button>
        <button type="submit" form="site-decision-form" disabled={pending || !reason.trim() || (updateDates && (!start || !end || (start === target.start && end === target.end)))}
          className={PRIMARY}>{pending ? "Saving..." : "Save decision"}</button>
      </ModalFooter>
    </Modal>
  );
}

const formatDate = (date: string | null) => date
  ? new Date(`${date}T00:00:00Z`).toLocaleDateString("en-PH", { timeZone: "UTC", dateStyle: "medium" }) : "Not set";
const formatRange = (start: string | null, end: string | null) => start === end ? formatDate(start) : `${formatDate(start)} – ${formatDate(end)}`;

export function ScheduleDecisionHistory({ projectId, onClose }: { projectId: number; onClose: () => void }) {
  const [decisions, setDecisions] = useState<ScheduleDecision[]>([]);
  const [before, setBefore] = useState<number>();
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    listScheduleDecisions(projectId, before).then(result => {
      if (!active) return;
      if (result.error) setError(result.error);
      else if (result.decisions) {
        const entries = result.decisions;
        setDecisions(previous => before === undefined ? entries : [...previous, ...entries]);
        setHasMore(entries.length === 25);
      }
    }).catch(() => { if (active) setError("Could not load schedule decisions. Try again."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [projectId, before]);

  return (
    <Modal open onClose={onClose} title="Schedule decisions" className="mobile-full-page">
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {!loading && !error && decisions.length === 0 && <p className="text-sm text-zinc-500">No site decisions recorded.</p>}
      <ul className="divide-y divide-zinc-200">
        {decisions.map(entry => (
          <li key={entry.id} className="grid gap-2 py-4 first:pt-0">
            <strong className="text-sm">{entry.task_name}</strong>
            <p className="text-xs text-zinc-500">{entry.actor_name} · {new Date(entry.recorded_at).toLocaleString("en-PH", { timeZone: "Asia/Manila", dateStyle: "medium", timeStyle: "short" })}</p>
            <p className="whitespace-pre-wrap break-words text-sm">{entry.reason}</p>
            {entry.changes.length === 0 ? <p className="text-xs text-zinc-500">No planned dates changed.</p> :
              <dl className="grid gap-2 bg-zinc-50 p-3 text-xs">
                {entry.changes.map((change, index) => (
                  <div key={index}>
                    <dt className="font-medium">{change.taskName}{change.automatic ? " (linked task)" : ""}</dt>
                    <dd className="text-zinc-600">{formatRange(change.previousStart, change.previousEnd)} → {formatRange(change.start, change.end)}</dd>
                  </div>
                ))}
              </dl>}
          </li>
        ))}
      </ul>
      {loading && <p role="status" className="text-sm text-zinc-500">Loading schedule decisions...</p>}
      {hasMore && !loading && !error && (
        <button type="button" className={SECONDARY}
          onClick={() => { setLoading(true); setBefore(decisions.at(-1)?.id); }}>Load more</button>
      )}
      <ModalFooter><button type="button" className={SECONDARY} onClick={onClose}>Close</button></ModalFooter>
    </Modal>
  );
}
