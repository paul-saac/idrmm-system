import type { LucideIcon } from "lucide-react";

export function StatCard({
  label,
  value,
  icon: Icon,
  description,
  compactOnMobile = false,
}: {
  label: string;
  value: number | string;
  icon: LucideIcon;
  description?: string;
  compactOnMobile?: boolean;
}) {
  return (
    <div className={`relative overflow-hidden rounded border border-zinc-200 bg-white ${compactOnMobile ? "flex flex-col px-3 pt-3 pb-4 sm:block sm:px-5 sm:pt-5 sm:pb-6" : "px-5 pt-5 pb-6"}`}>
      <div className={`flex justify-between ${compactOnMobile ? "flex-1 items-start gap-1.5 sm:items-center" : "items-center"}`}>
        <p className={`text-zinc-500 ${compactOnMobile ? "text-xs leading-4 sm:text-sm sm:leading-5" : "text-sm"}`}>{label}</p>
        <Icon className={`shrink-0 text-zinc-400 ${compactOnMobile ? "size-3.5 sm:size-4" : "size-4"}`} />
      </div>
      <div className="mt-3 flex items-end justify-between gap-3"><p className={`leading-none font-semibold tabular-nums text-zinc-900 ${compactOnMobile ? "text-2xl sm:text-3xl" : "text-3xl"}`}>{value}</p>{description && <p className="pb-1 text-right text-xs text-zinc-400">{description}</p>}</div>
      {/* A plain fill bar, not a border-b — see StatCard's own comment
          in project-detail-view.tsx for why a border-b here mitered a
          visible diagonal notch into the corner instead of a straight
          edge. */}
      <div className="absolute inset-x-0 bottom-0 h-0.5 bg-zinc-900" />
    </div>
  );
}
