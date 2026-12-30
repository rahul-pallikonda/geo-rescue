import { CreateSosInput, RescueResource, SosIncident } from "./types";

const DB_NAME = "geo-rescue-offline-v1";
const DB_VERSION = 1;
const STORE_QUEUE = "sos_queue";
const STORE_RESOURCES = "cached_resources";

export interface QueuedSosItem {
  clientId: string;
  payload: CreateSosInput;
  attempts: number;
  lastError?: string;
  queuedAt: string;
  nextRetryAt?: string;
  failedPermanently?: boolean;
}

class SosHttpError extends Error {
  readonly status: number;
  readonly retryable: boolean;

  constructor(status: number, message: string, retryable: boolean) {
    super(message);
    this.status = status;
    this.retryable = retryable;
  }
}

function computeBackoffMs(attempts: number): number {
  return Math.min(60_000, 2_000 * 2 ** Math.min(Math.max(0, attempts - 1), 5));
}

let activeFlushPromise: Promise<{
  syncedCount: number;
  remainingCount: number;
  syncedIncidents: SosIncident[];
}> | null = null;

export interface CachedResourcesRecord {
  key: string;
  lat: number;
  lng: number;
  resources: RescueResource[];
  updatedAt: string;
}

function openOfflineDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === "undefined" || !("indexedDB" in window)) {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const request = window.indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_QUEUE)) {
        db.createObjectStore(STORE_QUEUE, { keyPath: "clientId" });
      }
      if (!db.objectStoreNames.contains(STORE_RESOURCES)) {
        db.createObjectStore(STORE_RESOURCES, { keyPath: "key" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IDB open failed"));
  });
}

export async function enqueueSosLocally(
  payload: CreateSosInput,
  lastError?: string,
  options: { attempts?: number; nextRetryAt?: string } = {}
): Promise<QueuedSosItem> {
  const item: QueuedSosItem = {
    clientId: payload.clientId,
    payload: {
      ...payload,
      queuedOffline: true,
      clientCreatedAt: payload.clientCreatedAt ?? new Date().toISOString(),
    },
    attempts: options.attempts ?? 1,
    lastError,
    queuedAt: new Date().toISOString(),
    nextRetryAt: options.nextRetryAt,
  };

  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_QUEUE, "readwrite");
    tx.objectStore(STORE_QUEUE).put(item);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("Failed to queue SOS"));
  });
  db.close();
  return item;
}

export async function getQueuedSosItems(): Promise<QueuedSosItem[]> {
  try {
    const db = await openOfflineDb();
    const items = await new Promise<QueuedSosItem[]>((resolve, reject) => {
      const tx = db.transaction(STORE_QUEUE, "readonly");
      const req = tx.objectStore(STORE_QUEUE).getAll();
      req.onsuccess = () => resolve((req.result as QueuedSosItem[]) ?? []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return items.sort(
      (a, b) => new Date(a.queuedAt).getTime() - new Date(b.queuedAt).getTime()
    );
  } catch {
    return [];
  }
}

export async function removeQueuedSosItem(clientId: string): Promise<void> {
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_QUEUE, "readwrite");
    tx.objectStore(STORE_QUEUE).delete(clientId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function updateQueuedAttempt(
  item: QueuedSosItem,
  lastError: string,
  options: { permanent?: boolean } = {}
): Promise<QueuedSosItem> {
  const nextAttempts = item.attempts + 1;
  const permanent = Boolean(options.permanent);
  const updated: QueuedSosItem = {
    ...item,
    attempts: nextAttempts,
    lastError,
    failedPermanently: permanent,
    nextRetryAt: permanent
      ? undefined
      : new Date(Date.now() + computeBackoffMs(nextAttempts)).toISOString(),
  };

  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_QUEUE, "readwrite");
    tx.objectStore(STORE_QUEUE).put(updated);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
  return updated;
}

export async function cacheNearbyResources(
  lat: number,
  lng: number,
  resources: RescueResource[]
): Promise<void> {
  try {
    const db = await openOfflineDb();
    const record: CachedResourcesRecord = {
      key: "latest",
      lat,
      lng,
      resources,
      updatedAt: new Date().toISOString(),
    };
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_RESOURCES, "readwrite");
      tx.objectStore(STORE_RESOURCES).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Ignore storage quota issues in private mode
  }
}

export async function getCachedResources(): Promise<CachedResourcesRecord | null> {
  try {
    const db = await openOfflineDb();
    const record = await new Promise<CachedResourcesRecord | null>(
      (resolve, reject) => {
        const tx = db.transaction(STORE_RESOURCES, "readonly");
        const req = tx.objectStore(STORE_RESOURCES).get("latest");
        req.onsuccess = () =>
          resolve((req.result as CachedResourcesRecord | undefined) ?? null);
        req.onerror = () => reject(req.error);
      }
    );
    db.close();
    return record;
  } catch {
    return null;
  }
}

export async function postSosWithTimeout(
  payload: CreateSosInput,
  timeoutMs = 5000
): Promise<{
  incident: SosIncident;
  nearestResources: RescueResource[];
  deduplicated: boolean;
}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch("/api/sos", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!res.ok) {
      let detail = `Server responded ${res.status}`;
      try {
        const errBody = (await res.json()) as { error?: string };
        if (errBody?.error) {
          detail = errBody.error;
        }
      } catch {
        // Ignore non-JSON error bodies
      }
      const retryable =
        res.status >= 500 || res.status === 408 || res.status === 429;
      throw new SosHttpError(res.status, detail, retryable);
    }
    return (await res.json()) as {
      incident: SosIncident;
      nearestResources: RescueResource[];
      deduplicated: boolean;
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function dispatchOrQueueSos(
  payload: CreateSosInput,
  options: { simulateLowSignal?: boolean; timeoutMs?: number } = {}
): Promise<
  | {
      mode: "sent";
      incident: SosIncident;
      nearestResources: RescueResource[];
    }
  | {
      mode: "queued";
      queuedItem: QueuedSosItem;
      reason: string;
    }
> {
  const isOffline =
    typeof navigator !== "undefined" && navigator.onLine === false;

  if (options.simulateLowSignal || isOffline) {
    const reason = options.simulateLowSignal
      ? "Simulated 1-bar / dropped signal — stored safely in IndexedDB"
      : "Device offline — stored safely in IndexedDB";
    const queuedItem = await enqueueSosLocally(payload, reason);
    return { mode: "queued", queuedItem, reason };
  }

  // Write-ahead queue save before attempting network send so abrupt tab/power loss preserves the SOS
  const pendingItem = await enqueueSosLocally(payload, "Sending...", {
    attempts: 0,
  });

  try {
    const result = await postSosWithTimeout(payload, options.timeoutMs ?? 4500);
    await removeQueuedSosItem(payload.clientId);
    return {
      mode: "sent",
      incident: result.incident,
      nearestResources: result.nearestResources ?? [],
    };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Weak signal timeout";
    const permanent = err instanceof SosHttpError && !err.retryable;
    const queuedItem = await updateQueuedAttempt(pendingItem, message, {
      permanent,
    });
    return {
      mode: "queued",
      queuedItem,
      reason: permanent
        ? `Rejected by server (${message})`
        : `Network unstable (${message}) — saved locally for auto-sync`,
    };
  }
}

export async function flushOfflineSosQueue(options: {
  simulateLowSignal?: boolean;
  force?: boolean;
} = {}): Promise<{
  syncedCount: number;
  remainingCount: number;
  syncedIncidents: SosIncident[];
}> {
  if (
    options.simulateLowSignal ||
    (typeof navigator !== "undefined" && navigator.onLine === false)
  ) {
    const existing = await getQueuedSosItems();
    return {
      syncedCount: 0,
      remainingCount: existing.length,
      syncedIncidents: [],
    };
  }

  if (activeFlushPromise) {
    return activeFlushPromise;
  }

  activeFlushPromise = (async () => {
    const items = await getQueuedSosItems();
    const syncedIncidents: SosIncident[] = [];
    const nowMs = Date.now();

    for (const item of items) {
      if (!options.force) {
        if (item.failedPermanently) continue;
        if (item.nextRetryAt && new Date(item.nextRetryAt).getTime() > nowMs) {
          continue;
        }
      }

      try {
        const res = await postSosWithTimeout(
          { ...item.payload, queuedOffline: true },
          6000
        );
        await removeQueuedSosItem(item.clientId);
        syncedIncidents.push(res.incident);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Sync failed";
        const permanent = err instanceof SosHttpError && !err.retryable;
        await updateQueuedAttempt(item, msg, { permanent });
      }
    }

    const remaining = await getQueuedSosItems();
    return {
      syncedCount: syncedIncidents.length,
      remainingCount: remaining.length,
      syncedIncidents,
    };
  })();

  try {
    return await activeFlushPromise;
  } finally {
    activeFlushPromise = null;
  }
}
