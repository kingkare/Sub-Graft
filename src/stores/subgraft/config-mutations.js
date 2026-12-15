import { markRaw, toRaw } from "vue";
import { resolveLocale, tx } from "../../shared/i18n.js";
import { isObjectConfig, isRemoteFragment } from "../../shared/section-meta.js";
import {
  CLIENTS,
  CLASH_DNS_POLICY_FIELDS,
  SINGBOX_GROUP_TYPES,
  SUBSCRIPTION_ALL_ID,
  SUBSCRIPTION_MANUAL_ID,
  buildRuleSourceFromUrl,
  clone,
  configuredRuleSources,
  defaultClient,
  entryStateKey,
  extractUrlExtension,
  fileTag,
  isSingboxClient,
  lines,
  newClashListener,
  newRule,
  newSingboxInbound,
  newXrayExtraInbound,
  nodeSubscriptionIds,
  reorder,
  splitLines,
  supportsOptionalSubscriptionNodes,
  supportsRemoteSubscriptions,
  uid,
} from "../../shared/model.js";
import { clashNodeNameMode } from "../../shared/model/clash-node-names.js";
import { newConfigFragment } from "../../utils/format-label.js";
import { setPath, uniqueLabel } from "../../utils/object-path.js";
import { newXrayProxyNode } from "../../utils/xray-node.js";
import { saveNavState } from "./state.js";
import { subscriptionNodes } from "./subscriptions.js";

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
  clearClientManualText,
  rememberSubCache,
}) {
  const currentLocale = () => locale?.value ?? resolveLocale(state?.project?.preferences?.locale);
  const tr = (zh, en) => (t ? t(zh, en) : tx(zh, en, currentLocale()));
  const entryKey = (kind, id) => state.project.client + ":" + kind + ":" + id;
  const collapseCleanupTimers = new Set();
  const nodeUiKeys = new WeakMap();
  let nextNodeUiSeq = 1;

  function nodeUiKey(node) {
    const raw = toRaw(node);
    if (!raw || typeof raw !== "object") return String(node);
    let id = nodeUiKeys.get(raw);
    if (!id) {
      id = `xnode-${nextNodeUiSeq++}`;
      nodeUiKeys.set(raw, id);
    }
    return id;
  }

  function transferNodeUiKey(prevNode, nextNode) {
    const rawPrev = toRaw(prevNode);
    const rawNext = toRaw(nextNode);
    if (!rawNext || typeof rawNext !== "object") return "";
    const existing = rawPrev && typeof rawPrev === "object" ? nodeUiKeys.get(rawPrev) : undefined;
    const id = existing || `xnode-${nextNodeUiSeq++}`;
    nodeUiKeys.set(rawNext, id);
    return id;
  }

  function stripMetaJson(node) {
    const raw = toRaw(node);
    if (!raw || typeof raw !== "object") return "";
    const { _subId: _ignoredId, _subIds: _ignoredIds, ...clean } = raw;
    return JSON.stringify(clean);
  }

  function syncXrayNodeOrder() {
    const order = (cfg.value.nodes || [])
      .map((n) => String(toRaw(n)?.tag || "").trim())
      .filter(Boolean);
    if (order.length) cfg.value.nodeOrder = order;
    else delete cfg.value.nodeOrder;
  }

  function syncSubscriptionXrayNode(prevNode, nextNode) {
    const rawPrev = toRaw(prevNode);
    const ids = nodeSubscriptionIds(rawPrev).filter((id) => id !== SUBSCRIPTION_MANUAL_ID);
    if (!ids.length) return;
    const prevFp = stripMetaJson(rawPrev);
    const prevTag = String(rawPrev?.tag ?? "");
    const rawNext = nextNode ? toRaw(nextNode) : null;
    const cleanNext = rawNext
      ? (() => {
          const { _subId: _ignoredId, _subIds: _ignoredIds, ...rest } = rawNext;
          return rest;
        })()
      : null;

    for (const subId of ids) {
      const sub = (state.project.subscriptions || []).find((s) => s.id === subId);
      if (!sub) continue;
      const currentList = toRaw(subscriptionNodes(sub, "xray"));
      if (!Array.isArray(currentList) || !currentList.length) continue;
      let matchIdx = currentList.findIndex(
        (item) => toRaw(item) === rawPrev || stripMetaJson(item) === prevFp,
      );
      if (matchIdx < 0 && prevTag) {
        matchIdx = currentList.findIndex((item) => String(toRaw(item)?.tag ?? "") === prevTag);
      }
      if (matchIdx < 0) continue;
      if (sub.url && sub.liveNodesByClient?.xray) {
        rememberSubCache?.(sub);
      }
      const nextList = currentList.slice();
      if (cleanNext) {
        nextList[matchIdx] = markRaw({ ...cleanNext, _subIds: [sub.id] });
      } else {
        nextList.splice(matchIdx, 1);
      }
      if (sub.liveNodesByClient && Object.hasOwn(sub.liveNodesByClient, "xray")) {
        delete sub.liveNodesByClient.xray;
        if (!Object.keys(sub.liveNodesByClient).length) delete sub.liveNodesByClient;
      }
      (sub.nodesByClient ??= {}).xray = markRaw(nextList);
      (sub.nodeCounts ??= {}).xray = nextList.length;
    }
  }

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
    save({ markCustom: true });
    return entry;
  }

  function addFilteredNativeExtension(key, remote, filteredIndex, values = "", name = "") {
    const list = (cfg.value.nativeExtensionEntries[key] ??= []);
    const isRemote = Boolean(remote);
    const matchingIndices = [];
    for (let i = 0; i < list.length; i++) {
      if (isRemoteFragment(list[i], key) === isRemote) matchingIndices.push(i);
    }
    let insertAt;
    if (filteredIndex === undefined || filteredIndex >= matchingIndices.length) {
      insertAt = matchingIndices.length
        ? matchingIndices[matchingIndices.length - 1] + 1
        : list.length;
    } else {
      const clamped = Math.max(0, filteredIndex);
      insertAt = matchingIndices[clamped] ?? list.length;
    }
    return addNativeExtension(key, values, name, insertAt, isRemote);
  }

  function deleteNativeExtension(key, id, { filteredZone, filteredIndex } = {}) {
    const list = cfg.value.nativeExtensionEntries[key] || [];
    const idx = list.findIndex((item) => item.id === id);
    cfg.value.nativeExtensionEntries[key] = list.filter((item) => item.id !== id);
    deferExpandedDelete(entryKey("extensions:" + key, id));
    shiftAddPositionAfterDelete("extensions:" + key, idx);
    if (filteredZone && Number.isInteger(filteredIndex) && filteredIndex >= 0) {
      shiftAddPositionAfterDelete(filteredZone, filteredIndex);
    }
    save({ markCustom: true });
  }

  function ensureRuleSources() {
    if (!Array.isArray(cfg.value.ruleSources)) {
      cfg.value.ruleSources = configuredRuleSources(cfg.value).map((item) => ({
        ...clone(item),
        id: String(item.id || item.tag || item.url || uid()),
        tag: item.tag || fileTag(item),
      }));
    }
    return cfg.value.ruleSources;
  }

  function ensureRuleSourcesInclude(files = []) {
    if (!Array.isArray(cfg.value.ruleSources) || !Array.isArray(files) || !files.length) return;
    const list = cfg.value.ruleSources;
    for (const file of files) {
      if (!file || typeof file !== "object") continue;
      const url = String(file.url || "").trim();
      const tag = String(file.tag || file.name || (url ? fileTag(file) : "")).trim();
      if (!tag && !url) continue;
      const exists = list.some(
        (item) => (tag && (item.tag || fileTag(item)) === tag) || (url && item.url === url),
      );
      if (!exists) {
        list.push({
          ...clone(file),
          id: String(file.id || uid()),
          tag: tag || fileTag(file),
          name: file.name || tag || fileTag(file),
          ext: file.ext !== undefined && file.ext !== null ? String(file.ext) : extractUrlExtension(url),
        });
      }
    }
  }

  function addRuleSource(index = 0, overrides = {}) {
    const list = ensureRuleSources();
    const existingTags = list.map((s) => s.tag || fileTag(s)).filter(Boolean);
    const client = state.project.client;
    let entry;
    if (String(overrides.url || "").trim()) {
      const built = buildRuleSourceFromUrl(overrides.url, client, overrides);
      const tag = uniqueLabel(existingTags, built.tag || "custom-ruleset");
      entry = {
        ...built,
        id: uid(),
        tag,
        name: overrides.name || tag,
      };
    } else {
      const tag = uniqueLabel(existingTags, overrides.tag || "custom-ruleset");
      entry = {
        id: uid(),
        tag,
        name: overrides.name || tag,
        path: tag,
        ext: "",
        url: "",
        ...(client === "clash" ? { behavior: overrides.behavior || "classical" } : {}),
        ...(overrides.format ? { format: overrides.format } : {}),
      };
    }
    const pos = Math.max(0, Math.min(index, list.length));
    list.splice(pos, 0, entry);
    save({ markCustom: true });
    return entry;
  }

  function addRuleSourcesFromPicker(files = []) {
    const client = state.project.client;
    if (client === "clash" || isSingboxClient(client)) {
      const list = ensureRuleSources();
      let pos = addPosition("ruleSources", list.length, list.length);
      let added = 0;
      for (const file of files) {
        const url = String(file.url || "").trim();
        if (!url) continue;
        if (list.some((item) => item.url === url)) continue;
        const existingTags = list.map((s) => s.tag || fileTag(s)).filter(Boolean);
        const baseTag = String(file.tag || file.name || fileTag(file)).trim();
        const tag = uniqueLabel(existingTags, baseTag);
        const entry = {
          ...clone(file),
          id: uid(),
          tag,
          name: file.name || tag,
          ext: file.ext !== undefined && file.ext !== null ? String(file.ext) : extractUrlExtension(url),
        };
        list.splice(pos, 0, entry);
        pos++;
        added++;
      }
      if (added) {
        setAddPosition("ruleSources", pos);
        save({ markCustom: true });
      }
      return added;
    }
    // iOS clients: create one ruleset rule per selected file at online-rules add position
    const rulesetCount = (cfg.value.rules || []).filter((r) => r.type === "ruleset").length;
    let pos = addPosition("online-rules", rulesetCount, rulesetCount);
    let added = 0;
    for (const file of files) {
      const url = String(file.url || "").trim();
      if (!url) continue;
      const tag = CLIENTS[client]?.ruleSetNames
        ? String(file.tag || file.name || fileTag(file)).trim()
        : String(file.tag || file.name || "").trim();
      const source = {
        ...clone(file),
        ext: file.ext !== undefined && file.ext !== null ? String(file.ext) : extractUrlExtension(url),
        ...(CLIENTS[client]?.ruleSetNames ? { tag } : {}),
      };
      addOnlineRule(pos, {
        name: tag || file.name || "",
        source,
        policy: cfg.value.final || "PROXY",
        skipSave: true,
      });
      pos++;
      added++;
    }
    if (added) {
      setAddPosition("online-rules", pos);
      save({ markCustom: true });
    }
    return added;
  }

  function replaceClashRuleSetTags(rawText, prevTag, nextTag) {
    if (typeof rawText !== "string" || !rawText.includes("rule-set:")) return rawText;
    const out = [];
    for (const item of splitLines(rawText)) {
      if (!item.startsWith("rule-set:")) {
        out.push(item);
        continue;
      }
      const tags = item
        .slice("rule-set:".length)
        .split(",")
        .map((tag) => tag.replace(/^rule-set:/, "").trim())
        .filter(Boolean)
        .map((tag) => (tag === prevTag ? nextTag : tag))
        .filter(Boolean);
      if (tags.length) out.push("rule-set:" + [...new Set(tags)].join(","));
    }
    return out.join("\n");
  }

  function updateRuleSource(id, patch = {}, { typingGroup } = {}) {
    const list = ensureRuleSources();
    const idx = list.findIndex((item) => item.id === id || item.tag === id);
    if (idx < 0) return null;
    const item = list[idx];
    const prevTag = item.tag || fileTag(item);
    const prevUrl = String(item.url || "").trim();
    const next = { ...item };

    if (patch.tag !== undefined) {
      const cleanTag = String(patch.tag).trim();
      next.tag = cleanTag;
      if (!next.name || next.name === prevTag) next.name = cleanTag;
    }
    if (patch.url !== undefined) {
      const cleanUrl = String(patch.url).trim();
      next.url = cleanUrl;
      if (patch.ext === undefined) {
        next.ext = extractUrlExtension(cleanUrl);
      }
      try {
        const pathname = new URL(cleanUrl).pathname.replace(/^\/+/, "");
        if (pathname) next.path = pathname;
      } catch {
        if (cleanUrl) next.path = cleanUrl;
      }
    }
    if (patch.ext !== undefined) next.ext = String(patch.ext).trim();
    if (patch.name !== undefined) next.name = String(patch.name).trim();
    for (const key of [
      "behavior",
      "format",
      "interval",
      "proxy",
      "cachePath",
      "updateInterval",
      "downloadDetour",
    ]) {
      if (patch[key] !== undefined) {
        const val = typeof patch[key] === "string" ? patch[key].trim() : patch[key];
        if (val === "" || val === null || val === undefined) delete next[key];
        else next[key] = val;
      }
    }

    const nextTag = next.tag || fileTag(next);
    list.splice(idx, 1, next);

    const matchesSource = (src) =>
      src &&
      typeof src === "object" &&
      ((prevTag && (src.tag || fileTag(src)) === prevTag) ||
        (prevUrl && String(src.url || "").trim() === prevUrl));

    // Propagate updates to rules[].sources
    for (const rule of cfg.value.rules || []) {
      if (rule.type !== "ruleset" || !Array.isArray(rule.sources)) continue;
      let touched = false;
      for (let i = 0; i < rule.sources.length; i++) {
        if (matchesSource(rule.sources[i])) {
          const { id: _ignoredId, enabled: _ignoredEnabled, ...rest } = next;
          rule.sources[i] = { ...rule.sources[i], ...rest, tag: nextTag };
          touched = true;
        }
      }
      if (touched && isSingboxClient(state.project.client) && prevTag !== nextTag) {
        rule.values = rule.sources.map((s) => s.tag || fileTag(s)).join("\n");
      }
    }

    // Propagate updates to nativeBase
    if (Array.isArray(cfg.value.nativeBase?.ruleProviders)) {
      for (let i = 0; i < cfg.value.nativeBase.ruleProviders.length; i++) {
        if (matchesSource(cfg.value.nativeBase.ruleProviders[i])) {
          const { id: _ignoredId, enabled: _ignoredEnabled, ...rest } = next;
          cfg.value.nativeBase.ruleProviders[i] = {
            ...cfg.value.nativeBase.ruleProviders[i],
            ...rest,
            tag: nextTag,
          };
        }
      }
    }
    if (Array.isArray(cfg.value.nativeBase?.route?.rule_set)) {
      for (let i = 0; i < cfg.value.nativeBase.route.rule_set.length; i++) {
        const rs = cfg.value.nativeBase.route.rule_set[i];
        if (matchesSource(rs)) {
          cfg.value.nativeBase.route.rule_set[i] = {
            ...rs,
            tag: nextTag,
            url: next.url,
            ...(next.format ? { format: next.format } : {}),
            ...(next.updateInterval ? { update_interval: next.updateInterval } : {}),
          };
        }
      }
    }

    // Propagate tag rename to DNS references
    if (prevTag && nextTag && prevTag !== nextTag) {
      if (state.project.client === "clash") {
        if (typeof cfg.value.dns?.fakeFilter === "string") {
          cfg.value.dns.fakeFilter = replaceClashRuleSetTags(
            cfg.value.dns.fakeFilter,
            prevTag,
            nextTag,
          );
        }
        for (const [key] of CLASH_DNS_POLICY_FIELDS) {
          for (const pol of cfg.value.dns?.[key] || []) {
            if (typeof pol.domains === "string") {
              pol.domains = replaceClashRuleSetTags(pol.domains, prevTag, nextTag);
            }
          }
        }
      } else if (isSingboxClient(state.project.client)) {
        for (const rule of cfg.value.dns?.rules || []) {
          if (rule.type === "rule_set" && typeof rule.values === "string") {
            const tags = lines(rule.values).map((tag) => (tag === prevTag ? nextTag : tag));
            rule.values = [...new Set(tags)].join("\n");
          }
        }
      }
    }

    if (typingGroup && saveTyping) {
      saveTyping(typingGroup, { markCustom: true });
    } else {
      save({ markCustom: true });
    }
    return next;
  }

  function toggleRuleSource(id, checked) {
    const list = ensureRuleSources();
    const idx = list.findIndex((item) => item.id === id || item.tag === id);
    if (idx < 0) return;
    toggleItemEnabled("ruleSources", list[idx], idx, checked);
  }

  function deleteRuleSource(id) {
    const list = ensureRuleSources();
    const idx = list.findIndex((item) => item.id === id || item.tag === id);
    if (idx < 0) return;
    const removed = list[idx];
    const prevTag = removed.tag || fileTag(removed);
    const prevUrl = String(removed.url || "").trim();
    const stateKey = entryStateKey("ruleSources", removed, idx);
    if (cfg.value.entryEnabled && Object.hasOwn(cfg.value.entryEnabled, stateKey)) {
      delete cfg.value.entryEnabled[stateKey];
    }
    list.splice(idx, 1);
    deferExpandedDelete(entryKey("ruleSources", removed.id ?? id));
    shiftAddPositionAfterDelete("ruleSources", idx);

    const matchesRemoved = (src) =>
      src &&
      typeof src === "object" &&
      ((prevTag && (src.tag || fileTag(src)) === prevTag) ||
        (prevUrl && String(src.url || "").trim() === prevUrl));

    if (Array.isArray(cfg.value.nativeBase?.ruleProviders)) {
      cfg.value.nativeBase.ruleProviders = cfg.value.nativeBase.ruleProviders.filter(
        (s) => !matchesRemoved(s),
      );
    }
    if (Array.isArray(cfg.value.nativeBase?.route?.rule_set)) {
      cfg.value.nativeBase.route.rule_set = cfg.value.nativeBase.route.rule_set.filter(
        (s) => !matchesRemoved(s),
      );
    }
    if (Array.isArray(cfg.value.rules)) {
      cfg.value.rules = cfg.value.rules
        .map((rule) => {
          if (rule.type !== "ruleset" || !Array.isArray(rule.sources) || !rule.sources.length) {
            return rule;
          }
          const kept = rule.sources.filter((s) => !matchesRemoved(s));
          if (!kept.length) return null;
          if (kept.length !== rule.sources.length) {
            rule.sources = kept;
            if (isSingboxClient(state.project.client)) {
              rule.values = kept.map((s) => s.tag || fileTag(s)).join("\n");
            }
          }
          return rule;
        })
        .filter(Boolean);
    }
    if (prevTag) {
      if (state.project.client === "clash") {
        if (typeof cfg.value.dns?.fakeFilter === "string") {
          cfg.value.dns.fakeFilter = replaceClashRuleSetTags(cfg.value.dns.fakeFilter, prevTag, "");
        }
        for (const [key] of CLASH_DNS_POLICY_FIELDS) {
          if (!Array.isArray(cfg.value.dns?.[key])) continue;
          cfg.value.dns[key] = cfg.value.dns[key]
            .map((pol) => {
              if (typeof pol.domains !== "string" || !pol.domains.includes("rule-set:")) return pol;
              const nextDomains = replaceClashRuleSetTags(pol.domains, prevTag, "");
              return nextDomains ? { ...pol, domains: nextDomains } : null;
            })
            .filter(Boolean);
        }
      } else if (isSingboxClient(state.project.client) && Array.isArray(cfg.value.dns?.rules)) {
        cfg.value.dns.rules = cfg.value.dns.rules
          .map((rule) => {
            if (rule.type !== "rule_set") return rule;
            const tags = lines(rule.values);
            if (!tags.length) return rule;
            const kept = tags.filter((tag) => tag !== prevTag);
            if (!kept.length) return null;
            return kept.length === tags.length ? rule : { ...rule, values: kept.join("\n") };
          })
          .filter(Boolean);
      }
    }
    save({ markCustom: true });
  }

  function addOnlineRule(index = 0, overrides = {}) {
    const rules = (cfg.value.rules ??= []);
    const client = state.project.client;
    const existingTags = rules
      .filter((r) => r.type === "ruleset")
      .flatMap((r) => (r.sources || []).map((s) => s.tag || s.name))
      .filter(Boolean);
    let source;
    if (overrides.source && typeof overrides.source === "object") {
      source = clone(overrides.source);
    } else if (String(overrides.url || "").trim()) {
      source = buildRuleSourceFromUrl(overrides.url, client, {
        tag: overrides.tag ? String(overrides.tag).trim() : undefined,
      });
    } else {
      const tag = uniqueLabel(existingTags, overrides.tag || "custom-rule");
      source = {
        tag,
        name: tag,
        path: tag,
        ext: "list",
        url: "",
      };
    }
    const rule = {
      ...newRule(),
      type: "ruleset",
      name: String(overrides.name || source.tag || source.name || "").trim() || tr("在线规则", "Online Rule"),
      policy: overrides.policy || cfg.value.final || "PROXY",
      sources: [source],
    };
    const rulesetIndices = [];
    for (let i = 0; i < rules.length; i++) {
      if (rules[i].type === "ruleset") rulesetIndices.push(i);
    }
    let insertAt;
    if (index < rulesetIndices.length) {
      insertAt = rulesetIndices[Math.max(0, index)];
    } else if (rulesetIndices.length) {
      insertAt = rulesetIndices[rulesetIndices.length - 1] + 1;
    } else {
      insertAt = 0;
    }
    rules.splice(insertAt, 0, rule);
    if (!overrides.skipSave) save({ markCustom: true });
    return rule;
  }

  function deleteOnlineRuleSource(ruleId, sourceIndex, filteredIndex = -1) {
    const ruleIdx = (cfg.value.rules || []).findIndex((r) => r.id === ruleId);
    if (ruleIdx < 0) return;
    const rule = cfg.value.rules[ruleIdx];
    const sources = rule.sources || [];
    if (sources.length <= 1) {
      deferExpandedDelete(entryKey("rules", ruleId));
      deferExpandedDelete(entryKey("online-rules", ruleId + ":" + sourceIndex));
      cfg.value.rules.splice(ruleIdx, 1);
      shiftAddPositionAfterDelete("rules", ruleIdx);
      if (filteredIndex >= 0) shiftAddPositionAfterDelete("online-rules", filteredIndex);
      save({ markCustom: true });
      return;
    }
    sources.splice(sourceIndex, 1);
    deferExpandedDelete(entryKey("online-rules", ruleId + ":" + sourceIndex));
    if (filteredIndex >= 0) shiftAddPositionAfterDelete("online-rules", filteredIndex);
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
      !isSingboxClient(state.project.client) || SINGBOX_GROUP_TYPES.has(resolvedType);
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
            ...(resolvedType === "masque"
              ? { profile: "cloudflare", vhttp: "auto", serverPort: 443, mtu: 1280 }
              : {}),
            ...(resolvedType === "trusttunnel"
              ? { serverPort: 443, tlsEnabled: true, tlsUtlsFingerprint: "chrome" }
              : {}),
            ...(resolvedType === "wireguard"
              ? { mtu: 1280, allowedIps: "0.0.0.0/0\n::/0" }
              : {}),
            ...(resolvedType === "impair" ? { impairStart: "process" } : {}),
            values: resolvedType === "custom" ? customText : "",
          }),
    };
    const pos = Math.max(0, Math.min(index, cfg.value.groups.length));
    cfg.value.groups.splice(pos, 0, group);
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

  function addXrayNode(index = 0, protocol = "vless") {
    const list = (cfg.value.nodes ??= []);
    const existingTags = list
      .map((n) => String(toRaw(n)?.tag || "").trim())
      .filter(Boolean);
    const tag = uniqueLabel(["DIRECT", "REJECT", "dns-out", ...existingTags], "proxy");
    const node = markRaw({
      ...newXrayProxyNode(tag, protocol),
      _subIds: [SUBSCRIPTION_MANUAL_ID],
    });
    const pos = Math.max(0, Math.min(index, list.length));
    const hasSubNodes = list.some((n) =>
      nodeSubscriptionIds(toRaw(n)).some((id) => id !== SUBSCRIPTION_MANUAL_ID),
    );
    list.splice(pos, 0, node);
    if (hasSubNodes || (Array.isArray(cfg.value.nodeOrder) && cfg.value.nodeOrder.length)) {
      syncXrayNodeOrder();
    }
    clearClientManualText?.("xray");
    state.editedSources.add("xray");
    save({ markCustom: true });
    return node;
  }

  function updateXrayNode(index, nextNode, { typingGroup, markCustom = true } = {}) {
    const list = cfg.value.nodes;
    if (!Array.isArray(list) || index < 0 || index >= list.length) return null;
    if (!nextNode || typeof nextNode !== "object" || Array.isArray(nextNode)) return null;
    const prev = list[index];
    const rawPrev = toRaw(prev);
    const rawNext = toRaw(nextNode);
    const prevIds = nodeSubscriptionIds(rawPrev);
    const nextIds = nodeSubscriptionIds(rawNext);
    const effectiveIds = nextIds.length
      ? nextIds
      : prevIds.length
        ? prevIds
        : [SUBSCRIPTION_MANUAL_ID];
    const { _subId: _ignoredSubId, _subIds: _ignoredSubIds, ...cleanNext } = rawNext;
    const next = markRaw({ ...cleanNext, _subIds: [...effectiveIds] });
    transferNodeUiKey(prev, next);

    const prevKey = entryStateKey("nodes", rawPrev, index);
    const nextKey = entryStateKey("nodes", next, index);
    if (
      prevKey !== nextKey &&
      cfg.value.entryEnabled &&
      Object.hasOwn(cfg.value.entryEnabled, prevKey)
    ) {
      const val = cfg.value.entryEnabled[prevKey];
      delete cfg.value.entryEnabled[prevKey];
      if (val === false) cfg.value.entryEnabled[nextKey] = false;
    }

    list.splice(index, 1, next);
    if (
      Array.isArray(cfg.value.nodeOrder) &&
      cfg.value.nodeOrder.length &&
      String(rawPrev?.tag ?? "") !== String(next.tag ?? "")
    ) {
      syncXrayNodeOrder();
    }
    syncSubscriptionXrayNode(rawPrev, next);
    clearClientManualText?.("xray");
    state.editedSources.add("xray");
    if (typingGroup && saveTyping) {
      saveTyping(typingGroup, { markCustom });
    } else {
      save({ markCustom });
    }
    return next;
  }

  function deleteXrayNode(index) {
    const list = cfg.value.nodes;
    if (!Array.isArray(list) || index < 0 || index >= list.length) return;
    const removed = list[index];
    const rawRemoved = toRaw(removed);
    if (removed) {
      deferExpandedDelete(entryKey("nodes", nodeUiKey(removed)));
      const stateKey = entryStateKey("nodes", rawRemoved, index);
      if (cfg.value.entryEnabled && Object.hasOwn(cfg.value.entryEnabled, stateKey)) {
        delete cfg.value.entryEnabled[stateKey];
      }
    }
    list.splice(index, 1);
    if (!list.length) {
      delete cfg.value.nodeOrder;
    } else if (Array.isArray(cfg.value.nodeOrder) && cfg.value.nodeOrder.length) {
      syncXrayNodeOrder();
    }
    syncSubscriptionXrayNode(rawRemoved, null);
    shiftAddPositionAfterDelete("nodes", index);
    clearClientManualText?.("xray");
    state.editedSources.add("xray");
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

  function addDnsPolicy(index = 0, key = "policies") {
    const policy = { id: uid(), domains: "", servers: "223.5.5.5" };
    const policies = (cfg.value.dns[key] ??= []);
    const pos = Math.max(0, Math.min(index, policies.length));
    policies.splice(pos, 0, policy);
    save({ markCustom: true });
  }

  function deleteDnsPolicy(index, key = "policies") {
    const [removed] = cfg.value.dns[key].splice(index, 1);
    if (removed)
      deferExpandedDelete(entryKey("dns." + key, removed.id));
    shiftAddPositionAfterDelete("dns." + key, index);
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

  function reorderFilteredList(list, predicate, from, to) {
    if (!Array.isArray(list)) return false;
    const indices = [];
    for (let i = 0; i < list.length; i++) {
      if (predicate(list[i], i)) indices.push(i);
    }
    if (from < 0 || to < 0 || from >= indices.length || to >= indices.length || from === to) {
      return false;
    }
    const subset = indices.map((i) => list[i]);
    reorder(subset, from, to);
    for (let i = 0; i < indices.length; i++) {
      list[indices[i]] = subset[i];
    }
    return true;
  }

  function reorderZone(zone, from, to, { commit = true } = {}) {
    if (from === to) return;
    if (zone === "subscriptions") {
      reorder(state.project.subscriptions, from, to);
      if (commit) commitReorder(zone);
      return;
    }
    if (zone === "ruleSources") {
      const list = ensureRuleSources();
      reorder(list, from, to);
      if (commit) commitReorder(zone);
      return;
    }
    if (zone === "online-rules") {
      const rules = cfg.value.rules || [];
      const flat = [];
      for (let rIdx = 0; rIdx < rules.length; rIdx++) {
        const rule = rules[rIdx];
        if (rule.type !== "ruleset") continue;
        const list = rule.sources || [];
        for (let sIdx = 0; sIdx < list.length; sIdx++) {
          flat.push({ ruleIdx: rIdx, rule, sourceIdx: sIdx });
        }
      }
      if (from < 0 || to < 0 || from >= flat.length || to >= flat.length) return;
      const srcItem = flat[from];
      const dstItem = flat[to];
      if (srcItem.rule === dstItem.rule) {
        reorder(srcItem.rule.sources, srcItem.sourceIdx, dstItem.sourceIdx);
      } else if ((srcItem.rule.sources || []).length === 1 && (dstItem.rule.sources || []).length === 1) {
        const rsRules = rules.filter((r) => r.type === "ruleset");
        const fromRsIdx = rsRules.indexOf(srcItem.rule);
        const toRsIdx = rsRules.indexOf(dstItem.rule);
        reorderFilteredList(rules, (r) => r.type === "ruleset", fromRsIdx, toRsIdx);
      } else {
        // Split out the dragged source into its own ruleset rule positioned next to target
        const [movedSource] = srcItem.rule.sources.splice(srcItem.sourceIdx, 1);
        const wasSingle = srcItem.rule.sources.length === 0;
        if (wasSingle) rules.splice(srcItem.ruleIdx, 1);
        const targetRuleIdx = rules.indexOf(dstItem.rule);
        const insertAt = from < to ? targetRuleIdx + 1 : targetRuleIdx;
        const newEntry = {
          ...newRule(),
          id: wasSingle ? srcItem.rule.id : uid(),
          enabled: srcItem.rule.enabled,
          type: "ruleset",
          name: movedSource.tag || movedSource.name || srcItem.rule.name,
          policy: srcItem.rule.policy,
          ...(srcItem.rule.noResolve ? { noResolve: true } : {}),
          sources: [movedSource],
        };
        rules.splice(Math.max(0, insertAt), 0, newEntry);
      }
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
    if (zone === "nodes" && Array.isArray(cfg.value.nodes)) {
      reorder(cfg.value.nodes, from, to);
      if (state.project.client === "xray") {
        syncXrayNodeOrder();
        clearClientManualText?.("xray");
        state.editedSources.add("xray");
      }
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
    if (zone === "mitm.local" || zone === "mitm.remote") {
      const wantRemote = zone === "mitm.remote";
      if (
        reorderFilteredList(
          cfg.value.nativeExtensionEntries.mitm,
          (item) => isRemoteFragment(item, "mitm") === wantRemote,
          from,
          to,
        ) &&
        commit
      ) {
        commitReorder(zone);
      }
      return;
    }
    if (zone.startsWith("extensions-local:") || zone.startsWith("extensions-remote:")) {
      const wantRemote = zone.startsWith("extensions-remote:");
      const key = zone.slice(wantRemote ? "extensions-remote:".length : "extensions-local:".length);
      if (
        reorderFilteredList(
          cfg.value.nativeExtensionEntries[key],
          (item) => isRemoteFragment(item, key) === wantRemote,
          from,
          to,
        ) &&
        commit
      ) {
        commitReorder(zone);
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
    const clash = state.project.client === "clash";
    const isNamingMode = clash && field === "nodeNameMode";
    const shouldOmit = isNamingMode
      ? value !== "all" && value !== "duplicates"
      : isDefaultTrueBool
        ? value !== false
        : value === "" || value === null || value === undefined;
    const map = (cfg.value.remoteProviders ??= {});
    const entry = (map[subId] ??= {});
    if (isNamingMode && shouldOmit) {
      delete entry.overridePrefix;
      delete entry.overrideSuffix;
      delete entry.nodeNamePrefixSource;
    }
    if (clash && (field === "overridePrefix" || field === "overrideSuffix")) {
      if (entry.nodeNameMode === undefined && clashNodeNameMode(entry) === "all") {
        if (!entry.overridePrefix && entry.overrideSuffix) entry.nodeNamePrefixSource = "none";
        entry.nodeNameMode = "all";
      }
      if (field === "overridePrefix") delete entry.nodeNamePrefixSource;
    }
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
    nodeUiKey,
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
    addFilteredNativeExtension,
    deleteNativeExtension,
    ensureRuleSources,
    ensureRuleSourcesInclude,
    addRuleSource,
    addRuleSourcesFromPicker,
    updateRuleSource,
    toggleRuleSource,
    deleteRuleSource,
    addOnlineRule,
    deleteOnlineRuleSource,
    addGroup,
    deleteGroup,
    addBalancer,
    deleteBalancer,
    addXrayNode,
    updateXrayNode,
    deleteXrayNode,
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
