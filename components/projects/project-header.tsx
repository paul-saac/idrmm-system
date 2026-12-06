"use client";

import { useMemo, useState, type ReactNode } from "react";
import { Archive, Building2, ChevronDown, Info, MapPin, TriangleAlert } from "lucide-react";
import { EditIcon } from "@/components/icons/edit-icon";
import type { CostCategory } from "@/lib/cost-estimate/data";
import type { ProjectRow } from "@/lib/projects/data";
import { projectStatusBadgeClasses, projectStatusLabel } from "@/lib/projects/status";
import type { Worker, WorkerAssignment } from "@/lib/workers/data";
import type { TaskProgressToday } from "@/lib/task-progress/data";
import { assessProjectSchedule } from "@/lib/projects/schedule-assessment";
import { baselineSlotName, latestBaselineSlot, matchingScheduleBaseline, type ScheduleBaseline } from "@/lib/cost-estimate/baseline-model";
import { scheduleContext } from "@/lib/cost-estimate/linked-schedules";
import { manilaToday } from "@/components/admin/dashboard/calendar-model";
import { Modal } from "@/components/ui/modal";
import { OfflineProjectControl } from "@/components/offline/offline-project-control";
import { ProjectWeather } from "@/components/projects/project-weather";
import { calculateEarnedValue } from "@/lib/projects/earned-value";
import { criticalTaskLateDeliveries, taskMaterialShortages } from "@/lib/materials/task-availability";
import { receiptDelayLabel, type MaterialStockItem } from "@/lib/materials/purchases-model";
import { calculateCriticalPath } from "@/lib/cost-estimate/critical-path";
import { CompletionSimulation } from "@/components/projects/completion-simulation";

function toDate(iso: string) {
  return new Date(`${iso}T00:00:00`);
}

/** "Oct 16" — the app's own short date. */
function shortDate(iso: string) {
  return toDate(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** One figure in the stats strip — a small caps label, then the figure. */
function Stat({ label, value, description, descriptionClassName, onClick }: { label: string; value: ReactNode; description?: ReactNode; descriptionClassName?: string; onClick?: () => void }) {
  const content = <>
      <span className="text-xs font-medium tracking-wider text-zinc-500 uppercase">{label}</span>
      <span className="mt-1.5 flex min-w-0 flex-wrap items-center gap-2 text-lg leading-7 font-semibold text-zinc-900">
        {value}
      </span>
      {description && <span className={`mt-1 text-xs leading-relaxed ${descriptionClassName ?? "text-zinc-500"}`}>{description}</span>}
    </>;
  const layout = "flex min-w-0 flex-col justify-center px-4 py-4 sm:px-6 xl:px-8";
  return onClick
    ? <button type="button" onClick={onClick} aria-haspopup="dialog" className={`${layout} cursor-pointer text-left transition-colors hover:bg-zinc-300/30 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-zinc-500`}>{content}</button>
    : <div className={layout}>{content}</div>;
}

function Person({ role, name }: { role: string; name: string | null }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span className="text-zinc-400">{role}</span>
      <span className="truncate font-medium text-zinc-100">{name ?? "—"}</span>
    </span>
  );
}

/**
 * The project's own header, over its tabs: what it is and where, who runs
 * it and who's on its crew, then a strip of four figures — overall
 * progress, the official schedule, delay risk, and forecast completion.
 */
export function ProjectHeader({
  project,
  categories,
  taskRecords,
  categoryRecords,
  materialStocks,
  baselines = [],
  canRunCompletionSimulation = false,
  savingProject = false,
  proposalDraftMode = false,
  onEdit,
  onArchive,
}: {
  project: ProjectRow;
  categories: CostCategory[];
  workers: Worker[];
  workerAssignments: WorkerAssignment[];
  taskRecords: Record<number, TaskProgressToday>;
  categoryRecords: Record<number, TaskProgressToday>;
  materialStocks?: MaterialStockItem[];
  baselines?: ScheduleBaseline[];
  canRunCompletionSimulation?: boolean;
  savingProject?: boolean;
  proposalDraftMode?: boolean;
  /** Admins' Edit project — left out where the project's read-only. */
  onEdit?: () => void;
  /** Admins' Archive/Unarchive project — available for completed or archived projects. */
  onArchive?: () => void;
}) {
  const today = manilaToday();
  const [assessmentOpen, setAssessmentOpen] = useState(false);
  const [performanceOpen, setPerformanceOpen] = useState(false);
  const [forecastOpen, setForecastOpen] = useState(false);
  const [expandedMaterials, setExpandedMaterials] = useState<Record<string, boolean>>({});
  const baseline = useMemo(() => latestBaselineSlot(baselines, 0), [baselines]);
  const matchingBaseline = useMemo(() => matchingScheduleBaseline(
    scheduleContext(categories, project.workingDays, project.holidays), baselines),
    [categories, project.workingDays, project.holidays, baselines]);
  // EVM always uses Baseline 0, independently of the viewed Gantt overlay.
  const evm = useMemo(() => calculateEarnedValue(baseline, Object.fromEntries(categories.flatMap(category =>
    (category.tasks.length ? category.tasks : [category]).map(row => {
      const records = category.tasks.length ? taskRecords : categoryRecords;
      const record = records[row.id];
      return [`${category.tasks.length ? "task" : "category"}:${row.id}`, {
        quantity: record?.cumulativeQuantityCompleted ?? 0, unit: row.unit, loggedDates: record?.loggedDates ?? [],
      }];
    }))), today), [baseline, categories, taskRecords, categoryRecords, today]);
  const evmMoney = (value: number | null) => value === null ? "—" : value.toLocaleString("en-PH", { style: "currency", currency: "PHP", maximumFractionDigits: 2 });
  const shortages = useMemo(() => materialStocks ? taskMaterialShortages(categories, materialStocks, taskRecords, categoryRecords, today) : null,
    [materialStocks, categories, taskRecords, categoryRecords, today]);
  const materialCpm = useMemo(() => calculateCriticalPath(scheduleContext(categories, project.workingDays, project.holidays)),
    [categories, project.workingDays, project.holidays]);
  const criticalLateDeliveries = useMemo(() => materialStocks && !materialCpm.error
    ? criticalTaskLateDeliveries(categories, materialStocks, materialCpm.criticalKeys) : [],
    [categories, materialStocks, materialCpm]);
  const materialNumber = (value: number) => value.toLocaleString("en-PH", { maximumFractionDigits: 3 });
  const forecastInput = useMemo(() => ({ project, categories, taskRecords, categoryRecords, today, baseline }),
    [project, categories, taskRecords, categoryRecords, today, baseline]);
  const assessment = useMemo(() => assessProjectSchedule(forecastInput), [forecastInput]);
  const riskLabels = { low: "Low", medium: "Medium", high: "High", unassessed: "Not assessed", completed: "Completed" };
  const riskStyles = { low: "text-emerald-700", medium: "text-amber-700", high: "text-red-600", unassessed: "text-zinc-500", completed: "text-emerald-700" };
  const delta = assessment.differenceDays;
  const scheduleReference = matchingBaseline ? `${baselineSlotName(matchingBaseline.slot!)} schedule` : baseline ? "revised schedule" : "current schedule";
  const cardScheduleReference = matchingBaseline ? <><span className="font-semibold">{baselineSlotName(matchingBaseline.slot!)}</span> schedule</> : scheduleReference;
  const forecastNote = delta === null ? assessment.reason : delta > 0 ? `${delta} calendar days behind ${scheduleReference}`
    : delta < 0 ? `${-delta} calendar days ahead of ${scheduleReference}` : `Within the ${scheduleReference}`;
  const fullDate = (date: string) => toDate(date).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

  // Every task's weight × its percent complete (a task-less phase counts
  // as its own task) — the same rollup as the Gantt chart's toolbar.
  let progress = 0;
  for (const category of categories) {
    for (const row of category.tasks.length ? category.tasks : [category]) progress += row.weight * row.percentComplete / 100;
  }
  progress = Math.min(100, progress);

  const scheduleStart = categories.flatMap(category => category.tasks.length
    ? category.tasks.map(task => task.plannedStartDate) : [category.plannedStartDate])
    .filter((date): date is string => !!date).sort()[0];
  const scheduleFinish = categories.flatMap(category => category.tasks.length
    ? category.tasks.map(task => task.plannedEndDate) : [category.plannedEndDate])
    .filter((date): date is string => !!date).sort().at(-1);

  const delayedWork = categories.flatMap(category => (category.tasks.length ? category.tasks : [category])
    .map(row => ({ key: `${category.tasks.length ? "task" : "category"}:${row.id}`, name: row.name })))
    .flatMap(row => {
      const float = assessment.taskFloat[row.key];
      return float?.delayed ? [{ ...row, ...float }] : [];
    });
  const assessed = assessment.risk === "low" || assessment.risk === "medium" || assessment.risk === "high";
  const forecastNames = new Map(assessment.forecastActivities.map(row => [row.key, row.name]));
  const forecastEndpoints = assessment.forecastActivities.filter(row => row.finishesProject);

  return (
    <div data-project-header className="bg-zinc-900 pt-4">
      <div className="mx-4 flex flex-wrap items-start justify-between gap-4 sm:mx-8">
        <div className="flex min-w-0 items-center gap-3.5">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-zinc-800 text-zinc-200">
            <Building2 aria-hidden className="size-5" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="text-2xl font-semibold text-zinc-100">{project.name}</h1>
              <span
                className={`inline-flex h-6 shrink-0 items-center justify-center rounded-xs px-2.5 text-center text-xs leading-none font-medium whitespace-nowrap ${projectStatusBadgeClasses(project.status)}`}
              >
                {projectStatusLabel(project.status)}
              </span>
            </div>
            {project.location && (
              <p className="mt-0.5 flex items-center gap-1.5 text-sm text-zinc-400">
                <MapPin aria-hidden className="size-4 shrink-0 text-zinc-400" />
                {project.location}
              </p>
            )}
          </div>
        </div>
        <div className="flex min-w-0 flex-wrap items-start gap-2">
          {onArchive && (
            <button
              type="button"
              onClick={onArchive}
              className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded border border-zinc-600 bg-zinc-800 px-3 py-1.5 text-sm font-medium text-zinc-100 transition hover:bg-zinc-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-400"
            >
              <Archive className="size-4" />
              {project.archivedAt ? "Unarchive project" : "Archive project"}
            </button>
          )}
          <div data-project-primary-actions className="flex min-w-0 items-start gap-1 sm:gap-2">
          {!project.archivedAt && <OfflineProjectControl projectId={project.id} />}
          {onEdit && (
            <button
              type="button"
              onClick={onEdit}
              className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded border border-zinc-600 bg-zinc-800 px-3 py-1.5 text-sm font-medium text-zinc-100 transition hover:bg-zinc-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-400"
            >
              <EditIcon className="size-4" />
              Edit project
            </button>
          )}
          </div>
        </div>
      </div>

      <div className="mx-4 mt-3 hidden flex-wrap items-center justify-between gap-x-6 gap-y-2 text-sm sm:mx-8 sm:flex">
        <div className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-1.5">
          <Person role="Project manager" name={project.projectManagerName} />
          <span aria-hidden className="h-4 w-px bg-zinc-600" />
          <Person role="Foreman" name={project.foremanName} />
        </div>

      </div>

      <div data-project-stats className="mt-3.5 grid grid-cols-1 divide-zinc-400 border-y border-zinc-400 bg-zinc-200 sm:grid-cols-2 sm:divide-y lg:grid-cols-5 lg:divide-x lg:divide-y-0">
        <Stat
          label="Overall progress"
          value={<span className="whitespace-nowrap tabular-nums">{progress.toFixed(2)}%</span>}
        />
        <ProjectWeather projectId={project.id} cityId={project.locationCityId} savingProject={savingProject} />
        <Stat
          label="Project schedule"
          onClick={() => setPerformanceOpen(true)}
          descriptionClassName={proposalDraftMode ? "font-medium text-amber-700" : undefined}
          description={<>
            {matchingBaseline && scheduleFinish
              ? <><span className="font-semibold">{baselineSlotName(matchingBaseline.slot!)}</span> Target End Date: {fullDate(scheduleFinish)}</>
              : baseline ? "Revised schedule (not saved as a baseline)" : "Baseline not set"}
            {project.targetEndDate && <><br />Management target: {fullDate(project.targetEndDate)}</>}
          </>}
          value={
            scheduleStart && scheduleFinish ? (
              <span className="truncate">
                {shortDate(scheduleStart)} – {shortDate(scheduleFinish)}
              </span>
            ) : (
              <span className="text-zinc-500">Not scheduled</span>
            )
          }
        />
        <Stat label="Delay risk"
          onClick={() => setAssessmentOpen(true)}
          descriptionClassName={proposalDraftMode ? "font-medium text-amber-700" : undefined}
          value={<span className={`flex items-center gap-2 ${riskStyles[assessment.risk]}`}>
            {riskLabels[assessment.risk]}<Info aria-hidden className="size-3.5 text-zinc-400" />
          </span>}
          description={assessed
            ? <>{assessment.delayedTasks} {assessment.delayedTasks === 1 ? "task" : "tasks"} behind {cardScheduleReference}</>
            : !baseline ? "Baseline not set" : assessment.reason}
        />
        <Stat label="Forecast completion"
          onClick={() => setForecastOpen(true)}
          descriptionClassName={proposalDraftMode ? "font-medium text-amber-700" : undefined}
          value={<span className="flex items-center gap-2">
            {assessment.forecastDate ? fullDate(assessment.forecastDate) : <span className="text-zinc-500">Not available yet</span>}
            <Info aria-hidden className="size-3.5 text-zinc-400" />
          </span>}
          description={<>
            <span className={!proposalDraftMode && delta !== null && delta > 0 ? "text-red-600" : undefined}>{assessment.forecastDate ? delta === null ? assessment.reason : <>{delta > 0 ? `${delta} calendar days behind ` : delta < 0 ? `${-delta} calendar days ahead of ` : "Within the "}{cardScheduleReference}</> : !baseline ? "Baseline not set" : assessment.reason}</span>
            {baseline && project.targetEndDate && <><br />Target: {fullDate(project.targetEndDate)}{assessment.targetDifferenceDays !== null && ` · ${assessment.targetDifferenceDays > 0 ? `${assessment.targetDifferenceDays} days beyond target` : assessment.targetDifferenceDays < 0 ? `${-assessment.targetDifferenceDays} days before target` : "Within target"}`}</>}
          </>}
        />
      </div>
      <Modal open={performanceOpen} onClose={() => setPerformanceOpen(false)} title="Project schedule performance">
        <div className="text-sm text-zinc-700">
          <section className="-mx-6 -mt-5 border-b border-zinc-200">
            <h3 className="border-b border-zinc-200 bg-zinc-50 px-6 py-3 font-semibold text-zinc-900">Schedule performance</h3>
            <p className="px-6 pt-3 text-xs text-zinc-500">Reference: Baseline 0 · As of {fullDate(today)}</p>
            {evm.reason ? <p className="px-6 py-4">{evm.reason}</p> : <>
              <dl className="grid grid-cols-2 gap-4 px-6 py-4">
                {[["Planned Value (PV)", evmMoney(evm.pv)], ["Earned Value (EV)", evmMoney(evm.ev)], ["Schedule Variance (SV)", evmMoney(evm.sv)], ["Schedule Performance Index (SPI)", evm.spi === null ? "—" : evm.spi.toFixed(2)]].map(([label, value]) => <div key={label}><dt className="text-xs text-zinc-500">{label}</dt><dd className="mt-1 font-semibold tabular-nums">{value}</dd></div>)}
              </dl>
              <p className="px-6 pb-4 text-xs text-zinc-500">{evm.spi === null ? "SPI is unavailable until planned work value is greater than zero." : `Completed work represents ${(evm.spi * 100).toFixed(1)}% of the planned value expected by this date.`} SV measures planned work value, not money lost or days late. CPM and forecasting assess the effect on completion dates.</p>
            </>}
          </section>
        </div>
      </Modal>
      <Modal open={assessmentOpen} onClose={() => setAssessmentOpen(false)} title="Project schedule assessment">
        <div className="space-y-5 text-sm text-zinc-700">

          <div>
            <h3 className={`font-semibold ${riskStyles[assessment.risk]}`}>
              {assessed ? `Why the project is at ${riskLabels[assessment.risk]} risk` : riskLabels[assessment.risk]}
            </h3>
            {assessed && <p className="mt-3">{assessment.reason}</p>}
            {assessed && assessment.forecastDate && assessment.referenceDate ? (
              <ul className="mt-3 list-disc space-y-2 pl-5">
                <li>Forecast completion: <strong>{fullDate(assessment.forecastDate)}</strong>. Scheduled completion: <strong>{fullDate(assessment.referenceDate)}</strong>.
                  {delta !== null && delta > 0 ? ` The forecast is ${delta} calendar ${delta === 1 ? "day" : "days"} later.` : " The forecast fits the schedule."}
                </li>
                <li>{assessment.risk === "low"
                  ? delayedWork.length ? "Delayed tasks still have available float, so their delays can be absorbed without moving project completion." : "No unfinished tasks are currently delayed."
                  : assessment.risk === "medium"
                    ? "Delayed tasks are critical or have no remaining float. Completion still fits the schedule, but further delay could move it."
                    : "The dependency-based forecast extends beyond scheduled completion; available allowance cannot absorb the delay."}</li>
              </ul>
            ) : <p className="mt-3">{!baseline ? "Baseline not set" : assessment.reason}</p>}
          </div>
          {assessed && delayedWork.length > 0 && (
            <section className="-mx-6 border-t border-zinc-200">
              <h3 className="px-6 py-3 font-semibold text-zinc-900">Delayed task breakdown</h3>
              <table className="w-full table-fixed text-left text-xs">
                <thead className="border-y border-zinc-200 bg-zinc-50 text-zinc-500">
                  <tr><th className="w-1/2 px-6 py-2 font-normal">Task</th><th className="w-1/4 px-3 py-2 font-normal">Total Float</th><th className="w-1/4 px-3 py-2 font-normal">Forecast Remaining Float</th></tr>
                </thead>
                <tbody className="divide-y divide-zinc-200">
                  {delayedWork.map(row => (
                    <tr key={row.key}>
                      <td className="break-words px-6 py-3">{row.name}</td>
                      <td className="px-3 py-3">{row.totalWorkingDays} working {Math.abs(row.totalWorkingDays) === 1 ? "day" : "days"}</td>
                      <td className="px-3 py-3">{row.remainingWorkingDays} working {Math.abs(row.remainingWorkingDays) === 1 ? "day" : "days"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
          <section className="-mx-6 border-y border-zinc-200">
            <h3 className="border-b border-zinc-200 bg-zinc-50 px-6 py-3 font-semibold text-zinc-900">Material availability</h3>
            {shortages === null ? <p className="px-6 py-4 text-zinc-500">Material stock data is not available.</p>
              : shortages.length === 0 ? <p className="px-6 py-4 text-zinc-500">No shortages identified in the recorded remaining material requirements.</p>
              : <>
                <p className="px-6 py-3 text-xs text-zinc-500">Available stock is shared between the tasks below. Quantities cover all remaining planned work, not just today&apos;s needs.</p>
                {materialCpm.error && <p className="px-6 pb-3 text-xs text-amber-700">Critical-path status unavailable: {materialCpm.error}</p>}
                {shortages.map(material => <div key={material.key} className="mx-6 mb-3 border border-zinc-200">
                  <div className="bg-zinc-50 px-6 py-3">
                    <button type="button" aria-expanded={!!expandedMaterials[material.key]}
                      onClick={() => setExpandedMaterials(current => ({ ...current, [material.key]: !current[material.key] }))}
                      className="flex w-full cursor-pointer items-center justify-between gap-3 text-left font-medium text-zinc-900">
                      {material.name}<ChevronDown aria-hidden="true" className={`size-4 shrink-0 text-zinc-500 transition-transform duration-150 motion-reduce:transition-none ${expandedMaterials[material.key] ? "rotate-180" : ""}`} />
                    </button>
                    <dl className="mt-2 grid grid-cols-3 gap-3 text-xs">
                      <div><dt className="text-zinc-500">Total still needed</dt><dd className="mt-1">{materialNumber(material.required)} {material.unit}</dd></div>
                      <div><dt className="text-zinc-500">Available project stock</dt><dd className="mt-1">{materialNumber(material.stock)} {material.unit}</dd></div>
                      <div><dt className="text-zinc-500">Additional quantity needed</dt><dd className="mt-1 font-medium text-red-600">{materialNumber(material.shortage)} {material.unit}</dd></div>
                    </dl>
                    {material.affectedTaskKeys.length > 0 && <div className="mt-3 border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                      <p className="flex items-end gap-2 text-[13px] font-medium leading-4">
                        <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
                        <span>Potential material delay</span>
                      </p>
                      <p className="mt-1.5">Recorded stock is too low for work already due to start. These deliveries are late.</p>
                      <ul className="mt-1 space-y-1">{material.overdueReceipts.map(receipt => <li key={receipt.purchaseId}>{receipt.supplier} · Expected {fullDate(receipt.expectedDate)} · {materialNumber(receipt.quantity)} {material.unit} still to receive</li>)}</ul>
                    </div>}
                  </div>
                  <div aria-hidden={!expandedMaterials[material.key]} className={`grid transition-[grid-template-rows,opacity] duration-150 ease-out motion-reduce:transition-none ${expandedMaterials[material.key] ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}>
                    <div className="min-h-0 overflow-hidden">
                  <table className="w-full table-fixed bg-zinc-100 text-left text-xs">
                    <thead className="border-y border-zinc-300 bg-zinc-100 text-zinc-600"><tr><th className="w-[45%] px-6 py-2 font-normal">Task</th><th className="w-[30%] px-3 py-2 font-normal">Task requirement</th><th className="w-1/4 px-3 py-2 font-normal">Critical path</th></tr></thead>
                    <tbody className="divide-y divide-zinc-300">{material.tasks.map(task => <tr key={task.key}>
                      <td className="break-words px-6 py-3">{task.name}<span className="mt-1 block text-zinc-500">{task.start && task.end ? `${fullDate(task.start)} – ${fullDate(task.end)}` : "Not scheduled"}</span></td>
                      <td className="px-3 py-3">{materialNumber(task.required)} {material.unit}</td>
                      <td className="px-3 py-3">{materialCpm.error ? "Not assessed" : materialCpm.criticalKeys.includes(task.key) ? <span className="text-red-600">Critical</span> : "Non-critical"}</td>
                    </tr>)}</tbody>
                  </table>
                    </div>
                  </div>
                </div>)}
              </>}
          </section>
          {criticalLateDeliveries.length > 0 && <section className="-mx-6 border-y border-zinc-200">
            <h3 className="flex items-center gap-2 border-b border-amber-200 bg-amber-50 px-6 py-3 font-semibold text-amber-900">
              <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
              Late deliveries linked to critical-path work
            </h3>
            <p className="px-6 py-3 text-xs text-zinc-500">Review whether the late deliveries held up any of the listed tasks.</p>
            <div className="divide-y divide-zinc-200 border-t border-zinc-200">
              {criticalLateDeliveries.map(material => <div key={material.key} className="px-6 py-3">
                <h4 className="font-medium text-zinc-900">{material.name}</h4>
                <p className="mt-1 text-xs text-zinc-600">Critical {material.tasks.length === 1 ? "task" : "tasks"} · {material.tasks.map(task => task.name).join(", ")}</p>
                <ul className="mt-2 space-y-2 text-xs">
                  {material.receipts.map(receipt => <li key={`${receipt.purchaseId}:${receipt.receiptId}`}>
                    <p className="font-medium text-amber-800">{materialNumber(receipt.quantity)} {material.unit} received {receiptDelayLabel(receipt.daysLate)}</p>
                    <p className="mt-0.5 text-zinc-500">{receipt.supplier && `${receipt.supplier} · `}Expected {fullDate(receipt.expectedDate)} · Received {fullDate(receipt.receivedDate)}</p>
                  </li>)}
                </ul>
              </div>)}
            </div>
          </section>}
        </div>
      </Modal>
      <Modal open={forecastOpen} onClose={() => setForecastOpen(false)} title="Forecast completion">
        <div className="space-y-5 text-sm text-zinc-700">
          <div>
            {assessment.forecastDate ? <>
              <p className="text-lg font-semibold text-zinc-900">{fullDate(assessment.forecastDate)}</p>
              <p className="mt-1">{forecastNote}</p>
              {forecastEndpoints.length > 0 && <p className="mt-3">
                {forecastEndpoints.length === 1 ? "Completion is controlled by " : "Parallel paths control completion, ending at "}
                <strong>{forecastEndpoints.map(row => row.name).join(", ")}</strong>.
                {" "}The latest projected finish determines project completion; parallel delays are not added together.
              </p>}
              {assessment.risk === "completed" && <p className="mt-3">All tasks are complete based on saved progress. No remaining activities to forecast.</p>}
              {assessed && forecastEndpoints.length === 0 && <p className="mt-3">The latest recorded completion is later than the projected finish of all remaining work.</p>}
            </> : <p>{!baseline ? "Baseline not set" : assessment.reason}</p>}
          </div>
          {assessment.forecastActivities.length > 0 && <section className="-mx-6 border-t border-zinc-200">
            <h3 className="px-6 py-3 font-semibold text-zinc-900">Activities controlling completion</h3>
            <table className="w-full table-fixed text-left text-xs">
              <thead className="border-y border-zinc-200 bg-zinc-50 text-zinc-500">
                <tr><th className="w-2/3 px-6 py-2 font-normal">Activity</th><th className="w-1/3 px-3 py-2 font-normal">Forecast completion</th></tr>
              </thead>
              <tbody className="divide-y divide-zinc-200">
                {assessment.forecastActivities.map(row => <tr key={row.key}>
                  <td className="break-words px-6 py-3">
                    <span className="font-medium text-zinc-900">{row.name}</span>
                    {row.predecessorKeys.length > 0 && <p className="mt-1 text-zinc-500">Waits for: {row.predecessorKeys.map(key => forecastNames.get(key)).join(", ")}</p>}
                  </td>
                  <td className="px-3 py-3">{fullDate(row.forecastDate)}</td>
                </tr>)}
              </tbody>
            </table>
            <p className="px-6 pt-3 text-xs leading-relaxed text-zinc-500">Recorded pace, task dependencies and the working calendar determine these dates. This forecast does not change the planned schedule or its CPM critical path.</p>
          </section>}
          {canRunCompletionSimulation && <CompletionSimulation input={forecastInput} formatDate={fullDate} />}
        </div>
      </Modal>
    </div>
  );
}
