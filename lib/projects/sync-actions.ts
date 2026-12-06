"use server";

import { createClient } from "@/lib/supabase/server";
import { requireProjectAccess } from "@/lib/auth/project-access";

export async function getProjectSyncVersion(projectId: number): Promise<string | null> {
  try {
    if (!Number.isSafeInteger(projectId) || projectId <= 0) return null;
    if (!(await requireProjectAccess(projectId, "view"))) return null;
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("project_sync_version", {
      p_project_id: projectId,
    });
    if (error || typeof data !== "string") return null;
    return data;
  } catch {
    return null;
  }
}
