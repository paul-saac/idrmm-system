import type { Metadata } from "next";
import {
  listAssignments,
  listHoursWorked,
  listMemberGroups,
  listWorkers,
} from "@/lib/workers/data";
import { AdminPageHeader } from "@/components/admin/page-header";
import { TeamBrowser } from "@/components/team/team-browser";
import { listAccountsByRole } from "@/lib/accounts/data";

export const metadata: Metadata = { title: "Team" };

// A project manager's Team: every member to view (adding, editing and
// removing them is the admin's), and groups to create and manage.
export default async function ProjectManagerTeamPage() {
  const [members, assignments, groups, hoursWorked, accounts] = await Promise.all([
    listWorkers({ includeContactEmail: true }),
    listAssignments({ includeSkilledProgress: true }),
    listMemberGroups(),
    listHoursWorked(),
    listAccountsByRole(["project_manager", "foreman"], { teamView: "field" }),
  ]);

  return (
    <>
      <AdminPageHeader title="Team" />
      <main className="team-page flex min-h-0 flex-1 flex-col overflow-hidden">
        <TeamBrowser
          members={members}
          assignments={assignments}
          accounts={accounts}
          memberGroups={groups}
          hoursWorked={hoursWorked}
          canManageMembers={false}
        />
      </main>
    </>
  );
}
