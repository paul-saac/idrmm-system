"use server";

import { createClient } from "@/lib/supabase/server";
import { requireProjectAccess, requireProjectPlanningAccess } from "@/lib/auth/project-access";
import { revalidateProjectPaths } from "@/lib/projects/revalidate";
import { equipmentAllocationError } from "./allocation-error";
import { isScheduleDate } from "@/lib/cost-estimate/schedule-dates";
import type { EquipmentBookingWarning, EquipmentConflict, EquipmentTracking } from "./tracking-types";

export async function loadEquipmentTracking(projectId: number): Promise<{ data?: EquipmentTracking; error?: string }> {
  if (!await requireProjectAccess(projectId, "view")) return { error: "You cannot access this project's equipment." };
  const db = await createClient();
  const { data, error } = await db.rpc("equipment_tracking_data", { p_project_id: projectId });
  if (error) return { error: "Could not load equipment planning. Please try again." };
  return { data: data as EquipmentTracking };
}

export async function saveEquipmentPlans(projectId: number, itemKey: string, selected: number[], previous: number[], availabilityChecked = false): Promise<{ error?: string; conflict?: EquipmentConflict; warnings?: EquipmentBookingWarning[] }> {
  if (!await requireProjectPlanningAccess(projectId)) return { error: "You cannot manage this project's equipment." };
  if (!/^(task|category)-[1-9]\d*$/.test(itemKey) || !Array.isArray(selected) || !Array.isArray(previous)
    || [...selected, ...previous].some((id) => !Number.isSafeInteger(id) || id <= 0)) {
    return { error: "Select valid equipment and a task." };
  }
  const db = await createClient();
  const added = selected.filter(id => !previous.includes(id));
  if (!availabilityChecked && added.length > 0) {
    const { data, error } = await db.rpc("equipment_booking_warnings", { p_project_id: projectId, p_item_key: itemKey, p_equipment_ids: added });
    if (error) return { error: "Could not check for ongoing equipment use. Please try again." };
    if (data?.length) return { warnings: data };
  }
  const { error } = await db.rpc("save_equipment_task_plans", {
    p_project_id: projectId, p_item_key: itemKey, p_selected: selected, p_previous: previous,
  });
  if (error) return { conflict: equipmentAllocationError(error), error: ["P0001", "22023", "40001"].includes(error.code) ? error.message
    : error.code === "55000" ? "Saving is temporarily paused. Please try again later."
    : "Could not save equipment planning. Please try again." };
  revalidateProjectPaths(projectId);
  return {};
}

export async function confirmEquipmentBooking(projectId: number, itemKey: string, equipmentId: number, through: string | null) {
  if (!await requireProjectPlanningAccess(projectId)) return { error: "You cannot manage this project's equipment booking." };
  if (!/^(task|category)-[1-9]\d*$/.test(itemKey) || !Number.isSafeInteger(equipmentId) || equipmentId <= 0
    || (through !== null && !isScheduleDate(through))) return { error: "Choose a valid booking end date." };
  const db = await createClient();
  const { error } = await db.rpc("confirm_equipment_booking", { p_project_id: projectId, p_item_key: itemKey, p_equipment_id: equipmentId, p_through: through });
  if (error) return { conflict: equipmentAllocationError(error), error: ["P0001", "22023", "55000"].includes(error.code) ? error.message : "Could not update the equipment booking. Please try again." };
  revalidateProjectPaths(projectId);
  return {};
}
