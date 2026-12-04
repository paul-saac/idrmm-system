import Link from "next/link";
import { EmptyState } from "@/components/ui/empty-state";
import type { DashboardProject } from "@/lib/dashboard/data";

const RISK = {
  high: { order: 0, label: "High", style: "bg-red-50 text-red-600" },
  medium: { order: 1, label: "Medium", style: "bg-amber-50 text-amber-700" },
  low: { order: 2, label: "Low", style: "bg-emerald-50 text-emerald-700" },
  unassessed: { order: 3, label: "Not assessed", style: "bg-zinc-100 text-zinc-600" },
  completed: { order: 4, label: "Completed", style: "bg-emerald-50 text-emerald-700" },
};

const dateFormat = new Intl.DateTimeFormat("en-US", {
  month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
});

function formatDate(date: string | null | undefined) {
  return date ? dateFormat.format(new Date(`${date}T00:00:00Z`)) : "—";
}

function scheduleImpact(days: number) {
  if (days === 0) return "Within schedule";
  const count = Math.abs(days);
  return `${count} calendar ${count === 1 ? "day" : "days"} ${days > 0 ? "behind" : "ahead of"} schedule`;
}

export function ExecutiveView({ projects }: { projects: DashboardProject[] }) {
  const sorted = [...projects].sort((a, b) =>
    RISK[a.scheduleAssessment?.risk ?? "unassessed"].order - RISK[b.scheduleAssessment?.risk ?? "unassessed"].order
  );

  return (
    <section aria-labelledby="executive-view-title" className="mt-5 overflow-hidden rounded border border-zinc-200 bg-white">
      <h2 id="executive-view-title" className="border-b border-zinc-200 px-5 py-4 text-sm font-semibold text-zinc-900">Executive View</h2>
      {sorted.length === 0 ? (
        <EmptyState compact className="px-5 py-8">No active projects.</EmptyState>
      ) : (
        <div className="overflow-x-auto" role="region" aria-labelledby="executive-view-title" tabIndex={0}>
          <table className="w-full min-w-[40rem] text-left text-xs">
            <thead className="border-b border-zinc-200 bg-zinc-50 text-zinc-600">
              <tr>
                <th scope="col" className="px-5 py-3 font-medium">Project</th>
                <th scope="col" className="px-4 py-3 font-medium">Delay Risk</th>
                <th scope="col" className="px-4 py-3 font-medium">Scheduled Finish</th>
                <th scope="col" className="px-4 py-3 font-medium">Forecast Completion</th>
                <th scope="col" className="px-4 py-3 font-medium">Schedule Impact</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {sorted.map(project => {
                const assessment = project.scheduleAssessment;
                const risk = RISK[assessment?.risk ?? "unassessed"];
                const difference = assessment?.differenceDays;
                return (
                  <tr key={project.id} className="relative transition-colors hover:bg-zinc-50 focus-within:bg-zinc-50">
                    <th scope="row" className="px-5 py-3 font-semibold text-zinc-900">
                      <Link
                        className="after:absolute after:inset-0 after:cursor-pointer focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-zinc-400"
                        href={`/admin/projects/${project.id}`}
                      >
                        {project.name}
                      </Link>
                    </th>
                    <td className="px-4 py-3"><span className={`whitespace-nowrap rounded-sm px-2 py-0.5 font-medium ${risk.style}`}>{risk.label}</span></td>
                    <td className="whitespace-nowrap px-4 py-3 tabular-nums text-zinc-700">{formatDate(assessment?.referenceDate)}</td>
                    <td className="whitespace-nowrap px-4 py-3 tabular-nums text-zinc-700">{formatDate(assessment?.forecastDate)}</td>
                    <td className={`max-w-80 px-4 py-3 ${difference != null && difference > 0 ? "text-red-600" : "text-zinc-600"}`}>
                      {difference != null ? scheduleImpact(difference) : assessment?.reason ?? "Schedule assessment unavailable."}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
