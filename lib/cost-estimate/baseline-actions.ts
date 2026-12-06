"use server";
import { createClient } from "@/lib/supabase/server";
import { requireProjectAccess, requireProjectPlanningAccess } from "@/lib/auth/project-access";
import { revalidateProjectPaths } from "@/lib/projects/revalidate";
import { recordGanttCheckpoint } from "./undo-redo";
import { baselineSlotName, type ScheduleBaseline } from "./baseline-model";
// Older stored snapshots used the unnumbered label for slot zero.
const baselineLabel = (record: ScheduleBaseline): ScheduleBaseline => record.slot === 0
 ? { ...record, name: baselineSlotName(0) } : record;
function failure(error: { code?: string; message: string }) {
 return ["PGRST202", "42P01", "42883"].includes(error.code ?? "")
  ? "Baseline storage needs migration 0157_numbered_baseline_slots.sql."
  : ["42501", "22023", "55000", "40001"].includes(error.code ?? "") ? error.message : "Could not load or save the baseline. Please try again.";
}
export async function listScheduleBaselines(projectId: number): Promise<{ baselines?: ScheduleBaseline[]; error?: string }> {
 try {
  if (!await requireProjectAccess(projectId,"view")) return { error: "You cannot view this project." };
  const client = await createClient();
  const { data, error } = await client.rpc("list_schedule_baselines", { p_project_id: projectId });
  return error ? { error: failure(error) } : { baselines: (data as unknown as ScheduleBaseline[]).map(baselineLabel) };
 } catch { return { error: "Could not reach baseline storage. Please try again." }; }
}
export async function saveScheduleBaseline(projectId: number, slot: number, reason: string, expectedId: number | null): Promise<{ baseline?: ScheduleBaseline; error?: string }> {
 try {
  if (!await requireProjectPlanningAccess(projectId)) return { error: "Only Administrators and Project Managers can save official baselines directly." };
  if (!Number.isInteger(slot) || slot < 0 || slot > 10 || !reason.trim() || reason.trim().length > 1000) return { error: "Choose a baseline slot and enter notes." };
  const client = await createClient();
  const { data, error } = await client.rpc("save_schedule_baseline", { p_project_id: projectId, p_name: baselineSlotName(slot), p_reason: reason, p_slot: slot, p_expected_id: expectedId });
  return error ? { error: failure(error) } : { baseline: baselineLabel(data as unknown as ScheduleBaseline) };
 } catch { return { error: "Could not reach baseline storage. Please try again." }; }
}
export async function clearScheduleBaseline(projectId: number, slot: number, expectedId: number): Promise<{ cleared?: boolean; error?: string }> {
 try {
  if (!await requireProjectPlanningAccess(projectId)) return { error: "Only Administrators and Project Managers can clear official baselines." };
  if (!Number.isInteger(slot) || slot < 0 || slot > 10 || !Number.isSafeInteger(expectedId) || expectedId <= 0) return { error: "Choose a saved baseline to clear." };
  const client = await createClient();
  const { error } = await client.rpc("clear_schedule_baseline", { p_project_id: projectId, p_slot: slot, p_expected_id: expectedId });
  if (error && ["PGRST202", "42883"].includes(error.code ?? "")) return { error: "Baseline clearing needs migration 0162_clear_schedule_baseline.sql." };
  return error ? { error: failure(error) } : { cleared: true };
 } catch { return { error: "Could not clear the baseline. Please try again." }; }
}
export async function restoreScheduleBaseline(projectId: number, slot: number, expectedId: number): Promise<{ restored?: boolean; error?: string }> {
 try {
  const profile = await requireProjectPlanningAccess(projectId);
  if (!profile) return { error: "Only Administrators and Project Managers can restore a baseline to the live schedule." };
  if (!Number.isInteger(slot) || slot < 0 || slot > 10 || !Number.isSafeInteger(expectedId) || expectedId <= 0) return { error: "Choose a saved baseline to restore." };
  const client = await createClient();
  const { error } = await client.rpc("restore_schedule_baseline", { p_project_id: projectId, p_slot: slot, p_expected_id: expectedId });
  if (error && ["PGRST202", "42883"].includes(error.code ?? "")) return { error: "Restoring baselines needs migration 0193_restore_schedule_baseline.sql." };
  if (error) return { error: failure(error) };
  await recordGanttCheckpoint(client, projectId, profile.id);
  revalidateProjectPaths(projectId);
  return { restored: true };
 } catch { return { error: "Could not restore the baseline. Please try again." }; }
}
