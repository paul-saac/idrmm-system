"use client";

import { AssignmentSection } from "@/components/projects/assignment-section";
import { AvailabilityBadge, tracksAvailability } from "@/components/team/availability";
import { WEEKDAY_LABELS, formatHours } from "@/lib/workers/schedule";
import type { LinkableAccount, Worker, WorkerAssignment } from "@/lib/workers/data";
import { categoryLabel } from "@/lib/workers/presets";

function formatDate(iso: string, withYear = false) {
  return new Date(`${iso}T00:00:00`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(withYear && { year: "numeric" }),
  });
}

export function SkilledWorkerAssignments({ assignments, basePath, className }: {
  assignments: WorkerAssignment[];
  basePath: string;
  className?: string;
}) {
  return <AssignmentSection basePath={basePath} className={className} taskAssignments={assignments.map(assignment => ({
    ...assignment, itemKey: `${assignment.kind}-${assignment.itemId}`, taskName: assignment.itemName,
  }))} />;
}

export function MemberProfile({
  member,
  linkedAccount,
  assignments,
  basePath,
  groups = [],
  hoursWorked = [],
  onEdit,
}: {
  member: Worker;
  /** Their own login account, when linked. */
  linkedAccount: LinkableAccount | null;
  assignments: WorkerAssignment[];
  basePath: string;
  /** Names of the groups (crews) they're in. */
  groups?: string[];
  /** Their recorded attendance, per project. */
  hoursWorked?: { projectId: number; projectName: string; hours: number }[];
  /** Left out where members can only be viewed (a project manager's Team). */
  onEdit?: () => void;
}) {

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <dl className="grid min-w-0 flex-1 grid-cols-[auto_1fr] gap-x-4 gap-y-2.5 text-sm sm:gap-x-8">
          <dt className="text-zinc-500">Role</dt>
          <dd className="min-w-0 break-words font-medium text-zinc-900">{member.title || "—"}</dd>
          <dt className="text-zinc-500">Category</dt>
          <dd className="min-w-0 break-words text-zinc-900">{categoryLabel(member.category)}</dd>
          <dt className="text-zinc-500">Type</dt>
          <dd className="min-w-0 break-words text-zinc-900">
            {member.employmentType === "subcontractor"
              ? `Subcontractor${member.subcontractorCompany ? ` · ${member.subcontractorCompany}` : ""}`
              : "Employee"}
          </dd>
          <dt className="text-zinc-500">Contact Number</dt>
          <dd className="text-zinc-900">
            {member.contactNumber ? (
              <a href={`tel:${member.contactNumber.replace(/\s/g, "")}`} className="hover:underline">
                {member.contactNumber}
              </a>
            ) : (
              "—"
            )}
          </dd>
          <dt className="text-zinc-500">Date Hired</dt>
          <dd className="text-zinc-900">
            {member.dateHired ? formatDate(member.dateHired, true) : "—"}
          </dd>
          {member.employmentType === "employee" && member.category === "skilled" && (
            <>
              <dt className="text-zinc-500">Default Rate</dt>
              <dd className="text-zinc-900">
                {member.hourlyRate === null
                  ? "—"
                  : `₱${member.hourlyRate.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} / hour`}
              </dd>
              <dt className="text-zinc-500">Working Days</dt>
              <dd className="flex min-w-0 flex-col gap-1">
                <div className="grid grid-cols-7 gap-1 sm:flex sm:flex-wrap sm:gap-1.5">
                  {WEEKDAY_LABELS.map((day, index) => {
                    const hours = member.workHours[index] ?? 0;
                    return (
                      <span
                        key={day}
                        className="flex min-w-0 flex-col items-center gap-1 sm:w-10 sm:shrink-0"
                      >
                        <span className="text-[10px] font-medium text-zinc-400 uppercase">{day}</span>
                        <span
                          className={`w-full rounded-sm border bg-white px-1 py-2 text-center text-sm tabular-nums ${
                            hours > 0 ? "border-zinc-200 text-zinc-900" : "border-zinc-100 text-zinc-300"
                          }`}
                        >
                          {hours}
                        </span>
                      </span>
                    );
                  })}
                </div>
                <span className="text-xs text-zinc-400">
                  {formatHours(member.workHours.reduce((sum, hours) => sum + hours, 0))} a week
                </span>
              </dd>
              <dt className="text-zinc-500">Hours Worked</dt>
              <dd className="text-zinc-900">
                {hoursWorked.length === 0 ? (
                  "—"
                ) : (
                  <ul className="flex flex-col gap-0.5">
                    {hoursWorked.map((entry) => (
                      <li key={entry.projectId}>
                        {formatHours(entry.hours)}{" "}
                        <span className="text-zinc-500">on {entry.projectName}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </dd>
            </>
          )}
          {linkedAccount && (
            <>
              <dt className="text-zinc-500">Login Account</dt>
              <dd className="min-w-0 break-all text-zinc-900">{linkedAccount.email}</dd>
            </>
          )}
          <dt className="text-zinc-500">Groups</dt>
          <dd className="text-zinc-900">{groups.length > 0 ? groups.join(", ") : "—"}</dd>
          {tracksAvailability(member) && (
            <>
              <dt className="text-zinc-500">Availability</dt>
              <dd>
                <AvailabilityBadge assigned={assignments.some(assignment => assignment.open)} />
              </dd>
            </>
          )}
        </dl>
        {onEdit && (
          <button
            type="button"
            onClick={onEdit}
            className="shrink-0 cursor-pointer rounded border border-zinc-200 px-4 py-2 text-sm font-medium text-zinc-700 transition hover:bg-zinc-50"
          >
            Edit
          </button>
        )}
      </div>

      {member.employmentType === "employee" && member.category === "skilled" && (
        <SkilledWorkerAssignments assignments={assignments} basePath={basePath} />
      )}
    </div>
  );
}
