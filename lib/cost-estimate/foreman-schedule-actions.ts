"use server";

import { requireProjectAccess } from "@/lib/auth/project-access";
import { revalidateProjectPaths } from "@/lib/projects/revalidate";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { linkedScheduleChanges, type ScheduleContext } from "./linked-schedules";
import { isScheduleDate, type ScheduleDateChange } from "./schedule-dates";

export type ScheduleDecisionTarget = {
  kind: "category" | "task";
  id: number;
  name: string;
  start: string | null;
  end: string | null;
  completed: boolean;
};

export type ScheduleDecision = {
  id: number;
  actor_name: string;
  task_name: string;
  reason: string;
  recorded_at: string;
  changes: (Pick<ScheduleDateChange, "start" | "end" | "previousStart" | "previousEnd" | "automatic"> & {taskName: string})[];
};

export async function listScheduleDecisions(projectId: number, beforeId?: number) {
  if (!await requireProjectAccess(projectId, "view")) return { error: "You cannot view schedule decisions for this project." };
  const db = await createClient();
  const { data, error } = await db.rpc("list_foreman_schedule_decisions", {
    p_project_id: projectId, ...(beforeId === undefined ? {} : { p_before_id: beforeId }),
  });
  return error ? { error: "Could not load schedule decisions. Try again." } : { decisions: data as ScheduleDecision[] };
}

export async function saveScheduleDecision(
  projectId: number, input: ScheduleDateChange, reason: string, updateDates: boolean,
) {
  const profile = await requireProjectAccess(projectId);
  if (profile?.role !== "foreman") return { error: "Only the assigned Foreman can record a site decision." };
  if (!input || !["category", "task"].includes(input.kind) || !Number.isSafeInteger(input.id) || input.id <= 0
    || typeof reason !== "string" || !reason.trim() || reason.trim().length > 1000
    || typeof updateDates !== "boolean") return { error: "Select a task and enter a reason." };
  if (updateDates && (!isScheduleDate(input.start) || !isScheduleDate(input.end) || input.end < input.start))
    return { error: "Enter valid planned start and end dates." };

  const db = await createClient();
  const { data, error: contextError } = await db.rpc("linked_schedule_context", { p_project_id: projectId });
  if (contextError || !data) return { error: "Could not read the project schedule. Try again." };
  const snapshot = data as { context: ScheduleContext; version: string };
  const target = snapshot.context.rows.find(row => row.key === `${input.kind}:${input.id}`);
  if (!target) return { error: "This task is unavailable. Refresh the project and retry." };

  let changes: ScheduleDateChange[] = [];
  if (updateDates) {
    if (target.completed) return { error: "This task is already complete." };
    try {
      changes = linkedScheduleChanges(snapshot.context, [input]);
    } catch (error) {
      return { error: error instanceof Error ? error.message : "Could not calculate the linked schedule." };
    }
    if (!changes.some(change => !change.automatic)) return { error: "The planned dates have not changed." };
  }
  try {
    // Only the server can submit the calculated changes to this RPC.
    const { error } = await createAdminClient().rpc("record_foreman_schedule_decision", {
      p_project_id: projectId, p_actor: profile.id, p_kind: input.kind, p_item_id: input.id,
      p_reason: reason.trim(), p_version: snapshot.version, p_changes: changes,
    });
    if (error) return { error: ["22023", "40001", "42501", "55000"].includes(error.code) ? error.message : "Could not save the site decision. Try again." };
    revalidateProjectPaths(projectId);
    return { success: true };
  } catch {
    return { error: "Could not save the site decision. Try again." };
  }
}
