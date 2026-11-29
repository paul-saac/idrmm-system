"use server";

import { revalidateProjectPaths } from "@/lib/projects/revalidate";
import { syncProjectStatusFromProgress } from "@/lib/projects/sync";
import { revalidateProjectLists } from "@/lib/projects/revalidate";
import type { PostgrestError } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { requireProjectAccess } from "@/lib/auth/project-access";
import { isAdminRole } from "@/lib/auth/roles";
import { type ProgressPhoto } from "@/lib/progress-logs/evidence";
import { logOverride } from "@/lib/progress-logs/write";
import { entryCosts } from "@/lib/task-progress/data";
import {
  type CostAmounts,
  type UnplannedMaterial,
  type UnplannedOtherCost,
} from "@/lib/task-progress/calculate";
import type { AttendanceInput } from "@/lib/task-progress/attendance";
import { saveCurrentProgress } from "@/lib/progress-logs/save-current";

export type TaskProgressActionState = {
  error?: string;
  success?: boolean;
  savedLog?: { id: number; createdAt: string };
};

function logSupabaseError(label: string, error: PostgrestError) {
  console.error(label, {
    message: error.message,
    code: error.code,
    details: error.details,
    hint: error.hint,
  });
}

async function safely(
  run: () => Promise<TaskProgressActionState>
): Promise<TaskProgressActionState> {
  try {
    return await run();
  } catch (error) {
    console.error("[task-progress] Unexpected error:", error);
    return { error: "Something went wrong. Please try again." };
  }
}

/** Atomically save today's entry, resource usage and audit history. */
export async function recordTaskProgress(
  taskId: number,
  projectId: number,
  input: {
    workDate?: string;
    lateEntryReason?: string;
    remarks?: string;
    photos?: ProgressPhoto[];
    quantityCompletedToday: number;
    /** Material is just typed only for a task without Material Breakdown
     * lines — what's used is priced here. */
    costs: CostAmounts;
    materialsUsed: { name: string; unit: string | null; quantity: number }[];
    /** Materials used that aren't on the task's own lines (0073), each at
     * the unit cost typed for it — priced here as quantity × unit cost. */
    unplannedMaterials?: UnplannedMaterial[];
    /** Spend against planned Equipment Cost items today (0089). */
    equipmentCostsUsed?: { name: string; amount: number }[];
    /** Additional Equipment Cost items added on the spot today (0089). */
    unplannedEquipmentCosts?: UnplannedOtherCost[];
    /** Spend against planned Other Cost items today (0084). */
    otherCostsUsed?: { name: string; amount: number }[];
    /** Additional Other Cost items added on the spot today (0084). */
    unplannedOtherCosts?: UnplannedOtherCost[];
    /** Who worked and their hours — when anyone's listed, the day's labor
     * is priced from it (hours × Default Rate) instead of costs.labor. */
    attendance?: AttendanceInput;
  }
): Promise<TaskProgressActionState> {
  return safely(() => saveCurrentProgress(projectId, "task", taskId, { ...input, materialsUsed: input.materialsUsed ?? [] }));
}

/**
 * Deletes one day's saved Daily Progress Update (an override) for a
 * task — admins and super admins only (the Last override box's Delete).
 * Its attendance and materials used go with it (on delete cascade), and
 * the day goes back to automatic progress: a past working day counts its
 * planned share again, today nothing until it's over.
 */
export async function deleteTaskProgressEntry(
  taskId: number,
  projectId: number,
  entryDate: string
): Promise<TaskProgressActionState> {
  return safely(async () => {
    const profile = await requireProjectAccess(projectId);
    if (!profile || !isAdminRole(profile.role)) {
      return { error: "Only admins can delete a progress override." };
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(entryDate)) {
      return { error: "That override couldn't be found." };
    }

    const supabase = await createClient();
    const { data, error } = await supabase
      .from("task_progress_entries")
      .delete()
      .eq("task_id", taskId)
      .eq("entry_date", entryDate)
      .select("*");

    if (error) {
      logSupabaseError("[deleteTaskProgressEntry] Supabase delete failed", error);
      return { error: "Could not delete the override. Please try again." };
    }
    if (!data || data.length === 0) {
      return { error: "That override was already removed." };
    }

    // The history keeps who deleted it, when, and what it was (0071).
    const removed = data[0];
    await logOverride(supabase, profile, projectId, { kind: "task", id: taskId }, {
      action: "deleted",
      entryDate,
      quantityCompleted: removed.quantity_completed ?? 0,
      costs: entryCosts(removed),
      materialsUsed: [],
      attendance: [],
    });

    await syncProjectStatusFromProgress(projectId);
    revalidateProjectLists();
    revalidateProjectPaths(projectId);
    return { success: true };
  });
}
