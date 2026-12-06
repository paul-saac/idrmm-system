"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChartGantt, Check, ChevronDown, LoaderCircle } from "lucide-react";
import { Modal, ModalFooter } from "@/components/ui/modal";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { clearScheduleBaseline, listScheduleBaselines, restoreScheduleBaseline, saveScheduleBaseline } from "@/lib/cost-estimate/baseline-actions";
import { baselineComparison, baselineComparisonTimeline, baselineComparisonZooms, baselineDay, baselineSlotName, latestBaselineSlot, type BaselineComparisonZoom, type BaselineRow, type ScheduleBaseline } from "@/lib/cost-estimate/baseline-model";

const dateLabel = (date: string | null | undefined) => date ? new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "Not scheduled";
const savedLabel = (date: string) => new Date(date).toLocaleString("en-US", { timeZone: "Asia/Manila", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
const button = "cursor-pointer rounded border border-zinc-200 bg-white px-3 py-1.5 text-sm text-zinc-700 disabled:cursor-not-allowed disabled:opacity-50";
const baselineColors = [
 "#1d4ed8", "#c2410c", "#007f68", "#c21878", "#7628bb", "#927000",
 "#d20d35", "#007fa6", "#713f12", "#467513", "#313946",
];
const tickFormat = {
 Day: new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }),
 Month: new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" }),
 Year: new Intl.DateTimeFormat("en-US", { year: "numeric", timeZone: "UTC" }),
};
function initialSelection(records: ScheduleBaseline[] = []) {
 const first = records.find(record => record.slot !== null && baselineColors[record.slot] !== undefined);
 return first ? [first.id] : [];
}

export function BaselineComparisonView({ projectId, initialBaselines, hasScheduleRows, visible, manageOpen, onManageClose, canSave, busy, controlsContainer, viewedBaseline, onViewBaseline, onBaselinesChange, onRestored }: {
 projectId: number; hasScheduleRows: boolean; visible: boolean; manageOpen: boolean; onManageClose: () => void;
 initialBaselines: Awaited<ReturnType<typeof listScheduleBaselines>>;
 canSave: boolean; busy: boolean;
 controlsContainer: HTMLElement | null;
 viewedBaseline: ScheduleBaseline | null; onViewBaseline: (baseline: ScheduleBaseline | null) => void;
 onBaselinesChange?: (records: ScheduleBaseline[]) => void;
 onRestored?: () => void;
}) {
 const [records, setRecords] = useState<ScheduleBaseline[]>(initialBaselines.baselines ?? []);
 const [loadedProject, setLoadedProject] = useState<number | null>(initialBaselines.baselines ? projectId : null);
 const [error, setError] = useState(initialBaselines.error ?? "");
 const [selected, setSelected] = useState<number[]>(() => initialSelection(initialBaselines.baselines));
 const [slot, setSlot] = useState(0);
 const [reason, setReason] = useState("");
 const [saving, setSaving] = useState(false);
 const [clearTarget, setClearTarget] = useState<ScheduleBaseline | null>(null);
 const [clearing, setClearing] = useState(false);
 const [clearError, setClearError] = useState("");
 const clearPending = useRef(false);
 const [restoreTarget, setRestoreTarget] = useState<ScheduleBaseline | null>(null);
 const [restoring, setRestoring] = useState(false);
 const [restoreError, setRestoreError] = useState("");
 const restorePending = useRef(false);
 const [zoom, setZoom] = useState<BaselineComparisonZoom>("Month");
 const timelineScroll = useRef<HTMLDivElement>(null);
 const [detail, setDetail] = useState<string | null>(null);
 const [retry, setRetry] = useState(0);
 const [menuOpen, setMenuOpen] = useState(false);
 const menuRef = useRef<HTMLDivElement>(null);
 useEffect(() => {
  if (!menuOpen) return;
  const closeOutside = (event: MouseEvent) => {
   if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
  };
  const closeOnEscape = (event: KeyboardEvent) => {
   if (event.key === "Escape") setMenuOpen(false);
  };
  document.addEventListener("mousedown", closeOutside);
  document.addEventListener("keydown", closeOnEscape);
  return () => {
   document.removeEventListener("mousedown", closeOutside);
   document.removeEventListener("keydown", closeOnEscape);
  };
 }, [menuOpen]);
 useEffect(() => {
  // The workspace preloads records with its other data; only explicit retries fetch here.
  if (!retry) return;
  let cancelled = false;
  listScheduleBaselines(projectId).then(result => {
   if (cancelled) return;
   setError(result.error ?? "");
   if (result.baselines) {
    setRecords(result.baselines); setLoadedProject(projectId);
    setSelected(previous => {
     const kept = previous.filter(id => result.baselines!.some(row => row.id === id));
     return kept.length ? kept : initialSelection(result.baselines);
    });
   }
  });
  return () => { cancelled = true; };
 }, [projectId, retry]);
 const available = loadedProject === projectId ? records : [];
 const savedSlot = latestBaselineSlot(available, slot);
 const slots = baselineColors.flatMap((color, slot) => {
  const record = latestBaselineSlot(available, slot);
  return record ? [{ record, color, name: baselineSlotName(slot) }] : [];
 });
 const chosen = slots.filter(({record}) => selected.includes(record.id));
 const comparison = visible ? baselineComparison(chosen.map(({record}) => record)) : [];
 const timeline = visible ? baselineComparisonTimeline(chosen.flatMap(({record}) => record.snapshot.rows), zoom) : null;
 const position = (day: number) => timeline ? 100 * (day - timeline.start) / timeline.days : 0;
 const item = comparison.find(entry => entry.row.key === detail);
 function toggle(id: number) {
  setSelected(previous => {
   const shown = slots.filter(({record}) => previous.includes(record.id)).map(({record}) => record.id);
   return shown.includes(id) ? shown.filter(value => value !== id) : shown.length < 2 ? [...shown,id] : shown;
  });
 }
 async function save(event: React.FormEvent) {
  event.preventDefault(); if (saving || clearing || busy || loadedProject !== projectId || error) return;
  setSaving(true); setError("");
  try {
   const result = await saveScheduleBaseline(projectId,slot,reason,savedSlot?.id ?? null);
   if (result.error) setError(result.error);
   if (result.baseline) {
    const updated = [result.baseline,...records.filter(record => record.slot !== result.baseline!.slot)];
    setRecords(updated); onBaselinesChange?.(updated); setLoadedProject(projectId);
    if (viewedBaseline?.slot === result.baseline.slot) onViewBaseline(result.baseline);
    setSelected([result.baseline.id]); setReason(""); onManageClose();
   }
  } finally { setSaving(false); }
 }
 async function clear() {
  if (!clearTarget || !canSave || busy || clearPending.current) return;
  clearPending.current = true; setClearing(true); setClearError("");
  try {
   const result = await clearScheduleBaseline(projectId, clearTarget.slot!, clearTarget.id);
   if (result.error) { setClearError(result.error); return; }
   if (!result.cleared) { setClearError("Could not clear the baseline. Please try again."); return; }
   const updated = records.filter(record => record.id !== clearTarget.id);
   setRecords(updated); onBaselinesChange?.(updated);
   setSelected(previous => previous.filter(id => id !== clearTarget.id));
   if (viewedBaseline?.id === clearTarget.id) onViewBaseline(null);
   setClearTarget(null); onManageClose();
  } catch { setClearError("Could not clear the baseline. Please try again."); }
  finally { clearPending.current = false; setClearing(false); }
 }
 async function restore() {
  if (!restoreTarget || !canSave || busy || restorePending.current) return;
  restorePending.current = true; setRestoring(true); setRestoreError("");
  try {
   const result = await restoreScheduleBaseline(projectId, restoreTarget.slot!, restoreTarget.id);
   if (result.error) { setRestoreError(result.error); return; }
   if (!result.restored) { setRestoreError("Could not restore the baseline. Please try again."); return; }
   setRestoreTarget(null); onManageClose(); onRestored?.();
  } catch { setRestoreError("Could not restore the baseline. Please try again."); }
  finally { restorePending.current = false; setRestoring(false); }
 }
 function track(row: BaselineRow | undefined, label: string, color: string, key: string) {
  const start = row?.start ? baselineDay(row.start) : NaN;
  const end = row?.end ? baselineDay(row.end) : NaN;
  const valid = !!timeline && Number.isFinite(start) && Number.isFinite(end) && end >= start;
  const description = valid ? `${dateLabel(row?.start)} to ${dateLabel(row?.end)}` : row ? "Not scheduled" : "Not in this baseline";
  return <div key={label} className="relative h-5">
   {valid ? <button type="button" onClick={() => setDetail(key)} aria-label={`${label}: ${description}`} title={`${label}: ${description}`}
    className={`absolute top-1/2 -translate-y-1/2 cursor-pointer border-0 ${row?.milestone ? "size-2 -translate-x-1/2 rotate-45" : "h-1.5 min-w-[3px]"}`}
    style={{ left: `${position(start)}%`, width: row?.milestone ? undefined : `${position(end+1)-position(start)}%`, backgroundColor: color }} />
    : <span className="sticky left-[280px] px-3 text-[11px] text-zinc-500">{label} · {description}</span>}
  </div>;
 }
 return <>
  {!visible && controlsContainer && createPortal(<>
   <div ref={menuRef} className="relative">
    <button type="button" aria-label="Show baseline" title={viewedBaseline ? `Baseline: ${viewedBaseline.name}` : "Baseline"} aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(open => !open)} className="flex size-8 cursor-pointer items-center justify-center rounded-[2px] text-zinc-700 transition hover:bg-zinc-200 hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-400">
     <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" className="size-4">
      <rect x="3" y="3" width="18" height="6" rx="0.5" />
      <rect x="3" y="15" width="13" height="6" rx="0.5" />
     </svg>
    </button>
    {menuOpen && <div role="menu" aria-label="Show baseline" className="absolute top-full left-0 z-10 mt-1.5 max-h-80 w-max min-w-80 overflow-y-auto rounded border border-zinc-200 bg-white shadow-lg [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
     {Array.from({length:11}, (_, value) => {
      const saved = latestBaselineSlot(available, value);
      const active = !!saved && viewedBaseline?.id === saved.id;
      return <button key={value} type="button" role="menuitemcheckbox" aria-checked={active} disabled={!saved} onClick={() => {
       if (!saved) return;
       setMenuOpen(false); onViewBaseline(active ? null : saved);
      }} className={`flex w-full items-center gap-2 px-3 py-2 text-left text-sm disabled:cursor-not-allowed disabled:text-zinc-400 ${active ? "bg-zinc-100 font-medium text-zinc-900" : "text-zinc-700"} ${saved ? "cursor-pointer hover:bg-zinc-100" : ""}`}>
       <span className="whitespace-nowrap">{baselineSlotName(value)}</span>
       <span className="whitespace-nowrap text-xs font-normal text-zinc-400">{saved ? `Saved ${savedLabel(saved.created_at)}` : loadedProject === projectId ? "Not saved" : ""}</span>
       {active && <Check aria-hidden="true" className="ml-auto size-3.5 shrink-0" />}
      </button>;
     })}
    </div>}
   </div>
  </>, controlsContainer)}
  {visible && <section aria-label="Baseline comparison" className="relative isolate z-0 border-x border-b border-zinc-200 bg-white">
   <div className="flex flex-wrap items-center gap-4 border-b border-zinc-200 px-4 py-3 text-xs text-zinc-600">
    <span>Read-only comparison</span>
    {slots.map(({record, name, color}) => <label key={record.id} className="flex cursor-pointer items-center gap-2"><input type="checkbox" checked={selected.includes(record.id)} disabled={!selected.includes(record.id) && chosen.length>=2} onChange={() => toggle(record.id)} className="size-3.5 accent-zinc-700" /><span>{name} <span className="text-zinc-500">· Saved {savedLabel(record.created_at)}</span></span><span aria-hidden="true" className="h-1.5 w-5 shrink-0" style={{backgroundColor:color}} /></label>)}
    <div className="ml-auto flex gap-1" role="group" aria-label="Comparison timeline zoom">{baselineComparisonZooms.map(option => <button type="button" key={option} onClick={() => {
     if (zoom === option) return;
     setZoom(option);
     if (timelineScroll.current) timelineScroll.current.scrollLeft = 0;
    }} aria-pressed={zoom===option} className={`${button} ${zoom===option ? "!bg-zinc-700 !text-white" : ""}`}>{option}</button>)}</div>
   </div>
   {!error && loadedProject!==projectId && <p role="status" className="flex items-center gap-2 p-5 text-sm text-zinc-500"><LoaderCircle className="size-4 animate-spin" />Loading baselines…</p>}
   {error && <p role="alert" className="p-4 text-sm text-red-600">{error} <button type="button" className="underline" onClick={() => setRetry(value => value+1)}>Retry</button></p>}
   {loadedProject===projectId && !slots.length && <p className="p-5 text-sm text-zinc-500">No baselines saved. Set a baseline in Gantt to start a comparison.</p>}
   {!!slots.length && !chosen.length && <p className="p-5 text-sm text-zinc-500">Select a saved baseline to display its schedule.</p>}
   {!!chosen.length && !comparison.length && <p className="p-5 text-sm text-zinc-500">The selected baselines have no saved tasks.</p>}
   {!!comparison.length && <div ref={timelineScroll} className="max-h-[65vh] overflow-auto"><div className="relative min-w-full" style={{width: (timeline?.width ?? 650)+280}}>
    <div className="sticky top-0 z-20 flex h-10 border-b border-zinc-200 bg-zinc-50 text-xs">
     <div className="sticky left-0 z-30 w-[280px] shrink-0 border-r border-zinc-200 bg-zinc-50 px-4 py-3">Task</div>
     <div className="relative min-w-0 flex-1">
      {timeline ? timeline.ticks.map(({day, next}) => <span key={day} className="absolute inset-y-0 flex items-center overflow-hidden whitespace-nowrap border-l border-zinc-200 px-2 text-zinc-500" style={{left:`${position(day)}%`,width:`${position(next)-position(day)}%`}} title={dateLabel(new Date(day*86_400_000).toISOString().slice(0,10))}>{tickFormat[zoom].format(day*86_400_000)}</span>)
       : <span className="block px-3 py-3 text-zinc-500">No saved task dates</span>}
     </div>
    </div>
    {timeline && <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-0 left-[280px]">
     {timeline.ticks.map(({day}) => <span key={day} className="absolute inset-y-0 border-l border-zinc-200" style={{left:`${position(day)}%`}} />)}
    </div>}
    {comparison.map(entry => <div key={entry.row.key} className={`flex min-h-10 border-b border-zinc-200 ${entry.row.parent ? "bg-white" : "bg-zinc-50"}`}>
     <button type="button" onClick={() => setDetail(entry.row.key)} className={`sticky left-0 z-10 w-[280px] shrink-0 cursor-pointer border-r border-zinc-200 bg-inherit py-2 pr-3 text-left text-sm ${entry.row.parent ? "pl-8" : "pl-4 font-medium"}`}>{entry.row.name}</button>
     <div className="relative min-w-0 flex-1 self-center">
      {chosen.map(({name,color}, index) => track(entry.saved[index],name,color,entry.row.key))}
     </div>
    </div>)}
   </div></div>}
  </section>}
  <Modal open={manageOpen && !clearTarget && !restoreTarget} onClose={() => !saving && !restoring && onManageClose()} title="Set baseline" icon={<ChartGantt className="size-5" />}>
   <div className="flex flex-col gap-5">
     <label className="flex flex-col gap-1.5 text-sm font-medium text-zinc-900">{canSave ? "Set baseline" : "Baseline"}
      <span className="relative block min-w-0">
      <select value={slot} onChange={event => setSlot(Number(event.target.value))} disabled={saving} className="block w-full cursor-pointer appearance-none rounded-md border border-zinc-200 bg-white py-2 pr-9 pl-3 text-sm font-normal text-zinc-800 outline-none focus:border-zinc-400 focus:ring-2 focus:ring-zinc-200 disabled:cursor-not-allowed disabled:opacity-60">
       {Array.from({length:11}, (_, value) => {
        const saved = latestBaselineSlot(available, value);
        return <option key={value} value={value}>{baselineSlotName(value)}{saved ? ` (last saved ${savedLabel(saved.created_at)})` : ""}</option>;
       })}
      </select>
      <ChevronDown aria-hidden="true" className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-zinc-400" />
      </span>
     </label>
    {canSave && <form id={`baseline-save-${projectId}`} onSubmit={save} className="flex flex-col gap-4" autoComplete="off">
     <p className="text-xs text-zinc-500">Save the current schedule for the entire project.</p>
     <label className="flex flex-col gap-1.5 text-sm font-medium text-zinc-900"><span>Notes <span className="text-red-600">*</span></span><textarea value={reason} onChange={event=>setReason(event.target.value)} disabled={saving} maxLength={1000} required autoComplete="off" className="w-full rounded-md border border-zinc-200 px-3 py-2 text-sm font-normal outline-none focus:border-zinc-400 focus:ring-2 focus:ring-zinc-200" rows={3} /></label>
     {busy && <p role="status" className="text-xs text-zinc-500">Wait for the current schedule changes to finish saving.</p>}
    </form>}
    {error && <p role="alert" className="text-sm text-red-600">{error} <button type="button" onClick={()=>setRetry(value=>value+1)} className="underline">Retry</button></p>}

   </div>
   <ModalFooter>{canSave && <div className="mr-auto flex items-center gap-2"><button type="button" disabled={!savedSlot || saving || restoring || busy || loadedProject!==projectId} onClick={() => { if (savedSlot) { setClearError(""); setClearTarget(savedSlot); } }} className="cursor-pointer rounded border border-red-200 px-3 py-2 text-sm text-red-600 transition hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50">Clear baseline</button><button type="button" disabled={!savedSlot || saving || restoring || busy || loadedProject!==projectId} onClick={() => { if (savedSlot) { setRestoreError(""); setRestoreTarget(savedSlot); } }} className="cursor-pointer rounded border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-700 transition hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-50">Restore to live schedule</button></div>}<button type="button" onClick={onManageClose} disabled={saving || restoring} className="cursor-pointer rounded border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-900 transition hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-60">Cancel</button>{canSave && <button type="submit" form={`baseline-save-${projectId}`} disabled={saving||restoring||busy||loadedProject!==projectId||!!error||!reason.trim()||!hasScheduleRows} className="flex cursor-pointer items-center gap-2 rounded bg-zinc-900 px-4 py-2 text-sm font-semibold text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-60">{saving?<LoaderCircle className="size-4 animate-spin" />:<Check className="size-4" />} {saving?"Saving…":"Save baseline"}</button>}</ModalFooter>
  </Modal>
  <ConfirmDialog open={!!restoreTarget} title={`Restore ${restoreTarget ? baselineSlotName(restoreTarget.slot!) : "baseline"} to live schedule?`}
   message={`This restores the saved dates and dependencies from ${restoreTarget ? baselineSlotName(restoreTarget.slot!) : "this baseline"} back onto the live project schedule. All saved baselines and progress logs are kept, and you can undo this action in the Gantt toolbar.`}
   confirmLabel="Restore baseline" pendingLabel="Restoring..." pending={restoring} error={restoreError}
   onConfirm={restore} onCancel={() => { if (!restorePending.current) { setRestoreTarget(null); setRestoreError(""); } }} />
  <ConfirmDialog open={!!clearTarget} title={`Clear ${clearTarget ? baselineSlotName(clearTarget.slot!) : "baseline"}?`}
   message={`This clears the saved schedule in ${clearTarget ? baselineSlotName(clearTarget.slot!) : "this slot"} for the entire project. Other baseline slots, current task dates and actual logs are kept.${clearTarget?.slot === 0 ? " Delay assessment and completion forecasts will be unavailable until Baseline 0 is saved again." : ""}`}
   confirmLabel="Clear baseline" pendingLabel="Clearing..." pending={clearing} error={clearError}
   onConfirm={clear} onCancel={() => { if (!clearPending.current) { setClearTarget(null); setClearError(""); } }} />
  <Modal open={!!item} onClose={()=>setDetail(null)} title={item?.row.name??"Schedule comparison"} icon={<ChartGantt className="size-4" />}>
   {item && <div className="overflow-x-auto text-sm"><table className="w-full text-left">
    <thead className="bg-zinc-50 text-xs text-zinc-500"><tr><th className="p-3">Baseline</th><th className="p-3">Start</th><th className="p-3">Completion</th>{chosen.length > 1 && <th className="p-3">Finish vs. {chosen[0].name}</th>}</tr></thead>
    <tbody>{chosen.map(({name}, index) => {
     const row = item.saved[index];
     const reference = item.saved[0]?.end;
     const delta = index > 0 && row?.end && reference ? baselineDay(row.end)-baselineDay(reference) : NaN;
     const variance = !Number.isFinite(delta) ? "—" : delta === 0 ? "Same date"
      : `${Math.abs(delta)} calendar ${Math.abs(delta) === 1 ? "day" : "days"} ${delta > 0 ? "later" : "earlier"}`;
     return <tr key={name} className="border-b border-zinc-200"><td className="p-3">{name}</td>
      {row ? <><td className="p-3">{dateLabel(row.start)}</td><td className="p-3">{dateLabel(row.end)}</td></>
       : <td colSpan={2} className="p-3 text-zinc-500">Not in this baseline</td>}
      {chosen.length > 1 && <td className="p-3">{variance}</td>}
     </tr>;
    })}</tbody>
   </table></div>}
  </Modal>
 </>;
}
