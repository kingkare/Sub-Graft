import { defineAsyncComponent, ref } from "vue";
import { CLIENTS, isSingboxClient } from "../shared/model.js";
import { loadSectionSync } from "../stores/subgraft/preview.js";
import { loadEditorCompletion } from "./editor-completion-loader.js";
import {
  clientConfigPages,
  configRouteKeys,
  createIdlePreloadQueue,
  createPreloadEntry,
} from "./preload-scheduler.js";

export const preloadVersion = ref(0);

function bumpPreloadVersion() {
  preloadVersion.value += 1;
}

function createAsyncEntry(loader) {
  const entry = createPreloadEntry(loader, { onLoaded: bumpPreloadVersion });
  let asyncComp = null;

  return {
    load: entry.load,
    isLoaded: entry.isLoaded,
    isPending: entry.isPending,
    getSync: entry.get,
    getComponent() {
      const resolved = entry.get();
      if (resolved) return resolved;
      asyncComp ??= defineAsyncComponent({
        loader: () => entry.load(),
        suspensible: false,
      });
      return asyncComp;
    },
  };
}

const ENTRIES = {
  // Top-level views
  "view:settings": createAsyncEntry(() => import("../views/SettingsView.vue")),
  "view:general": createAsyncEntry(() => import("../views/config/GeneralView.vue")),
  "view:groups": createAsyncEntry(() => import("../views/config/GroupsView.vue")),
  "view:rules": createAsyncEntry(() => import("../views/config/RulesView.vue")),
  "view:dns": createAsyncEntry(() => import("../views/config/DnsView.vue")),
  "view:inbounds": createAsyncEntry(() => import("../views/config/InboundsView.vue")),
  "view:panel": createAsyncEntry(() => import("../views/config/PanelView.vue")),
  "view:mitm": createAsyncEntry(() => import("../views/config/MitmView.vue")),
  "view:preview": createAsyncEntry(() => import("../views/config/PreviewView.vue")),

  // Client-specific subviews (flattened in parallel with parent config views)
  "sub:general:clash": createAsyncEntry(() => import("../views/config/general/ClashGeneral.vue")),
  "sub:general:singbox": createAsyncEntry(() => import("../views/config/general/SingboxGeneral.vue")),
  "sub:general:singbox-lx": createAsyncEntry(() => import("../views/config/general/SingboxLxGeneral.vue")),
  "sub:general:xray": createAsyncEntry(() => import("../views/config/general/XrayGeneral.vue")),
  "sub:general:ios": createAsyncEntry(() => import("../views/config/general/IosGeneral.vue")),

  "sub:dns:clash": createAsyncEntry(() => import("../views/config/dns/ClashDns.vue")),
  "sub:dns:singbox": createAsyncEntry(() => import("../views/config/dns/SingboxDns.vue")),
  "sub:dns:xray": createAsyncEntry(() => import("../views/config/dns/XrayDns.vue")),
  "sub:dns:ios": createAsyncEntry(() => import("../views/config/dns/IosDns.vue")),

  "sub:groups:policy": createAsyncEntry(() => import("../views/config/groups/PolicyGroupsView.vue")),
  "sub:groups:singbox-lx": createAsyncEntry(() => import("../views/config/groups/SingboxLxOutboundFields.vue")),
  "sub:groups:xray": createAsyncEntry(() => import("../views/config/groups/XrayOutboundsView.vue")),

  "sub:inbounds:clash": createAsyncEntry(() => import("../views/config/inbounds/ClashInbounds.vue")),
  "sub:inbounds:singbox": createAsyncEntry(() => import("../views/config/inbounds/SingboxInbounds.vue")),
  "sub:inbounds:xray": createAsyncEntry(() => import("../views/config/inbounds/XrayInbounds.vue")),

  // Shared editor component
  "comp:code-editor": createAsyncEntry(() => import("../components/subgraft/CodeEditor.vue")),
};

const commonModalsBundle = createPreloadEntry(
  () => import("../components/modals/common-modals.js"),
  { onLoaded: bumpPreloadVersion },
);

const editorModalsBundle = createPreloadEntry(
  () => import("../components/modals/editor-modals.js"),
  { onLoaded: bumpPreloadVersion },
);

function createBundleModalEntry(bundle, kind) {
  let asyncComp = null;
  const load = () => bundle.load().then((mod) => mod?.[kind] ?? null);
  return {
    load,
    isLoaded: () => bundle.isLoaded(),
    isPending: () => bundle.isPending(),
    getSync: () => (bundle.isLoaded() ? bundle.get()?.[kind] ?? null : null),
    getComponent() {
      const resolved = bundle.isLoaded() ? bundle.get()?.[kind] ?? null : null;
      if (resolved) return resolved;
      asyncComp ??= defineAsyncComponent({
        loader: load,
        suspensible: false,
      });
      return asyncComp;
    },
  };
}

const COMMON_MODAL_KINDS = [
  "source",
  "backend",
  "backend-welcome",
  "export",
  "rule-picker",
  "backup",
  "add-item",
  "reset-template",
  "template-picker",
  "save-template",
];

const EDITOR_MODAL_KINDS = ["nodes", "section-preview", "preview-edit"];
const EDITOR_MODAL_SET = new Set(EDITOR_MODAL_KINDS);

const MODAL_ENTRIES = {
  ...Object.fromEntries(
    COMMON_MODAL_KINDS.map((kind) => [kind, createBundleModalEntry(commonModalsBundle, kind)]),
  ),
  ...Object.fromEntries(
    EDITOR_MODAL_KINDS.map((kind) => [kind, createBundleModalEntry(editorModalsBundle, kind)]),
  ),
  qr: createAsyncEntry(() => import("../components/modals/QrModal.vue")),
};

function entryForKey(key) {
  return Object.hasOwn(ENTRIES, key) ? ENTRIES[key] : null;
}

function modalEntryFor(kind) {
  return Object.hasOwn(MODAL_ENTRIES, kind) ? MODAL_ENTRIES[kind] : null;
}

export function getSettingsViewComponent() {
  return ENTRIES["view:settings"].getComponent();
}

export function getConfigViewComponent(page) {
  const key = `view:${page}`;
  return (entryForKey(key) || ENTRIES["view:general"]).getComponent();
}

export function getSubComponent(key) {
  return entryForKey(key)?.getComponent() || null;
}

export function getConfigSubViewComponent(page, client) {
  const keys = configRouteKeys(page, client);
  const subKey = keys.find((key) => key.startsWith("sub:"));
  return subKey ? getSubComponent(subKey) : null;
}

export function getCodeEditorComponent() {
  return ENTRIES["comp:code-editor"].getComponent();
}

export function getModalComponent(kind) {
  return modalEntryFor(kind)?.getComponent() || null;
}

export function appRouteEntryKeys(appView, page = "general", client = "clash") {
  if (appView === "convert") return [];
  if (appView === "settings") return ["view:settings"];
  if (appView === "config") return configRouteKeys(page, client);
  return [];
}

export function isAppRouteLoaded(appView, page = "general", client = "clash") {
  const keys = appRouteEntryKeys(appView, page, client);
  return keys.every((key) => entryForKey(key)?.isLoaded() ?? true);
}

export function preloadAppRoute(appView, page = "general", client = "clash") {
  const keys = appRouteEntryKeys(appView, page, client);
  if (!keys.length) return Promise.resolve();
  return Promise.all(
    keys.map((key) => entryForKey(key)?.load()),
  );
}

export function isModalLoaded(kind) {
  if (!kind || kind === "turnstile") return true;
  const entry = modalEntryFor(kind);
  if (!entry) return true;
  if (!entry.isLoaded()) return false;
  if (EDITOR_MODAL_SET.has(kind)) {
    return ENTRIES["comp:code-editor"].isLoaded();
  }
  return true;
}

export function preloadModal(kind) {
  if (!kind || kind === "turnstile") return Promise.resolve();
  const entry = modalEntryFor(kind);
  if (!entry) return Promise.resolve();
  const tasks = [entry.load()];
  if (EDITOR_MODAL_SET.has(kind)) {
    tasks.push(ENTRIES["comp:code-editor"].load());
  }
  return Promise.all(tasks);
}

export function preloadCodeEditor() {
  return ENTRIES["comp:code-editor"].load();
}

export function preloadHeavyEditorModules() {
  return Promise.allSettled([
    loadSectionSync(),
    loadEditorCompletion(),
  ]);
}

async function warmCommonModals() {
  await commonModalsBundle.load();
}

async function warmEditorModals() {
  await Promise.allSettled([
    ENTRIES["comp:code-editor"].load(),
    editorModalsBundle.load(),
  ]);
}

let idleQueue = null;
let startTimer = null;
let startRaf = 0;
let startupSeq = 0;

function ensureIdleQueue() {
  if (!idleQueue) {
    idleQueue = createIdlePreloadQueue({ concurrency: 2 });
  }
  return idleQueue;
}

function enqueueClientPages(queue, client, { excludePage = "", priority = "normal" } = {}) {
  const safeClient = Object.hasOwn(CLIENTS, client) ? client : "clash";
  const pages = clientConfigPages(safeClient);
  for (const page of pages) {
    if (page === excludePage) continue;
    const keys = configRouteKeys(page, safeClient);
    const taskKey = `route:config:${safeClient}:${page}`;
    queue.enqueue(
      taskKey,
      () => Promise.all(keys.map((key) => entryForKey(key)?.load())),
      page === "general" && priority === "normal" ? "high" : priority,
    );
  }
}

/**
 * Starts balanced background preloading (1A) strictly after initial paint &
 * preset hydration have settled:
 * - High/Normal: shared light modals, editor modals + CodeEditor, QR modal,
 *   SettingsView, and all config pages for the currently active client.
 * - Heavy editing modules (`section-sync`, `editor-completion`) are warmed when
 *   the user is in or enters `config` view (or opens/focuses a code editor).
 * - Other clients' views/presets stay lazy until client-switch intent/selection.
 */
export function scheduleStartupIdlePreload({
  appView = "convert",
  page = "general",
  client = "clash",
  afterPromise = null,
} = {}) {
  stopIdlePreload();
  const seq = ++startupSeq;

  const kickoff = () => {
    if (seq !== startupSeq) return;
    const queue = ensureIdleQueue();
    if (appView === "config") {
      enqueueClientPages(queue, client, { excludePage: page, priority: "high" });
      queue.enqueue("comp:code-editor", () => ENTRIES["comp:code-editor"].load(), "high");
      queue.enqueue("bundle:modals-common", warmCommonModals, "high");
      queue.enqueue("bundle:modals-editor", warmEditorModals, "normal");
      queue.enqueue("view:settings", () => ENTRIES["view:settings"].load(), "normal");
      queue.enqueue("modal:qr", () => MODAL_ENTRIES.qr.load(), "low");
      queue.enqueue("heavy:section-sync", () => loadSectionSync(), "low");
      queue.enqueue("heavy:editor-completion", () => loadEditorCompletion(), "low");
      return;
    }

    if (appView === "settings") {
      queue.enqueue("bundle:modals-common", warmCommonModals, "high");
      queue.enqueue(
        `route:config:${client}:general`,
        () => preloadAppRoute("config", "general", client),
        "high",
      );
      queue.enqueue("bundle:modals-editor", warmEditorModals, "normal");
      queue.enqueue("modal:qr", () => MODAL_ENTRIES.qr.load(), "normal");
      enqueueClientPages(queue, client, { excludePage: "general", priority: "low" });
      return;
    }

    // Default initial view: "convert" (SubscriptionsView)
    queue.enqueue("bundle:modals-common", warmCommonModals, "high");
    queue.enqueue("bundle:modals-editor", warmEditorModals, "high");
    queue.enqueue("modal:qr", () => MODAL_ENTRIES.qr.load(), "high");
    queue.enqueue("view:settings", () => ENTRIES["view:settings"].load(), "normal");
    enqueueClientPages(queue, client, { priority: "normal" });
  };

  const afterPaint = () => {
    if (seq !== startupSeq) return;
    if (typeof globalThis.requestAnimationFrame === "function") {
      startRaf = globalThis.requestAnimationFrame(() => {
        startRaf = 0;
        if (seq !== startupSeq) return;
        startTimer = setTimeout(() => {
          startTimer = null;
          kickoff();
        }, 80);
      });
    } else {
      startTimer = setTimeout(() => {
        startTimer = null;
        kickoff();
      }, 80);
    }
  };

  if (afterPromise && typeof afterPromise.finally === "function") {
    afterPromise.finally(afterPaint);
  } else {
    afterPaint();
  }
}

/**
 * Warms config pages and heavy editing modules when entering `config` view or
 * switching to another client.
 */
export function warmClientConfigIdle(client, { activePage = "", includeHeavy = false } = {}) {
  const queue = ensureIdleQueue();
  enqueueClientPages(queue, client, { excludePage: activePage, priority: "normal" });
  queue.enqueue("comp:code-editor", () => ENTRIES["comp:code-editor"].load(), "normal");
  if (includeHeavy) {
    queue.enqueue("heavy:section-sync", () => loadSectionSync(), "low");
    queue.enqueue("heavy:editor-completion", () => loadEditorCompletion(), "low");
  }
}

export function resolveUiClientTarget(uiId, lastSingboxVariant = "singbox") {
  if (uiId === "singbox") {
    return isSingboxClient(lastSingboxVariant) ? lastSingboxVariant : "singbox";
  }
  return uiId;
}

export function stopIdlePreload() {
  startupSeq += 1;
  if (startRaf && typeof globalThis.cancelAnimationFrame === "function") {
    globalThis.cancelAnimationFrame(startRaf);
    startRaf = 0;
  }
  if (startTimer) {
    clearTimeout(startTimer);
    startTimer = null;
  }
  idleQueue?.dispose();
  idleQueue = null;
}
