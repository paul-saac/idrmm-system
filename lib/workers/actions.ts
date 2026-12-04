"use server";

import { revalidatePath } from "next/cache";
import { revalidateProjectPaths } from "@/lib/projects/revalidate";
import type { PostgrestError } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { requireProjectPlanningAccess } from "@/lib/auth/project-access";
import { getSessionProfile } from "@/lib/auth/session";
import { isMemberCategory, categoryForTitle } from "@/lib/workers/presets";
import { isAdminRole } from "@/lib/auth/roles";
import { listProjectManagementWorkerIds } from "@/lib/workers/data";

export type WorkerActionState = {
  error?: string;
  success?: boolean;
};

// Same logging/auth conventions as lib/cost-estimate/actions.ts (this
// feature's own closest sibling — the Manpower roster and its per-task
// assignments both hang off estimate_tasks) — kept as its own copy
// rather than a shared import, matching how every other actions.ts file
// in this app defines these locally too.
function logSupabaseError(label: string, error: PostgrestError) {
  console.error(label, {
    message: error.message,
    code: error.code,
    details: error.details,
    hint: error.hint,
  });
}

async function safely(
  run: () => Promise<WorkerActionState>
): Promise<WorkerActionState> {
  try {
    return await run();
  } catch (error) {
    console.error("[workers] Unexpected error:", error);
    return { error: "Something went wrong. Please try again." };
  }
}

// A member's own fields from the Team page's form — First/Last Name are
// stored as one full_name, Title as trade. An error message instead when
// something can't be saved as typed.
function readMemberFields(formData: FormData, creating = false) {
  const text = (key: string) => String(formData.get(key) ?? "").trim();
  const firstName = text("firstName");
  const lastName = text("lastName");
  const title = text("title");
  const contactNumber = text("contactNumber");
  const dateHired = text("dateHired");
  if (creating && (!firstName || !lastName || !title || !contactNumber || !dateHired)) {
    return { error: "Enter the first name, last name, role, contact number, and date hired." };
  }
  const fullName = [firstName, lastName].filter(Boolean).join(" ");
  if (!fullName) return { error: "Name is required." };
  if (contactNumber && !/^[0-9+()\-\s]{7,20}$/.test(contactNumber)) {
    return { error: "Enter a valid contact number." };
  }
  if (dateHired && !/^\d{4}-\d{2}-\d{2}$/.test(dateHired)) {
    return { error: "Enter a valid date hired." };
  }
  const category = categoryForTitle(title) ?? text("category");
  if (!isMemberCategory(category)) return { error: "Pick a category." };
  if (category === "management" || text("profileId")) return { error: "Management accounts are managed through Accounts." };
  const subcontractor = text("employmentType") === "subcontractor";
  const contactEmail = text("contactEmail");
  if (contactEmail && (contactEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail))) {
    return { error: "Enter a valid email address." };
  }
  const company = text("subcontractorCompany");
  if (subcontractor && !company) return { error: "Enter the subcontractor's company." };
  // A subcontractor's paid per contract, not by the hour.
  const rateText = subcontractor ? "" : text("hourlyRate").replace(/,/g, "");
  const hourlyRate = rateText ? Number(rateText) : null;
  if (hourlyRate !== null && (!Number.isFinite(hourlyRate) || hourlyRate < 0)) {
    return { error: "Enter a valid default rate." };
  }
  // Working Days: hours Monday to Sunday — blank counts as 0. Left as
  // they are when the form doesn't send them (a subcontractor).
  const hoursFields = formData.getAll("workHours");
  const workHours = hoursFields.map((value) => {
    const hours = String(value ?? "").trim();
    return hours ? Number(hours) : 0;
  });
  if (
    hoursFields.length > 0 &&
    (workHours.length !== 7 ||
      workHours.some((hours) => !Number.isFinite(hours) || hours < 0 || hours > 24))
  ) {
    return { error: "Working hours must be between 0 and 24 each day." };
  }
  return {
    fields: {
      full_name: fullName,
      trade: title || null,
      contact_number: contactNumber || null,
      ...(formData.has("contactEmail") ? { contact_email: contactEmail || null } : {}),
      date_hired: dateHired || null,
      category,
      employment_type: subcontractor ? ("subcontractor" as const) : ("employee" as const),
      subcontractor_company: subcontractor ? company : null,
      // Left as it is unless sent — the member form doesn't (accounts
      // are linked on their own, ensure_team_member).
      ...(formData.has("profileId") ? { profile_id: text("profileId") || null } : {}),
      hourly_rate: hourlyRate,
      ...(workHours.length === 7 ? { work_hours: workHours } : {}),
    },
  };
}

// The one login account per member rule (0063's unique index).
function linkConflict(error: PostgrestError) {
  return error.code === "23505" && error.message.includes("profile_id");
}

// The Team itself is the admin's to manage (its own page); foremen only
// assign members to tasks on their projects.
async function requireAdmin() {
  const profile = await getSessionProfile();
  return profile && isAdminRole(profile.role) ? profile : null;
}

// A member's name shows on every project's Gantt chart (both portals),
// and their availability on the Team page (the admin's and the project
// manager's).
function revalidateTeam() {
  revalidatePath("/admin", "layout");
  revalidatePath("/foreman", "layout");
  revalidatePath("/project-manager", "layout");
}

// Groups (crews) are made by admins, super admins and project managers.
async function requireGroupManager() {
  const profile = await getSessionProfile();
  return profile && (isAdminRole(profile.role) || profile.role === "project_manager")
    ? profile
    : null;
}

function cleanIds(ids: unknown): number[] {
  return Array.isArray(ids)
    ? Array.from(new Set(ids.filter((id): id is number => Number.isInteger(id) && id > 0)))
    : [];
}

/** Creates a group (groupId null) or renames/redescribes one — and sets
 * exactly who's in it. */
export async function saveMemberGroup(
  groupId: number | null,
  input: { name: string; description: string; memberIds: number[] }
): Promise<WorkerActionState> {
  return safely(async () => {
    const profile = await requireGroupManager();
    if (!profile) {
      return { error: "You are not authorized to manage groups." };
    }

    const name = String(input?.name ?? "").trim();
    const description = String(input?.description ?? "").trim() || null;
    const memberIds = cleanIds(input?.memberIds);
    if (!name) {
      return { error: "Give the group a name." };
    }

    const supabase = await createClient();
    let id = groupId;
    if (id === null) {
      const { data, error } = await supabase
        .from("member_groups")
        .insert({
          name,
          description,
          created_by: profile.id,
          created_by_name: `${profile.firstName} ${profile.lastName}`.trim() || profile.email,
        })
        .select("id")
        .single();
      if (error || !data) {
        if (error) logSupabaseError("[saveMemberGroup] Supabase insert failed", error);
        return {
          error:
            error?.code === "23505"
              ? "A group with that name already exists."
              : "Could not create the group. Please try again.",
        };
      }
      id = data.id;
    } else {
      const { error } = await supabase
        .from("member_groups")
        .update({ name, description })
        .eq("id", id);
      if (error) {
        logSupabaseError("[saveMemberGroup] Supabase update failed", error);
        return {
          error:
            error.code === "23505"
              ? "A group with that name already exists."
              : "Could not save the group. Please try again.",
        };
      }
      const { error: clearError } = await supabase
        .from("member_group_members")
        .delete()
        .eq("group_id", id);
      if (clearError) {
        logSupabaseError("[saveMemberGroup] Supabase delete failed", clearError);
        return { error: "Could not save the group's members. Please try again." };
      }
    }

    if (memberIds.length > 0) {
      const groupIdToSave = id;
      const { error } = await supabase
        .from("member_group_members")
        .insert(memberIds.map((workerId) => ({ group_id: groupIdToSave, worker_id: workerId })));
      if (error) {
        logSupabaseError("[saveMemberGroup] Supabase member insert failed", error);
        return { error: "Could not save the group's members. Please try again." };
      }
    }

    revalidateTeam();
    return { success: true };
  });
}

/** Adds members to a group (the Team table's checked rows) — anyone
 * already in it stays as they are. */
export async function addMembersToGroup(
  groupId: number,
  workerIds: number[]
): Promise<WorkerActionState> {
  return safely(async () => {
    const profile = await requireGroupManager();
    if (!profile) {
      return { error: "You are not authorized to manage groups." };
    }
    const ids = cleanIds(workerIds);
    if (!Number.isInteger(groupId) || ids.length === 0) {
      return { error: "Select at least one member." };
    }

    const supabase = await createClient();
    const { error } = await supabase
      .from("member_group_members")
      .upsert(
        ids.map((workerId) => ({ group_id: groupId, worker_id: workerId })),
        { onConflict: "group_id,worker_id", ignoreDuplicates: true }
      );
    if (error) {
      logSupabaseError("[addMembersToGroup] Supabase upsert failed", error);
      return { error: "Could not add them to the group. Please try again." };
    }

    revalidateTeam();
    return { success: true };
  });
}

/** Deletes a group — its members stay on the Team. */
export async function deleteMemberGroup(groupId: number): Promise<WorkerActionState> {
  return safely(async () => {
    const profile = await requireGroupManager();
    if (!profile) {
      return { error: "You are not authorized to manage groups." };
    }

    const supabase = await createClient();
    const { error } = await supabase.from("member_groups").delete().eq("id", groupId);
    if (error) {
      logSupabaseError("[deleteMemberGroup] Supabase delete failed", error);
      return { error: "Could not delete the group. Please try again." };
    }

    revalidateTeam();
    return { success: true };
  });
}

export async function createWorker(
  _prevState: WorkerActionState,
  formData: FormData
): Promise<WorkerActionState> {
  return safely(async () => {
    const profile = await requireAdmin();
    if (!profile) {
      return { error: "You are not authorized to manage the team." };
    }

    const member = readMemberFields(formData, true);
    if (!member.fields) {
      return { error: member.error };
    }

    const supabase = await createClient();
    const { error } = await supabase
      .from("workers")
      .insert({ ...member.fields, created_by: profile.id });

    if (error) {
      logSupabaseError("[createWorker] Supabase insert failed", error);
      if (linkConflict(error)) {
        return { error: "That login account is already linked to another team member." };
      }
      return { error: "Could not add the member. Please try again." };
    }

    revalidateTeam();
    return { success: true };
  });
}

export async function updateWorker(
  workerId: number,
  _prevState: WorkerActionState,
  formData: FormData
): Promise<WorkerActionState> {
  return safely(async () => {
    const profile = await requireAdmin();
    if (!profile) {
      return { error: "You are not authorized to manage the team." };
    }

    const supabase = await createClient();
    const { data: existing, error: lookupError } = await supabase.from("workers").select("category,profile_id").eq("id", workerId).maybeSingle();
    if (lookupError || !existing) return { error: "Member not found. Please refresh and retry." };
    if (existing.profile_id || existing.category === "management") return { error: "Management accounts are read-only on Team. Use Accounts to manage them." };
    const member = readMemberFields(formData);
    if (!member.fields) {
      return { error: member.error };
    }

    const { error } = await supabase
      .from("workers")
      .update(member.fields)
      .eq("id", workerId);

    if (error) {
      logSupabaseError("[updateWorker] Supabase update failed", error);
      if (linkConflict(error)) {
        return { error: "That login account is already linked to another team member." };
      }
      return { error: "Could not save changes. Please try again." };
    }

    revalidateTeam();
    return { success: true };
  });
}

/** Removes one member or several (the Team table's checked rows). */
export async function deleteWorkers(workerIds: number[]): Promise<WorkerActionState> {
  return safely(async () => {
    const profile = await requireAdmin();
    if (!profile) {
      return { error: "You are not authorized to manage the team." };
    }

    const ids = Array.isArray(workerIds)
      ? workerIds.filter((id) => Number.isInteger(id) && id > 0)
      : [];
    if (ids.length === 0) {
      return { error: "Select at least one member." };
    }

    const supabase = await createClient();

    // Someone with a login account (a project manager or foreman) is
    // managed in Accounts, never removed from the Team here. "*" so this
    // still reads before 0063 has added profile_id.
    const { data: rows, error: readError } = await supabase.from("workers").select("*").in("id", ids);
    if (readError || !rows?.length) return { error: "Could not verify the selected members. Refresh and try again." };
    if ((rows ?? []).some((row) => row.profile_id || row.category === "management")) {
      return {
        error: "Project managers and foremen are managed in Accounts — they can't be removed here.",
      };
    }

    // task/category_worker_assignments.worker_id -> workers(id) on delete
    // cascade — removing a member also takes them off every task and
    // phase they were on, deliberately (no orphaned assignment to clean).
    const { error } = await supabase.from("workers").delete().in("id", ids);

    if (error) {
      logSupabaseError("[deleteWorkers] Supabase delete failed", error);
      return {
        error: `Could not remove the member${ids.length === 1 ? "" : "s"}. Please try again.`,
      };
    }

    revalidateTeam();
    return { success: true };
  });
}

/**
 * Replaces one task's entire set of assigned workers wholesale — same
 * "delete all for this id, reinsert the new set" convention
 * updateSubtask already uses for its own material/labor assignment rows
 * (lib/cost-estimate/actions.ts) — simpler than diffing individual
 * check/uncheck clicks from the assign picker, and nothing else
 * references a task_worker_assignments row by its own id.
 */
export async function setTaskWorkers(
  taskId: number,
  projectId: number,
  workerIds: number[]
): Promise<WorkerActionState> {
  return safely(async () => {
    const profile = await requireProjectPlanningAccess(projectId);
    if (!profile) {
      return { error: "You are not authorized to manage task assignments." };
    }

    const supabase = await createClient();

    const { data: task } = await supabase.from("estimate_tasks").select("id").eq("id", taskId).eq("project_id", projectId).single();
    if (!task) return { error: "Task not found in this project." };
    const managementIds = new Set(await listProjectManagementWorkerIds(projectId));
    // Leadership is derived from the project, never copied into each task.
    workerIds = [...new Set(workerIds)].filter(id => !managementIds.has(id));

    const { error: deleteError } = await supabase
      .from("task_worker_assignments")
      .delete()
      .eq("task_id", taskId);

    if (deleteError) {
      logSupabaseError(
        "[setTaskWorkers] Supabase delete failed",
        deleteError
      );
      return { error: "Could not save assignment. Please try again." };
    }

    if (workerIds.length > 0) {
      const { error: insertError } = await supabase
        .from("task_worker_assignments")
        .insert(workerIds.map((workerId) => ({ task_id: taskId, worker_id: workerId })));

      if (insertError) {
        logSupabaseError(
          "[setTaskWorkers] Supabase insert failed",
          insertError
        );
        return { error: "Could not save assignment. Please try again." };
      }
    }

    revalidateProjectPaths(projectId);
    revalidatePath("/admin/team");
    return { success: true };
  });
}

/**
 * Same idea as setTaskWorkers above, one level up — a category's own
 * assigned workers (see CategoryWorkerAssignments's own doc comment).
 */
export async function setCategoryWorkers(
  categoryId: number,
  projectId: number,
  workerIds: number[]
): Promise<WorkerActionState> {
  return safely(async () => {
    const profile = await requireProjectPlanningAccess(projectId);
    if (!profile) {
      return { error: "You are not authorized to manage task assignments." };
    }

    const supabase = await createClient();

    const { data: category } = await supabase.from("estimate_categories").select("id").eq("id", categoryId).eq("project_id", projectId).single();
    if (!category) return { error: "Phase not found in this project." };
    const managementIds = new Set(await listProjectManagementWorkerIds(projectId));
    workerIds = [...new Set(workerIds)].filter(id => !managementIds.has(id));

    const { error: deleteError } = await supabase
      .from("category_worker_assignments")
      .delete()
      .eq("category_id", categoryId);

    if (deleteError) {
      logSupabaseError(
        "[setCategoryWorkers] Supabase delete failed",
        deleteError
      );
      return { error: "Could not save assignment. Please try again." };
    }

    if (workerIds.length > 0) {
      const { error: insertError } = await supabase
        .from("category_worker_assignments")
        .insert(
          workerIds.map((workerId) => ({
            category_id: categoryId,
            worker_id: workerId,
          }))
        );

      if (insertError) {
        logSupabaseError(
          "[setCategoryWorkers] Supabase insert failed",
          insertError
        );
        return { error: "Could not save assignment. Please try again." };
      }
    }

    revalidateProjectPaths(projectId);
    revalidatePath("/admin/team");
    return { success: true };
  });
}
