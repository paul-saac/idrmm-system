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

export type CategoryProgressActionState = {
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
  run: () => Promise<CategoryProgressActionState>
): Promise<CategoryProgressActionState> {
  try {
    return await run();
  } catch (error) {
    console.error("[category-progress] Unexpected error:", error);
    return { error: "Something went wrong. Please try again." };
  }
}

/** Atomically save today's entry, resource usage and audit history. */
export async function recordCategoryProgress(
  categoryId: number,
  projectId: number,
  input: {
    workDate?: string;
    lateEntryReason?: string;
    remarks?: string;
    photos?: ProgressPhoto[];
    quantityCompletedToday: number;
    /** Material is just typed only for a category without Material
     * Breakdown lines — what's used is priced here. */
    costs: CostAmounts;
    /** Who worked and their hours — when anyone's listed, the day's labor
     * is priced from it (hours × Default Rate) instead of costs.labor. */
    attendance?: AttendanceInput;
    /** Used of the category's own Material Breakdown lines today (0070) —
     * empty for a category without any. */
    materialsUsed?: { name: string; unit: string | null; quantity: number }[];
    /** Materials used that aren't on its own lines (0073), each at the
     * unit cost typed for it — priced here as quantity × unit cost. */
    unplannedMaterials?: UnplannedMaterial[];
    /** Spend against planned Equipment Cost items today (0089). */
    equipmentCostsUsed?: { name: string; amount: number }[];
    /** Additional Equipment Cost items added on the spot today (0089). */
    unplannedEquipmentCosts?: UnplannedOtherCost[];
    /** Spend against planned Other Cost items today (0084). */
    otherCostsUsed?: { name: string; amount: number }[];
    /** Additional Other Cost items added on the spot today (0084). */
    unplannedOtherCosts?: UnplannedOtherCost[];
  }
): Promise<CategoryProgressActionState> {
  return safely(() => saveCurrentProgress(projectId, "category", categoryId, { ...input, materialsUsed: input.materialsUsed ?? [] }));
}

/**
 * Same as deleteTaskProgressEntry, one level up — one day's saved Daily
 * Progress Update (an override) for a task-less category, admins and
 * super admins only. Its attendance goes with it (on delete cascade), and
 * the day goes back to automatic progress: a past working day counts its
 * planned share again, today nothing until it's over.
 */
export async function deleteCategoryProgressEntry(
  categoryId: number,
  projectId: number,
  entryDate: string
): Promise<CategoryProgressActionState> {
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
      .from("category_progress_entries")
      .delete()
      .eq("category_id", categoryId)
      .eq("entry_date", entryDate)
      .select("*");

    if (error) {
      logSupabaseError("[deleteCategoryProgressEntry] Supabase delete failed", error);
      return { error: "Could not delete the override. Please try again." };
    }
    if (!data || data.length === 0) {
      return { error: "That override was already removed." };
    }

    // The history keeps who deleted it, when, and what it was (0071).
    const removed = data[0];
    await logOverride(supabase, profile, projectId, { kind: "category", id: categoryId }, {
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
