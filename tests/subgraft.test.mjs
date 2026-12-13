import test from "node:test";
import assert from "node:assert/strict";
import { createSubGraftStore, setPath } from "../src/stores/index.js";
import { STORAGE_KEY, dismissBackendPrompt, shouldShowBackendPrompt } from "../src/stores/subgraft/state.js";
import { createEditHistory } from "../src/utils/history.js";
import { isRemoteFragment } from "../src/utils/remote.js";
import {
  splitFieldLabel,
  plainLabel,
  ruleDisplayName,
  withAddRow,
} from "../src/utils/format-label.js";
import { availableNavItems, sectionName } from "../src/utils/nav.js";
import { EDITOR_THEMES } from "../src/shared/editor-themes.js";
import { tokenizeCode } from "../src/utils/editor-highlight.js";
import {
  CLIENTS,
  SUBSCRIPTION_MANUAL_ID,
  entryStateKey,
  isEntryEnabled,
  newProject,
  newRule,
  selectedTemplate,
  validateProject,
} from "../src/shared/model.js";
import { createPreset } from "../src/server/presets.mjs";

test("concurrent forced backend checks share one request but a later check is fresh", async (t) => {
  const store = createSubGraftStore();
  t.after(() => store.dispose());
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return Response.json({ ok: true, version: 2 });
  });
  await Promise.all([store.backendInfo(), store.backendInfo(undefined, true), store.backendInfo(undefined, true)]);
  assert.equal(calls, 1);
  await store.backendInfo(undefined, true);
  assert.equal(calls, 2);
});

test("changing a source URL removes only that membership, even if its refresh fails", async (t) => {
  const store = createSubGraftStore();
  t.after(() => store.dispose());
  const project = store.state.project;
  project.subscriptions = [
    { id: "one", name: "One", url: "https://one.example/old" },
    { id: "two", name: "Two", url: "https://two.example/" },
  ];
  project.clients.clash.nodes = [
    { name: "Old", _subIds: ["one"] },
    { name: "Shared", _subIds: ["one", "two"] },
    { name: "Manual", _subIds: ["one", SUBSCRIPTION_MANUAL_ID] },
  ];
  t.mock.method(globalThis, "fetch", async (url) => String(url).endsWith("/api/health")
    ? Response.json({ ok: true, version: 2 })
    : Response.json({ entries: [{ id: "one", error: "上游不可用" }] }));
  store.saveSource(0, { name: "One", url: "https://one.example/new" });
  await store.refreshSources(0);
  assert.deepEqual(project.clients.clash.nodes.map(({ name, _subIds }) => [name, _subIds]), [
    ["Shared", ["two"]], ["Manual", [SUBSCRIPTION_MANUAL_ID]],
  ]);
});

test("single-source fallback keeps successes when another source fails", async (t) => {
  const store = createSubGraftStore();
  t.after(() => store.dispose());
  const project = store.state.project;
  project.subscriptions = ["first", "broken", "last"].map((id) => ({ id, name: id, url: "https://nodes.example/" + id }));
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (String(url).endsWith("/api/health")) return Response.json({ ok: true, version: 2 });
    const { sources, allClients } = JSON.parse(init.body);
    if (allClients) throw new TypeError("Failed to fetch");
    const { id } = sources[0];
    if (id === "broken") return Response.json({ error: "上游不可用" }, { status: 503 });
    return Response.json({ entries: [{ id, nodes: [{ name: id }] }] });
  });
  await store.refreshSources();
  assert.deepEqual(project.clients.clash.nodes.map(({ name }) => name), ["first", "last"]);
  assert.match(project.clients.clash.nodeWarnings.join(" "), /broken.*上游不可用/);
});

test("first-time backend selection keeps prompting until explicitly dismissed", (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const data = new Map();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
  } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  });
  assert.equal(shouldShowBackendPrompt(), true);
  data.set(STORAGE_KEY, JSON.stringify(newProject()));
  assert.equal(shouldShowBackendPrompt(), true);
  dismissBackendPrompt();
  assert.equal(shouldShowBackendPrompt(), false);
  const savedProject = data.get(STORAGE_KEY);
  data.clear();
  data.set(STORAGE_KEY, savedProject);
  assert.equal(shouldShowBackendPrompt(), false);
});

test("synchronizing a publication replaces the browser token only after a successful claim", async (t) => {
  const store = createSubGraftStore();
  t.after(() => store.dispose());
  const token = "a".repeat(32);
  const replacement = "b".repeat(32);
  const oldLink = "https://subgraft.example/s/" + "c".repeat(32);
  const newLink = "https://subgraft.example/s/" + "d".repeat(32);
  let nextResponse = { url: oldLink, managementToken: token };
  let status = 201;
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, request) => {
    calls.push({ url, management: request.headers["X-SubGraft-Management"], data: JSON.parse(request.body) });
    return Response.json(nextResponse, { status });
  });
  await store.publishConfig(undefined);
  store.state.project.subscriptions = [{ id: "local", name: "Local edit", url: "https://nodes.example/feed" }];
  nextResponse = { error: "发布不存在或管理凭据无效", code: "PUBLICATION_NOT_FOUND" };
  status = 404;
  await assert.rejects(store.publishConfig(undefined), { status: 404, code: "PUBLICATION_NOT_FOUND" });
  assert.equal(calls.at(-1).management, token);
  assert.equal(store.pullUrl.value, oldLink);

  await assert.rejects(store.claimPublication(replacement), { status: 404, code: "PUBLICATION_NOT_FOUND" });
  assert.equal(store.record.value.managementToken, token);
  assert.equal(store.state.project.subscriptions[0].name, "Local edit");
  status = 200;
  const synchronizedSource = { id: "synchronized", name: "Synchronized", url: "https://nodes.example/other" };
  nextResponse = { client: store.state.project.client, config: store.cfg.value, sources: [synchronizedSource], storage: "default", url: oldLink };
  await store.claimPublication(replacement);
  assert.match(calls.at(-1).url, /\/api\/publish\/draft$/);
  assert.deepEqual(calls.at(-1).data, {});
  assert.equal(store.record.value.managementToken, replacement);
  assert.equal(store.state.project.subscriptions[0].name, "Synchronized");

  status = 503;
  nextResponse = { error: "发布存储容量已达上限" };
  await assert.rejects(store.publishConfig(undefined, undefined, { asNew: true }), { status: 503 });
  const pendingToken = calls.at(-1).data.newManagementToken;
  assert.match(pendingToken, /^[\w-]{32}$/);
  assert.equal(store.record.value.managementToken, replacement);
  assert.equal(store.pullUrl.value, oldLink);

  status = 201;
  nextResponse = { url: newLink, managementToken: "e".repeat(32) };
  await store.publishConfig(undefined, undefined, { asNew: true });
  assert.equal(calls.at(-1).management, undefined);
  assert.equal(calls.at(-1).data.newManagementToken, pendingToken);
  assert.equal(calls.at(-1).data.sources[0].name, "Synchronized");
  assert.equal(store.pullUrl.value, newLink);
});

test("SubGraft store instances keep project and UI state independent", () => {
  const first = createSubGraftStore();
  const second = createSubGraftStore();
  try {
    first.state.project.name = "First workspace";
    first.state.expandedEntries.add("entry");
    first.state.appView = "config";
    assert.notEqual(second.state.project.name, first.state.project.name);
    assert.equal(second.state.expandedEntries.size, 0);
    assert.equal(second.state.appView, "convert");
    assert.equal(
      first.state.repoId,
      first.state.project.client === "singbox" ? "sing" : "meta",
    );
  } finally {
    first.dispose();
    second.dispose();
  }
});

test("settings read the saved token per backend across client switches and reloads", async (t) => {
  const saved = new Map();
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key) => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
  } });
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else delete globalThis.localStorage;
  });

  const homeToken = "a".repeat(32);
  const loonToken = "b".repeat(32);
  const otherBackendToken = "c".repeat(32);
  const otherBackend = "https://subgraft.example";
  const store = createSubGraftStore();
  t.after(() => store.dispose());
  t.mock.method(globalThis, "fetch", async (url, request) => {
    if (url === "/api/publish") return Response.json({ managementToken: homeToken });
    if (url.endsWith("/api/publish/workspace")) return Response.json({ error: "接口不存在" }, { status: 404 });
    const token = request.headers["X-SubGraft-Management"];
    if (url === "/api/publish/draft" && token === loonToken) {
      return Response.json({ client: "loon", config: createPreset("loon", "simple"), sources: [] });
    }
    if (url === otherBackend + "/api/publish/draft" && token === otherBackendToken) {
      return Response.json({ client: "xray", config: createPreset("xray", "simple"), sources: [] });
    }
    return Response.json({ code: "PUBLICATION_NOT_FOUND", error: "发布不存在或管理凭据无效" }, { status: 404 });
  });

  await store.publishConfig();
  store.switchClient("singbox");
  assert.equal(store.savedSyncPublication.value.managementToken, homeToken);
  await store.claimPublication(loonToken);
  store.switchClient("clash");
  assert.equal(store.record.value.managementToken, homeToken);
  assert.deepEqual(store.savedSyncPublication.value, { client: "loon", managementToken: loonToken });
  await assert.rejects(store.claimPublication(homeToken), { code: "PUBLICATION_NOT_FOUND" });
  assert.equal(store.savedSyncPublication.value.managementToken, loonToken);

  store.state.project.backend = otherBackend;
  assert.equal(store.savedSyncPublication.value, undefined);
  await store.claimPublication(otherBackendToken);
  store.state.project.backend = "";
  assert.equal(store.savedSyncPublication.value.managementToken, loonToken);
  store.save({ immediatePersist: true });

  const reopened = createSubGraftStore();
  t.after(() => reopened.dispose());
  assert.equal(reopened.state.project.client, "xray");
  assert.equal(reopened.savedSyncPublication.value.managementToken, loonToken);
  reopened.state.project.backend = otherBackend;
  assert.deepEqual(reopened.savedSyncPublication.value, { client: "xray", managementToken: otherBackendToken });
});

test("first publish saves the browser-generated token before sending and reuses it after a reload", async (t) => {
  const saved = new Map();
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key) => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
  } });
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else delete globalThis.localStorage;
  });

  const writer = createSubGraftStore();
  const pullUrl = "https://subgraft.example/s/" + "r".repeat(32);
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, request) => {
    assert.equal(url, "/api/publish");
    const { newManagementToken } = JSON.parse(request.body);
    const management = request.headers["X-SubGraft-Management"];
    requests.push({ newManagementToken, management });
    if (management) return Response.json({ version: 2 });
    assert.match(newManagementToken, /^[\w-]{32}$/);
    assert.ok([...saved.values()].some((value) => value.includes(newManagementToken)));
    if (requests.length === 1) throw Error("Response lost");
    return Response.json({ url: pullUrl, reused: true });
  });

  await assert.rejects(writer.publishConfig(), /Response lost/);
  assert.equal(writer.record.value, undefined);
  writer.dispose();

  const reopened = createSubGraftStore();
  t.after(() => reopened.dispose());
  assert.equal(await reopened.publishConfig(), pullUrl);
  const token = requests[0].newManagementToken;
  assert.equal(requests[1].newManagementToken, token);
  assert.equal(reopened.record.value.managementToken, token);
  assert.equal(reopened.hasUnpublishedChanges.value, true);
  await reopened.publishConfig();
  assert.deepEqual(requests[2], { newManagementToken: undefined, management: token });
});

test("claiming one workspace token restores every published client and refreshes the selected link on rotation", async (t) => {
  const store = createSubGraftStore();
  t.after(() => store.dispose());
  const token = "a".repeat(32);
  const replacement = "b".repeat(32);
  const clients = Object.keys(CLIENTS);
  const urls = Object.fromEntries(clients.map((client) => [client, "https://subgraft.example/s/" + client]));
  t.mock.method(globalThis, "fetch", async (url, request) => {
    assert.equal(request.headers["X-SubGraft-Management"], token);
    const data = JSON.parse(request.body);
    if (url.endsWith("/rotate-management")) {
      assert.equal(data.client, "loon");
      return Response.json({ managementToken: replacement, url: "https://subgraft.example/s/renewed" });
    }
    if (url.endsWith("/workspace")) {
      return Response.json({ clients });
    }
    if (url.endsWith("/draft")) {
      const client = data.client || clients[0];
      return Response.json({ client, config: createPreset(client, "simple"), sources: [], workspaceClients: clients, url: urls[client] });
    }
    assert.fail(`Unexpected request ${url}`);
  });
  await store.claimPublication(token);
  assert.equal(store.workspaceToken.value, token);
  assert.deepEqual(store.publishedClients.value.map(([client]) => client), clients);
  store.switchClient("loon");
  await store.manage("rotate-management");
  assert.deepEqual(store.savedSyncPublication.value, { managementToken: replacement });
  for (const client of clients) {
    store.switchClient(client);
    assert.equal(store.record.value.managementToken, replacement);
    assert.equal(store.pullUrl.value, client === "loon" ? "https://subgraft.example/s/renewed" : urls[client]);
    assert.equal(store.cfg.value.templateId, "simple");
    assert.equal(store.hasUnpublishedChanges.value, false);
  }
});

test("one subscription refresh populates all clients without publishing copies of fetched nodes", async (t) => {
  const store = createSubGraftStore();
  t.after(() => store.dispose());
  const source = { id: "one", name: "Subscription", url: "https://nodes.example/feed" };
  store.state.project.subscriptions = [source];
  const manual = { name: "Manual", _native: "Manual = ss, node.example, 443", _subIds: [SUBSCRIPTION_MANUAL_ID] };
  store.state.project.clients.loon.nodes = [manual];
  const conversions = Object.fromEntries(Object.keys(CLIENTS).map((client) =>
    [client, { nodes: [{ name: client }], warnings: [] }]));
  let published;
  const calls = t.mock.method(globalThis, "fetch", async (url, request) => {
    if (url.endsWith("/api/health")) return Response.json({ ok: true, version: 2 });
    const body = JSON.parse(request.body);
    if (url.endsWith("/api/source")) {
      assert.equal(body.allClients, true);
      assert.deepEqual(body.sources, [source]);
      return Response.json({ entries: [{ id: source.id, conversions }] });
    }
    assert.match(url, /\/api\/publish$/);
    published = body;
    return Response.json({ managementToken: "a".repeat(32), url: "https://subgraft.example/s/" + "b".repeat(32) });
  });
  await store.refreshSources();
  assert.equal(calls.mock.calls.filter(({ arguments: [url] }) => url.endsWith("/api/source")).length, 1);
  for (const client of Object.keys(CLIENTS)) {
    assert.ok(store.state.project.clients[client].nodes.some((node) => node.name === client));
  }
  store.switchClient("loon");
  assert.deepEqual(store.cfg.value.nodes[0], manual);
  await store.publishConfig();
  assert.equal(published.sources[0].nodes, undefined);
  assert.deepEqual(published.config.nodes, [manual]);
});

test("published source snapshots restore source cards and merged client nodes", async (t) => {
  const author = createSubGraftStore();
  const reader = createSubGraftStore();
  t.after(() => { author.dispose(); reader.dispose(); });
  const token = "a".repeat(32);
  const pullLink = "https://subgraft.example/s/" + "b".repeat(32);
  const node = { name: "Node", type: "ss", server: "proxy.example", _subIds: ["one"] };
  author.setInlineNodes(true);
  author.state.project.subscriptions = [{
    id: "one", name: "Source", url: "https://nodes.example/feed", nodesByClient: { clash: [node] },
    info: { upload: 64, download: 128, total: 1024 }, updatedAt: "2026-11-30T00:00:00.000Z",
  }];
  author.cfg.value.nodes = [node];
  let published;
  t.mock.method(globalThis, "fetch", async (url, request) => {
    if (url.endsWith("/api/publish/workspace")) {
      return Response.json({ error: "接口不存在" }, { status: 404 });
    }
    if (url.endsWith("/api/publish/draft")) {
      assert.equal(request.headers["X-SubGraft-Management"], token);
      return Response.json({ ...published, url: pullLink, storage: "default" });
    }
    assert.match(url, /\/api\/publish$/);
    published = JSON.parse(request.body);
    return Response.json({ managementToken: token, url: pullLink });
  });
  await author.publishConfig();
  assert.deepEqual(published.sources[0].nodes, [node]);
  await reader.claimPublication(token);
  assert.deepEqual(reader.state.project.subscriptions[0].nodesByClient.clash, [node]);
  assert.equal(reader.state.project.subscriptions[0].nodeCounts.clash, 1);
  assert.deepEqual(reader.cfg.value.nodes, [node]);
  assert.equal(reader.record.value.managementToken, token);
  assert.equal(reader.pullUrl.value, pullLink);
  assert.equal(reader.state.project.subscriptions[0].info.download, 128);
  assert.equal(reader.hasUnpublishedChanges.value, false);

  const localNode = { name: "Manual", type: "ss", server: "manual.example" };
  reader.state.project.subscriptions[0].nodesByClient = { loon: [{ name: "Other client" }] };
  reader.cfg.value.nodes = [localNode];
  await reader.syncPublication({ restoreSources: true });
  assert.deepEqual(reader.state.project.subscriptions[0].nodesByClient.clash, [node]);
  assert.deepEqual(reader.state.project.subscriptions[0].nodesByClient.loon, [{ name: "Other client" }]);
  assert.equal(reader.cfg.value.nodes[0].name, "Manual");
  assert.deepEqual(reader.cfg.value.nodes[1], node);
  assert.equal(reader.hasUnpublishedChanges.value, true);
});

test("reloading a linked project restores source data and keeps the update button clean until edited", async (t) => {
  const saved = new Map();
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key) => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
  } });
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else delete globalThis.localStorage;
  });
  const writer = createSubGraftStore();
  const token = "a".repeat(32);
  const url = "https://subgraft.example/s/" + "b".repeat(32);
  const manualNode = { name: "Manual", _native: "Manual = ss, manual.example, 443", _subIds: [SUBSCRIPTION_MANUAL_ID] };
  const draft = {
    client: "loon", config: createPreset("loon", "simple"), url, storage: "default",
    sources: [{
      id: "one", name: "Subscription", url: "https://nodes.example/feed",
      nodes: [{ name: "Test", type: "ss", server: "proxy.example" }],
      info: { upload: 64, download: 128, total: 1024 },
    }],
  };
  draft.config.nodes = [manualNode];
  const replacementNode = { name: "New manual", _native: "New manual = ss, replacement.example, 443" };
  t.mock.method(globalThis, "fetch", async (requestUrl, request) => {
    if (requestUrl.endsWith("/api/parse-nodes")) return Response.json({ nodes: [replacementNode], warnings: [] });
    assert.equal(request.headers["X-SubGraft-Management"], token);
    return Response.json(draft);
  });
  await writer.claimPublication(token);
  writer.dispose();
  const reader = createSubGraftStore();
  t.after(() => reader.dispose());
  assert.equal(reader.state.project.client, "loon");
  assert.equal(reader.state.project.subscriptions[0].url, "");
  const currentNode = { name: "Latest", type: "ss", server: "updated.example" };
  draft.sourceStats = [{ id: "one", info: { download: 256 }, nodeCount: 1, updatedAt: "2026-12-01T00:00:00.000Z" }];
  draft.sourceNodes = [{ id: "one", nodes: [currentNode] }];
  await reader.syncPublication();
  assert.equal(reader.pullUrl.value, url);
  assert.equal(reader.state.project.subscriptions[0].url, draft.sources[0].url);
  assert.equal(reader.state.project.subscriptions[0].info.download, 256);
  assert.deepEqual(reader.cfg.value.nodes.map(({ name }) => name), [manualNode.name, currentNode.name]);
  assert.equal(saved.get("subgraft-v1").includes(currentNode.server), false);
  assert.equal(saved.get("subgraft-v1").includes("manual.example"), false);
  assert.equal(saved.get("subgraft-v1").includes(draft.sources[0].url), false);
  assert.equal(reader.hasUnpublishedChanges.value, false);
  reader.cfg.value.general["mixed-port"] = 7891;
  reader.save();
  assert.equal(reader.hasUnpublishedChanges.value, true);
  await reader.syncPublication();
  assert.equal(reader.cfg.value.general["mixed-port"], 7891);
  assert.equal(reader.hasUnpublishedChanges.value, true);
  reader.save({ immediatePersist: true });

  const afterLocalEdit = createSubGraftStore();
  t.after(() => afterLocalEdit.dispose());
  afterLocalEdit.state.editorDirty = true;
  await afterLocalEdit.syncPublication();
  assert.equal(afterLocalEdit.cfg.value.general["mixed-port"], 7891);
  assert.equal(afterLocalEdit.state.project.subscriptions[0].url, draft.sources[0].url);
  assert.deepEqual(afterLocalEdit.cfg.value.nodes.map(({ name }) => name), [manualNode.name, currentNode.name]);

  const afterImport = createSubGraftStore();
  t.after(() => afterImport.dispose());
  await afterImport.saveNodesFromEditor(replacementNode._native);
  assert.equal(afterImport.state.project.subscriptions[0].url, "");
  await afterImport.syncPublication();
  assert.equal(afterImport.state.project.subscriptions[0].url, draft.sources[0].url);
  assert.deepEqual(afterImport.cfg.value.nodes, [{ ...replacementNode, _subIds: [SUBSCRIPTION_MANUAL_ID] }]);
  afterImport.deleteSource(0);
  const afterDelete = createSubGraftStore();
  t.after(() => afterDelete.dispose());
  await afterDelete.syncPublication();
  assert.deepEqual(afterDelete.state.project.subscriptions, []);
  assert.equal(afterDelete.hasUnpublishedChanges.value, true);
});

test("rule picker uses configured files and saves their selected order on confirmation", (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({}));
  const store = createSubGraftStore();
  try {
    const files = ["alpha", "beta", "gamma"].map((name) => ({
      name,
      url: `https://example.test/${name}.mrs`,
      ext: "mrs",
    }));
    const rule = { ...newRule(), type: "ruleset", sources: files.slice(0, 2) };
    const other = { ...newRule(), type: "ruleset", sources: files.slice(2) };
    store.cfg.value.rules = [rule, other];
    delete store.cfg.value.nativeBase;
    store.state.repoFiles = [
      { name: "cached", url: "https://example.test/cached.mrs", ext: "mrs" },
    ];
    store.openRulePicker(rule.id);
    assert.equal(fetch.mock.callCount(), 0);
    assert.deepEqual([...store.state.selectionFiles.keys()], files.map((file) => file.url));
    store.state.selectedFiles.add(files[2].url);
    store.reorderZone("rule-picker", 2, 0);
    assert.deepEqual(rule.sources.map((file) => file.name), ["alpha", "beta"]);
    store.confirmRuleSources();
    assert.deepEqual(rule.sources.map((file) => file.name), ["gamma", "alpha", "beta"]);
    store.reorderZone(`rule-sources:${rule.id}`, 0, 2);
    assert.deepEqual(rule.sources.map((file) => file.name), ["alpha", "beta", "gamma"]);
  } finally {
    store.dispose();
  }
});

test("template installation updates the requested client when client changes while loading", async () => {
  const store = createSubGraftStore();
  const original = store.state.project.clients.clash;
  original.nodes = [{ name: "Retained node" }];
  let resolveResponse;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => new Promise((resolve) => (resolveResponse = resolve));
  try {
    const pending = store.installTemplate("routing");
    store.state.project.client = "loon";
    resolveResponse(
      new Response(
        JSON.stringify({ templateId: "routing", templateName: "分流", groups: [], rules: [] }),
        { status: 200 },
      ),
    );
    await pending;
    assert.equal(store.state.project.clients.clash.templateId, "routing");
    assert.equal(store.state.project.clients.clash.templateName, "完整分流+去广告");
    assert.deepEqual(store.state.project.clients.clash.nodes, original.nodes);
    assert.equal(store.state.project.clients.loon.templateId, "simple");
  } finally {
    globalThis.fetch = originalFetch;
    store.dispose();
  }
});

test("restoring the selected template preserves project sources and nodes, and invalidates edited previews", async (t) => {
  const store = createSubGraftStore();
  Object.assign(store.cfg.value, {
    templateId: "routing",
    rules: [],
    nodes: [{ name: "Retained node" }],
  });
  store.state.project.subscriptions = [{ url: "https://example.test/sub" }];
  store.state.project.clients.loon.rules = [{ name: "Unrelated rule" }];
  Object.assign(store.state, {
    compileResult: { text: "old output" },
    previewEdited: true,
    previewDraft: "old output",
  });
  t.mock.method(globalThis, "fetch", async (path) => {
    assert.equal(path, "/presets/clash-routing.json");
    return Response.json(createPreset("clash", "routing"));
  });
  try {
    await store.resetTemplate(selectedTemplate(store.state.project).id);
    assert.ok(store.cfg.value.rules.length > 0);
    assert.deepEqual(store.cfg.value.nodes, [{ name: "Retained node" }]);
    assert.deepEqual(store.state.project.subscriptions, [
      { url: "https://example.test/sub" },
    ]);
    assert.deepEqual(store.state.project.clients.loon.rules, [
      { name: "Unrelated rule" },
    ]);
    assert.equal(store.state.compileResult, null);
    assert.equal(store.state.previewDraft, "");
    assert.equal(store.state.previewEdited, false);
  } finally {
    store.dispose();
  }
});

test("edit history supports grouped typing, undo, redo, and clearing future on new edits", () => {
  const history = createEditHistory();
  const project = { client: "clash", rules: [{ id: "rule", values: "initial" }] };
  const input = "typing-group";
  history.record({ project });
  assert.equal(history.canUndo(), false);
  assert.equal(history.canRedo(), false);

  project.rules[0].values = "new";
  history.record({ project }, input);
  project.rules[0].values = "new value";
  history.record({ project }, input);
  history.endGroup();
  project.rules.pop();
  history.record({ project });

  assert.equal(history.canUndo(), true);
  assert.equal(history.undo().project.rules[0].values, "new value");
  assert.equal(history.canRedo(), true);
  assert.equal(history.undo().project.rules[0].values, "initial");
  assert.equal(history.undo(), undefined);

  // Redo forward
  assert.equal(history.redo().project.rules[0].values, "new value");
  assert.equal(history.redo().project.rules.length, 0);
  assert.equal(history.redo(), undefined);

  // Undo once then make a new edit: future must clear
  assert.equal(history.undo().project.rules[0].values, "new value");
  assert.equal(history.canRedo(), true);
  history.record({ project: { client: "clash", rules: [{ id: "rule", values: "branch" }] } });
  assert.equal(history.canRedo(), false);
  assert.equal(history.redo(), undefined);
});

test("switching clients alone does not create a project undo step", () => {
  const history = createEditHistory(1);
  history.record({ project: { client: "clash", subscriptions: [] } });
  history.record({ project: { client: "singbox", subscriptions: [] } });
  assert.equal(history.undo(), undefined);
  history.record({
    project: { client: "singbox", subscriptions: [{ name: "Test" }] },
  });
  assert.deepEqual(history.undo().project, {
    client: "singbox",
    subscriptions: [],
  });
});

test("store undo/redo updates reactive canUndo/canRedo and debounces typing persistence", (t) => {
  let writes = 0;
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: () => null,
      setItem: () => {
        writes++;
      },
    },
  });
  t.after(() => {
    if (storage) Object.defineProperty(globalThis, "localStorage", storage);
    else delete globalThis.localStorage;
  });

  const store = createSubGraftStore();
  try {
    // Rapid typing should not write synchronously on every keystroke
    store.state.project.name = "A";
    store.saveTyping("project-name");
    store.state.project.name = "AB";
    store.saveTyping("project-name");
    store.state.project.name = "ABC";
    store.saveTyping("project-name");
    assert.equal(writes, 0, "typing must debounce localStorage writes");

    store.flushPersist();
    assert.equal(writes, 1, "flushPersist writes once");
    assert.equal(store.state.canUndo, true);
    assert.equal(store.state.canRedo, false);

    assert.equal(store.undo(), true);
    assert.equal(store.state.project.name, "SubGraft");
    assert.equal(store.state.canRedo, true);

    assert.equal(store.redo(), true);
    assert.equal(store.state.project.name, "ABC");
    assert.equal(store.state.canRedo, false);
  } finally {
    store.dispose();
  }
});

test("remote classification preserves native local rewrites and blank named remote drafts", () => {
  const project = newProject();
  project.clients.quantumultx.nativeExtensionEntries.mitm = [
    { id: "draft", name: "", values: "", remote: true },
  ];
  const [draft] =
    validateProject(project).clients.quantumultx.nativeExtensionEntries.mitm;
  assert.equal(draft.name, "");
  assert.equal(isRemoteFragment(draft, "mitm"), true);
  assert.equal(
    isRemoteFragment(
      { values: "[rewrite_remote]\nhttps://example.test/list" },
      "mitm",
    ),
    true,
  );
  assert.equal(
    isRemoteFragment(
      { values: "[rewrite_local]\nexample url https://example.test/next" },
      "mitm",
    ),
    false,
  );
  assert.equal(
    isRemoteFragment(
      { values: "[server_remote]\nhttps://example.test/list" },
      "groups",
    ),
    true,
  );
});

test("unnamed rules display real fields without assigning a name", () => {
  const rule = { ...newRule(), values: "example.test\nsecond.example" };
  assert.equal(ruleDisplayName(rule, "clash"), "example.test");
  assert.equal(rule.name, "");
  assert.equal(
    ruleDisplayName({ ...rule, name: "Manual title" }, "clash"),
    "Manual title",
  );
  assert.equal(
    ruleDisplayName(
      { ...rule, type: "ruleset", sources: [{ tag: "geosite-test" }] },
      "clash",
    ),
    "geosite-test",
  );
});

test("field labels parse middle dots before English keys and general nav tab comes first for every client", () => {
  assert.deepEqual(splitFieldLabel("日志级别 · log-level"), {
    main: "日志级别",
    key: "log-level",
    tail: "",
  });
  assert.deepEqual(splitFieldLabel("匹配出站前缀 · selector（每行一个）"), {
    main: "匹配出站前缀",
    key: "selector",
    tail: "（每行一个）",
  });
  assert.deepEqual(splitFieldLabel("TCP Fast Open · tcp_fast_open"), {
    main: "TCP Fast Open",
    key: "tcp_fast_open",
    tail: "",
  });
  assert.equal(splitFieldLabel("域名匹配 · 每行一个"), null);
  assert.equal(splitFieldLabel("DoH · HTTPS"), null);
  assert.equal(plainLabel("启用 IPv6 · ipv6"), "启用 IPv6 ipv6");

  const project = newProject();
  for (const client of Object.keys(CLIENTS)) {
    project.client = client;
    const configNav = availableNavItems(project).filter(([id]) => id !== "preview");
    assert.equal(
      configNav[0][0],
      "general",
      `${client} should place general tab first`,
    );
    assert.equal(
      configNav.some(([id]) => ["templates", "settings"].includes(id)),
      false,
    );
  }
});

test("structured validationIssues routes accurately without regex guessing and jumpToValidationSection switches view", () => {
  const store = createSubGraftStore();
  try {
    store.state.appView = "config";
    store.state.page = "rules";
    store.state.compileResult = {
      client: store.state.project.client,
      errors: ["任意自定义错误文案"],
      errorDetails: [{ message: "任意自定义错误文案", section: "panel" }],
    };
    assert.deepEqual(store.validationIssues.value, [
      { message: "任意自定义错误文案", section: "panel" },
    ]);

    store.jumpToValidationSection("convert");
    assert.equal(store.state.appView, "convert");

    store.jumpToValidationSection("panel");
    assert.equal(store.state.appView, "config");
    assert.equal(store.state.page, "panel");
  } finally {
    store.dispose();
  }
});

test("saving a custom template stays on the current config page, peeking config preserves template state, and setPath blocks prototype pollution", () => {
  const store = createSubGraftStore();
  try {
    store.state.appView = "config";
    store.state.page = "dns";
    store.saveCustomTemplate("我的分流模板");
    assert.equal(store.state.appView, "config");
    assert.equal(store.state.page, "dns");
    assert.equal(store.state.project.customTemplates.length, 1);

    store.state.project.clients.clash.templateId = null;
    store.navigate("config");
    assert.equal(store.state.appView, "config");
    assert.equal(store.state.project.clients.clash.templateId, null);

    // Prototype pollution guard on intermediate and leaf keys
    const target = {};
    setPath(target, "__proto__.polluted", true);
    setPath(target, "a.constructor.prototype.polluted", true);
    setPath(target, "constructor", "bad");
    assert.equal(({}).polluted, undefined);
    assert.equal(Object.hasOwn(target, "constructor"), false);
  } finally {
    store.dispose();
  }
});

test("handleHistoryKeydown supports Ctrl+Z, Ctrl+Shift+Z, and Ctrl+Y, and group-members zone reorders members", () => {
  const store = createSubGraftStore();
  try {
    store.state.project.name = "Step 1";
    store.save();
    store.state.project.name = "Step 2";
    store.save();

    const makeKey = (opts) => {
      let prevented = false;
      return {
        defaultPrevented: false,
        isComposing: false,
        repeat: false,
        altKey: false,
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        target: null,
        preventDefault() {
          prevented = true;
        },
        get prevented() {
          return prevented;
        },
        ...opts,
      };
    };

    const undoEv = makeKey({ key: "z", code: "KeyZ" });
    store.handleHistoryKeydown(undoEv);
    assert.equal(undoEv.prevented, true);
    assert.equal(store.state.project.name, "Step 1");

    const redoShiftZ = makeKey({ key: "Z", code: "KeyZ", shiftKey: true });
    store.handleHistoryKeydown(redoShiftZ);
    assert.equal(redoShiftZ.prevented, true);
    assert.equal(store.state.project.name, "Step 2");

    store.handleHistoryKeydown(makeKey({ key: "z", code: "KeyZ" }));
    assert.equal(store.state.project.name, "Step 1");

    const redoY = makeKey({ key: "y", code: "KeyY" });
    store.handleHistoryKeydown(redoY);
    assert.equal(redoY.prevented, true);
    assert.equal(store.state.project.name, "Step 2");

    // Policy group member drag reordering
    const group = store.cfg.value.groups[0];
    group.members = ["A", "B", "C"];
    store.reorderZone(`group-members:${group.id ?? 0}`, 0, 2, { commit: true });
    assert.deepEqual(group.members, ["B", "C", "A"]);
  } finally {
    store.dispose();
  }
});

test("preview modal editing validates before saving, undo/redo shortcuts surface toast actions, and add-row positions track drags", async (t) => {
  const store = createSubGraftStore();
  try {
    store.state.appView = "config";
    store.state.page = "preview";
    store.state.compileResult = {
      text: "old: 1\n",
      mode: "template",
      client: "clash",
      errors: [],
    };
    store.state.previewDraft = "old: 1\n";
    store.openModal("preview-edit", "Clash.yaml · 编辑配置");

    // Invalid draft stays in modal without mutating previewDraft or config (all local, zero network calls)
    t.mock.method(globalThis, "fetch", async (path) => {
      throw Error("Unexpected network request: " + path);
    });

    const bad = await store.savePreviewEdit("bad: [");
    assert.equal(bad.errors.length, 1);
    assert.equal(store.state.modal.open, true);
    assert.equal(store.state.previewDraft, "old: 1\n");
    assert.equal(store.state.previewEdited, false);

    // Valid draft syncs back into form config, closes modal, and checkpoints history
    const ok = await store.savePreviewEdit("log-level: debug\n");
    assert.deepEqual(ok.errors, []);
    assert.equal(store.state.modal.open, false);
    assert.equal(store.state.previewDraft, "log-level: debug\n");
    assert.equal(store.state.previewEdited, false);
    assert.equal(store.cfg.value.logLevel, "debug");

    // The history toast offers Undo and keyboard shortcuts still support Redo.
    store.state.project.name = "First";
    store.save();
    store.state.project.name = "Second";
    store.save();
    assert.equal(store.undo(), true);
    assert.equal(store.state.project.name, "First");
    assert.equal(store.state.toast.visible, true);
    assert.deepEqual(store.state.toast.actions.map((a) => a.label), ["撤销"]);
    assert.equal(store.redo(), true);
    assert.equal(store.state.project.name, "Second");
    assert.deepEqual(store.state.toast.actions.map((a) => a.label), ["撤销"]);
    store.state.toast.actions[0].onClick();
    assert.equal(store.state.project.name, "First");

    // Draggable add-row position per client & zone
    assert.equal(store.addPosition("rules", 3, 0), 0);
    store.setAddPosition("rules", 2);
    assert.equal(store.addPosition("rules", 3, 0), 2);
    assert.equal(store.addPosition("rules", 1, 0), 1);
    const merged = withAddRow(["a", "b", "c"], 2, (x) => x);
    assert.deepEqual(
      merged.map((e) => (e.isAdd ? "__ADD__" : e.item)),
      ["a", "b", "__ADD__", "c"],
    );
  } finally {
    store.dispose();
  }
});

test("home preview edits sync modified fields locally with zero network calls", async (t) => {
  const store = createSubGraftStore();
  t.after(() => store.dispose());
  const initialPreview = {
    client: "clash",
    mode: "full",
    extension: "yaml",
    text: "log-level: info\nmixed-port: 7890\n",
  };
  store.openModal("preview-edit", "Clash.yaml · 配置预览", { initialPreview });
  const networkCalls = [];
  t.mock.method(globalThis, "fetch", async (path) => {
    networkCalls.push(path);
    throw Error("Unexpected network request: " + path);
  });

  const invalid = await store.savePreviewEdit("port: [", { initialPreview });
  assert.equal(invalid.errors.length, 1);
  assert.equal(store.state.compileResult, null);
  assert.equal(store.state.modal.open, true);

  await store.savePreviewEdit("log-level: debug\nmixed-port: 7891  \n", {
    initialPreview,
    baselineText: initialPreview.text,
    closeModal: false,
  });
  assert.deepEqual(networkCalls, []);
  assert.equal(store.state.appView, "convert");
  assert.equal(store.state.modal.open, true);
  assert.equal(store.state.previewDraft, "log-level: debug\nmixed-port: 7891\n");
  assert.equal(store.state.previewEdited, false);
  assert.equal(store.state.compileResult.mode, "full");
  assert.equal(store.state.compileResult.extension, "yaml");
  assert.equal(store.cfg.value.logLevel, "debug");
  assert.equal(store.cfg.value.inbound.port, 7891);

  // Navigating to the config page reflects synced fields immediately
  store.navigate("config", "general");
  assert.equal(store.cfg.value.logLevel, "debug");
  assert.equal(store.cfg.value.inbound.port, 7891);
});

test("navigation location persists across reloads via sessionStorage and falls back safely for incompatible pages", (t) => {
  const mem = new Map();
  const prevSession = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: (k) => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => mem.set(k, String(v)),
      removeItem: (k) => mem.delete(k),
    },
  });
  t.after(() => {
    if (prevSession) Object.defineProperty(globalThis, "sessionStorage", prevSession);
    else delete globalThis.sessionStorage;
  });

  const first = createSubGraftStore();
  try {
    first.switchClient("singbox");
    first.navigate("config", "rules");
    first.setTab("rules", "online");
  } finally {
    first.dispose();
  }

  // Simulated reload creates a brand-new store instance
  const reloaded = createSubGraftStore();
  try {
    assert.equal(reloaded.state.appView, "config");
    assert.equal(reloaded.state.page, "rules");
    assert.equal(reloaded.state.project.client, "singbox");
    assert.equal(reloaded.state.repoId, "sing");
    assert.equal(reloaded.currentTab("rules", "arrange"), "online");
  } finally {
    reloaded.dispose();
  }

  // Incompatible saved page (mitm on clash) falls back cleanly to general
  mem.set(
    "subgraft-nav-v1",
    JSON.stringify({ appView: "config", page: "mitm", client: "clash", tabs: {} }),
  );
  const fallback = createSubGraftStore();
  try {
    assert.equal(fallback.state.appView, "config");
    assert.equal(fallback.state.page, "general");
    assert.equal(fallback.state.project.client, "clash");
  } finally {
    fallback.dispose();
  }
});

test("inbounds precedes groups without TUN prefix, Ctrl+S save keeps modal open, and syntax highlighter is lossless", async (t) => {
  for (const client of ["clash", "singbox", "xray"]) {
    const project = newProject();
    project.client = client;
    const nav = availableNavItems(project);
    const inbIdx = nav.findIndex(([id]) => id === "inbounds");
    const grpIdx = nav.findIndex(([id]) => id === "groups");
    assert.ok(inbIdx > 0 && inbIdx < grpIdx, `${client}: inbounds should precede groups`);
    assert.equal(nav[inbIdx][2], "入站");
    assert.equal(sectionName("inbounds", client), "入站");
  }

  // In-place modal save (Ctrl+S) keeps modal open
  const store = createSubGraftStore();
  try {
    store.state.compileResult = { text: "a: 1\n", mode: "template", client: "clash", errors: [] };
    store.state.previewDraft = "a: 1\n";
    store.openModal("preview-edit", "编辑配置");
    t.mock.method(globalThis, "fetch", async () =>
      Response.json({ text: "a: 2\n", errors: [], warnings: [] }),
    );
    const res = await store.savePreviewEdit("a: 2\n", { closeModal: false });
    assert.deepEqual(res.errors, []);
    assert.equal(store.state.modal.open, true);
    assert.equal(store.state.previewDraft, "a: 2\n");
  } finally {
    store.dispose();
  }

  // Editor themes & lossless tokenization across YAML, JSONC, and CONF
  assert.deepEqual(EDITOR_THEMES.map(([, name]) => name),
    ["Default", "Solarized Light", "One Dark", "One Monokai", "Nord", "Tokyo Night"]);
  for (const [format, sample] of [
    ["json", '{\n  // disabled entry\n  "tag": "PROXY",\n  "port": 7890,\n  "enabled": true\n}'],
    ["yaml", "# comment\nport: 7890\nrules:\n  - DOMAIN-SUFFIX,example.com,DIRECT"],
    ["conf", "[Rule]\n# disabled\nDOMAIN-SUFFIX,example.com,PROXY\nFINAL,DIRECT"],
  ]) {
    const lines = tokenizeCode(sample, format);
    const rebuilt = lines.map((tokens) => tokens.map((tok) => tok.text).join("")).join("\n");
    assert.equal(rebuilt, sample, `lossless ${format} tokenization`);
  }
});

test("savePrefs preserves compileResult without undo steps, full preview stays on preview page, and in-place node save preserves _subIds", async (t) => {
  const store = createSubGraftStore();
  try {
    store.state.appView = "config";
    store.state.page = "preview";
    store.state.compileResult = {
      text: "mode: rule\n",
      mode: "full",
      client: "clash",
      errors: [],
      warnings: [],
    };
    const prevUndo = store.state.canUndo;
    store.prefs.value.editorTheme = "nord";
    store.savePrefs();
    assert.equal(store.state.compileResult?.text, "mode: rule\n");
    assert.equal(store.state.canUndo, prevUndo);

    // Full preview returning an error stays on preview instead of forcing navigation back to convert
    store.cfg.value.final = "MISSING_POLICY";
    t.mock.method(globalThis, "fetch", async (url) => {
      if (url === "/api/parse-nodes") {
        return Response.json({
          nodes: [{ name: "Manual-1", type: "ss", server: "1.1.1.1", port: 443 }],
          warnings: [],
        });
      }
      throw Error("Unexpected network request: " + url);
    });
    const failed = await store.generatePreview("full", false);
    assert.ok(failed.errors.length > 0);
    assert.equal(store.state.appView, "config");
    assert.equal(store.state.page, "preview");

    // In-place node editor save keeps modal open and tags manual nodes with _subIds
    store.openModal("nodes", "导入节点");
    await store.saveNodesFromEditor("proxies: []", undefined, { closeModal: false });
    assert.equal(store.state.modal.open, true);
    assert.equal(store.cfg.value.nodes.length, 1);
    assert.deepEqual(store.cfg.value.nodes[0]._subIds, ["__manual__"]);
  } finally {
    store.dispose();
  }
});

test("hasVolatileDraft delegates secret checks to stripSecrets and toggleItemEnabled clears entryEnabled", () => {
  const store = createSubGraftStore();
  try {
    assert.equal(store.hasVolatileDraft(), false);

    // Non-secret native extension is preserved by stripSecrets, so not volatile
    store.addNativeExtension("rules", "DOMAIN-SUFFIX,example.com,PROXY", "普通规则");
    assert.equal(store.hasVolatileDraft(), false);

    // Secret-bearing native extension IS stripped by stripSecrets -> volatile
    store.addNativeExtension("general", "secret: top-secret-value", "含凭据片段");
    assert.equal(store.hasVolatileDraft(), true);
    store.cfg.value.nativeExtensionEntries.general = [];
    assert.equal(store.hasVolatileDraft(), false);

    // Custom outbound secret on sing-box (previously missed by manual checks) -> volatile
    store.switchClient("singbox");
    assert.equal(store.hasVolatileDraft(), false);
    store.cfg.value.groups.push({
      id: "sb-proto-1",
      name: "ss-out",
      type: "shadowsocks",
      password: "ss-secret-password",
    });
    assert.equal(store.hasVolatileDraft(), true);
    store.cfg.value.groups.pop();
    assert.equal(store.hasVolatileDraft(), false);

    // toggleItemEnabled disables item and removes stale entryEnabled override on re-enable
    const rule = store.addRuleAt(0, "domain_suffix", "example.com");
    store.cfg.value.entryEnabled = { ["rules:" + rule.id]: false };
    store.toggleItemEnabled("rules", rule, 0, true);
    assert.equal(rule.enabled, true);
    assert.equal(Object.hasOwn(store.cfg.value.entryEnabled, "rules:" + rule.id), false);
    store.toggleItemEnabled("rules", rule, 0, false);
    assert.equal(rule.enabled, false);
  } finally {
    store.dispose();
  }
});

test("fresh sessions lazily hydrate built-in presets from static JSON without polluting undo or clobbering edits", async (t) => {
  const prevStorage = globalThis.localStorage;
  const data = new Map();
  globalThis.localStorage = {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
  };
  const fetched = [];
  t.mock.method(globalThis, "fetch", async (path) => {
    fetched.push(path);
    const match = /^\/presets\/([a-z]+)-(simple|routing)\.json$/.exec(path);
    assert.ok(match, "unexpected preset URL: " + path);
    return Response.json(createPreset(match[1], match[2]));
  });
  const store = createSubGraftStore();
  try {
    // Starts with lightweight fallback before async hydration
    assert.equal(store.state.project.clients.clash.rules.length, 0);
    const hydrated = await store.hydrateInitialPreset("clash");
    assert.equal(hydrated, true);
    assert.deepEqual(fetched, ["/presets/clash-simple.json"]);
    assert.ok(store.state.project.clients.clash.rules.length > 0);
    assert.equal(store.state.canUndo, false);

    // Second call is a no-op once hydrated
    assert.equal(await store.hydrateInitialPreset("clash"), false);
    assert.equal(fetched.length, 1);

    // Switching client triggers lazy on-demand hydration for that client only
    store.switchClient("loon");
    await store.hydrateInitialPreset("loon");
    assert.deepEqual(fetched, ["/presets/clash-simple.json", "/presets/loon-simple.json"]);
    assert.ok(store.state.project.clients.loon.rules.length > 0);

    // Editing a client before hydration completes cancels hydration for that client
    store.switchClient("shadowrocket");
    store.state.project.clients.shadowrocket.rules = [{ id: "u1", name: "User rule", enabled: true, type: "domain", values: "keep.example", sources: [], policy: "DIRECT" }];
    store.save({ markCustom: true });
    assert.equal(await store.hydrateInitialPreset("shadowrocket"), false);
    assert.equal(store.state.project.clients.shadowrocket.rules[0].values, "keep.example");
  } finally {
    store.dispose();
    globalThis.localStorage = prevStorage;
  }
});

test("local editing compiles full configs with zero network calls, supports setInlineNodes with undo, and auto-hydrates uncached nodes", async (t) => {
  const store = createSubGraftStore();
  t.after(() => store.dispose());
  store.state.project.clients.clash = createPreset("clash", "simple");
  store.state.project.clients.singbox = createPreset("singbox", "simple");
  store.state.project.subscriptions = [
    { id: "sub1", name: "Alpha", url: "https://nodes.example/alpha" },
  ];

  let sourceCalls = 0;
  t.mock.method(globalThis, "fetch", async (url, request) => {
    if (String(url).endsWith("/api/health")) return Response.json({ ok: true, version: 2 });
    if (String(url).endsWith("/api/source")) {
      sourceCalls++;
      const body = JSON.parse(request.body);
      assert.equal(body.allClients, true);
      assert.equal(body.force, false);
      return Response.json({
        entries: [{
          id: "sub1",
          updatedAt: "2026-12-03T00:00:00.000Z",
          info: { upload: 1, download: 2, total: 100, expire: 1900000000 },
          conversions: {
            clash: { nodes: [{ name: "HK-01", type: "ss", server: "198.51.100.1", port: 443, cipher: "aes-128-gcm", password: "pw" }], warnings: [] },
            singbox: { nodes: [{ tag: "HK-01", type: "shadowsocks", server: "198.51.100.1", server_port: 443, method: "aes-128-gcm", password: "pw" }], warnings: [] },
            loon: { nodes: [{ name: "HK-01", _native: "HK-01 = shadowsocks,198.51.100.1,443,aes-128-gcm,\"pw\"" }], warnings: [] },
            quantumultx: { nodes: [{ name: "HK-01", _native: "shadowsocks=198.51.100.1:443, method=aes-128-gcm, password=pw, tag=HK-01" }], warnings: [] },
            shadowrocket: { nodes: [{ name: "HK-01", _native: "HK-01 = shadowsocks,198.51.100.1,443,aes-128-gcm,\"pw\"" }], warnings: [] },
            xray: { nodes: [{ tag: "HK-01", protocol: "shadowsocks", settings: { servers: [{ address: "198.51.100.1", port: 443, method: "aes-128-gcm", password: "pw" }] } }], warnings: [] },
          },
        }],
      });
    }
    throw Error("Unexpected network call: " + url);
  });

  // 1. Clash with inlineNodes OFF defaults to full preview with proxy-providers and ZERO network calls
  const remoteRes = await store.generatePreview(undefined, false);
  assert.deepEqual(remoteRes.errors, []);
  assert.equal(store.state.compileResult.mode, "full");
  assert.match(remoteRes.text, /proxy-providers:/);
  assert.match(remoteRes.text, /https:\/\/nodes\.example\/alpha/);
  assert.equal(sourceCalls, 0);

  // 2. Section preview & reverse sync run 100% locally with zero network calls
  const secRes = await store.generateSectionPreview("general");
  assert.deepEqual(secRes.errors, []);
  store.state.sectionEditMode = true;
  store.state.sectionDraft = secRes.text.replace("log-level: info", "log-level: warning");
  const applied = await store.applySectionEdit();
  assert.deepEqual(applied.errors, []);
  assert.equal(store.cfg.value.logLevel, "warning");
  assert.equal(sourceCalls, 0);

  // 3. Toggle inlineNodes ON -> auto-fetches uncached nodes ONCE across all 6 clients and embeds proxies
  store.setInlineNodes(true);
  assert.equal(store.cfg.value.inlineNodes, true);
  const inlineRes = await store.generatePreview("full", false);
  assert.deepEqual(inlineRes.errors, []);
  assert.doesNotMatch(inlineRes.text, /proxy-providers:/);
  assert.match(inlineRes.text, /name: HK-01/);
  assert.equal(sourceCalls, 1);

  // 4. Switching to sing-box uses already-cached nodes from the single /api/source call -> ZERO extra network calls
  store.switchClient("singbox");
  const sbRes = await store.generatePreview(undefined, false);
  assert.deepEqual(sbRes.errors, []);
  assert.equal(store.state.compileResult.mode, "full");
  assert.match(sbRes.text, /"tag": "HK-01"/);
  assert.equal(sourceCalls, 1);

  // 5. Switching back to Clash and toggling inlineNodes OFF/ON again makes ZERO network calls and supports Undo
  store.switchClient("clash");
  store.setInlineNodes(false);
  assert.equal(store.cfg.value.inlineNodes, undefined);
  assert.equal(store.undo(), true);
  assert.equal(store.cfg.value.inlineNodes, true);
  const previewAgain = await store.previewRemote();
  assert.deepEqual(previewAgain.errors, []);
  assert.match(previewAgain.text, /name: HK-01/);
  assert.equal(sourceCalls, 1);
});

test("manual node import remembers input text, syncs to all clients without leaking to storage, and auto-joins groups selecting all nodes", async (t) => {
  const saved = new Map();
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k) => (saved.has(k) ? saved.get(k) : null),
      setItem: (k, v) => saved.set(k, String(v)),
      removeItem: (k) => saved.delete(k),
    },
  });
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else delete globalThis.localStorage;
  });

  const store = createSubGraftStore();
  t.after(() => store.dispose());

  // Seed a subscription source cached across clients
  store.state.project.subscriptions.push({
    id: "sub-alpha",
    name: "Alpha",
    url: "https://nodes.example/alpha",
    liveNodesByClient: {
      clash: [{ name: "Sub-HK", type: "ss", server: "198.51.100.1", port: 443, cipher: "aes-128-gcm", password: "pw", _subIds: ["sub-alpha"] }],
      singbox: [{ tag: "Sub-HK", type: "shadowsocks", server: "198.51.100.1", server_port: 443, method: "aes-128-gcm", password: "pw", _subIds: ["sub-alpha"] }],
      "singbox-lx": [{ tag: "Sub-HK", type: "shadowsocks", server: "198.51.100.1", server_port: 443, method: "aes-128-gcm", password: "pw", _subIds: ["sub-alpha"] }],
      loon: [{ name: "Sub-HK", _native: "Sub-HK=shadowsocks,198.51.100.1,443,aes-128-gcm,\"pw\"", _subIds: ["sub-alpha"] }],
      quantumultx: [{ name: "Sub-HK", _native: "shadowsocks=198.51.100.1:443,method=aes-128-gcm,password=pw,tag=Sub-HK", _subIds: ["sub-alpha"] }],
      shadowrocket: [{ name: "Sub-HK", _native: "Sub-HK=ss,198.51.100.1,443,encrypt-method=aes-128-gcm,password=\"pw\"", _subIds: ["sub-alpha"] }],
      xray: [{ tag: "Sub-HK", protocol: "shadowsocks", settings: { servers: [{ address: "198.51.100.1", port: 443, method: "aes-128-gcm", password: "pw" }] }, _subIds: ["sub-alpha"] }],
    },
    nodeCounts: { clash: 1, singbox: 1, "singbox-lx": 1, loon: 1, quantumultx: 1, shadowrocket: 1, xray: 1 },
  });

  const manualUri = "ss://YWVzLTEyOC1nY206cGFzcw@198.51.100.99:443#Manual-VPS";
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url === "/api/parse-nodes") {
      const body = JSON.parse(init.body);
      requests.push(body);
      if (body.text.startsWith("{")) {
        return Response.json({
          nodes: [{ tag: "SB-Only", type: "shadowsocks", server: "198.51.100.88", server_port: 443, method: "aes-128-gcm", password: "pw" }],
          warnings: [],
          convertible: false,
          conversions: {
            clash: { error: "无法解析" },
            singbox: { nodes: [{ tag: "SB-Only", type: "shadowsocks", server: "198.51.100.88", server_port: 443, method: "aes-128-gcm", password: "pw" }], warnings: [] },
            "singbox-lx": { nodes: [{ tag: "SB-Only", type: "shadowsocks", server: "198.51.100.88", server_port: 443, method: "aes-128-gcm", password: "pw" }], warnings: [] },
            loon: { error: "无法解析" },
            quantumultx: { error: "无法解析" },
            shadowrocket: { error: "无法解析" },
            xray: { error: "无法解析" },
          },
        });
      }
      return Response.json({
        nodes: [{ name: "Manual-VPS", type: "ss", server: "198.51.100.99", port: 443, cipher: "aes-128-gcm", password: "pw" }],
        warnings: [],
        convertible: true,
        conversions: {
          clash: { nodes: [{ name: "Manual-VPS", type: "ss", server: "198.51.100.99", port: 443, cipher: "aes-128-gcm", password: "pw" }], warnings: [] },
          singbox: { nodes: [{ tag: "Manual-VPS", type: "shadowsocks", server: "198.51.100.99", server_port: 443, method: "aes-128-gcm", password: "pw" }], warnings: [] },
          "singbox-lx": { nodes: [{ tag: "Manual-VPS", type: "shadowsocks", server: "198.51.100.99", server_port: 443, method: "aes-128-gcm", password: "pw" }], warnings: [] },
          loon: { nodes: [{ name: "Manual-VPS", _native: "Manual-VPS=shadowsocks,198.51.100.99,443,aes-128-gcm,\"pw\"" }], warnings: [] },
          quantumultx: { nodes: [{ name: "Manual-VPS", _native: "shadowsocks=198.51.100.99:443,method=aes-128-gcm,password=pw,tag=Manual-VPS" }], warnings: [] },
          shadowrocket: { nodes: [{ name: "Manual-VPS", _native: "Manual-VPS=ss,198.51.100.99,443,encrypt-method=aes-128-gcm,password=\"pw\"" }], warnings: [] },
          xray: { nodes: [{ tag: "Manual-VPS", protocol: "shadowsocks", settings: { servers: [{ address: "198.51.100.99", port: 443, method: "aes-128-gcm", password: "pw" }] } }], warnings: [] },
        },
      });
    }
    throw Error("Unexpected network request: " + url);
  });

  // 1. Import on Clash -> syncs to all 6 clients and remembers editor text without leaking to localStorage
  await store.saveNodesFromEditor(manualUri, undefined, { mode: "import" });
  assert.equal(requests[0].allClients, true);
  for (const client of Object.keys(store.state.project.clients)) {
    assert.equal(store.state.manualNodesTextByClient[client], manualUri, client);
    assert.deepEqual(store.manualNodes(client).map((n) => n.name || n.tag), ["Manual-VPS"], client);
    assert.deepEqual(
      store.state.project.clients[client].nodes.map((n) => n.name || n.tag),
      ["Manual-VPS", "Sub-HK"],
      client,
    );
  }
  assert.equal((saved.get("subgraft-v1") || "").includes("198.51.100.99"), false);
  assert.equal((saved.get("subgraft-v1") || "").includes("Manual-VPS"), false);

  // 2. Policy groups selecting all nodes (SUBSCRIPTION_ALL_ID) automatically include Manual-VPS on every client
  const clashPreview = await store.generatePreview("full", false);
  assert.deepEqual(clashPreview.errors, []);
  assert.match(clashPreview.text, /name: Manual-VPS/);
  assert.match(clashPreview.text, /use:\s*\n\s*- Alpha/);

  store.switchClient("singbox");
  const singboxPreview = await store.generatePreview("full", false);
  assert.deepEqual(singboxPreview.errors, []);
  const sbParsed = singboxPreview.config;
  const sbProxyGroup = sbParsed.outbounds.find((o) => o.type === "selector" && o.outbounds?.includes("Manual-VPS"));
  assert.ok(sbProxyGroup);
  assert.ok(sbProxyGroup.outbounds.includes("Sub-HK"));

  // 3. Importing a sing-box-only JSON updates singbox without wiping Clash's manual nodes
  await store.saveNodesFromEditor('{"outbounds":[]}', undefined, { mode: "import" });
  assert.deepEqual(store.manualNodes("singbox").map((n) => n.tag), ["SB-Only"]);
  assert.deepEqual(store.manualNodes("clash").map((n) => n.name), ["Manual-VPS"]);

  // 4. Undo restores previous manualNodesTextByClient and nodes
  assert.equal(store.undo(), true);
  assert.equal(store.state.manualNodesTextByClient.singbox, manualUri);
  assert.deepEqual(store.manualNodes("singbox").map((n) => n.tag), ["Manual-VPS"]);

  // 5. Clearing text removes manual nodes across all clients while keeping subscription nodes
  await store.saveNodesFromEditor("   ", undefined, { mode: "import" });
  for (const client of Object.keys(store.state.project.clients)) {
    assert.equal(store.manualNodes(client).length, 0, client);
    assert.equal(store.state.manualNodesTextByClient[client], undefined, client);
    assert.deepEqual(store.state.project.clients[client].nodes.map((n) => n.name || n.tag), ["Sub-HK"], client);
  }
});

test("imported manual nodes remain visible in other clients' import modal even for unsupported protocols or single-client restores", async (t) => {
  const saved = new Map();
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k) => (saved.has(k) ? saved.get(k) : null),
      setItem: (k, v) => saved.set(k, String(v)),
      removeItem: (k) => saved.delete(k),
    },
  });
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else delete globalThis.localStorage;
  });

  const store = createSubGraftStore();
  t.after(() => store.dispose());

  const tuicUri = "tuic://11111111-1111-4111-8111-111111111111:secret@198.51.100.55:443?sni=example.com#TUIC-Node";
  const wgJson = JSON.stringify({ outbounds: [{ type: "wireguard", tag: "WG-Only", server: "198.51.100.66", server_port: 51820 }] });

  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url === "/api/parse-nodes") {
      const body = JSON.parse(init.body);
      if (body.text === tuicUri) {
        return Response.json({
          nodes: [{ name: "TUIC-Node", type: "tuic", server: "198.51.100.55", port: 443 }],
          warnings: [],
          convertible: true,
          conversions: {
            clash: { nodes: [{ name: "TUIC-Node", type: "tuic", server: "198.51.100.55", port: 443 }], warnings: [] },
            singbox: { nodes: [{ tag: "TUIC-Node", type: "tuic", server: "198.51.100.55", server_port: 443 }], warnings: [] },
            shadowrocket: { nodes: [{ name: "TUIC-Node", _native: "TUIC-Node=tuic,198.51.100.55,443" }], warnings: [] },
            xray: { error: "Xray 暂不支持参数或协议 tuic" },
            loon: { error: "无法解析订阅节点，或来源含目标客户端不支持的协议" },
            quantumultx: { error: "无法解析订阅节点，或来源含目标客户端不支持的协议" },
          },
        });
      }
      if (body.text === wgJson) {
        return Response.json({
          nodes: [{ tag: "WG-Only", type: "wireguard", server: "198.51.100.66", server_port: 51820 }],
          warnings: [],
          convertible: false,
          conversions: {
            singbox: { nodes: [{ tag: "WG-Only", type: "wireguard", server: "198.51.100.66", server_port: 51820 }], warnings: [] },
            clash: { error: "无法解析订阅节点，或来源含目标客户端不支持的协议" },
            xray: { error: "无法解析订阅节点，或来源含目标客户端不支持的协议" },
            loon: { error: "无法解析订阅节点，或来源含目标客户端不支持的协议" },
            quantumultx: { error: "无法解析订阅节点，或来源含目标客户端不支持的协议" },
            shadowrocket: { error: "无法解析订阅节点，或来源含目标客户端不支持的协议" },
          },
        });
      }
    }
    throw Error("Unexpected network request: " + url);
  });

  // 1. Import TUIC in Clash -> unsupported clients (Xray, Loon, QX) still display imported text + reason
  await store.saveNodesFromEditor(tuicUri, undefined, { mode: "import" });
  assert.equal(store.state.manualNodesText, tuicUri);
  for (const supported of ["clash", "singbox", "shadowrocket"]) {
    const draft = await store.getManualImportDraft(supported);
    assert.equal(draft.text, tuicUri, supported);
    assert.equal(draft.error, "", supported);
  }
  for (const unsupported of ["xray", "loon", "quantumultx"]) {
    const draft = await store.getManualImportDraft(unsupported);
    assert.equal(draft.text, tuicUri, unsupported);
    assert.ok(draft.error, unsupported);
  }
  assert.equal((saved.get("subgraft-v1") || "").includes("198.51.100.55"), false);

  // 2. Clear and import unconvertible sing-box-only JSON -> other empty clients still see it with incompatibility error
  await store.saveNodesFromEditor("", undefined, { mode: "import" });
  store.switchClient("singbox");
  await store.saveNodesFromEditor(wgJson, undefined, { mode: "import" });
  const clashDraft = await store.getManualImportDraft("clash");
  assert.equal(clashDraft.text, wgJson);
  assert.ok(clashDraft.error);

  // 3. Undo restores cleared state cleanly
  assert.equal(store.undo(), true);
  assert.equal(store.state.manualNodesText, "");
  assert.equal((await store.getManualImportDraft("clash")).text, "");

  // 4. Restored manual nodes on a single client (with empty manualNodesText) still surface in other clients' import draft
  store.state.project.clients.clash.nodes = [
    { name: "Restored-HK", type: "ss", server: "198.51.100.77", port: 443, cipher: "aes-128-gcm", password: "pw", _subIds: [SUBSCRIPTION_MANUAL_ID] },
  ];
  const loonFallback = await store.getManualImportDraft("loon");
  assert.match(loonFallback.text, /Restored-HK/);
  assert.equal(loonFallback.sourceClient, "clash");
  assert.equal(loonFallback.canSync, true);
});


test("publishConfig compiles final artifact in browser for remote and inline modes and nodeFileContent reflects inline vs remote per client", async (t) => {
  const saved = new Map();
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k) => (saved.has(k) ? saved.get(k) : null),
      setItem: (k, v) => saved.set(k, String(v)),
      removeItem: (k) => saved.delete(k),
    },
  });
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else delete globalThis.localStorage;
  });

  const store = createSubGraftStore();
  t.after(() => store.dispose());

  store.state.project.clients.clash = createPreset("clash", "simple");
  store.state.project.clients.singbox = createPreset("singbox", "simple");
  store.state.project.clients.loon = createPreset("loon", "simple");
  store.state.project.subscriptions = [
    {
      id: "sub1",
      name: "Alpha",
      url: "https://nodes.example/alpha",
      info: { upload: 10, download: 20, total: 1000, expire: 1800000000 },
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
  ];

  // 1. nodeFileContent shows remote config when inlineNodes is OFF, and switches to inline when ON
  const mhRemote = store.nodeFileContent("clash");
  assert.equal(mhRemote.mode, "remote");
  assert.match(mhRemote.text, /proxy-providers:/);
  assert.match(mhRemote.text, /https:\/\/nodes\.example\/alpha/);
  await assert.rejects(
    store.saveNodesFromEditor("proxies: []", undefined, { mode: "view", client: "clash" }),
    /远程订阅模式/,
  );

  const publishedPayloads = [];
  let sourceFetches = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : {};
    if (url === "/api/source") {
      sourceFetches++;
      return Response.json({
        entries: [{
          id: "sub1",
          info: { upload: 10, download: 20, total: 1000, expire: 1800000000 },
          updatedAt: "2026-12-01T00:00:00.000Z",
          conversions: {
            clash: { nodes: [{ name: "HK-01", type: "ss", server: "198.51.100.1", port: 443, cipher: "aes-128-gcm", password: "pw" }], warnings: [] },
            singbox: { nodes: [{ tag: "HK-01", type: "shadowsocks", server: "198.51.100.1", server_port: 443, method: "aes-128-gcm", password: "pw" }], warnings: [] },
            xray: { nodes: [{ tag: "HK-01", protocol: "shadowsocks", settings: { servers: [{ address: "198.51.100.1", port: 443, method: "aes-128-gcm", password: "pw" }] } }], warnings: [] },
            loon: { nodes: [{ name: "HK-01", _native: "HK-01 = Shadowsocks,198.51.100.1,443,aes-128-gcm,\"pw\"" }], warnings: [] },
            quantumultx: { nodes: [{ name: "HK-01", _native: "shadowsocks=198.51.100.1:443, method=aes-128-gcm, password=pw, tag=HK-01" }], warnings: [] },
            shadowrocket: { nodes: [{ name: "HK-01", _native: "HK-01 = ss, 198.51.100.1, 443, encrypt-method=aes-128-gcm, password=pw" }], warnings: [] },
          },
        }],
      });
    }
    if (url === "/api/publish") {
      publishedPayloads.push(body);
      return Response.json({
        managementToken: "a".repeat(32),
        url: "https://subgraft.example/s/" + "b".repeat(32),
        workspace: true,
      });
    }
    if (url === "/api/publish/workspace") {
      return Response.json({ clients: ["clash"] });
    }
    throw Error("Unexpected fetch: " + url);
  });

  // 2. Remote-link Clash publish sends frontend-compiled YAML artifact with 0 /api/source fetches
  await store.publishConfig();
  assert.equal(sourceFetches, 0);
  assert.equal(publishedPayloads.length, 1);
  assert.match(publishedPayloads[0].artifact.text, /proxy-providers:/);
  assert.equal(publishedPayloads[0].artifact.info, null);

  // 3. Inline sing-box publish auto-hydrates nodes once and sends strict JSON artifact (no JSONC comments!)
  store.switchClient("singbox");
  await store.publishConfig();
  assert.equal(sourceFetches, 1);
  assert.equal(publishedPayloads.length, 2);
  const sbArtifact = JSON.parse(publishedPayloads[1].artifact.text);
  assert.ok(sbArtifact.outbounds.some((o) => o.tag === "HK-01"));
  assert.equal(publishedPayloads[1].artifact.info.download, 20);

  // 4. Turning Clash inlineNodes ON makes nodeFileContent("clash") show inline proxies
  store.switchClient("clash");
  store.setInlineNodes(true);
  const mhInline = store.nodeFileContent("clash");
  assert.equal(mhInline.mode, "inline");
  assert.match(mhInline.text, /HK-01/);
  assert.doesNotMatch(mhInline.text, /proxy-providers:/);
});

test("saveNodesFromEditor sends explicit inputFormat, succeeds across compatible clients when active client is unsupported, and preserves inputFormat in undo/redo", async (t) => {
  const store = createSubGraftStore();
  t.after(() => store.dispose());
  store.switchClient("xray");

  let lastPayload = null;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url === "/api/parse-nodes") {
      lastPayload = JSON.parse(init.body);
      return Response.json({
        nodes: [],
        warnings: [],
        inputFormat: lastPayload.inputFormat,
        importedCount: 1,
        convertible: true,
        conversions: {
          clash: { nodes: [{ name: "TUIC-1", type: "tuic", server: "198.51.100.55", port: 443 }], warnings: [] },
          singbox: { nodes: [{ tag: "TUIC-1", type: "tuic", server: "198.51.100.55", server_port: 443 }], warnings: [] },
          shadowrocket: { nodes: [{ name: "TUIC-1", _native: "TUIC-1=tuic,198.51.100.55,443" }], warnings: [] },
          xray: { error: "Xray 暂不支持参数或协议 tuic" },
          loon: { error: "不支持" },
          quantumultx: { error: "不支持" },
        },
      });
    }
    throw Error("Unexpected fetch: " + url);
  });

  const tuicUri = "tuic://11111111-1111-4111-8111-111111111111:pw@198.51.100.55:443#TUIC-1";
  await store.saveNodesFromEditor(tuicUri, undefined, { mode: "import", inputFormat: "uri" });
  assert.equal(lastPayload.inputFormat, "uri");
  assert.equal(store.state.manualNodesInputFormat, "uri");
  assert.equal(store.manualNodes("clash").length, 1);
  assert.equal(store.manualNodes("singbox").length, 1);
  assert.equal(store.manualNodes("xray").length, 0);
  assert.match(store.state.manualNodesErrorsByClient.xray, /tuic/);

  // Inline client view shows imported node even while main page stays on xray
  assert.match(store.nodeFileContent("singbox").text, /TUIC-1/);
  // Remote client view (Clash default) shows manual node in proxies section
  assert.match(store.nodeFileContent("clash").text, /TUIC-1/);

  // Undo/Redo preserves manualNodesInputFormat
  await store.saveNodesFromEditor("", undefined, { mode: "import", inputFormat: "base64" });
  assert.equal(store.state.manualNodesInputFormat, "base64");
  assert.equal(store.undo(), true);
  assert.equal(store.state.manualNodesInputFormat, "uri");
  assert.equal(store.manualNodes("clash").length, 1);
  assert.equal(store.redo(), true);
  assert.equal(store.state.manualNodesInputFormat, "base64");
  assert.equal(store.manualNodes("clash").length, 0);

  // Plain-text editor helpers handle format="text" cleanly
  const { tokenizeCode } = await import("../src/utils/editor-highlight.js");
  const { newlineEdit } = await import("../src/utils/editor-helpers.js");
  const tokens = tokenizeCode(tuicUri, "text");
  assert.deepEqual(tokens, [[{ type: "plain", text: tuicUri }]]);
  assert.deepEqual(newlineEdit("a: {", 4, 4, "text"), { start: 4, end: 4, text: "\n" });
});

test("Shadowrocket excludeSubscriptionNodes toggle and Clash remoteProviders support undo, template preservation, and source cleanup", async (t) => {
  const { createPreset } = await import("../src/server/presets.mjs");
  const store = createSubGraftStore();
  t.after(() => store.dispose());
  let sourceFetchCalls = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (String(url).includes("/api/source")) {
      sourceFetchCalls++;
      return Response.json({ entries: [] });
    }
    const m = String(url).match(/\/presets\/([a-z]+)-(simple|routing)\.json/);
    if (m) return Response.json(createPreset(m[1], m[2]));
    throw Error("Unexpected fetch: " + url);
  });

  // Add a subscription + manual Shadowrocket node + cached sub node
  store.state.project.subscriptions.push({
    id: "sub-1",
    name: "MainSub",
    url: "https://example.com/sub",
    nodesByClient: {
      shadowrocket: [{ name: "Sub-HK", _subIds: ["sub-1"], _native: "Sub-HK = ss, 1.1.1.1, 443, encrypt-method=aes-128-gcm, password=pw" }],
    },
    nodeCounts: { shadowrocket: 1 },
  });
  store.state.project.clients.shadowrocket.nodes = [
    { name: "Manual-JP", _subIds: ["__manual__"], _native: "Manual-JP = ss, 2.2.2.2, 443, encrypt-method=aes-128-gcm, password=pw" },
    { name: "Sub-HK", _subIds: ["sub-1"], _native: "Sub-HK = ss, 1.1.1.1, 443, encrypt-method=aes-128-gcm, password=pw" },
  ];

  // Switch to Shadowrocket (defaults to excludeSubscriptionNodes: true)
  store.switchClient("shadowrocket");
  assert.equal(store.cfg.value.excludeSubscriptionNodes, true);

  // nodeFileContent returns manual-only nodes
  const nf = store.nodeFileContent("shadowrocket");
  assert.equal(nf.mode, "manual");
  assert.match(nf.text, /Manual-JP/);
  assert.doesNotMatch(nf.text, /Sub-HK/);

  // Preview requires zero /api/source fetches and excludes Sub-HK
  const preview = await store.previewRemote();
  assert.deepEqual(preview.errors, []);
  assert.equal(sourceFetchCalls, 0);
  assert.match(preview.text, /Manual-JP/);
  assert.doesNotMatch(preview.text, /Sub-HK/);

  // Template switch preserves excludeSubscriptionNodes
  await store.chooseTemplate("routing");
  assert.equal(store.cfg.value.excludeSubscriptionNodes, true);

  // Undo/redo works for setExcludeSubscriptionNodes
  store.setExcludeSubscriptionNodes(false);
  assert.equal(store.cfg.value.excludeSubscriptionNodes, false);
  assert.equal(store.undo(), true);
  assert.equal(store.cfg.value.excludeSubscriptionNodes, true);

  // Clash remoteProviders options + template preservation + reset + cleanup on deleteSource
  store.switchClient("clash");
  store.setRemoteProviderOption("sub-1", "interval", 7200);
  store.setRemoteProviderOption("sub-1", "overrideUdp", "true");
  assert.equal(store.cfg.value.remoteProviders["sub-1"].interval, 7200);
  assert.equal(store.cfg.value.remoteProviders["sub-1"].overrideUdp, "true");
  await store.chooseTemplate("routing");
  assert.equal(store.cfg.value.remoteProviders["sub-1"].interval, 7200);

  store.resetRemoteProvider("sub-1");
  assert.equal(store.cfg.value.remoteProviders, undefined);
  assert.equal(store.undo(), true);
  assert.equal(store.cfg.value.remoteProviders["sub-1"].interval, 7200);

  store.deleteSource(0);
  assert.equal(store.cfg.value.remoteProviders, undefined);
});

test("parse-nodes and rules route to custom backend, view-mode native edits parse locally with zero network calls, and async saves guard sourceId/backend races", async (t) => {
  const store = createSubGraftStore();
  t.after(() => store.dispose());
  const customBackend = "https://custom-backend.example";
  store.state.project.backend = customBackend;
  store.switchClient("singbox");

  const calls = [];
  let resolveDeferred;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : undefined;
    calls.push({ url: String(url), body });
    if (String(url).startsWith(customBackend + "/api/rules")) {
      return Response.json({
        folder: "rule/Clash",
        folders: ["rule/Clash/Sub"],
        files: [{ name: "Ad", url: "https://example.test/ad.srs", ext: "srs" }],
      });
    }
    if (String(url) === customBackend + "/api/parse-nodes") {
      if (body?.text === "ss://deferred-race") {
        return await new Promise((resolve) => {
          resolveDeferred = () =>
            resolve(
              Response.json({
                nodes: [{ tag: "Deferred-Node", type: "shadowsocks", server: "198.51.100.9", server_port: 443 }],
                warnings: [],
              }),
            );
        });
      }
      return Response.json({
        importedCount: 1,
        convertible: true,
        nodes: [{ tag: "Remote-Parsed", type: "shadowsocks", server: "198.51.100.1", server_port: 443 }],
        warnings: [],
        conversions: {
          singbox: { nodes: [{ tag: "Remote-Parsed", type: "shadowsocks", server: "198.51.100.1", server_port: 443 }], warnings: [] },
          clash: { nodes: [{ name: "Remote-Parsed", type: "ss", server: "198.51.100.1", port: 443 }], warnings: [] },
        },
      });
    }
    throw Error("Unexpected fetch: " + url);
  });

  // 1. import mode sends /api/parse-nodes to custom backend
  await store.saveNodesFromEditor("ss://YWVzLTEyOC1nY206cHc=@198.51.100.1:443#Remote-Parsed", undefined, {
    mode: "import",
    inputFormat: "uri",
  });
  assert.equal(calls.at(-1).url, customBackend + "/api/parse-nodes");
  assert.equal(store.manualNodes("singbox").length, 1);

  // 2. /api/rules routes through custom backend, caches for 5 min TTL, deduplicates concurrent calls, and retains cache across client switch
  await Promise.all([store.loadRepo(), store.loadRepo()]);
  const ruleCalls = () => calls.filter((c) => c.url.startsWith(customBackend + "/api/rules")).length;
  assert.equal(ruleCalls(), 1);
  assert.equal(store.state.repoFiles.length, 1);
  // Switching singbox -> clash -> singbox hits cache with 0 extra network calls
  store.switchClient("clash");
  store.switchClient("singbox");
  await store.loadRepo();
  assert.equal(ruleCalls(), 1);

  // 3. Single-client view-mode native edit parses locally with ZERO network calls
  const countBeforeLocal = calls.length;
  store.state.project.subscriptions = [
    { id: "sub-first", name: "First", url: "https://nodes.example/1" },
    { id: "sub-second", name: "Second", url: "https://nodes.example/2" },
  ];
  const nativeSingbox = JSON.stringify({
    outbounds: [{ tag: "Local-Native", type: "shadowsocks", server: "198.51.100.2", server_port: 443, method: "aes-128-gcm", password: "pw" }],
  });
  await store.saveNodesFromEditor(nativeSingbox, 1, { mode: "view", client: "singbox" });
  assert.equal(calls.length, countBeforeLocal, "native single-client view edit must not hit backend");
  assert.equal(store.state.project.subscriptions[1].nodesByClient.singbox[0].tag, "Local-Native");

  // 4. Async URI view-mode edit re-locates subscription by sourceId even if earlier subscription is deleted mid-flight
  const inFlightSave = store.saveNodesFromEditor("ss://deferred-race", 1, { mode: "view", client: "singbox" });
  // Delete index 0 while index 1 ("sub-second") save is in flight
  store.state.project.subscriptions.splice(0, 1);
  resolveDeferred();
  await inFlightSave;
  assert.equal(store.state.project.subscriptions.length, 1);
  assert.equal(store.state.project.subscriptions[0].id, "sub-second");
  assert.equal(store.state.project.subscriptions[0].nodesByClient.singbox[0].tag, "Deferred-Node");

  // 5. Async save discards stale result if backend switches mid-flight
  const staleSave = store.saveNodesFromEditor("ss://deferred-race", 0, { mode: "view", client: "singbox" });
  store.state.project.backend = "https://other-backend.example";
  resolveDeferred();
  await staleSave;
  assert.equal(store.state.project.subscriptions[0].nodesByClient.singbox[0].tag, "Deferred-Node");
});

test("syncPublication updates clean Undo baseline (M-9), schedules preview refresh, throttles auto calls within 30s, and handles knownVersion/unchanged", async (t) => {
  const saved = new Map();
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key) => saved.get(key) ?? null,
      setItem: (key, value) => saved.set(key, value),
      removeItem: (key) => saved.delete(key),
    },
  });
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else delete globalThis.localStorage;
  });

  const token = "a".repeat(32);
  const pullUrl = "https://subgraft.example/s/" + "b".repeat(32);
  const remoteConfig = createPreset("clash", "simple");
  remoteConfig.panel.secret = "top-secret-token";
  const remoteSources = [{ id: "sub1", name: "Main", url: "https://nodes.example/sub1" }];
  const draftBodies = [];
  let draftMode = "full";

  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : {};
    if (String(url).endsWith("/api/publish/workspace")) {
      return Response.json({
        clients: ["clash"],
        drafts: [{ client: "clash", config: remoteConfig, sources: remoteSources, url: pullUrl, storage: "default", version: 7 }],
      });
    }
    if (String(url).endsWith("/api/publish/draft")) {
      draftBodies.push(body);
      if (draftMode === "unchanged") {
        return Response.json({ unchanged: true, version: 7 });
      }
      return Response.json({
        client: "clash",
        config: remoteConfig,
        sources: remoteSources,
        url: pullUrl,
        storage: "default",
        version: 7,
      });
    }
    throw Error("Unexpected fetch: " + url);
  });

  // First session claims workspace in 1 batch request (0 /api/publish/draft calls)
  const first = createSubGraftStore();
  await first.claimPublication(token);
  assert.equal(draftBodies.length, 0);
  assert.equal(first.cfg.value.panel.secret, "top-secret-token");
  assert.equal(first.state.project.subscriptions[0].url, "https://nodes.example/sub1");
  first.dispose();

  // Reloaded session starts stripped (no secret, blank source URL) on preview page
  const reloaded = createSubGraftStore();
  t.after(() => reloaded.dispose());
  assert.equal(reloaded.cfg.value.panel.secret, "");
  assert.equal(reloaded.state.project.subscriptions[0].url, "");
  reloaded.state.appView = "config";
  reloaded.state.page = "preview";
  reloaded.state.compileResult = { text: "stale: true\n", mode: "template", client: "clash", errors: [] };

  await reloaded.syncPublication({ auto: true, force: true });
  assert.equal(draftBodies.length, 1);
  assert.equal(reloaded.cfg.value.panel.secret, "top-secret-token");
  assert.equal(reloaded.state.project.subscriptions[0].url, "https://nodes.example/sub1");
  // Stale preview was invalidated by scheduleCompile()
  assert.equal(reloaded.state.compileResult, null);
  // Undo stack stays clean; subsequent edit + Undo MUST preserve synced credentials & subscriptions!
  assert.equal(reloaded.state.canUndo, false);
  reloaded.cfg.value.logLevel = "debug";
  reloaded.save({ markCustom: true });
  assert.equal(reloaded.undo(), true);
  assert.equal(reloaded.cfg.value.panel.secret, "top-secret-token");
  assert.equal(reloaded.state.project.subscriptions[0].url, "https://nodes.example/sub1");

  // Auto sync within 30s throttle window is skipped
  await reloaded.syncPublication({ auto: true });
  assert.equal(draftBodies.length, 1);

  // Forced/manual sync passes knownVersion and handles { unchanged: true } cleanly
  draftMode = "unchanged";
  await reloaded.syncPublication({ auto: true, force: true });
  assert.equal(draftBodies.length, 2);
  assert.equal(draftBodies[1].knownVersion, 7);
  assert.equal(reloaded.cfg.value.panel.secret, "top-secret-token");
});

test("remote mode omits sources[].nodes, backendInfo caches health with TTL, /api/source uses compact + per-source dedupe, and Undo restores deleted remote sub caches", async (t) => {
  const store = createSubGraftStore();
  t.after(() => store.dispose());

  let healthCalls = 0;
  const sourceBatches = [];
  let publishedPayload = null;
  const sub1Resolvers = [];
  let markSub1Started;
  const sub1Started = new Promise((resolve) => { markSub1Started = resolve; });

  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : undefined;
    if (String(url).endsWith("/api/health")) {
      healthCalls++;
      return Response.json({ ok: true, version: 2 });
    }
    if (String(url).endsWith("/api/source")) {
      sourceBatches.push(body);
      if (body.sources.some((s) => s.id === "sub1")) {
        markSub1Started();
        await new Promise((resolve) => {
          sub1Resolvers.push(resolve);
        });
      }
      return Response.json({
        entries: body.sources.map((s) => ({
          id: s.id,
          info: { upload: 1, download: 2, total: 100 },
          updatedAt: "2026-12-04T00:00:00.000Z",
          conversions: {
            clash: { nodes: [{ name: s.id + "-HK", type: "ss", server: "198.51.100.1", port: 443, cipher: "aes-128-gcm", password: "pw" }], warnings: [] },
            singbox: { nodes: [{ tag: s.id + "-HK", type: "shadowsocks", server: "198.51.100.1", server_port: 443, method: "aes-128-gcm", password: "pw" }], warnings: [] },
          },
        })),
      });
    }
    if (String(url).endsWith("/api/publish")) {
      publishedPayload = body;
      return Response.json({ managementToken: "a".repeat(32), url: "https://subgraft.example/s/" + "b".repeat(32) });
    }
    throw Error("Unexpected fetch: " + url);
  });

  // 1. backendInfo caches /api/health until fresh: true
  await store.backendInfo();
  await store.backendInfo();
  assert.equal(healthCalls, 1);
  await store.backendInfo(store.state.project.backend, true);
  assert.equal(healthCalls, 2);

  // 2. Concurrent ensureSubscriptionNodes + refreshSources deduplicates sub1 per (base, sourceId, url) and sends compact: true
  store.state.project.subscriptions = [
    { id: "sub1", name: "Sub1", url: "https://nodes.example/sub1" },
  ];
  const p1 = store.ensureSubscriptionNodes({ client: "clash", force: false, silent: true });
  store.state.project.subscriptions.push({ id: "sub2", name: "Sub2", url: "https://nodes.example/sub2" });
  const p2 = store.refreshSources();
  await sub1Started;
  await new Promise((r) => setTimeout(r, 0));
  while (sub1Resolvers.length) sub1Resolvers.shift()();
  await Promise.all([p1, p2]);
  assert.equal(sourceBatches.length, 2);
  assert.equal(sourceBatches[0].compact, true);
  assert.equal(sourceBatches[0].force, false);
  assert.deepEqual(sourceBatches[0].sources.map((s) => s.id), ["sub1"]);
  assert.equal(sourceBatches[1].force, true);
  assert.deepEqual(sourceBatches[1].sources.map((s) => s.id), ["sub1", "sub2"]);
  assert.ok(store.state.project.clients.clash.nodes.some((n) => n.name === "sub1-HK"));
  assert.ok(store.state.project.clients.clash.nodes.some((n) => n.name === "sub2-HK"));

  // 3. Remote subscription mode (Clash default) does NOT carry leftover sources[].nodes on publish
  store.state.project.subscriptions[0].nodesByClient = {
    clash: [{ name: "Leftover", type: "ss", server: "198.51.100.8", port: 443 }],
  };
  await store.publishConfig();
  assert.equal(publishedPayload.sources[0].nodes, undefined);

  // 4. Undo strips volatile remote subscription node caches in history snapshot and re-hydrates them on delete + Undo
  store.state.project.clients.clash.nodes.push({ name: "Manual-Keep", type: "ss", server: "198.51.100.7", port: 443, _subIds: [SUBSCRIPTION_MANUAL_ID] });
  store.save({ immediatePersist: true });
  store.deleteSource(0);
  assert.equal(store.state.project.subscriptions.length, 1);
  assert.equal(store.state.project.clients.clash.nodes.some((n) => n.name === "sub1-HK"), false);
  assert.equal(store.undo(), true);
  assert.equal(store.state.project.subscriptions.length, 2);
  assert.ok(store.state.project.subscriptions[0].liveNodesByClient.clash.some((n) => n.name === "sub1-HK"));
  assert.ok(store.state.project.clients.clash.nodes.some((n) => n.name === "sub1-HK"));
  assert.ok(store.state.project.clients.clash.nodes.some((n) => n.name === "Manual-Keep"));
});

test("toggleEntryEnabled clears item.enabled === false, Xray balancers support group-subscriptions drag reorder, and store barrel exports stay clean", async () => {
  const barrel = await import("../src/stores/index.js");
  assert.equal(typeof barrel.shouldShowBackendPrompt, "function");
  assert.equal(typeof barrel.dismissBackendPrompt, "function");
  assert.equal(typeof barrel.subscriptionNodes, "function");

  const { isEntryEnabled } = await import("../src/shared/model.js");
  const store = createSubGraftStore();
  try {
    // Redundant store.api and store.nodesText are no longer exposed
    assert.equal("api" in store, false);
    assert.equal("nodesText" in store, false);

    // toggleEntryEnabled clears stale item.enabled === false on groups, extensions, dns, and balancers
    const group = store.cfg.value.groups[0];
    group.enabled = false;
    assert.equal(isEntryEnabled(store.cfg.value, "groups", group, 0), false);
    store.toggleEntryEnabled("groups", group, 0, true);
    assert.equal("enabled" in group, false);
    assert.equal(isEntryEnabled(store.cfg.value, "groups", group, 0), true);

    store.toggleEntryEnabled("groups", group, 0, false);
    assert.equal(isEntryEnabled(store.cfg.value, "groups", group, 0), false);
    store.toggleEntryEnabled("groups", group, 0, true);
    assert.equal(isEntryEnabled(store.cfg.value, "groups", group, 0), true);
    assert.equal(Object.keys(store.cfg.value.entryEnabled || {}).length, 0);

    // Xray balancers support group-subscriptions:<balancerId> drag reordering
    store.switchClient("xray");
    store.addBalancer(0);
    const balancer = store.cfg.value.balancers[0];
    balancer.enabled = false;
    store.toggleEntryEnabled("balancers", balancer, 0, true);
    assert.equal(isEntryEnabled(store.cfg.value, "balancers", balancer, 0), true);

    balancer.includeSubscriptions = [SUBSCRIPTION_MANUAL_ID, "sub-a", "sub-b"];
    store.reorderZone(`group-subscriptions:${balancer.id}`, 0, 2, { commit: true });
    assert.deepEqual(balancer.includeSubscriptions, ["sub-a", "sub-b", SUBSCRIPTION_MANUAL_ID]);
  } finally {
    store.dispose();
  }
});

test("fetchBuiltinPreset deduplicates concurrent requests and recovers after failure", async () => {
  const { fetchBuiltinPreset } = await import("../src/utils/presets.js");
  let calls = 0;
  let release;
  const cache = new Map();
  const slowFetch = () => {
    calls++;
    return new Promise((resolve) => {
      release = () => resolve(Response.json(createPreset("clash", "simple")));
    });
  };
  const p1 = fetchBuiltinPreset("clash", "simple", { fetchImpl: slowFetch, cache });
  const p2 = fetchBuiltinPreset("clash", "simple", { fetchImpl: slowFetch, cache });
  assert.equal(calls, 1);
  release();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.notEqual(r1, r2, "each caller receives an isolated hydrated clone");
  assert.equal(r1.templateId, "simple");

  // Failure deletes in-flight promise so retry succeeds
  let attempts = 0;
  const flakyFetch = async () => {
    attempts++;
    if (attempts === 1) throw Error("network down");
    return Response.json(createPreset("singbox", "simple"));
  };
  await assert.rejects(fetchBuiltinPreset("singbox", "simple", { fetchImpl: flakyFetch, cache }), /network down/);
  const recovered = await fetchBuiltinPreset("singbox", "simple", { fetchImpl: flakyFetch, cache });
  assert.equal(attempts, 2);
  assert.equal(recovered.templateId, "simple");
});

test("editorCompletion YAML indentation-stack and single-pass JSON scanner cover edge cases accurately", async () => {
  const { editorCompletion } = await import("../src/utils/editor-completion.js");
  const atEnd = (client, format, text, scope = "preview", section) =>
    editorCompletion(text, text.length, { client, format, scope, section });

  // 1. YAML list item with variant discriminator & sibling key filtering
  const vlessProxy = atEnd("clash", "yaml", "proxies:\n  - name: HK\n    type: vless\n    fl");
  assert.ok(vlessProxy.fields.includes("flow"));
  assert.equal(vlessProxy.fields.includes("name"), false);
  assert.equal(vlessProxy.fields.includes("type"), false);

  // 2. Zero-indented YAML sequence under mapping key
  const zeroIndentSeq = atEnd("clash", "yaml", "proxies:\n- name: HK\n  type: ss\n  ci");
  assert.ok(zeroIndentSeq.fields.includes("cipher"));

  // 3. Nested mapping inside list item inherits parent variant discriminator
  const nestedWs = atEnd("clash", "yaml", "proxies:\n  - name: HK\n    type: vmess\n    h2-opts:\n      pa");
  assert.ok(nestedWs.fields.includes("path"));

  // 4. Top-level sequence in node-import scope & downward sibling filtering
  const topArrayText = "- na\n  type: trojan\n  sni: example.com";
  const topArray = editorCompletion(topArrayText, 4, { client: "clash", format: "yaml", scope: "node-import" });
  assert.ok(topArray.fields.includes("name"));
  assert.equal(topArray.fields.includes("type"), false);
  assert.equal(topArray.fields.includes("sni"), false);

  // 5. YAML rules and sub-rules return Clash rule types; block scalar returns null
  const ruleLine = atEnd("clash", "yaml", "rules:\n  - DOM");
  assert.ok(ruleLine.fields.includes("DOMAIN-SUFFIX"));
  const subRuleLine = atEnd("clash", "yaml", "sub-rules:\n  custom:\n    - GEO");
  assert.ok(subRuleLine.fields.includes("GEOSITE"));
  assert.equal(atEnd("clash", "yaml", "payload: |\n  foo"), null);

  // 6. Value completion on a dash line
  const dashVal = atEnd("clash", "yaml", "proxies:\n  - type: vl");
  assert.ok(dashVal.fields.includes("vless"));

  // 7. JSON single-pass comment detection and forward sibling filtering
  assert.equal(atEnd("singbox", "json", "{\n  // log"), null);
  const insideBlock = "{\n  /* com ment */\n}";
  assert.equal(editorCompletion(insideBlock, 10, { client: "singbox", format: "json", scope: "preview" }), null);
  const afterBlock = "{\n  /* ok */ \"lo";
  assert.ok(atEnd("singbox", "json", afterBlock).fields.includes("log"));
  const withTrailingSibling = "{\"in\n  ,\"outbounds\": []}";
  const resWithSibling = editorCompletion(withTrailingSibling, 4, { client: "singbox", format: "json", scope: "preview" });
  assert.ok(resWithSibling.fields.includes("inbounds"));
  assert.equal(resWithSibling.fields.includes("outbounds"), false);
});

test("Base64 full backup encodes pure JSON with credentials, URLs, and manual nodes while excluding cached sub nodes and tokens", async (t) => {
  const { decodeBase64Json, parseBackupText } = await import("../src/utils/backup.js");
  const saved = new Map();
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key) => saved.get(key) ?? null,
      setItem: (key, value) => saved.set(key, value),
      removeItem: (key) => saved.delete(key),
    },
  });
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else delete globalThis.localStorage;
  });

  const store = createSubGraftStore();
  t.after(() => store.dispose());
  store.state.project.name = "中文工作区";
  store.state.project.clients.clash.panel.secret = "my-panel-secret-123";
  store.state.project.clients.clash.sectionOverrides = { general: "mixed-port: 9999\n" };
  store.state.project.clients.loon.mitm.p12 = "BASE64P12DATA";
  store.state.project.clients.loon.mitm.passphrase = "cert-pass";
  store.state.project.clients.shadowrocket.excludeSubscriptionNodes = false;
  store.state.project.subscriptions = [
    {
      id: "sub-1",
      name: "机场一号",
      url: "https://provider.example/sub?token=secret",
      info: { upload: 10, download: 20, total: 100 },
      updatedAt: "2026-12-01T00:00:00.000Z",
      liveNodesByClient: { clash: [{ name: "Cached-HK", type: "ss", server: "1.1.1.1", port: 443 }] },
      nodesByClient: { clash: [{ name: "Cached-HK", type: "ss", server: "1.1.1.1", port: 443 }] },
    },
  ];
  store.state.project.clients.clash.nodes = [
    { name: "Manual-JP", type: "ss", server: "2.2.2.2", port: 443, cipher: "aes-128-gcm", password: "pw", _subIds: ["__manual__"] },
    { name: "Cached-HK", type: "ss", server: "1.1.1.1", port: 443, cipher: "aes-128-gcm", password: "pw", _subIds: ["sub-1"] },
  ];
  // Simulate saved management token in localStorage — must NOT appear in Base64 backup
  saved.set("subgraft-publications-v2", JSON.stringify({
    [JSON.stringify(["workspace", ""])]: { managementToken: "t".repeat(32) },
  }));

  const b64 = store.createBase64Backup();
  assert.doesNotMatch(b64, /^\{/);
  // Standard Base64 decode yields pure JSON directly
  const decodedJson = JSON.parse(Buffer.from(b64, "base64").toString("utf8"));
  assert.deepEqual(decodeBase64Json(b64), decodedJson);
  assert.equal(decodedJson.name, "中文工作区");
  assert.equal(decodedJson.subscriptions[0].url, "https://provider.example/sub?token=secret");
  assert.equal(decodedJson.subscriptions[0].liveNodesByClient, undefined);
  assert.equal(decodedJson.subscriptions[0].nodesByClient, undefined);
  assert.equal(decodedJson.clients.clash.panel.secret, "my-panel-secret-123");
  assert.equal(decodedJson.clients.loon.mitm.p12, "BASE64P12DATA");
  assert.equal(decodedJson.clients.clash.nodes.length, 1);
  assert.equal(decodedJson.clients.clash.nodes[0].name, "Manual-JP");
  assert.equal(JSON.stringify(decodedJson).includes("t".repeat(32)), false);

  // Import into a fresh store restores full credentials, URLs, explicit shadowrocket flag, and manual nodes
  const target = createSubGraftStore();
  t.after(() => target.dispose());
  const parsed = parseBackupText(b64);
  assert.equal(parsed.format, "base64");
  const outcome = target.importBackupText(b64);
  assert.equal(outcome.format, "base64");
  assert.equal(target.state.project.name, "中文工作区");
  assert.equal(target.state.project.subscriptions[0].url, "https://provider.example/sub?token=secret");
  assert.equal(target.state.project.clients.clash.panel.secret, "my-panel-secret-123");
  assert.equal(target.state.project.clients.clash.sectionOverrides.general, "mixed-port: 9999\n");
  assert.equal(target.state.project.clients.loon.mitm.p12, "BASE64P12DATA");
  assert.equal(target.state.project.clients.loon.mitm.passphrase, "cert-pass");
  assert.equal(target.state.project.clients.shadowrocket.excludeSubscriptionNodes, false);
  assert.equal(target.state.project.clients.clash.nodes.length, 1);
  assert.equal(target.state.project.clients.clash.nodes[0].name, "Manual-JP");

  // Invalid inputs reject cleanly
  assert.throws(() => target.importBackupText(""), /不能为空/);
  assert.throws(() => target.importBackupText("not@valid!base64"), /不是有效的 Base64/);
});

test("syncWorkspace restores all published clients in one request without refresh and publishAllPublished updates dirty clients in batch", async (t) => {
  const saved = new Map();
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key) => saved.get(key) ?? null,
      setItem: (key, value) => saved.set(key, value),
      removeItem: (key) => saved.delete(key),
    },
  });
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else delete globalThis.localStorage;
  });

  const token = "m".repeat(32);
  const clashUrl = "https://subgraft.example/s/" + "1".repeat(32);
  const loonUrl = "https://subgraft.example/s/" + "2".repeat(32);
  const sbUrl = "https://subgraft.example/s/" + "3".repeat(32);

  const clashRemote = createPreset("clash", "simple");
  clashRemote.panel.secret = "clash-secret";
  const loonRemote = createPreset("loon", "simple");
  loonRemote.mitm.passphrase = "loon-pass";
  const sbRemote = createPreset("singbox", "simple");
  const remoteSources = [{ id: "sub1", name: "Main", url: "https://nodes.example/sub1" }];

  const workspaceCalls = [];
  const draftCalls = [];
  const sourceCalls = [];
  const publishCalls = [];

  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : {};
    const targetUrl = String(url);
    if (targetUrl.endsWith("/api/publish/workspace")) {
      workspaceCalls.push(body);
      return Response.json({
        clients: ["clash", "loon", "singbox"],
        drafts: {
          clash: { client: "clash", config: clashRemote, sources: remoteSources, url: clashUrl, storage: "default", version: 2 },
          loon: { client: "loon", config: loonRemote, sources: remoteSources, url: loonUrl, storage: "default", version: 3 },
          singbox: { client: "singbox", config: sbRemote, sources: remoteSources, url: sbUrl, storage: "default", version: 4 },
        },
      });
    }
    if (targetUrl.endsWith("/api/publish/draft")) {
      draftCalls.push(body);
      return Response.json({ error: "unexpected" }, { status: 500 });
    }
    if (targetUrl.endsWith("/api/source")) {
      sourceCalls.push(body);
      return Response.json({
        entries: [
          {
            id: "sub1",
            updatedAt: "2026-12-04T00:00:00.000Z",
            conversions: {
              clash: { nodes: [{ name: "HK-1", type: "ss", server: "1.1.1.1", port: 443, cipher: "aes-128-gcm", password: "pw" }], warnings: [] },
              singbox: { nodes: [{ tag: "HK-1", type: "shadowsocks", server: "1.1.1.1", server_port: 443, method: "aes-128-gcm", password: "pw" }], warnings: [] },
              loon: { nodes: [{ name: "HK-1", _native: "HK-1 = Shadowsocks, 1.1.1.1, 443, aes-128-gcm, \"pw\"" }], warnings: [] },
            },
          },
        ],
      });
    }
    if (targetUrl.endsWith("/api/publish")) {
      publishCalls.push(body);
      const urlMap = { clash: clashUrl, loon: loonUrl, singbox: sbUrl };
      return Response.json({ url: urlMap[body.client], storage: "default", version: 10, workspace: true });
    }
    throw Error("Unexpected fetch: " + targetUrl);
  });

  // Seed localStorage with workspace token + stripped project (simulating reload after previous session;
  // singbox remains unhydrated as if published from another device)
  const initial = createSubGraftStore();
  initial.state.project.clients.clash = structuredClone(clashRemote);
  initial.state.project.clients.loon = structuredClone(loonRemote);
  initial.markClientHydrated("clash");
  initial.markClientHydrated("loon");
  initial.save({ immediatePersist: true });
  initial.dispose();
  saved.set("subgraft-publications-v2", JSON.stringify({
    [JSON.stringify(["workspace", ""])]: { managementToken: token },
    [JSON.stringify(["clash", ""])]: { url: clashUrl, managementToken: token, storage: "default", sourceIds: ["sub1"] },
    [JSON.stringify(["xray", ""])]: { url: "https://subgraft.example/s/" + "9".repeat(32), managementToken: token, storage: "default" },
  }));

  const store = createSubGraftStore();
  t.after(() => store.dispose());
  await store.syncWorkspace({ auto: true, force: true });

  // Single workspace call without refresh, zero /api/publish/draft calls
  assert.equal(workspaceCalls.length, 1);
  assert.equal(workspaceCalls[0].includeDrafts, true);
  assert.equal(workspaceCalls[0].refresh, undefined);
  assert.equal(draftCalls.length, 0);

  // All 3 published clients restored (credentials, URLs, sources), revoked xray marked stale
  assert.equal(store.state.project.clients.clash.panel.secret, "clash-secret");
  assert.equal(store.state.project.clients.loon.mitm.passphrase, "loon-pass");
  assert.equal(store.state.project.subscriptions[0].url, "https://nodes.example/sub1");
  assert.deepEqual(store.publishedClients.value.map(([id]) => id).sort(), ["clash", "loon", "singbox"]);
  assert.equal(store.updatablePublishedClients.value.length, 0);

  // Switching clients causes 0 backend calls
  store.switchClient("loon");
  store.switchClient("singbox");
  assert.equal(workspaceCalls.length, 1);
  assert.equal(draftCalls.length, 0);

  // Modify clash and singbox (leave loon clean) -> only clash and singbox are updatable
  store.state.project.clients.clash.logLevel = "debug";
  store.state.project.clients.singbox.logLevel = "debug";
  store.save({ markCustom: true });
  assert.deepEqual(store.updatablePublishedClients.value.map(([id]) => id).sort(), ["clash", "singbox"]);

  // publishAllPublished hydrates /api/source ONCE for singbox and updates only the 2 dirty clients
  const res = await store.publishAllPublished();
  assert.equal(sourceCalls.length, 1);
  assert.equal(res.failed.length, 0);
  assert.deepEqual(res.updated.map(({ client }) => client).sort(), ["clash", "singbox"]);
  assert.deepEqual(publishCalls.map(({ client }) => client).sort(), ["clash", "singbox"]);
  assert.equal(store.updatablePublishedClients.value.length, 0);
});

test("reloading published workspace and Undo/Redo cache traffic info and expiry alongside cached nodes", async (t) => {
  const saved = new Map();
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key) => saved.get(key) ?? null,
      setItem: (key, value) => saved.set(key, value),
      removeItem: (key) => saved.delete(key),
    },
  });
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else delete globalThis.localStorage;
  });

  const token = "c".repeat(32);
  const clashUrl = "https://subgraft.example/s/" + "d".repeat(32);
  const clashRemote = createPreset("clash", "simple");
  const ts = "2026-12-04T06:00:00.000Z";
  const info = { upload: 1024, download: 2048, total: 100 * 1024 ** 3, expire: 1900000000 };
  const cachedNode = { name: "Edge-HK", type: "vless", server: "1.1.1.1", port: 443, uuid: "11111111-1111-1111-1111-111111111111" };

  // 1. Seed localStorage as if user refreshed subscription (updatedAt=ts, info=info), published, then reloaded:
  // stripSecrets retains updatedAt & nodeCounts while stripping url, nodes, and info.
  const writer = createSubGraftStore();
  writer.state.project.clients.clash = structuredClone(clashRemote);
  writer.state.project.subscriptions = [{
    id: "sub1",
    name: "Edge",
    url: "https://edge.example/sub",
    info,
    updatedAt: ts,
    nodeCounts: { clash: 1 },
    liveNodesByClient: { clash: [cachedNode] },
  }];
  writer.markClientHydrated("clash");

  // Also check publishConfig caches sourceStats for remote-link clash while keeping top-level info null
  let publishedArtifact = null;
  const fetchMock = t.mock.method(globalThis, "fetch", async (url, init) => {
    if (String(url).endsWith("/api/publish")) {
      publishedArtifact = JSON.parse(init.body).artifact;
      return Response.json({ managementToken: token, url: clashUrl, storage: "default", version: 1, workspace: true });
    }
    throw Error("Unexpected fetch: " + url);
  });
  await writer.publishConfig();
  fetchMock.mock.restore();
  assert.equal(publishedArtifact.info, null);
  assert.equal(publishedArtifact.sourceStats.length, 1);
  assert.deepEqual(publishedArtifact.sourceStats[0].info, info);
  assert.equal(publishedArtifact.sourceStats[0].updatedAt, ts);

  // Also test Undo/Redo subNodeCache retains traffic info & expiry after a refresh
  writer.save({ immediatePersist: true });
  writer.state.project.subscriptions[0].info = { ...info, download: 4096 };
  writer.state.project.subscriptions[0].updatedAt = "2026-12-04T06:05:00.000Z";
  writer.cfg.value.logLevel = "debug";
  writer.save({ markCustom: true });
  writer.undo();
  assert.equal(writer.state.project.subscriptions[0].info.download, 4096);
  assert.equal(writer.state.project.subscriptions[0].info.expire, 1900000000);
  assert.equal(writer.state.project.subscriptions[0].updatedAt, "2026-12-04T06:05:00.000Z");
  assert.equal(writer.state.project.subscriptions[0].liveNodesByClient.clash.length, 1);

  // Reset updatedAt to ts for the reload test (matching server draft timestamp)
  writer.state.project.subscriptions[0].updatedAt = ts;
  writer.state.project.subscriptions[0].info = info;
  writer.save({ immediatePersist: true });
  writer.dispose();

  saved.set("subgraft-publications-v2", JSON.stringify({
    [JSON.stringify(["workspace", ""])]: { managementToken: token },
    [JSON.stringify(["clash", ""])]: { url: clashUrl, managementToken: token, storage: "default", sourceIds: ["sub1"] },
  }));

  t.mock.method(globalThis, "fetch", async (url) => {
    if (String(url).endsWith("/api/publish/workspace")) {
      return Response.json({
        clients: ["clash"],
        drafts: {
          clash: {
            client: "clash",
            config: clashRemote,
            sources: [{ id: "sub1", name: "Edge", url: "https://edge.example/sub", info, updatedAt: ts }],
            sourceStats: [{ id: "sub1", info, updatedAt: ts, nodeCount: 1 }],
            sourceNodes: [{ id: "sub1", nodes: [cachedNode] }],
            url: clashUrl,
            storage: "default",
            version: 1,
          },
        },
      });
    }
    throw Error("Unexpected fetch: " + url);
  });

  // 2. Reload: localStorage has updatedAt=ts & url="" & info=undefined.
  // syncWorkspace MUST restore BOTH info (traffic + expiry) AND cached liveNodesByClient!
  const reader = createSubGraftStore();
  t.after(() => reader.dispose());
  assert.equal(reader.state.project.subscriptions[0].url, "");
  assert.equal(reader.state.project.subscriptions[0].info, undefined);
  assert.equal(reader.state.project.subscriptions[0].updatedAt, ts);

  await reader.syncWorkspace({ auto: true, force: true });
  assert.equal(reader.state.project.subscriptions[0].url, "https://edge.example/sub");
  assert.deepEqual(reader.state.project.subscriptions[0].info, info);
  assert.equal(reader.state.project.subscriptions[0].updatedAt, ts);
  assert.equal(reader.state.project.subscriptions[0].liveNodesByClient.clash.length, 1);
  assert.equal(reader.state.project.subscriptions[0].liveNodesByClient.clash[0].name, "Edge-HK");
});

test("app-info exposes package.json version, version tag formatting, and project links", async () => {
  const { readFile } = await import("node:fs/promises");
  const appInfo = await import("../src/utils/app-info.js");
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const viteCfg = await readFile(new URL("../vite.config.js", import.meta.url), "utf8");

  assert.equal(appInfo.APP_NAME, "SubGraft");
  assert.equal(appInfo.APP_VERSION, pkg.version);
  assert.equal(appInfo.APP_VERSION_TAG, `v${pkg.version}`);
  assert.equal(appInfo.formatVersionTag("1.2.3"), "v1.2.3");
  assert.equal(appInfo.formatVersionTag("v1.2.3"), "v1.2.3");
  assert.equal(appInfo.formatVersionTag("  V2.0.0-beta.1 "), "v2.0.0-beta.1");
  assert.equal(appInfo.APP_REPO_URL, "https://github.com/Fallensakura715/Sub-Graft");
  assert.equal(appInfo.APP_README_URL, "https://github.com/Fallensakura715/Sub-Graft#readme");
  assert.match(viteCfg, /__SUBGRAFT_VERSION__/);
});

test("custom JSON rules and fragments summarize cleanly instead of displaying a bare brace", async () => {
  const { customRuleMeta, fragmentDisplayName, ruleDisplayName } = await import("../src/utils/format-label.js");
  const logicalRule = {
    ...newRule(),
    type: "custom",
    name: "",
    values: JSON.stringify(
      {
        type: "logical",
        mode: "and",
        rules: [
          { network: "icmp" },
          { ip_cidr: ["172.18.0.1/30", "fdfe:dcba:9876::1/126"] },
        ],
        action: "reject",
        method: "drop",
      },
      null,
      2,
    ),
  };
  assert.equal(ruleDisplayName(logicalRule, "singbox", "rules", "zh-CN"), "logical (AND)");
  assert.deepEqual(customRuleMeta(logicalRule, "singbox", "rules", "zh-CN"), {
    preview: "network: icmp & ip_cidr: 172.18.0.1/30, fdfe:dcba:9876::1/126",
    targetBadge: "reject · drop",
  });

  const xrayTunRule = {
    ...newRule(),
    type: "custom",
    name: "",
    values: JSON.stringify({ inboundTag: ["tun-in"], port: 53, outboundTag: "dns-out" }, null, 2),
  };
  assert.equal(ruleDisplayName(xrayTunRule, "xray", "rules", "zh-CN"), "inboundTag: tun-in, port: 53");
  assert.equal(customRuleMeta(xrayTunRule, "xray", "rules", "zh-CN").targetBadge, "dns-out");

  const clashAndRule = {
    ...newRule(),
    type: "custom",
    name: "AND",
    values: "AND,((NETWORK,UDP),(DST-PORT,443)),REJECT",
  };
  assert.deepEqual(customRuleMeta(clashAndRule, "clash", "rules", "zh-CN"), {
    preview: "AND,((NETWORK,UDP),(DST-PORT,443)),REJECT",
    targetBadge: "REJECT",
  });

  assert.equal(
    fragmentDisplayName({ name: "", values: JSON.stringify({ type: "wireguard", tag: "wg-ep" }, null, 2) }),
    "wg-ep",
  );
});

test("editing or clearing URL subscription nodes supports Undo/Redo without resurrecting cleared live nodes (#11)", async (t) => {
  const saved = new Map();
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key) => saved.get(key) ?? null,
      setItem: (key, value) => saved.set(key, String(value)),
      removeItem: (key) => saved.delete(key),
    },
  });
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else delete globalThis.localStorage;
  });

  const store = createSubGraftStore();
  t.after(() => store.dispose());
  store.state.project.clients.clash = createPreset("clash", "simple");
  store.state.project.clients.clash.inlineNodes = true;
  store.markClientHydrated("clash");
  store.state.project.subscriptions = [
    { id: "sub1", name: "Alpha", url: "https://nodes.example/alpha" },
  ];
  store.save({ immediatePersist: true });

  t.mock.method(globalThis, "fetch", async (url) => {
    if (String(url).endsWith("/api/health")) {
      return Response.json({ ok: true, version: 2 });
    }
    if (String(url).endsWith("/api/source")) {
      return Response.json({
        entries: [
          {
            id: "sub1",
            updatedAt: "2026-12-06T00:00:00.000Z",
            info: { upload: 10, download: 20, total: 1000 },
            conversions: {
              clash: {
                nodes: [
                  { name: "Live-HK", type: "ss", server: "198.51.100.1", port: 443, cipher: "aes-128-gcm", password: "pw" },
                ],
                warnings: [],
              },
            },
          },
        ],
      });
    }
    throw Error("Unexpected fetch: " + url);
  });

  // Hydrate live nodes via /api/source (does not call save())
  await store.refreshSources();
  assert.deepEqual(store.state.project.clients.clash.nodes.map((n) => n.name), ["Live-HK"]);

  // 1. Edit URL subscription nodes to Edited-A, then Edited-B (same count = 1)
  const yamlA = "proxies:\n  - { name: Edited-A, type: ss, server: 198.51.100.2, port: 443, cipher: aes-128-gcm, password: pw }\n";
  const yamlB = "proxies:\n  - { name: Edited-B, type: ss, server: 198.51.100.3, port: 443, cipher: aes-128-gcm, password: pw }\n";
  await store.saveNodesFromEditor(yamlA, 0, { mode: "view", client: "clash" });
  assert.deepEqual(store.state.project.clients.clash.nodes.map((n) => n.name), ["Edited-A"]);
  assert.equal(store.state.project.subscriptions[0].liveNodesByClient, undefined);

  await store.saveNodesFromEditor(yamlB, 0, { mode: "view", client: "clash" });
  assert.deepEqual(store.state.project.clients.clash.nodes.map((n) => n.name), ["Edited-B"]);

  // Undo Edited-B -> Edited-A (must NOT revert to latest cache or resurrect Live-HK)
  assert.equal(store.undo(), true);
  assert.deepEqual(store.state.project.clients.clash.nodes.map((n) => n.name), ["Edited-A"]);
  assert.equal(store.state.project.subscriptions[0].liveNodesByClient, undefined);

  // Undo Edited-A -> pre-edit Live-HK
  assert.equal(store.undo(), true);
  assert.deepEqual(store.state.project.clients.clash.nodes.map((n) => n.name), ["Live-HK"]);
  assert.equal(store.state.project.subscriptions[0].nodeCounts.clash, 1);

  // Redo -> Edited-A -> Edited-B
  assert.equal(store.redo(), true);
  assert.deepEqual(store.state.project.clients.clash.nodes.map((n) => n.name), ["Edited-A"]);
  assert.equal(store.redo(), true);
  assert.deepEqual(store.state.project.clients.clash.nodes.map((n) => n.name), ["Edited-B"]);

  // 2. Clear URL subscription nodes, then make an unrelated edit, then Undo:
  // cleared nodes MUST remain empty and NOT resurrect Live-HK!
  await store.saveNodesFromEditor("", 0, { mode: "view", client: "clash" });
  assert.deepEqual(store.state.project.clients.clash.nodes, []);
  assert.equal(store.state.project.subscriptions[0].nodeCounts.clash, 0);

  store.cfg.value.logLevel = "debug";
  store.save({ markCustom: true, immediatePersist: true });
  assert.equal(store.undo(), true);
  assert.equal(store.cfg.value.logLevel, "info");
  assert.deepEqual(store.state.project.clients.clash.nodes, []);
  assert.equal(store.state.project.subscriptions[0].liveNodesByClient, undefined);
  assert.equal(store.state.project.subscriptions[0].nodeCounts.clash, 0);

  // Undo the clear itself -> restores Edited-B
  assert.equal(store.undo(), true);
  assert.deepEqual(store.state.project.clients.clash.nodes.map((n) => n.name), ["Edited-B"]);

  // Verify localStorage still strips subscription URLs and nodes
  const persisted = JSON.parse(saved.get(STORAGE_KEY));
  assert.equal(persisted.subscriptions[0].url, "");
  assert.deepEqual(persisted.subscriptions[0].nodesByClient, {});
  assert.equal(persisted.subscriptions[0].liveNodesByClient, undefined);
});

test("repository browser separates default folder cache from explicit root and supports forced reload at root (#12)", async (t) => {
  const store = createSubGraftStore();
  t.after(() => store.dispose());
  store.state.repoId = "meta";

  const requestedUrls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const u = String(url);
    requestedUrls.push(u);
    const parsed = new URL(u, "https://subgraft.example");
    const hasFolder = parsed.searchParams.has("folder");
    const folder = parsed.searchParams.get("folder");
    if (!hasFolder || folder === "geo/geosite") {
      return Response.json({
        folder: "geo/geosite",
        folders: [],
        files: [{ name: "cn.mrs", path: "geo/geosite/cn.mrs", url: "https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/cn.mrs", ext: "mrs" }],
      });
    }
    if (folder === "") {
      return Response.json({
        folder: "",
        folders: [{ name: "geo", path: "geo" }, { name: "asn", path: "asn" }],
        files: [],
      });
    }
    throw Error("Unexpected folder: " + folder);
  });

  // Initial load requests default folder (no folder param) -> returns geo/geosite
  await store.loadRepo();
  assert.equal(store.state.repoFolder, "geo/geosite");
  assert.equal(store.state.repoFiles.length, 1);
  assert.equal(requestedUrls.at(-1), "/api/rules?repo=meta");

  // Navigating to explicit root ("__root__") MUST NOT hit geo/geosite cache
  store.state.repoFolder = "__root__";
  await store.loadRepo();
  assert.equal(store.state.repoFolder, "");
  assert.equal(store.state.repoFolders.length, 2);
  assert.equal(requestedUrls.at(-1), "/api/rules?repo=meta&folder=");

  // Navigating back to geo/geosite and back to root hits respective caches (0 extra calls)
  const callsBeforeCache = requestedUrls.length;
  store.state.repoFolder = "geo/geosite";
  await store.loadRepo();
  assert.equal(store.state.repoFolder, "geo/geosite");
  store.state.repoFolder = "__root__";
  await store.loadRepo();
  assert.equal(store.state.repoFolder, "");
  assert.equal(requestedUrls.length, callsBeforeCache);

  // Forced refresh while already at root (repoFolder === "", repoLoaded === "meta") bypasses cache & stays at root
  await store.loadRepo({ force: true });
  assert.equal(requestedUrls.length, callsBeforeCache + 1);
  assert.equal(requestedUrls.at(-1), "/api/rules?repo=meta&folder=");
  assert.equal(store.state.repoFolder, "");
});

test("useSlidingIndicator keeps sliding animation when ResizeObserver fires on newly observed active element (#16)", async () => {
  const { createApp, defineComponent, h, nextTick, ref } = await import("vue");
  const { useSlidingIndicator } = await import("../src/composables/use-sliding-indicator.js");

  const origRO = globalThis.ResizeObserver;
  const origRAF = globalThis.requestAnimationFrame;
  const origCAF = globalThis.cancelAnimationFrame;
  const rafQueue = [];
  let roCallback = null;
  class MockResizeObserver {
    constructor(cb) {
      roCallback = cb;
      this.observed = new Set();
    }
    observe(el) {
      this.observed.add(el);
      // Simulate browser initial ResizeObserver callback before paint
      queueMicrotask(() => {
        if (this.observed.has(el)) roCallback?.([{ target: el }]);
      });
    }
    unobserve(el) {
      this.observed.delete(el);
    }
    disconnect() {
      this.observed.clear();
    }
  }
  globalThis.ResizeObserver = MockResizeObserver;
  globalThis.requestAnimationFrame = (cb) => {
    rafQueue.push(cb);
    return rafQueue.length;
  };
  globalThis.cancelAnimationFrame = () => {};

  try {
    const activeIdx = ref(0);
    const items = [
      { offsetLeft: 4, offsetTop: 4, offsetWidth: 80, offsetHeight: 32 },
      { offsetLeft: 88, offsetTop: 4, offsetWidth: 96, offsetHeight: 32 },
    ];
    const containerRef = ref({});
    let indicator;
    const Comp = defineComponent({
      setup() {
        indicator = useSlidingIndicator(containerRef, () => items[activeIdx.value], () => [activeIdx.value]);
        return () => h("div");
      },
    });
    const app = createApp(Comp);
    const fakeRoot = { innerHTML: "", nodeType: 1, childNodes: [], insertBefore() {}, appendChild() {}, removeChild() {} };
    // Use renderless setup via effect scope instead of DOM mount if document unavailable
    void app;
    void fakeRoot;
    const { effectScope } = await import("vue");
    // Mount inside a minimal custom renderer so onMounted fires reliably in Node
    const { createRenderer } = await import("vue");
    const renderer = createRenderer({
      patchProp() {},
      insert() {},
      remove() {},
      createElement: () => ({}),
      createText: () => ({}),
      createComment: () => ({}),
      setText() {},
      setElementText() {},
      parentNode: () => null,
      nextSibling: () => null,
    });
    const host = {};
    renderer.render(h(Comp), host);

    await nextTick();
    await Promise.resolve();
    assert.equal(indicator.visible.value, true);
    assert.equal(indicator.animate.value, false, "initial mount snaps without animating from (0,0)");
    // Flush rAF after initial snap
    while (rafQueue.length) rafQueue.shift()();
    assert.equal(indicator.animate.value, true);

    // Switch active tab: ResizeObserver initial notification fires before paint
    activeIdx.value = 1;
    await nextTick();
    await nextTick();
    const styleRefBeforeRo = indicator.style.value;
    await Promise.resolve(); // Let ResizeObserver microtask fire
    assert.equal(indicator.animate.value, true, "RO initial observe must NOT cancel sliding animation");
    assert.equal(indicator.style.value, styleRefBeforeRo, "no-op RO callback must NOT rewrite style object");
    assert.equal(indicator.style.value.transform, "translate3d(88px, 4px, 0)");

    // Genuine resize changes geometry and snaps with animate = false
    items[1].offsetWidth = 120;
    roCallback([{ target: items[1] }]);
    assert.equal(indicator.animate.value, false, "genuine resize snaps without transition");
    assert.equal(indicator.style.value.width, "120px");
    while (rafQueue.length) rafQueue.shift()();
    assert.equal(indicator.animate.value, true);

    renderer.render(null, host);
  } finally {
    globalThis.ResizeObserver = origRO;
    globalThis.requestAnimationFrame = origRAF;
    globalThis.cancelAnimationFrame = origCAF;
  }
});

test("leaving preview cancels debounced compileTimer so user is not yanked back to preview (#30)", async (t) => {
  const store = createSubGraftStore();
  t.after(() => store.dispose());
  store.state.project.clients.clash = createPreset("clash", "simple");
  store.markClientHydrated("clash");

  store.navigate("config", "preview");
  await store.generatePreview("template", false);
  assert.equal(store.state.appView, "config");
  assert.equal(store.state.page, "preview");

  // Mutate and save on preview page -> schedules 120ms compileTimer
  store.cfg.value.logLevel = "debug";
  store.save({ markCustom: true });

  // Immediately navigate away before debounce fires
  store.navigate("config", "rules");
  assert.equal(store.state.appView, "config");
  assert.equal(store.state.page, "rules");

  // Wait past debounce window (120ms/250ms)
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(store.state.appView, "config");
  assert.equal(store.state.page, "rules");

  // Same when navigating to convert view
  store.navigate("config", "preview");
  store.cfg.value.logLevel = "info";
  store.save({ markCustom: true });
  store.navigate("convert");
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(store.state.appView, "convert");
});

test("async template switch raced with switchClient preserves new client hydration and avoids wrong modal/toast (#31)", async (t) => {
  const store = createSubGraftStore();
  t.after(() => store.dispose());

  let resolveClashRouting;
  t.mock.method(globalThis, "fetch", async (path) => {
    if (path === "/presets/clash-routing.json") {
      return await new Promise((resolve) => {
        resolveClashRouting = () => resolve(Response.json(createPreset("clash", "routing")));
      });
    }
    if (path === "/presets/loon-simple.json") {
      return Response.json(createPreset("loon", "simple"));
    }
    throw Error("Unexpected fetch: " + path);
  });

  store.state.appView = "config";
  store.openModal("templates", "选择模板");
  const pendingCreate = store.createFromTemplate("routing");

  // Before clash-routing resolves, user switches to unhydrated loon and opens a different modal
  store.switchClient("loon");
  store.openModal("source", "添加订阅");
  store.dismissToast();

  // Resolve clash-routing while loon is active
  resolveClashRouting();
  await pendingCreate;

  // Loon modal & view must NOT be closed/clobbered, and loon must still hydrate its preset
  assert.equal(store.state.project.client, "loon");
  assert.equal(store.state.modal.open, true);
  assert.equal(store.state.modal.kind, "source");
  assert.equal(store.state.toast.visible, false);
  assert.equal(store.state.project.clients.clash.templateId, "custom");

  // Wait for loon hydration to complete (or trigger explicitly)
  await store.hydrateInitialPreset("loon");
  assert.ok(store.state.project.clients.loon.rules.length > 0, "loon preset hydration must NOT be permanently cancelled");
});

test("hydrateInitialPreset does not swallow pending typing or allow Undo to wipe a hydrated client (#32)", async (t) => {
  const prevStorage = globalThis.localStorage;
  const data = new Map();
  globalThis.localStorage = {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
  };
  t.after(() => {
    globalThis.localStorage = prevStorage;
  });

  let resolveLoon;
  t.mock.method(globalThis, "fetch", async (path) => {
    if (path === "/presets/clash-simple.json") {
      return Response.json(createPreset("clash", "simple"));
    }
    if (path === "/presets/loon-simple.json") {
      return await new Promise((resolve) => {
        resolveLoon = () => resolve(Response.json(createPreset("loon", "simple")));
      });
    }
    if (path === "/presets/singbox-simple.json") {
      return Response.json(createPreset("singbox", "simple"));
    }
    throw Error("Unexpected fetch: " + path);
  });

  // Part A: Pending typing debounce (historyTimer) must NOT be swallowed by hydrateInitialPreset
  const storeA = createSubGraftStore();
  t.after(() => storeA.dispose());
  await storeA.hydrateInitialPreset("clash");
  const loonHydration = storeA.hydrateInitialPreset("loon");
  storeA.state.project.name = "UserTypedName";
  storeA.saveTyping("project-name");
  assert.equal(storeA.state.canUndo, false);

  resolveLoon();
  await loonHydration;
  assert.ok(storeA.state.project.clients.loon.rules.length > 0);
  // Undo flushes pending typing and reverts name while keeping loon hydrated!
  assert.equal(storeA.undo(), true);
  assert.equal(storeA.state.project.name, "SubGraft");
  assert.ok(storeA.state.project.clients.loon.rules.length > 0, "Undo must keep hydrated loon preset intact");

  // Part B: Hydrating a second client when Undo stack already exists must NOT wipe it on Undo
  const storeB = createSubGraftStore();
  t.after(() => storeB.dispose());
  await storeB.hydrateInitialPreset("clash");
  storeB.cfg.value.logLevel = "debug";
  storeB.save({ markCustom: true });
  assert.equal(storeB.state.canUndo, true);

  storeB.switchClient("singbox");
  await storeB.hydrateInitialPreset("singbox");
  const initialSingboxRules = storeB.state.project.clients.singbox.rules.length;
  assert.ok(initialSingboxRules > 0);

  // Edit singbox then Undo -> must revert ONLY the singbox edit, NOT wipe singbox to empty
  storeB.cfg.value.logLevel = "debug";
  storeB.save({ markCustom: true });
  assert.equal(storeB.undo(), true);
  assert.equal(storeB.state.project.clients.singbox.rules.length, initialSingboxRules);
  assert.notEqual(storeB.state.project.clients.singbox.logLevel, "debug");

  // Undo again (reverts clash edit) -> singbox STILL stays hydrated!
  assert.equal(storeB.undo(), true);
  assert.equal(storeB.state.project.clients.clash.logLevel, "info");
  assert.equal(storeB.state.project.clients.singbox.rules.length, initialSingboxRules);
});

test("claimPublication computes per-client synced versions from each client's own server sources (#33)", async (t) => {
  const saved = new Map();
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key) => saved.get(key) ?? null,
      setItem: (key, value) => saved.set(key, String(value)),
      removeItem: (key) => saved.delete(key),
    },
  });
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else delete globalThis.localStorage;
  });

  const token = "k".repeat(32);
  const sub1 = { id: "sub1", name: "Sub1", url: "https://nodes.example/1" };
  const sub2 = { id: "sub2", name: "Sub2", url: "https://nodes.example/2" };
  const clashCfg = createPreset("clash", "simple");
  const loonCfg = createPreset("loon", "simple");

  t.mock.method(globalThis, "fetch", async (url) => {
    if (String(url).endsWith("/api/publish/workspace")) {
      return Response.json({
        clients: ["clash", "loon"],
        drafts: {
          clash: {
            client: "clash",
            config: structuredClone(clashCfg),
            sources: [sub1, sub2],
            url: "https://subgraft.example/s/" + "1".repeat(32),
            storage: "default",
            version: 2,
          },
          // Loon is outdated on server: only has [sub1], missing sub2
          loon: {
            client: "loon",
            config: structuredClone(loonCfg),
            sources: [sub1],
            url: "https://subgraft.example/s/" + "2".repeat(32),
            storage: "default",
            version: 1,
          },
        },
      });
    }
    throw Error("Unexpected fetch: " + url);
  });

  const store = createSubGraftStore();
  t.after(() => store.dispose());
  await store.claimPublication(token);

  assert.equal(store.state.project.subscriptions.length, 2);
  assert.equal(store.hasUnpublishedChangesFor("clash"), false, "up-to-date client must stay clean");
  assert.equal(store.hasUnpublishedChangesFor("loon"), true, "outdated client missing sub2 must be flagged dirty");
  assert.deepEqual(store.updatablePublishedClients.value.map(([id]) => id), ["loon"]);
});

test("publishAllPublished aborts cleanly on mid-batch backend switch and skips already-clean clients (#34)", async (t) => {
  const saved = new Map();
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key) => saved.get(key) ?? null,
      setItem: (key, value) => saved.set(key, String(value)),
      removeItem: (key) => saved.delete(key),
    },
  });
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else delete globalThis.localStorage;
  });

  const token = "m".repeat(32);
  const backendA = "https://backend-a.example";
  const backendB = "https://backend-b.example";
  const store = createSubGraftStore();
  t.after(() => store.dispose());
  store.state.project.backend = backendA;
  store.state.project.clients.clash = createPreset("clash", "simple");
  store.state.project.clients.loon = createPreset("loon", "simple");
  store.state.project.clients.quantumultx = createPreset("quantumultx", "simple");
  store.state.project.clients.xray = createPreset("xray", "simple");
  store.markAllHydrated();

  const publishTargets = [];
  const batchGates = [];
  let batchHold = false;
  let threeStartedResolve;
  const threeStarted = new Promise((r) => { threeStartedResolve = r; });

  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : undefined;
    if (String(url).endsWith("/api/publish")) {
      publishTargets.push({ url: String(url), client: body.client });
      if (batchHold) {
        const gate = new Promise((r) => { batchGates.push(r); });
        if (batchGates.length === 3) threeStartedResolve();
        await gate;
      }
      return Response.json({
        managementToken: token,
        url: String(url).replace("/api/publish", "/s/" + body.client.padEnd(32, "a").slice(0, 32)),
        storage: "default",
        version: 1,
        workspace: true,
      });
    }
    throw Error("Unexpected fetch: " + url);
  });

  // Publish 4 clients on backendA (batch concurrency = 3, so 4th client waits in queue)
  for (const client of ["clash", "loon", "quantumultx", "xray"]) {
    await store.publishConfig(undefined, undefined, { client, silent: true });
  }

  // Case 1: onlyDirty: false when ALL clients are clean -> must NOT push skipped clients into updated!
  const cleanRes = await store.publishAllPublished({ onlyDirty: false });
  assert.deepEqual(cleanRes.updated, []);
  assert.deepEqual(cleanRes.failed, []);

  // Case 2: Make all 4 dirty, hold the first 3 concurrent publishes, switch backend before 4th (xray) starts
  for (const client of ["clash", "loon", "quantumultx", "xray"]) {
    store.state.project.clients[client].logLevel = "debug";
  }
  store.save({ markCustom: true });
  batchHold = true;
  const batchPromise = store.publishAllPublished();
  await threeStarted;
  store.state.project.backend = backendB;
  while (batchGates.length) batchGates.shift()();
  const res = await batchPromise;

  // No publish request may ever have targeted backendB!
  assert.equal(publishTargets.some((p) => p.url.startsWith(backendB)), false);
  // Quantumult X (4th in CLIENTS order, queued after switch) must be in failed, NOT falsely in updated
  assert.ok(res.failed.some((item) => item.client === "quantumultx"));
  assert.equal(res.updated.some((item) => item.client === "quantumultx"), false);
});

test("syncPublication/syncWorkspace early return preserves syncing flag for active concurrent sync (#35)", async (t) => {
  const saved = new Map();
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key) => saved.get(key) ?? null,
      setItem: (key, value) => saved.set(key, String(value)),
      removeItem: (key) => saved.delete(key),
    },
  });
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else delete globalThis.localStorage;
  });

  const token = "w".repeat(32);
  saved.set("subgraft-publications-v2", JSON.stringify({
    [JSON.stringify(["workspace", ""])]: { managementToken: token },
    [JSON.stringify(["clash", ""])]: { url: "https://subgraft.example/s/" + "z".repeat(32), managementToken: token, storage: "default" },
  }));

  let resolveWs;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (String(url).endsWith("/api/publish/workspace")) {
      return await new Promise((resolve) => {
        resolveWs = () =>
          resolve(Response.json({
            clients: ["clash"],
            drafts: {
              clash: {
                client: "clash",
                config: createPreset("clash", "simple"),
                sources: [],
                url: "https://subgraft.example/s/" + "z".repeat(32),
                storage: "default",
                version: 1,
              },
            },
          }));
      });
    }
    throw Error("Unexpected fetch: " + url);
  });

  const store = createSubGraftStore();
  t.after(() => store.dispose());

  // Start syncWorkspace -> syncing becomes true
  const wsPromise = store.syncWorkspace({ force: true });
  assert.equal(store.syncing.value, true);

  // Switch to unpublished client loon on SAME backend and call syncPublication (hits early return)
  store.switchClient("loon");
  await store.syncPublication();
  assert.equal(store.syncing.value, true, "early return must NOT clear syncing while valid syncWorkspace is still running");

  resolveWs();
  await wsPromise;
  assert.equal(store.syncing.value, false);

  // Start another syncWorkspace, then switch to an unlinked backend -> early return MUST clear stale syncing
  store.switchClient("clash");
  const wsPromise2 = store.syncWorkspace({ force: true });
  assert.equal(store.syncing.value, true);
  store.state.project.backend = "https://unlinked.example";
  await store.syncWorkspace({ force: true });
  assert.equal(store.syncing.value, false, "switching to an unlinked backend invalidates stale sync");
  resolveWs();
  await wsPromise2;
  assert.equal(store.syncing.value, false);
});

test("useDragSort cleans up floating DOM and is-drag-committing state if onCommit throws (#36)", async () => {
  const { createRenderer, defineComponent, h } = await import("vue");
  const { dragSortState, useDragSort } = await import("../src/composables/use-drag-sort.js");

  const origWindow = globalThis.window;
  const origDocument = globalThis.document;
  const origElement = globalThis.Element;
  const origCSS = globalThis.CSS;
  const origGetComputedStyle = globalThis.getComputedStyle;
  const origRAF = globalThis.requestAnimationFrame;
  const origCAF = globalThis.cancelAnimationFrame;
  class MockElement {}
  globalThis.Element = MockElement;
  globalThis.CSS = { escape: (v) => String(v) };

  const listeners = new Map();
  const makeClassList = () => {
    const set = new Set();
    return {
      add: (...cls) => cls.forEach((c) => set.add(c)),
      remove: (...cls) => cls.forEach((c) => set.delete(c)),
      contains: (c) => set.has(c),
    };
  };
  const bodyChildren = [];
  const body = {
    classList: makeClassList(),
    appendChild(el) {
      el.isConnected = true;
      bodyChildren.push(el);
    },
  };
  const makeFloating = () => {
    const el = {
      isConnected: false,
      classList: makeClassList(),
      style: {},
      dataset: {},
      setAttribute() {},
      removeAttribute() {},
      querySelectorAll: () => [],
      remove() {
        el.isConnected = false;
        const idx = bodyChildren.indexOf(el);
        if (idx >= 0) bodyChildren.splice(idx, 1);
      },
    };
    return el;
  };
  const makeCard = (index, top) => {
    const el = Object.assign(new MockElement(), {
      isConnected: true,
      dataset: { sortZone: "rules", sortIndex: String(index) },
      classList: makeClassList(),
      style: {},
      getBoundingClientRect: () => ({ left: 0, top, width: 200, height: 40, right: 200, bottom: top + 40 }),
      cloneNode: () => makeFloating(),
      contains: () => false,
      closest: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
    });
    return el;
  };
  const card0 = makeCard(0, 0);
  const card1 = makeCard(1, 50);
  const zoneEl = {
    children: [card0, card1],
    contains: (n) => n === card0 || n === card1,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 100, right: 200, bottom: 100 }),
    querySelectorAll: () => [card0, card1],
  };
  card0.parentElement = zoneEl;
  card1.parentElement = zoneEl;
  const handle = Object.assign(new MockElement(), {
    closest(sel) {
      if (sel === "[data-sort-zone][data-sort-index]") return card0;
      return null;
    },
  });

  globalThis.window = {
    innerHeight: 800,
    innerWidth: 1200,
    scrollX: 0,
    scrollY: 0,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    getComputedStyle: () => ({ overflowY: "visible", overflowX: "visible", display: "block", boxShadow: "none", borderRadius: "0px" }),
  };
  globalThis.getComputedStyle = globalThis.window.getComputedStyle;
  globalThis.document = {
    body,
    documentElement: { scrollHeight: 800, clientHeight: 800 },
    getElementById: () => null,
    querySelectorAll: () => [card0, card1],
    addEventListener: globalThis.window.addEventListener,
    removeEventListener: globalThis.window.removeEventListener,
  };
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};

  const renderer = createRenderer({
    patchProp() {},
    insert() {},
    remove() {},
    createElement: () => ({}),
    createText: () => ({}),
    createComment: () => ({}),
    setText() {},
    setElementText() {},
    parentNode: () => null,
    nextSibling: () => null,
  });
  const host = {};

  try {
    const Comp = defineComponent({
      setup() {
        useDragSort(() => {
          throw new Error("Simulated commit failure");
        });
        return () => h("div");
      },
    });
    renderer.render(h(Comp), host);

    const dispatch = (type, ev) => {
      for (const fn of [...(listeners.get(type) || [])]) fn(ev);
    };

    dispatch("pointerdown", {
      button: 0,
      pointerType: "mouse",
      pointerId: 1,
      clientX: 20,
      clientY: 20,
      target: handle,
      preventDefault() {},
    });
    // Move past activation threshold & past card1 midpoint
    dispatch("pointermove", {
      pointerType: "mouse",
      pointerId: 1,
      clientX: 20,
      clientY: 80,
      preventDefault() {},
    });
    assert.equal(bodyChildren.length, 1, "floating element mounted during drag");
    assert.equal(card0.classList.contains("is-drag-source"), true);

    assert.throws(
      () =>
        dispatch("pointerup", {
          pointerType: "mouse",
          pointerId: 1,
          clientX: 20,
          clientY: 80,
          preventDefault() {},
        }),
      /Simulated commit failure/,
    );

    assert.equal(bodyChildren.length, 0, "floating DOM must be removed when onCommit throws");
    assert.equal(card0.classList.contains("is-drag-source"), false, "source card must not remain hidden");
    assert.equal(dragSortState.isCommitting, false, "dragSortState.isCommitting must be reset");
    assert.equal(body.classList.contains("is-drag-committing"), false, "body is-drag-committing must be cleared");
  } finally {
    renderer.render(null, host);
    globalThis.window = origWindow;
    globalThis.document = origDocument;
    globalThis.Element = origElement;
    globalThis.CSS = origCSS;
    globalThis.getComputedStyle = origGetComputedStyle;
    globalThis.requestAnimationFrame = origRAF;
    globalThis.cancelAnimationFrame = origCAF;
  }
});

test("preview source warnings use section 'subscriptions' and jumpToValidationSection handles it (#53-frontend)", async (t) => {
  const store = createSubGraftStore();
  t.after(() => store.dispose());
  store.state.project.clients.singbox = createPreset("singbox", "simple");
  store.state.project.clients.singbox.nodes = [
    {
      tag: "Manual-SB",
      type: "shadowsocks",
      server: "198.51.100.1",
      server_port: 443,
      method: "aes-128-gcm",
      password: "pw",
      _subIds: [SUBSCRIPTION_MANUAL_ID],
    },
  ];
  store.markClientHydrated("singbox");
  store.switchClient("singbox");
  store.state.project.subscriptions = [
    { id: "sub1", name: "Broken", url: "https://broken.example/sub" },
  ];

  t.mock.method(globalThis, "fetch", async (url) => {
    if (String(url).endsWith("/api/health")) {
      return Response.json({ ok: true, version: 2 });
    }
    if (String(url).endsWith("/api/source")) {
      return Response.json({
        entries: [{ id: "sub1", error: "Upstream unavailable" }],
      });
    }
    throw Error("Unexpected fetch: " + url);
  });

  const fullRes = await store.previewRemote();
  assert.ok(fullRes.warningDetails.some((d) => d.section === "subscriptions"));
  assert.equal(fullRes.warningDetails.some((d) => d.section === "convert"), false);

  const previewRes = await store.generatePreview("full", false);
  assert.ok(previewRes.warningDetails.some((d) => d.section === "subscriptions"));
  assert.equal(previewRes.warningDetails.some((d) => d.section === "convert"), false);

  store.navigate("config", "rules");
  assert.equal(store.state.appView, "config");
  store.jumpToValidationSection("subscriptions");
  assert.equal(store.state.appView, "convert");
});

test("publication backendInfo and verification caches normalize base keys via resolveApiBase (#58) and optimize storage reads", async (t) => {
  const savedA = new Map();
  const savedB = new Map();
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const makeStorage = (map) => ({
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  });
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: makeStorage(savedA) });
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else delete globalThis.localStorage;
  });

  let healthCalls = 0;
  const seenBrowserHeaders = [];
  const seenVerifications = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : undefined;
    if (init?.headers?.["X-SubGraft-Browser"]) {
      seenBrowserHeaders.push(init.headers["X-SubGraft-Browser"]);
    }
    if (String(url).endsWith("/api/health")) {
      healthCalls++;
      return Response.json({ ok: true, version: 2 });
    }
    if (String(url).endsWith("/api/verify")) {
      seenVerifications.push(body?.verification);
      return Response.json({
        ok: true,
        verification: { token: "v-token-1", expires: Date.now() + 60_000 },
      });
    }
    throw Error("Unexpected fetch: " + url);
  });

  const store = createSubGraftStore();
  t.after(() => store.dispose());

  // "" and undefined normalize to the same cache key via resolveApiBase
  await store.backendInfo("");
  await store.backendInfo(undefined);
  assert.equal(healthCalls, 1);

  await store.backendApi("/api/verify", { challenge: "c1" }, undefined, undefined);
  assert.equal(store.hasVerification(""), true);
  assert.equal(store.hasVerification(undefined), true);
  await store.backendApi("/api/verify", {}, undefined, "");
  assert.equal(seenVerifications.at(-1), "v-token-1");

  // Browser token is cached within the same storage, and refreshes cleanly when localStorage is swapped
  const tokenA = seenBrowserHeaders[0];
  assert.equal(seenBrowserHeaders[1], tokenA);
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: makeStorage(savedB) });
  await store.backendApi("/api/verify", {}, undefined, "");
  assert.notEqual(seenBrowserHeaders.at(-1), tokenA);

  // reloadPublicationRecords detects external storage updates even with raw-string fast path
  const extRecord = { [JSON.stringify(["clash", ""])]: { url: "https://subgraft.example/s/" + "e".repeat(32), managementToken: "t".repeat(32) } };
  savedB.set("subgraft-publications-v2", JSON.stringify(extRecord));
  store.reloadPublicationRecords();
  assert.equal(store.pullUrl.value, "https://subgraft.example/s/" + "e".repeat(32));
});

test("importParsedBackup resets repoId and repository/rule-picker state when client or backend changes (#59)", async (t) => {
  const store = createSubGraftStore();
  t.after(() => store.dispose());

  t.mock.method(globalThis, "fetch", async (url) => {
    if (String(url).includes("/api/rules")) {
      return Response.json({
        folder: "geo/geosite",
        folders: [{ name: "sub", path: "geo/geosite/sub" }],
        files: [{ name: "cn.mrs", path: "geo/geosite/cn.mrs", url: "https://example.test/cn.mrs", ext: "mrs" }],
      });
    }
    throw Error("Unexpected fetch: " + url);
  });

  assert.equal(store.state.project.client, "clash");
  assert.equal(store.state.repoId, "meta");
  await store.loadRepo();
  assert.equal(store.state.repoLoaded, "meta");
  assert.equal(store.state.repoFiles.length, 1);
  store.state.selectedFiles.add("https://example.test/cn.mrs");

  const singboxBackup = newProject();
  singboxBackup.client = "singbox";
  store.importParsedBackup(singboxBackup);

  assert.equal(store.state.project.client, "singbox");
  assert.equal(store.state.repoId, "sing");
  assert.equal(store.state.repoLoaded, "");
  assert.equal(store.state.repoFiles.length, 0);
  assert.equal(store.state.selectedFiles.size, 0);
});

test("mergeSubscriptionNodes deduplicates colliding names accurately while preserving order and immutability (Opt 1)", async () => {
  const { mergeSubscriptionNodes } = await import("../src/stores/subgraft/subscriptions.js");
  const shared = { name: "HK-1", type: "vless", server: "1.1.1.1", port: 443, opts: { nested: "a" } };
  const sameNameDifferentServer = { name: "HK-1", type: "vless", server: "2.2.2.2", port: 443, opts: { nested: "b" } };
  const unique = { name: "JP-1", type: "ss", server: "3.3.3.3", port: 8388 };

  const subs = [
    { id: "sub1", liveNodesByClient: { clash: [shared, unique] } },
    { id: "sub2", liveNodesByClient: { clash: [{ ...shared, opts: { nested: "a" } }, sameNameDifferentServer] } },
  ];
  const merged = mergeSubscriptionNodes(subs, "clash", []);
  assert.equal(merged.length, 3);
  assert.deepEqual(merged.map((n) => n.server), ["1.1.1.1", "3.3.3.3", "2.2.2.2"]);
  assert.deepEqual(merged[0]._subIds, ["sub1", "sub2"]);
  assert.deepEqual(merged[1]._subIds, ["sub1"]);
  assert.deepEqual(merged[2]._subIds, ["sub2"]);

  // Mutating merged output must not mutate source cache objects
  merged[0].opts.nested = "mutated";
  assert.equal(shared.opts.nested, "a");
});

test("refreshSources falls back to active-client single-source /api/source on transport/CORS TypeError and reports actionable CORS/Workers hint if fallback also fails", async (t) => {
  const store = createSubGraftStore();
  t.after(() => store.dispose());
  store.state.project.backend = "https://custom-worker.example";
  store.state.project.client = "clash";
  store.state.project.subscriptions = [
    { id: "sub-kapy", name: "KapyBara", url: "https://nodes.example/kapybara" },
  ];

  // Case 1: allClients:true fails with fetch TypeError (e.g. Workers Error 1102 without CORS headers),
  // fallback single-client call succeeds and hydrates active client.
  const seenPayloads = [];
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    const target = String(url);
    if (target.endsWith("/api/health")) {
      return Response.json({ ok: true, version: 2, storage: ["default"], turnstileSiteKey: "" });
    }
    if (target.endsWith("/api/source")) {
      const body = JSON.parse(init.body || "{}");
      seenPayloads.push(body);
      if (body.allClients === true) {
        throw new TypeError("Failed to fetch");
      }
      return Response.json({
        entries: [{
          id: "sub-kapy",
          updatedAt: "2026-12-06T00:00:00.000Z",
          info: null,
          nodes: [{ name: "HK-Kapy", type: "trojan", server: "hk.example.com", port: 443, password: "pw" }],
          warnings: [],
        }],
      });
    }
    throw Error("Unexpected URL: " + target);
  });

  await store.refreshSources();
  assert.equal(seenPayloads.length, 2);
  assert.equal(seenPayloads[0].allClients, true);
  assert.equal(seenPayloads[1].allClients, undefined);
  assert.equal(seenPayloads[1].client, "clash");
  assert.deepEqual(seenPayloads[1].sources.map((s) => s.id), ["sub-kapy"]);
  assert.deepEqual(store.state.project.clients.clash.nodes.map((n) => n.name), ["HK-Kapy"]);

  // Case 2: Both allClients and fallback fail with TypeError (e.g. missing SUBGRAFT_ALLOWED_ORIGINS) ->
  // stops immediately and surfaces actionable Chinese diagnostic message.
  let failCalls = 0;
  store.state.project.subscriptions.push({ id: "sub-2", name: "Second", url: "https://nodes.example/second" });
  t.mock.method(globalThis, "fetch", async (url) => {
    const target = String(url);
    if (target.endsWith("/api/health")) {
      return Response.json({ ok: true, version: 2, storage: ["default"], turnstileSiteKey: "" });
    }
    if (target.endsWith("/api/source")) {
      failCalls++;
      throw new TypeError("Failed to fetch");
    }
    throw Error("Unexpected URL: " + target);
  });

  await assert.rejects(
    () => store.refreshSources(),
    /SUBGRAFT_ALLOWED_ORIGINS.*10ms CPU/,
  );
  assert.equal(failCalls, 2, "must abort after first failed fallback source without looping remaining sources");

  // Case 3: Structured HTTP error (e.g. 429) must NOT trigger fallback retry
  let http429Calls = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    const target = String(url);
    if (target.endsWith("/api/health")) {
      return Response.json({ ok: true, version: 2, storage: ["default"], turnstileSiteKey: "" });
    }
    if (target.endsWith("/api/source")) {
      http429Calls++;
      return Response.json({ error: "今日刷新次数已达上限" }, { status: 429 });
    }
    throw Error("Unexpected URL: " + target);
  });

  await assert.rejects(() => store.refreshSources(), /今日刷新次数已达上限/);
  assert.equal(http429Calls, 1);
});

test("publishConfig requests single-client /api/source (no allClients) and store remembers Workers single-client fallback per backend", async (t) => {
  const store = createSubGraftStore();
  t.after(() => store.dispose());
  store.state.project.backend = "https://d1-worker.example";
  store.switchClient("singbox");
  store.state.project.subscriptions = [
    { id: "sub1", name: "Sub1", url: "https://nodes.example/sub1" },
    { id: "sub2", name: "Sub2", url: "https://nodes.example/sub2" },
  ];

  const sourceBodies = [];
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    const target = String(url);
    if (target.endsWith("/api/health")) {
      return Response.json({ ok: true, version: 2, storage: ["default"], turnstileSiteKey: "" });
    }
    if (target.endsWith("/api/source")) {
      const body = JSON.parse(init.body || "{}");
      sourceBodies.push(body);
      return Response.json({
        entries: body.sources.map((s) => ({
          id: s.id,
          updatedAt: "2026-12-07T00:00:00.000Z",
          info: null,
          nodes: [{ tag: s.id + "-Node", type: "shadowsocks", server: "198.51.100.1", server_port: 443, method: "aes-128-gcm", password: "pw" }],
          warnings: [],
        })),
      });
    }
    if (target.endsWith("/api/publish")) {
      return Response.json({
        managementToken: "a".repeat(32),
        url: "https://d1-worker.example/s/" + "b".repeat(32),
        version: 1,
        workspace: true,
      });
    }
    throw Error("Unexpected URL: " + target);
  });

  // 1. Single-client publishConfig on singbox must NOT send allClients: true
  await store.publishConfig();
  assert.equal(sourceBodies.length, 1);
  assert.equal(sourceBodies[0].allClients, undefined);
  assert.equal(sourceBodies[0].client, "singbox");
  assert.equal(sourceBodies[0].force, false);
  assert.deepEqual(sourceBodies[0].sources.map((s) => s.id), ["sub1", "sub2"]);

  // 2. When refreshSources hits transport TypeError on allClients: true and single-client fallback succeeds,
  //    subsequent refreshSources calls on the same backend skip allClients: true directly.
  const store2 = createSubGraftStore();
  t.after(() => store2.dispose());
  store2.state.project.backend = "https://free-worker.example";
  store2.state.project.client = "clash";
  store2.state.project.subscriptions = [
    { id: "s1", name: "One", url: "https://nodes.example/one" },
    { id: "s2", name: "Two", url: "https://nodes.example/two" },
  ];
  const calls2 = [];
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    const target = String(url);
    if (target.endsWith("/api/health")) {
      return Response.json({ ok: true, version: 2, storage: ["default"], turnstileSiteKey: "" });
    }
    if (target.endsWith("/api/source")) {
      const body = JSON.parse(init.body || "{}");
      calls2.push(body);
      if (body.allClients === true) throw new TypeError("Failed to fetch");
      return Response.json({
        entries: body.sources.map((s) => ({
          id: s.id,
          updatedAt: "2026-12-07T00:00:00.000Z",
          info: null,
          nodes: [{ name: s.id + "-HK", type: "ss", server: "198.51.100.1", port: 443, cipher: "aes-128-gcm", password: "pw" }],
          warnings: [],
        })),
      });
    }
    throw Error("Unexpected URL: " + target);
  });

  await store2.refreshSources();
  // First refresh: 1 failed allClients + 2 fallback single-source calls
  assert.equal(calls2.length, 3);
  assert.equal(calls2[0].allClients, true);
  assert.equal(calls2[1].allClients, undefined);
  assert.equal(calls2[2].allClients, undefined);

  // Second refresh on the same backend remembers single-client mode -> 1 direct request, zero allClients crash!
  calls2.length = 0;
  await store2.refreshSources();
  assert.equal(calls2.length, 1);
  assert.equal(calls2[0].allClients, undefined);
  assert.equal(calls2[0].force, true);
  assert.deepEqual(calls2[0].sources.map((s) => s.id), ["s1", "s2"]);
});

test("Xray nodes support add, inline edit, drag reorder, toggle, delete, subscription sync, undo/redo, and full backup", async (t) => {
  const store = createSubGraftStore();
  t.after(() => store.dispose());
  store.switchClient("xray");

  // Seed a subscription with live cached Xray nodes
  const subNodes = [
    { tag: "Sub-HK", protocol: "vless", settings: { address: "hk.example", port: 443, id: "u-hk", encryption: "none" }, _subIds: ["sub-1"] },
    { tag: "Sub-JP", protocol: "trojan", settings: { address: "jp.example", port: 443, password: "p-jp" }, _subIds: ["sub-1"] },
  ];
  store.state.project.subscriptions = [
    {
      id: "sub-1",
      name: "Alpha",
      url: "https://nodes.example/sub",
      liveNodesByClient: { xray: subNodes },
      nodeCounts: { xray: 2 },
    },
  ];
  store.cfg.value.nodes = subNodes.map((n) => ({ ...n }));
  store.checkpoint();

  // 1. Add a manual Xray node at position 0 -> collapsed by default and compiles as first PROXY outbound
  const added = store.addXrayNode(0);
  const addedKey = store.nodeUiKey(added);
  assert.equal(store.isExpanded(store.entryKey("nodes", addedKey)), false);
  assert.deepEqual(store.cfg.value.nodes.map((n) => n.tag), ["proxy", "Sub-HK", "Sub-JP"]);

  // 2. Drag reorder: move Sub-JP (idx 2) to index 0 -> becomes default PROXY in preview!
  store.reorderZone("nodes", 2, 0, { commit: true });
  assert.deepEqual(store.cfg.value.nodes.map((n) => n.tag), ["Sub-JP", "proxy", "Sub-HK"]);
  assert.deepEqual(store.cfg.value.nodeOrder, ["Sub-JP", "proxy", "Sub-HK"]);
  let preview = await store.generatePreview("full", false);
  assert.equal(preview.config.outbounds[0].tag, "Sub-JP");

  // 3. Edit subscription node (Sub-JP) -> keeps UI key stable, syncs sub.nodesByClient.xray, updates preview
  const jpKeyBefore = store.nodeUiKey(store.cfg.value.nodes[0]);
  store.updateXrayNode(0, {
    ...store.cfg.value.nodes[0],
    tag: "Sub-JP-Fast",
    settings: { address: "jp-fast.example", port: 8443, password: "p-jp" },
  });
  assert.equal(store.nodeUiKey(store.cfg.value.nodes[0]), jpKeyBefore);
  assert.equal(store.cfg.value.nodes[0].tag, "Sub-JP-Fast");
  assert.equal(store.state.project.subscriptions[0].liveNodesByClient, undefined);
  assert.equal(store.state.project.subscriptions[0].nodesByClient.xray[1].tag, "Sub-JP-Fast");
  preview = await store.generatePreview("full", false);
  assert.equal(preview.config.outbounds[0].tag, "Sub-JP-Fast");
  assert.equal(preview.config.outbounds[0].settings.address, "jp-fast.example");

  // 4. Toggle Sub-JP-Fast OFF -> next enabled node ("proxy") becomes first active outbound, disabled key migrates on rename
  store.toggleEntryEnabled("nodes", store.cfg.value.nodes[0], 0, false);
  assert.equal(isEntryEnabled(store.cfg.value, "nodes", store.cfg.value.nodes[0], 0), false);
  store.updateXrayNode(0, { ...store.cfg.value.nodes[0], tag: "Sub-JP-Off" });
  assert.equal(store.cfg.value.entryEnabled["nodes:Sub-JP-Fast"], undefined);
  assert.equal(store.cfg.value.entryEnabled["nodes:Sub-JP-Off"], false);
  preview = await store.generatePreview("full", false);
  assert.equal(preview.config.outbounds[0].tag, "proxy");
  assert.match(preview.text, /Sub-JP-Off/);

  // 5. Delete subscription node Sub-HK -> removed from both c.nodes and sub.nodesByClient.xray
  store.deleteXrayNode(2);
  assert.deepEqual(store.cfg.value.nodes.map((n) => n.tag), ["Sub-JP-Off", "proxy"]);
  assert.equal(store.state.project.subscriptions[0].nodeCounts.xray, 1);
  preview = await store.generatePreview("full", false);
  assert.equal(preview.config.outbounds.some((o) => o.tag === "Sub-HK"), false);

  // 6. Undo restores deleted Sub-HK!
  store.undo();
  assert.deepEqual(store.cfg.value.nodes.map((n) => n.tag), ["Sub-JP-Off", "proxy", "Sub-HK"]);
  assert.equal(store.state.project.subscriptions[0].nodeCounts.xray, 2);

  // 7. Full Base64 backup preserves nodeOrder and nodes:* disabled state
  const encoded = store.createBase64Backup();
  const store2 = createSubGraftStore();
  t.after(() => store2.dispose());
  store2.importBackupText(encoded);
  assert.deepEqual(store2.state.project.clients.xray.nodeOrder, ["Sub-JP-Off", "proxy", "Sub-HK"]);
  assert.equal(store2.state.project.clients.xray.entryEnabled["nodes:Sub-JP-Off"], false);
});

test("singbox-lx variant switching remembers lastSingboxVariant, stays isolated from vanilla singbox, and copyFromSingbox copies vanilla config", async (t) => {
  const store = createSubGraftStore();
  t.after(() => store.dispose());

  // 1. Switch to singbox -> then singbox-lx -> switch away to clash -> switchUiClient("singbox") returns to singbox-lx
  store.switchUiClient("singbox");
  assert.equal(store.state.project.client, "singbox");
  store.switchClient("singbox-lx");
  assert.equal(store.state.project.client, "singbox-lx");
  assert.equal(store.state.lastSingboxVariant, "singbox-lx");
  store.switchUiClient("clash");
  assert.equal(store.state.project.client, "clash");
  store.switchUiClient("singbox");
  assert.equal(store.state.project.client, "singbox-lx");

  // 2. Vanilla singbox and singbox-lx configs are completely separate
  store.state.project.clients.singbox = createPreset("singbox", "simple");
  store.markClientHydrated("singbox");
  store.state.project.clients.singbox.general.logLevel = "debug";
  store.state.project.clients.singbox.nodes = [
    { tag: "SB-Vanilla-Node", type: "shadowsocks", server: "198.51.100.1", server_port: 443, method: "aes-128-gcm", password: "pw" },
  ];
  store.state.project.clients["singbox-lx"].nodes = [
    { tag: "LX-Own-Node", type: "shadowsocks", server: "198.51.100.2", server_port: 443, method: "aes-128-gcm", password: "pw" },
  ];
  store.state.project.clients["singbox-lx"].lx.detourMode = "disabled";

  // 3. copyFromSingbox copies vanilla settings while keeping singbox-lx's own nodes & lx defaults/settings
  await store.copyFromSingbox();
  assert.equal(store.state.project.clients["singbox-lx"].general.logLevel, "debug");
  assert.equal(store.state.project.clients["singbox-lx"].lx.detourMode, "disabled");
  assert.deepEqual(
    store.state.project.clients["singbox-lx"].nodes.map((n) => n.tag),
    ["LX-Own-Node"],
  );
  // Mutating singbox-lx after copy does not mutate vanilla singbox
  store.state.project.clients["singbox-lx"].general.logLevel = "warn";
  assert.equal(store.state.project.clients.singbox.general.logLevel, "debug");
});

test("all add actions create collapsed entries by default; online rulesets, custom URLs, and MITM remote/local zones support add/toggle/reorder/delete", async (t) => {
  const store = createSubGraftStore();
  t.after(() => store.dispose());

  // 1. Verify every add action across clients leaves newly added entry collapsed
  store.state.project.clients.clash = createPreset("clash", "simple");
  store.markClientHydrated("clash");
  store.switchClient("clash");
  const rule = store.addRuleAt(0, "domain_suffix", "example.com");
  assert.equal(store.isExpanded(store.entryKey("rules", rule.id)), false);
  const group = store.addGroup(0);
  assert.equal(store.isExpanded(store.entryKey("groups", group.id)), false);
  const listener = store.addInboundItem("listeners", "mixed", 0);
  assert.equal(store.isExpanded(store.entryKey("listeners", listener.id)), false);
  store.addDnsPolicy(0);
  assert.equal(store.isExpanded(store.entryKey("dns.policies", store.cfg.value.dns.policies[0].id)), false);
  const ext = store.addNativeExtension("rules", "rules: []", "ext");
  assert.equal(store.isExpanded(store.entryKey("extensions:rules", ext.id)), false);
  const rs = store.addRuleSource(0, { url: "https://custom.example/my.list", tag: "My-Custom" });
  assert.equal(store.isExpanded(store.entryKey("ruleSources", rs.id)), false);

  store.state.project.clients.singbox = createPreset("singbox", "simple");
  store.markClientHydrated("singbox");
  store.switchClient("singbox");
  store.addDnsServer(0);
  assert.equal(store.isExpanded(store.entryKey("dns.servers", store.cfg.value.dns.servers[0].id)), false);
  store.addDnsRule(0);
  assert.equal(store.isExpanded(store.entryKey("dns.rules", store.cfg.value.dns.rules[0].id)), false);
  const inb = store.addInboundItem("inbounds", "socks", 0);
  assert.equal(store.isExpanded(store.entryKey("inbounds", inb.id)), false);

  store.state.project.clients.xray = createPreset("xray", "routing");
  store.markClientHydrated("xray");
  store.switchClient("xray");
  store.addBalancer(0);
  assert.equal(store.isExpanded(store.entryKey("balancers", store.cfg.value.balancers[0].id)), false);

  // 2. Clash ruleSources: add custom URL via picker, rename tag, reorder, toggle, delete
  store.switchClient("clash");
  store.openRulePicker(null);
  store.addCustomRuleSourceToSelection("https://custom.example/extra.yaml?v=1", "Extra-YAML");
  assert.throws(
    () => store.addCustomRuleSourceToSelection("https://custom.example/wrong.srs"),
    /不适用于/,
  );
  store.confirmRuleSources();
  assert.ok(store.cfg.value.ruleSources.some((s) => s.tag === "Extra-YAML"));

  // Reorder ruleSources
  const beforeTags = store.cfg.value.ruleSources.map((s) => s.tag);
  store.reorderZone("ruleSources", beforeTags.length - 1, 0);
  assert.equal(store.cfg.value.ruleSources[0].tag, beforeTags.at(-1));

  // Rename tag propagates to DNS fakeFilter and rules
  const targetRs = store.cfg.value.ruleSources.find((s) => s.tag === "My-Custom");
  store.cfg.value.dns.fakeFilter = "rule-set:My-Custom";
  store.updateRuleSource(targetRs.id, { tag: "My-Renamed" });
  assert.equal(store.cfg.value.dns.fakeFilter, "rule-set:My-Renamed");
  store.toggleRuleSource(targetRs.id, false);
  assert.equal(store.cfg.value.ruleSources.find((s) => s.id === targetRs.id).enabled, false);
  store.deleteRuleSource(targetRs.id);
  assert.ok(!store.cfg.value.ruleSources.some((s) => s.id === targetRs.id));
  assert.equal(store.cfg.value.dns.fakeFilter, "");

  // 3. Loon online-rules & filtered MITM remote/local drag-sort
  store.state.project.clients.loon = createPreset("loon", "simple");
  store.markClientHydrated("loon");
  store.switchClient("loon");
  const r1 = store.addOnlineRule(0, { url: "https://custom.example/one.list", tag: "One" });
  const r2 = store.addOnlineRule(1, { url: "https://custom.example/two.list", tag: "Two" });
  assert.equal(store.isExpanded(store.entryKey("online-rules", `${r1.id}:0`)), false);
  assert.equal(store.cfg.value.rules.filter((r) => r.type === "ruleset")[0].id, r1.id);
  store.reorderZone("online-rules", 1, 0);
  assert.equal(store.cfg.value.rules.filter((r) => r.type === "ruleset")[0].id, r2.id);
  store.deleteOnlineRuleSource(r2.id, 0, 0);
  assert.ok(!store.cfg.value.rules.some((r) => r.id === r2.id));

  // MITM filtered local & remote insertion + interleaved reordering keeps opposite category untouched in place
  store.cfg.value.nativeExtensionEntries.mitm = [];
  const locA = store.addFilteredNativeExtension("mitm", false, 0, "[Rewrite]\n^https://a/ - reject", "LocA");
  const rem1 = store.addFilteredNativeExtension("mitm", true, 0, "[Plugin]\nhttps://custom.example/p1.plugin, tag=P1, enabled=true", "P1");
  const locB = store.addFilteredNativeExtension("mitm", false, 1, "[Rewrite]\n^https://b/ - reject", "LocB");
  const rem2 = store.addFilteredNativeExtension("mitm", true, 1, "[Plugin]\nhttps://custom.example/p2.plugin, tag=P2, enabled=true", "P2");
  assert.equal(store.isExpanded(store.entryKey("extensions:mitm", rem1.id)), false);
  assert.deepEqual(
    store.cfg.value.nativeExtensionEntries.mitm.map((x) => x.name),
    ["LocA", "LocB", "P1", "P2"],
  );
  // Interleave local & remote and verify filtered zones permute only their own slots
  store.cfg.value.nativeExtensionEntries.mitm = [locA, rem1, locB, rem2];
  store.reorderZone("mitm.remote", 1, 0);
  assert.deepEqual(
    store.cfg.value.nativeExtensionEntries.mitm.map((x) => x.name),
    ["LocA", "P2", "LocB", "P1"],
  );
  store.reorderZone("mitm.local", 1, 0);
  assert.deepEqual(
    store.cfg.value.nativeExtensionEntries.mitm.map((x) => x.name),
    ["LocB", "P2", "LocA", "P1"],
  );
  // Deleting filtered entry shifts addPos accurately
  store.setAddPosition("mitm.remote", 2);
  store.deleteNativeExtension("mitm", rem2.id, { filteredZone: "mitm.remote", filteredIndex: 0 });
  assert.equal(store.addPosition("mitm.remote", 1), 1);

  // 4. saveSource supports insertAt for UiAddRow in RemoteSubscriptionsPanel
  store.state.project.subscriptions = [
    { id: "s-1", name: "First", url: "https://sub.example/1" },
    { id: "s-2", name: "Second", url: "https://sub.example/2" },
  ];
  store.saveSource(-1, { name: "Inserted", url: "https://sub.example/mid", insertAt: 1 });
  assert.deepEqual(
    store.state.project.subscriptions.map((s) => s.name),
    ["First", "Inserted", "Second"],
  );
  assert.ok(locA && locB);
});

test("Workers 1102 fallback preserves force flag to refresh traffic, remembers single-source mode, and bounds fallback concurrency", async (t) => {
  const store = createSubGraftStore();
  t.after(() => store.dispose());
  store.state.project.backend = "https://workers-free.example";
  store.state.project.client = "clash";
  store.state.project.subscriptions = [
    {
      id: "sub-1",
      name: "One",
      url: "https://nodes.example/one",
      info: { upload: 10, download: 20, total: 1000, expire: 1800000000 },
      updatedAt: "2026-12-12T00:00:00.000Z",
    },
    {
      id: "sub-2",
      name: "Two",
      url: "https://nodes.example/two",
      info: { upload: 30, download: 40, total: 2000, expire: 1800000000 },
      updatedAt: "2026-12-12T00:00:00.000Z",
    },
    {
      id: "sub-3",
      name: "Three",
      url: "https://nodes.example/three",
      info: { upload: 50, download: 60, total: 3000, expire: 1800000000 },
      updatedAt: "2026-12-12T00:00:00.000Z",
    },
    {
      id: "sub-4",
      name: "Four",
      url: "https://nodes.example/four",
      info: { upload: 70, download: 80, total: 4000, expire: 1800000000 },
      updatedAt: "2026-12-12T00:00:00.000Z",
    },
    {
      id: "sub-5",
      name: "Five",
      url: "https://nodes.example/five",
      info: { upload: 90, download: 100, total: 5000, expire: 1800000000 },
      updatedAt: "2026-12-12T00:00:00.000Z",
    },
  ];

  const requests = [];
  let inFlight = 0;
  let maxInFlight = 0;
  let refreshRound = 0;
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    const target = String(url);
    if (target.endsWith("/api/health")) {
      return Response.json({ ok: true, version: 2, storage: ["default"], turnstileSiteKey: "" });
    }
    if (target.endsWith("/api/source")) {
      const body = JSON.parse(init.body || "{}");
      requests.push(body);
      // Simulate Workers Free 1102 on both allClients:true and multi-source batches
      if (body.allClients === true || body.sources.length > 1) {
        throw new TypeError("Failed to fetch");
      }
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 10));
      inFlight--;
      const s = body.sources[0];
      // Simulate backend 24h cache when force === false vs fresh upstream traffic when force === true
      const info = body.force
        ? { upload: 1000 * refreshRound, download: 2000 * refreshRound, total: 50000, expire: 1800000000 }
        : { upload: 10, download: 20, total: 1000, expire: 1800000000 };
      const updatedAt = body.force
        ? `2026-12-13T0${refreshRound}:00:00.000Z`
        : "2026-12-12T00:00:00.000Z";
      return Response.json({
        entries: [{
          id: s.id,
          updatedAt,
          info,
          nodes: [{ name: `${s.id}-r${refreshRound}`, type: "ss", server: "198.51.100.1", port: 443, cipher: "aes-128-gcm", password: "pw" }],
          warnings: [],
        }],
      });
    }
    throw Error("Unexpected URL: " + target);
  });

  // 1. First forced Refresh All: allClients batch crashes -> fallback preserves force:true & updates traffic on ALL sources
  refreshRound = 1;
  await store.refreshSources();
  assert.equal(requests.length, 6); // 1 failed allClients + 5 single-source
  assert.equal(requests[0].allClients, true);
  assert.equal(requests[0].force, true);
  for (const req of requests.slice(1)) {
    assert.equal(req.allClients, undefined);
    assert.equal(req.sources.length, 1);
    assert.equal(req.force, true, "fallback retry of refreshSources must preserve force: true");
  }
  assert.ok(maxInFlight <= 3, "fallback single-source concurrency must be bounded to <= 3, got " + maxInFlight);
  for (const sub of store.state.project.subscriptions) {
    assert.equal(sub.info.upload, 1000);
    assert.equal(sub.info.download, 2000);
    assert.equal(sub.updatedAt, "2026-12-13T01:00:00.000Z");
  }

  // 2. Second forced Refresh All: skips allClients, tries single-client batch -> crashes -> remembers singleSourceBackends
  requests.length = 0;
  maxInFlight = 0;
  refreshRound = 2;
  await store.refreshSources();
  assert.equal(requests.length, 6); // 1 failed single-client batch + 5 single-source
  assert.equal(requests[0].allClients, undefined);
  assert.equal(requests[0].sources.length, 5);
  assert.equal(requests[0].force, true);
  for (const req of requests.slice(1)) {
    assert.equal(req.sources.length, 1);
    assert.equal(req.force, true);
  }
  assert.equal(store.state.project.subscriptions[4].info.upload, 2000);

  // 3. Third forced Refresh All: skips multi-source batching directly -> 5 direct single-source calls, zero 1102 crashes!
  requests.length = 0;
  maxInFlight = 0;
  refreshRound = 3;
  await store.refreshSources();
  assert.equal(requests.length, 5);
  assert.ok(requests.every((r) => r.allClients === undefined && r.sources.length === 1 && r.force === true));
  assert.ok(maxInFlight <= 3, "split single-source concurrency must be bounded to <= 3, got " + maxInFlight);
  assert.equal(store.state.project.subscriptions[0].info.upload, 3000);
  assert.equal(store.state.project.subscriptions[4].updatedAt, "2026-12-13T03:00:00.000Z");

  // 4. Non-forced ensureSubscriptionNodes on the same backend preserves force: false while staying in single-source mode
  requests.length = 0;
  store.switchClient("singbox");
  await store.ensureSubscriptionNodes({ client: "singbox", force: false, silent: true });
  assert.equal(requests.length, 5);
  assert.ok(requests.every((r) => r.client === "singbox" && r.sources.length === 1 && r.force === false));
});
