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
}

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
  lastError?: string
): Promise<QueuedSosItem> {
  const item: QueuedSosItem = {
    clientId: payload.clientId,
    payload: {
      ...payload,
      queuedOffline: true,
      clientCreatedAt: payload.clientCreatedAt ?? new Date().toISOString(),
    },
    attempts: 1,
    lastError,
    queuedAt: new Date().toISOString(),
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
  lastError: string
): Promise<void> {
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_QUEUE, "readwrite");
    tx.objectStore(STORE_QUEUE).put({
      ...item,
      attempts: item.attempts + 1,
      lastError,
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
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
      throw new Error(`Server responded ${res.status}`);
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

  try {
    const result = await postSosWithTimeout(payload, options.timeoutMs ?? 4500);
    return {
      mode: "sent",
      incident: result.incident,
      nearestResources: result.nearestResources ?? [],
    };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Weak signal timeout";
    const queuedItem = await enqueueSosLocally(payload, message);
    return {
      mode: "queued",
      queuedItem,
      reason: `Network unstable (${message}) — saved locally for auto-sync`,
    };
  }
}

export async function flushOfflineSosQueue(options: {
  simulateLowSignal?: boolean;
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

  const items = await getQueuedSosItems();
  const syncedIncidents: SosIncident[] = [];

  for (const item of items) {
    try {
      const res = await postSosWithTimeout(
        { ...item.payload, queuedOffline: true },
        6000
      );
      await removeQueuedSosItem(item.clientId);
      syncedIncidents.push(res.incident);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Sync failed";
      await updateQueuedAttempt(item, msg);
    }
  }

  const remaining = await getQueuedSosItems();
  return {
    syncedCount: syncedIncidents.length,
    remainingCount: remaining.length,
    syncedIncidents,
  };
}
