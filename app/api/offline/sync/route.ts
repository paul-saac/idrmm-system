import type { NextRequest } from "next/server";
import { createHash } from "node:crypto";
import { getSessionProfile } from "@/lib/auth/session";
import { getProjectAccessLevel } from "@/lib/auth/project-access";
import { createClient } from "@/lib/supabase/server";
import { syncProjectStatusFromProgress } from "@/lib/projects/sync";
import { revalidateProjectLists, revalidateProjectPaths } from "@/lib/projects/revalidate";
import { sameOfflineOrigin, offlineHeaders as headers } from "@/lib/offline/http";
import { validOfflineSubmission } from "@/lib/offline/validate";
import { isLogPhotoImage, MAX_LOG_PHOTOS, MAX_LOG_PHOTO_BYTES, validateLogEvidence, type ProgressPhoto } from "@/lib/progress-logs/evidence";

export const dynamic = "force-dynamic";
export async function POST(request: NextRequest) {
  const contentType = request.headers.get("content-type") ?? "";
  const multipart = contentType.startsWith("multipart/form-data;");
  if (!sameOfflineOrigin(request) || !multipart && !contentType.startsWith("application/json"))
    return Response.json({ error: "Invalid synchronization request." }, { status: 403, headers });
  const profile = await getSessionProfile();
  if (!profile) return Response.json({ error: "Sign in again to synchronize." }, { status: 401, headers });
  // Bound the streamed body as well as Content-Length; never accept an unbounded upload.
  const reader = request.body?.getReader();
  if (!reader) return Response.json({ error: "Missing daily log." }, { status: 400, headers });
  const limit = 1024 * 1024 + (multipart ? MAX_LOG_PHOTOS * MAX_LOG_PHOTO_BYTES : 0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > limit) { await reader.cancel(); return Response.json({ error: "Daily log is too large." }, { status: 413, headers }); }
      chunks.push(chunk.value);
    }
    const body = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.length; }
    const form = multipart ? await new Response(body, { headers: { "Content-Type": contentType } }).formData() : null;
    const text = form ? form.get("submission") : new TextDecoder().decode(body);
    if (typeof text !== "string" || text.length > 1024 * 1024) return Response.json({ error: "Invalid daily log." }, { status: 400, headers });
    const submission: unknown = JSON.parse(text);
    if (!validOfflineSubmission(submission)) return Response.json({ error: "Check the saved daily log fields and work date." }, { status: 400, headers });
    if (submission.ownerId !== profile.id) return Response.json({ error: "Sign in with the account that recorded this offline entry." }, { status: 403, headers });
    const input = { ...submission.input };
    const evidence = validateLogEvidence(input.remarks, input.photos, submission.projectId);
    if (evidence.error) return Response.json({ error: evidence.error }, { status: 422, headers });
    const files = form?.getAll("photos") ?? [];
    if (files.length + (input.photos?.length ?? 0) > MAX_LOG_PHOTOS)
      return Response.json({ error: "Attach up to 6 photos per log." }, { status: 422, headers });
    for (const file of files) {
      if (typeof file === "string" || !(await isLogPhotoImage(file)))
        return Response.json({ error: "Choose valid JPG, PNG, or WebP photos up to 5 MB each." }, { status: 422, headers });
    }

    const db = await createClient();
    const storage = db.storage.from("progress-photos");
    const uploaded: ProgressPhoto[] = [];
    if (files.length && (await getProjectAccessLevel(submission.projectId)) !== "edit")
      return Response.json({ error: "Project edit permission is required." }, { status: 403, headers });
    for (const file of files as File[]) {
      const hash = createHash("sha256").update(new Uint8Array(await file.arrayBuffer())).digest("hex");
      const path = `${submission.projectId}/${profile.id}/${submission.id}-${uploaded.length}-${hash}`;
      const { error } = await storage.upload(path, file, { contentType: file.type, upsert: false });
      // The first upload may have completed before a connection interruption.
      if (error && (await storage.info(path)).error)
        return Response.json({ error: "Could not upload photos. Your daily log will retry safely." }, { status: 503, headers });
      uploaded.push({ path, name: file.name.slice(0, 200), type: file.type, size: file.size });
    }
    if (uploaded.length) input.photos = [...(input.photos ?? []), ...uploaded];
    const { data, error } = await db.rpc("synchronize_offline_progress", {
      p_id: submission.id, p_owner: submission.ownerId, p_project_id: submission.projectId,
      p_kind: submission.kind, p_item_id: submission.itemId, p_work_date: submission.workDate,
      p_captured_at: submission.capturedAt, p_expected_version: submission.expectedVersion, p_input: input,
    });
    if (error) {
      const status = error.code === "40001" ? 409 : error.code === "42501" ? 403 : error.code === "22023" || error.code === "22P02" || error.code === "23514" ? 422 : 503;
      if (status !== 503 && uploaded.length) await storage.remove(uploaded.map(photo => photo.path)).catch(() => {});
      return Response.json({ error: status === 503 ? "Synchronization is temporarily unavailable. Your offline entry is still saved on this device." : error.message }, { status, headers });
    }
    await syncProjectStatusFromProgress(submission.projectId);
    revalidateProjectPaths(submission.projectId); revalidateProjectLists();
    return Response.json(data, { headers });
  } catch (error) {
    if (error instanceof SyntaxError) return Response.json({ error: "The saved daily log could not be read. Review its details before retrying." }, { status: 400, headers });
    return Response.json({ error: "Could not confirm synchronization. The saved entry can be retried safely." }, { status: 503, headers });
  }
}
