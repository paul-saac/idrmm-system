"use client";

import { useEffect, useId, useState } from "react";
import { ChartGantt, ChevronDown, ChevronRight } from "lucide-react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Modal, ModalFooter } from "@/components/ui/modal";
import { RequiredMark } from "@/components/ui/required-mark";
import {
  cancelBaselineProposal,
  reviewBaselineProposal,
  submitBaselineProposal,
  updateBaselineProposal,
  type DraftProposalSnapshot,
  type ProposedResourceRequest,
  type ProposedScheduleChange,
  type ProposedWorkerChange,
  type ScheduleBaselineProposal,
} from "@/lib/cost-estimate/baseline-proposal-actions";
import { baselineSlotName, type ScheduleBaseline } from "@/lib/cost-estimate/baseline-model";

const formatShortDate = (iso: string | null) =>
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

const STATUS_BADGE: Record<ScheduleBaselineProposal["status"], string> = {
  pending: "border-amber-200 bg-amber-50 text-amber-800",
  approved: "border-emerald-200 bg-emerald-50 text-emerald-800",
  rejected: "border-red-200 bg-red-50 text-red-700",
  cancelled: "border-zinc-200 bg-zinc-100 text-zinc-600",
};

function renderWorkerDelta(currentCount: number, proposedCount: number) {
  const delta = proposedCount - currentCount;
  if (delta > 0) {
    return (
      <span className="text-zinc-600">
        +{delta} {delta === 1 ? "Worker" : "Workers"}
      </span>
    );
  }
  if (delta < 0) {
    return (
      <span className="text-zinc-600">
        {delta} {Math.abs(delta) === 1 ? "Worker" : "Workers"}
      </span>
    );
  }
  return <span className="text-zinc-600">Swapped ({proposedCount})</span>;
}

export type EditingProposalContext = {
  id: number;
  mode: "edit" | "revise";
  slot: number;
  reason: string;
  initialSnapshotJson?: string;
};

export function SubmitBaselineProposalModal({
  open,
  projectId,
  changes,
  draftSnapshot,
  editingProposal,
  onSelectResourceRequest,
  onClose,
  onSubmitted,
}: {
  open: boolean;
  projectId: number;
  changes: ProposedScheduleChange[];
  draftSnapshot: DraftProposalSnapshot | null;
  editingProposal?: EditingProposalContext | null;
  onSelectResourceRequest?: (request: ProposedResourceRequest) => void;
  onClose: () => void;
  onSubmitted: (proposal: ScheduleBaselineProposal) => void;
}) {
  const formId = useId();
  const [slot, setSlot] = useState(editingProposal?.slot ?? 1);
  const [reason, setReason] = useState(editingProposal?.reason ?? "");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setSlot(editingProposal?.slot ?? 1);
    setReason(editingProposal?.reason ?? "");
    setError("");
  }, [open, editingProposal]);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError("");
    try {
      const result =
        editingProposal?.mode === "edit"
          ? await updateBaselineProposal(projectId, editingProposal.id, slot, reason, changes, draftSnapshot)
          : await submitBaselineProposal(
              projectId,
              slot,
              reason,
              changes,
              draftSnapshot,
              editingProposal?.mode === "revise" ? editingProposal.id : null
            );
      if (result.error || !result.proposal) {
        setError(result.error ?? "Could not submit proposal.");
        return;
      }
      setReason("");
      onSubmitted(result.proposal);
    } finally {
      setSubmitting(false);
    }
  }

  const hasEditDiff =
    !editingProposal ||
    !editingProposal.initialSnapshotJson ||
    JSON.stringify(draftSnapshot ?? null) !== editingProposal.initialSnapshotJson ||
    slot !== editingProposal.slot ||
    reason.trim() !== editingProposal.reason.trim();
  const resourceRequests: ProposedResourceRequest[] = draftSnapshot?.resourceRequests ?? [];
  const workerChanges: ProposedWorkerChange[] = draftSnapshot?.workerChanges ?? [];
  const modalTitle =
    editingProposal?.mode === "edit"
      ? "Edit baseline proposal"
      : editingProposal?.mode === "revise"
        ? "Revise baseline proposal"
        : "Submit baseline proposal";
  const submitButtonLabel = submitting
    ? editingProposal?.mode === "edit"
      ? "Saving…"
      : "Submitting…"
    : editingProposal?.mode === "edit"
      ? `Save changes (${baselineSlotName(slot)})`
      : editingProposal?.mode === "revise"
        ? `Resubmit for approval (${baselineSlotName(slot)})`
        : `Submit for approval (${baselineSlotName(slot)})`;

  return (
    <Modal
      open={open}
      onClose={() => !submitting && onClose()}
      title={modalTitle}
      icon={<ChartGantt className="size-5" />}
    >
      <form id={formId} onSubmit={handleSubmit} className="space-y-4">
        {editingProposal?.mode !== "revise" && (
          <p className="text-sm text-zinc-600">
            {editingProposal?.mode === "edit"
              ? "Saving updates your pending proposal and records this edit in the proposal audit trail. The live schedule and "
              : "Your draft changes will be submitted to the Project Manager for review. The live schedule and "}
            <span className="font-medium text-zinc-900">Baseline 0</span> remain unchanged until approved.
          </p>
        )}

        <label className="flex flex-col gap-1.5 text-sm font-medium text-zinc-900">
          <span>Target baseline slot<RequiredMark /></span>
          <div className="relative">
            <select
              value={slot}
              onChange={(e) => setSlot(Number(e.target.value))}
              disabled={submitting}
              className="w-full cursor-pointer appearance-none rounded border border-zinc-200 bg-white px-3 py-2 pr-8 text-sm font-normal text-zinc-900 outline-none focus:border-zinc-500 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {Array.from({ length: 10 }, (_, index) => index + 1).map((value) => (
                <option key={value} value={value}>
                  {baselineSlotName(value)}
                </option>
              ))}
            </select>
            <ChevronDown
              aria-hidden
              className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-zinc-400"
            />
          </div>
        </label>

        <label className="flex flex-col gap-1.5 text-sm font-medium text-zinc-900">
          <span>Reason for schedule adjustment<RequiredMark /></span>
          <textarea
            rows={3}
            required
            maxLength={1000}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            disabled={submitting}
            placeholder="Explain why the schedule needs to be adjusted (e.g., 3 days of heavy rain halted excavation, material delivery delay, re-sequencing)."
            className="rounded border border-zinc-200 bg-white px-3 py-2 text-sm font-normal text-zinc-900 outline-none focus:border-zinc-500"
          />
        </label>

        {changes.length > 0 && (
          <div className="space-y-1.5">
            <p className="text-sm font-medium text-zinc-900">
              Proposed schedule changes ({changes.length} {changes.length === 1 ? "task" : "tasks"})
            </p>
            <div className="overflow-x-auto rounded border border-zinc-200">
              <table className="w-full text-left text-xs">
                <thead className="bg-zinc-50 text-zinc-500">
                  <tr>
                    <th className="px-3 py-2 font-medium">Task</th>
                    <th className="px-3 py-2 font-medium">Current</th>
                    <th className="px-3 py-2 font-medium">Proposed</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100">
                  {changes.map((change) => (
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
                          {change.automatic && (
                            <span className="ml-1.5 rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] font-normal text-zinc-500">
                              Linked
                            </span>
                          )}
                        </div>
                        {change.detail && <div className="mt-0.5 text-[11px] font-normal text-zinc-500">{change.detail}</div>}
                      </td>
                      <td className="px-3 py-2 text-zinc-500 tabular-nums">
                        {change.changeType === "added" ? "—" : `${formatShortDate(change.previousStart)} – ${formatShortDate(change.previousEnd)}`}
                      </td>
                      <td className="px-3 py-2 font-medium text-amber-800 tabular-nums">
                        {change.changeType === "deleted" ? "Removed" : `${formatShortDate(change.start)} – ${formatShortDate(change.end)}`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {workerChanges.length > 0 && (
          <div className="space-y-1.5">
            <p className="text-sm font-medium text-zinc-900">
              Assigned worker changes ({workerChanges.length} {workerChanges.length === 1 ? "task" : "tasks"})
            </p>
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
                  {workerChanges.map((wc) => (
                    <tr key={`${wc.targetKind}:${wc.targetId}`}>
                      <td className="px-3 py-2 font-medium text-zinc-900">{wc.targetName}</td>
                      <td className="px-3 py-2 text-emerald-700">
                        {wc.addedWorkers.length > 0 ? wc.addedWorkers.join(", ") : "—"}
                      </td>
                      <td className="px-3 py-2 text-red-600">
                        {wc.removedWorkers.length > 0 ? wc.removedWorkers.join(", ") : "—"}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {renderWorkerDelta(wc.currentCount, wc.proposedCount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {resourceRequests.length > 0 && (
          <div className="space-y-1.5">
            <p className="text-sm font-medium text-zinc-900">
              Requested resources — Materials &amp; Equipment ({resourceRequests.length})
            </p>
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
                  {resourceRequests.map((req) => (
                    <tr
                      key={req.id}
                      onClick={onSelectResourceRequest ? () => onSelectResourceRequest(req) : undefined}
                      title={onSelectResourceRequest ? `Click to edit this request in ${req.targetName}` : undefined}
                      className={onSelectResourceRequest ? "cursor-pointer transition hover:bg-amber-50/70" : undefined}
                    >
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
          </div>
        )}

        {error && (
          <p role="alert" className="text-sm text-red-600">
            {error}
          </p>
        )}

        <ModalFooter>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="cursor-pointer rounded border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-700 hover:bg-zinc-50 disabled:opacity-50"
          >
            Back to draft
          </button>
          <button
            type="submit"
            form={formId}
            disabled={
              submitting ||
              !reason.trim() ||
              (changes.length === 0 && resourceRequests.length === 0 && workerChanges.length === 0) ||
              !hasEditDiff
            }
            className="cursor-pointer rounded bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {submitButtonLabel}
          </button>
        </ModalFooter>
      </form>
    </Modal>
  );
}

export function BaselineProposalsModal({
  open,
  projectId,
  proposals,
  loading,
  canReview,
  canPropose = false,
  initialProposalId,
  onEditProposal,
  onReviseProposal,
  onClose,
  onUpdated,
  onApprovedBaseline,
}: {
  open: boolean;
  projectId: number;
  proposals: ScheduleBaselineProposal[];
  loading: boolean;
  canReview: boolean;
  canPropose?: boolean;
  initialProposalId?: number | null;
  onEditProposal?: (proposal: ScheduleBaselineProposal) => void;
  onReviseProposal?: (proposal: ScheduleBaselineProposal) => void;
  onClose: () => void;
  onUpdated: (proposal: ScheduleBaselineProposal) => void;
  onApprovedBaseline?: (baseline: ScheduleBaseline | null) => void;
}) {
  const [notesById, setNotesById] = useState<Record<number, string>>({});
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [selectedProposalId, setSelectedProposalId] = useState<number | null>(null);
  useEffect(() => {
    if (open && initialProposalId && proposals.some((p) => p.id === initialProposalId)) {
      setSelectedProposalId(initialProposalId);
    }
  }, [open, initialProposalId, proposals]);
  const [pendingReviewAction, setPendingReviewAction] = useState<{
    proposal: ScheduleBaselineProposal;
    decision: "approved" | "rejected";
  } | null>(null);
  const selectedProposal = proposals.find((p) => p.id === selectedProposalId) ?? null;

  async function handleReview(
    proposalId: number,
    decision: "approved" | "rejected",
    expectedEditCount?: number | null
  ) {
    if (busyId !== null) return;
    setBusyId(proposalId);
    setError("");
    try {
      const result = await reviewBaselineProposal(
        projectId,
        proposalId,
        decision,
        notesById[proposalId] ?? "",
        expectedEditCount
      );
      if (result.error || !result.proposal) {
        setError(result.error ?? "Could not save review.");
        return;
      }
      setPendingReviewAction(null);
      onUpdated(result.proposal);
      if (decision === "approved") {
        onApprovedBaseline?.(result.baseline ?? null);
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handleCancel(proposalId: number) {
    if (busyId !== null) return;
    setBusyId(proposalId);
    setError("");
    try {
      const result = await cancelBaselineProposal(projectId, proposalId);
      if (result.error || !result.proposal) {
        setError(result.error ?? "Could not cancel proposal.");
        return;
      }
      onUpdated(result.proposal);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <>
      <Modal
        open={open}
        onClose={() => {
          if (busyId !== null) return;
          setSelectedProposalId(null);
          onClose();
        }}
        title="Baseline proposals"
        icon={<ChartGantt className="size-5" />}
      >
        <div className="space-y-4">
          <p className="text-sm text-zinc-600">
            {canReview
              ? "Select a proposal below to review its full schedule, worker, and resource details before approving or rejecting."
              : "Select a proposal below to view the full details and approval status."}
          </p>

          {error && !selectedProposal && (
            <p role="alert" className="text-sm text-red-600">
              {error}
            </p>
          )}

          {loading ? (
            <p className="py-6 text-center text-sm text-zinc-500">Loading proposals…</p>
          ) : proposals.length === 0 ? (
            <div className="rounded border border-zinc-200 bg-zinc-50 px-4 py-6 text-center text-sm text-zinc-500">
              No baseline proposals yet.
            </div>
          ) : (
            <div className="divide-y divide-zinc-200 overflow-hidden rounded border border-zinc-200 bg-white">
              {proposals.map((proposal) => (
                <button
                  key={proposal.id}
                  type="button"
                  onClick={() => {
                    setError("");
                    setSelectedProposalId(proposal.id);
                  }}
                  className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-zinc-50"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-zinc-900">
                        {baselineSlotName(proposal.slot)}
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-xs font-medium capitalize ${STATUS_BADGE[proposal.status]}`}
                      >
                        {proposal.status}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-zinc-500">
                      {proposal.revised_from_proposal_id ? "Resubmitted by" : "Proposed by"}{" "}
                      <span className="font-medium text-zinc-700">{proposal.proposer_name}</span> ·{" "}
                      {formatTimestamp(proposal.proposed_at)}
                      {(proposal.edit_count ?? 0) > 0 && (
                        <span className="ml-1.5 text-zinc-400">
                          · Edited {proposal.edit_count} {proposal.edit_count === 1 ? "time" : "times"}
                        </span>
                      )}
                      {proposal.revised_from_proposal_id && (
                        <span className="ml-1.5 text-zinc-400">· Revision</span>
                      )}
                    </p>
                  </div>
                  <ChevronRight aria-hidden className="size-4 shrink-0 text-zinc-400" />
                </button>
              ))}
            </div>
          )}

          <ModalFooter>
            <button
              type="button"
              disabled={busyId !== null}
              onClick={() => {
                setSelectedProposalId(null);
                onClose();
              }}
              className="cursor-pointer rounded border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-700 hover:bg-zinc-50"
            >
              Close
            </button>
          </ModalFooter>
        </div>
      </Modal>

      <Modal
        open={selectedProposal !== null}
        onClose={() => {
          if (busyId !== null) return;
          setSelectedProposalId(null);
          setError("");
        }}
        variant="centered"
        size="medium"
        title={selectedProposal ? `${baselineSlotName(selectedProposal.slot)} proposal` : "Proposal details"}
        icon={<ChartGantt className="size-5" />}
      >
        {selectedProposal && (() => {
          const proposal = selectedProposal;
          const isBusy = busyId === proposal.id;
          const latestEdit =
            proposal.edit_history && proposal.edit_history.length > 0
              ? proposal.edit_history[proposal.edit_history.length - 1]
              : null;
          const lastEditedAt = latestEdit?.edited_at ?? proposal.edited_at ?? null;
          const lastEditorName = latestEdit?.editor_name ?? proposal.proposer_name;
          return (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-xs font-medium capitalize ${STATUS_BADGE[proposal.status]}`}
                  >
                    {proposal.status}
                  </span>
                  <span className="text-xs text-zinc-500">
                    {proposal.revised_from_proposal_id ? "Resubmitted by" : "Proposed by"}{" "}
                    <span className="font-medium text-zinc-700">{proposal.proposer_name}</span> ·{" "}
                    {formatTimestamp(proposal.proposed_at)}
                  </span>
                </div>
                {lastEditedAt && (
                  <span className="text-xs text-zinc-500">
                    Edited by <span className="font-medium text-zinc-700">{lastEditorName}</span> ·{" "}
                    {formatTimestamp(lastEditedAt)}
                  </span>
                )}
              </div>

              <div className="rounded bg-zinc-50 px-3 py-2.5 text-sm text-zinc-800">
                <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">Reason: </span>
                {proposal.reason}
              </div>

              {proposal.proposed_changes.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-sm font-medium text-zinc-900">
                    Proposed schedule changes ({proposal.proposed_changes.length}{" "}
                    {proposal.proposed_changes.length === 1 ? "task" : "tasks"})
                  </p>
                  <div className="overflow-x-auto rounded border border-zinc-200">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-zinc-50 text-zinc-500">
                        <tr>
                          <th className="px-3 py-2 font-medium">Task</th>
                          <th className="px-3 py-2 font-medium">Previous</th>
                          <th className="px-3 py-2 font-medium">Proposed</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-100">
                        {proposal.proposed_changes.map((change) => (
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
                                {change.automatic && (
                                  <span className="ml-1.5 rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] font-normal text-zinc-500">
                                    Linked
                                  </span>
                                )}
                              </div>
                              {change.detail && <div className="mt-0.5 text-[11px] font-normal text-zinc-500">{change.detail}</div>}
                            </td>
                            <td className="px-3 py-2 text-zinc-500 tabular-nums">
                              {change.changeType === "added" ? "—" : `${formatShortDate(change.previousStart)} – ${formatShortDate(change.previousEnd)}`}
                            </td>
                            <td className="px-3 py-2 font-medium text-amber-800 tabular-nums">
                              {change.changeType === "deleted" ? "Removed" : `${formatShortDate(change.start)} – ${formatShortDate(change.end)}`}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {proposal.worker_changes && proposal.worker_changes.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-sm font-medium text-zinc-900">
                    Assigned worker changes ({proposal.worker_changes.length}{" "}
                    {proposal.worker_changes.length === 1 ? "task" : "tasks"})
                  </p>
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
                        {proposal.worker_changes.map((wc) => (
                          <tr key={`${wc.targetKind}:${wc.targetId}`}>
                            <td className="px-3 py-2 font-medium text-zinc-900">{wc.targetName}</td>
                            <td className="px-3 py-2 text-emerald-700">
                              {wc.addedWorkers.length > 0 ? wc.addedWorkers.join(", ") : "—"}
                            </td>
                            <td className="px-3 py-2 text-red-600">
                              {wc.removedWorkers.length > 0 ? wc.removedWorkers.join(", ") : "—"}
                            </td>
                            <td className="px-3 py-2 text-right tabular-nums">
                              {renderWorkerDelta(wc.currentCount, wc.proposedCount)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {proposal.resource_requests && proposal.resource_requests.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-sm font-medium text-zinc-900">
                    Requested resources — Materials &amp; Equipment ({proposal.resource_requests.length})
                  </p>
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
                        {proposal.resource_requests.map((req) => (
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
                </div>
              )}

              {proposal.reviewed_at && proposal.status !== "cancelled" && (
                <p className="text-xs text-zinc-500">
                  {proposal.status === "approved" ? "Approved" : "Rejected"} by{" "}
                  <span className="font-medium text-zinc-700">{proposal.reviewer_name ?? "Reviewer"}</span> ·{" "}
                  {formatTimestamp(proposal.reviewed_at)}
                  {proposal.review_notes && (
                    <span className="mt-1 block text-zinc-700">Review notes: {proposal.review_notes}</span>
                  )}
                </p>
              )}

              {proposal.status === "pending" && canReview && (
                <div className="space-y-2 border-t border-zinc-200 pt-3">
                  <input
                    type="text"
                    maxLength={1000}
                    value={notesById[proposal.id] ?? ""}
                    onChange={(e) => setNotesById((prev) => ({ ...prev, [proposal.id]: e.target.value }))}
                    disabled={isBusy}
                    placeholder="Optional review notes (shown to the Foreman)…"
                    className="w-full rounded border border-zinc-200 px-3 py-2 text-sm text-zinc-900 outline-none focus:border-zinc-500"
                  />
                </div>
              )}

              {error && (
                <p role="alert" className="text-sm text-red-600">
                  {error}
                </p>
              )}

              <ModalFooter>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => {
                    setSelectedProposalId(null);
                    setError("");
                  }}
                  className="cursor-pointer rounded border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-700 hover:bg-zinc-50 disabled:opacity-50"
                >
                  Close
                </button>
                {proposal.status === "pending" && !canReview && canPropose && (
                  <>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleCancel(proposal.id)}
                      className="cursor-pointer rounded border border-red-200 bg-white px-3 py-2 text-sm font-medium text-red-600 hover:bg-red-50 disabled:opacity-50"
                    >
                      {isBusy ? "Cancelling…" : "Cancel proposal"}
                    </button>
                    {canPropose && onEditProposal && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setSelectedProposalId(null);
                          onEditProposal(proposal);
                        }}
                        className="cursor-pointer rounded bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
                      >
                        Edit
                      </button>
                    )}
                  </>
                )}
                {proposal.status === "rejected" && !canReview && canPropose && onReviseProposal && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => {
                      setSelectedProposalId(null);
                      onReviseProposal(proposal);
                    }}
                    className="cursor-pointer rounded bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
                  >
                    Revise
                  </button>
                )}
                {proposal.status === "pending" && canReview && (
                  <>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => {
                        setError("");
                        setPendingReviewAction({ proposal, decision: "rejected" });
                      }}
                      className="cursor-pointer rounded border border-red-200 bg-white px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                    >
                      Reject
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => {
                        setError("");
                        setPendingReviewAction({ proposal, decision: "approved" });
                      }}
                      className="cursor-pointer rounded bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
                    >
                      Approve &amp; apply to {baselineSlotName(proposal.slot)}
                    </button>
                  </>
                )}
              </ModalFooter>
            </div>
          );
        })()}
      </Modal>

      <ConfirmDialog
        open={pendingReviewAction !== null}
        title={
          pendingReviewAction?.decision === "approved"
            ? `Approve & apply to ${baselineSlotName(pendingReviewAction.proposal.slot)}?`
            : `Reject ${pendingReviewAction ? baselineSlotName(pendingReviewAction.proposal.slot) : ""} proposal?`
        }
        message={
          pendingReviewAction?.decision === "approved"
            ? `This will apply ${pendingReviewAction.proposal.proposer_name}'s ${pendingReviewAction.proposal.revised_from_proposal_id ? "resubmitted " : ""}proposal to the live project schedule and save ${baselineSlotName(pendingReviewAction.proposal.slot)}. Baseline 0 will remain unchanged.`
            : `This will reject ${pendingReviewAction?.proposal.proposer_name ?? "the Foreman"}'s ${pendingReviewAction?.proposal.revised_from_proposal_id ? "resubmitted " : ""}proposal. The live schedule and Baseline 0 will remain unchanged.`
        }
        confirmLabel={pendingReviewAction?.decision === "approved" ? "Approve & apply" : "Reject"}
        confirmVariant={pendingReviewAction?.decision === "approved" ? "primary" : "danger"}
        pendingLabel={pendingReviewAction?.decision === "approved" ? "Applying..." : "Rejecting..."}
        pending={pendingReviewAction !== null && busyId === pendingReviewAction.proposal.id}
        error={error || null}
        onConfirm={() => {
          if (!pendingReviewAction) return;
          void handleReview(
            pendingReviewAction.proposal.id,
            pendingReviewAction.decision,
            pendingReviewAction.proposal.edit_count ?? 0
          );
        }}
        onCancel={() => {
          if (busyId !== null) return;
          setPendingReviewAction(null);
          setError("");
        }}
      />
    </>
  );
}
