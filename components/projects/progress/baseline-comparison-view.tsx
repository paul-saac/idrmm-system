"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChartGantt, Check, ChevronDown, LoaderCircle } from "lucide-react";
import { Modal, ModalFooter } from "@/components/ui/modal";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { clearScheduleBaseline, listScheduleBaselines, saveScheduleBaseline } from "@/lib/cost-estimate/baseline-actions";
import { baselineComparison, baselineDay, baselineRows, baselineSlotName, latestBaselineSlot, type BaselineRow, type ScheduleBaseline } from "@/lib/cost-estimate/baseline-model";
import { ganttBarColors } from "./gantt-bar-colors";

const dateLabel = (date: string | null | undefined) => date ? new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "Not scheduled";
const savedLabel = (date: string) => new Date(date).toLocaleString("en-US", { timeZone: "Asia/Manila", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
const button = "cursor-pointer rounded border border-zinc-200 bg-white px-3 py-1.5 text-sm text-zinc-700 disabled:cursor-not-allowed disabled:opacity-50";
const colors = ["#71717a", "#a78bba"];

export function BaselineComparisonView({ projectId, initialBaselines, currentRows, visible, manageOpen, onManageClose, canSave, busy, controlsContainer, viewedBaseline, onViewBaseline, onBaselinesChange }: {
 projectId: number; currentRows: BaselineRow[]; visible: boolean; manageOpen: boolean; onManageClose: () => void;
 initialBaselines: Awaited<ReturnType<typeof listScheduleBaselines>>;
 canSave: boolean; busy: boolean; onCompare: () => void;
 controlsContainer: HTMLElement | null;
 viewedBaseline: ScheduleBaseline | null; onViewBaseline: (baseline: ScheduleBaseline | null) => void;
 onBaselinesChange?: (records: ScheduleBaseline[]) => void;
}) {
 const [records, setRecords] = useState<ScheduleBaseline[]>(initialBaselines.baselines ?? []);
 const [loadedProject, setLoadedProject] = useState<number | null>(initialBaselines.baselines ? projectId : null);
 const [error, setError] = useState(initialBaselines.error ?? "");
 const [selected, setSelected] = useState<number[]>(() => initialBaselines.baselines?.slice(0,1).map(row => row.id) ?? []);
 const [slot, setSlot] = useState(0);
 const [reason, setReason] = useState("");
 const [saving, setSaving] = useState(false);
 const [clearTarget, setClearTarget] = useState<ScheduleBaseline | null>(null);
 const [clearing, setClearing] = useState(false);
 const [clearError, setClearError] = useState("");
 const clearPending = useRef(false);
 const [scale, setScale] = useState(12);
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
     return kept.length ? kept : result.baselines!.slice(0,1).map(row => row.id);
    });
   }
  });
  return () => { cancelled = true; };
 }, [projectId, retry]);
 const available = loadedProject === projectId ? records : [];
 const savedSlot = latestBaselineSlot(available, slot);
 const chosen = available.filter(row => selected.includes(row.id));
 const current = useMemo(() => baselineRows(currentRows), [currentRows]);
 const comparison = visible ? baselineComparison(current, chosen) : [];
 const dates = [current, ...chosen.map(record => record.snapshot.rows)].flat().flatMap(row => [row.start,row.end]).filter((value): value is string => !!value && Number.isFinite(baselineDay(value)));
 const start = dates.length ? Math.min(...dates.map(baselineDay))-2 : baselineDay("2026-01-01");
 const finish = dates.length ? Math.max(...dates.map(baselineDay))+3 : start+30;
 const days = Math.max(1,finish-start+1), width = Math.min(60000,Math.max(650,days*scale));
 const pixel = width/days;
 const ticks = Array.from({ length: Math.ceil(days / Math.max(1,Math.ceil(85/pixel))) }, (_,index) => start+index*Math.max(1,Math.ceil(85/pixel)));
 const item = comparison.find(entry => entry.row.key === detail);
 function toggle(id: number) {
  setSelected(previous => previous.includes(id) ? previous.filter(value => value !== id) : previous.length < 2 ? [...previous,id] : previous);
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
 function track(row: BaselineRow | undefined, label: string, color: string, key: string) {
  const valid = row?.start && row.end && Number.isFinite(baselineDay(row.start)) && Number.isFinite(baselineDay(row.end));
  return <div key={label+color} className="relative h-6" aria-label={`${label}: ${row ? `${dateLabel(row.start)} to ${dateLabel(row.end)}` : "Not in this baseline"}`}>
   {valid ? <button type="button" onClick={() => setDetail(key)} title={`${label}: ${dateLabel(row.start)} – ${dateLabel(row.end)}`}
    className={`absolute top-2 cursor-pointer border-0 ${row!.milestone ? "size-2 rotate-45" : "h-1.5"}`}
    style={{ left: (baselineDay(row!.start!)-start)*pixel, width: row!.milestone ? undefined : Math.max(3,(baselineDay(row!.end!)-baselineDay(row!.start!)+1)*pixel), backgroundColor: color }} />
    : <span className="sticky left-80 px-3 text-[11px] text-zinc-400">{row ? "Not scheduled" : label === "Current schedule" ? "Removed from current schedule" : "Not in this baseline"}</span>}
  </div>;
 }
 return <>
  {controlsContainer && createPortal(<>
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
    <span>Read-only comparison</span><span className="flex items-center gap-2"><span className="h-1.5 w-5 bg-zinc-800" />Current schedule (task colors)</span>
    {available.map(record => <label key={record.id} className="flex cursor-pointer items-center gap-2"><input type="checkbox" checked={selected.includes(record.id)} disabled={!selected.includes(record.id) && selected.length>=2} onChange={() => toggle(record.id)} className="size-3.5 accent-zinc-700" />{record.name} ? {savedLabel(record.created_at)}{selected.includes(record.id) && <span className="h-1.5 w-5" style={{backgroundColor:colors[chosen.indexOf(record)]}} />}</label>)}
    <div className="ml-auto flex gap-1">{[{label:"Day",value:30},{label:"Month",value:12},{label:"Year",value:3}].map(option => <button type="button" key={option.label} onClick={() => setScale(option.value)} aria-pressed={scale===option.value} className={`${button} ${scale===option.value ? "!bg-zinc-700 !text-white" : ""}`}>{option.label}</button>)}</div>
   </div>
   {!error && loadedProject!==projectId && <p role="status" className="flex items-center gap-2 p-5 text-sm text-zinc-500"><LoaderCircle className="size-4 animate-spin" />Loading baselines…</p>}
   {error && <p role="alert" className="p-4 text-sm text-red-600">{error} <button type="button" className="underline" onClick={() => setRetry(value => value+1)}>Retry</button></p>}
   {loadedProject===projectId && !available.length && <p className="p-5 text-sm text-zinc-500">No baseline saved. Save a baseline to compare it with the working schedule.</p>}
   {!!available.length && <div className="max-h-[65vh] overflow-auto"><div style={{ minWidth: width+280 }}>
    <div className="sticky top-0 z-20 flex h-10 border-b border-zinc-200 bg-zinc-50 text-xs"><div className="sticky left-0 z-30 w-[280px] shrink-0 border-r border-zinc-200 bg-zinc-50 px-4 py-3">Task</div><div className="relative" style={{width}}>{ticks.map(day => <span key={day} className="absolute top-3 text-zinc-500" style={{left:(day-start)*pixel}}>{dateLabel(new Date(day*86400000).toISOString().slice(0,10))}</span>)}</div></div>
    {comparison.map(entry => <div key={entry.row.key} className={`flex border-b border-zinc-200 ${entry.row.parent ? "bg-white" : "bg-zinc-50"}`}>
     <button type="button" onClick={() => setDetail(entry.row.key)} className={`sticky left-0 z-10 w-[280px] shrink-0 cursor-pointer border-r border-zinc-200 bg-inherit py-3 pr-3 text-left text-sm ${entry.row.parent ? "pl-8" : "pl-4 font-medium"}`}>{entry.current?.name ?? entry.row.name}{!entry.current && <span className="block text-xs font-normal text-zinc-400">Removed from current schedule</span>}</button>
     <div style={{width,backgroundImage:"linear-gradient(to right, #e4e4e7 1px, transparent 1px)",backgroundSize:`${Math.max(1,Math.ceil(85/pixel))*pixel}px 100%`}}>
      {track(entry.current,"Current schedule",ganttBarColors(Number((entry.row.parent ?? entry.row.key).split(":" )[1]),entry.row.milestone?"milestone":"standalone").backgroundColor,entry.row.key)}
      {chosen.map((record,index) => track(entry.saved[index],record.name,colors[index],entry.row.key))}
     </div>
    </div>)}
   </div></div>}
  </section>}
  <Modal open={manageOpen && !clearTarget} onClose={() => !saving && onManageClose()} title="Set baseline" icon={<ChartGantt className="size-5" />}>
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
   <ModalFooter>{canSave && <button type="button" disabled={!savedSlot || saving || busy || loadedProject!==projectId} onClick={() => { if (savedSlot) { setClearError(""); setClearTarget(savedSlot); } }} className="mr-auto cursor-pointer rounded border border-red-200 px-3 py-2 text-sm text-red-600 transition hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50">Clear baseline</button>}<button type="button" onClick={onManageClose} disabled={saving} className="cursor-pointer rounded border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-900 transition hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-60">Cancel</button>{canSave && <button type="submit" form={`baseline-save-${projectId}`} disabled={saving||busy||loadedProject!==projectId||!!error||!reason.trim()||!current.length} className="flex cursor-pointer items-center gap-2 rounded bg-zinc-900 px-4 py-2 text-sm font-semibold text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-60">{saving?<LoaderCircle className="size-4 animate-spin" />:<Check className="size-4" />} {saving?"Saving…":"Save baseline"}</button>}</ModalFooter>
  </Modal>
  <ConfirmDialog open={!!clearTarget} title={`Clear ${clearTarget ? baselineSlotName(clearTarget.slot!) : "baseline"}?`}
   message={`This clears the saved schedule in ${clearTarget ? baselineSlotName(clearTarget.slot!) : "this slot"} for the entire project. Other baseline slots, current task dates and actual logs are kept.${clearTarget?.slot === 0 ? " Delay assessment and completion forecasts will be unavailable until Baseline 0 is saved again." : ""}`}
   confirmLabel="Clear baseline" pendingLabel="Clearing..." pending={clearing} error={clearError}
   onConfirm={clear} onCancel={() => { if (!clearPending.current) { setClearTarget(null); setClearError(""); } }} />
  <Modal open={!!item} onClose={()=>setDetail(null)} title={item?.row.name??"Schedule comparison"} icon={<ChartGantt className="size-4" />}>
   {item && <div className="p-6 text-sm"><table className="w-full text-left"><thead className="bg-zinc-50 text-xs text-zinc-500"><tr><th className="p-3">Schedule</th><th className="p-3">Start</th><th className="p-3">Completion</th><th className="p-3">Finish variance</th></tr></thead><tbody>{[{name:"Current schedule",row:item.current},...chosen.map((record,index)=>({name:record.name,row:item.saved[index]}))].map((entry,index)=><tr key={entry.name+index} className="border-b border-zinc-200"><td className="p-3">{entry.name}</td><td className="p-3">{dateLabel(entry.row?.start)}</td><td className="p-3">{dateLabel(entry.row?.end)}</td><td className="p-3">{index && entry.row?.end && item.current?.end ? (()=>{const delta=baselineDay(item.current.end)-baselineDay(entry.row.end);return delta===0?"Same date":`${Math.abs(delta)} calendar days ${delta>0?"later":"earlier"}`;})():"—"}</td></tr>)}</tbody></table></div>}
  </Modal>
 </>;
}
