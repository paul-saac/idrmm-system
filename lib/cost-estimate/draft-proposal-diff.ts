import type { CostCategory, CostTask } from "./data";
import { dependencyKey, rowPredecessors, withPredecessors, type DependencyRef } from "./dependency-model";
import { ZERO_COSTS } from "@/lib/task-progress/calculate";
import type {
  DraftProposalSnapshot,
  ProposedResourceRequest,
  ProposedScheduleChange,
  ProposedWorkerChange,
  ScheduleBaselineProposal,
} from "./baseline-proposal-actions";

const sortedIds = (ids: readonly number[] | undefined) =>
  [...new Set((ids ?? []).filter((id) => Number.isInteger(id) && id > 0))].sort((a, b) => a - b);

const depSignature = (refs: readonly DependencyRef[]) =>
  refs.map(dependencyKey).sort().join(",");

export function buildDraftProposal(
  originalCategories: CostCategory[],
  originalTaskWorkers: Record<number, number[]>,
  originalCategoryWorkers: Record<number, number[]>,
  draftCategories: CostCategory[],
  draftTaskWorkers: Record<number, number[]>,
  draftCategoryWorkers: Record<number, number[]>,
  draftResourceRequests: ProposedResourceRequest[] = [],
  workerNameById: Record<number, string> = {}
): {
  changes: ProposedScheduleChange[];
  snapshot: DraftProposalSnapshot;
  resourceRequests: ProposedResourceRequest[];
  workerChanges: ProposedWorkerChange[];
} {
  const changes: ProposedScheduleChange[] = [];
  const workerChanges: ProposedWorkerChange[] = [];

  const diffWorkers = (
    targetKind: "task" | "category",
    targetId: number,
    targetName: string,
    origIds: readonly number[] | undefined,
    nextIds: readonly number[] | undefined
  ) => {
    const prev = sortedIds(origIds);
    const next = sortedIds(nextIds);
    if (prev.join(",") === next.join(",")) return;
    const prevSet = new Set(prev);
    const nextSet = new Set(next);
    const addedWorkers = next.filter((id) => !prevSet.has(id)).map((id) => workerNameById[id] || `Worker #${id}`);
    const removedWorkers = prev.filter((id) => !nextSet.has(id)).map((id) => workerNameById[id] || `Worker #${id}`);
    workerChanges.push({
      targetKind,
      targetId,
      targetName,
      addedWorkers,
      removedWorkers,
      currentCount: prev.length,
      proposedCount: next.length,
    });
  };

  const origCatMap = new Map(originalCategories.map((c, index) => [c.id, { item: c, index }]));
  const origTaskMap = new Map<number, { item: CostCategory["tasks"][number]; categoryId: number; index: number }>();
  for (const cat of originalCategories) {
    cat.tasks.forEach((task, index) => origTaskMap.set(task.id, { item: task, categoryId: cat.id, index }));
  }

  const draftCatIds = new Set(draftCategories.map((c) => c.id));
  const draftTaskIds = new Set(draftCategories.flatMap((c) => c.tasks.map((t) => t.id)));
  const draftCatNames = new Map(draftCategories.map((c) => [c.id, c.name]));
  const draftTaskNames = new Map(draftCategories.flatMap((c) => c.tasks.map((t) => [t.id, t.name])));

  const activeResourceRequests: ProposedResourceRequest[] = draftResourceRequests
    .filter((req) =>
      req.targetKind === "category" ? draftCatIds.has(req.targetId) : draftTaskIds.has(req.targetId)
    )
    .map((req) => ({
      ...req,
      targetName:
        (req.targetKind === "category"
          ? draftCatNames.get(req.targetId)
          : draftTaskNames.get(req.targetId)) ?? req.targetName,
    }));

  // 1. Deleted tasks & categories
  for (const cat of originalCategories) {
    if (!draftCatIds.has(cat.id)) {
      changes.push({
        kind: "category",
        id: cat.id,
        name: cat.name,
        changeType: "deleted",
        detail: "Removed phase/task",
        previousStart: cat.plannedStartDate,
        previousEnd: cat.plannedEndDate,
        start: cat.plannedStartDate ?? "",
        end: cat.plannedEndDate ?? "",
      });
      continue;
    }
    for (const task of cat.tasks) {
      if (!draftTaskIds.has(task.id)) {
        changes.push({
          kind: "task",
          id: task.id,
          name: task.name,
          changeType: "deleted",
          detail: "Removed subtask",
          previousStart: task.plannedStartDate,
          previousEnd: task.plannedEndDate,
          start: task.plannedStartDate ?? "",
          end: task.plannedEndDate ?? "",
        });
      }
    }
  }

  // 2. Added & modified categories & tasks
  draftCategories.forEach((cat, catIdx) => {
    const orig = origCatMap.get(cat.id);
    if (!orig) {
      changes.push({
        kind: "category",
        id: cat.id,
        name: cat.name,
        changeType: "added",
        detail: "New phase/task",
        previousStart: null,
        previousEnd: null,
        start: cat.plannedStartDate ?? "",
        end: cat.plannedEndDate ?? "",
      });
    } else {
      const notes: string[] = [];
      if (orig.item.name !== cat.name) notes.push(`Renamed from "${orig.item.name}"`);
      if (orig.item.plannedStartDate !== cat.plannedStartDate || orig.item.plannedEndDate !== cat.plannedEndDate) {
        notes.push("Dates adjusted");
      }
      if (orig.item.priority !== cat.priority) notes.push(`Priority → ${cat.priority}`);
      if (orig.item.isMilestone !== cat.isMilestone) notes.push(cat.isMilestone ? "Marked milestone" : "Unmarked milestone");
      if (Boolean(orig.item.weatherSensitive) !== Boolean(cat.weatherSensitive)) {
        notes.push(cat.weatherSensitive ? "Weather-sensitive" : "Not weather-sensitive");
      }
      if (depSignature(rowPredecessors(orig.item)) !== depSignature(rowPredecessors(cat))) {
        notes.push("Dependencies updated");
      }
      if (orig.index !== catIdx) notes.push("Reordered");
      diffWorkers("category", cat.id, cat.name, originalCategoryWorkers[cat.id], draftCategoryWorkers[cat.id]);
      if (notes.length > 0) {
        changes.push({
          kind: "category",
          id: cat.id,
          name: cat.name,
          changeType: "updated",
          detail: notes.join(" · "),
          previousStart: orig.item.plannedStartDate,
          previousEnd: orig.item.plannedEndDate,
          start: cat.plannedStartDate ?? "",
          end: cat.plannedEndDate ?? "",
        });
      }
    }

    cat.tasks.forEach((task, taskIdx) => {
      const origTask = origTaskMap.get(task.id);
      if (!origTask) {
        changes.push({
          kind: "task",
          id: task.id,
          name: task.name,
          changeType: "added",
          detail: `Added under ${cat.name}`,
          previousStart: null,
          previousEnd: null,
          start: task.plannedStartDate ?? "",
          end: task.plannedEndDate ?? "",
        });
      } else {
        const notes: string[] = [];
        if (origTask.item.name !== task.name) notes.push(`Renamed from "${origTask.item.name}"`);
        if (origTask.item.plannedStartDate !== task.plannedStartDate || origTask.item.plannedEndDate !== task.plannedEndDate) {
          notes.push("Dates adjusted");
        }
        if (origTask.item.priority !== task.priority) notes.push(`Priority → ${task.priority}`);
        if (origTask.item.isMilestone !== task.isMilestone) notes.push(task.isMilestone ? "Marked milestone" : "Unmarked milestone");
        if (Boolean(origTask.item.weatherSensitive) !== Boolean(task.weatherSensitive)) {
          notes.push(task.weatherSensitive ? "Weather-sensitive" : "Not weather-sensitive");
        }
        if (depSignature(rowPredecessors(origTask.item)) !== depSignature(rowPredecessors(task))) {
          notes.push("Dependencies updated");
        }
        if (origTask.categoryId !== cat.id) notes.push(`Moved to ${cat.name}`);
        else if (origTask.index !== taskIdx) notes.push("Reordered");
        diffWorkers("task", task.id, task.name, originalTaskWorkers[task.id], draftTaskWorkers[task.id]);
        if (notes.length > 0) {
          changes.push({
            kind: "task",
            id: task.id,
            name: task.name,
            changeType: "updated",
            detail: notes.join(" · "),
            previousStart: origTask.item.plannedStartDate,
            previousEnd: origTask.item.plannedEndDate,
            start: task.plannedStartDate ?? "",
            end: task.plannedEndDate ?? "",
          });
        }
      }
    });
  });

  const snapshot: DraftProposalSnapshot = {
    categories: draftCategories.map((cat, catIdx) => ({
      id: cat.id,
      name: cat.name,
      start: cat.plannedStartDate,
      end: cat.plannedEndDate,
      priority: cat.priority,
      isMilestone: cat.isMilestone,
      weatherSensitive: Boolean(cat.weatherSensitive),
      sortOrder: catIdx + 1,
      predecessors: rowPredecessors(cat),
      workerIds: sortedIds(draftCategoryWorkers[cat.id]),
      tasks: cat.tasks.map((task, taskIdx) => ({
        id: task.id,
        name: task.name,
        start: task.plannedStartDate,
        end: task.plannedEndDate,
        priority: task.priority,
        isMilestone: task.isMilestone,
        weatherSensitive: Boolean(task.weatherSensitive),
        sortOrder: taskIdx + 1,
        predecessors: rowPredecessors(task),
        workerIds: sortedIds(draftTaskWorkers[task.id]),
      })),
    })),
    resourceRequests: activeResourceRequests,
    workerChanges,
  };

  return { changes, snapshot, resourceRequests: activeResourceRequests, workerChanges };
}

/** Reconstruct editable Draft Mode state from a previously submitted proposal
 * so the Foreman can edit a pending proposal or revise a rejected proposal. */
export function hydrateDraftFromProposal(
  liveCategories: CostCategory[],
  liveTaskWorkers: Record<number, number[]>,
  liveCategoryWorkers: Record<number, number[]>,
  proposal: ScheduleBaselineProposal
): {
  categories: CostCategory[];
  taskWorkers: Record<number, number[]>;
  categoryWorkers: Record<number, number[]>;
  resourceRequests: ProposedResourceRequest[];
} {
  const snapshot = proposal.draft_snapshot;
  if (snapshot && Array.isArray(snapshot.categories) && snapshot.categories.length > 0) {
    const liveCatById = new Map(liveCategories.map((c) => [c.id, c]));
    const liveTaskById = new Map<number, CostTask>();
    for (const c of liveCategories) {
      for (const t of c.tasks) liveTaskById.set(t.id, t);
    }

    const nextTaskWorkers: Record<number, number[]> = { ...liveTaskWorkers };
    const nextCategoryWorkers: Record<number, number[]> = { ...liveCategoryWorkers };

    const hydratedCategories: CostCategory[] = snapshot.categories.map((snapCat) => {
      const existingCat = liveCatById.get(snapCat.id);
      nextCategoryWorkers[snapCat.id] = sortedIds(snapCat.workerIds);

      const tasks: CostTask[] = (snapCat.tasks ?? []).map((snapTask) => {
        const existingTask = liveTaskById.get(snapTask.id);
        nextTaskWorkers[snapTask.id] = sortedIds(snapTask.workerIds);
        const baseTask: CostTask = existingTask
          ? { ...existingTask }
          : {
              id: snapTask.id,
              categoryId: snapCat.id,
              name: snapTask.name,
              estimatedQuantity: 0,
              unit: null,
              laborEstimate: 0,
              materialEstimate: 0,
              materialDirectQuantity: 0,
              materialDirectUnit: null,
              materialUnitCost: 0,
              materialDirectAmountOverride: null,
              equipmentEstimate: 0,
              otherCostEstimate: 0,
              otherCostItems: [],
              totalEstimateCost: 0,
              weight: 0,
              plannedStartDate: snapTask.start,
              plannedEndDate: snapTask.end,
              predecessorTaskId: null,
              isMilestone: snapTask.isMilestone,
              priority: snapTask.priority,
              percentComplete: 0,
              costsToDate: { ...ZERO_COSTS },
              materialAssignments: [],
            };
        return withPredecessors(
          {
            ...baseTask,
            categoryId: snapCat.id,
            name: snapTask.name,
            plannedStartDate: snapTask.start,
            plannedEndDate: snapTask.end,
            priority: snapTask.priority,
            isMilestone: snapTask.isMilestone,
            weatherSensitive: snapTask.weatherSensitive,
          },
          snapTask.predecessors ?? []
        );
      });

      const baseCat: CostCategory = existingCat
        ? { ...existingCat }
        : {
            id: snapCat.id,
            name: snapCat.name,
            weight: 0,
            tasks: [],
            materialDirectQuantity: 0,
            materialDirectUnit: null,
            materialUnitCost: 0,
            materialDirectAmountOverride: null,
            categoryMaterialEstimate: 0,
            materialAssignments: [],
            plannedStartDate: snapCat.start,
            plannedEndDate: snapCat.end,
            priority: snapCat.priority,
            isMilestone: snapCat.isMilestone,
            categoryLaborEstimate: 0,
            categoryEquipmentEstimate: 0,
            categoryOtherEstimate: 0,
            estimatedQuantity: 0,
            unit: null,
            percentComplete: 0,
            costsToDate: { ...ZERO_COSTS },
          };

      return withPredecessors(
        {
          ...baseCat,
          name: snapCat.name,
          plannedStartDate: snapCat.start,
          plannedEndDate: snapCat.end,
          priority: snapCat.priority,
          isMilestone: snapCat.isMilestone,
          weatherSensitive: snapCat.weatherSensitive,
          tasks,
        },
        snapCat.predecessors ?? []
      );
    });

    return {
      categories: hydratedCategories,
      taskWorkers: nextTaskWorkers,
      categoryWorkers: nextCategoryWorkers,
      resourceRequests: Array.isArray(snapshot.resourceRequests)
        ? snapshot.resourceRequests.map((r) => ({ ...r }))
        : Array.isArray(proposal.resource_requests)
          ? proposal.resource_requests.map((r) => ({ ...r }))
          : [],
    };
  }

  // Fallback for legacy proposals created before draft_snapshot existed.
  const catDateChanges = new Map<number, { start: string; end: string }>();
  const taskDateChanges = new Map<number, { start: string; end: string }>();
  for (const ch of proposal.proposed_changes ?? []) {
    if (ch.changeType === "deleted" || !ch.start || !ch.end) continue;
    if (ch.kind === "category") catDateChanges.set(ch.id, { start: ch.start, end: ch.end });
    else taskDateChanges.set(ch.id, { start: ch.start, end: ch.end });
  }
  return {
    categories: liveCategories.map((c) => {
      const catChange = catDateChanges.get(c.id);
      return {
        ...c,
        ...(catChange ? { plannedStartDate: catChange.start, plannedEndDate: catChange.end } : {}),
        tasks: c.tasks.map((t) => {
          const taskChange = taskDateChanges.get(t.id);
          return taskChange ? { ...t, plannedStartDate: taskChange.start, plannedEndDate: taskChange.end } : { ...t };
        }),
      };
    }),
    taskWorkers: { ...liveTaskWorkers },
    categoryWorkers: { ...liveCategoryWorkers },
    resourceRequests: Array.isArray(proposal.resource_requests)
      ? proposal.resource_requests.map((r) => ({ ...r }))
      : [],
  };
}
