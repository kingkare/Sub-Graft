import { CLASH_DNS_POLICY_FIELDS, fileTag, SUBSCRIPTION_ALL_ID, SUBSCRIPTION_MANUAL_ID } from "./clients.js";
import { clone, lines, splitLines } from "./defaults.js";

export const entryStateKey = (kind, item, index = 0) =>
  kind +
  ":" +
  (item && typeof item === "object"
    ? (item.id ?? (typeof item.tag === "string" && item.tag ? item.tag : undefined) ?? index)
    : item || index);

export const isEntryEnabled = (config, kind, item, index = 0) =>
  item?.enabled !== false &&
  config.entryEnabled?.[entryStateKey(kind, item, index)] !== false;

export function applyNodeOrder(nodes, order, getNode = (item) => item) {
  if (!Array.isArray(nodes)) return [];
  if (nodes.length < 2 || !Array.isArray(order) || !order.length) return nodes;
  const buckets = new Map();
  for (let i = 0; i < nodes.length; i++) {
    const item = getNode(nodes[i]);
    const tag = String(item?.tag ?? "").trim();
    if (!tag) continue;
    let queue = buckets.get(tag);
    if (!queue) {
      queue = [];
      buckets.set(tag, queue);
    }
    queue.push(i);
  }
  if (!buckets.size) return nodes;
  const used = new Set();
  const result = [];
  for (const rawTag of order) {
    const tag = String(rawTag ?? "").trim();
    if (!tag) continue;
    const queue = buckets.get(tag);
    if (!queue || !queue.length) continue;
    const idx = queue.shift();
    used.add(idx);
    result.push(nodes[idx]);
  }
  for (let i = 0; i < nodes.length; i++) {
    if (!used.has(i)) result.push(nodes[i]);
  }
  return result;
}

export function activeClientConfig(config) {
  const { nodes: rawNodes, ...rest } = config || {};
  const c = clone(rest);
  const active = (kind) => (item, index) => isEntryEnabled(c, kind, item, index);
  const filteredNodes = (Array.isArray(rawNodes) ? rawNodes.slice() : []).filter(active("nodes"));
  c.nodes =
    Array.isArray(c.nodeOrder) && c.nodeOrder.length
      ? applyNodeOrder(filteredNodes, c.nodeOrder)
      : filteredNodes;
  const explicitDisabledTags = new Set();
  const explicitDisabledUrls = new Set();
  if (Array.isArray(c.ruleSources)) {
    const activeRuleSources = [];
    const disabledRuleSourceItems = [];
    c.ruleSources.forEach((item, index) => {
      if (active("ruleSources")(item, index)) activeRuleSources.push(item);
      else disabledRuleSourceItems.push(item);
    });
    const activeTags = new Set(activeRuleSources.map(fileTag).filter(Boolean));
    const activeUrls = new Set(
      activeRuleSources.map((s) => String(s?.url || "").trim()).filter(Boolean),
    );
    for (const item of disabledRuleSourceItems) {
      const tag = fileTag(item);
      const url = String(item?.url || "").trim();
      if (tag && !activeTags.has(tag)) explicitDisabledTags.add(tag);
      if (url && !activeUrls.has(url)) explicitDisabledUrls.add(url);
    }
    c.ruleSources = activeRuleSources;
  }
  const isDisabledRuleSource = (src) => {
    if (!explicitDisabledTags.size && !explicitDisabledUrls.size) return false;
    const tag = src?.tag || fileTag(src);
    const url = String(src?.url || "").trim();
    return Boolean(
      (tag && explicitDisabledTags.has(tag)) || (url && explicitDisabledUrls.has(url)),
    );
  };
  const disabledRuleSources = new Set(
    (c.rules || [])
      .filter((item, index) => !active("rules")(item, index))
      .flatMap((rule) => rule.sources || [])
      .map(fileTag),
  );
  if (Array.isArray(c.rules)) {
    c.rules = c.rules.filter(active("rules"));
    if (explicitDisabledTags.size || explicitDisabledUrls.size) {
      c.rules = c.rules
        .map((rule) => {
          if (rule.type !== "ruleset" || !Array.isArray(rule.sources) || !rule.sources.length) {
            return rule;
          }
          const kept = rule.sources.filter((src) => !isDisabledRuleSource(src));
          if (!kept.length) return null;
          return kept.length === rule.sources.length ? rule : { ...rule, sources: kept };
        })
        .filter(Boolean);
    }
  }
  if (Array.isArray(c.groups)) c.groups = c.groups.filter(active("groups"));
  if (Array.isArray(c.balancers))
    c.balancers = c.balancers.filter(active("balancers"));
  if (Array.isArray(c.inbounds))
    c.inbounds = c.inbounds.filter(active("inbounds"));
  if (Array.isArray(c.listeners))
    c.listeners = c.listeners.filter(active("listeners"));
  if (Array.isArray(c.extraInbounds))
    c.extraInbounds = c.extraInbounds.filter(active("extraInbounds"));
  for (const kind of ["servers", "rules", "policies", "proxyPolicies"])
    if (Array.isArray(c.dns?.[kind]))
      c.dns[kind] = c.dns[kind].filter(active("dns." + kind));
  if (explicitDisabledTags.size || explicitDisabledUrls.size) {
    const filterRuleSetDomainLines = (rawText) => {
      if (typeof rawText !== "string" || !rawText.includes("rule-set:")) return rawText;
      const kept = [];
      for (const item of splitLines(rawText)) {
        if (!item.startsWith("rule-set:")) {
          kept.push(item);
          continue;
        }
        const tags = item
          .slice("rule-set:".length)
          .split(",")
          .map((tag) => tag.replace(/^rule-set:/, "").trim())
          .filter((tag) => tag && !explicitDisabledTags.has(tag));
        if (tags.length) kept.push("rule-set:" + tags.join(","));
      }
      return kept.join("\n");
    };
    if (typeof c.dns?.fakeFilter === "string") {
      c.dns.fakeFilter = filterRuleSetDomainLines(c.dns.fakeFilter);
    }
    for (const [key] of CLASH_DNS_POLICY_FIELDS) {
      if (!Array.isArray(c.dns?.[key])) continue;
      c.dns[key] = c.dns[key]
        .map((pol) => {
          if (typeof pol?.domains !== "string" || !pol.domains.includes("rule-set:")) return pol;
          const nextDomains = filterRuleSetDomainLines(pol.domains);
          return nextDomains ? { ...pol, domains: nextDomains } : null;
        })
        .filter(Boolean);
    }
    if (Array.isArray(c.dns?.rules)) {
      c.dns.rules = c.dns.rules
        .map((rule) => {
          if (rule?.type !== "rule_set") return rule;
          const tags = lines(rule.values);
          if (!tags.length) return rule;
          const kept = tags.filter((tag) => !explicitDisabledTags.has(tag));
          if (!kept.length) return null;
          return kept.length === tags.length ? rule : { ...rule, values: kept.join("\n") };
        })
        .filter(Boolean);
    }
    if (Array.isArray(c.nativeBase?.ruleProviders)) {
      c.nativeBase.ruleProviders = c.nativeBase.ruleProviders.filter(
        (source) => !isDisabledRuleSource(source),
      );
    }
    if (Array.isArray(c.nativeBase?.route?.rule_set)) {
      c.nativeBase.route.rule_set = c.nativeBase.route.rule_set.filter(
        (source) => !isDisabledRuleSource(source),
      );
    }
  }
  for (const key of Object.keys(c.nativeExtensionEntries || {}))
    c.nativeExtensionEntries[key] = (c.nativeExtensionEntries[key] || []).filter(
      active("extensions:" + key),
    );
  for (const path of [
    "dns.servers",
    "dns.nameservers",
    "dns.defaultNameservers",
    "dns.proxyNameservers",
    "dns.directNameservers",
    "dns.fallback",
  ]) {
    const key = path.slice(4);
    if (typeof c.dns?.[key] === "string") {
      const value = c.dns[key],
        separator = /,/.test(value) && !/\n/.test(value) ? ", " : "\n";
      c.dns[key] = lines(value)
        .filter(active("dns.textServers:" + path))
        .join(separator);
    }
  }
  if (c.mitm)
    c.mitm.hostname = lines(c.mitm.hostname)
      .filter((item, index) => isEntryEnabled(c, "mitm.hostnames", item, index))
      .join("\n");
  for (const [entry, key] of [
    ["tun", "tun"],
    ["mixed", "mixed"],
    ["socks", "socks"],
    ["http", "http"],
    ["dns", "dnsInbound"],
  ])
    if (
      c.inbound &&
      key in c.inbound &&
      !isEntryEnabled(c, "inbound.entries", entry)
    )
      c.inbound[key] = false;
  if (c.nativeBase?.route?.rule_set) {
    const retainedTags = new Set(
      (c.rules || []).flatMap((rule) => (rule.sources || []).map(fileTag)),
    );
    const collectRuleSetTagsFromObj = (node) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        for (const item of node) collectRuleSetTagsFromObj(item);
        return;
      }
      const rs = node.rule_set;
      if (typeof rs === "string" && rs.trim()) retainedTags.add(rs.trim());
      else if (Array.isArray(rs)) {
        for (const tag of rs) if (typeof tag === "string" && tag.trim()) retainedTags.add(tag.trim());
      }
      if (Array.isArray(node.rules)) collectRuleSetTagsFromObj(node.rules);
    };
    const collectCustomRuleSetTags = (rule) => {
      if (rule?.type !== "custom" || typeof rule.values !== "string" || !rule.values.includes("rule_set")) return;
      try {
        collectRuleSetTagsFromObj(JSON.parse(rule.values));
      } catch {
        // Ignore draft/commented JSON while filtering disabled sources.
      }
    };
    for (const rule of c.rules || []) collectCustomRuleSetTags(rule);
    for (const rule of c.dns?.rules || []) {
      if (rule.type === "rule_set") {
        for (const tag of lines(rule.values)) retainedTags.add(tag);
      }
      if (rule.nativeRule) collectRuleSetTagsFromObj(rule.nativeRule);
      collectCustomRuleSetTags(rule);
    }
    c.nativeBase.route.rule_set = c.nativeBase.route.rule_set.filter(
      (source) => !disabledRuleSources.has(source.tag) || retainedTags.has(source.tag),
    );
  }
  return c;
}

export function nodeSubscriptionIds(node) {
  if (Array.isArray(node?._subIds) && node._subIds.length) return node._subIds;
  return node?._subId ? [node._subId] : [];
}

export function stripNodeMeta(node) {
  if (!node || typeof node !== "object") return node;
  const { _subId, _subIds, _singboxEndpoint, ...rest } = node;
  return rest;
}

export function isManualNode(node) {
  const ids = nodeSubscriptionIds(node);
  return !ids.length || ids.includes(SUBSCRIPTION_MANUAL_ID);
}

export function groupIncludedSubscriptions(g) {
  if (Array.isArray(g?.includeSubscriptions)) return g.includeSubscriptions;
  return g?.includeNodes ? [SUBSCRIPTION_ALL_ID] : [];
}

export function onlyManualNodes(nodes) {
  return (nodes || []).filter(isManualNode);
}

export function withoutRemoteNodes(nodes, remoteSubscriptions) {
  if (!remoteSubscriptions.length) return nodes;
  const remoteIds = new Set(remoteSubscriptions.map(({ id }) => id));
  return nodes.filter((node) => {
    const ids = nodeSubscriptionIds(node);
    return ids.includes(SUBSCRIPTION_MANUAL_ID) || ids.every((id) => !remoteIds.has(id));
  });
}
