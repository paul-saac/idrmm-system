"use client";

import { RequiredMark } from "@/components/ui/required-mark";
import { EmptyState } from "@/components/ui/empty-state";
import { ModalFooter } from "@/components/ui/modal";

import { useActionState, useEffect, useId } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown } from "lucide-react";
import {
  createTask,
  updateSubtask,
  type CostEstimateActionState,
} from "@/lib/cost-estimate/actions";
import type { CostCategory, TaskMaterialAssignment } from "@/lib/cost-estimate/data";
import { TaskDependenciesFields } from "@/components/projects/progress/task-dependencies-fields";
import { TaskWeatherFields } from "./task-weather-fields";
import { AssignedWorkforceTable } from "./assigned-workforce-table";
import { DraftResourceRequestFields } from "./draft-resource-request-fields";
import type { ProposedResourceRequest } from "@/lib/cost-estimate/baseline-proposal-actions";
import type { Worker } from "@/lib/workers/data";

const initialState: CostEstimateActionState = {};

/**
 * The Gantt Chart Schedule's own "Add/Edit Task" form — a lightweight,
 * scheduling-only counterpart to the Cost Estimate Breakdown's own
 * TaskForm (which stays as-is, unchanged, for entering cost/quantity
 * data — the only place left that still does). Deliberately a separate
 * component rather than a variant of TaskForm: this one is always
 * opened from a specific phase (so the category is already known —
 * submitted as a hidden field on create, never asked for here), and
 * skips Estimated Quantity/Unit/Labor/Material/Equipment Estimate/Other
 * Cost Items entirely — those default to 0/empty on create (unchanged
 * in createTask) and, once set, are left untouched by an edit here;
 * they can still be filled in from the Cost Estimate Breakdown's own
 * Edit form.
 *
 * Deliberately doesn't manage Start/End date, Priority, materials, or
 * manpower either — each one has its own dedicated place: Start/End and
 * Priority are the Gantt task list's own cells (dragging the bar, or
 * picking directly there — see CustomTaskListTable in
 * gantt-chart-view.tsx); materials are the Material Breakdown modal's
 * own table (this form's "Assigned Resources" section just links there
 * — see onViewMaterials below, which highlights this exact task's own
 * row once it opens); manpower (a role+headcount cost-planning list,
 * unrelated to the Gantt task list's own "Assigned" column of real
 * named workers) had its only remaining UI removed from here per an
 * explicit request, with nothing elsewhere in the app surfacing it
 * anymore either. updateSubtask itself was trimmed to match — it no
 * longer touches any of these four on save, so editing just the
 * name/milestone/successor here can never silently wipe out a
 * schedule, priority, or assignment list someone set elsewhere.
 *
 * Edit mode manages multiple incoming and outgoing finish-to-start links in
 * the Dependencies checklist. Grouped main tasks are predecessor candidates;
 * only subtasks (including subtask milestones) are successor candidates. Circular links are
 * rejected in both the checklist and the atomic database save.
 *
 * Deleting an existing task is in this modal's own ⋮ menu (see
 * gantt-chart-view.tsx's Edit Task modal), not a control on the task
 * list's row — that row's edit button stays its one per-row control.
 */
export function SubtaskForm({
  projectId,
  categoryId,
  task,
  siblingTasks,
  projectCategories,
  assignedWorkers = [],
  proposalDraftMode = false,
  weatherOnlyMode = false,
  onWeatherSensitiveChange,
  draftResourceRequests = [],
  highlightedRequestId,
  onRequestDelete,
  onSuccess,
  onSave,
}: {
  projectId: number;
  categoryId: number;
  task?: {
    predecessorTaskId?: number | null;
    predecessorCategoryId?: number | null;
    id: number;
    name: string;
    isMilestone: boolean;
    weatherSensitive?: boolean;
    /** Read-only here — shown as a quick preview list under Assigned
     * Resources; See All is what actually edits this list, over in the
     * Material Breakdown modal. */
    materialAssignments: TaskMaterialAssignment[];
  };
  siblingTasks: { id: number; name: string; predecessorTaskId: number | null }[];
  projectCategories?: CostCategory[];
  assignedWorkers?: Worker[];
  proposalDraftMode?: boolean;
  /** Foreman live view: only Weather sensitive can be toggled; milestone, dependencies, and delete are read-only/hidden. */
  weatherOnlyMode?: boolean;
  onWeatherSensitiveChange?: (checked: boolean) => void;
  draftResourceRequests?: ProposedResourceRequest[];
  highlightedRequestId?: string | null;
  /** Closes this modal and opens the Material Breakdown modal with this
   * task's own row highlighted — undefined in create mode (nothing to
   * highlight yet), same "edit mode only" gating Delete already uses. */
  onViewMaterials?: () => void;
  onRequestDelete?: () => void;
  onSuccess?: () => void;
  /** The parent retains the background save after the edit form closes. */
  onSave?: (form: FormData) => void;
}) {
  const isEdit = task !== undefined;
  const boundAction = isEdit
    ? updateSubtask.bind(null, task.id, projectId)
    : createTask.bind(null, projectId);
  const [state, formAction, pending] = useActionState(
    boundAction,
    initialState
  );
  const formId = useId();
  const router = useRouter();

  useEffect(() => {
    if (state.success) {
      // Both createTask and updateSubtask already call revalidatePath,
      // which is normally enough on its own for a <form action={...}>
      // bound to a Server Action — Next.js refreshes the current
      // route's Server Component tree automatically once the action
      // resolves. Calling router.refresh() here too costs nothing
      // (a no-op against an already-fresh tree) but matches every other
      // server round trip in gantt-chart-view.tsx (persistTaskDates),
      // which all call it explicitly rather than depend solely on that
      // implicit behavior.
      router.refresh();
      onSuccess?.();
    }
    // Only re-run when the action produces a new result — `onSuccess` is
    // passed inline by the parent and would otherwise re-run this every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  const relationshipOptions = siblingTasks.filter((t) => t.id !== task?.id);

  return (
    <div className="flex h-full min-h-full flex-col gap-4">
      <form id={formId} action={formAction} onSubmit={isEdit && onSave ? event => {
        event.preventDefault();
        onSave(new FormData(event.currentTarget));
      } : undefined} className="flex flex-col gap-4" noValidate autoComplete="off">
        <input type="hidden" name="categoryId" value={categoryId} />

        {/* Create mode only — an existing task is renamed from the Gantt
            task list's own Task cell (renameTask), and its name is this
            modal's title. */}
        {!isEdit && (
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor={`${formId}-taskName`}
              className="text-sm font-medium text-zinc-900"
            >
              Task Name<RequiredMark /></label>
            <input
              id={`${formId}-taskName`}
              name="taskName"
              required
              autoComplete="off"
              placeholder="e.g., Concrete Footings"
              className="rounded-md border border-zinc-200 px-3 py-2 text-sm outline-none focus:border-zinc-400 focus:ring-2 focus:ring-zinc-200"
            />
          </div>
        )}

        <TaskWeatherFields id={formId} isMilestone={task?.isMilestone} weatherSensitive={task?.weatherSensitive} milestoneReadOnly={weatherOnlyMode} onWeatherSensitiveChange={weatherOnlyMode ? onWeatherSensitiveChange : undefined} />

        {isEdit ? <TaskDependenciesFields id={formId} source={{ kind: "task", id: task.id }} categories={projectCategories ?? []} readOnly={weatherOnlyMode} /> : <div className="flex flex-col gap-1.5">
          <label
            htmlFor={`${formId}-relationship`}
            className="text-sm font-medium text-zinc-900"
          >
            Predecessor
          </label>
          <div className="relative">
            <select
              id={`${formId}-relationship`}
              name="predecessorTaskId"
              defaultValue=""
              className="flex h-[38px] w-full min-w-0 cursor-pointer appearance-none items-center rounded-md border border-zinc-200 bg-white px-3 py-2 pr-8 text-left text-sm leading-5 outline-none focus:border-zinc-400 focus:ring-2 focus:ring-zinc-200"
            >
              <option value="" hidden>
                {isEdit ? "Select a successor task" : "None — starts independently"}
              </option>
              {relationshipOptions.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
            <ChevronDown className="pointer-events-none absolute top-1/2 right-2 size-4 -translate-y-1/2 text-zinc-400" />
          </div>
        </div>}

        {isEdit && (
          <div className="-mx-6 flex flex-col gap-3 border-t border-zinc-200 px-6 pb-5">
            <div className="-mx-6 flex items-center justify-between border-b border-zinc-200 bg-zinc-100 px-6 py-4">
              <h3 className="text-sm font-medium text-zinc-900">
                Assigned Resources
              </h3>
            </div>
            {task.materialAssignments.length === 0 ? (
              <EmptyState compact className="py-3">
                No materials assigned to this task yet.
              </EmptyState>
            ) : (
              <div className="max-h-48 overflow-y-auto rounded-md border border-zinc-200">
                <table className="w-full text-left text-sm">
                  <thead className="bg-zinc-50 text-xs font-medium text-zinc-500">
                    <tr>
                      <th className="border-b border-zinc-200 px-3 py-1.5">
                        Material
                      </th>
                      <th className="border-b border-zinc-200 px-3 py-1.5 text-right">
                        Qty
                      </th>
                      <th className="border-b border-zinc-200 px-3 py-1.5 text-right">
                        Unit
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {task.materialAssignments.map((material, index) => (
                      <tr
                        key={material.id}
                        className={
                          index !== task.materialAssignments.length - 1
                            ? "border-b border-zinc-100"
                            : ""
                        }
                      >
                        <td className="px-3 py-1.5 text-zinc-700">
                          {material.materialName}
                        </td>
                        <td className="px-3 py-1.5 text-right text-zinc-600">
                          {material.plannedQuantity}
                        </td>
                        <td className="px-3 py-1.5 text-right text-zinc-600">
                          {material.unit ?? "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <AssignedWorkforceTable workers={assignedWorkers} />
          </div>
        )}

        {isEdit && proposalDraftMode && (
          <DraftResourceRequestFields
            targetKind="task"
            targetId={task.id}
            targetName={task.name}
            initialRequests={draftResourceRequests}
            highlightedRequestId={highlightedRequestId}
          />
        )}
      </form>

      {state?.error && (
        <p role="alert" className="text-sm text-red-600">
          {state.error}
        </p>
      )}
      <ModalFooter>
        {weatherOnlyMode ? (
          <button
            type="button"
            onClick={onSuccess}
            className="cursor-pointer rounded border border-zinc-200 px-4 py-2 text-sm font-medium text-zinc-700 transition hover:bg-zinc-50"
          >
            Close
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={onSuccess}
              className="cursor-pointer rounded border border-zinc-200 px-4 py-2 text-sm font-medium text-zinc-700 transition hover:bg-zinc-50"
            >
              Cancel
            </button>
            {isEdit && onRequestDelete && (
              <button
                type="button"
                onClick={onRequestDelete}
                className="cursor-pointer rounded border border-red-200 px-4 py-2 text-sm font-medium text-red-600 transition hover:bg-red-50"
              >
                Delete
              </button>
            )}
            <button
              type="submit"
              form={formId}
              disabled={pending}
              className="cursor-pointer rounded bg-zinc-900 px-4 py-2 text-sm font-semibold text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {pending ? "Saving..." : "Save"}
            </button>
          </>
        )}
      </ModalFooter>
    </div>
  );
}
