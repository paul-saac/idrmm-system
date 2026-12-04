import type { CostCategory } from "../cost-estimate/data";
import type { PurchaseAttachment } from "./purchase-attachments";

export type PlannedPurchaseMaterial = {
  key: string;
  name: string;
  unit: string;
  plannedQuantity: number;
  unitPrice: number;
  taskName: string;
  phaseName: string | null;
};

/** Use the actual breakdown descriptions and units, never task names or estimate totals. */
export function plannedPurchaseMaterials(categories: readonly CostCategory[]): PlannedPurchaseMaterial[] {
  return categories.flatMap(category => [category, ...category.tasks].flatMap(owner => {
    if (owner.isMilestone) return [];
    return owner.materialAssignments.filter(line => line.materialName.trim()).map(line => ({
      key: `${owner === category ? "category" : "task"}:${owner.id}:material:${line.id}`,
      name: line.materialName,
      unit: line.unit ?? "",
      plannedQuantity: line.plannedQuantity,
      unitPrice: line.unitCost,
      taskName: owner.name,
      phaseName: owner === category ? null : category.name,
    }));
  }));
}

export type MaterialPurchase = {
  id: number;
  project_id: number;
  batch_id: string;
  line_number: number;
  purchase_date: string;
  supplier: string;
  invoice_number: string;
  material_name: string;
  unit: string;
  quantity: number;
  unit_price: number;
  replenishment_days?: number | null;
  planned_stock_threshold?: number | null;
  received_quantity: number;
  expected_delivery_date?: string | null;
  initial_received_date?: string | null;
  deliveries?: MaterialDelivery[];
  amount: number;
  price_amount?: number;
  receipt_url?: string | null;
  receipt_path?: string | null;
  attachments?: PurchaseAttachment[];
  recorded_by: string;
  created_at: string;
};

export type MaterialDelivery = {
  id: number;
  purchase_id: number;
  quantity: number;
  received_date: string;
  received_by: string | null;
  received_by_name: string;
  created_at: string;
};

export type DeliveryChoice = "awaiting" | "partial" | "received";

// Only fields edited here or changed by receiving affect the edit version.
// Receipt events, attachments, recorder, and creation time are preserved.
export const PURCHASE_EDIT_FIELDS = ["purchase_date", "supplier", "invoice_number", "material_name", "unit", "quantity", "unit_price", "price_amount", "replenishment_days", "received_quantity", "expected_delivery_date"] as const;
export function purchaseEditVersion(purchase: MaterialPurchase): string {
  return JSON.stringify(PURCHASE_EDIT_FIELDS.map(key => purchase[key] ?? null));
}

export function deliveryStatus(purchase: Pick<MaterialPurchase, "quantity" | "received_quantity">) {
  if (Number(purchase.received_quantity) >= Number(purchase.quantity)) return { label: "Fully received", style: "bg-emerald-50 text-emerald-700" };
  if (Number(purchase.received_quantity) > 0) return { label: "Partially received", style: "bg-amber-50 text-amber-700" };
  return { label: "Awaiting receipt", style: "bg-zinc-100 text-zinc-600" };
}

export function validateExpectedReceiptDate(choice: string, purchaseDate: string, expectedDate: string): string | null {
  if (choice === "received") return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expectedDate) || !Number.isFinite(Date.parse(expectedDate)) || new Date(expectedDate).toISOString().slice(0, 10) !== expectedDate || expectedDate < purchaseDate) {
    throw new Error("Enter an expected receipt date on or after the purchase date.");
  }
  return expectedDate;
}

/** Outstanding quantities only. Due today is not overdue; unknown dates never imply lateness. */
export function isReceiptOverdue(purchase: Pick<MaterialPurchase, "quantity" | "received_quantity" | "expected_delivery_date">, today: string): boolean {
  return Number(purchase.received_quantity ?? purchase.quantity) < Number(purchase.quantity)
    && Boolean(purchase.expected_delivery_date && purchase.expected_delivery_date < today);
}

export type OutstandingMaterialReceipt = { purchaseId: number; expectedDate: string; quantity: number; supplier: string };
export type LateMaterialReceipt = OutstandingMaterialReceipt & { receiptId: number | null; receivedDate: string; daysLate: number };

export function receiptDaysLate(expectedDate: string | null | undefined, receivedDate: string | null | undefined): number {
  if (!expectedDate || !receivedDate || receivedDate <= expectedDate) return 0;
  const days = (Date.parse(`${receivedDate}T00:00:00Z`) - Date.parse(`${expectedDate}T00:00:00Z`)) / 86_400_000;
  return Number.isFinite(days) && days > 0 ? days : 0;
}

export function receiptDelayLabel(days: number) {
  return `${days} calendar ${days === 1 ? "day" : "days"} late`;
}

function lateMaterialReceipts(purchase: MaterialPurchase): LateMaterialReceipt[] {
  const expectedDate = purchase.expected_delivery_date;
  if (!expectedDate) return [];
  // Older records can use an explicit initial receipt date. A purchase date
  // used as a fallback for stock accounting is insufficient evidence of lateness.
  const receipts = purchase.deliveries ?? (purchase.initial_received_date ? [{
    id: null, received_date: purchase.initial_received_date, quantity: purchase.received_quantity,
  }] : []);
  return receipts.flatMap(receipt => {
    const daysLate = receiptDaysLate(expectedDate, receipt.received_date);
    const quantity = Number(receipt.quantity);
    return daysLate && Number.isFinite(quantity) && quantity > 0
      ? [{ purchaseId: purchase.id, receiptId: receipt.id, supplier: purchase.supplier, expectedDate,
        receivedDate: receipt.received_date, quantity, daysLate }]
      : [];
  });
}

/** Receipt events supply actual arrival dates; old offline copies retain their previous meaning. */
export function materialReceipts(purchase: MaterialPurchase): { quantity: number; date: string }[] {
  if (purchase.deliveries) return purchase.deliveries.map(row => ({ quantity: Number(row.quantity), date: row.received_date }));
  return Number(purchase.received_quantity) > 0 ? [{ quantity: Number(purchase.received_quantity), date: purchase.initial_received_date ?? purchase.purchase_date }] : [];
}

/** Actual arrival is independent of the invoice/purchase date, but cannot be in the future. */
export function validateActualReceiptDate(receivedDate: string) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(receivedDate) || !Number.isFinite(Date.parse(receivedDate)) || new Date(receivedDate).toISOString().slice(0, 10) !== receivedDate) throw new Error("Enter the date the materials arrived on site.");
  if (receivedDate > today) throw new Error("Received date cannot be in the future.");
}

export function validatePurchaseDelivery(choice: string, purchaseDate: string, receivedDate: string, quantity: number, partial: number) {
  const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  if (!["awaiting", "partial", "received"].includes(choice)) throw new Error("Choose a delivery status.");
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  if (!validDate(purchaseDate) || purchaseDate > today) throw new Error("Purchase date cannot be in the future.");
  if (choice !== "awaiting") validateActualReceiptDate(receivedDate);
  if (choice === "partial" && (!Number.isFinite(partial) || partial <= 0 || partial >= quantity || Math.abs(partial * 1000 - Math.round(partial * 1000)) > 0.000001)) throw new Error("For a partial delivery, enter the quantity received, greater than zero and less than the purchased quantity.");
  return { received_quantity: choice === "awaiting" ? 0 : choice === "partial" ? partial : quantity,
    initial_received_date: choice === "awaiting" ? null : receivedDate };
}

export type PurchaseLine = Pick<
  MaterialPurchase,
  "material_name" | "unit" | "quantity" | "unit_price" | "received_quantity"
>;

export type MaterialPurchaseItemInput = {
  particular: string;
  description: string;
  price: number;
  invoice_number?: string;
  receipt_url?: string;
  receipt_path?: string;
};

export function stockBalance(opening: number, received: number, used: number) {
  return Math.round((opening + received - used) * 1000) / 1000;
}

export function validateMaterialPurchaseItems(items: unknown): MaterialPurchaseItemInput[] {
  if (!Array.isArray(items) || !items.length || items.length > 100) {
    throw new Error("Enter between 1 and 100 purchase items.");
  }
  return items.map((row) => {
    const particular = String(row?.particular ?? "").trim();
    const description = String(row?.description ?? "").trim();
    const price = Number(row?.price);
    const invoiceNumber = String(row?.invoice_number ?? "").trim();
    const receiptUrl = String(row?.receipt_url ?? "").trim();
    const receiptPath = String(row?.receipt_path ?? "").trim();

    if (!particular || particular.length > 200) {
      throw new Error("Enter a valid Particular (1-200 characters).");
    }
    if (
      !Number.isFinite(price) ||
      price <= 0 ||
      price > 1e9 ||
      Math.abs(price * 100 - Math.round(price * 100)) > 0.001
    ) {
      throw new Error("Enter a valid positive price with up to 2 decimal places.");
    }
    if (description.length > 500) {
      throw new Error("Description must not exceed 500 characters.");
    }
    if (invoiceNumber.length > 100) {
      throw new Error("Invoice # must not exceed 100 characters.");
    }

    return {
      particular,
      description,
      price,
      invoice_number: invoiceNumber,
      receipt_url: receiptUrl,
      receipt_path: receiptPath,
    };
  });
}

export function validatePurchaseLines(value: unknown): PurchaseLine[] {
  if (!Array.isArray(value) || !value.length || value.length > 100) {
    throw new Error("Enter between 1 and 100 material items.");
  }
  return value.map((row) => {
    const name = String(row?.material_name ?? "").trim();
    const unit = String(row?.unit ?? "").trim();
    const quantity = Number(row?.quantity);
    const price = Number(row?.unit_price);
    const received = Number(row?.received_quantity);
    if (
      !name ||
      name.length > 200 ||
      !unit ||
      unit.length > 40 ||
      ![quantity, price, received].every(Number.isFinite) ||
      quantity <= 0 ||
      price < 0 ||
      received < 0 ||
      received > quantity ||
      quantity > 1e9 ||
      price > 1e9 ||
      Math.abs(quantity * 1000 - Math.round(quantity * 1000)) > 0.001 ||
      Math.abs(received * 1000 - Math.round(received * 1000)) > 0.001 ||
      Math.abs(price * 100 - Math.round(price * 100)) > 0.001
    ) {
      throw new Error(
        "Enter a material, unit, positive quantity, nonnegative price, and received quantity between zero and purchased quantity. Use up to 3 quantity decimals and 2 price decimals."
      );
    }
    return {
      material_name: name,
      unit,
      quantity,
      unit_price: price,
      received_quantity: received,
    };
  });
}

export type MaterialStockStatus = "available" | "low_stock" | "out_of_stock" | "over_issued";

// Counted items/containers use whole-unit warning levels. Measured and custom
// units retain fractional demand, rounded up to the supported three decimals.
const WHOLE_MATERIAL_UNITS = new Set([
  "pc", "pcs", "piece", "pieces", "no", "nos", "number", "numbers", "ea", "each",
  "set", "sets", "lot", "lots", "bag", "bags", "box", "boxes", "roll", "rolls",
  "sheet", "sheets", "length", "lengths", "pair", "pairs", "unit", "units",
  "pack", "packs", "bundle", "bundles",
]);

export function getMaterialLowStockThreshold(plannedDemand: number, unit = ""): number {
  if (plannedDemand <= 0) return 0;
  return WHOLE_MATERIAL_UNITS.has(unit.trim().toLowerCase().replace(/\.+$/, ""))
    ? Math.ceil(Number(plannedDemand.toFixed(9)))
    : Math.ceil(Number(plannedDemand.toFixed(9)) * 1000) / 1000;
}

export function getMaterialStockStatus(
  received: number,
  used: number,
  plannedThreshold: number | null = null,
  unit = ""
): {
  status: MaterialStockStatus;
  balance: number;
  label: string;
  badgeStyle: string;
} {
  const balance = Math.round((received - used) * 1000) / 1000;

  if (balance < 0) {
    return {
      status: "over_issued",
      balance,
      label: "Over-issued",
      badgeStyle: "bg-red-50 text-red-600",
    };
  }

  if (balance === 0) {
    return {
      status: "out_of_stock",
      balance,
      label: "Out of stock",
      badgeStyle: "bg-red-50 text-red-600",
    };
  }

  const threshold = plannedThreshold === null ? 0 : getMaterialLowStockThreshold(plannedThreshold, unit);
  const isLowStock = threshold > 0 && balance <= threshold;

  if (isLowStock) {
    return {
      status: "low_stock",
      balance,
      label: "Low stock",
      badgeStyle: "bg-amber-50 text-amber-700",
    };
  }

  return {
    status: "available",
    balance,
    label: "Available",
    badgeStyle: "bg-emerald-50 text-emerald-700",
  };
}

export type MaterialStockItem = {
  key: string;
  name: string;
  unit: string;
  purchased: number;
  received: number;
  used: number;
  balance: number;
  status: MaterialStockStatus;
  statusLabel: string;
  badgeStyle: string;
  lastReceived: string | null;
  lastUsed: string | null;
  lowStockThreshold?: number | null;
  replenishmentDays?: number | null;
  outstandingReceipts?: OutstandingMaterialReceipt[];
  lateReceipts?: LateMaterialReceipt[];
};

export function computeMaterialStocks(
  purchases: readonly MaterialPurchase[],
  usage: readonly { materialName: string; unit: string | null; quantity: number; entryDate: string }[]
): MaterialStockItem[] {
  const byKey = new Map<
    string,
    {
      key: string;
      name: string;
      unit: string;
      purchased: number;
      received: number;
      used: number;
      lastReceived: string | null;
      lastUsed: string | null;
    }
  >();

  for (const row of purchases) {
    const name = (row.material_name ?? "").trim();
    if (!name) continue;
    const unit = (row.unit ?? "").trim();
    const key = `${name.toLowerCase()}:${unit.toLowerCase()}`;
    let item = byKey.get(key);
    if (!item) {
      item = {
        key,
        name,
        unit,
        purchased: 0,
        received: 0,
        used: 0,
        lastReceived: null,
        lastUsed: null,
      };
      byKey.set(key, item);
    }
    const qty = Number(row.quantity) || 0;
    const rQty = Number(row.received_quantity ?? row.quantity) || 0;
    item.purchased += qty;
    item.received += rQty;
    for (const receipt of materialReceipts(row)) {
      if (receipt.quantity > 0 && (!item.lastReceived || receipt.date > item.lastReceived)) item.lastReceived = receipt.date;
    }
  }

  for (const entry of usage) {
    const name = (entry.materialName ?? "").trim();
    if (!name) continue;
    const unit = (entry.unit ?? "").trim();
    const key = `${name.toLowerCase()}:${unit.toLowerCase()}`;
    let item = byKey.get(key);
    if (!item) {
      item = {
        key,
        name,
        unit,
        purchased: 0,
        received: 0,
        used: 0,
        lastReceived: null,
        lastUsed: null,
      };
      byKey.set(key, item);
    }
    item.used += Number(entry.quantity) || 0;
    if (!item.lastUsed || entry.entryDate > item.lastUsed) {
      item.lastUsed = entry.entryDate;
    }
  }

  return [...byKey.values()]
    .map((item) => {
      const matchingPurchases = purchases.filter(row => `${row.material_name.trim().toLowerCase()}:${row.unit.trim().toLowerCase()}` === item.key);
      const latest = matchingPurchases.reduce<MaterialPurchase | undefined>((current, row) => !current || row.id > current.id ? row : current, undefined);
      const threshold = latest?.planned_stock_threshold ?? null;
      const { status, balance, label, badgeStyle } = getMaterialStockStatus(
        item.received,
        item.used,
        threshold,
        item.unit
      );
      return {
        ...item,
        outstandingReceipts: matchingPurchases.filter(row => row.expected_delivery_date && Number(row.received_quantity ?? row.quantity) < Number(row.quantity))
          .map(row => ({ purchaseId: row.id, expectedDate: row.expected_delivery_date!, quantity: Math.round((Number(row.quantity) - Number(row.received_quantity)) * 1000) / 1000, supplier: row.supplier })),
        lateReceipts: matchingPurchases.flatMap(lateMaterialReceipts),
        lowStockThreshold: threshold === null ? null : getMaterialLowStockThreshold(threshold, item.unit),
        replenishmentDays: latest?.replenishment_days ?? null,
        balance,
        status,
        statusLabel: label,
        badgeStyle,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function summarizeMaterialStocks(stocks: readonly MaterialStockItem[]): {
  totalMaterials: number;
  availableMaterials: number;
  lowStockMaterials: number;
  outOfStockMaterials: number;
} {
  let available = 0;
  let lowStock = 0;
  let outOfStock = 0;

  for (const item of stocks) {
    if (item.status === "available") {
      available++;
    } else if (item.status === "low_stock") {
      lowStock++;
    } else {
      outOfStock++;
    }
  }

  return {
    totalMaterials: stocks.length,
    availableMaterials: available,
    // The "Low Stock Materials" overview card reflects low stocks and out of stocks / over-issued
    lowStockMaterials: lowStock + outOfStock,
    outOfStockMaterials: outOfStock,
  };
}
