import type { NextRequest } from "next/server";
import { sameOfflineOrigin, offlineHeaders as headers } from "@/lib/offline/http";
import { saveMaterialPurchase, editMaterialPurchase, deleteMaterialPurchase, recordMaterialDelivery } from "@/lib/materials/purchase-actions";
import { getSessionProfile } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

/** Existing session/RLS-checked mutations, without coupling success to an RSC render. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!sameOfflineOrigin(request)) return Response.json({ error: "Invalid purchase request." }, { status: 403, headers });
  const projectId = Number((await params).id);
  if (!Number.isSafeInteger(projectId) || projectId <= 0) return Response.json({ error: "Invalid project." }, { status: 400, headers });
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.startsWith("multipart/form-data;")) return Response.json({ error: "Invalid purchase form." }, { status: 400, headers });
  // Match the 18 MB attachment allowance plus multipart fields, including chunked requests.
  const maximum = 20 * 1024 * 1024;
  if (Number(request.headers.get("content-length")) > maximum) return Response.json({ error: "Keep combined purchase attachments below 18 MB." }, { status: 413, headers });
  try {
    const reader = request.body?.getReader();
    if (!reader) return Response.json({ error: "Missing purchase form." }, { status: 400, headers });
    const chunks: Uint8Array[] = []; let size = 0;
    while (true) {
      const chunk = await reader.read(); if (chunk.done) break;
      size += chunk.value.length;
      if (size > maximum) { await reader.cancel(); return Response.json({ error: "Keep combined purchase attachments below 18 MB." }, { status: 413, headers }); }
      chunks.push(chunk.value);
    }
    const body = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.length; }
    const form = await new Response(body, { headers: { "Content-Type": contentType } }).formData();
    const operation = String(form.get("operation") ?? "");
    const id = Number(form.get("purchaseId"));
    if (!["create", "offline-create", "edit", "delete", "receive"].includes(operation) || !["create", "offline-create"].includes(operation) && (!Number.isSafeInteger(id) || id <= 0))
      return Response.json({ error: "Invalid purchase action." }, { status: 400, headers });
    if (operation === "offline-create") {
      const profile = await getSessionProfile();
      if (!profile) return Response.json({ error: "Sign in again to synchronize." }, { status: 401, headers });
      if (profile.id !== form.get("ownerId")) return Response.json({ error: "Sign in with the account that recorded this purchase." }, { status: 403, headers });
      const batchId = String(form.get("batchId") ?? "");
      const result = await saveMaterialPurchase(projectId, form, { ownerId: profile.id, batchId });
      const status = "retryable" in result && result.retryable ? 503 : result.error ? result.error === "Project access denied." ? 403 : 422 : 200;
      return Response.json({ ...result, batchId }, { status, headers });
    }
    // Each function enforces the operation-specific role, project access,
    // active session, database guards, and duplicate/concurrent receipt protection.
    const result = operation === "create" ? await saveMaterialPurchase(projectId, form)
      : operation === "edit" ? await editMaterialPurchase(projectId, id, form)
      : operation === "delete" ? await deleteMaterialPurchase(projectId, id)
      : await recordMaterialDelivery(projectId, id, { quantity: Number(form.get("quantity")), previous: Number(form.get("previous")), date: String(form.get("date") ?? ""), requestId: String(form.get("requestId") ?? "") });
    return Response.json(result, { status: result.error ? result.error === "Project access denied." ? 403 : 422 : 200, headers });
  } catch {
    return Response.json({ error: "Could not confirm the change. Check the purchases list before retrying." }, { status: 503, headers });
  }
}
