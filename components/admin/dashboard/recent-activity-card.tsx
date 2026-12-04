import { EmptyState } from "@/components/ui/empty-state";
import Link from "next/link";
import type { PortalBasePath } from "@/components/portal/portal-context";
import type { ActivityItem } from "@/lib/dashboard/data";

const activityDateTime = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Manila",
  dateStyle: "medium",
  timeStyle: "short",
});

/** The latest things done across the projects — progress updates,
 * material and equipment requests, new projects — each opening where it
 * happened. */
export function RecentActivityCard({
  basePath,
  items,
}: {
  basePath: PortalBasePath;
  items: ActivityItem[];
}) {
  return (
    <section className="overflow-hidden rounded border border-zinc-200 bg-white">
      <h2 className="border-b border-zinc-200 px-5 py-4 text-sm font-semibold text-zinc-900">Recent activity</h2>

      {items.length === 0 ? (
        <EmptyState compact className="px-5 py-6 text-sm text-zinc-500">No recent activity yet.</EmptyState>
      ) : (
        <ul className="divide-y divide-zinc-100 py-1">
          {items.map((item) => {
            const actor = item.actorName ?? (item.kind === "project" ? null : "Someone");
            return (
              <li key={item.key}>
                <Link
                  href={`${basePath}/projects/${item.projectId}${item.path}`}
                  className="flex items-start gap-2.5 px-4 py-3 text-sm leading-5 text-zinc-700 transition hover:bg-zinc-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-zinc-400 sm:gap-3 sm:px-5 sm:py-2 sm:text-xs"
                >
                  <span aria-hidden className="mt-[7px] size-1.5 shrink-0 rounded-full bg-zinc-400" />
                  <span className="flex min-w-0 flex-1 flex-col gap-y-1 sm:flex-row sm:flex-wrap sm:items-baseline sm:justify-between sm:gap-x-4">
                    <span className="min-w-0 wrap-break-word">
                      {actor && <span className="font-medium text-zinc-900">{actor} </span>}
                      {item.action}
                      <span aria-hidden className="mx-2 text-zinc-400">-</span>
                      <span className="text-zinc-500">{item.projectName}</span>
                    </span>
                    <time dateTime={item.at} className="whitespace-nowrap text-xs tabular-nums text-zinc-500 sm:ml-auto sm:text-right">
                      {activityDateTime.format(new Date(item.at))}
                    </time>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
