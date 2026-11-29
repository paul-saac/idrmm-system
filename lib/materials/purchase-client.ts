import type { MaterialPurchase } from "./purchases-model";

type PurchaseResult = { success?: boolean; error?: string; purchases?: MaterialPurchase[]; purchase?: MaterialPurchase };

/** Return the committed data without waiting for a server-action workspace render. */
async function mutate(projectId: number, operation: string, form: FormData, id?: number): Promise<PurchaseResult> {
  form.set("operation", operation);
  if (id !== undefined) form.set("purchaseId", String(id));
  try {
    const response = await fetch(`/api/projects/${projectId}/material-purchases`, { method: "POST", body: form, credentials: "same-origin", cache: "no-store" });
    const result = await response.json() as PurchaseResult;
    if (!response.ok || !result.success) return { error: result.error || "Could not confirm the change. Your entries have been kept; please retry." };
    return result;
  } catch {
    // Never automatically retry a purchase: a lost response may follow a commit.
    return { error: "Could not confirm the change. Check the purchases list before retrying." };
  }
}

export const saveMaterialPurchase = (projectId: number, form: FormData) => mutate(projectId, "create", form);
export const editMaterialPurchase = (projectId: number, id: number, form: FormData) => mutate(projectId, "edit", form, id);
export const deleteMaterialPurchase = (projectId: number, id: number) => mutate(projectId, "delete", new FormData(), id);
export function recordMaterialDelivery(projectId: number, id: number, input: { quantity: number; previous: number; date: string; requestId: string }) {
  const form = new FormData();
  for (const [key, value] of Object.entries(input)) form.set(key, String(value));
  return mutate(projectId, "receive", form, id);
}
