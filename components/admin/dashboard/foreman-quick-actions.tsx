"use client";

import Link from "next/link";
import { useState } from "react";
import {
  ArrowUpRight,
  ChevronDown,
  ClipboardCheck,
  PackagePlus,
  Wrench,
} from "lucide-react";
import type { PortalBasePath } from "@/components/portal/portal-context";
import type { DashboardProject } from "@/lib/dashboard/data";

/**
 * Foreman quick-action widget: one-tap shortcuts to Submit Log,
 * Submit Material Requisition, and Submit Equipment Requisition
 * for the active (ongoing) project.
 */
export function ForemanQuickActions({
  basePath,
  projects,
}: {
  basePath: PortalBasePath;
  projects: DashboardProject[];
}) {
  const [selectedId, setSelectedId] = useState<number>(projects[0]?.id ?? 0);
  const activeProject =
    projects.find((p) => p.id === selectedId) ?? projects[0] ?? null;

  const actions = activeProject
    ? [
        {
          label: "Submit Log",
          description: "Record daily progress & site work",
          href: `${basePath}/projects/${activeProject.id}?tab=overview`,
          icon: ClipboardCheck,
          primary: true,
        },
        {
          label: "Material Requisition",
          description: "Request materials for site work",
          href: `${basePath}/projects/${activeProject.id}?tab=materials&subtab=requests`,
          icon: PackagePlus,
          primary: false,
        },
        {
          label: "Equipment Requisition",
          description: "Request tools or heavy equipment",
          href: `${basePath}/projects/${activeProject.id}?tab=equipment&subtab=requests`,
          icon: Wrench,
          primary: false,
        },
      ]
    : [];

  return (
    <section className="overflow-hidden rounded border border-zinc-200 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 px-4 py-3.5 sm:px-5 sm:py-4">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-zinc-900">Quick Actions</h2>
          {activeProject && projects.length === 1 && (
            <p className="mt-0.5 truncate text-xs text-zinc-500">
              {activeProject.name}
            </p>
          )}
        </div>

        {projects.length > 1 && activeProject && (
          <div className="relative min-w-0 max-w-full sm:max-w-[14rem]">
            <select
              aria-label="Select active project for quick actions"
              value={activeProject.id}
              onChange={(e) => setSelectedId(Number(e.target.value))}
              className="h-8 w-full cursor-pointer appearance-none truncate rounded border border-zinc-200 bg-zinc-50 py-1 pr-7 pl-2.5 text-xs font-medium text-zinc-700 outline-none focus:border-zinc-400"
            >
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
            <ChevronDown
              aria-hidden
              className="pointer-events-none absolute top-1/2 right-2 size-3.5 -translate-y-1/2 text-zinc-400"
            />
          </div>
        )}
      </div>

      {!activeProject ? (
        <div className="px-4 py-5 text-xs text-zinc-500 sm:px-5">
          No ongoing project assigned yet.{" "}
          <Link
            href={`${basePath}/projects`}
            className="font-medium text-zinc-900 underline underline-offset-2"
          >
            View projects
          </Link>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-2.5 p-3.5 sm:grid-cols-3 sm:gap-3 sm:p-5">
          {actions.map((action) => {
            const Icon = action.icon;
            return (
              <Link
                key={action.label}
                href={action.href}
                className={`group flex items-center gap-3 rounded-md border px-3.5 py-3 transition sm:flex-col sm:items-start sm:gap-2.5 sm:p-4 ${
                  action.primary
                    ? "border-zinc-900 bg-zinc-900 text-white hover:bg-zinc-800"
                    : "border-zinc-200 bg-white text-zinc-900 hover:border-zinc-300 hover:bg-zinc-50"
                }`}
              >
                <div className="flex w-auto shrink-0 items-center justify-between sm:w-full">
                  <span
                    className={`flex size-9 items-center justify-center rounded-md ${
                      action.primary
                        ? "bg-white/10 text-white"
                        : "bg-zinc-100 text-zinc-700 group-hover:bg-zinc-200/70"
                    }`}
                  >
                    <Icon aria-hidden className="size-4" />
                  </span>
                  <ArrowUpRight
                    aria-hidden
                    className={`hidden size-4 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 sm:block ${
                      action.primary ? "text-zinc-300" : "text-zinc-400"
                    }`}
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold leading-tight">
                    {action.label}
                  </p>
                  <p
                    className={`mt-0.5 text-xs leading-snug ${
                      action.primary ? "text-zinc-300" : "text-zinc-500"
                    }`}
                  >
                    {action.description}
                  </p>
                </div>
                <ArrowUpRight
                  aria-hidden
                  className={`size-4 shrink-0 sm:hidden ${
                    action.primary ? "text-zinc-300" : "text-zinc-400"
                  }`}
                />
              </Link>
            );
          })}
        </div>
      )}
    </section>
  );
}
