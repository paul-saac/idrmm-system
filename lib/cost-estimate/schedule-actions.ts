"use server";

import { createClient } from "@/lib/supabase/server";
import { requireProjectPlanningAccess } from "@/lib/auth/project-access";
import { revalidateProjectPaths } from "@/lib/projects/revalidate";
import { isScheduleDate, type ScheduleDateChange } from "./schedule-dates";
import { linkedScheduleChanges, type ScheduleContext } from "./linked-schedules";

export async function moveSelectedSchedules(projectId: number, changes: ScheduleDateChange[]) {
  try {
    if (!await requireProjectPlanningAccess(projectId)) return { error: "You do not have permission to edit this project." };
    if (!Array.isArray(changes) || changes.length === 0 || changes.length > 10000
      || changes.filter(change => change && !change.automatic).length > 1000) return { error: "Select between 1 and 1,000 schedule rows." };
    const keys = new Set<string>();
    for (const change of changes) {
      if (!change || !["category", "task"].includes(change.kind) || !Number.isSafeInteger(change.id) || change.id <= 0
        || !isScheduleDate(change.start) || !isScheduleDate(change.end) || change.end < change.start
        || (change.previousStart !== null && !isScheduleDate(change.previousStart))
        || (change.previousEnd !== null && !isScheduleDate(change.previousEnd))) return { error: "Selected schedules contain invalid dates or records." };
      const key = `${change.kind}:${change.id}`;
      if (keys.has(key)) return { error: "A schedule row was selected more than once." };
      keys.add(key);
    }
    const client = await createClient();
    // A concurrent change elsewhere in the project can invalidate the snapshot.
    // Re-read once and still require every explicitly edited row to match.
    for (let attempt = 0; attempt < 2; attempt++) {
      const { data, error: contextError } = await client.rpc("linked_schedule_context", { p_project_id: projectId });
      if (contextError || !data) return { error: contextError?.code === "PGRST202"
        ? "Linked scheduling needs migration 0155_linked_schedule_rescheduling.sql. Apply it in Supabase and retry."
        : "Could not read the linked schedule. Please retry." };
      const snapshot = data as { context: ScheduleContext; version: string };
      // Automatic rows sent by the preview are never trusted as user edits.
      let expanded: ScheduleDateChange[];
      try { expanded = linkedScheduleChanges(snapshot.context, changes.filter(change => !change.automatic)); }
      catch (error) { return { error: error instanceof Error ? error.message : "Could not calculate the linked schedule." }; }
      const { error } = await client.rpc("apply_linked_schedule_changes", { p_project_id: projectId, p_version: snapshot.version, p_changes: expanded });
      if (error) {
        if (error.code === "40001" && attempt === 0) continue;
        if (["PGRST202", "42883"].includes(error.code)) return { error: "Linked scheduling needs migration 0155_linked_schedule_rescheduling.sql. Apply it in Supabase and retry." };
        return { error: ["22023", "40001", "42501", "55000"].includes(error.code) ? error.message : "Could not move the selected schedules. Please retry." };
      }
      revalidateProjectPaths(projectId);
      return { success: true, changes: expanded };
    }
    return { error: "Could not move the selected schedules. Please retry." };
  } catch {
    return { error: "Could not move the selected schedules. Please retry." };
  }
}
