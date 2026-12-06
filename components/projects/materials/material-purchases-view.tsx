"use client";

/* eslint-disable @next/next/no-img-element */

import { AttachmentLink } from "@/components/ui/attachment-viewer";
import { RequiredMark } from "@/components/ui/required-mark";
import { EditIcon } from "@/components/icons/edit-icon";
import { ProjectWriteButton, useProjectCanEdit } from "@/components/projects/project-access-context";
import { usePortal } from "@/components/portal/portal-context";
import { EmptyState } from "@/components/ui/empty-state";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import {
  ChevronDown,
  ChevronRight,
  FileText,
  Image as ImageIcon,
  Loader2,
  Package,
  PackageCheck,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { Modal, ModalFooter } from "@/components/ui/modal";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DatePicker } from "@/components/ui/date-picker";
import { ViewMenu, type ViewOption } from "@/components/ui/view-menu";
import { MaterialStockPickerModal } from "./material-stock-picker-modal";
import { MaterialDeliveryModal } from "./material-delivery-modal";
import { purchaseAttachments, purchaseFileError, PURCHASE_UPLOAD_MAX_BYTES } from "@/lib/materials/purchase-attachments";
import {
  deleteMaterialPurchase,
  editMaterialPurchase,
  saveMaterialPurchase,
} from "@/lib/materials/purchase-client";
import { loadMaterialPurchases } from "@/lib/materials/purchase-actions";
import {
  computeMaterialStocks,
  plannedPurchaseMaterials,
  deliveryStatus,
  isReceiptOverdue,
  purchaseEditVersion,
  validateExpectedReceiptDate,
  type DeliveryChoice,
  type MaterialPurchase,
  type MaterialStockItem,
  type PlannedPurchaseMaterial,
} from "@/lib/materials/purchases-model";
import { materialStockKey } from "@/lib/materials/usage-stock";
import type { ProgressMaterialUsage } from "@/lib/materials/data";
import type { CostCategory } from "@/lib/cost-estimate/data";

const fieldInput =
  "h-[38px] w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-900 outline-none transition focus:border-zinc-400 focus:ring-2 focus:ring-zinc-200";

type ItemDraft = {
  supplier: string;
  materialName: string;
  materialSelected: boolean;
  plannedMaterial: PlannedPurchaseMaterial | null;
  unit: string;
  quantity: number | "";
  unitPrice: number | "";
  replenishmentDays: number | "";
  deliveryChoice: DeliveryChoice;
  receivedDate: string;
  expectedDate: string;
  receivedQuantity: string;
  invoice_number: string;
  attachments: { file: File; previewUrl: string | null }[];
};

const blankItem = (): ItemDraft => ({
  supplier: "",
  materialName: "",
  materialSelected: false,
  plannedMaterial: null,
  unit: "",
  quantity: "",
  unitPrice: "",
  replenishmentDays: "",
  deliveryChoice: "received",
  receivedDate: "",
  expectedDate: "",
  receivedQuantity: "",
  invoice_number: "",
  attachments: [],
});

function receivedQuantityError(item: ItemDraft, showEmpty: boolean) {
  if (item.deliveryChoice !== "partial") return null;
  if (!item.receivedQuantity.trim()) return showEmpty ? "Enter quantity received." : null;
  const received = Number(item.receivedQuantity), purchased = Number(item.quantity);
  if (!Number.isFinite(received) || received <= 0) return "Enter a quantity greater than 0.";
  if (received > purchased) return `Exceeds purchased quantity (${purchased.toLocaleString("en-PH", { maximumFractionDigits: 3 })}${item.unit ? ` ${item.unit}` : ""}).`;
  if (received === purchased) return "For the full quantity, select Fully received.";
  if (Math.abs(received * 1000 - Math.round(received * 1000)) > 0.000001) return "Use up to 3 decimal places.";
  return null;
}

function expectedDateError(item: ItemDraft, purchaseDate: string, showEmpty: boolean): string | null {
  if (item.deliveryChoice === "received" || (!item.expectedDate && !showEmpty)) return null;
  try { validateExpectedReceiptDate(item.deliveryChoice, purchaseDate, item.expectedDate); return null; }
  catch { return item.expectedDate ? "Expected receipt cannot be before the purchase date." : "Enter the expected receipt date."; }
}

function formatPeso(value: number) {
  return `₱${value.toLocaleString("en-PH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatDay(day: string) {
  if (!day) return "—";
  return new Date(`${day}T00:00:00`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function Field({
  htmlFor,
  label,
  required,
  hint,
  children,
}: {
  htmlFor?: string;
  label: string;
  required?: boolean;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
      <label htmlFor={htmlFor} className="text-sm font-medium text-zinc-900">
        {label}
        {required && <RequiredMark />}
      </label>
      {hint && <span className="ml-auto text-right text-xs text-zinc-500">{hint}</span>}
      </div>
      {children}
    </div>
  );
}

type PurchaseView = "stocks" | "purchases";
const PURCHASE_VIEWS: ViewOption<PurchaseView>[] = [
  { value: "stocks", label: "Material stocks" },
  { value: "purchases", label: "Material purchases" },
];

export function MaterialPurchasesView({
  projectId,
  categories = [],
  usage,
  initialPurchases,
  isAssignedProjectManager = false,
  onStocksChange,
  stockNotice,
}: {
  projectId: number;
  categories?: readonly CostCategory[];
  usage: ProgressMaterialUsage[];
  initialPurchases?: MaterialPurchase[];
  isAssignedProjectManager?: boolean;
  onStocksChange?: (stocks: MaterialStockItem[]) => void;
  stockNotice?: string | null;
}) {
  const router = useRouter();
  const formId = useId();
  const { isAdmin } = usePortal();
  const canEditProject = useProjectCanEdit();
  const canManagePurchases = canEditProject && (isAdmin || isAssignedProjectManager);
  const canRecordPurchases = canEditProject && (isAdmin || isAssignedProjectManager);

  const [rows, setRows] = useState<MaterialPurchase[]>(() => initialPurchases ?? []);
  const [loading, setLoading] = useState(() => !initialPurchases);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<MaterialPurchase | null>(null);
  const [deliveryTarget, setDeliveryTarget] = useState<MaterialPurchase | null>(null);
  const [recordingDelivery, setRecordingDelivery] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const savingRef = useRef(false);
  const deletingRef = useRef<MaterialPurchase | null>(null);
  const mutationVersion = useRef(0);

  const [openModal, setOpenModal] = useState(false);
  const [editingPurchase, setEditingPurchase] = useState<MaterialPurchase | null>(null);
  const [purchaseDate, setPurchaseDate] = useState(() =>
    new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Manila" })
  );
  const [items, setItems] = useState<ItemDraft[]>([blankItem()]);
  const [showReceivedErrors, setShowReceivedErrors] = useState(false);
  const [view, setView] = useState<PurchaseView>("stocks");
  const [dateSort, setDateSort] = useState<"sequence" | "recorded">("sequence");
  const displayedRows = useMemo(() => {
    if (dateSort === "recorded") {
      return [...rows].sort((a, b) => b.id - a.id);
    }
    return [...rows].sort(
      (a, b) => b.purchase_date.localeCompare(a.purchase_date) || b.id - a.id
    );
  }, [rows, dateSort]);
  const [handledStockNotice, setHandledStockNotice] = useState(stockNotice);
  if (handledStockNotice !== stockNotice) {
    setHandledStockNotice(stockNotice);
    if (stockNotice) setView("stocks");
  }
  const [stockModalItemIndex, setStockModalItemIndex] = useState<number | null>(null);
  const plannedMaterials = useMemo(() => plannedPurchaseMaterials(categories), [categories]);

  useEffect(() => {
    if (initialPurchases) {
      setRows(initialPurchases.filter(row => row.id !== deletingRef.current?.id));
      setLoading(false);
      return;
    }
    let canceled = false;
    const version = mutationVersion.current;
    loadMaterialPurchases(projectId)
      .then((data) => {
        if (!canceled && version === mutationVersion.current) setRows(data);
      })
      .catch((e) => {
        if (!canceled && !initialPurchases) setError(e.message);
      })
      .finally(() => {
        if (!canceled) setLoading(false);
      });
    return () => {
      canceled = true;
    };
  }, [projectId, initialPurchases]);

  function updateItem(index: number, patch: Partial<ItemDraft>) {
    setItems((current) =>
      current.map((item, j) => {
        if (j !== index) return item;
        const next={...item,...patch};
        if (editingPurchase) next.deliveryChoice = Number(editingPurchase.received_quantity) === 0 ? "awaiting"
          : Number(editingPurchase.received_quantity) < Number(next.quantity) ? "partial" : "received";
        if (patch.replenishmentDays === undefined && (patch.materialName !== undefined || patch.unit !== undefined)) {
          const previous=rows.filter(row=>materialStockKey(row.material_name,row.unit)===materialStockKey(next.materialName,next.unit)).sort((a,b)=>b.id-a.id)[0];
          next.replenishmentDays=previous?.replenishment_days ?? "";
        }
        return next;
      })
    );
  }

  function handleFileSelect(index: number, files: File[]) {
    const current = items[index];
    const combined = [...current.attachments.map(item => item.file), ...files];
    const error = purchaseFileError(combined);
    if (error) { setError(error); return; }
    const bytes = items.reduce((sum, item) => sum + item.attachments.reduce((total, item) => total + item.file.size, 0), 0) + files.reduce((sum, file) => sum + file.size, 0);
    if (bytes > PURCHASE_UPLOAD_MAX_BYTES) { setError("Keep combined purchase attachments below 18 MB."); return; }
    setError(null);
    updateItem(index, { attachments: [...current.attachments, ...files.map(file => ({ file, previewUrl: file.type.startsWith("image/") ? URL.createObjectURL(file) : null }))] });
  }

  function handleRemoveFile(index: number, fileIndex: number) {
    const attachment = items[index]?.attachments[fileIndex];
    if (attachment?.previewUrl) URL.revokeObjectURL(attachment.previewUrl);
    updateItem(index, { attachments: items[index].attachments.filter((_, i) => i !== fileIndex) });
  }

  function addItem() {
    setItems((current) => [...current, blankItem()]);
  }

  function openEdit(purchase: MaterialPurchase) {
    if (savingRef.current) return;
    setEditingPurchase(purchase);
    setPurchaseDate(purchase.purchase_date);
    setItems([{ ...blankItem(), supplier: purchase.supplier, materialName: purchase.material_name, materialSelected: true,
      unit: purchase.unit, quantity: Number(purchase.quantity), unitPrice: Number(purchase.unit_price),
      replenishmentDays: purchase.replenishment_days ?? "", expectedDate: purchase.expected_delivery_date ?? "",
      receivedQuantity: String(purchase.received_quantity), receivedDate: purchase.initial_received_date ?? "",
      deliveryChoice: Number(purchase.received_quantity) === 0 ? "awaiting" : Number(purchase.received_quantity) < Number(purchase.quantity) ? "partial" : "received",
      invoice_number: purchase.invoice_number }]);
    setError(null); setShowReceivedErrors(false); setOpenModal(true);
  }

  function removeItem(index: number) {
    const current = items[index];
    current?.attachments.forEach(attachment => { if (attachment.previewUrl) URL.revokeObjectURL(attachment.previewUrl); });
    if (stockModalItemIndex === index) {
      setStockModalItemIndex(null);
    }
    setItems((itemsList) => itemsList.filter((_, j) => j !== index));
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!(editingPurchase ? canManagePurchases : canRecordPurchases) || savingRef.current) return;
    if (!editingPurchase && items.some(item => receivedQuantityError(item, true))) {
      setShowReceivedErrors(true);
      return;
    }
    if (items.some(item => expectedDateError(item, purchaseDate, true))) {
      setShowReceivedErrors(true);
      return;
    }
    savingRef.current = true;
    mutationVersion.current++;
    setBusy(true);
    setError(null);
    try {
      const formData = new FormData();
      formData.set("date", purchaseDate);
      formData.set("itemsCount", String(items.length));

      items.forEach((item, i) => {
        formData.set(`item_${i}_deliveryChoice`, item.deliveryChoice);
        formData.set(`item_${i}_receivedDate`, item.receivedDate || purchaseDate);
        formData.set(`item_${i}_expectedDate`, item.deliveryChoice === "received" ? "" : item.expectedDate);
        formData.set(`item_${i}_received`, String(item.receivedQuantity));
        formData.set(`item_${i}_supplier`, item.supplier);
        formData.set(`item_${i}_material`, item.materialName);
        formData.set(`item_${i}_unit`, item.unit);
        formData.set(`item_${i}_quantity`, String(item.quantity === "" ? 0 : item.quantity));
        formData.set(`item_${i}_replenishmentDays`, String(item.replenishmentDays));
        formData.set(`item_${i}_unitPrice`, String(item.unitPrice === "" ? 0 : item.unitPrice));
        formData.set(`item_${i}_price`, String((Number(item.quantity) || 0) * (Number(item.unitPrice) || 0)));
        formData.set(`item_${i}_invoice`, item.invoice_number);
        item.attachments.forEach(attachment => formData.append(`item_${i}_receipt`, attachment.file));
      });

      if (editingPurchase) formData.set("originalVersion", purchaseEditVersion(editingPurchase));
      const result = editingPurchase ? await editMaterialPurchase(projectId, editingPurchase.id, formData) : await saveMaterialPurchase(projectId, formData);
      if (result.error) {
        setError(result.error);
      } else {
        const savedRows = result.purchases ?? [];
        setRows(current => [...savedRows.map(saved => ({ ...current.find(row => row.id === saved.id), ...saved })), ...current.filter(row => !savedRows.some(saved => saved.id === row.id))]
          .sort((a,b) => b.id-a.id));
        // Cleanup preview object URLs
        items.forEach((it) => {
          it.attachments.forEach(attachment => { if (attachment.previewUrl) URL.revokeObjectURL(attachment.previewUrl); });
        });
        setOpenModal(false);
        setEditingPurchase(null);
        setItems([blankItem()]);
        router.refresh();
      }
    } catch {
      setError("Could not save purchase. Please try again.");
    } finally {
      savingRef.current = false;
      setBusy(false);
    }
  }

  async function handleDelete() {
    if (!canManagePurchases || !deleteTarget || deletingRef.current) return;
    const target = deleteTarget;
    deletingRef.current = target;
    mutationVersion.current++;
    setBusyId(target.id);
    setDeleteError(null);
    setRows(current => current.filter(row => row.id !== target.id));
    try {
      const result = await deleteMaterialPurchase(projectId, target.id);
      if (result.error) {
        setRows(current => current.some(row => row.id === target.id) ? current : [...current, target].sort((a,b) => b.id-a.id));
        setDeleteError(result.error);
      } else {
        setDeleteTarget(null);
        router.refresh();
      }
    } catch {
      setRows(current => current.some(row => row.id === target.id) ? current : [...current, target].sort((a,b) => b.id-a.id));
      setDeleteError("Could not delete purchase record. Please try again.");
    } finally {
      deletingRef.current = null;
      setBusyId(null);
    }
  }

  const totalSpent = rows.reduce(
    (sum, r) => sum + Number(r.amount || r.unit_price || 0),
    0
  );

  const stocks = useMemo(() => {
    return computeMaterialStocks(rows, usage);
  }, [rows, usage]);

  useEffect(() => {
    onStocksChange?.(stocks);
  }, [stocks, onStocksChange]);

  return (
    <section className="flex flex-col gap-3">
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-baseline gap-3">
          <h2 className="text-base font-semibold text-zinc-900">{view === "purchases" ? "Material purchases" : "Material stocks"}</h2>
          <span className="text-xs text-zinc-400">
            {view === "purchases" ? `${rows.length} ${rows.length === 1 ? "purchase" : "purchases"}` : `${stocks.length} ${stocks.length === 1 ? "material" : "materials"}`}
          </span>
        </div>
        {canRecordPurchases && <ProjectWriteButton
          type="button"
          onClick={() => {
            setEditingPurchase(null);
            setPurchaseDate(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Manila" }));
            setItems([blankItem()]);
            setError(null);
            setOpenModal(true);
            setShowReceivedErrors(false);
          }}
          className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white transition hover:bg-zinc-800"
        >
          <Plus className="size-4" />
          Record Purchase
        </ProjectWriteButton>}
      </div>

      {error && !openModal && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}

      <div className="overflow-hidden rounded-lg border border-zinc-200 bg-white">
        <div className="border-b border-zinc-200 px-4 py-3"><ViewMenu views={PURCHASE_VIEWS} value={view} onChange={setView} /></div>
        {view === "stocks" ? (
          stocks.length === 0 ? <EmptyState className="py-10 text-center text-sm text-zinc-400">No material stock movements recorded yet.</EmptyState> :
          <div className="overflow-x-auto"><table className="w-full min-w-[56rem] text-left text-sm">
            <thead className="border-b border-zinc-200 bg-zinc-50 text-xs font-medium text-zinc-500"><tr>
              <th className="px-5 py-3">Material</th><th className="px-4 py-3">Unit</th>
              <th className="px-4 py-3 text-right">Purchased</th>
              <th className="px-4 py-3 text-right">Received</th>
              <th className="px-4 py-3 text-right">Used</th><th className="px-4 py-3 text-right">Stock on hand</th>
              <th className="px-4 py-3">Status</th><th className="px-5 py-3">Last movement</th>
            </tr></thead><tbody className="divide-y divide-zinc-100">{stocks.map((stock) => {
              const lastMovement = stock.lastUsed;
              const taskNames = [...new Set(usage.filter(entry => entry.entryDate === lastMovement && entry.quantity > 0 &&
                materialStockKey(entry.materialName, entry.unit) === materialStockKey(stock.name, stock.unit)
              ).map(entry => entry.itemName).filter(Boolean))];
              const movementLabel = taskNames.length ? taskNames.join(", ") : "Usage";
              return <tr key={stock.key} className="hover:bg-zinc-50">
                <td className="px-5 py-3.5 font-semibold text-zinc-900">{stock.name}</td><td className="px-4 py-3.5 text-zinc-600">{stock.unit || "—"}</td>
                <td className="px-4 py-3.5 text-right tabular-nums">{stock.purchased.toLocaleString("en-PH", { maximumFractionDigits: 3 })}</td>
                <td className="px-4 py-3.5 text-right tabular-nums">{stock.received.toLocaleString("en-PH", { maximumFractionDigits: 3 })}</td>
                <td className="px-4 py-3.5 text-right tabular-nums">{stock.used.toLocaleString("en-PH", { maximumFractionDigits: 3 })}</td>
                <td className={`px-4 py-3.5 text-right font-semibold tabular-nums ${
                  stock.status === "over_issued"
                    ? "text-red-600"
                    : stock.status === "low_stock"
                    ? "text-amber-700"
                    : stock.status === "out_of_stock"
                    ? "text-zinc-500"
                    : "text-zinc-900"
                }`}>{stock.balance.toLocaleString("en-PH", { maximumFractionDigits: 3 })}</td>
                <td className="px-4 py-3.5"><span title={stock.lowStockThreshold == null ? "Threshold not configured: set replenishment time and complete the material's planned quantity and task schedule." : `Low-stock threshold: ${stock.lowStockThreshold} ${stock.unit}. Based on planned consumption and ${stock.replenishmentDays} working days replenishment.`} className={`rounded-sm px-2 py-0.5 text-xs font-medium ${stock.badgeStyle}`}>{stock.statusLabel}</span>
</td>
                <td className="px-5 py-3.5 text-zinc-600">{lastMovement ? `${formatDay(lastMovement)} - ${movementLabel}` : "—"}</td>
              </tr>;
            })}</tbody></table></div>
        ) : rows.length === 0 ? (
          loading ? (
            <p className="py-10 text-center text-sm text-zinc-400">Loading purchases…</p>
          ) : (
            <EmptyState className="py-10">No material purchases recorded yet.</EmptyState>
          )
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[50rem] text-left text-sm">
              <thead className="border-b border-zinc-200 bg-zinc-50 text-xs font-medium text-zinc-500">
                <tr>
                  <th className="px-5 py-3">
                    <button
                      type="button"
                      onClick={() => setDateSort((prev) => (prev === "sequence" ? "recorded" : "sequence"))}
                      title={dateSort === "sequence" ? "Sorted by date sequence (click for recorded order)" : "Sorted by recorded order (click for date sequence)"}
                      className="inline-flex cursor-pointer items-center gap-1 font-medium transition hover:text-zinc-900"
                    >
                      Date
                      <ChevronDown
                        aria-hidden="true"
                        className={`size-3.5 transition-transform ${dateSort === "sequence" ? "rotate-180" : "-rotate-90"}`}
                      />
                    </button>
                  </th>
                  <th className="px-4 py-3">Particular</th>
                  <th className="px-4 py-3 text-right">Price</th>
                  <th className="px-4 py-3">Description</th>
                  <th className="px-4 py-3 text-right">Purchased</th>
                  <th className="px-4 py-3 text-right">Received</th>
                  <th className="px-4 py-3">Procurement status</th>
                  <th className="px-4 py-3">Invoice #</th>
                  {canRecordPurchases && <th className="px-4 py-3 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {displayedRows.map((r) => {
                  const displayDesc =
                    r.material_name && r.material_name !== r.supplier ? r.material_name : "";
                  return (
                    <tr key={r.id} tabIndex={0} aria-label={`View procurement details for ${r.material_name}`} className="cursor-pointer transition-colors hover:bg-zinc-50 focus-visible:outline focus-visible:outline-zinc-400"
                      onClick={() => { setRecordingDelivery(false); setDeliveryTarget(r); }}
                      onKeyDown={event => { if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); setRecordingDelivery(false); setDeliveryTarget(r); } }}>
                      <td className="px-5 py-3.5 font-medium whitespace-nowrap text-zinc-900 tabular-nums">
                        {formatDay(r.purchase_date)}
                      </td>
                      <td className="max-w-64 px-4 py-3.5 font-semibold text-zinc-900">
                        <span className="block truncate" title={r.supplier}>
                          {r.supplier}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 text-right font-semibold whitespace-nowrap text-zinc-900 tabular-nums">
                        {formatPeso(Number(r.amount || r.unit_price))}
                      </td>
                      <td className="max-w-72 px-4 py-3.5 text-zinc-600">
                        {displayDesc ? (
                          <span className="block truncate" title={displayDesc}>
                            {displayDesc}
                          </span>
                        ) : (
                          <span className="text-zinc-400">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-right whitespace-nowrap tabular-nums">{Number(r.quantity).toLocaleString("en-PH", { maximumFractionDigits: 3 })} <span className="text-zinc-400">{r.unit}</span></td>
                      <td className="px-4 py-3.5 text-right whitespace-nowrap tabular-nums">{Number(r.received_quantity).toLocaleString("en-PH", { maximumFractionDigits: 3 })} <span className="text-zinc-400">{r.unit}</span></td>
                      <td className="px-4 py-3.5 whitespace-nowrap">
                        <button type="button" onClick={event => { event.stopPropagation(); setRecordingDelivery(false); setDeliveryTarget(r); }} className="inline-flex cursor-pointer items-center gap-1.5 text-left" title="View procurement details">
                          <span className={`rounded px-1.5 py-0.5 text-xs ${deliveryStatus(r).style}`}>{deliveryStatus(r).label}</span>
                          {isReceiptOverdue(r, new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Manila" })) && <span className="text-xs font-medium text-red-600">Overdue</span>}
                        </button>
                      </td>
                      <td className="px-4 py-3.5 whitespace-nowrap text-zinc-600">
                        {r.invoice_number ? (
                          <span className="font-mono text-xs text-zinc-700">
                            {r.invoice_number}
                          </span>
                        ) : (
                          <span className="text-zinc-400">—</span>
                        )}
                      </td>
                      {canRecordPurchases && <td className="px-4 py-3.5 text-right whitespace-nowrap" onClick={event => event.stopPropagation()}>
                        <div className="flex items-center justify-end gap-2">
                          <span className="inline-flex size-6 shrink-0">
                            {Number(r.received_quantity) < Number(r.quantity) && (
                              <button
                                type="button"
                                aria-label="Record received materials"
                                title="Record received materials"
                                onClick={() => { setRecordingDelivery(true); setDeliveryTarget(r); }}
                                className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-zinc-400 hover:text-zinc-700"
                              >
                                <PackageCheck aria-hidden="true" className="size-4" />
                              </button>
                            )}
                          </span>
                          {canManagePurchases && <>
                            <ProjectWriteButton
                              type="button"
                              aria-label="Edit purchase"
                              title="Edit purchase"
                              disabled={busy || busyId === r.id}
                              onClick={() => openEdit(r)}
                              className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center text-zinc-400 transition hover:text-zinc-700 disabled:opacity-50"
                            >
                              <EditIcon aria-hidden="true" className="size-4" />
                            </ProjectWriteButton>
                            <ProjectWriteButton
                              type="button"
                              disabled={busyId === r.id}
                              onClick={() => { setDeleteTarget(r); setDeleteError(null); }}
                              title="Delete purchase"
                              className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-zinc-400 transition hover:text-red-600 disabled:opacity-50"
                            >
                              <Trash2 className="size-4" />
                            </ProjectWriteButton>
                          </>}
                        </div>
                      </td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <div className="flex items-center justify-between border-t border-zinc-200 px-5 py-3 text-xs text-zinc-500">
          <div>
            Showing{" "}
            <span className="font-semibold text-zinc-700">
              {view === "purchases" ? rows.length : stocks.length}
            </span>{" "}
            of{" "}
            <span className="font-semibold text-zinc-700">
              {view === "purchases" ? rows.length : stocks.length}
            </span>{" "}
            {view === "purchases"
              ? rows.length === 1
                ? "purchase"
                : "purchases"
              : stocks.length === 1
              ? "material"
              : "materials"}
          </div>
          {view === "purchases" && totalSpent > 0 && (
            <div>
              Total: <span className="font-semibold text-zinc-900">{formatPeso(totalSpent)}</span>
            </div>
          )}
        </div>
      </div>

      <Modal
        open={openModal && (editingPurchase ? canManagePurchases : canRecordPurchases)}
        title={editingPurchase ? "Edit purchase" : "Record material purchase"}
        icon={<FileText className="size-5" />}
        onClose={() => {
          if (!busy) setOpenModal(false);
        }}
      >
        <form id={formId} onSubmit={submit} className="flex flex-col">
          <div className="-mx-6 border-b border-zinc-200 px-6 pb-4">
            <div className="flex items-center gap-3">
              <label
                htmlFor={`${formId}-date`}
                className="whitespace-nowrap text-sm font-medium text-zinc-700"
              >
                Date <RequiredMark />
              </label>
              <DatePicker
                id={`${formId}-date`}
                ariaLabel="Purchase date"
                floating
                required
                value={purchaseDate}
                onChange={setPurchaseDate}
                className={`${fieldInput} max-w-xs`}
              />
            </div>
          </div>

          {/* Purchased Items Header */}
          <div className="-mx-6 border-b border-zinc-200 px-6 py-3.5">
            <div className="flex items-center justify-between gap-3">
              <h3 className="flex items-center gap-2 text-base font-semibold text-zinc-900">
                Purchased Items
                <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-xs font-medium text-zinc-600">
                  {items.length} {items.length === 1 ? "item" : "items"}
                </span>
              </h3>
              {!editingPurchase && <button
                type="button"
                disabled={busy || items.length >= 100}
                onClick={addItem}
                className="flex cursor-pointer items-center gap-1.5 rounded px-1.5 py-1 text-sm font-medium text-zinc-900 transition hover:bg-zinc-100 disabled:opacity-50"
              >
                <Plus className="size-4" />
                Add item
              </button>}
            </div>
          </div>

          {/* Purchased Items List */}
          <section className="flex flex-col gap-3 pt-4">

            {items.map((item, index) => {
              const receivedError = receivedQuantityError(item, showReceivedErrors);
              const dateError = expectedDateError(item, purchaseDate, showReceivedErrors);
              const id = `${formId}-item-${index}`;
              return (
                <div
                  key={index}
                  className="overflow-hidden rounded-md border border-zinc-200 bg-white"
                >
                  <div className="flex items-center gap-2 border-b border-zinc-200 bg-zinc-50 px-4 py-2.5">
                    <Package aria-hidden className="size-4 shrink-0 text-zinc-400" />
                    <span className="min-w-0 flex-1 truncate text-sm font-medium text-zinc-900">
                      {item.materialName.trim() || `Item ${index + 1}`}
                    </span>
                    {items.length > 1 && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => removeItem(index)}
                        aria-label="Remove item"
                        title="Remove item"
                        className="cursor-pointer rounded p-1 text-zinc-400 transition hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
                      >
                        <Trash2 className="size-4" />
                      </button>
                    )}
                  </div>

                  <div className="grid gap-4 p-4 sm:grid-cols-2">
                    <Field htmlFor={`${id}-supplier`} label="Supplier" required>
                      <input
                        id={`${id}-supplier`}
                        required
                        maxLength={200}
                        value={item.supplier}
                        onChange={(e) => updateItem(index, { supplier: e.target.value })}
                        placeholder="e.g., MARIKIT CONSTRUCTION SUPPLY"
                        className={fieldInput}
                      />
                    </Field>

                    <Field htmlFor={`${id}-material`} label="Description" required>
                      <div className="flex items-center gap-2">
                        <div className="relative min-w-0 flex-1">
                        <input
                          id={`${id}-material`}
                          required
                          maxLength={200}
                          value={item.materialName}
                          readOnly={item.materialSelected}
                          onChange={(e) =>
                            updateItem(index, { materialName: e.target.value })
                          }
                          placeholder="e.g., Portland cement"
                          className={`${fieldInput} read-only:bg-zinc-50 ${item.materialSelected ? "pr-9" : ""}`}
                        />
                        {item.materialSelected && !(editingPurchase && Number(editingPurchase.received_quantity) > 0) && <button type="button" disabled={busy}
                          aria-label="Clear material selection" title="Clear material selection"
                          onClick={() => updateItem(index, { materialSelected: false, plannedMaterial: null, materialName: "", unit: "", replenishmentDays: "" })}
                          className="absolute top-1/2 right-2 flex size-5 -translate-y-1/2 cursor-pointer items-center justify-center text-zinc-400 hover:text-zinc-700 disabled:opacity-50">
                          <X aria-hidden className="size-4" />
                        </button>}
                        </div>
                        {!(editingPurchase && Number(editingPurchase.received_quantity) > 0) && <button
                          type="button"
                          disabled={busy}
                          onClick={() => setStockModalItemIndex(index)}
                          title="Select material"
                          aria-label="Select material"
                          className="flex size-[38px] shrink-0 cursor-pointer items-center justify-center rounded-md border border-zinc-200 bg-zinc-50 text-zinc-600 transition hover:border-zinc-300 hover:bg-zinc-100 hover:text-zinc-900 focus-visible:outline-none"
                        >
                          <ChevronRight className="size-4" />
                        </button>}
                      </div>
                    </Field>
                    <Field htmlFor={`${id}-unit`} label="Unit" required>
                      <input id={`${id}-unit`} required maxLength={40} readOnly={item.materialSelected} value={item.unit} onChange={(e) => updateItem(index, { unit: e.target.value })} placeholder="e.g., bag" className={`${fieldInput} read-only:bg-zinc-50`} />
                    </Field>
                    <Field htmlFor={`${id}-quantity`} label="Quantity" required
                      hint={item.plannedMaterial ? <>Planned quantity: {item.plannedMaterial.plannedQuantity.toLocaleString("en-PH", { maximumFractionDigits: 3 })} {item.plannedMaterial.unit}</> : undefined}>
                      <input
                        id={`${id}-quantity`}
                        type="number"
                        required
                        min={editingPurchase ? Math.max(0.001, Number(editingPurchase.received_quantity)) : 0.01}
                        step={0.001}
                        value={item.quantity}
                        onChange={(e) =>
                          updateItem(index, {
                            quantity: e.target.value === "" ? "" : Number(e.target.value),
                          })
                        }
                        placeholder="0.00"
                        className={fieldInput}
                      />
                    </Field>

                    <Field htmlFor={`${id}-unit-price`} label="Unit price" required
                      hint={item.plannedMaterial ? <>Planned unit price: {formatPeso(item.plannedMaterial.unitPrice)}</> : undefined}>
                      <input id={`${id}-unit-price`} type="number" required min={0} step={0.01} value={item.unitPrice} onChange={(e) => updateItem(index, { unitPrice: e.target.value === "" ? "" : Number(e.target.value) })} placeholder="0.00" className={fieldInput} />
                    </Field>
                    <Field htmlFor={`${id}-price`} label="Price">
                      <div
                        id={`${id}-price`}
                        className="flex h-[38px] items-center rounded-md border border-zinc-200 bg-zinc-50 px-3 text-sm font-semibold text-zinc-900 tabular-nums"
                      >
                        {formatPeso((Number(item.quantity) || 0) * (Number(item.unitPrice) || 0))}
                      </div>
                    </Field>

                    <div className="sm:col-start-1">
                      <Field htmlFor={`${id}-lead`} label="Expected replenishment time (working days)" required>
                      <input id={`${id}-lead`} type="number" min={1} max={365} step={1} required value={item.replenishmentDays}
                        onChange={e => updateItem(index, { replenishmentDays: e.target.value === "" ? "" : Number(e.target.value) })}
                        placeholder="e.g., 3" className={fieldInput} />
                    </Field>
                    </div>

                      {editingPurchase ? <div className="min-w-0 self-end">
                        <Field htmlFor={`${id}-received-materials`} label="Received materials">
                          <div id={`${id}-received-materials`} className="flex h-[38px] items-center gap-2 rounded-md border border-zinc-200 bg-zinc-50 px-3 text-sm text-zinc-600">
                            <span className="min-w-0 truncate tabular-nums">{Number(editingPurchase.received_quantity).toLocaleString("en-PH")} {editingPurchase.unit}</span>
                            <span className={`shrink-0 rounded px-1.5 py-0.5 text-xs ${deliveryStatus({ quantity: Number(item.quantity), received_quantity: Number(editingPurchase.received_quantity) }).style}`}>{deliveryStatus({ quantity: Number(item.quantity), received_quantity: Number(editingPurchase.received_quantity) }).label}</span>
                          </div>
                        </Field>
                      </div>
                      : <fieldset aria-label="Procurement status" className="min-w-0 self-end" disabled={busy}>
                        <div className="flex flex-col gap-2">
                          {([['awaiting', 'Not yet received'], ['partial', 'Partially received'], ['received', 'Fully received']] as const).map(([value, label]) => (
                            <label key={value} className="flex cursor-pointer items-center gap-2 text-sm text-zinc-700">
                              <span className="relative inline-flex size-[14px] shrink-0 items-center justify-center">
                                <input type="radio" name={`${id}-delivery`} value={value} checked={item.deliveryChoice === value} onChange={() => updateItem(index, { deliveryChoice: value })}
                                  className="peer m-0 size-[14px] cursor-pointer appearance-none rounded-none border border-zinc-300 bg-white p-0 checked:border-zinc-700 focus-visible:ring-2 focus-visible:ring-zinc-200" />
                                <span className="pointer-events-none absolute size-[6px] bg-zinc-700 opacity-0 peer-checked:opacity-100" />
                              </span>{label}
                            </label>
                          ))}
                        </div>
                      </fieldset>}

                    <div className="-mx-4 border-t border-zinc-200 px-4 pt-4 sm:col-span-2 grid gap-4 sm:grid-cols-2">
                      {item.deliveryChoice !== 'received' && <Field htmlFor={`${id}-expected`} label="Expected Delivery Date" required>
                        <DatePicker id={`${id}-expected`} ariaLabel="Expected Delivery Date" floating required min={purchaseDate} value={item.expectedDate} onChange={value => updateItem(index, { expectedDate: value })} className={`${fieldInput} ${dateError ? "border-red-300" : ""}`} />
                        {dateError ? <p id={`${id}-expected-error`} role="alert" className="text-xs text-red-600">{dateError}</p>
                          : <p className="text-xs text-zinc-400">On or after {formatDay(purchaseDate)}.</p>}
                      </Field>}
                      {!editingPurchase && item.deliveryChoice !== 'awaiting' && <>
                      <Field htmlFor={`${id}-received-date`} label="Date received on site" required>
                        <DatePicker id={`${id}-received-date`} ariaLabel="Date received on site" floating required max={new Date().toLocaleDateString('en-CA', {timeZone:'Asia/Manila'})} value={item.receivedDate || purchaseDate} onChange={value => updateItem(index, { receivedDate: value })} className={fieldInput} />
                      </Field>
                      {item.deliveryChoice === 'partial' && <Field htmlFor={`${id}-received-quantity`} label={`Quantity received (${item.unit || 'units'})`} required>
                        <input id={`${id}-received-quantity`} type="text" inputMode="decimal" aria-required="true" aria-invalid={Boolean(receivedError)} aria-describedby={receivedError ? `${id}-received-error` : undefined} value={item.receivedQuantity} onChange={e => updateItem(index, { receivedQuantity: e.target.value })} placeholder="0" className={`${fieldInput} ${receivedError ? "border-red-300 focus:border-red-400 focus:ring-red-100" : ""}`} />
                        {receivedError && <p id={`${id}-received-error`} role="alert" className="text-xs text-red-600">{receivedError}</p>}
                      </Field>}
                      </>}
                    </div>

                    <div className="-mx-4 border-t border-zinc-200 px-4 pt-4 sm:col-span-2 grid gap-4 sm:grid-cols-2">
                      <Field htmlFor={`${id}-invoice`} label="Invoice #">
                        <input
                          id={`${id}-invoice`}
                          maxLength={100}
                          value={item.invoice_number}
                          onChange={(e) => updateItem(index, { invoice_number: e.target.value })}
                          placeholder="e.g., 588597"
                          className={fieldInput}
                        />
                      </Field>

                      <Field label="Attachments">
                        <div className="space-y-2">
                          {editingPurchase && (purchaseAttachments(editingPurchase).length ? purchaseAttachments(editingPurchase).map(attachment => <AttachmentLink key={attachment.path || attachment.url} url={attachment.url} name={attachment.name} type={attachment.type} className="flex h-[38px] items-center gap-2 rounded-md border border-zinc-200 bg-zinc-50 px-3 text-xs text-zinc-700"><FileText className="size-4 shrink-0 text-zinc-400" />{attachment.name}</AttachmentLink>) : <p className="text-sm text-zinc-400">No attachments.</p>)}
                          {item.attachments.map((attachment, fileIndex) => (
                            <div key={`${attachment.file.name}-${fileIndex}`} className="flex h-[38px] items-center gap-2.5 rounded-md border border-zinc-200 bg-zinc-50 px-2.5">
                              <AttachmentLink url="" name={attachment.file.name} file={attachment.file} className="flex min-w-0 flex-1 items-center gap-2.5">
                                {attachment.previewUrl ? <img src={attachment.previewUrl} alt={attachment.file.name} className="size-6 rounded border border-zinc-200 object-cover" /> : <FileText className="size-4 text-zinc-400" />}
                                <div className="min-w-0 flex-1"><p className="truncate text-xs font-medium text-zinc-900">{attachment.file.name}</p><p className="text-[10px] leading-none text-zinc-400">{(attachment.file.size / 1024).toFixed(1)} KB</p></div>
                              </AttachmentLink>
                              <button type="button" disabled={busy} onClick={() => handleRemoveFile(index, fileIndex)} className="cursor-pointer p-1 text-zinc-400 hover:text-red-600" title={`Remove ${attachment.file.name}`}><X className="size-4" /></button>
                            </div>
                          ))}
                          {!editingPurchase && <label className="flex h-[38px] cursor-pointer items-center justify-center gap-2 rounded-md border border-dashed border-zinc-300 bg-white px-3 text-xs font-medium text-zinc-600 transition hover:border-zinc-400 hover:bg-zinc-50">
                            <ImageIcon className="size-4 text-zinc-400" /><span>{item.attachments.length ? "Add attachments" : "Attach invoices or receipts"}</span>
                            <input type="file" multiple accept="image/jpeg,image/png,image/webp,application/pdf" disabled={busy} className="sr-only" onChange={event => { const files = Array.from(event.target.files ?? []); if (files.length) handleFileSelect(index, files); event.target.value = ""; }} />
                          </label>}
                        </div>
                      </Field>
                    </div>
                  </div>
                </div>
              );
            })}
          </section>

          {error && (
            <p role="alert" className="mt-3 text-sm text-red-600">
              {error}
            </p>
          )}
        </form>

        <ModalFooter>
          <button
            type="button"
            disabled={busy}
            onClick={() => setOpenModal(false)}
            className="cursor-pointer rounded border border-zinc-200 px-4 py-2 text-sm font-medium text-zinc-700 transition hover:bg-zinc-50 disabled:opacity-50"
          >
            Cancel
          </button>
          <ProjectWriteButton
            type="submit"
            form={formId}
            disabled={busy}
            aria-busy={busy}
            className="inline-flex items-center justify-center gap-2 cursor-pointer rounded bg-zinc-900 px-4 py-2 text-sm font-semibold text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {busy && <Loader2 aria-hidden className="size-4 animate-spin" />}
            {busy ? "Saving…" : editingPurchase ? "Save changes" : "Save Purchase"}
          </ProjectWriteButton>
        </ModalFooter>
      </Modal>

      {deliveryTarget && <MaterialDeliveryModal key={deliveryTarget.id} projectId={projectId} purchase={deliveryTarget} canUpdate={canRecordPurchases} startRecording={recordingDelivery}
        onClose={() => setDeliveryTarget(null)} onSaved={purchase => {
          mutationVersion.current++;
          setRows(current => current.map(row => row.id === purchase.id ? { ...row, ...purchase } : row));
          router.refresh();
        }} />}

      <ConfirmDialog open={canManagePurchases && deleteTarget !== null}
        title="Delete material purchase?"
        message={`Delete the purchase record for ${deleteTarget?.material_name ?? "this material"}? Stock and purchase totals will be recalculated. This cannot be undone.`}
        pending={busyId !== null} error={deleteError} onConfirm={handleDelete}
        onCancel={() => { if (!deletingRef.current) { setDeleteTarget(null); setDeleteError(null); } }} />

      {/* Material Stock Selection Modal */}
      <MaterialStockPickerModal
        key={stockModalItemIndex ?? "closed"}
        open={canRecordPurchases && openModal && stockModalItemIndex !== null}
        stocks={stocks}
        plannedMaterials={plannedMaterials}
        onSelectPlanned={(material) => {
          if (stockModalItemIndex !== null) {
            updateItem(stockModalItemIndex, { materialName: material.name, unit: material.unit, materialSelected: true, plannedMaterial: material });
            setStockModalItemIndex(null);
          }
        }}
        selectedMaterialName={
          stockModalItemIndex !== null
            ? items[stockModalItemIndex]?.materialName
            : undefined
        }
        title="Select material"
        description="Choose from the planned material breakdown or existing project stock."
        icon={<Package className="size-5" />}
        variant="centered"
        onSelect={(stock) => {
          if (stockModalItemIndex !== null) {
            updateItem(stockModalItemIndex, {
              materialName: stock.name,
              materialSelected: true,
              plannedMaterial: null,
              replenishmentDays: stock.replenishmentDays ?? "",
              unit: stock.unit,
            });
            setStockModalItemIndex(null);
          }
        }}
        onClose={() => setStockModalItemIndex(null)}
      />


    </section>
  );
}
