"use client";

import type { ScheduleBaseline } from "@/lib/cost-estimate/baseline-model";
import type { ScheduleBaselineProposal } from "@/lib/cost-estimate/baseline-proposal-actions";
import type { CostCategory } from "@/lib/cost-estimate/data";
import type {
  CategoryWorkerAssignments,
  TaskWorkerAssignments,
  Worker,
} from "@/lib/workers/data";

const formatShortDate = (iso: string | null | undefined) =>
  iso
    ? new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
        timeZone: "UTC",
      })
    : "Not set";

const formatTimestamp = (iso: string) =>
  new Date(iso).toLocaleString("en-US", {
    timeZone: "Asia/Manila",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

function formatWorkerDelta(currentCount: number, proposedCount: number) {
  const delta = proposedCount - currentCount;
  if (delta > 0) return `+${delta} ${delta === 1 ? "Worker" : "Workers"}`;
  if (delta < 0) return `${delta} ${Math.abs(delta) === 1 ? "Worker" : "Workers"}`;
  return `Swapped (${proposedCount})`;
}

export function BaselineDetailsContent({
  baseline,
  baselineZero,
  linkedProposal,
  categories,
  workers,
  taskWorkerAssignments,
  categoryWorkerAssignments,
}: {
  baseline: ScheduleBaseline;
  baselineZero?: ScheduleBaseline;
  linkedProposal?: ScheduleBaselineProposal | null;
  categories: CostCategory[];
  workers: Worker[];
  taskWorkerAssignments: TaskWorkerAssignments;
  categoryWorkerAssignments: CategoryWorkerAssignments;
}) {
  const workerNameById = new Map(workers.map((w) => [w.id, w.fullName]));

  // Compute snapshot-vs-Baseline-0 schedule diffs when this baseline wasn't
  // created from a proposal (e.g., PM directly saved Baseline 1+).
  const snapshotRows = baseline.snapshot?.rows ?? [];
  const parentKeys = new Set(snapshotRows.map((r) => r.parent).filter(Boolean));
  const leafRows = snapshotRows.filter((r) => !parentKeys.has(r.key));

  const manualDiffs: Array<{
    key: string;
    name: string;
    changeType: "added" | "updated" | "deleted";
    previousStart: string | null;
    previousEnd: string | null;
    start: string | null;
    end: string | null;
  }> = [];

  if (!linkedProposal && baseline.slot !== 0 && baselineZero?.snapshot?.rows) {
    const zeroRows = baselineZero.snapshot.rows;
    const zeroParents = new Set(zeroRows.map((r) => r.parent).filter(Boolean));
    const zeroLeafMap = new Map(
      zeroRows.filter((r) => !zeroParents.has(r.key)).map((r) => [r.key, r])
    );
    const currentLeafKeys = new Set(leafRows.map((r) => r.key));

    for (const row of leafRows) {
      const prev = zeroLeafMap.get(row.key);
      if (!prev) {
        manualDiffs.push({
          key: row.key,
          name: row.name,
          changeType: "added",
          previousStart: null,
          previousEnd: null,
          start: row.start,
          end: row.end,
        });
      } else if (prev.start !== row.start || prev.end !== row.end || prev.name !== row.name) {
        manualDiffs.push({
          key: row.key,
          name: row.name,
          changeType: "updated",
          previousStart: prev.start,
          previousEnd: prev.end,
          start: row.start,
          end: row.end,
        });
      }
    }
    for (const [key, prev] of zeroLeafMap) {
      if (!currentLeafKeys.has(key)) {
        manualDiffs.push({
          key,
          name: prev.name,
          changeType: "deleted",
          previousStart: prev.start,
          previousEnd: prev.end,
          start: null,
          end: null,
        });
      }
    }
  }

  // Build current assigned resources (materials & workers) for tasks in this baseline.
  const catById = new Map(categories.map((c) => [c.id, c]));
  const taskById = new Map(categories.flatMap((c) => c.tasks.map((t) => [t.id, t])));
  const assignedMaterialRows: Array<{
    key: string;
    taskName: string;
    materialName: string;
    qty: number;
    unit: string;
  }> = [];
  const assignedWorkerRows: Array<{
    key: string;
    taskName: string;
    workers: string[];
  }> = [];

  for (const row of leafRows) {
    const [kind, rawId] = row.key.split(":");
    const id = Number(rawId);
    if (!Number.isSafeInteger(id) || id <= 0) continue;
    if (kind === "task") {
      const task = taskById.get(id);
      if (task) {
        for (const m of task.materialAssignments ?? []) {
          assignedMaterialRows.push({
            key: `t-${id}-m-${m.id}`,
            taskName: row.name,
            materialName: m.materialName,
            qty: m.plannedQuantity,
            unit: m.unit ?? "—",
          });
        }
      }
      const wNames = (taskWorkerAssignments[id] ?? [])
        .map((wid) => workerNameById.get(wid))
        .filter((n): n is string => Boolean(n));
      if (wNames.length > 0) {
        assignedWorkerRows.push({ key: row.key, taskName: row.name, workers: wNames });
      }
    } else if (kind === "category") {
      const cat = catById.get(id);
      if (cat && cat.tasks.length === 0) {
        for (const m of cat.materialAssignments ?? []) {
          assignedMaterialRows.push({
            key: `c-${id}-m-${m.id}`,
            taskName: row.name,
            materialName: m.materialName,
            qty: m.plannedQuantity,
            unit: m.unit ?? "—",
          });
        }
        const wNames = (categoryWorkerAssignments[id] ?? [])
          .map((wid) => workerNameById.get(wid))
          .filter((n): n is string => Boolean(n));
        if (wNames.length > 0) {
          assignedWorkerRows.push({ key: row.key, taskName: row.name, workers: wNames });
        }
      }
    }
  }

  const proposalScheduleChanges = linkedProposal?.proposed_changes ?? [];
  const proposalWorkerChanges = linkedProposal?.worker_changes ?? [];
  const proposalResourceRequests = linkedProposal?.resource_requests ?? [];

  return (
    <div className="flex flex-col gap-5 text-sm text-zinc-700">
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2.5">
        <dt className="text-zinc-500">Saved</dt>
        <dd>{formatTimestamp(baseline.created_at)}</dd>
        <dt className="text-zinc-500">Set by</dt>
        <dd>{baseline.creator_name || "Unknown user"}</dd>
        {linkedProposal && (
          <>
            <dt className="text-zinc-500">Proposed by</dt>
            <dd>
              {linkedProposal.proposer_name} · {formatTimestamp(linkedProposal.proposed_at)}
            </dd>
          </>
        )}
      </dl>

      <section className="-mx-6 border-t border-zinc-200 px-6 pt-4">
        <h3 className="mb-1.5 text-sm font-semibold text-zinc-900">Notes</h3>
        <p className="whitespace-pre-wrap break-words text-sm text-zinc-700">
          {baseline.reason || "No notes recorded."}
        </p>
        {linkedProposal?.review_notes && (
          <p className="mt-2 rounded bg-zinc-50 px-3 py-2 text-xs text-zinc-600">
            <span className="font-medium text-zinc-800">Reviewer notes: </span>
            {linkedProposal.review_notes}
          </p>
        )}
      </section>

      {proposalScheduleChanges.length > 0 && (
        <section className="-mx-6 border-t border-zinc-200 px-6 pt-4">
          <h3 className="mb-2 text-sm font-semibold text-zinc-900">
            Schedule changes ({proposalScheduleChanges.length}{" "}
            {proposalScheduleChanges.length === 1 ? "task" : "tasks"})
          </h3>
          <div className="overflow-x-auto rounded border border-zinc-200">
            <table className="w-full text-left text-xs">
              <thead className="bg-zinc-50 text-zinc-500">
                <tr>
                  <th className="px-3 py-2 font-medium">Task</th>
                  <th className="px-3 py-2 font-medium">Previous</th>
                  <th className="px-3 py-2 font-medium">Saved</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {proposalScheduleChanges.map((change) => (
                  <tr key={`${change.kind}:${change.id}:${change.changeType ?? "updated"}`}>
                    <td className="px-3 py-2 font-medium text-zinc-900">
                      <div>
                        {change.name}
                        {change.changeType === "added" && (
                          <span className="ml-1.5 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800">
                            Added
                          </span>
                        )}
                        {change.changeType === "deleted" && (
                          <span className="ml-1.5 rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-medium text-red-700">
                            Deleted
                          </span>
                        )}
                      </div>
                      {change.detail && (
                        <div className="mt-0.5 text-[11px] font-normal text-zinc-500">{change.detail}</div>
                      )}
                    </td>
                    <td className="px-3 py-2 text-zinc-500 tabular-nums">
                      {change.changeType === "added"
                        ? "—"
                        : `${formatShortDate(change.previousStart)} – ${formatShortDate(change.previousEnd)}`}
                    </td>
                    <td className="px-3 py-2 font-medium text-amber-800 tabular-nums">
                      {change.changeType === "deleted"
                        ? "Removed"
                        : `${formatShortDate(change.start)} – ${formatShortDate(change.end)}`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {proposalScheduleChanges.length === 0 && manualDiffs.length > 0 && (
        <section className="-mx-6 border-t border-zinc-200 px-6 pt-4">
          <h3 className="mb-2 text-sm font-semibold text-zinc-900">
            Schedule changes vs. Baseline 0 ({manualDiffs.length}{" "}
            {manualDiffs.length === 1 ? "task" : "tasks"})
          </h3>
          <div className="overflow-x-auto rounded border border-zinc-200">
            <table className="w-full text-left text-xs">
              <thead className="bg-zinc-50 text-zinc-500">
                <tr>
                  <th className="px-3 py-2 font-medium">Task</th>
                  <th className="px-3 py-2 font-medium">Baseline 0</th>
                  <th className="px-3 py-2 font-medium">{baseline.name}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {manualDiffs.map((diff) => (
                  <tr key={diff.key}>
                    <td className="px-3 py-2 font-medium text-zinc-900">
                      {diff.name}
                      {diff.changeType === "added" && (
                        <span className="ml-1.5 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800">
                          Added
                        </span>
                      )}
                      {diff.changeType === "deleted" && (
                        <span className="ml-1.5 rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-medium text-red-700">
                          Deleted
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-zinc-500 tabular-nums">
                      {diff.changeType === "added"
                        ? "—"
                        : `${formatShortDate(diff.previousStart)} – ${formatShortDate(diff.previousEnd)}`}
                    </td>
                    <td className="px-3 py-2 font-medium text-amber-800 tabular-nums">
                      {diff.changeType === "deleted"
                        ? "Removed"
                        : `${formatShortDate(diff.start)} – ${formatShortDate(diff.end)}`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {proposalWorkerChanges.length > 0 && (
        <section className="-mx-6 border-t border-zinc-200 px-6 pt-4">
          <h3 className="mb-2 text-sm font-semibold text-zinc-900">
            Assigned worker changes ({proposalWorkerChanges.length}{" "}
            {proposalWorkerChanges.length === 1 ? "task" : "tasks"})
          </h3>
          <div className="overflow-x-auto rounded border border-zinc-200">
            <table className="w-full text-left text-xs">
              <thead className="bg-zinc-50 text-zinc-500">
                <tr>
                  <th className="px-3 py-2 font-medium">Task</th>
                  <th className="px-3 py-2 font-medium">Added</th>
                  <th className="px-3 py-2 font-medium">Removed</th>
                  <th className="px-3 py-2 text-right font-medium">Assigned</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {proposalWorkerChanges.map((wc) => (
                  <tr key={`${wc.targetKind}:${wc.targetId}`}>
                    <td className="px-3 py-2 font-medium text-zinc-900">{wc.targetName}</td>
                    <td className="px-3 py-2 text-emerald-700">
                      {wc.addedWorkers.length > 0 ? wc.addedWorkers.join(", ") : "—"}
                    </td>
                    <td className="px-3 py-2 text-red-600">
                      {wc.removedWorkers.length > 0 ? wc.removedWorkers.join(", ") : "—"}
                    </td>
                    <td className="px-3 py-2 text-right text-zinc-600 tabular-nums">
                      {formatWorkerDelta(wc.currentCount, wc.proposedCount)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {proposalResourceRequests.length > 0 && (
        <section className="-mx-6 border-t border-zinc-200 px-6 pt-4">
          <h3 className="mb-2 text-sm font-semibold text-zinc-900">
            Requested resources — Materials &amp; Equipment ({proposalResourceRequests.length})
          </h3>
          <div className="overflow-x-auto rounded border border-zinc-200">
            <table className="w-full text-left text-xs">
              <thead className="bg-zinc-50 text-zinc-500">
                <tr>
                  <th className="px-3 py-2 font-medium">Task</th>
                  <th className="px-3 py-2 font-medium">Type</th>
                  <th className="px-3 py-2 font-medium">Item</th>
                  <th className="px-3 py-2 text-right font-medium">Qty</th>
                  <th className="px-3 py-2 font-medium">Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {proposalResourceRequests.map((req) => (
                  <tr key={req.id}>
                    <td className="px-3 py-2 font-medium text-zinc-900">{req.targetName}</td>
                    <td className="px-3 py-2">
                      <span
                        className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-medium capitalize ${
                          req.kind === "material"
                            ? "bg-blue-50 text-blue-700"
                            : "bg-amber-100 text-amber-800"
                        }`}
                      >
                        {req.kind}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-zinc-800">{req.itemName}</td>
                    <td className="px-3 py-2 text-right text-zinc-600 tabular-nums">
                      {req.quantity} {req.unit}
                    </td>
                    <td className="px-3 py-2 text-zinc-500">{req.notes || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {proposalScheduleChanges.length === 0 && manualDiffs.length === 0 && leafRows.length > 0 && (
        <section className="-mx-6 border-t border-zinc-200 px-6 pt-4">
          <h3 className="mb-2 text-sm font-semibold text-zinc-900">
            Saved schedule ({leafRows.length} {leafRows.length === 1 ? "task" : "tasks"})
          </h3>
          <div className="overflow-x-auto rounded border border-zinc-200">
            <table className="w-full text-left text-xs">
              <thead className="bg-zinc-50 text-zinc-500">
                <tr>
                  <th className="px-3 py-2 font-medium">Task</th>
                  <th className="px-3 py-2 font-medium">Start</th>
                  <th className="px-3 py-2 font-medium">End</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {leafRows.map((row) => (
                  <tr key={row.key}>
                    <td className="px-3 py-2 font-medium text-zinc-900">
                      {row.name}
                      {row.milestone && (
                        <span className="ml-1.5 rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium text-blue-700">
                          Milestone
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-zinc-600 tabular-nums">{formatShortDate(row.start)}</td>
                    <td className="px-3 py-2 text-zinc-600 tabular-nums">{formatShortDate(row.end)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {(assignedMaterialRows.length > 0 || assignedWorkerRows.length > 0) && (
        <section className="-mx-6 border-t border-zinc-200 px-6 pt-4">
          <h3 className="mb-2 text-sm font-semibold text-zinc-900">Assigned resources</h3>
          <div className="space-y-3">
            {assignedMaterialRows.length > 0 && (
              <div className="overflow-x-auto rounded border border-zinc-200">
                <table className="w-full text-left text-xs">
                  <thead className="bg-zinc-50 text-zinc-500">
                    <tr>
                      <th className="px-3 py-2 font-medium">Task</th>
                      <th className="px-3 py-2 font-medium">Material</th>
                      <th className="px-3 py-2 text-right font-medium">Qty</th>
                      <th className="px-3 py-2 text-right font-medium">Unit</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100">
                    {assignedMaterialRows.map((m) => (
                      <tr key={m.key}>
                        <td className="px-3 py-2 font-medium text-zinc-900">{m.taskName}</td>
                        <td className="px-3 py-2 text-zinc-700">{m.materialName}</td>
                        <td className="px-3 py-2 text-right text-zinc-600 tabular-nums">{m.qty}</td>
                        <td className="px-3 py-2 text-right text-zinc-600">{m.unit}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {assignedWorkerRows.length > 0 && (
              <div className="overflow-x-auto rounded border border-zinc-200">
                <table className="w-full text-left text-xs">
                  <thead className="bg-zinc-50 text-zinc-500">
                    <tr>
                      <th className="px-3 py-2 font-medium">Task</th>
                      <th className="px-3 py-2 font-medium">Assigned Workforce</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100">
                    {assignedWorkerRows.map((w) => (
                      <tr key={w.key}>
                        <td className="px-3 py-2 font-medium text-zinc-900">{w.taskName}</td>
                        <td className="px-3 py-2 text-zinc-600">{w.workers.join(", ")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
