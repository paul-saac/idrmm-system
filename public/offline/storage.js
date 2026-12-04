import { offlineStockLimits, offlineStockError } from "./material-stock.js";
// Shared by the browser-only workspace and the signed-in Next.js application.
// Store data, never passwords/access tokens or authenticated HTML responses.
const DATABASE = "idrmm-offline-v1";
let opened;
const listeners = new Set();
let channel;
function changed() {
  listeners.forEach(fn => fn());
  if (typeof window !== "undefined") window.dispatchEvent(new Event("idrmm-offline-change"));
  channel?.postMessage("changed");
}
export function subscribeOffline(fn) {
  listeners.add(fn);
  if (typeof BroadcastChannel !== "undefined" && !channel) {
    channel = new BroadcastChannel("idrmm-offline");
    channel.onmessage = () => listeners.forEach(listener => listener());
  }
  return () => listeners.delete(fn);
}
function database() {
  if (!opened) opened = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      for (const name of ["projects", "outbox", "drafts", "settings"]) request.result.createObjectStore(name, { keyPath: "id" });
    };
    request.onsuccess = () => { request.result.onversionchange = () => { request.result.close(); opened = null; }; resolve(request.result); };
    request.onerror = () => { opened = null; reject(request.error); };
    request.onblocked = () => { opened = null; reject(new Error("Close other IDRMM tabs and try again.")); };
  });
  return opened;
}
async function transaction(stores, write, run) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, write ? "readwrite" : "readonly");
    let value;
    tx.oncomplete = () => resolve(value);
    tx.onerror = () => reject(tx.error || new Error("Could not save on this device."));
    tx.onabort = () => reject(tx.error || new Error("Could not save on this device."));
    run(tx, result => { value = result; });
  });
}
export const localGet = (store, id) => transaction([store], false, (tx, done) => { const request = tx.objectStore(store).get(id); request.onsuccess = () => done(request.result); });
export const localAll = store => transaction([store], false, (tx, done) => { const request = tx.objectStore(store).getAll(); request.onsuccess = () => done(request.result); });
export async function localPut(store, value) { await transaction([store], true, tx => tx.objectStore(store).put(value)); changed(); }
export async function localDelete(store, id) { await transaction([store], true, tx => tx.objectStore(store).delete(id)); changed(); }
export const projectKey = (owner, project) => `${owner}:${project}`;
export const draftKey = (owner, project, item, date) => `${owner}:${project}:${item}:${date}`;
export const manilaDate = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Manila" });
export const activeOfflineOwner = () => localGet("settings", "owner");
export async function activateOfflineOwner(id) {
  const current = await activeOfflineOwner();
  if (current?.ownerId !== id || current?.locked) await localPut("settings", { id: "owner", ownerId: id, locked: false });
}
export async function lockOfflineWorkspace() {
  const current = await activeOfflineOwner();
  if (current) await localPut("settings", { ...current, locked: true });
}
export async function registerOfflineWorker() {
  if (!window.isSecureContext || !("serviceWorker" in navigator)) throw new Error("Offline logging requires HTTPS and a supported browser.");
  await navigator.serviceWorker.register("/offline-sw.js", { scope: "/", updateViaCache: "none" });
  const registration = await navigator.serviceWorker.ready;
  if (!registration.active) throw new Error("The offline workspace is not ready. Retry in a moment.");
  // A handshake verifies the full shell cache before announcing readiness.
  await new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timeout = setTimeout(() => reject(new Error("Could not prepare the offline screen. Retry.")), 15000);
    channel.port1.onmessage = event => { clearTimeout(timeout); channel.port1.close(); if (event.data?.ready) resolve(); else reject(new Error("The offline screen is incomplete. Retry while online.")); };
    registration.active.postMessage({ type: "OFFLINE_READY" }, [channel.port2]);
  });
}
export async function prepareOfflineProject(projectId, workDate, expectedOwnerId) {
  await registerOfflineWorker();
  const response = await fetch(`/api/offline/projects/${projectId}${workDate ? `?workDate=${encodeURIComponent(workDate)}` : ""}`, { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(30000) });
  if (!response.ok) { const result = await response.json().catch(() => ({})); throw new Error(result.error || "Could not prepare this project. Sign in and retry."); }
  const project = await response.json();
  if (expectedOwnerId) {
    const owner = await activeOfflineOwner();
    if (owner?.locked || owner?.ownerId !== expectedOwnerId || project.ownerId !== expectedOwnerId)
      throw new Error("Sign in with the account that saved this offline project.");
  }
  const previous = await localGet("projects", projectKey(project.ownerId, project.id));
  const dated = Object.fromEntries(Object.entries(project.states).map(([key, value]) => [`${key}:${project.workDate}`, value]));
  await localPut("projects", { ...project, id: projectKey(project.ownerId, project.id), projectId: project.id,
    availableFrom: [previous?.availableFrom ?? project.workDate, project.workDate].sort()[0],
    states: { ...previous?.states, ...project.states, ...dated },
    totals: Object.fromEntries(Object.entries(project.states).map(([key, value]) => [key, value.totalQuantity])) });
  await activateOfflineOwner(project.ownerId);
  // Best effort; browsers can refuse persistent storage, so show save failures.
  try { await navigator.storage?.persist?.(); } catch { /* No persistence guarantee. */ }
  return project;
}

export async function queueOfflineLog(project, item, workDate, input, expectedVersion, replacesId) {
  const owner = await activeOfflineOwner();
  if (owner?.locked || owner?.ownerId !== project.ownerId) throw new Error("Sign in with the original account before preparing offline work.");
  if (workDate < (project.availableFrom ?? project.workDate) || workDate > manilaDate()) throw new Error("Choose a work date between the download date and today.");
  const { photoFiles = [], ...values } = structuredClone(input);
  const queued = { id: crypto.randomUUID(), ownerId: project.ownerId, projectId: project.projectId ?? project.id,
    kind: item.kind, itemId: item.id, workDate, capturedAt: new Date().toISOString(), expectedVersion, input: values, photoFiles, status: "pending", attempted: false };
  let duplicate = false, stockError = null;
  await transaction(["outbox", "drafts"], true, tx => {
    const request = tx.objectStore("outbox").getAll();
    request.onsuccess = () => {
      duplicate = request.result.some(row => row.ownerId === queued.ownerId && row.projectId === queued.projectId && row.kind === queued.kind && row.itemId === queued.itemId && row.workDate === queued.workDate && row.status !== "synced" && !(row.id === replacesId && row.status === "needs-review"));
      if (duplicate) return;
      stockError = offlineStockError(offlineStockLimits(project, request.result, item.key, workDate), input);
      if (stockError) return;
      if (replacesId) {
        const old = request.result.find(row => row.id === replacesId && row.status === "needs-review" && row.ownerId === queued.ownerId && row.projectId === queued.projectId && row.kind === queued.kind && row.itemId === queued.itemId && row.workDate === queued.workDate);
        if (!old) { duplicate = true; return; }
        tx.objectStore("outbox").delete(replacesId);
      }
      tx.objectStore("outbox").add(queued);
      tx.objectStore("drafts").delete(draftKey(queued.ownerId, queued.projectId, `${item.kind}-${item.id}`, workDate));
    };
  });
  if (duplicate) throw new Error("A saved entry for this task and date is already awaiting synchronization. Review it in Saved entries.");
  if (stockError) throw new Error(stockError);
  changed();
  return queued;
}

async function claim(id, storeName = "outbox") {
  return transaction([storeName], true, (tx, done) => {
    const store = tx.objectStore(storeName), request = store.get(id);
    request.onsuccess = () => {
      const row = request.result;
      if (!row || ["synced", "needs-review"].includes(row.status) || row.leaseUntil > Date.now()) return done(null);
      const next = { ...row, status: "syncing", attempted: true, leaseUntil: Date.now() + 150000 };
      store.put(next); done(next);
    };
  });
}
let running = false, retryAfter = 0, failures = 0;
const awaitingSync = row => ["pending", "syncing", "auth-required"].includes(row.status);

export async function listOfflinePurchases(ownerId) {
  return (await localAll("settings")).filter(row => row.id.startsWith("purchase:") && row.ownerId === ownerId);
}

export async function queueOfflinePurchase(project, date, items, replacesId) {
  const owner = await activeOfflineOwner();
  if (!project.canRecordPurchases || !owner || owner.locked || owner.ownerId !== project.ownerId)
    throw new Error("This account cannot record purchases for the offline project.");
  const batchId = crypto.randomUUID();
  const row = { id: `purchase:${batchId}`, batchId, ownerId: owner.ownerId, projectId: project.projectId, date, items,
    capturedAt: new Date().toISOString(), status: "pending" };
  const saved = await transaction(["settings"], true, (tx, done) => {
    const store = tx.objectStore("settings");
    if (!replacesId) { store.add(row); done(true); return; }
    const request = store.get(replacesId);
    request.onsuccess = () => {
      const previous = request.result;
      if (previous?.status !== "needs-review" || previous.ownerId !== row.ownerId || previous.projectId !== row.projectId) return done(false);
      store.add(row); store.delete(replacesId); done(true);
    };
  });
  if (!saved) throw new Error("This purchase changed in another tab. Reopen it before editing.");
  changed();
}

async function synchronizeOfflinePurchases(purchases) {
  const updatedProjects = new Set();
  try {
    for (const candidate of purchases.sort((a, b) => a.capturedAt.localeCompare(b.capturedAt))) {
      const row = await claim(candidate.id, "settings");
      if (!row) {
        const current = await localGet("settings", candidate.id);
        if (current && awaitingSync(current)) return false;
        continue;
      }
      changed();
      const form = new FormData();
      for (const [key, value] of Object.entries({ operation: "offline-create", ownerId: row.ownerId, batchId: row.batchId, date: row.date, itemsCount: row.items.length }))
        form.set(key, String(value));
      row.items.forEach(({ files, ...values }, index) => {
        for (const [key, value] of Object.entries(values)) form.set(`item_${index}_${key}`, String(value));
        for (const file of files) form.append(`item_${index}_receipt`, file, file.name);
      });
      try {
        const response = await fetch(`/api/projects/${row.projectId}/material-purchases`, { method: "POST", body: form,
          credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(120000) });
        const result = await response.json();
        if (response.ok && result.success && result.batchId === row.batchId && result.purchases?.length === row.items.length) {
          await localPut("settings", { ...row, status: "synced", leaseUntil: 0, error: undefined,
            items: row.items.map(item => ({ ...item, files: [] })) });
          updatedProjects.add(row.projectId);
          continue;
        }
        const status = response.status === 401 ? "auth-required" : [400, 403, 413, 422].includes(response.status) ? "needs-review" : "pending";
        await localPut("settings", { ...row, status, leaseUntil: 0, error: result.error || "Could not confirm synchronization." });
        if (status === "auth-required") return false;
        if (status === "pending") return false;
      } catch {
        await localPut("settings", { ...row, status: "pending", leaseUntil: 0, error: "Connection interrupted. Your purchase is saved and will retry safely." });
        return false;
      }
    }
    return true;
  } finally {
    for (const projectId of updatedProjects) {
      // Refresh confirmed inventory, when reachable, without reclassifying a saved purchase on failure.
      try { await prepareOfflineProject(projectId); } catch { /* The next download can refresh stock. */ }
      window.dispatchEvent(new CustomEvent("idrmm-offline-synced", { detail: { projectId } }));
    }
  }
}

export async function synchronizeOfflineLogs(force = false) {
  if (running || navigator.onLine === false || !force && Date.now() < retryAfter) return;
  running = true;
  try {
    // The signed-in portal and offline workspace can both reconnect at once.
    if (navigator.locks) {
      await navigator.locks.request("idrmm-offline-sync", { ifAvailable: true }, lock =>
        lock ? drainOfflineQueue() : undefined);
    } else {
      await drainOfflineQueue();
    }
  } finally { running = false; }
}

async function drainOfflineQueue() {
  try {
    const owner = await activeOfflineOwner();
    if (!owner || owner.locked) return;
    const pending = (await localAll("outbox")).filter(row => row.ownerId === owner.ownerId && awaitingSync(row)).sort((a, b) => a.workDate.localeCompare(b.workDate) || a.capturedAt.localeCompare(b.capturedAt));
    const settings = (await localAll("settings")).filter(row => row.ownerId === owner.ownerId && awaitingSync(row));
    const purchases = settings.filter(row => row.id.startsWith("purchase:"));
    const incidents = settings.filter(row => row.id.startsWith("incident:"));
    if (!pending.length && !purchases.length && !incidents.length) return;
    const session = await fetch("/api/offline/session", { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(10000) });
    if (session.status === 401) {
      for (const row of pending) if (row.status !== "auth-required") await localPut("outbox", { ...row, status: "auth-required", leaseUntil: 0, error: "Sign in again with the original account to synchronize." });
      for (const row of purchases) if (row.status !== "auth-required") await localPut("settings", { ...row, status: "auth-required", leaseUntil: 0, error: "Sign in again with the original account to synchronize." });
      return;
    }
    if (!session.ok) throw new Error("Connection unavailable.");
    const account = await session.json();
    if (account.id !== owner.ownerId) { await lockOfflineWorkspace(); return; }
    // Until the purchase receipt is confirmed, stock may be unavailable to a
    // daily log. Rejected purchases remain in review and logs are still
    // validated server-side against confirmed receipts.
    if (!await synchronizeOfflinePurchases(purchases)) throw new Error("Purchase synchronization will retry.");
    if ((await listOfflinePurchases(owner.ownerId)).some(awaitingSync)) return;
    for (const candidate of pending) {
      const row = await claim(candidate.id);
      if (!row) {
        const current = await localGet("outbox", candidate.id);
        if (current && awaitingSync(current)) return;
        continue;
      }
      changed();
      let response, result;
      try {
        const { photoFiles = [], ...submission } = row;
        let body = JSON.stringify(submission);
        let headers = { "Content-Type": "application/json" };
        if (photoFiles.length) {
          const form = new FormData();
          form.set("submission", body);
          for (const file of photoFiles) form.append("photos", file, file.name);
          body = form;
          headers = undefined;
        }
        response = await fetch("/api/offline/sync", { method: "POST", headers, credentials: "same-origin", cache: "no-store",
          body, signal: AbortSignal.timeout(photoFiles.length ? 120000 : 25000) });
        result = await response.json();
      } catch {
        await localPut("outbox", { ...row, status: "pending", leaseUntil: 0, error: "Connection interrupted. Your entry is saved and will retry safely." });
        throw new Error("Connection unavailable.");
      }
      if (response.ok) {
        // Only an explicit server receipt can turn a pending entry into Synced.
        if (result.id !== row.id || !result.state) {
          await localPut("outbox", { ...row, status: "pending", leaseUntil: 0, error: "Could not confirm synchronization. Your saved entry will retry safely." });
          throw new Error("Invalid synchronization receipt.");
        }
        await transaction(["outbox", "projects"], true, tx => {
          tx.objectStore("outbox").put({ ...row, photoFiles: [], status: "synced", leaseUntil: 0, error: undefined, synchronizedAt: new Date().toISOString() });
          const store = tx.objectStore("projects"), request = store.get(projectKey(row.ownerId, row.projectId));
          request.onsuccess = () => { if (request.result) store.put({ ...request.result,
            states: { ...request.result.states, [`${row.kind}-${row.itemId}:${row.workDate}`]: result.state },
            totals: { ...request.result.totals, [`${row.kind}-${row.itemId}`]: result.state.totalQuantity } }); };
        });
        changed();
        window.dispatchEvent(new CustomEvent("idrmm-offline-synced", { detail: { projectId: row.projectId } }));
      } else if ([400, 403, 409, 413, 422].includes(response.status)) {
        await localPut("outbox", { ...row, status: "needs-review", leaseUntil: 0, error: result.error || "Review this entry before retrying." });
      } else {
        await localPut("outbox", { ...row, status: response.status === 401 ? "auth-required" : "pending", leaseUntil: 0, error: result.error || "Synchronization is temporarily unavailable." });
        if (response.status === 401) return;
        throw new Error("Server unavailable.");
      }
    }
    await synchronizeOfflineIncidents(incidents, owner.ownerId);
    failures = 0; retryAfter = 0;
  } catch {
    retryAfter = Date.now() + Math.min(120000, 5000 * 2 ** Math.min(failures++, 5));
  }
}

export async function offlineEntryState(project, item, date) {
  const exact = project.states[`${item.key}:${date}`];
  if (exact) return { ...exact, totalQuantity: project.totals?.[item.key] ?? exact.totalQuantity };
  if (date === project.workDate && project.states[item.key]) return { ...project.states[item.key], totalQuantity: project.totals?.[item.key] ?? project.states[item.key].totalQuantity };
  return { version: null, totalQuantity: project.totals?.[item.key] ?? project.states[item.key]?.totalQuantity ?? 0, input: null };
}

export async function queueOfflineIncident(project, item, fields, files, draftId) {
  const owner = await activeOfflineOwner();
  if (!owner || owner.locked || owner.ownerId !== project.ownerId) throw new Error("Prepare this project with the original account first.");
  const row = { id: `incident:${crypto.randomUUID()}`, ownerId: owner.ownerId, projectId: project.projectId, itemId: item.id, kind: item.kind,
    taskName: item.name, fields, files, capturedAt: new Date().toISOString(), status: "pending" };
  await transaction(["settings"], true, tx => {
    const store = tx.objectStore("settings");
    store.add(row);
    store.delete(draftId);
  });
  changed();
}
async function synchronizeOfflineIncidents(rows, ownerId) {
  for (const candidate of rows.sort((a, b) => a.capturedAt.localeCompare(b.capturedAt))) {
    const row = await claim(candidate.id, "settings");
    if (!row) continue;
    const form = new FormData();
    for (const [key,value] of Object.entries(row.fields)) form.set(key,value);
    form.set("ownerId",ownerId); form.set("projectId",String(row.projectId));
    form.set("contextKind",row.kind); form.set("contextId",String(row.itemId)); form.set("offlineSubmissionId",row.id.slice(9));
    for (const file of row.files) form.append("attachments",file,file.name);
    try {
      const response = await fetch("/api/offline/incidents",{method:"POST",body:form,credentials:"same-origin",signal:AbortSignal.timeout(30000)});
      const result = await response.json();
      await localPut("settings",{...row,status:response.ok?"synced":"pending",leaseUntil:0,error:result.error,files:response.ok?[]:row.files});
      if (!response.ok) break;
    } catch (error) {
      await localPut("settings",{...row,status:"pending",leaseUntil:0,error:"Connection interrupted. Your incident report will retry."});
      throw error;
    }
  }
}
