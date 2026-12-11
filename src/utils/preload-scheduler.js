import { CLIENTS, isSingboxClient, isSingboxLx } from "../shared/model.js";
import { isObjectConfig } from "../shared/section-meta.js";

const PRIORITY_RANK = {
  high: 0,
  normal: 1,
  low: 2,
};

const SLOW_CONNECTION_TYPES = new Set(["slow-2g", "2g"]);

const VALID_CONFIG_PAGES = new Set([
  "general",
  "inbounds",
  "groups",
  "rules",
  "dns",
  "panel",
  "mitm",
  "preview",
]);

/**
 * Ordered config pages available for a client, matching AppSidebar navigation.
 */
export function clientConfigPages(client = "clash") {
  const safeClient = Object.hasOwn(CLIENTS, client) ? client : "clash";
  const pages = ["general"];
  if (isObjectConfig(safeClient)) pages.push("inbounds");
  pages.push("groups", "rules", "dns");
  if (isObjectConfig(safeClient)) pages.push("panel");
  if (CLIENTS[safeClient]?.mitm) pages.push("mitm");
  pages.push("preview");
  return pages;
}

/**
 * Returns the flat list of component entry keys needed to render a config page
 * synchronously without nested async waterfalls (including sing-box-lx).
 */
export function configRouteKeys(page = "general", client = "clash") {
  const safePage = VALID_CONFIG_PAGES.has(page) ? page : "general";
  const safeClient = Object.hasOwn(CLIENTS, client) ? client : "clash";
  const keys = [`view:${safePage}`];

  if (safePage === "general") {
    if (safeClient === "clash") keys.push("sub:general:clash");
    else if (isSingboxClient(safeClient)) {
      keys.push("sub:general:singbox");
      if (isSingboxLx(safeClient)) keys.push("sub:general:singbox-lx");
    } else if (safeClient === "xray") keys.push("sub:general:xray");
    else keys.push("sub:general:ios");
  } else if (safePage === "groups") {
    if (safeClient === "xray") {
      keys.push("sub:groups:xray");
    } else {
      keys.push("sub:groups:policy");
      if (isSingboxLx(safeClient)) keys.push("sub:groups:singbox-lx");
    }
  } else if (safePage === "dns") {
    if (isSingboxClient(safeClient)) keys.push("sub:dns:singbox");
    else if (safeClient === "clash") keys.push("sub:dns:clash");
    else if (safeClient === "xray") keys.push("sub:dns:xray");
    else keys.push("sub:dns:ios");
  } else if (safePage === "inbounds") {
    if (isSingboxClient(safeClient)) keys.push("sub:inbounds:singbox");
    else if (safeClient === "clash") keys.push("sub:inbounds:clash");
    else if (safeClient === "xray") keys.push("sub:inbounds:xray");
  } else if (safePage === "preview") {
    keys.push("comp:code-editor");
  }

  return keys;
}

/**
 * Returns false on Save-Data or 2G connections so background preloading never
 * competes with constrained mobile bandwidth. Explicit user intent preloads
 * (hover/focus/pointerdown) can still run independently.
 */
export function shouldAutoPreload(nav = globalThis.navigator) {
  const conn = nav?.connection;
  if (!conn) return true;
  if (conn.saveData === true) return false;
  if (conn.effectiveType && SLOW_CONNECTION_TYPES.has(conn.effectiveType)) {
    return false;
  }
  return true;
}

/**
 * Wraps a lazy loader (e.g. `() => import(...)`) with:
 * - promise deduplication for concurrent loads
 * - synchronous access (`get()`) once resolved
 * - automatic retry on transient failure
 */
export function createPreloadEntry(loader, { onLoaded } = {}) {
  let loaded = false;
  let value = null;
  let pending = null;

  function load() {
    if (loaded) return Promise.resolve(value);
    if (!pending) {
      pending = Promise.resolve()
        .then(() => loader())
        .then((mod) => {
          const resolved = mod && typeof mod === "object" && "default" in mod ? mod.default : mod;
          value = resolved;
          loaded = true;
          pending = null;
          onLoaded?.(resolved);
          return resolved;
        })
        .catch((err) => {
          pending = null;
          throw err;
        });
    }
    return pending;
  }

  return {
    load,
    isLoaded: () => loaded,
    isPending: () => Boolean(pending),
    get: () => (loaded ? value : null),
  };
}

function defaultScheduleIdle(cb) {
  if (typeof globalThis.requestIdleCallback === "function") {
    const id = globalThis.requestIdleCallback(cb, { timeout: 1200 });
    return { type: "idle", id };
  }
  const id = setTimeout(cb, 180);
  return { type: "timeout", id };
}

function defaultCancelIdle(handle) {
  if (!handle) return;
  if (handle.type === "idle" && typeof globalThis.cancelIdleCallback === "function") {
    globalThis.cancelIdleCallback(handle.id);
  } else {
    clearTimeout(handle.id);
  }
}

/**
 * Prioritized, concurrency-limited idle preload queue that yields between
 * micro-batches so background warming never starves user interaction.
 */
export function createIdlePreloadQueue({
  concurrency = 2,
  scheduleIdle = defaultScheduleIdle,
  cancelIdle = defaultCancelIdle,
  shouldRun = () => shouldAutoPreload(),
} = {}) {
  const maxBatch = Math.max(1, Number(concurrency) || 2);
  const queued = new Map(); // key -> { key, run, rank, order }
  const inFlight = new Set();
  const completed = new Set();
  let seq = 0;
  let idleHandle = null;
  let draining = false;
  let disposed = false;

  function normalizeRank(priority) {
    return Object.hasOwn(PRIORITY_RANK, priority) ? PRIORITY_RANK[priority] : PRIORITY_RANK.normal;
  }

  function scheduleNext() {
    if (disposed || draining || idleHandle || !queued.size) return;
    if (!shouldRun()) {
      queued.clear();
      return;
    }
    idleHandle = scheduleIdle(() => {
      idleHandle = null;
      void drainBatch();
    });
  }

  async function drainBatch() {
    if (disposed || draining || !queued.size) return;
    if (!shouldRun()) {
      queued.clear();
      return;
    }
    draining = true;
    const batch = Array.from(queued.values())
      .sort((a, b) => a.rank - b.rank || a.order - b.order)
      .slice(0, maxBatch);
    for (const item of batch) {
      queued.delete(item.key);
      inFlight.add(item.key);
    }
    try {
      await Promise.allSettled(
        batch.map(async (item) => {
          try {
            await item.run();
            completed.add(item.key);
          } catch {
            // Silently ignore background warm-up errors; real user actions retry cleanly.
          } finally {
            inFlight.delete(item.key);
          }
        }),
      );
    } finally {
      draining = false;
      if (!disposed && queued.size) {
        scheduleNext();
      }
    }
  }

  function enqueue(key, run, priority = "normal") {
    if (disposed || !key || typeof run !== "function") return false;
    if (!shouldRun()) return false;
    if (completed.has(key) || inFlight.has(key)) return false;
    const rank = normalizeRank(priority);
    const existing = queued.get(key);
    if (existing) {
      if (rank < existing.rank) {
        existing.rank = rank;
      }
      return false;
    }
    queued.set(key, { key, run, rank, order: ++seq });
    scheduleNext();
    return true;
  }

  function clearPending() {
    queued.clear();
    if (idleHandle) {
      cancelIdle(idleHandle);
      idleHandle = null;
    }
  }

  function dispose() {
    disposed = true;
    clearPending();
  }

  return {
    enqueue,
    clearPending,
    dispose,
    pendingCount: () => queued.size,
    completedCount: () => completed.size,
  };
}
