import { FolderKanban, CheckCircle2, PackageSearch, Wrench } from "lucide-react";
import { AdminPageHeader } from "@/components/admin/page-header";
import { StatCard } from "@/components/admin/dashboard/stat-card";
import { ActiveProjectsCard } from "@/components/admin/dashboard/active-projects-card";
import { ForemanQuickActions } from "@/components/admin/dashboard/foreman-quick-actions";
import { ExecutiveView } from "@/components/admin/dashboard/executive-view";
import { WeatherQuickView } from "@/components/admin/dashboard/weather-quick-view";
import { RecentActivityCard } from "@/components/admin/dashboard/recent-activity-card";
import { ResourcesCard } from "@/components/admin/dashboard/resources-card";
import { DashboardCalendar } from "@/components/admin/dashboard/dashboard-calendar";
import { manilaToday } from "@/components/admin/dashboard/calendar-model";
import type { PortalBasePath } from "@/components/portal/portal-context";
import { getDashboardData } from "@/lib/dashboard/data";

// Shared by both portals' dashboards — RLS scopes the data (an admin
// sees every project, a foreman their own).
export async function DashboardView({ basePath }: { basePath: PortalBasePath }) {
  const isAdmin = basePath === "/admin";
  const isForeman = basePath === "/foreman";
  const data = await getDashboardData({ includeExecutiveSchedule: isAdmin });
  const ongoingProjects = data.activeProjects.filter((project) => project.status === "ongoing");

  return (
    <>
      <AdminPageHeader title="Dashboard" />

      <main className="flex-1 overflow-y-auto bg-zinc-50 px-4 py-6 sm:px-8">
        <div className="grid grid-cols-2 gap-2.5 sm:gap-4 lg:grid-cols-4">
          <StatCard
            label="Ongoing Projects"
            value={data.stats.ongoingProjects}
            icon={FolderKanban}
            compactOnMobile
          />
          <StatCard
            label="Completed Projects"
            value={data.stats.completedProjects}
            icon={CheckCircle2}
            compactOnMobile
          />
          <StatCard
            label="Pending Material Requests"
            value={data.stats.pendingMaterialRequests}
            icon={PackageSearch}
            compactOnMobile
          />
          <StatCard
            label="Pending Equipment Requests"
            value={data.stats.pendingEquipmentRequests}
            icon={Wrench}
            compactOnMobile
          />
        </div>

        {isAdmin && <ExecutiveView projects={data.activeProjects} />}

        <div className="mt-5 grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,2.25fr)_minmax(19rem,1fr)]">
          <div className="flex min-w-0 flex-col gap-5">
            {isForeman && (
              <ForemanQuickActions basePath={basePath} projects={ongoingProjects} />
            )}
            {!isAdmin && (
              <ActiveProjectsCard
                basePath={basePath}
                projects={isForeman ? ongoingProjects : data.activeProjects}
                title={isForeman ? "Active Projects" : "Your Projects"}
                emptyMessage={isForeman ? "No ongoing projects right now." : "No active projects."}
              />
            )}
            <RecentActivityCard basePath={basePath} items={data.recentActivity} />
          </div>
          <div className="flex min-w-0 flex-col gap-5">
            {isAdmin && <WeatherQuickView />}
            <DashboardCalendar initialToday={manilaToday()} />
            {!isForeman && (
              <ResourcesCard
                basePath={basePath}
                isAdmin={isAdmin}
                team={data.team}
                equipment={data.equipment}
              />
            )}
          </div>
        </div>
      </main>
    </>
  );
}
