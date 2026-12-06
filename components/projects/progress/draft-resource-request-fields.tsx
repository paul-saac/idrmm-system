"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Package, Plus, Trash2 } from "lucide-react";
import { RequiredMark } from "@/components/ui/required-mark";
import { OTHER_UNIT, UNIT_OPTIONS } from "@/lib/cost-estimate/units";
import type { ProposedResourceRequest } from "@/lib/cost-estimate/baseline-proposal-actions";

const fieldInput =
  "w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-900 outline-none placeholder:text-zinc-400 focus:border-zinc-400 focus:ring-2 focus:ring-zinc-200";

function Field({
  htmlFor,
  label,
  required,
  children,
}: {
  htmlFor?: string;
  label: string;
  required?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={htmlFor} className="text-sm font-medium text-zinc-900">
        {label}
        {required && <RequiredMark />}
      </label>
      {children}
    </div>
  );
}

function UnitSelect({
  id,
  value,
  onChange,
  children,
}: {
  id?: string;
  value: string;
  onChange: (e: React.ChangeEvent<HTMLSelectElement>) => void;
  children: ReactNode;
}) {
  return (
    <div className="relative">
      <select
        id={id}
        value={value}
        onChange={onChange}
        className={`${fieldInput} cursor-pointer appearance-none pr-8`}
      >
        {children}
      </select>
      <ChevronDown
        aria-hidden
        className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-zinc-400"
      />
    </div>
  );
}

type DraftItemRow = {
  id: string;
  kind: "material" | "equipment";
  itemName: string;
  quantityNeeded: string;
  uom: string;
  specification: string;
  purpose: string;
};

function toDraftRows(requests: ProposedResourceRequest[], kind: "material" | "equipment"): DraftItemRow[] {
  return requests
    .filter((r) => r.kind === kind)
    .map((r) => ({
      id: r.id,
      kind: r.kind,
      itemName: r.itemName,
      quantityNeeded: String(r.quantity),
      uom: r.unit,
      specification: r.specification ?? "",
      purpose: r.purpose ?? (r.specification ? "" : r.notes ?? ""),
    }));
}

function RequestItemGroup({
  kind,
  title,
  items,
  customUnitIds,
  highlightedRequestId,
  onAdd,
  onUpdate,
  onRemove,
  onSetCustomUnit,
}: {
  kind: "material" | "equipment";
  title: string;
  items: DraftItemRow[];
  customUnitIds: Set<string>;
  highlightedRequestId?: string | null;
  onAdd: () => void;
  onUpdate: (id: string, patch: Partial<DraftItemRow>) => void;
  onRemove: (id: string) => void;
  onSetCustomUnit: (id: string, custom: boolean) => void;
}) {
  const groupId = useId();
  const isMaterial = kind === "material";
  const highlightedCardRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!highlightedRequestId) return;
    if (!items.some((item) => item.id === highlightedRequestId)) return;
    const frame = requestAnimationFrame(() => {
      highlightedCardRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
    return () => cancelAnimationFrame(frame);
  }, [highlightedRequestId, items]);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h4 className="text-sm font-semibold text-zinc-900">{title}</h4>
          <span className="rounded bg-zinc-100 px-2 py-0.5 text-xs font-medium text-zinc-600">
            {items.length} {items.length === 1 ? "item" : "items"}
          </span>
        </div>
        <button
          type="button"
          onClick={onAdd}
          className="flex cursor-pointer items-center gap-1.5 rounded px-1.5 py-1 text-sm font-medium text-zinc-900 transition hover:bg-zinc-100"
        >
          <Plus className="size-4" />
          Add item
        </button>
      </div>

      {items.length === 0 ? (
        <p className="rounded-md border border-dashed border-zinc-200 px-4 py-3 text-center text-xs text-zinc-400">
          {isMaterial
            ? 'No material requests added yet. Click "+ Add item" to request materials for this task.'
            : 'No equipment requests added yet. Click "+ Add item" to request equipment for this task.'}
        </p>
      ) : (
        items.map((item, index) => {
          const isCustom =
            customUnitIds.has(item.id) ||
            (!!item.uom && !(UNIT_OPTIONS as readonly string[]).includes(item.uom));
          const cardId = `${groupId}-${item.id}`;
          const isHighlighted = item.id === highlightedRequestId;
          return (
            <div
              key={item.id}
              ref={isHighlighted ? highlightedCardRef : undefined}
              className={`overflow-hidden rounded-md border transition-colors ${
                isHighlighted
                  ? "border-amber-400 bg-amber-50"
                  : "border-zinc-200 bg-white"
              }`}
            >
              <div
                className={`flex items-center gap-2 border-b px-4 py-2.5 ${
                  isHighlighted
                    ? "border-amber-200 bg-amber-100/60"
                    : "border-zinc-200 bg-zinc-50"
                }`}
              >
                <Package aria-hidden className="size-4 shrink-0 text-zinc-400" />
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-zinc-900">
                  {item.itemName.trim() || `Item ${index + 1}`}
                </span>
                <button
                  type="button"
                  onClick={() => onRemove(item.id)}
                  aria-label="Remove item"
                  title="Remove item"
                  className="cursor-pointer rounded p-1 text-zinc-400 transition hover:bg-red-50 hover:text-red-600"
                >
                  <Trash2 className="size-4" />
                </button>
              </div>

              <div className="grid gap-4 p-4 sm:grid-cols-[minmax(0,1fr)_7rem_9rem]">
                <Field
                  htmlFor={`${cardId}-name`}
                  label={isMaterial ? "Material Name" : "Equipment Name"}
                  required
                >
                  <input
                    id={`${cardId}-name`}
                    value={item.itemName}
                    onChange={(e) => onUpdate(item.id, { itemName: e.target.value })}
                    placeholder={isMaterial ? "e.g., Plywood" : "e.g., Concrete Mixer"}
                    className={fieldInput}
                  />
                </Field>
                <Field htmlFor={`${cardId}-qty`} label="Qty Needed" required>
                  <input
                    id={`${cardId}-qty`}
                    type="number"
                    min="0"
                    step="0.01"
                    value={item.quantityNeeded}
                    onChange={(e) => onUpdate(item.id, { quantityNeeded: e.target.value })}
                    placeholder="0"
                    className={fieldInput}
                  />
                </Field>
                <Field htmlFor={`${cardId}-uom`} label="UOM" required>
                  <UnitSelect
                    id={`${cardId}-uom`}
                    value={isCustom ? OTHER_UNIT : item.uom}
                    onChange={(e) => {
                      const value = e.target.value;
                      if (value === OTHER_UNIT) {
                        onSetCustomUnit(item.id, true);
                        onUpdate(item.id, { uom: "" });
                      } else {
                        onSetCustomUnit(item.id, false);
                        onUpdate(item.id, { uom: value });
                      }
                    }}
                  >
                    <option value="" hidden>Select unit</option>
                    {UNIT_OPTIONS.map((unit) => (
                      <option key={unit} value={unit}>
                        {unit}
                      </option>
                    ))}
                    <option value={OTHER_UNIT}>Other (specify)</option>
                  </UnitSelect>
                  {isCustom && (
                    <input
                      value={item.uom}
                      onChange={(e) => onUpdate(item.id, { uom: e.target.value })}
                      placeholder="Enter custom unit"
                      aria-label="Custom unit"
                      className={fieldInput}
                    />
                  )}
                </Field>

                <div className="grid gap-4 sm:col-span-3 sm:grid-cols-2">
                  <Field
                    htmlFor={`${cardId}-spec`}
                    label={isMaterial ? "Specification / Size" : "Specification / Model"}
                  >
                    <input
                      id={`${cardId}-spec`}
                      value={item.specification}
                      onChange={(e) => onUpdate(item.id, { specification: e.target.value })}
                      placeholder={isMaterial ? "e.g., 3/8 in. × 4 ft × 8 ft" : "e.g., Model X120"}
                      className={fieldInput}
                    />
                  </Field>
                  <Field htmlFor={`${cardId}-purpose`} label="Purpose of Request" required>
                    <input
                      id={`${cardId}-purpose`}
                      value={item.purpose}
                      onChange={(e) => onUpdate(item.id, { purpose: e.target.value })}
                      placeholder={
                        isMaterial
                          ? "e.g., Formwork for column casting"
                          : "e.g., Slab pouring for Level 2"
                      }
                      className={fieldInput}
                    />
                  </Field>
                </div>
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}

export function DraftResourceRequestFields({
  targetKind,
  targetId,
  targetName,
  initialRequests,
  highlightedRequestId,
}: {
  targetKind: "task" | "category";
  targetId: number;
  targetName: string;
  initialRequests: ProposedResourceRequest[];
  highlightedRequestId?: string | null;
}) {
  const [materialItems, setMaterialItems] = useState<DraftItemRow[]>(() =>
    toDraftRows(initialRequests, "material")
  );
  const [equipmentItems, setEquipmentItems] = useState<DraftItemRow[]>(() =>
    toDraftRows(initialRequests, "equipment")
  );
  const [customUnitIds, setCustomUnitIds] = useState<Set<string>>(new Set());

  function addRow(kind: "material" | "equipment") {
    const row: DraftItemRow = {
      id: `${kind}-${targetKind}-${targetId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      kind,
      itemName: "",
      quantityNeeded: "",
      uom: "",
      specification: "",
      purpose: "",
    };
    if (kind === "material") setMaterialItems((prev) => [...prev, row]);
    else setEquipmentItems((prev) => [...prev, row]);
  }

  function updateRow(kind: "material" | "equipment", id: string, patch: Partial<DraftItemRow>) {
    const setter = kind === "material" ? setMaterialItems : setEquipmentItems;
    setter((prev) => prev.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  }

  function removeRow(kind: "material" | "equipment", id: string) {
    const setter = kind === "material" ? setMaterialItems : setEquipmentItems;
    setter((prev) => prev.filter((row) => row.id !== id));
    setCustomUnitIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }

  function setCustomUnit(id: string, custom: boolean) {
    setCustomUnitIds((prev) => {
      const next = new Set(prev);
      if (custom) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  const serializedRequests: ProposedResourceRequest[] = [...materialItems, ...equipmentItems]
    .filter((row) => row.itemName.trim().length > 0 && Number(row.quantityNeeded) > 0)
    .map((row) => {
      const spec = row.specification.trim();
      const purpose = row.purpose.trim();
      const notes = [spec, purpose].filter(Boolean).join(" — ");
      return {
        id: row.id,
        kind: row.kind,
        targetKind,
        targetId,
        targetName,
        itemName: row.itemName.trim(),
        quantity: Number(row.quantityNeeded),
        unit: row.uom.trim() || (row.kind === "equipment" ? "unit(s)" : "pcs"),
        ...(spec ? { specification: spec } : {}),
        ...(purpose ? { purpose } : {}),
        ...(notes ? { notes } : {}),
      };
    });

  return (
    <section className="-mx-6 flex flex-col gap-5 border-t border-zinc-200 px-6 pb-5">
      <input
        type="hidden"
        name="draftResourceRequests"
        value={JSON.stringify(serializedRequests)}
      />
      <div className="-mx-6 flex items-center justify-between border-b border-zinc-200 bg-zinc-100 px-6 py-4">
        <h3 className="text-sm font-medium text-zinc-900">
          Material &amp; Equipment Requests
        </h3>
        <span className="text-xs text-zinc-500">Included in baseline proposal</span>
      </div>

      <RequestItemGroup
        kind="material"
        title="Requested Material Items"
        items={materialItems}
        customUnitIds={customUnitIds}
        highlightedRequestId={highlightedRequestId}
        onAdd={() => addRow("material")}
        onUpdate={(id, patch) => updateRow("material", id, patch)}
        onRemove={(id) => removeRow("material", id)}
        onSetCustomUnit={setCustomUnit}
      />

      <div className="border-t border-zinc-200 pt-5">
        <RequestItemGroup
          kind="equipment"
          title="Requested Equipment Items"
          items={equipmentItems}
          customUnitIds={customUnitIds}
          highlightedRequestId={highlightedRequestId}
          onAdd={() => addRow("equipment")}
          onUpdate={(id, patch) => updateRow("equipment", id, patch)}
          onRemove={(id) => removeRow("equipment", id)}
          onSetCustomUnit={setCustomUnit}
        />
      </div>
    </section>
  );
}
