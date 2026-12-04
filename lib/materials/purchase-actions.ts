"use server";

import { createClient } from "@/lib/supabase/server";
import { requireProjectAccess, requireProjectPurchaseAccess } from "@/lib/auth/project-access";
import { revalidateProjectPaths, revalidateReports } from "@/lib/projects/revalidate";
import { listMaterialPurchases } from "./purchases";
import { computeMaterialStocks, PURCHASE_EDIT_FIELDS, purchaseEditVersion, validateActualReceiptDate, validateExpectedReceiptDate, validatePurchaseDelivery, validatePurchaseLines, type MaterialPurchase } from "./purchases-model";
import { materialStocksForWorkDate } from "./usage-stock";
import { workDateError } from "@/lib/progress-logs/work-date";
import { purchaseFileError, PURCHASE_UPLOAD_MAX_BYTES, type PurchaseAttachment } from "./purchase-attachments";

export async function loadMaterialPurchases(projectId: number) {
  if (!(await requireProjectAccess(projectId, "view"))) throw new Error("Project access denied.");
  return listMaterialPurchases(projectId);
}

export async function loadMaterialUsageStocks(projectId: number, workDate?: string) {
  if (!(await requireProjectAccess(projectId, "view"))) throw new Error("Project access denied.");
  if (workDate && workDateError(workDate, new Date().toLocaleDateString("en-CA", {timeZone:"Asia/Manila"}))) throw new Error("Choose a valid work date.");
  const { listProgressMaterialUsage } = await import("./data");
  const [purchases, usage] = await Promise.all([listMaterialPurchases(projectId), listProgressMaterialUsage(projectId)]);
  return workDate ? materialStocksForWorkDate(purchases, usage, workDate) : computeMaterialStocks(purchases, usage);
}

export async function saveMaterialPurchase(projectId: number, form: FormData, offline?: { ownerId: string; batchId: string }) {
  try {
    const profile = await requireProjectPurchaseAccess(projectId, "record");
    if (!profile || offline && offline.ownerId !== profile.id) return { error: "Project access denied." };
    if (offline && !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(offline.batchId))
      return { error: "Invalid offline purchase identifier." };

    const date = String(form.get("date") ?? "").trim();
    if (
      !date ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date
    ) {
      return { error: "Enter a valid purchase date." };
    }

    const itemsCount = Number(form.get("itemsCount") ?? 0);
    const client = await createClient();
    const batchId = offline?.batchId ?? crypto.randomUUID();
    if (offline && (!Number.isSafeInteger(itemsCount) || itemsCount < 1 || itemsCount > 50))
      return { error: "Record between 1 and 50 material items per offline purchase." };
    const findOfflineBatch = async () => {
      const { data, error } = await client.from("material_purchases").select("*")
        .eq("batch_id", batchId).eq("project_id", projectId).eq("recorded_by", profile.id);
      if (error) return { error: "Could not confirm the offline purchase. It will retry safely.", retryable: true };
      if (!data?.length) return null;
      revalidateProjectPaths(projectId);
      revalidateReports();
      return { success: true, purchases: data.map(row => ({ ...row, amount: Number(row.price_amount ?? row.amount) })) };
    };
    if (offline) {
      const existing = await findOfflineBatch();
      if (existing) return existing;
    }
    const deliveryChoice = String(form.get("deliveryChoice") ?? "received");
    const receivedDate = String(form.get("receivedDate") ?? date);

    if (itemsCount > 0) {
      const rawItems: { supplier: string; invoice: string; material_name: string; unit: string; quantity: number; received_quantity: number; unit_price: number; initial_received_date: string | null; expected_delivery_date: string | null }[] = [];

      for (let i = 0; i < itemsCount; i++) {
        const supplier = String(form.get(`item_${i}_supplier`) ?? "").trim();
        const materialName = String(form.get(`item_${i}_material`) ?? "").trim();
        const unit = String(form.get(`item_${i}_unit`) ?? "").trim();
        const quantity = Number(form.get(`item_${i}_quantity`) ?? 0);
        const unitPrice = Number(form.get(`item_${i}_unitPrice`) ?? 0);
        const price = Number(form.get(`item_${i}_price`) ?? 0);
        const lead = Number(form.get(`item_${i}_replenishmentDays`));
        if (!Number.isInteger(lead) || lead < 1 || lead > 365) return { error: "Enter replenishment time between 1 and 365 working days." };
        const invoice = String(form.get(`item_${i}_invoice`) ?? "").trim();
        if (!supplier || supplier.length > 200 || invoice.length > 100) return { error: "Enter a valid supplier and invoice reference." };
        if (!Number.isFinite(price) || price <= 0 || price > 1e9 || Math.abs(price * 100 - Math.round(price * 100)) > 0.001) return { error: "Enter a valid positive Price with up to 2 decimal places." };
        const choice = String(form.get(`item_${i}_deliveryChoice`) ?? deliveryChoice);
        const expectedDate = validateExpectedReceiptDate(choice, date, String(form.get(`item_${i}_expectedDate`) ?? "").trim());
        const delivery = validatePurchaseDelivery(choice, date,
          String(form.get(`item_${i}_receivedDate`) || receivedDate), quantity, Number(form.get(`item_${i}_received`)));
        rawItems.push({ supplier, invoice, material_name: materialName, unit, quantity, unit_price: unitPrice, ...delivery, expected_delivery_date: expectedDate });
      }
      const lines = validatePurchaseLines(rawItems);

      const filesByItem = lines.map((_, i) => form.getAll(`item_${i}_receipt`).filter((file): file is File => typeof file === "object" && file.size > 0));
      for (const files of filesByItem) {
        const error = purchaseFileError(files);
        if (error) return { error };
      }
      if (filesByItem.flat().reduce((sum, file) => sum + file.size, 0) > PURCHASE_UPLOAD_MAX_BYTES) return { error: "Keep combined purchase attachments below 18 MB." };
      const uploadedPaths: string[] = [];
      let committed = false;
      let writeUncertain = false;
      try {
        const insertRows = [];
        for (let i = 0; i < lines.length; i++) {
          const item = lines[i];
          const attachments: PurchaseAttachment[] = [];
          for (const file of filesByItem[i]) {
            const extension = { "application/pdf": "pdf", "image/png": "png", "image/webp": "webp", "image/jpeg": "jpg" }[file.type];
            const path = `${projectId}/${profile.id}/${crypto.randomUUID()}.${extension}`;
            const { error } = await client.storage.from("purchase-receipts").upload(path, file, { contentType: file.type, upsert: false });
            if (error) return { error: `Could not upload "${file.name}". Your purchase has not been saved. Please try again.`, retryable: Boolean(offline) };
            uploadedPaths.push(path);
            const { data } = client.storage.from("purchase-receipts").getPublicUrl(path);
            attachments.push({ name: file.name.slice(0, 255), url: data.publicUrl, path, type: file.type, size: file.size });
          }

          insertRows.push({
            project_id: projectId,
            batch_id: batchId,
            line_number: i + 1,
            purchase_date: date,
            supplier: rawItems[i].supplier,
            invoice_number: rawItems[i].invoice,
            material_name: item.material_name,
            unit: item.unit,
            quantity: item.quantity,
            unit_price: item.unit_price,
            replenishment_days: Number(form.get(`item_${i}_replenishmentDays`)),
            received_quantity: item.received_quantity,
            initial_received_date: rawItems[i].initial_received_date,
            expected_delivery_date: rawItems[i].expected_delivery_date,
            price_amount: Number(form.get(`item_${i}_price`) ?? 0),
            receipt_url: attachments[0]?.url ?? "",
            receipt_path: attachments[0]?.path ?? "",
            ...(attachments.length ? { attachments } : {}),
            recorded_by: profile.id,
          });
        }

        // A lost database response may follow a successful commit; never remove its files.
        writeUncertain = true;
        const { data, error } = await client.from("material_purchases").insert(insertRows).select("*");
        let savedRows = data;
        if (error) {
          writeUncertain = !error.code || !/^[0-9A-Z]{5}$/.test(error.code);
          console.error("[saveMaterialPurchase] Insert failed:", error);
          if (offline) {
            if (error.code === "23505") {
              const existing = await findOfflineBatch();
              if (existing) return existing;
              return { error: "This purchase could not be confirmed. Check the project purchases before retrying.", retryable: true };
            }
            if (writeUncertain || !["22023", "23514", "22P02", "42501"].includes(error.code))
              return { error: "Could not confirm the offline purchase. It will retry safely.", retryable: true };
            return { error: error.code === "42501" ? "Project access denied." : error.message };
          }
          if (uploadedPaths.length) return { error: error.message?.includes("attachments")
            ? "Multiple purchase attachments require migration 0172. Apply it and retry; your draft is preserved."
            : "Could not save the purchase and its attachments. Please try again." };
          // Old deployments without receipt columns can still save purchases with no files.
          if (error.message?.includes("receipt_url") || error.message?.includes("receipt_path")) {
            const fallbackRows = insertRows.map(({ receipt_url: _url, receipt_path: _path, ...rest }) => rest);
            const { data: retryData, error: retryError } = await client.from("material_purchases").insert(fallbackRows).select("*");
            savedRows = retryData;
            if (retryError) {
              console.error("[saveMaterialPurchase] Fallback insert failed:", retryError);
              return {
                error: retryError.message?.includes("price_amount")
                  ? "Could not save the purchase because migration 0091 has not been applied. Run migration 0091 and try again."
                  : "Could not save purchases. Check migrations 0085, 0090, and 0091, then try again.",
              };
            }
          } else {
            return {
              error:
                error.code === "23505"
                  ? "This submission was already recorded. Refresh the purchases list."
                  : error.message?.includes("price_amount")
                    ? "Could not save the purchase because migration 0091 has not been applied. Run migration 0091 and try again."
                    : ["22023", "40001"].includes(error.code) ? error.message
                    : "Could not save purchases. Check that migration 0170 for delivery tracking is applied, then try again.",
            };
          }
        }

        committed = true;
        revalidateProjectPaths(projectId);
        revalidateReports();
        return { success: true, purchases: (savedRows ?? []).map(row => ({ ...row, amount: Number(row.price_amount ?? row.amount) })) };
      } finally {
        if (!committed && !writeUncertain && uploadedPaths.length) {
          try {
            const { error } = await client.storage.from("purchase-receipts").remove(uploadedPaths);
            if (error) console.error("Could not clean up uncommitted purchase attachments.");
          }
          catch { console.error("Could not clean up uncommitted purchase attachments."); }
        }
      }
    }

    // Legacy JSON lines fallback
    const supplier = String(form.get("supplier") ?? "").trim();
    const invoice = String(form.get("invoice") ?? "").trim();
    const batch = String(form.get("batch") ?? batchId);
    if (!supplier || supplier.length > 200 || invoice.length > 100) {
      return { error: "Enter a valid date, supplier and invoice reference." };
    }
    const lines = validatePurchaseLines(JSON.parse(String(form.get("lines") ?? "[]")));
    const deliveries = lines.map(line => validatePurchaseDelivery(line.received_quantity === 0 ? "awaiting" : line.received_quantity < line.quantity ? "partial" : "received", date, receivedDate, line.quantity, line.received_quantity));
    const { data, error } = await client.from("material_purchases").insert(
      lines.map((line, i) => ({
        ...line,
        ...deliveries[i],
        expected_delivery_date: validateExpectedReceiptDate(line.received_quantity < line.quantity ? "awaiting" : "received", date, String(form.get("expectedDate") ?? "").trim()),
        project_id: projectId,
        batch_id: batch,
        line_number: i + 1,
        purchase_date: date,
        supplier,
        invoice_number: invoice,
        recorded_by: profile.id,
      }))
    ).select("*");
    if (error) {
      return {
        error:
          error.code === "23505"
            ? "This submission was already recorded. Refresh the purchases list."
            : "Could not save purchases. Check migration 0085 and try again.",
      };
    }

    revalidateProjectPaths(projectId);
    revalidateReports();
    return { success: true, purchases: (data ?? []).map(row => ({ ...row, amount: Number(row.price_amount ?? row.amount) })) };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Could not save purchase." };
  }
}

/** Edit purchase details without replacing receipt events or recorded usage. */
export async function editMaterialPurchase(projectId: number, id: number, form: FormData) {
  try {
    if (!(await requireProjectPurchaseAccess(projectId))) return { error: "Project access denied." };
    if (!Number.isSafeInteger(id) || id <= 0) return { error: "Purchase not found." };
    const client = await createClient();
    const { data: current, error: readError } = await client.from("material_purchases").select("*, deliveries:material_purchase_receipts(*)")
      .eq("project_id", projectId).eq("id", id).maybeSingle();
    if (readError || !current) return { error: "Purchase not found or access denied." };
    if (String(form.get("originalVersion") ?? "") !== purchaseEditVersion(current as MaterialPurchase)) return { error: "This purchase has changed. Close and reopen Edit to use its latest values." };
    const date = String(form.get("date") ?? "").trim();
    // Reuse purchase-date validation; actual received dates are not editable here.
    validatePurchaseDelivery("awaiting", date, "", 1, 0);
    const supplier = String(form.get("item_0_supplier") ?? "").trim();
    const invoice = String(form.get("item_0_invoice") ?? "").trim();
    if (!supplier || supplier.length > 200 || invoice.length > 100) return { error: "Enter a valid supplier and invoice reference." };
    const quantity = Number(form.get("item_0_quantity"));
    if (quantity < Number(current.received_quantity)) return { error: "Purchased quantity cannot be less than the quantity already received." };
    const [line] = validatePurchaseLines([{ material_name: form.get("item_0_material"), unit: form.get("item_0_unit"), quantity,
      unit_price: Number(form.get("item_0_unitPrice")), received_quantity: Number(current.received_quantity) }]);
    if (Number(current.received_quantity) > 0 && (line.material_name !== current.material_name || line.unit !== current.unit)) {
      return { error: "Material and unit cannot be changed after materials have been received." };
    }
    const lead = Number(form.get("item_0_replenishmentDays"));
    if (!Number.isInteger(lead) || lead < 1 || lead > 365) return { error: "Enter replenishment time between 1 and 365 working days." };
    const outstanding = quantity > Number(current.received_quantity);
    const expected = outstanding ? validateExpectedReceiptDate("awaiting", date, String(form.get("item_0_expectedDate") ?? "").trim()) : current.expected_delivery_date;
    const amount = Math.round(quantity * line.unit_price * 100) / 100;
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1e9) return { error: "Enter a valid positive Price." };
    const patch = { purchase_date: date, supplier, invoice_number: invoice, material_name: line.material_name, unit: line.unit,
      quantity, unit_price: line.unit_price, price_amount: amount, replenishment_days: lead, expected_delivery_date: expected };
    let update = client.from("material_purchases").update(patch).eq("project_id", projectId).eq("id", id);
    // Compare-and-swap also protects against a receipt/edit arriving after the read.
    for (const key of PURCHASE_EDIT_FIELDS) update = current[key] == null ? update.is(key, null) : update.eq(key, current[key]);
    const { data, error } = await update.select("*, deliveries:material_purchase_receipts(*)").maybeSingle();
    if (error) return { error: ["22023", "23514", "40001", "42501", "55000"].includes(error.code) ? error.message : "Could not save purchase changes. Please try again." };
    if (!data) return { error: "This purchase has changed. Close and reopen Edit to use its latest values." };
    revalidateProjectPaths(projectId);
    revalidateReports();
    return { success: true, purchases: [{ ...data, amount: Number(data.price_amount ?? data.amount) } as MaterialPurchase] };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Could not save purchase changes. Please try again." };
  }
}

export async function deleteMaterialPurchase(projectId: number, id: number) {
  try {
    const profile = await requireProjectPurchaseAccess(projectId);
    if (!profile) return { error: "Project access denied." };

    const client = await createClient();
    const { error } = await client
      .from("material_purchases")
      .delete()
      .eq("id", id)
      .eq("project_id", projectId);

    if (error) {
      return { error: error.code === "22023" ? error.message : "Could not delete purchase record." };
    }

    revalidateProjectPaths(projectId);
    revalidateReports();
    return { success: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Could not delete purchase." };
  }
}

export async function updateMaterialReceipt(
  projectId: number,
  id: number,
  received: number,
  previous: number
) {
  return recordMaterialDelivery(projectId, id, { quantity: received - previous, previous,
    date: new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()), requestId: crypto.randomUUID() });
}

/** Append one actual delivery; do not replace received totals or count an order as stock. */
export async function recordMaterialDelivery(projectId: number, id: number, input: { quantity: number; previous: number; date: string; requestId: string }) {
  try {
    if (!(await requireProjectPurchaseAccess(projectId, "record"))) return { error: "Project access denied." };
    if (!Number.isSafeInteger(id) || id <= 0 || !Number.isFinite(input.quantity) || input.quantity <= 0 || input.quantity > 1e9 || Math.abs(input.quantity * 1000 - Math.round(input.quantity * 1000)) > 0.000001 || !/^\d{4}-\d{2}-\d{2}$/.test(input.date) || !/^[0-9a-f-]{36}$/i.test(input.requestId)) return { error: "Enter a valid delivery date and positive quantity with up to 3 decimal places." };
    validateActualReceiptDate(input.date);
    const client = await createClient();
    const { data, error } = await client.rpc("record_material_delivery", {
      p_project_id: projectId, p_purchase_id: id, p_quantity: input.quantity, p_previous: input.previous,
      p_received_date: input.date, p_request_id: input.requestId,
    });
    if (error) return { error: ["22023", "40001", "42501", "55000"].includes(error.code) ? error.message : "Could not save delivery. Check migration 0170 and retry." };
    if (!data) return { error: "The delivery could not be confirmed. Refresh and retry." };
    revalidateProjectPaths(projectId);
    revalidateReports();
    const purchase = data as MaterialPurchase;
    return { success: true, purchase: { ...purchase, amount: Number(purchase.price_amount ?? purchase.amount) } };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Could not save delivery. Please retry." };
  }
}

/** Update the latest purchase's material-level replenishment setting without a fake receipt. */
export async function updateMaterialReplenishment(projectId: number, name: string, unit: string, days: number) {
  if (!(await requireProjectPurchaseAccess(projectId))) return {error:"Project access denied."};
  if (!Number.isInteger(days) || days < 1 || days > 365) return {error:"Enter 1 to 365 working days."};
  const rows = await listMaterialPurchases(projectId);
  const latest = rows.filter(row => row.material_name.trim().toLowerCase() === name.trim().toLowerCase() && row.unit.trim().toLowerCase() === unit.trim().toLowerCase()).sort((a,b)=>b.id-a.id)[0];
  if (!latest) return {error:"Material purchase not found."};
  const client=await createClient();
  const {error}=await client.from("material_purchases").update({replenishment_days:days}).eq("id",latest.id).eq("project_id",projectId);
  if (error) return {error:"Could not save replenishment time. Check migration 0154 and retry."};
  revalidateProjectPaths(projectId);
  return {success:true};
}
