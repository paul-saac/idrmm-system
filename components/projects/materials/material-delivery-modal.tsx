"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import { FileText, Loader2, Package, PackageCheck } from "lucide-react";
import Image from "next/image";
import { AttachmentLink } from "@/components/ui/attachment-viewer";
import { attachmentKind } from "@/lib/attachments/preview";
import { purchaseAttachments } from "@/lib/materials/purchase-attachments";
import { Modal, ModalFooter, ModalHeaderAddon } from "@/components/ui/modal";
import { DatePicker } from "@/components/ui/date-picker";
import { RequiredMark } from "@/components/ui/required-mark";
import { recordMaterialDelivery } from "@/lib/materials/purchase-client";
import { deliveryStatus, materialReceipts, receiptDaysLate, receiptDelayLabel, validateActualReceiptDate, type MaterialPurchase } from "@/lib/materials/purchases-model";

const inputClass = "h-[38px] w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-900 outline-none focus:border-zinc-400";
const number = (value: number) => Number(value).toLocaleString("en-PH", { maximumFractionDigits: 3 });
const day = (value: string) => new Date(`${value}T00:00:00`).toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric" });
const peso = (value: number) => Number(value).toLocaleString("en-PH", { style: "currency", currency: "PHP" });

/** Delivery quantities belong to this purchase, never the combined material stock. */
export function MaterialDeliveryModal({ projectId, purchase, canUpdate, startRecording = false, onSaved, onClose }: {
  projectId: number; purchase: MaterialPurchase; canUpdate: boolean; startRecording?: boolean;
  onSaved: (purchase: MaterialPurchase) => void; onClose: () => void;
}) {
  const formId = useId();
  const [quantity, setQuantity] = useState("");
  const [showQuantityError, setShowQuantityError] = useState(false);
  const [date, setDate] = useState(() => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Manila" }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recording, setRecording] = useState(startRecording);
  const pending = useRef(false);
  // Reuse this id on retries: a lost response must not count the same delivery twice.
  const request = useRef<{ signature: string; id: string } | null>(null);
  const remaining = Math.round((Number(purchase.quantity) - Number(purchase.received_quantity)) * 1000) / 1000;
  const numericQuantity = Number(quantity);
  const quantityError = !quantity.trim() ? (showQuantityError ? "Enter quantity received." : null)
    : !Number.isFinite(numericQuantity) || numericQuantity <= 0 ? "Enter a quantity greater than zero."
    : numericQuantity > remaining ? `Only ${number(remaining)} ${purchase.unit} still awaiting receipt for this purchase.`
    : Math.abs(numericQuantity * 1000 - Math.round(numericQuantity * 1000)) > 0.000001 ? "Use up to 3 decimal places." : null;
  const canRecord = canUpdate && remaining > 0;
  const editable = canRecord && recording;
  const status = deliveryStatus(purchase);
  const receiptDateCell = (date: string, actual = true) => {
    const lateDays = actual ? receiptDaysLate(purchase.expected_delivery_date, date) : 0;
    return <td className="px-6 py-3">{day(date)}{lateDays > 0 && <span className="mt-0.5 block text-xs font-medium text-amber-800">{receiptDelayLabel(lateDays)}</span>}</td>;
  };
  const attachments = purchaseAttachments(purchase);
  const purchaseDescription = `Purchased ${day(purchase.purchase_date)}`;
  let dateError: string | null = null;
  if (date || showQuantityError) {
    try { validateActualReceiptDate(date); }
    catch (error) { dateError = error instanceof Error ? error.message : "Enter the date the materials arrived on site."; }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!editable || pending.current) return;
    if (!quantity.trim() || quantityError || !date || dateError) { setShowQuantityError(true); return; }
    pending.current = true; setBusy(true); setError(null);
    const signature = `${quantity}:${date}`;
    if (request.current?.signature !== signature) request.current = { signature, id: crypto.randomUUID() };
    try {
      const result = await recordMaterialDelivery(projectId, purchase.id, { quantity: Number(quantity), previous: Number(purchase.received_quantity), date, requestId: request.current.id });
      if (result.error) setError(result.error);
      else if (result.purchase) { onSaved(result.purchase); onClose(); }
    } catch { setError("Could not confirm the received materials. Retry to check and save them safely."); }
    finally { pending.current = false; setBusy(false); }
  }
  return <Modal open title={editable ? "Record received materials" : purchase.material_name}
    description={editable ? undefined : purchaseDescription}
    icon={<Package className="size-5" />} onClose={() => { if (!pending.current) onClose(); }}>
    {!editable && <ModalHeaderAddon><span className={`whitespace-nowrap rounded px-1.5 py-0.5 text-xs ${status.style}`}>{status.label}</span></ModalHeaderAddon>}
    {editable && <div className="-mx-6 -mt-5 border-b border-zinc-200 bg-white px-6 py-5">
      <div className="mb-1 flex flex-wrap items-center gap-2"><h3 className="text-sm font-semibold text-zinc-900">{purchase.material_name}</h3><span className={`rounded px-1.5 py-0.5 text-xs ${status.style}`}>{status.label}</span></div>
      <p className="text-xs text-zinc-500">{purchaseDescription}</p>
    </div>}
    <section className={`-mx-6 ${editable ? "" : "-mt-5 "}border-b border-zinc-200`}>
      <h3 className="border-b border-zinc-200 bg-zinc-100 px-6 py-3 text-sm font-medium text-zinc-700">Purchase details</h3>
      <dl className="grid gap-x-6 gap-y-4 px-6 py-4 text-sm sm:grid-cols-2">
        <div><dt className="text-xs text-zinc-500">Supplier</dt><dd className="mt-1">{purchase.supplier || "Not recorded"}</dd></div>
        <div><dt className="text-xs text-zinc-500">Invoice number</dt><dd className="mt-1">{purchase.invoice_number || "Not recorded"}</dd></div>
        <div><dt className="text-xs text-zinc-500">Unit price</dt><dd className="mt-1">{peso(purchase.unit_price)}</dd></div>
        <div><dt className="text-xs text-zinc-500">Total cost</dt><dd className="mt-1">{peso(purchase.amount)}</dd></div>
        <div><dt className="text-xs text-zinc-500">Expected replenishment time</dt><dd className="mt-1">{purchase.replenishment_days ? `${number(purchase.replenishment_days)} working ${purchase.replenishment_days === 1 ? "day" : "days"}` : "Not specified"}</dd></div>
        <div><dt className="text-xs text-zinc-500">Expected Delivery Date</dt><dd className="mt-1">{purchase.expected_delivery_date ? day(purchase.expected_delivery_date) : "Not recorded"}</dd></div>
        <div><dt className="text-xs text-zinc-500">Recorded on</dt><dd className="mt-1">{purchase.created_at ? new Date(purchase.created_at).toLocaleString("en-PH", { timeZone: "Asia/Manila", dateStyle: "medium", timeStyle: "short" }) : "Not recorded"}</dd></div>
      </dl>
    </section>
    <section className="-mx-6 border-b border-zinc-200">
      <h3 className="border-b border-zinc-200 bg-zinc-100 px-6 py-3 text-sm font-medium text-zinc-700">Attachments</h3>
      <div className="px-6 py-4">{attachments.length ? <div className="flex flex-wrap gap-3">{attachments.map(attachment => (
        <AttachmentLink key={attachment.path || attachment.url} url={attachment.url} name={attachment.name} type={attachment.type} title={attachment.name} className="block w-40 max-w-full overflow-hidden rounded border border-zinc-200 hover:border-zinc-400">
          {attachmentKind(attachment.type, attachment.name, attachment.url) === "image" ? (
            <span className="relative block aspect-[4/3] overflow-hidden bg-zinc-50">
              <Image src={attachment.url} alt={attachment.name} fill unoptimized sizes="160px" className="object-cover" />
            </span>
          ) : (
            <span className="flex aspect-[4/3] flex-col items-center justify-center gap-2 bg-zinc-50 px-2 text-center text-xs text-zinc-500"><FileText className="size-8" /><span className="max-w-full truncate">{attachment.name}</span></span>
          )}
        </AttachmentLink>
      ))}</div> : <p className="text-sm text-zinc-400">No attachments.</p>}</div>
    </section>
    {editable && <form id={formId} onSubmit={submit} className="-mx-6 grid gap-4 border-b border-zinc-200 px-6 py-5 sm:grid-cols-2">
      <label className="min-w-0 text-sm text-zinc-700">Quantity received now <RequiredMark /><input aria-label="Quantity received now" aria-required="true" aria-invalid={Boolean(quantityError)} aria-describedby={quantityError ? `${formId}-quantity-error` : undefined} className={`${inputClass} mt-1.5 ${quantityError ? "border-red-300" : ""}`} type="text" inputMode="decimal" value={quantity} placeholder="0" disabled={busy} onChange={e => setQuantity(e.target.value)} />{quantityError && <span id={`${formId}-quantity-error`} role="alert" className="mt-1 block text-right text-xs text-red-600">{quantityError}</span>}</label>
      <label className="text-sm text-zinc-700">Date received on site <RequiredMark /><DatePicker ariaLabel="Date received on site" floating className={`${inputClass} mt-1.5 ${dateError ? "border-red-300" : ""}`} value={date} max={new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Manila" })} disabled={busy} onChange={setDate} />{dateError && <span role="alert" className="mt-1 block text-right text-xs text-red-600">{dateError}</span>}</label>
      {error && <p role="alert" className="text-sm text-red-600 sm:col-span-2">{error}</p>}
    </form>}
    <section className="-mx-6"><h3 className="border-b border-zinc-200 bg-zinc-100 px-6 py-3 text-sm font-medium text-zinc-700">Received materials history</h3>
      <table className="w-full text-left text-sm"><thead className="border-b border-zinc-200 bg-zinc-50 text-xs text-zinc-500"><tr><th className="px-6 py-2 font-medium">Received date</th><th className="px-3 py-2 text-right font-medium">Quantity</th><th className="px-6 py-2 font-medium">Recorded by</th></tr></thead>
        <tbody className="divide-y divide-zinc-100">{purchase.deliveries?.length ? [...purchase.deliveries].sort((a,b) => b.received_date.localeCompare(a.received_date) || b.id-a.id).map(row => <tr key={row.id}>{receiptDateCell(row.received_date)}<td className="px-3 py-3 text-right tabular-nums">{number(row.quantity)} {purchase.unit}</td><td className="px-6 py-3"><span>{row.received_by_name}</span><span className="mt-0.5 block text-xs text-zinc-400">{new Date(row.created_at).toLocaleString("en-PH", {timeZone:"Asia/Manila", dateStyle:"medium", timeStyle:"short"})}</span></td></tr>)
        : materialReceipts(purchase).map((row,index) => <tr key={index}>{receiptDateCell(row.date, !!purchase.initial_received_date)}<td className="px-3 py-3 text-right">{number(row.quantity)} {purchase.unit}</td><td className="px-6 py-3 text-zinc-500">Recorded with purchase</td></tr>)}
        {!Number(purchase.received_quantity) && <tr><td colSpan={3} className="px-6 py-5 text-zinc-400">No materials received yet.</td></tr>}</tbody>
      </table>
    </section>
    <ModalFooter><button type="button" disabled={busy} onClick={onClose} className="rounded border border-zinc-200 px-4 py-2 text-sm text-zinc-700 disabled:opacity-50">{editable ? "Cancel" : "Close"}</button>{canRecord && !recording && <button type="button" aria-label="Record received materials" title="Record received materials" onClick={() => setRecording(true)} className="inline-flex size-[38px] cursor-pointer items-center justify-center text-zinc-500 hover:text-zinc-900"><PackageCheck aria-hidden="true" className="size-5" /></button>}{editable && <button type="submit" form={formId} disabled={busy} aria-busy={busy} className="inline-flex items-center gap-2 rounded bg-zinc-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">{busy && <Loader2 className="size-4 animate-spin" />}{busy ? "Saving…" : "Save received materials"}</button>}</ModalFooter>
  </Modal>;
}
