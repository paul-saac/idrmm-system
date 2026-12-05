import type { Metadata } from "next";
import { listAccountsByRole } from "@/lib/accounts/data";
import {
  listAssignments,
  listHoursWorked,
  listMemberGroups,
  listWorkers,
} from "@/lib/workers/data";
import { AdminPageHeader } from "@/components/admin/page-header";
import { TeamBrowser } from "@/components/team/team-browser";
import { getSessionProfile } from "@/lib/auth/session";
import { MANAGED_ROLES } from "@/lib/auth/roles";

export const metadata: Metadata = { title: "Team" };

export default async function AdminTeamPage() {
  const [members, assignments, accounts, groups, hoursWorked, viewer] = await Promise.all([
    listWorkers({ includeContactEmail: true }),
    listAssignments({ includeSkilledProgress: true }),
    listAccountsByRole(["project_manager", "foreman"], { teamView: "admin" }),
    listMemberGroups(),
    listHoursWorked(),
    getSessionProfile(),
  ]);

  return (
    <>
      <AdminPageHeader title="Team" />
      <main className="team-page flex min-h-0 flex-1 flex-col overflow-hidden">
        <TeamBrowser
          members={members}
          assignments={assignments}
          accounts={accounts}
          accountRoleOptions={viewer ? MANAGED_ROLES[viewer.role] : []}
          isSuperAdmin={viewer?.role === "super_admin"}
          memberGroups={groups}
          hoursWorked={hoursWorked}
        />
      </main>
    </>
  );
}
