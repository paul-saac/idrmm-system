"use client";

import { RequiredMark } from "@/components/ui/required-mark";
import { ProjectWriteButton, ProjectWriteInput, ProjectWriteSelect, ProjectWriteTextarea } from "@/components/projects/project-access-context";
import { EmptyState } from "@/components/ui/empty-state";
import { useState, useTransition, type FormEvent } from "react";
import { ChevronDown, ClipboardCheck, Plus } from "lucide-react";
import { ModalFooter } from "@/components/ui/modal";
import { DatePicker } from "@/components/ui/date-picker";
import type { CloseoutReportData } from "@/lib/reports/closeout-data";
import { saveQualityInspection } from "@/lib/reports/quality-inspection-actions";
import {
  QUALITY_INSPECTION_TYPES,
  QUALITY_INSPECTION_TYPE_LABELS,
  QUALITY_RESULTS,
  QUALITY_RESULT_LABELS,
  type QualityInspection,
} from "@/lib/reports/quality-inspection-model";

const input = "w-full min-w-0 rounded border border-zinc-200 bg-white px-2.5 py-1.5 text-[13px] text-zinc-900 placeholder:text-[13px] placeholder:text-zinc-400 outline-none focus:border-zinc-500 sm:px-3 sm:py-2 sm:text-sm sm:placeholder:text-sm";
const selectClass = `${input} cursor-pointer appearance-none pr-8 sm:pr-9`;
const labelClass = "text-xs font-medium text-zinc-700 sm:pt-2 sm:text-sm sm:text-zinc-900";
const SelectIcon = () => <ChevronDown aria-hidden className="pointer-events-none absolute right-2.5 top-1/2 size-4 -translate-y-1/2 text-zinc-400 sm:right-3" />;

export function QualityInspectionManager({ data, onClose, onSaved }: { data: CloseoutReportData; onClose: () => void; onSaved: () => void }) {
  const [selected, setSelected] = useState<QualityInspection | null>(null);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");
  const documents = (data.sheets ?? []).filter(sheet => ["published", "accepted"].includes(sheet.status));

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    startTransition(async () => {
      const result = await saveQualityInspection(data.project.id, new FormData(event.currentTarget));
      if (result.error) setError(result.error);
      else onSaved();
    });
  }

  return (
    <form key={selected?.id ?? "new"} id="quality-inspection-form" onSubmit={submit} className="flex h-full min-h-0 flex-col md:grid md:min-h-[34rem] md:grid-cols-[17rem_minmax(0,1fr)]">
      <aside className="flex max-h-40 shrink-0 flex-col border-b border-zinc-200 bg-zinc-50 md:max-h-none md:border-r md:border-b-0">
        <button type="button" onClick={() => setSelected(null)} className={`flex items-center gap-2 border-b border-zinc-200 px-4 py-2.5 text-left text-xs font-medium sm:py-3.5 sm:text-sm ${selected === null ? "bg-white" : "hover:bg-white"}`}>
          <Plus className="size-4" />New inspection
        </button>
        <div className="flex-1 overflow-y-auto">
          {data.qualityInspections.map(item => (
            <button key={item.id} type="button" onClick={() => setSelected(item)} className={`block w-full border-b border-zinc-200 px-4 py-2.5 text-left hover:bg-white sm:py-3.5 ${selected?.id === item.id ? "bg-white" : ""}`}>
              <span className="block truncate text-xs font-medium sm:text-sm">INS-{String(item.id).padStart(4, "0")} · {QUALITY_INSPECTION_TYPE_LABELS[item.inspection_type]}</span>
              <span className="mt-0.5 flex justify-between gap-2 text-[11px] text-zinc-500 sm:mt-1 sm:text-xs"><span className="truncate">{item.area}</span><span>{QUALITY_RESULT_LABELS[item.result]}</span></span>
            </button>
          ))}
          {!data.qualityInspections.length && <EmptyState compact className="px-4 py-4 text-center text-xs text-zinc-400 sm:py-8">No inspections recorded yet.</EmptyState>}
        </div>
      </aside>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
        <fieldset disabled={pending} className="grid gap-y-2 p-4 disabled:opacity-60 sm:grid-cols-[11rem_minmax(0,1fr)] sm:items-start sm:gap-4.5 sm:p-6">
          <ProjectWriteInput type="hidden" name="inspectionId" value={selected?.id ?? ""} />

          <label htmlFor="qa-type" className={labelClass}>Inspection type<RequiredMark /></label>
          <div className="relative mb-2 sm:mb-0"><ProjectWriteSelect id="qa-type" name="inspectionType" defaultValue={selected?.inspection_type ?? "architectural"} className={selectClass}>{QUALITY_INSPECTION_TYPES.map(value => <option key={value} value={value}>{QUALITY_INSPECTION_TYPE_LABELS[value]}</option>)}</ProjectWriteSelect><SelectIcon /></div>

          <label htmlFor="qa-scope" className={labelClass}>Work inspected<RequiredMark /></label>
          <ProjectWriteInput id="qa-scope" name="inspectionScope" required maxLength={300} defaultValue={selected?.inspection_scope ?? ""} placeholder="e.g. Concrete footings" className={`${input} mb-2 sm:mb-0`} />

          <label htmlFor="qa-area" className={labelClass}>Area / location<RequiredMark /></label>
          <ProjectWriteInput id="qa-area" name="area" required maxLength={200} defaultValue={selected?.area ?? ""} placeholder="e.g. Grid A1–A5" className={`${input} mb-2 sm:mb-0`} />

          <label htmlFor="qa-date" className={labelClass}>Inspection date<RequiredMark /></label>
          <div className="mb-2 sm:mb-0"><DatePicker id="qa-date" name="inspectedOn" ariaLabel="Inspection date" required defaultValue={selected?.inspected_on ?? data.asOf} className={input} /></div>

          <label htmlFor="qa-inspector" className={labelClass}>Inspector name<RequiredMark /></label>
          <ProjectWriteInput id="qa-inspector" name="inspectorName" required maxLength={200} defaultValue={selected?.inspector_name ?? ""} className={`${input} mb-2 sm:mb-0`} />

          <label htmlFor="qa-org" className={labelClass}>Organization</label>
          <ProjectWriteInput id="qa-org" name="inspectorOrganization" maxLength={200} defaultValue={selected?.inspector_organization ?? ""} placeholder="Company, laboratory, or authority" className={`${input} mb-2 sm:mb-0`} />

          <label htmlFor="qa-result" className={labelClass}>Result<RequiredMark /></label>
          <div className="relative mb-2 sm:mb-0"><ProjectWriteSelect id="qa-result" name="result" defaultValue={selected?.result ?? "pending"} className={selectClass}>{QUALITY_RESULTS.map(value => <option key={value} value={value}>{QUALITY_RESULT_LABELS[value]}</option>)}</ProjectWriteSelect><SelectIcon /></div>

          <label htmlFor="qa-test" className={labelClass}>Test name</label>
          <ProjectWriteInput id="qa-test" name="testName" maxLength={200} defaultValue={selected?.test_name ?? ""} placeholder="Optional, e.g. concrete strength" className={`${input} mb-2 sm:mb-0`} />

          <label htmlFor="qa-criteria" className={labelClass}>Required result</label>
          <ProjectWriteInput id="qa-criteria" name="acceptanceCriteria" maxLength={500} defaultValue={selected?.acceptance_criteria ?? ""} placeholder="Optional, e.g. minimum 28 MPa" className={`${input} mb-2 sm:mb-0`} />

          <label htmlFor="qa-actual" className={labelClass}>Actual result</label>
          <div className="mb-2 grid grid-cols-[1fr_5.5rem] gap-2 sm:mb-0 sm:grid-cols-[1fr_7rem]"><ProjectWriteInput id="qa-actual" name="actualResult" maxLength={500} defaultValue={selected?.actual_result ?? ""} className={input} /><ProjectWriteInput name="resultUnit" aria-label="Result unit" maxLength={50} defaultValue={selected?.result_unit ?? ""} placeholder="Unit" className={input} /></div>

          <label htmlFor="qa-document" className={labelClass}>Supporting document</label>
          <div className="relative mb-2 sm:mb-0"><ProjectWriteSelect id="qa-document" name="relatedSheetId" defaultValue={selected?.related_sheet_id ?? ""} className={selectClass}><option value="">No supporting document</option>{documents.map(sheet => <option key={sheet.id} value={sheet.id}>{sheet.sheet_number} — {sheet.title}</option>)}</ProjectWriteSelect><SelectIcon /></div>

          <label htmlFor="qa-remarks" className={labelClass}>Findings / remarks</label>
          <ProjectWriteTextarea id="qa-remarks" name="remarks" rows={3} maxLength={5000} defaultValue={selected?.remarks ?? ""} placeholder="Inspection findings or notes" className={input} />
        </fieldset>

        <ModalFooter>
          {error && <p role="alert" className="mr-auto text-sm text-red-600">{error}</p>}
          <button type="button" disabled={pending} onClick={onClose} className="rounded border border-zinc-200 px-4 py-2 text-sm font-medium hover:bg-zinc-50">Cancel</button>
          <ProjectWriteButton type="submit" form="quality-inspection-form" disabled={pending} className="inline-flex items-center gap-2 rounded bg-zinc-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"><ClipboardCheck className="size-4" />{pending ? "Saving…" : selected ? "Save changes" : "Add inspection"}</ProjectWriteButton>
        </ModalFooter>
      </div>
    </form>
  );
}
