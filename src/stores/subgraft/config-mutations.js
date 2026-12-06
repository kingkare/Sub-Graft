import { resolveLocale, tx } from "../../shared/i18n.js";
import { isObjectConfig } from "../../shared/section-meta.js";
import {
  SINGBOX_GROUP_TYPES,
  SUBSCRIPTION_ALL_ID,
  clone,
  defaultClient,
  entryStateKey,
  newClashListener,
  newRule,
  newSingboxInbound,
  newXrayExtraInbound,
  reorder,
  supportsOptionalSubscriptionNodes,
  supportsRemoteSubscriptions,
  uid,
} from "../../shared/model.js";
import { newConfigFragment } from "../../utils/format-label.js";
import { setPath, uniqueLabel } from "../../utils/object-path.js";
import { saveNavState } from "./state.js";

export function createConfigMutations({
  state,
  cfg,
  locale,
  t,
  save,
  saveTyping,
  toast,
  openRulePicker,
  syncSubscriptionNodes,
}) {
  const currentLocale = () => locale?.value ?? resolveLocale(state?.project?.preferences?.locale);
  const tr = (zh, en) => (t ? t(zh, en) : tx(zh, en, currentLocale()));
  const entryKey = (kind, id) => state.project.client + ":" + kind + ":" + id;
  const collapseCleanupTimers = new Set();

  function deferExpandedDelete(key) {
    if (!state.expandedEntries.has(key)) return;
    const timer = setTimeout(() => {
      collapseCleanupTimers.delete(timer);
      state.expandedEntries.delete(key);
    }, 250);
    collapseCleanupTimers.add(timer);
  }

  function shiftAddPositionAfterDelete(zone, deletedIndex) {
    if (deletedIndex < 0) return;
    const mapKey = state.project.client + ":" + zone;
    const stored = state.addRowPositions.get(mapKey);
    if (stored !== undefined && stored > deletedIndex) {
      state.addRowPositions.set(mapKey, stored - 1);
    }
  }

  function isExpanded(key) {
    return state.expandedEntries.has(key);
  }

  function setExpanded(key, open) {
    if (open) state.expandedEntries.add(key);
    else state.expandedEntries.delete(key);
  }

  function currentTab(group, fallback) {
    return state.workspaceTabs.get(entryKey("tabs", group)) ?? fallback;
  }

  function setTab(group, tab) {
    const key = entryKey("tabs", group);
    if (state.workspaceTabs.get(key) === tab) return;
    state.workspaceTabs.set(key, tab);
    state.tabVersion++;
    saveNavState(state);
  }

  function addPosition(zone, count, fallback = count) {
    const stored = state.addRowPositions.get(state.project.client + ":" + zone);
    return Math.max(0, Math.min(count, stored ?? fallback));
  }

  function setAddPosition(zone, pos) {
    const next = Math.max(0, Math.floor(Number(pos) || 0));
    state.addRowPositions.set(state.project.client + ":" + zone, next);
  }

  function policies({ excludeReject = false } = {}) {
    const c = cfg.value;
    let list;
    if (state.project.client === "xray") {
      list = [
        ...new Set([
          "PROXY",
          ...(c.balancers || []).map((b) => b.tag).filter(Boolean),
          ...(c.nodes || []).map((n) => n.tag).filter(Boolean),
          "DIRECT",
          "REJECT",
          ...(c.inbound?.dnsInbound || c.inbound?.tun ? ["dns-out"] : []),
        ]),
      ];
    } else {
      list = [
        ...new Set([
          ...c.groups.map((g) => g.name).filter(Boolean),
          ...(!isObjectConfig(state.project.client) ? ["PROXY"] : []),
          "DIRECT",
          "REJECT",
        ]),
      ];
    }
    return excludeReject ? list.filter((x) => x !== "REJECT") : list;
  }

  function toggleEntryEnabled(kind, item, index, checked) {
    const next = Boolean(checked);
    if (next && item && typeof item === "object" && "enabled" in item) {
      delete item.enabled;
    }
    const key = entryStateKey(kind, item, index);
    if (next) {
      if (cfg.value.entryEnabled && Object.hasOwn(cfg.value.entryEnabled, key)) {
        delete cfg.value.entryEnabled[key];
      }
    } else {
      (cfg.value.entryEnabled ??= {})[key] = false;
    }
    save({ markCustom: true });
  }

  function toggleItemEnabled(kind, item, index, checked) {
    const next = Boolean(checked);
    item.enabled = next;
    const key = entryStateKey(kind, item, index);
    if (next && cfg.value.entryEnabled && Object.hasOwn(cfg.value.entryEnabled, key)) {
      delete cfg.value.entryEnabled[key];
    }
    save({ markCustom: true });
  }

  function addRuleAt(index, type = "domain_suffix", values = "", name = "") {
    const rule = {
      ...newRule(),
      ...newConfigFragment(values, name),
      type,
    };
    const pos = Math.max(0, Math.min(index, cfg.value.rules.length));
    cfg.value.rules.splice(pos, 0, rule);
    state.expandedEntries.add(entryKey("rules", rule.id));
    save({ markCustom: true });
    if (type === "ruleset") openRulePicker(rule.id);
    return rule;
  }

  function deleteRule(id) {
    const idx = cfg.value.rules.findIndex((r) => r.id === id);
    deferExpandedDelete(entryKey("rules", id));
    cfg.value.rules = cfg.value.rules.filter((r) => r.id !== id);
    shiftAddPositionAfterDelete("rules", idx);
    save({ markCustom: true });
  }

  function addNativeExtension(key, values = "", name = "", index, remote = false) {
    const list = (cfg.value.nativeExtensionEntries[key] ??= []);
    const entry = newConfigFragment(values, name);
    if (remote) entry.remote = true;
    const pos =
      index === undefined
        ? list.length
        : Math.max(0, Math.min(list.length, index));
    list.splice(pos, 0, entry);
    state.expandedEntries.add(entryKey("extensions:" + key, entry.id));
    save({ markCustom: true });
    return entry;
  }

  function deleteNativeExtension(key, id) {
    const list = cfg.value.nativeExtensionEntries[key] || [];
    const idx = list.findIndex((item) => item.id === id);
    cfg.value.nativeExtensionEntries[key] = list.filter((item) => item.id !== id);
    deferExpandedDelete(entryKey("extensions:" + key, id));
    shiftAddPositionAfterDelete("extensions:" + key, idx);
    save({ markCustom: true });
  }

  function addGroup(index = 0, type, customText = "") {
    const base = clone(
      defaultClient(state.project.client).groups[0] || {
        name: "PROXY",
        type: "select",
        includeSubscriptions: [SUBSCRIPTION_ALL_ID],
        filter: "",
        excludeFilter: "",
        members: ["DIRECT"],
        url: "https://www.gstatic.com/generate_204",
        interval: 300,
      },
    );
    const resolvedType = type || base.type || "select";
    const isGroupType =
      state.project.client !== "singbox" || SINGBOX_GROUP_TYPES.has(resolvedType);
    const defaultName =
      resolvedType === "direct"
        ? "DIRECT-OUT"
        : resolvedType === "custom"
          ? tr("自定义出站", "Custom Outbound")
          : isGroupType
            ? tr("策略组 ", "Policy Group ") + (cfg.value.groups.length + 1)
            : resolvedType + "-" + (cfg.value.groups.length + 1);
    const group = {
      ...base,
      id: uid(),
      type: resolvedType,
      name: uniqueLabel(
        (cfg.value.groups || []).map((g) => g.name),
        defaultName,
      ),
      ...(isGroupType
        ? {
            includeSubscriptions: Array.isArray(base.includeSubscriptions)
              ? base.includeSubscriptions
              : [SUBSCRIPTION_ALL_ID],
            filter: "",
            excludeFilter: "",
          }
        : {
            includeSubscriptions: [],
            filter: "",
            excludeFilter: "",
            members: [],
            ...(resolvedType === "hysteria2" ? { tlsEnabled: true } : {}),
            values: resolvedType === "custom" ? customText : "",
          }),
    };
    const pos = Math.max(0, Math.min(index, cfg.value.groups.length));
    cfg.value.groups.splice(pos, 0, group);
    state.expandedEntries.add(entryKey("groups", group.id));
    save({ markCustom: true });
    return group;
  }

  function deleteGroup(index) {
    const removed = cfg.value.groups[index];
    if (removed)
      deferExpandedDelete(entryKey("groups", removed.id ?? index));
    cfg.value.groups.splice(index, 1);
    shiftAddPositionAfterDelete("groups", index);
    save({ markCustom: true });
  }

  function addBalancer(index = 0) {
    cfg.value.balancers ??= [];
    const balancer = {
      id: uid(),
      tag: uniqueLabel(
        cfg.value.balancers.map((b) => b.tag),
        "balancer",
      ),
      selector: "",
      includeSubscriptions: [],
      filter: "",
      excludeFilter: "",
      strategy: "random",
      fallbackTag: "",
    };
    const pos = Math.max(0, Math.min(index, cfg.value.balancers.length));
    cfg.value.balancers.splice(pos, 0, balancer);
    state.expandedEntries.add(entryKey("balancers", balancer.id));
    save({ markCustom: true });
  }

  function deleteBalancer(index) {
    const removed = cfg.value.balancers?.[index];
    if (removed)
      deferExpandedDelete(entryKey("balancers", removed.id ?? index));
    cfg.value.balancers?.splice(index, 1);
    shiftAddPositionAfterDelete("balancers", index);
    save({ markCustom: true });
  }

  function addDnsServer(index = 0) {
    const server =
      state.project.client === "xray"
        ? {
            ...clone(defaultClient("xray").dns.servers[0]),
            id: uid(),
            address: "1.1.1.1",
          }
        : {
            ...clone(defaultClient("singbox").dns.servers[0]),
            id: uid(),
            tag: uniqueLabel(
              cfg.value.dns.servers.map((s) => s.tag),
              "dns",
            ),
          };
    const pos = Math.max(0, Math.min(index, cfg.value.dns.servers.length));
    cfg.value.dns.servers.splice(pos, 0, server);
    state.expandedEntries.add(entryKey("dns.servers", server.id));
    save({ markCustom: true });
  }

  function deleteDnsServer(index) {
    const removed = cfg.value.dns.servers[index];
    if (removed)
      deferExpandedDelete(
        entryKey("dns.servers", removed.id ?? index),
      );
    cfg.value.dns.servers.splice(index, 1);
    shiftAddPositionAfterDelete("dns.servers", index);
    save({ markCustom: true });
  }

  function addDnsRule(index = 0, customText = null) {
    const rule =
      customText !== null
        ? {
            ...newConfigFragment(customText, ""),
            type: "custom",
            action: "",
            server: cfg.value.dns.final,
          }
        : {
            id: uid(),
            type: "domain_suffix",
            values: "",
            action: "",
            server: cfg.value.dns.final,
          };
    const pos = Math.max(0, Math.min(index, cfg.value.dns.rules.length));
    cfg.value.dns.rules.splice(pos, 0, rule);
    state.expandedEntries.add(entryKey("dns.rules", rule.id));
    save({ markCustom: true });
  }

  function deleteDnsRule(index) {
    const removed = cfg.value.dns.rules[index];
    if (removed)
      deferExpandedDelete(entryKey("dns.rules", removed.id));
    cfg.value.dns.rules.splice(index, 1);
    shiftAddPositionAfterDelete("dns.rules", index);
    save({ markCustom: true });
  }

  function addDnsPolicy(index = 0) {
    const policy = { id: uid(), domains: "", servers: "223.5.5.5" };
    const pos = Math.max(0, Math.min(index, cfg.value.dns.policies.length));
    cfg.value.dns.policies.splice(pos, 0, policy);
    state.expandedEntries.add(entryKey("dns.policies", policy.id));
    save({ markCustom: true });
  }

  function deleteDnsPolicy(index) {
    const removed = cfg.value.dns.policies[index];
    if (removed)
      deferExpandedDelete(entryKey("dns.policies", removed.id));
    cfg.value.dns.policies.splice(index, 1);
    shiftAddPositionAfterDelete("dns.policies", index);
    save({ markCustom: true });
  }

  function dnsTextServerValues(path) {
    const value = path.split(".").reduce((node, part) => node?.[part], cfg.value);
    return String(value || "")
      .split(/[\r\n,]+/)
      .map((item) => item.trim())
      .filter(Boolean);
  }

  function setDnsTextServerValues(path, values) {
    const separator = ["loon", "shadowrocket"].includes(state.project.client)
      ? ", "
      : "\n";
    setPath(cfg.value, path, values.filter(Boolean).join(separator));
  }

  function addInboundItem(listKey, type, index, customText = "") {
    cfg.value[listKey] ??= [];
    const list = cfg.value[listKey];
    const insertAt = Math.max(0, Math.min(list.length, index ?? list.length));
    let item;
    if (listKey === "inbounds") {
      item = newSingboxInbound(type, list.length + 1);
      if (type === "custom") item.values = customText;
      else item.tag = uniqueLabel(list.map((x) => x.tag), item.tag);
    } else if (listKey === "listeners") {
      item = newClashListener(type, list.length + 1);
      if (type === "custom") item.values = customText;
      else item.name = uniqueLabel(list.map((x) => x.name), item.name);
    } else {
      item = newXrayExtraInbound(type, list.length + 1);
      if (type === "custom") item.values = customText;
      else {
        const existingTags = [
          cfg.value.inbound?.socksTag || "socks-in",
          cfg.value.inbound?.httpTag || "http-in",
          cfg.value.inbound?.tunTag || "tun-in",
          cfg.value.inbound?.dnsTag || "dns-in",
          ...list.map((x) => x.tag),
        ];
        item.tag = uniqueLabel(existingTags, item.tag);
      }
    }
    list.splice(insertAt, 0, item);
    state.expandedEntries.add(entryKey(listKey, item.id));
    save({ markCustom: true });
    return item;
  }

  function deleteInboundItem(listKey, index) {
    const removed = cfg.value[listKey]?.[index];
    if (removed)
      deferExpandedDelete(entryKey(listKey, removed.id ?? index));
    cfg.value[listKey]?.splice(index, 1);
    shiftAddPositionAfterDelete(listKey, index);
    save({ markCustom: true });
  }

  function generatePanelToken() {
    cfg.value.panel.secret = Array.from(
      crypto.getRandomValues(new Uint8Array(24)),
      (x) => x.toString(16).padStart(2, "0"),
    ).join("");
    save({ markCustom: true });
    toast(tr("已生成随机 Token，仅保留在当前会话。", "Random token generated (kept in this session only)."));
  }

  function mitmHostValues() {
    return String(cfg.value.mitm?.hostname || "")
      .split(/[\r\n,]+/)
      .map((v) => v.trim())
      .filter(Boolean);
  }

  function commitReorder(zone) {
    if (zone === "subscriptions") {
      syncSubscriptionNodes();
      save({ immediatePersist: true });
      return;
    }
    if (zone === "inbound.entries") {
      save({ immediatePersist: true });
      return;
    }
    save({ markCustom: true, immediatePersist: true });
  }

  function reorderZone(zone, from, to, { commit = true } = {}) {
    if (from === to) return;
    if (zone === "subscriptions") {
      reorder(state.project.subscriptions, from, to);
      if (commit) commitReorder(zone);
      return;
    }
    if (zone === "rules") {
      reorder(cfg.value.rules, from, to);
      if (commit) commitReorder(zone);
      return;
    }
    if (zone === "rule-picker" && state.activeRuleId) {
      const urls = [...state.selectedFiles];
      reorder(urls, from, to);
      state.selectedFiles = new Set(urls);
      return;
    }
    if (zone.startsWith("rule-sources:")) {
      const id = zone.slice("rule-sources:".length);
      const rule = cfg.value.rules.find((item) => String(item.id) === id);
      if (rule) {
        reorder(rule.sources, from, to);
        if (commit) commitReorder(zone);
      }
      return;
    }
    if (
      ["groups", "balancers", "inbounds", "listeners", "extraInbounds"].includes(
        zone,
      )
    ) {
      reorder(cfg.value[zone], from, to);
      if (commit) commitReorder(zone);
      return;
    }
    if (zone === "inbound.entries") {
      const order = state.project.uiOrder[state.project.client]?.inboundEntries;
      if (order) reorder(order, from, to);
      if (commit) commitReorder(zone);
      return;
    }
    if (zone.startsWith("group-members:")) {
      const groupId = zone.slice("group-members:".length);
      const group = (cfg.value.groups || []).find(
        (g, idx) => String(g.id ?? idx) === groupId,
      );
      if (group && Array.isArray(group.members)) {
        reorder(group.members, from, to);
        if (commit) commitReorder(zone);
      }
      return;
    }
    if (zone.startsWith("group-subscriptions:")) {
      const groupId = zone.slice("group-subscriptions:".length);
      const group =
        (cfg.value.groups || []).find(
          (g, idx) => String(g.id ?? idx) === groupId,
        ) ||
        (cfg.value.balancers || []).find(
          (b, idx) => String(b.id ?? idx) === groupId,
        );
      if (group && Array.isArray(group.includeSubscriptions)) {
        reorder(group.includeSubscriptions, from, to);
        if (commit) commitReorder(zone);
      }
      return;
    }
    if (zone.startsWith("extensions:")) {
      const key = zone.slice("extensions:".length);
      reorder(cfg.value.nativeExtensionEntries[key], from, to);
      if (commit) commitReorder(zone);
      return;
    }
    if (zone === "mitm.hostnames") {
      const hosts = mitmHostValues();
      reorder(hosts, from, to);
      cfg.value.mitm.hostname = hosts.join("\n");
      if (commit) commitReorder(zone);
      return;
    }
    if (zone.startsWith("dns.textServers:")) {
      const path = zone.slice("dns.textServers:".length);
      const values = dnsTextServerValues(path);
      reorder(values, from, to);
      setDnsTextServerValues(path, values);
      if (commit) commitReorder(zone);
      return;
    }
    if (zone.startsWith("dns.")) {
      const sub = zone.slice(4);
      if (Array.isArray(cfg.value.dns?.[sub])) {
        reorder(cfg.value.dns[sub], from, to);
        if (commit) commitReorder(zone);
      }
    }
  }

  function setInlineNodes(enabled) {
    if (!supportsRemoteSubscriptions(state.project.client)) return;
    const next = Boolean(enabled);
    if (Boolean(cfg.value.inlineNodes) === next) return;
    if (next) cfg.value.inlineNodes = true;
    else delete cfg.value.inlineNodes;
    state.previewEdited = false;
    save({ immediatePersist: true });
  }

  function setExcludeSubscriptionNodes(enabled) {
    if (!supportsOptionalSubscriptionNodes(state.project.client)) return;
    const next = Boolean(enabled);
    if (cfg.value.excludeSubscriptionNodes === next) return;
    cfg.value.excludeSubscriptionNodes = next;
    state.previewEdited = false;
    save({ immediatePersist: true });
  }

  function setRemoteProviderOption(subId, field, value, { typing = false } = {}) {
    if (!supportsRemoteSubscriptions(state.project.client)) return;
    if (
      !subId ||
      subId === "__proto__" ||
      subId === "prototype" ||
      subId === "constructor" ||
      !field ||
      field === "__proto__" ||
      field === "prototype" ||
      field === "constructor"
    ) {
      return;
    }
    const isDefaultTrueBool =
      field === "enabled" || field === "healthCheckEnable" || field === "healthCheckLazy";
    const shouldOmit = isDefaultTrueBool
      ? value !== false
      : value === "" || value === null || value === undefined;
    const map = (cfg.value.remoteProviders ??= {});
    const entry = (map[subId] ??= {});
    if (shouldOmit) {
      delete entry[field];
      if (!Object.keys(entry).length) delete map[subId];
      if (!Object.keys(map).length) delete cfg.value.remoteProviders;
    } else {
      entry[field] = value;
    }
    if (typing && saveTyping) {
      saveTyping(`rp:${subId}:${field}`, { markCustom: true });
    } else {
      save({ markCustom: true });
    }
  }

  function resetRemoteProvider(subId) {
    if (!supportsRemoteSubscriptions(state.project.client)) return;
    const map = cfg.value.remoteProviders;
    if (!map || !Object.hasOwn(map, subId)) return;
    delete map[subId];
    if (!Object.keys(map).length) delete cfg.value.remoteProviders;
    save({ markCustom: true });
  }

  function dispose() {
    for (const timer of collapseCleanupTimers) clearTimeout(timer);
    collapseCleanupTimers.clear();
  }

  return {
    entryKey,
    isExpanded,
    setExpanded,
    currentTab,
    setTab,
    addPosition,
    setAddPosition,
    policies,
    toggleEntryEnabled,
    toggleItemEnabled,
    addRuleAt,
    deleteRule,
    addNativeExtension,
    deleteNativeExtension,
    addGroup,
    deleteGroup,
    addBalancer,
    deleteBalancer,
    addDnsServer,
    deleteDnsServer,
    addDnsRule,
    deleteDnsRule,
    addDnsPolicy,
    deleteDnsPolicy,
    dnsTextServerValues,
    setDnsTextServerValues,
    addInboundItem,
    deleteInboundItem,
    generatePanelToken,
    mitmHostValues,
    setInlineNodes,
    setExcludeSubscriptionNodes,
    setRemoteProviderOption,
    resetRemoteProvider,
    reorderZone,
    dispose,
  };
}
