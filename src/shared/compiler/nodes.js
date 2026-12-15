import YAML from "yaml";
import { getLocale, tx } from "../i18n.js";
import { clashNodeNameAffixes, clashNodeNameMode } from "../model/clash-node-names.js";
import {
  CLIENTS,
  SUBSCRIPTION_MANUAL_ID,
  excludesSubscriptionNodes,
  isSingboxClient,
  onlyManualNodes,
  stripNodeMeta,
  usesRemoteSubscriptions,
} from "../model.js";
import { parseXrayNodes } from "../xray.js";
import { clashSubscriptions } from "./clash.js";
import { formatIniRemoteProxyLine, iniRemoteSubscriptions } from "./ios.js";
import {
  SINGBOX_ENDPOINT_TYPES,
  SINGBOX_REMOVED_OUTBOUND_TYPES,
  isSingboxEndpointNode,
  parseIni,
} from "./shared.js";

export function parseNodes(text, client, locale = getLocale()) {
  if (client === "xray") return parseXrayNodes(text, locale);
  if (client === "clash") {
    const v = YAML.parse(text);
    const nodes = Array.isArray(v)
      ? v
      : v?.proxies ?? (v && typeof v === "object" && v.name && v.type && v.server ? [v] : null);
    if (!Array.isArray(nodes) || !nodes.length)
      throw Error(tx("未返回有效的 Clash proxies 节点", "No valid Clash proxies nodes returned", locale));
    return nodes.map((n) => {
      if (!n.name || !n.type || !n.server)
        throw Error(tx("节点缺少 name/type/server", "Node is missing name, type, or server", locale));
      return n;
    });
  }
  if (isSingboxClient(client)) {
    const v = JSON.parse(text);
    const markEndpoint = (n, force = false) =>
      n && typeof n === "object" && (force || SINGBOX_ENDPOINT_TYPES.has(n.type))
        ? { ...n, _singboxEndpoint: true }
        : n;
    let list = null;
    if (Array.isArray(v)) {
      list = v.map((n) => markEndpoint(n, false));
    } else if (v && typeof v === "object") {
      const hasOutbounds = Array.isArray(v.outbounds);
      const hasEndpoints = Array.isArray(v.endpoints);
      if (hasOutbounds || hasEndpoints) {
        list = [
          ...(hasOutbounds ? v.outbounds.map((n) => markEndpoint(n, false)) : []),
          ...(hasEndpoints ? v.endpoints.map((n) => markEndpoint(n, true)) : []),
        ];
      } else if (v.type && v.tag) {
        list = [markEndpoint(v, false)];
      }
    }
    const nodes = list?.filter(
      (n) => !SINGBOX_REMOVED_OUTBOUND_TYPES.has(n?.type) && !["direct", "selector", "urltest"].includes(n?.type),
    );
    if (!nodes?.length)
      throw Error(tx("未返回有效的 sing-box 出站", "No valid sing-box outbounds returned", locale));
    return nodes.map((n) => {
      if (!n.tag || !n.type)
        throw Error(tx("节点缺少 tag/type", "Node is missing tag or type", locale));
      return n;
    });
  }
  const trimmed = String(text || "").trim();
  const noNodesMsg = tx("没有解析到节点", "No nodes could be parsed", locale);
  if (!trimmed) throw Error(noNodesMsg);
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    let isJson = false;
    try {
      JSON.parse(trimmed);
      isJson = true;
    } catch {}
    if (isJson) throw Error(noNodesMsg);
  }
  const ini = parseIni(trimmed, locale),
    q = client === "quantumultx";
  const sectionKey = Object.keys(ini).find(
    (k) => k.toLowerCase() === (q ? "server_local" : "proxy"),
  );
  const hasOtherSections = Object.keys(ini).some((k) => k !== "");
  if (!sectionKey && hasOtherSections) throw Error(noNodesMsg);
  const entries = sectionKey ? ini[sectionKey] : ini[""] || [];
  if (!entries.length) throw Error(noNodesMsg);
  const invalidFormatMsg = tx("节点格式无效", "Invalid node format", locale);
  const result = entries.map((s) => {
    const eq = s.indexOf("=");
    if (eq <= 0) throw Error(invalidFormatMsg);
    if (q) {
      const head = /^[a-zA-Z][a-zA-Z0-9_-]*\s*=\s*[^,\s][^,]*,/.exec(s);
      const tagMatch = head
        ? /(?:^|,)\s*tag\s*=\s*([^,]+)/.exec(s.slice(head[0].length))
        : null;
      const name = tagMatch?.[1]?.trim();
      if (!name) throw Error(tx("无法识别节点名称", "Unable to identify node name", locale));
      return { name, _native: s };
    }
    const name = s.slice(0, eq).trim();
    const rhs = s.slice(eq + 1).trim();
    if (
      !name ||
      /^[a-z][\w+.-]*:\/\//i.test(name) ||
      /:\s*https?:\/\//i.test(name) ||
      !/^(?:[a-zA-Z][a-zA-Z0-9_-]*\s*,\s*\S+|direct|reject(?:-[\w-]+)?)$/i.test(rhs)
    ) {
      throw Error(invalidFormatMsg);
    }
    return { name, _native: s };
  });
  if (!result.length) throw Error(noNodesMsg);
  return result;
}

const nodeIdentityCache = new WeakMap();

function stableStringify(value, skipMeta = false) {
  if (value && typeof value === "object" && typeof value.toJSON === "function") {
    value = value.toJSON();
  }
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    let out = "[";
    for (let i = 0; i < value.length; i++) {
      if (i > 0) out += ",";
      const elem = value[i];
      out +=
        elem === undefined || typeof elem === "function" || typeof elem === "symbol"
          ? "null"
          : stableStringify(elem, false);
    }
    return out + "]";
  }
  const keys = Object.keys(value).sort();
  let out = "{";
  let first = true;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (skipMeta && (k === "_subId" || k === "_subIds")) continue;
    const v = value[k];
    if (v === undefined || typeof v === "function" || typeof v === "symbol") continue;
    if (!first) out += ",";
    first = false;
    out += JSON.stringify(k) + ":" + stableStringify(v, false);
  }
  return out + "}";
}

function nodeIdentity(node) {
  if (!node || typeof node !== "object") return JSON.stringify(node);
  const cached = nodeIdentityCache.get(node);
  if (cached !== undefined) return cached;
  const fingerprint = stableStringify(node, true);
  nodeIdentityCache.set(node, fingerprint);
  return fingerprint;
}

function renameNode(node, name, client) {
  const renamed = node.tag === undefined ? { ...node, name } : { ...node, tag: name };
  if (node._native) {
    renamed._native = client === "quantumultx"
      ? node._native.replace(/((?:^|,)\s*tag\s*=\s*)[^,]+/, (_part, prefix) => prefix + name)
      : node._native.replace(/^[^=]+/, () => name);
  }
  return renamed;
}

export function mergeNodes(client, entries, reserved = [], { remoteProviders } = {}) {
  const nodes = new Map();
  const sourceNames = new Map(entries.map(({ id, name }) => [id, name]));
  for (const { id, nodes: values } of entries) {
    for (const value of values || []) {
      const key = nodeIdentity(value);
      const existing = nodes.get(key);
      const ids = new Set([...(existing?._subIds || []), ...(value._subIds || []), id].filter(Boolean));
      nodes.set(key, { ...(existing || value), _subIds: [...ids] });
    }
  }
  const counts = new Map();
  const occupied = new Set(reserved);
  for (const { tag, name } of nodes.values()) {
    const label = tag || name;
    counts.set(label, 1 + (counts.get(label) || 0));
  }
  const byNode = new Map();
  const unchanged = new Map();
  let finalCounts = counts;
  if (client === "clash" && remoteProviders && Object.keys(remoteProviders).length) {
    const providerOption = (id) => Object.hasOwn(remoteProviders, id) ? remoteProviders[id] : undefined;
    const enabledSources = new Map();
    const subscriptionCounts = new Map();
    for (const node of nodes.values()) {
      const ids = node._subIds;
      if (ids.includes(SUBSCRIPTION_MANUAL_ID)) continue;
      const id = ids.find((id) => providerOption(id)?.enabled !== false);
      if (id === undefined) continue;
      enabledSources.set(node, id);
      const name = node.tag || node.name;
      subscriptionCounts.set(name, (subscriptionCounts.get(name) || 0) + 1);
    }
    finalCounts = new Map();
    for (const node of nodes.values()) {
      const original = node.tag || node.name;
      const id = enabledSources.get(node);
      const option = id === undefined ? undefined : providerOption(id);
      const mode = clashNodeNameMode(option);
      let preferred = original;
      if (mode === "all" || (mode === "duplicates" && subscriptionCounts.get(original) > 1)) {
        const { prefix, suffix } = clashNodeNameAffixes(option, sourceNames.get(id), id);
        preferred = prefix + original + suffix;
      }
      if (preferred !== original) byNode.set(node, preferred);
      else unchanged.set(original, (unchanged.get(original) || 0) + 1);
      finalCounts.set(preferred, (finalCounts.get(preferred) || 0) + 1);
    }
  }
  const used = new Set(occupied);
  // A generated name must never displace an otherwise unique unchanged node.
  for (const [name, count] of finalCounts) {
    if (!occupied.has(name) && (count === 1 || unchanged.get(name) === 1)) used.add(name);
  }
  const renameBySubId = new Map();
  const renamed = [...nodes.values()].map((node) => {
    const name = node.tag || node.name;
    const preferred = byNode.get(node) ?? name;
    if (!occupied.has(preferred) && (
      finalCounts.get(preferred) === 1 || (preferred === name && unchanged.get(name) === 1)
    )) {
      return preferred === name ? node : renameNode(node, preferred, client);
    }
    const source = sourceNames.get(node._subIds[0]) || "手工节点";
    const base = preferred !== name ? preferred : name + " " + source.replace(/[=,\r\n]/g, " ").trim();
    let label = base;
    for (let suffix = 2; used.has(label); suffix++) label = base + " " + suffix;
    used.add(label);
    const scopeIds = node._subIds?.length ? node._subIds : [SUBSCRIPTION_MANUAL_ID];
    for (const subId of scopeIds) {
      let map = renameBySubId.get(subId);
      if (!map) {
        map = new Map();
        renameBySubId.set(subId, map);
      }
      if (!map.has(name)) map.set(name, label);
    }
    return renameNode(node, label, client);
  });
  if (!renameBySubId.size || !isSingboxClient(client)) return renamed;
  return renamed.map((node) => {
    if (typeof node.detour !== "string" || !node.detour) return node;
    const scopeIds = node._subIds?.length ? node._subIds : [SUBSCRIPTION_MANUAL_ID];
    for (const subId of scopeIds) {
      const mapped = renameBySubId.get(subId)?.get(node.detour);
      if (mapped) return { ...node, detour: mapped };
    }
    return node;
  });
}

function iniNodeLines(list) {
  return (list || [])
    .map((n) => (typeof n === "string" ? n : n._native || n.raw || n.line || ""))
    .filter(Boolean);
}

export function formatNodeFile(
  client,
  config,
  subscriptions = [],
  { nodes = [], manualNodes = [], index, locale = getLocale() } = {},
) {
  if (!Object.hasOwn(CLIENTS, client)) throw Error(tx("未知客户端", "Unknown client", locale));
  const hasIndex = index !== undefined && index !== null;
  if (usesRemoteSubscriptions(client, config)) {
    const allSubs = (subscriptions || [])
      .filter((sub) => sub?.url)
      .map(({ id, name, url }) => ({
        id,
        name,
        url: String(url).replaceAll(",", "%2C"),
      }));
    const targetSub = hasIndex ? subscriptions?.[index] : null;
    const targetId = targetSub?.url ? targetSub.id : null;
    const localNodes = hasIndex ? [] : (manualNodes || []).map(stripNodeMeta);

    if (client === "clash") {
      const allProviders = clashSubscriptions(
        allSubs,
        config?.groups || [],
        config?.remoteProviders,
      );
      const providers = hasIndex
        ? allProviders.filter((entry) => entry.id === targetId)
        : allProviders.filter((entry) => entry.enabled);
      const doc = {};
      if (localNodes.length) doc.proxies = localNodes;
      if (providers.length) {
        doc["proxy-providers"] = Object.fromEntries(
          providers.map(({ tag, provider }) => [tag, provider]),
        );
      }
      return {
        mode: "remote",
        text: Object.keys(doc).length ? YAML.stringify(doc) : "",
        remoteCount: providers.length,
        localCount: localNodes.length,
      };
    }

    const { remoteProxies: allRemote } = iniRemoteSubscriptions(
      allSubs,
      client,
      config?.groups || [],
      localNodes,
      config?.remoteProviders,
      locale,
    );
    const remoteProxies = hasIndex
      ? allRemote.filter((entry) => entry.id === targetId)
      : allRemote;
    const localLines = iniNodeLines(localNodes);
    const parts = [];
    if (client === "quantumultx") {
      if (localLines.length) parts.push("[server_local]\n" + localLines.join("\n"));
      if (remoteProxies.length) {
        parts.push(
          "[server_remote]\n" +
            remoteProxies.map((entry) => formatIniRemoteProxyLine(entry, client, locale)).join("\n"),
        );
      }
    } else {
      if (localLines.length) parts.push("[Proxy]\n" + localLines.join("\n"));
      if (remoteProxies.length) {
        parts.push(
          "[Remote Proxy]\n" +
            remoteProxies.map((entry) => formatIniRemoteProxyLine(entry, client, locale)).join("\n"),
        );
      }
    }
    return {
      mode: "remote",
      text: parts.join("\n\n"),
      remoteCount: remoteProxies.length,
      localCount: localLines.length,
    };
  }

  if (!hasIndex && excludesSubscriptionNodes(client, config)) {
    const manualList = (manualNodes?.length ? manualNodes : onlyManualNodes(nodes)).map(stripNodeMeta);
    const linesList = iniNodeLines(manualList);
    return {
      mode: "manual",
      text: linesList.length ? "[Proxy]\n" + linesList.join("\n") : "",
      remoteCount: 0,
      localCount: manualList.length,
    };
  }

  const rawNodes = nodes || [];
  const cleanNodes = rawNodes.map(stripNodeMeta);
  let text = "";
  if (client === "clash") {
    text = YAML.stringify({ proxies: cleanNodes });
  } else if (isSingboxClient(client)) {
    const outbounds = [];
    const endpoints = [];
    for (let idx = 0; idx < rawNodes.length; idx++) {
      if (isSingboxEndpointNode(rawNodes[idx])) endpoints.push(cleanNodes[idx]);
      else outbounds.push(cleanNodes[idx]);
    }
    text = JSON.stringify(
      endpoints.length ? { outbounds, endpoints } : { outbounds },
      null,
      2,
    );
  } else if (client === "xray") {
    text = JSON.stringify({ outbounds: cleanNodes }, null, 2);
  } else {
    const linesList = iniNodeLines(cleanNodes);
    if (linesList.length) {
      text =
        (client === "quantumultx" ? "[server_local]\n" : "[Proxy]\n") +
        linesList.join("\n");
    }
  }
  return {
    mode: "inline",
    text,
    remoteCount: 0,
    localCount: cleanNodes.length,
  };
}
