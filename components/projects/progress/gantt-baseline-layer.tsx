"use client";

import { useMemo } from "react";
import type { ScheduleBaseline } from "@/lib/cost-estimate/baseline-model";
import type { CalendarLayerGeometry } from "./gantt-non-working-layer";
import { baselineOverlayGeometry } from "./gantt-baseline-overlay";

/** Passive saved-plan bars beneath the current schedule, on the same SVG/grid. */
export function GanttBaselineLayer({ baseline, rows, rowHeight, dates, columnWidth, header }:
  CalendarLayerGeometry & { baseline: ScheduleBaseline | null; rows: readonly { id: string }[]; rowHeight: number }) {
  const bars = useMemo(() => header ? [] : baselineOverlayGeometry(baseline, rows, dates, columnWidth, rowHeight),
    [header, baseline, rows, dates, columnWidth, rowHeight]);
  if (!bars.length) return null;
  const height = rowHeight * 0.3;
  return <g className="gantt-baseline-overlay" pointerEvents="none" fill="#a1a1aa" stroke="#a1a1aa">
    {bars.map(bar => <g key={bar.id} data-baseline-row-id={bar.id}
      aria-label={`${baseline!.name}: ${bar.name}, ${bar.start} to ${bar.end}`}>
      {bar.milestone ? <path d={`M ${bar.x1} ${bar.y} l ${height / 2} ${height / 2} -${height / 2} ${height / 2} -${height / 2} -${height / 2} Z`} stroke="none" />
        : bar.summary ? <path d={`M ${bar.x1} ${bar.y} H ${bar.x2} V ${bar.y + height * 0.75} L ${bar.x2 - Math.min(7.5, (bar.x2 - bar.x1) / 2)} ${bar.y + height / 2} H ${bar.x1 + Math.min(7.5, (bar.x2 - bar.x1) / 2)} L ${bar.x1} ${bar.y + height * 0.75} Z`} stroke="none" />
          : <rect x={bar.x1} y={bar.y} width={Math.max(1, bar.x2 - bar.x1)} height={height} rx="1" ry="1" stroke="none" />}
    </g>)}
  </g>;
}
