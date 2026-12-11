import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import {
  clientConfigPages,
  configRouteKeys,
  createIdlePreloadQueue,
  createPreloadEntry,
  shouldAutoPreload,
} from "../src/utils/preload-scheduler.js";
import { fetchBuiltinPreset, prefetchBuiltinPreset } from "../src/utils/presets.js";
import { createSubGraftStore } from "../src/stores/index.js";

test("createPreloadEntry deduplicates concurrent loads, exposes sync access, and retries after transient failure", async () => {
  let calls = 0;
  let loadedCount = 0;
  let shouldFail = true;
  const fakeComponent = { name: "FakeView" };

  const entry = createPreloadEntry(
    async () => {
      calls += 1;
      await Promise.resolve();
      if (shouldFail) throw new Error("network down");
      return { default: fakeComponent };
    },
    {
      onLoaded: () => {
        loadedCount += 1;
      },
    },
  );

  assert.equal(entry.isLoaded(), false);
  assert.equal(entry.get(), null);

  await assert.rejects(() => entry.load(), /network down/);
  assert.equal(calls, 1);
  assert.equal(entry.isLoaded(), false);
  assert.equal(entry.isPending(), false);
  assert.equal(loadedCount, 0);

  shouldFail = false;
  const [a, b] = await Promise.all([entry.load(), entry.load()]);
  assert.equal(calls, 2);
  assert.equal(a, fakeComponent);
  assert.equal(b, fakeComponent);
  assert.equal(entry.isLoaded(), true);
  assert.equal(entry.get(), fakeComponent);
  assert.equal(loadedCount, 1);

  // Subsequent load resolves immediately from cache without invoking loader
  const c = await entry.load();
  assert.equal(c, fakeComponent);
  assert.equal(calls, 2);
});

test("shouldAutoPreload respects Save-Data and slow 2G connections", () => {
  assert.equal(shouldAutoPreload(undefined), true);
  assert.equal(shouldAutoPreload({}), true);
  assert.equal(shouldAutoPreload({ connection: { saveData: false, effectiveType: "4g" } }), true);
  assert.equal(shouldAutoPreload({ connection: { saveData: false, effectiveType: "3g" } }), true);
  assert.equal(shouldAutoPreload({ connection: { saveData: true, effectiveType: "4g" } }), false);
  assert.equal(shouldAutoPreload({ connection: { saveData: false, effectiveType: "2g" } }), false);
  assert.equal(shouldAutoPreload({ connection: { saveData: false, effectiveType: "slow-2g" } }), false);
});

test("createIdlePreloadQueue runs prioritized micro-batches, promotes priorities, ignores background errors, and disposes cleanly", async () => {
  const scheduled = [];
  const cancelled = [];
  const ran = [];
  let allowRun = true;

  const queue = createIdlePreloadQueue({
    concurrency: 2,
    scheduleIdle: (cb) => {
      const handle = { id: scheduled.length + 1, cb };
      scheduled.push(handle);
      return handle;
    },
    cancelIdle: (handle) => {
      cancelled.push(handle.id);
    },
    shouldRun: () => allowRun,
  });

  queue.enqueue("low-1", async () => { ran.push("low-1"); }, "low");
  queue.enqueue("norm-1", async () => { ran.push("norm-1"); }, "normal");
  queue.enqueue("high-1", async () => {
    ran.push("high-1");
    throw new Error("transient");
  }, "high");
  // Promote low-1 to high priority before first idle turn
  queue.enqueue("low-1", async () => { ran.push("low-1-dup"); }, "high");
  queue.enqueue("norm-2", async () => { ran.push("norm-2"); }, "normal");

  assert.equal(scheduled.length, 1);
  assert.equal(queue.pendingCount(), 4);

  // First idle turn runs up to 2 highest-priority items (high-1 and promoted low-1)
  scheduled[0].cb();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(ran, ["low-1", "high-1"]);
  assert.equal(queue.completedCount(), 1); // high-1 failed so not marked completed
  assert.equal(scheduled.length, 2);

  // Second idle turn runs norm-1 and norm-2
  scheduled[1].cb();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(ran, ["low-1", "high-1", "norm-1", "norm-2"]);
  assert.equal(queue.completedCount(), 3);
  assert.equal(queue.pendingCount(), 0);

  // Failed task can be re-enqueued explicitly; already completed task is skipped
  assert.equal(queue.enqueue("low-1", async () => { ran.push("low-1-again"); }, "high"), false);
  assert.equal(queue.enqueue("high-1", async () => { ran.push("high-1-retry"); }, "high"), true);
  assert.equal(scheduled.length, 3);

  // Disposing cancels pending idle handle and blocks new tasks
  queue.dispose();
  assert.deepEqual(cancelled, [3]);
  assert.equal(queue.enqueue("after-dispose", async () => {}), false);

  // Save-Data / slow network disables auto queueing cleanly
  allowRun = false;
  const blockedQueue = createIdlePreloadQueue({
    scheduleIdle: (cb) => ({ cb }),
    cancelIdle: () => {},
    shouldRun: () => allowRun,
  });
  assert.equal(blockedQueue.enqueue("blocked", async () => {}), false);
  assert.equal(blockedQueue.pendingCount(), 0);
});

test("configRouteKeys flattens nested client and sing-box-lx waterfalls and matches clientConfigPages", () => {
  assert.deepEqual(configRouteKeys("general", "clash"), ["view:general", "sub:general:clash"]);
  assert.deepEqual(configRouteKeys("general", "singbox"), ["view:general", "sub:general:singbox"]);
  assert.deepEqual(configRouteKeys("general", "singbox-lx"), [
    "view:general",
    "sub:general:singbox",
    "sub:general:singbox-lx",
  ]);
  assert.deepEqual(configRouteKeys("groups", "singbox-lx"), [
    "view:groups",
    "sub:groups:policy",
    "sub:groups:singbox-lx",
  ]);
  assert.deepEqual(configRouteKeys("groups", "xray"), ["view:groups", "sub:groups:xray"]);
  assert.deepEqual(configRouteKeys("dns", "loon"), ["view:dns", "sub:dns:ios"]);
  assert.deepEqual(configRouteKeys("inbounds", "loon"), ["view:inbounds"]);
  assert.deepEqual(configRouteKeys("inbounds", "xray"), ["view:inbounds", "sub:inbounds:xray"]);
  assert.deepEqual(configRouteKeys("preview", "clash"), ["view:preview", "comp:code-editor"]);
  assert.deepEqual(configRouteKeys("__proto__", "constructor"), ["view:general", "sub:general:clash"]);

  assert.deepEqual(clientConfigPages("clash"), [
    "general",
    "inbounds",
    "groups",
    "rules",
    "dns",
    "panel",
    "preview",
  ]);
  assert.deepEqual(clientConfigPages("loon"), [
    "general",
    "groups",
    "rules",
    "dns",
    "mitm",
    "preview",
  ]);
  assert.deepEqual(clientConfigPages("singbox-lx"), [
    "general",
    "inbounds",
    "groups",
    "rules",
    "dns",
    "panel",
    "preview",
  ]);
});

test("prefetchBuiltinPreset warms preset cache without redundant fetches and store.prefetchPreset respects onlyIfUnhydrated", async () => {
  const cache = new Map();
  let fetches = 0;
  const mockFetch = async () => {
    fetches += 1;
    return {
      ok: true,
      status: 200,
      async json() {
        return { general: { mixedPort: 7890 }, groups: [], rules: [] };
      },
    };
  };

  assert.equal(await prefetchBuiltinPreset("clash", "nonexistent", { fetchImpl: mockFetch, cache }), false);
  assert.equal(fetches, 0);

  assert.equal(await prefetchBuiltinPreset("clash", "simple", { fetchImpl: mockFetch, cache }), true);
  assert.equal(fetches, 1);

  const hydrated = await fetchBuiltinPreset("clash", "simple", { fetchImpl: mockFetch, cache });
  assert.equal(fetches, 1);
  assert.equal(hydrated.templateId, "simple");

  const origFetch = globalThis.fetch;
  let storeFetches = 0;
  globalThis.fetch = async () => {
    storeFetches += 1;
    return {
      ok: true,
      status: 200,
      async json() {
        return { general: {}, groups: [], rules: [] };
      },
    };
  };
  try {
    const store = createSubGraftStore();
    store.markClientHydrated("clash");
    // Already hydrated -> skipped when onlyIfUnhydrated is true
    assert.equal(await store.prefetchPreset("clash", "simple", { onlyIfUnhydrated: true }), false);
    assert.equal(storeFetches, 0);
    // Unhydrated client -> fetched once and cached
    assert.equal(await store.prefetchPreset("xray", "simple", { onlyIfUnhydrated: true }), true);
    assert.equal(storeFetches, 1);
    assert.equal(await store.prefetchPreset("xray", "simple", { onlyIfUnhydrated: true }), true);
    assert.equal(storeFetches, 1);
    store.dispose();
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("SFCs, modal transitions, and dist/index.html preserve silent preloading, first-open animations, and lean initial load", () => {
  const appVue = readFileSync(new URL("../src/App.vue", import.meta.url), "utf8");
  assert.match(appVue, /store\.state\.appView === 'config' && isTargetReady/);
  assert.match(appVue, /scheduleStartupIdlePreload\(/);
  assert.match(appVue, /stopIdlePreload\(\)/);
  assert.doesNotMatch(appVue, /defineAsyncComponent/);

  const modalHost = readFileSync(new URL("../src/components/modals/ModalHost.vue", import.meta.url), "utf8");
  assert.match(modalHost, /preloadModal\(kind\)/);
  assert.match(modalHost, /preloadHeavyEditorModules\(\)/);
  assert.doesNotMatch(modalHost, /defineAsyncComponent/);

  const uiModal = readFileSync(new URL("../src/components/ui/UiModal.vue", import.meta.url), "utf8");
  assert.match(uiModal, /:data-open="shown \? 'true' : 'false'"/);
  assert.match(uiModal, /void el\.offsetWidth;/);
  assert.match(uiModal, /requestAnimationFrame\(/);

  const motionCss = readFileSync(new URL("../src/styles/motion.css", import.meta.url), "utf8");
  assert.match(motionCss, /dialog\.subgraft-modal\[open\]\[data-open="true"\]/);
  assert.doesNotMatch(motionCss, /@starting-style/);

  const qrModal = readFileSync(new URL("../src/components/modals/QrModal.vue", import.meta.url), "utf8");
  assert.match(qrModal, /import qrcode from "qrcode-generator"/);
  assert.doesNotMatch(qrModal, /import\("qrcode-generator"\)/);

  const preloadJs = readFileSync(new URL("../src/utils/preload.js", import.meta.url), "utf8");
  assert.match(preloadJs, /editor-completion-loader\.js/);
  assert.doesNotMatch(preloadJs, /editor-helpers\.js/);

  for (const rel of [
    "../src/views/config/GeneralView.vue",
    "../src/views/config/DnsView.vue",
    "../src/views/config/GroupsView.vue",
    "../src/views/config/InboundsView.vue",
    "../src/views/config/general/SingboxGeneral.vue",
    "../src/views/config/groups/SingboxOutboundFields.vue",
    "../src/components/subgraft/NativeExtensionsPanel.vue",
    "../src/views/config/groups/XrayOutboundNodeCard.vue",
  ]) {
    const code = readFileSync(new URL(rel, import.meta.url), "utf8");
    assert.doesNotMatch(code, /defineAsyncComponent/, `${rel} should use shared preload registry`);
  }

  const distHtmlUrl = new URL("../dist/index.html", import.meta.url);
  if (existsSync(distHtmlUrl)) {
    const html = readFileSync(distHtmlUrl, "utf8");
    for (const lazyChunk of [
      "common-modals",
      "editor-modals",
      "CodeEditor",
      "QrModal",
      "section-sync",
      "editor-completion",
      "SettingsView",
    ]) {
      assert.doesNotMatch(html, new RegExp(lazyChunk), `dist/index.html must not eagerly preload ${lazyChunk}`);
    }
  }
});
