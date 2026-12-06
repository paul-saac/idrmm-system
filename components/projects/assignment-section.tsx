import Link from "next/link";
import { Folder } from "lucide-react";
import { manilaToday } from "@/components/admin/dashboard/calendar-model";
import { EquipmentUsageBadge } from "@/components/inventory/equipment-usage-badge";
import { equipmentTaskDateRange, type EquipmentTaskUseStatus } from "@/lib/equipment/usage-status";

type TaskAssignment = {
  projectId: number;
  projectName: string;
  itemKey: string;
  taskName: string;
  startDate: string | null;
  endDate: string | null;
  actualStartDate?: string | null;
  canViewProject?: boolean;
  useStatus?: EquipmentTaskUseStatus;
};

export function AssignmentSection({ taskAssignments, basePath, assignmentLoadError = false, className = "" }: {
  taskAssignments: TaskAssignment[];
  basePath: string;
  assignmentLoadError?: boolean;
  className?: string;
}) {
  const currentAssignments = taskAssignments.filter((task) => task.useStatus === "ongoing");
  const today = manilaToday();
  const upcomingAssignments = taskAssignments
    .filter((task) => {
      const plannedEnd = task.endDate ?? task.startDate;
      return (task.useStatus === "upcoming" || task.useStatus === "planned")
        && plannedEnd !== null && plannedEnd >= today;
    })
    .sort((a, b) => (a.startDate ?? "9999").localeCompare(b.startDate ?? "9999"));
  return (
    <section className={`-mx-4 mt-2 border-t border-zinc-200 sm:-mx-6 ${className}`}>
        <h3 className="flex items-center gap-2 border-b border-zinc-200 px-4 py-3.5 text-sm font-semibold text-zinc-900 sm:px-6 sm:py-4">
          <Folder aria-hidden="true" className="size-4 text-zinc-400" />Assignments
        </h3>
        {assignmentLoadError && (
          <p className="px-4 py-4 text-sm text-zinc-500 sm:px-6">Could not load all assignments. Refresh and try again.</p>
        )}
        {currentAssignments.length > 0 && (
          <ul className="divide-y divide-zinc-200 border-b border-zinc-200 bg-zinc-50">
            {currentAssignments.map((task) => (
              <li key={`${task.projectId}-${task.itemKey}`} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-4 py-4 sm:px-6">
                <div className="min-w-0">
                  <p className="break-words text-sm text-zinc-900">Currently assigned to <strong className="font-semibold">{task.taskName}</strong></p>
                  <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs text-zinc-500">
                    {task.canViewProject === false ? <span>{task.projectName}</span> : <Link className="hover:underline" href={`${basePath}/projects/${task.projectId}`}>{task.projectName}</Link>}
                    <span className="whitespace-nowrap">
                      <span aria-hidden="true" className="mr-2">·</span>
                      {task.actualStartDate ? <>Task start date <span className="text-zinc-700">{equipmentTaskDateRange(task.actualStartDate, task.actualStartDate)}</span></> : "Task start date unavailable"}
                    </span>
                  </div>
                </div>
                <EquipmentUsageBadge status="ongoing" />
              </li>
            ))}
          </ul>
        )}
        {upcomingAssignments.length > 0 && (
          <>
            <h4 className="border-b border-zinc-200 px-4 py-3 text-sm font-medium text-zinc-900 sm:px-6">Upcoming assignments</h4>
            <table className="w-full table-fixed border-collapse text-left text-sm">
              <colgroup><col className="w-[45%]" /><col /><col className="w-[26%] sm:w-[20%]" /></colgroup>
              <thead className="border-b border-zinc-200 bg-zinc-50 text-xs text-zinc-500">
                <tr>
                  <th scope="col" className="py-2 pr-2 pl-4 font-medium sm:pl-6">Task</th>
                  <th scope="col" className="px-2 py-2 font-medium">Planned dates</th>
                  <th scope="col" className="py-2 pr-4 pl-2 text-right font-medium sm:pr-6">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {upcomingAssignments.map((task) => (
                  <tr key={`${task.projectId}-${task.itemKey}`}>
                    <td className="py-3 pr-2 pl-4 align-middle sm:pl-6">
                      <p className="break-words text-zinc-900">{task.taskName}</p>
                      {task.canViewProject === false ? <span className="text-xs text-zinc-500">{task.projectName}</span> : <Link className="text-xs text-zinc-500 hover:underline" href={`${basePath}/projects/${task.projectId}`}>{task.projectName}</Link>}
                    </td>
                    <td className="px-2 py-3 align-middle text-xs leading-5 text-zinc-500">{equipmentTaskDateRange(task.startDate, task.endDate)}</td>
                    <td className="py-3 pr-4 pl-2 text-right align-middle sm:pr-6"><EquipmentUsageBadge status={task.useStatus === "upcoming" ? "upcoming" : "planned"} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
        {!currentAssignments.length && !upcomingAssignments.length && !assignmentLoadError && (
          <p className="px-4 py-4 text-sm text-zinc-400 sm:px-6">No current or upcoming assignments.</p>
        )}
      </section>
  );
}
