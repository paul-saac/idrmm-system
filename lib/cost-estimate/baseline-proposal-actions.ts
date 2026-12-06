"use server";

import { createClient } from "@/lib/supabase/server";
import { requireProjectAccess, requireProjectPlanningAccess } from "@/lib/auth/project-access";
import { revalidateProjectPaths } from "@/lib/projects/revalidate";
import { isScheduleDate } from "./schedule-dates";
import type { ScheduleBaseline } from "./baseline-model";
import type { DependencyRef } from "./dependency-model";

export type ProposedScheduleChange = {
  kind: "task" | "category";
  id: number;
  name: string;
  changeType?: "added" | "updated" | "deleted";
  detail?: string;
  previousStart: string | null;
  previousEnd: string | null;
  start: string;
  end: string;
  automatic?: boolean;
};

export type DraftProposalTask = {
  id: number;
  name: string;
  start: string | null;
  end: string | null;
  priority: "low" | "medium" | "high";
  isMilestone: boolean;
  weatherSensitive: boolean;
  sortOrder: number;
  predecessors: DependencyRef[];
  workerIds: number[];
};

export type DraftProposalCategory = DraftProposalTask & {
  tasks: DraftProposalTask[];
};

export type ProposedResourceRequest = {
  id: string;
  kind: "material" | "equipment";
  targetKind: "task" | "category";
  targetId: number;
  targetName: string;
  itemName: string;
  quantity: number;
  unit: string;
  specification?: string;
  purpose?: string;
  notes?: string;
};

export type ProposedWorkerChange = {
  targetKind: "task" | "category";
  targetId: number;
  targetName: string;
  addedWorkers: string[];
  removedWorkers: string[];
  currentCount: number;
  proposedCount: number;
};

export type DraftProposalSnapshot = {
  categories: DraftProposalCategory[];
  resourceRequests?: ProposedResourceRequest[];
  workerChanges?: ProposedWorkerChange[];
};

export type BaselineProposalStatus = "pending" | "approved" | "rejected" | "cancelled";

export type ProposalEditAuditEntry = {
  edited_at: string;
  edited_by: string | null;
  editor_name: string;
  previous_slot: number;
  new_slot: number;
  previous_reason: string;
  new_reason: string;
  previous_schedule_changes: number;
  new_schedule_changes: number;
  previous_worker_changes: number;
  new_worker_changes: number;
  previous_resource_requests: number;
  new_resource_requests: number;
};

export type ScheduleBaselineProposal = {
  id: number;
  project_id: number;
  slot: number;
  status: BaselineProposalStatus;
  reason: string;
  proposed_changes: ProposedScheduleChange[];
  draft_snapshot?: DraftProposalSnapshot | null;
  resource_requests?: ProposedResourceRequest[];
  worker_changes?: ProposedWorkerChange[];
  proposed_by: string | null;
  proposer_name: string;
  proposed_at: string;
  edited_at?: string | null;
  edit_count?: number;
  edit_history?: ProposalEditAuditEntry[];
  revised_from_proposal_id?: number | null;
  reviewed_by: string | null;
  reviewer_name: string | null;
  review_notes: string | null;
  reviewed_at: string | null;
  baseline_id: number | null;
};

function proposalError(error: { code?: string; message: string }, fallback: string) {
  if (["PGRST202", "42P01", "42883"].includes(error.code ?? "")) {
    return "Baseline proposals need migration 0186_baseline_proposals.sql applied in Supabase.";
  }
  return ["42501", "22023", "55000", "40001"].includes(error.code ?? "") ? error.message : fallback;
}

export async function listBaselineProposals(projectId: number): Promise<{ proposals?: ScheduleBaselineProposal[]; error?: string }> {
  try {
    if (!await requireProjectAccess(projectId, "view")) return { error: "You cannot view this project." };
    const client = await createClient();
    const { data, error } = await client.rpc("list_baseline_proposals", { p_project_id: projectId });
    if (error) return { error: proposalError(error, "Could not load baseline proposals.") };
    return { proposals: (Array.isArray(data) ? data : []) as ScheduleBaselineProposal[] };
  } catch {
    return { error: "Could not load baseline proposals. Please try again." };
  }
}

function sanitizeProposalPayload(
  slot: number,
  reason: string,
  changes: ProposedScheduleChange[],
  draftSnapshot?: DraftProposalSnapshot | null
):
  | { error: string }
  | {
      cleanReason: string;
      sanitized: ProposedScheduleChange[];
      sanitizedSnapshot: DraftProposalSnapshot | null;
    } {
  if (!Number.isInteger(slot) || slot < 1 || slot > 10) {
    return { error: "Choose Baseline 1 through Baseline 10 for your proposal. Baseline 0 is reserved for the original plan." };
  }
  const cleanReason = reason.trim();
  if (!cleanReason || cleanReason.length > 1000) {
    return { error: "Enter a clear reason for this baseline proposal (up to 1,000 characters)." };
  }
  const resourceCount = Array.isArray(draftSnapshot?.resourceRequests)
    ? draftSnapshot.resourceRequests.length
    : 0;
  const workerChangeCount = Array.isArray(draftSnapshot?.workerChanges)
    ? draftSnapshot.workerChanges.length
    : 0;
  if (!Array.isArray(changes) || (changes.length + resourceCount + workerChangeCount) === 0 || changes.length > 10000) {
    return { error: "Make at least one change in draft mode before submitting." };
  }
  const sanitized: ProposedScheduleChange[] = [];
  const seen = new Set<string>();
  for (const change of changes) {
    const validDates =
      change.changeType === "deleted" ||
      ((!change.start || isScheduleDate(change.start)) &&
        (!change.end || isScheduleDate(change.end)) &&
        (!change.start || !change.end || change.end >= change.start));
    if (
      !change ||
      !["task", "category"].includes(change.kind) ||
      !Number.isSafeInteger(change.id) ||
      change.id === 0 ||
      !validDates ||
      (change.previousStart !== null && !isScheduleDate(change.previousStart)) ||
      (change.previousEnd !== null && !isScheduleDate(change.previousEnd))
    ) {
      return { error: "One or more proposed schedule dates are invalid." };
    }
    const key = `${change.kind}:${change.id}:${change.changeType ?? "updated"}`;
    if (seen.has(key)) continue;
    seen.add(key);
    sanitized.push({
      kind: change.kind,
      id: change.id,
      name: String(change.name ?? "").trim().slice(0, 200) || `${change.kind} #${change.id}`,
      changeType: change.changeType,
      detail: change.detail ? String(change.detail).slice(0, 300) : undefined,
      previousStart: change.previousStart,
      previousEnd: change.previousEnd,
      start: change.start,
      end: change.end,
      automatic: Boolean(change.automatic),
    });
  }

  const sanitizedSnapshot: DraftProposalSnapshot | null = draftSnapshot
    ? {
        categories: draftSnapshot.categories,
        resourceRequests: Array.isArray(draftSnapshot.resourceRequests)
          ? draftSnapshot.resourceRequests
              .filter(
                (req) =>
                  req &&
                  (req.kind === "material" || req.kind === "equipment") &&
                  (req.targetKind === "task" || req.targetKind === "category") &&
                  Number.isSafeInteger(req.targetId) &&
                  req.targetId !== 0 &&
                  typeof req.itemName === "string" &&
                  req.itemName.trim().length > 0 &&
                  Number.isFinite(Number(req.quantity)) &&
                  Number(req.quantity) > 0
              )
              .slice(0, 500)
              .map((req, index) => ({
                id: String(req.id || `req-${index + 1}`).slice(0, 80),
                kind: req.kind,
                targetKind: req.targetKind,
                targetId: req.targetId,
                targetName: String(req.targetName ?? "").trim().slice(0, 200) || `${req.targetKind} #${req.targetId}`,
                itemName: req.itemName.trim().slice(0, 200),
                quantity: Number(req.quantity),
                unit: String(req.unit ?? "").trim().slice(0, 40) || (req.kind === "equipment" ? "unit(s)" : "pcs"),
                ...(req.specification?.trim() ? { specification: req.specification.trim().slice(0, 200) } : {}),
                ...(req.purpose?.trim() ? { purpose: req.purpose.trim().slice(0, 300) } : {}),
                ...(req.notes?.trim() ? { notes: req.notes.trim().slice(0, 300) } : {}),
              }))
          : undefined,
        workerChanges: Array.isArray(draftSnapshot.workerChanges)
          ? draftSnapshot.workerChanges
              .filter(
                (wc) =>
                  wc &&
                  (wc.targetKind === "task" || wc.targetKind === "category") &&
                  Number.isSafeInteger(wc.targetId) &&
                  wc.targetId !== 0
              )
              .slice(0, 500)
              .map((wc) => ({
                targetKind: wc.targetKind,
                targetId: wc.targetId,
                targetName: String(wc.targetName ?? "").trim().slice(0, 200) || `${wc.targetKind} #${wc.targetId}`,
                addedWorkers: Array.isArray(wc.addedWorkers)
                  ? wc.addedWorkers.map((n) => String(n).trim().slice(0, 120)).filter(Boolean)
                  : [],
                removedWorkers: Array.isArray(wc.removedWorkers)
                  ? wc.removedWorkers.map((n) => String(n).trim().slice(0, 120)).filter(Boolean)
                  : [],
                currentCount: Math.max(0, Number(wc.currentCount) || 0),
                proposedCount: Math.max(0, Number(wc.proposedCount) || 0),
              }))
          : undefined,
      }
    : null;

  return { cleanReason, sanitized, sanitizedSnapshot };
}

function hydrateReturnedProposal(raw: unknown): ScheduleBaselineProposal {
  const row = raw as ScheduleBaselineProposal & { draft_snapshot?: DraftProposalSnapshot | null };
  return {
    ...row,
    resource_requests: row.resource_requests ?? row.draft_snapshot?.resourceRequests ?? [],
    worker_changes: row.worker_changes ?? row.draft_snapshot?.workerChanges ?? [],
    edit_history: Array.isArray(row.edit_history) ? row.edit_history : [],
    edit_count: Number(row.edit_count) || 0,
  };
}

export async function submitBaselineProposal(
  projectId: number,
  slot: number,
  reason: string,
  changes: ProposedScheduleChange[],
  draftSnapshot?: DraftProposalSnapshot | null,
  revisedFromProposalId?: number | null
): Promise<{ proposal?: ScheduleBaselineProposal; error?: string }> {
  try {
    if (!await requireProjectAccess(projectId)) {
      return { error: "You do not have permission to propose a baseline for this project." };
    }
    const prepared = sanitizeProposalPayload(slot, reason, changes, draftSnapshot);
    if ("error" in prepared) return { error: prepared.error };

    const client = await createClient();
    const { data, error } = await client.rpc("submit_baseline_proposal", {
      p_project_id: projectId,
      p_slot: slot,
      p_reason: prepared.cleanReason,
      p_changes: prepared.sanitized,
      ...(prepared.sanitizedSnapshot ? { p_draft_snapshot: prepared.sanitizedSnapshot } : {}),
      ...(revisedFromProposalId && Number.isSafeInteger(revisedFromProposalId) && revisedFromProposalId > 0
        ? { p_revised_from_proposal_id: revisedFromProposalId }
        : {}),
    });
    if (error) return { error: proposalError(error, "Could not submit baseline proposal. Please try again.") };
    revalidateProjectPaths(projectId);
    return { proposal: hydrateReturnedProposal(data) };
  } catch {
    return { error: "Could not submit baseline proposal. Please try again." };
  }
}

export async function updateBaselineProposal(
  projectId: number,
  proposalId: number,
  slot: number,
  reason: string,
  changes: ProposedScheduleChange[],
  draftSnapshot?: DraftProposalSnapshot | null
): Promise<{ proposal?: ScheduleBaselineProposal; error?: string }> {
  try {
    if (!await requireProjectAccess(projectId)) {
      return { error: "You do not have permission to edit this proposal." };
    }
    if (!Number.isSafeInteger(proposalId) || proposalId <= 0) {
      return { error: "Select a valid baseline proposal." };
    }
    const prepared = sanitizeProposalPayload(slot, reason, changes, draftSnapshot);
    if ("error" in prepared) return { error: prepared.error };

    const client = await createClient();
    const { data, error } = await client.rpc("update_baseline_proposal", {
      p_project_id: projectId,
      p_proposal_id: proposalId,
      p_slot: slot,
      p_reason: prepared.cleanReason,
      p_changes: prepared.sanitized,
      ...(prepared.sanitizedSnapshot ? { p_draft_snapshot: prepared.sanitizedSnapshot } : {}),
    });
    if (error) return { error: proposalError(error, "Could not update baseline proposal. Please try again.") };
    revalidateProjectPaths(projectId);
    return { proposal: hydrateReturnedProposal(data) };
  } catch {
    return { error: "Could not update baseline proposal. Please try again." };
  }
}

export async function reviewBaselineProposal(
  projectId: number,
  proposalId: number,
  decision: "approved" | "rejected",
  reviewNotes = "",
  expectedEditCount?: number | null
): Promise<{ proposal?: ScheduleBaselineProposal; baseline?: ScheduleBaseline | null; error?: string }> {
  try {
    if (!await requireProjectPlanningAccess(projectId)) {
      return { error: "Only Administrators and Project Managers can review baseline proposals." };
    }
    if (!Number.isSafeInteger(proposalId) || proposalId <= 0) {
      return { error: "Select a valid baseline proposal." };
    }
    if (decision !== "approved" && decision !== "rejected") {
      return { error: "Choose Approve or Reject." };
    }
    if (reviewNotes.trim().length > 1000) {
      return { error: "Review notes must be 1,000 characters or shorter." };
    }
    const client = await createClient();
    const { data, error } = await client.rpc("review_baseline_proposal", {
      p_project_id: projectId,
      p_proposal_id: proposalId,
      p_decision: decision,
      p_review_notes: reviewNotes.trim() || null,
      ...(typeof expectedEditCount === "number" ? { p_expected_edit_count: expectedEditCount } : {}),
    });
    if (error) return { error: proposalError(error, "Could not save your review decision. Please try again.") };
    revalidateProjectPaths(projectId);
    const result = data as unknown as { proposal: ScheduleBaselineProposal; baseline: ScheduleBaseline | null };
    return { proposal: hydrateReturnedProposal(result.proposal), baseline: result.baseline };
  } catch {
    return { error: "Could not save your review decision. Please try again." };
  }
}

export async function cancelBaselineProposal(
  projectId: number,
  proposalId: number
): Promise<{ proposal?: ScheduleBaselineProposal; error?: string }> {
  try {
    if (!await requireProjectAccess(projectId)) {
      return { error: "You do not have permission to cancel this proposal." };
    }
    if (!Number.isSafeInteger(proposalId) || proposalId <= 0) {
      return { error: "Select a valid baseline proposal." };
    }
    const client = await createClient();
    const { data, error } = await client.rpc("cancel_baseline_proposal", {
      p_project_id: projectId,
      p_proposal_id: proposalId,
    });
    if (error) return { error: proposalError(error, "Could not cancel this proposal. Please try again.") };
    revalidateProjectPaths(projectId);
    return { proposal: hydrateReturnedProposal(data) };
  } catch {
    return { error: "Could not cancel this proposal. Please try again." };
  }
}
