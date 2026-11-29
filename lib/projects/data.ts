import { createClient } from "@/lib/supabase/server";
import type { ProjectStatus } from "@/lib/supabase/types";
import { getCostEstimate } from "@/lib/cost-estimate/data";
import { deriveProjectStatusFromProgress } from "./status";
import { syncProjectStatusFromProgress } from "./sync";

export type ProjectRow = {
  id: number;
  name: string;
  location: string | null;
  locationCityId?: number | null;
  locationLatitude?: number | null;
  locationLongitude?: number | null;
  status: ProjectStatus;
  archivedAt: string | null;
  archivedBy: string | null;
  archiveReason: string | null;
  startDate: string | null;
  targetEndDate: string | null;
  actualEndDate: string | null;
  allocatedBudget: number | null;
  /** Rule-of-thumb ratio (0-100) the Cost Estimate Breakdown's Task Form
   * uses to auto-fill a new task's Labor Estimate as this % of (Material
   * + Equipment + Other) — see task-form.tsx. Null means no auto-fill. */
  defaultLaborCostPercent: number | null;
  /** ISO weekday numbers (1=Monday..7=Sunday) that count toward the
   * Gantt Chart's own Automatic Progress Completion — see
   * 0040_task_progress_tracking.sql. */
  workingDays: number[];
  /** ISO dates (YYYY-MM-DD) the site is off on top of its non-working
   * weekdays, sorted — see 0053_project_holidays.sql. */
  holidays: string[];
  projectManagerId: string;
  projectManagerName: string | null;
  foremanId: string;
  foremanName: string | null;
  createdAt: string | null;
};

function formatName(
  profile: { first_name: string; last_name: string } | undefined
) {
  if (!profile) return null;
  const name = `${profile.first_name} ${profile.last_name}`.trim();
  return name || null;
}

/**
 * projects references profiles through two separate uuid columns
 * (project_manager_id, foreman_id) — rather than lean on PostgREST's
 * relationship-hint syntax for two FKs to the same table, this just
 * fetches the referenced profiles separately and merges them in JS.
 */
async function attachAssigneeNames<
  T extends { project_manager_id: string; foreman_id: string },
>(supabase: Awaited<ReturnType<typeof createClient>>, rows: T[]) {
  const ids = Array.from(
    new Set(rows.flatMap((row) => [row.project_manager_id, row.foreman_id]))
  );

  if (ids.length === 0) {
    return new Map<string, { first_name: string; last_name: string }>();
  }

  const { data } = await supabase
    .from("profiles")
    .select("id, first_name, last_name")
    .in("id", ids);

  return new Map((data ?? []).map((p) => [p.id, p]));
}

function toProjectRow(
  row: {
    id: number;
    project_name: string;
    location: string | null;
    location_city_id?: number | null;
    location_latitude?: number | null;
    location_longitude?: number | null;
    status: ProjectStatus;
    archived_at?: string | null;
    archived_by?: string | null;
    archive_reason?: string | null;
    start_date: string | null;
    target_end_date: string | null;
    actual_end_date: string | null;
    allocated_budget: number | null;
    default_labor_cost_percent: number | null;
    working_days: number[] | null;
    // Optional: undefined until 0053_project_holidays.sql has been run.
    holidays?: string[] | null;
    project_manager_id: string;
    foreman_id: string;
    created_at: string | null;
  },
  namesById: Map<string, { first_name: string; last_name: string }>
): ProjectRow {
  return {
    id: row.id,
    name: row.project_name,
    location: row.location,
    locationCityId: row.location_city_id ?? null,
    locationLatitude: row.location_latitude ?? null,
    locationLongitude: row.location_longitude ?? null,
    status: row.status,
    archivedAt: row.archived_at ?? null,
    archivedBy: row.archived_by ?? null,
    archiveReason: row.archive_reason ?? null,
    startDate: row.start_date,
    targetEndDate: row.target_end_date,
    actualEndDate: row.actual_end_date,
    allocatedBudget: row.allocated_budget,
    defaultLaborCostPercent: row.default_labor_cost_percent,
    workingDays: row.working_days ?? [1, 2, 3, 4, 5, 6],
    holidays: [...(row.holidays ?? [])].sort(),
    projectManagerId: row.project_manager_id,
    projectManagerName: formatName(namesById.get(row.project_manager_id)),
    foremanId: row.foreman_id,
    foremanName: formatName(namesById.get(row.foreman_id)),
    createdAt: row.created_at,
  };
}

export async function listProjects({ includeArchived = false }: { includeArchived?: boolean } = {}): Promise<ProjectRow[]> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("projects")
    .select("*")
    .order("created_at", { ascending: false });

  if (error || !data) return [];

  const visible = includeArchived ? data : data.filter((row) => !row.archived_at);
  const namesById = await attachAssigneeNames(supabase, visible);

  return Promise.all(visible.map(async (row) => {
    const project = toProjectRow(row, namesById);
    if (project.archivedAt) return project;
    const { lifecycle } = await getCostEstimate(row.id, true);
    const status = deriveProjectStatusFromProgress(lifecycle);
    if (status !== project.status) {
      await syncProjectStatusFromProgress(row.id, lifecycle);
    }
    return { ...project, status };
  }));
}

export async function getProjectById(id: number): Promise<ProjectRow | null> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("projects")
    .select("*")
    .eq("id", id)
    .single();

  if (error || !data) return null;

  const namesById = await attachAssigneeNames(supabase, [data]);

  return toProjectRow(data, namesById);
}
