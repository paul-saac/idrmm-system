"use client";

import { EmptyState } from "@/components/ui/empty-state";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Search, Trash2, Wrench, FolderCheck, CircleCheck, Settings2 } from "lucide-react";
import { FilterSelect } from "@/components/ui/filter-select";
import { Modal } from "@/components/ui/modal";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { StatCard } from "@/components/admin/dashboard/stat-card";
import { EquipmentForm } from "@/components/inventory/equipment-form";
import { EquipmentTable } from "@/components/inventory/equipment-table";
import { usePortal } from "@/components/portal/portal-context";
import { deleteEquipmentItems } from "@/lib/equipment/actions";
import type { EquipmentRow } from "@/lib/equipment/data";
import { equipmentUseStatus, EQUIPMENT_USE_LABELS, type EquipmentUseStatus } from "@/lib/equipment/usage-status";

const STATUS_FILTERS = (["available", "assigned", "maintenance"] as EquipmentUseStatus[])
  .map(value => ({ value, label: EQUIPMENT_USE_LABELS[value] }));

export function InventoryBrowser({
  equipment,
}: {
  equipment: EquipmentRow[];
  projects: { id: number; name: string }[];
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<EquipmentUseStatus | "all">("all");
  const [selected, setSelected] = useState<ReadonlySet<number>>(() => new Set());
  const [deleting, setDeleting] = useState(false);
  const [removedIds, setRemovedIds] = useState<ReadonlySet<number>>(() => new Set());
  const pendingDeletes = useRef(new Set<number>());
  const visibleEquipment = useMemo(() => equipment.filter(item => !removedIds.has(item.id)), [equipment, removedIds]);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<
    | { kind: "single"; item: EquipmentRow }
    | { kind: "batch"; items: EquipmentRow[] }
    | null
  >(null);
  const [formModal, setFormModal] = useState<
    { mode: "add" } | { mode: "edit"; equipment: EquipmentRow; startEditing?: boolean } | null
  >(null);
  const { basePath, isAdmin } = usePortal();

  useEffect(() => {
    // Saved logs can change the assignment while someone else has Inventory open.
    let lastRefresh = 0;
    function refreshAssignments() {
      if (document.visibilityState !== "visible" || !navigator.onLine) return;
      const now = Date.now();
      if (now - lastRefresh < 1000) return;
      lastRefresh = now;
      router.refresh();
    }

    const refreshTimer = window.setInterval(refreshAssignments, 30_000);
    window.addEventListener("focus", refreshAssignments);
    window.addEventListener("online", refreshAssignments);
    document.addEventListener("visibilitychange", refreshAssignments);
    return () => {
      window.clearInterval(refreshTimer);
      window.removeEventListener("focus", refreshAssignments);
      window.removeEventListener("online", refreshAssignments);
      document.removeEventListener("visibilitychange", refreshAssignments);
    };
  }, [router]);

  // By name.
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return visibleEquipment
      .filter((item) => {
        const matchesStatus = statusFilter === "all" || equipmentUseStatus(item) === statusFilter;
        const matchesQuery =
          !q ||
          item.name.toLowerCase().includes(q) ||
          item.assetTag.toLowerCase().includes(q) ||
          (item.category ?? "").toLowerCase().includes(q) ||
          (item.serialNumber ?? "").toLowerCase().includes(q);
        return matchesStatus && matchesQuery;
      })
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  }, [visibleEquipment, query, statusFilter]);

  // Only what's on screen counts — a checked item the search or filter
  // hides isn't touched.
  const selectedItems = filtered.filter((item) => selected.has(item.id));

  function setChecked(ids: number[], checked: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  function handleDeleteSelected() {
    setDeleteTarget({ kind: "batch", items: selectedItems });
  }

  async function handleConfirmDelete() {
    if (!deleteTarget || !isAdmin) return;
    const ids = (deleteTarget.kind === "single" ? [deleteTarget.item.id] : deleteTarget.items.map(item => item.id))
      .filter(id => !pendingDeletes.current.has(id));
    if (!ids.length) return;
    ids.forEach(id => pendingDeletes.current.add(id));
    setDeleteError(null);
    setDeleting(true);
    setRemovedIds(previous => new Set([...previous, ...ids]));
    setSelected(previous => new Set([...previous].filter(id => !ids.includes(id))));
    setDeleteTarget(null);
    if (formModal?.mode === "edit" && ids.includes(formModal.equipment.id)) setFormModal(null);
    try {
      const result = await deleteEquipmentItems(ids);
      if (result.error) throw new Error(result.error);
      router.refresh();
    } catch (error) {
      setRemovedIds(previous => new Set([...previous].filter(id => !ids.includes(id))));
      setDeleteError(error instanceof Error ? error.message : "Could not delete equipment. Please try again.");
    } finally {
      ids.forEach(id => pendingDeletes.current.delete(id));
      setDeleting(pendingDeletes.current.size > 0);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Total Tools & Equipments" value={visibleEquipment.length} icon={Wrench} />
        <StatCard label="Assigned" value={visibleEquipment.filter(item => equipmentUseStatus(item) === "assigned").length} icon={FolderCheck} />
        <StatCard label="Available" value={visibleEquipment.filter(item => equipmentUseStatus(item) === "available").length} icon={CircleCheck} />
        <StatCard label="Maintenance" value={visibleEquipment.filter(item => equipmentUseStatus(item) === "maintenance").length} icon={Settings2} />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-55 max-w-sm flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-zinc-400" />
          <input
            type="text"
            autoComplete="off"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search name, asset tag, category or serial"
            className="w-full rounded-md border border-zinc-200 bg-white py-2 pl-9 pr-3 text-sm outline-none focus:border-zinc-400 focus:ring-2 focus:ring-zinc-200"
          />
        </div>

        <FilterSelect
          label="Status"
          value={statusFilter}
          options={STATUS_FILTERS}
          onChange={setStatusFilter}
        />

        {isAdmin && (
          <div className="ml-auto flex items-center gap-3">
            {selectedItems.length > 0 && (
              <>
                <span className="text-sm font-medium text-zinc-900">
                  {selectedItems.length} selected
                </span>
                <button
                  type="button"
                  onClick={() => setSelected(new Set())}
                  className="cursor-pointer text-sm font-medium text-zinc-500 transition hover:text-zinc-900"
                >
                  Clear
                </button>
                <button
                  type="button"
                  onClick={handleDeleteSelected}
                  disabled={deleting}
                  className="flex cursor-pointer items-center gap-1.5 rounded border border-zinc-300 bg-white px-3 py-1.5 text-sm font-semibold text-red-600 transition hover:border-red-600 hover:bg-red-600 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Trash2 className="size-4" />
                  Delete
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => setFormModal({ mode: "add" })}
              className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded bg-zinc-900 px-3.5 py-2 text-sm font-medium text-white transition hover:bg-zinc-800"
            >
              <Plus className="size-4" />
              Add Equipment
            </button>
          </div>
        )}
      </div>

      {deleteError && (
        <p role="alert" className="text-sm text-red-600">
          {deleteError}
        </p>
      )}

      {filtered.length === 0 ? (
        <EmptyState className="rounded-lg border border-zinc-200 bg-white py-12">
          {visibleEquipment.length === 0 ? "No equipment recorded yet." : "No equipment matches."}
        </EmptyState>
      ) : (
        <EquipmentTable
          equipment={filtered}
          selected={selected}
          onCheck={setChecked}
          onEdit={(item, startEditing) => setFormModal({ mode: "edit", equipment: item, startEditing })}
          onDelete={(item) => setDeleteTarget({ kind: "single", item })}
          basePath={basePath}
          readOnly={!isAdmin}
        />
      )}

      <>
          <Modal
            open={formModal !== null}
            onClose={() => setFormModal(null)}
            title={formModal?.mode === "edit" ? formModal.equipment.name : "Add Equipment"}
          >
            {formModal && <EquipmentForm
              readOnly={!isAdmin}
              basePath={basePath}
              startEditing={formModal.mode === "edit" && formModal.startEditing}
              // Reset local editing state when opening a different record.
              key={formModal?.mode === "edit" ? formModal.equipment.id : "add"}
              equipment={formModal?.mode === "edit" ? visibleEquipment.find(item => item.id === formModal.equipment.id) ?? formModal.equipment : undefined}
              onRequestDelete={
                formModal?.mode === "edit"
                  ? () => setDeleteTarget({ kind: "single", item: formModal.equipment })
                  : undefined
              }
              onSuccess={() => setFormModal(null)}
            />}
          </Modal>



          {isAdmin && <ConfirmDialog
            open={deleteTarget !== null}
            title={
              deleteTarget?.kind === "single"
                ? `Delete "${deleteTarget.item.name}"?`
                : `Delete ${deleteTarget?.items.length ?? 0} item${(deleteTarget?.items.length ?? 0) === 1 ? "" : "s"}?`
            }
            message="This cannot be undone."
            pending={deleting}
            error={deleteError}
            onConfirm={handleConfirmDelete}
            onCancel={() => {
              if (deleting) return;
              setDeleteTarget(null);
              setDeleteError(null);
            }}
          />}
      </>
    </div>
  );
}
