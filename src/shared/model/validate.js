import {
  BUILTIN_TEMPLATE_NAMES,
  CLIENTS,
  UI_CLIENTS,
  isSingboxClient,
  isSingboxLx,
  supportsOptionalSubscriptionNodes,
  supportsRemoteSubscriptions,
  uiClientId,
} from "./clients.js";
import {
  FORBIDDEN_KEYS,
  defaultClient,
  migrateSingboxNativeRouteAnchors,
  hasBuiltinBackendDefault,
  newBuiltinBackend,
  newClashListener,
  newProject,
  newSingboxInbound,
  newXrayExtraInbound,
  newXrayFallback,
  newXrayFinalRule,
  newXrayInboundUser,
  newXrayWireguardPeer,
  uid,
} from "./defaults.js";
import { EDITOR_THEMES } from "../editor-themes.js";
import { SUPPORTED_LOCALES, tx } from "../i18n.js";

function normalizeBackendOrigin(value) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes("?") || trimmed.includes("#")) return "";
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return "";
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    return "";
  }
  if (url.pathname !== "/" || url.search || url.hash || url.href !== url.origin + "/") {
    return "";
  }
  return url.origin;
}

export function validateProject(p) {
  if (
    !p ||
    p.schemaVersion !== 1 ||
    !Object.hasOwn(CLIENTS, p.client) ||
    !p.clients ||
    typeof p.clients !== "object" ||
    Array.isArray(p.clients)
  )
    throw Error(tx("不是有效的 SubGraft 项目", "Not a valid SubGraft project"));
  const clean = newProject();
  clean.name = String(p.name || clean.name).slice(0, 120);
  clean.client = p.client;
  const defaultXrayOrder = clean.uiOrder.xray.inboundEntries;
  const savedXrayOrder = p.uiOrder?.xray?.inboundEntries;
  clean.uiOrder.xray.inboundEntries = Array.isArray(savedXrayOrder)
    ? [
        ...new Set(
          savedXrayOrder.filter((item) => defaultXrayOrder.includes(item)),
        ),
        ...defaultXrayOrder.filter((item) => !savedXrayOrder.includes(item)),
      ]
    : [...defaultXrayOrder];
  if (
    typeof p.publicationScope === "string" &&
    /^[\w-]{1,100}$/.test(p.publicationScope)
  ) {
    clean.publicationScope = p.publicationScope;
  }
  if (p.preferences) {
    const includeBuiltin = hasBuiltinBackendDefault();
    const builtin = newBuiltinBackend();
    const savedBackends = Array.isArray(p.preferences.backends)
      ? p.preferences.backends
      : [];
    const builtinStorage = savedBackends.find(
      (b) => b?.id === builtin.id && b.url === builtin.url,
    )?.storage;
    if (["s3", "postgres"].includes(builtinStorage))
      builtin.storage = builtinStorage;
    const customBackends = savedBackends
      .filter(
        (b) =>
          b &&
          typeof b.name === "string" &&
          typeof b.url === "string" &&
          b.storage &&
          Boolean(normalizeBackendOrigin(b.url)),
      )
      .map((b) => ({
        id: b.id && b.id !== builtin.id ? String(b.id) : uid(),
        name: b.name.slice(0, 80),
        url: normalizeBackendOrigin(b.url),
        storage: ["s3", "postgres"].includes(b.storage) ? b.storage : "default",
      }));
    const backends = includeBuiltin ? [builtin, ...customBackends] : customBackends;
    const editorTheme = p.preferences.editorTheme;
    const savedDefaultBackend =
      p.preferences.defaultBackend === ""
        ? ""
        : normalizeBackendOrigin(p.preferences.defaultBackend) || null;
    clean.preferences = {
      defaultClient: Object.hasOwn(UI_CLIENTS, p.preferences.defaultClient)
        ? p.preferences.defaultClient
        : Object.hasOwn(CLIENTS, p.preferences.defaultClient)
          ? uiClientId(p.preferences.defaultClient)
          : "clash",
      defaultBackend: backends.some((b) => b.url === savedDefaultBackend)
        ? savedDefaultBackend
        : backends[0]?.url || "",
      theme: ["system", "light", "dark"].includes(p.preferences.theme)
        ? p.preferences.theme
        : "system",
      ...(EDITOR_THEMES.some(([id]) => id === editorTheme)
        ? { editorTheme }
        : {}),
      ...(SUPPORTED_LOCALES.includes(p.preferences.locale)
        ? { locale: p.preferences.locale }
        : {}),
      backends,
    };
  }
  if (clean.preferences) {
    const savedBackend =
      p.backend === "" ? "" : normalizeBackendOrigin(p.backend) || null;
    clean.backend = clean.preferences.backends.some(
      (backend) => backend.url === savedBackend,
    )
      ? savedBackend
      : clean.preferences.defaultBackend;
  }
  const cleanPlainRecord = (raw, allowValue = () => true) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out = {};
    for (const [k, v] of Object.entries(raw)) {
      if (FORBIDDEN_KEYS.has(k) || !allowValue(v, k)) continue;
      out[k] = v;
    }
    return out;
  };
  const ensureIds = (list) =>
    Array.isArray(list)
      ? list
          .filter((item) => item && typeof item === "object" && !Array.isArray(item))
          .map((item) => ({ ...item, id: String(item.id || uid()) }))
      : [];
  const usedSubscriptions = new Set();
  clean.subscriptions = ensureIds(p.subscriptions)
    .filter((source) => source && typeof source === "object")
    .map((source, index) => {
      const base =
        String(source.name || "")
          .trim()
          .normalize("NFC")
          .slice(0, 74) || "订阅 " + (index + 1);
      let name = base;
      for (let suffix = 2; usedSubscriptions.has(name.toLowerCase()); suffix++)
        name = base + " " + suffix;
      usedSubscriptions.add(name.toLowerCase());
      return { ...source, name };
    });
  clean.customTemplates = ensureIds(p.customTemplates).map((tpl) => {
    if (isSingboxClient(tpl.client) && tpl.config && typeof tpl.config === "object") {
      const cfg = structuredClone(tpl.config);
      migrateSingboxNativeRouteAnchors(cfg);
      return { ...tpl, config: cfg };
    }
    return tpl;
  });
  for (const id of Object.keys(CLIENTS)) {
    const rawSaved = p.clients[id];
    if ((id === "xray" || id === "singbox-lx") && rawSaved === undefined) continue;
    const saved =
      rawSaved && typeof rawSaved === "object" && !Array.isArray(rawSaved)
        ? { ...rawSaved }
        : null;
    if (!saved || !Array.isArray(saved.rules) || !Array.isArray(saved.groups))
      throw Error(tx("缺少客户端配置：" + id, "Missing client configuration: " + id));
    delete saved.advanced;
    delete saved.nativeExtensions;
    delete saved.nativeIni;
    delete saved.dnsTab;
    delete saved.mitmTab;
    delete saved.nodeOrder;
    delete saved.autoSubscriptionPrefix;
    if (isSingboxClient(id)) delete saved.inbound;
    if (supportsRemoteSubscriptions(id) && saved.inlineNodes === true) {
      saved.inlineNodes = true;
    } else {
      delete saved.inlineNodes;
    }
    if (supportsOptionalSubscriptionNodes(id)) {
      saved.excludeSubscriptionNodes =
        saved.excludeSubscriptionNodes !== undefined
          ? Boolean(saved.excludeSubscriptionNodes)
          : true;
    } else {
      delete saved.excludeSubscriptionNodes;
    }
    if (
      supportsRemoteSubscriptions(id) &&
      saved.remoteProviders &&
      typeof saved.remoteProviders === "object" &&
      !Array.isArray(saved.remoteProviders)
    ) {
      const cleanProviders = {};
      for (const [subId, rawOpt] of Object.entries(saved.remoteProviders)) {
        if (
          !subId ||
          FORBIDDEN_KEYS.has(subId) ||
          !rawOpt ||
          typeof rawOpt !== "object" ||
          Array.isArray(rawOpt)
        ) {
          continue;
        }
        const entry = {};
        for (const [k, v] of Object.entries(rawOpt)) {
          if (FORBIDDEN_KEYS.has(k)) continue;
          if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
            entry[k] = v;
          }
        }
        if (id === "clash") {
          if (entry.nodeNameMode === "off") {
            delete entry.nodeNameMode;
            delete entry.overridePrefix;
            delete entry.overrideSuffix;
            delete entry.nodeNamePrefixSource;
          } else if (entry.nodeNameMode !== "all" && entry.nodeNameMode !== "duplicates") {
            delete entry.nodeNameMode;
            const prefix = String(entry.overridePrefix || "").trim();
            const suffix = String(entry.overrideSuffix || "").trim();
            if (prefix || suffix) {
              entry.nodeNameMode = "all";
              if (!prefix) entry.nodeNamePrefixSource = "none";
            }
          }
          if (!entry.nodeNameMode || entry.nodeNamePrefixSource !== "none") delete entry.nodeNamePrefixSource;
        }
        if (Object.keys(entry).length) cleanProviders[subId] = entry;
      }
      if (Object.keys(cleanProviders).length) saved.remoteProviders = cleanProviders;
      else delete saved.remoteProviders;
    } else {
      delete saved.remoteProviders;
    }
    if ((id === "clash" || isSingboxClient(id)) && Array.isArray(saved.ruleSources)) {
      saved.ruleSources = saved.ruleSources
        .filter((item) => item && typeof item === "object" && !Array.isArray(item))
        .map((item) => {
          const cleanItem = {
            id: String(item.id || item.tag || item.url || uid()),
            tag: String(item.tag ?? ""),
            name: String(item.name ?? item.tag ?? ""),
            path: String(item.path ?? ""),
            ext: String(item.ext ?? ""),
            url: String(item.url ?? ""),
          };
          if (item.enabled === false) cleanItem.enabled = false;
          for (const key of [
            "behavior",
            "format",
            "interval",
            "proxy",
            "cachePath",
            "updateInterval",
            "downloadDetour",
          ]) {
            const val = item[key];
            if (typeof val === "string" || typeof val === "number") {
              cleanItem[key] = val;
            }
          }
          return cleanItem;
        });
    } else {
      delete saved.ruleSources;
    }
    if (Object.hasOwn(BUILTIN_TEMPLATE_NAMES, saved.templateId)) {
      saved.templateName = BUILTIN_TEMPLATE_NAMES[saved.templateId];
    }
    const defaults = defaultClient(id);
    const mergedDns = defaults.dns
      ? { ...defaults.dns, ...(saved.dns || {}) }
      : undefined;
    if (mergedDns) {
      for (const dnsListKey of ["servers", "rules", "policies", "proxyPolicies"]) {
        if (Array.isArray(mergedDns[dnsListKey])) {
          mergedDns[dnsListKey] = ensureIds(mergedDns[dnsListKey]);
        }
      }
    }
    clean.clients[id] = {
      ...defaults,
      ...saved,
      entryEnabled: cleanPlainRecord(
        saved.entryEnabled,
        (v, k) => typeof v === "boolean" && !k.startsWith("nodes:"),
      ),
      sectionOverrides: cleanPlainRecord(saved.sectionOverrides, (v) => typeof v === "string"),
      rules: ensureIds(saved.rules).map((item) => ({
        ...item,
        enabled: item.enabled !== false,
      })),
      groups: ensureIds(saved.groups),
      ...(defaults.general
        ? { general: { ...defaults.general, ...(saved.general || {}) } }
        : {}),
      ...(mergedDns ? { dns: mergedDns } : {}),
      ...(defaults.inbound
        ? { inbound: { ...defaults.inbound, ...(saved.inbound || {}) } }
        : {}),
      ...(defaults.panel
        ? { panel: { ...defaults.panel, ...(saved.panel || {}) } }
        : {}),
      ...(defaults.mitm
        ? { mitm: { ...defaults.mitm, ...(saved.mitm || {}) } }
        : {}),
      ...(defaults.route
        ? { route: { ...defaults.route, ...(saved.route || {}) } }
        : {}),
      ...(isSingboxLx(id) && defaults.lx
        ? { lx: { ...defaults.lx, ...(saved.lx && typeof saved.lx === "object" && !Array.isArray(saved.lx) ? saved.lx : {}) } }
        : {}),
      ...(defaults.routing
        ? { routing: { ...defaults.routing, ...(saved.routing || {}) } }
        : {}),
      ...(defaults.outbound
        ? { outbound: { ...defaults.outbound, ...(saved.outbound || {}) } }
        : {}),
      ...(defaults.balancers
        ? { balancers: ensureIds(saved.balancers) }
        : {}),
      ...(isSingboxClient(id)
        ? {
            inbounds: Array.isArray(saved.inbounds)
              ? saved.inbounds
                  .filter((item) => item && typeof item === "object")
                  .map((item, idx) => ({
                    ...newSingboxInbound(item.type || "mixed", idx + 1),
                    ...item,
                    id: String(item.id || uid()),
                  }))
              : defaults.inbounds,
          }
        : {}),
      ...(id === "clash"
        ? {
            listeners: Array.isArray(saved.listeners)
              ? saved.listeners
                  .filter((item) => item && typeof item === "object")
                  .map((item, idx) => ({
                    ...newClashListener(item.type || "mixed", idx + 1),
                    ...item,
                    id: String(item.id || uid()),
                  }))
              : [],
          }
        : {}),
      ...(id === "xray"
        ? {
            extraInbounds: Array.isArray(saved.extraInbounds)
              ? saved.extraInbounds
                  .filter((item) => item && typeof item === "object")
                  .map((item, idx) => {
                    const type = item.type || "socks";
                    const base = newXrayExtraInbound(type, idx + 1);
                    if (type === "custom") {
                      return { ...base, ...item, id: String(item.id || uid()) };
                    }
                    const users = Array.isArray(item.users)
                      ? item.users
                          .filter((u) => u && typeof u === "object")
                          .map((u) => ({
                            ...newXrayInboundUser(type),
                            ...u,
                            id: String(u.id || uid()),
                          }))
                      : base.users;
                    const peers = Array.isArray(item.peers)
                      ? item.peers
                          .filter((p) => p && typeof p === "object")
                          .map((p) => ({
                            ...newXrayWireguardPeer(),
                            ...p,
                            id: String(p.id || uid()),
                          }))
                      : base.peers;
                    const fallbacks = Array.isArray(item.fallbacks)
                      ? item.fallbacks
                          .filter((f) => f && typeof f === "object")
                          .map((f) => ({
                            ...newXrayFallback(),
                            ...f,
                            id: String(f.id || uid()),
                          }))
                      : [];
                    return {
                      ...base,
                      ...item,
                      users,
                      peers,
                      fallbacks,
                      id: String(item.id || uid()),
                    };
                  })
              : [],
            outbound: {
              ...defaults.outbound,
              ...(saved.outbound || {}),
              finalRules: Array.isArray(saved.outbound?.finalRules)
                ? saved.outbound.finalRules
                    .filter((r) => r && typeof r === "object")
                    .map((r) => ({
                      ...newXrayFinalRule(),
                      ...r,
                      id: String(r.id || uid()),
                    }))
                : [],
            },
          }
        : {}),
      nativeExtensionEntries: Object.fromEntries(
        Object.keys(defaults.nativeExtensionEntries).map((key) => [
          key,
          Array.isArray(saved.nativeExtensionEntries?.[key])
            ? saved.nativeExtensionEntries[key]
                .filter((item) => item && typeof item === "object")
                .map((item) => ({
                  id: String(item.id || uid()),
                  name: String(item.name ?? ""),
                  values: String(item.values || ""),
                  ...(item.remote === true ? { remote: true } : {}),
                  ...(item.enabled === false ? { enabled: false } : {}),
                }))
            : [],
        ]),
      ),
      nodes: [],
      nodeWarnings: [],
    };
    if (isSingboxClient(id)) {
      migrateSingboxNativeRouteAnchors(clean.clients[id]);
    }
  }
  return clean;
}
