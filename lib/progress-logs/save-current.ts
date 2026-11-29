import { createClient } from "@/lib/supabase/server";
import { requireProjectAccess } from "@/lib/auth/project-access";
import { validateLogEvidence } from "./evidence";
import type { recordTaskProgress } from "@/lib/task-progress/actions";
import { syncProjectStatusFromProgress } from "@/lib/projects/sync";
import { revalidateProjectLists, revalidateProjectPaths } from "@/lib/projects/revalidate";
import { workDateError } from "./work-date";

/** Save the entry, resources and history in one transaction; never leave a partial log. */
export async function saveCurrentProgress(projectId: number, kind: "task" | "category", itemId: number, input: Parameters<typeof recordTaskProgress>[2]) {
  if (!(await requireProjectAccess(projectId, "edit"))) return { error: "Project edit permission is required." };
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Manila" });
  const workDate = input.workDate ?? today;
  const dateError = workDateError(workDate, today);
  if (dateError) return { error: dateError };
  const evidence = validateLogEvidence(input.remarks, input.photos, projectId);
  if ("error" in evidence) return { error: evidence.error };
  const db = await createClient();
  const { data, error } = await db.rpc("save_current_progress_log", {
    p_project_id: projectId, p_kind: kind, p_item_id: itemId, p_input: { ...input, ...evidence, workDate },
  });
  if (error) {
    if (["22023", "23514", "40001", "42501", "55000"].includes(error.code)) return { error: error.message };
    console.error("[saveCurrentProgress]", { code: error.code });
    return { error: ["PGRST202", "42883"].includes(error.code) ? "Material stock validation requires database migration 0153." : "Could not save the daily log. Your entries have been kept; please retry." };
  }
  await syncProjectStatusFromProgress(projectId);
  revalidateProjectLists(); revalidateProjectPaths(projectId);
  return { success: true, savedLog: data as { id: number; createdAt: string } };
}
