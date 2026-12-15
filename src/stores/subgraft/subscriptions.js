import { markRaw, toRaw } from "vue";
import { resolveLocale, tx } from "../../shared/i18n.js";
import {
  CLIENTS,
  SUBSCRIPTION_MANUAL_ID,
  applyNodeOrder,
  excludesSubscriptionNodes,
  isSingboxClient,
  nodeSubscriptionIds,
  uid,
  usesRemoteSubscriptions,
} from "../../shared/model.js";
import { clashNodeNameMode } from "../../shared/model/clash-node-names.js";
import { formatNodeFile, mergeNodes, parseNodes } from "../../shared/compiler.js";
import { resolveApiBase } from "../../utils/api.js";
import { download } from "../../utils/backup.js";

function stripNodeMeta(node) {
  const raw = toRaw(node);
  if (!raw || typeof raw !== "object") return raw;
  const { _subId, _subIds, ...rest } = raw;
  return rest;
}

function clonePlainValue(value) {
  const raw = toRaw(value);
  if (!raw || typeof raw !== "object") return raw;
  if (typeof raw.toJSON === "function") return clonePlainValue(raw.toJSON());
  if (Array.isArray(raw)) {
    const out = new Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      const item = raw[i];
      out[i] =
        item === undefined || typeof item === "function" || typeof item === "symbol"
          ? null
          : clonePlainValue(item);
    }
    return out;
  }
  const out = {};
  for (const k in raw) {
    if (!Object.hasOwn(raw, k)) continue;
    const val = raw[k];
    if (val === undefined || typeof val === "function" || typeof val === "symbol") continue;
    out[k] = clonePlainValue(val);
  }
  return out;
}

function stripAndCloneNode(raw) {
  if (!raw || typeof raw !== "object") return raw;
  if (typeof raw.toJSON === "function") return clonePlainValue(raw.toJSON());
  if (Array.isArray(raw)) return clonePlainValue(raw);
  const out = {};
  for (const k in raw) {
    if (!Object.hasOwn(raw, k) || k === "_subId" || k === "_subIds") continue;
    const val = raw[k];
    if (val === undefined || typeof val === "function" || typeof val === "symbol") continue;
    out[k] = clonePlainValue(val);
  }
  return out;
}

export function tagNodesWithSub(nodes, subId) {
  return markRaw(
    (toRaw(nodes) || []).map((n) => {
      const raw = toRaw(n);
      if (!raw || typeof raw !== "object") return raw;
      const existing = Array.isArray(raw._subIds)
        ? raw._subIds
        : raw._subId
          ? [raw._subId]
          : [];
      const ids = [...new Set([...existing, subId])];
      const { _subId, ...rest } = raw;
      return markRaw({ ...rest, _subIds: ids });
    }),
  );
}

function sourceIds(node) {
  const raw = toRaw(node);
  return raw?._subIds?.length ? raw._subIds : raw?._subId ? [raw._subId] : [];
}

export function subscriptionNodes(source, client) {
  const raw = toRaw(source);
  return raw?.liveNodesByClient?.[client] ?? raw?.nodesByClient?.[client];
}

export function inlineNodeEntries(subscriptions, client, existingNodes, manualLabel) {
  const manual = { id: SUBSCRIPTION_MANUAL_ID, name: manualLabel, nodes: [] };
  const sources = new Map();
  const uncached = new Map();
  for (const source of toRaw(subscriptions) || []) {
    const cached = toRaw(subscriptionNodes(source, client));
    const entry = { id: source.id, name: source.name, nodes: cached ?? [] };
    sources.set(source.id, entry);
    if (cached == null) uncached.set(source.id, entry.nodes);
  }
  for (const node of toRaw(existingNodes) || []) {
    const ids = nodeSubscriptionIds(node);
    let known = false;
    for (const id of ids) {
      if (sources.has(id)) known = true;
      uncached.get(id)?.push(node);
    }
    if (!known || ids.includes(SUBSCRIPTION_MANUAL_ID)) manual.nodes.push(node);
  }
  return [manual, ...sources.values()];
}

export function filterManualNodes(nodes, subs = []) {
  const subIds = new Set((toRaw(subs) || []).map((s) => s.id));
  return (toRaw(nodes) || []).filter((node) => {
    const ids = sourceIds(node);
    return !ids.length || ids.includes(SUBSCRIPTION_MANUAL_ID) || ids.every((id) => !subIds.has(id));
  });
}

function replaceManualNodes(subs, clientKey, currentNodes, nextManualNodes, nodeOrder) {
  const rawSubs = toRaw(subs) || [];
  const cachedIds = new Set(
    rawSubs
      .filter((sub) => Array.isArray(subscriptionNodes(sub, clientKey)))
      .map(({ id }) => id),
  );
  const validSubIds = new Set(rawSubs.map(({ id }) => id));
  const preservedUncached = [];
  for (const node of toRaw(currentNodes) || []) {
    const raw = toRaw(node);
    const remaining = sourceIds(raw).filter(
      (id) => id !== SUBSCRIPTION_MANUAL_ID && validSubIds.has(id) && !cachedIds.has(id),
    );
    if (remaining.length) {
      const { _subId, ...rest } = raw;
      preservedUncached.push(markRaw({ ...rest, _subIds: remaining }));
    }
  }
  return mergeSubscriptionNodes(
    rawSubs,
    clientKey,
    [...tagNodesWithSub(nextManualNodes, SUBSCRIPTION_MANUAL_ID), ...preservedUncached],
    { keepUncached: true, nodeOrder },
  );
}

export function mergeSubscriptionNodes(
  subs,
  clientKey,
  existing = [],
  { keepUncached = false, invalidatedId, nodeOrder } = {},
) {
  const rawSubs = toRaw(subs) || [];
  const rawExisting = toRaw(existing) || [];
  const validSubIds = new Set(rawSubs.map(({ id }) => id));
  const cachedIds = keepUncached
    ? new Set(
        rawSubs
          .filter((sub) => Array.isArray(subscriptionNodes(sub, clientKey)))
          .map(({ id }) => id),
      )
    : null;
  const retained = [];
  for (const node of rawExisting) {
    const raw = toRaw(node);
    const ids = sourceIds(raw);
    if (!ids.length) {
      retained.push(raw);
      continue;
    }
    const keptIds = [];
    if (ids.includes(SUBSCRIPTION_MANUAL_ID)) {
      keptIds.push(SUBSCRIPTION_MANUAL_ID);
    }
    if (cachedIds) {
      for (const id of ids) {
        if (id !== SUBSCRIPTION_MANUAL_ID && id !== invalidatedId && validSubIds.has(id) && !cachedIds.has(id)) {
          keptIds.push(id);
        }
      }
    }
    if (keptIds.length) {
      const { _subId, ...rest } = raw;
      retained.push(
        raw && typeof raw === "object" && !Array.isArray(raw)
          ? markRaw({ ...rest, _subIds: keptIds })
          : raw,
      );
    }
  }
  const result = [];
  const buckets = new Map();
  const mergeSubIds = (target, ids) => {
    const prevIds = target._subIds;
    if (!prevIds || !prevIds.length) {
      target._subIds = [...new Set(ids)];
      return;
    }
    let changed = false;
    for (const id of ids) {
      if (!prevIds.includes(id)) {
        changed = true;
        break;
      }
    }
    if (changed) {
      target._subIds = [...new Set([...prevIds, ...ids])];
    }
  };
  for (const sub of [{ id: SUBSCRIPTION_MANUAL_ID, nodesByClient: { [clientKey]: retained } }, ...rawSubs]) {
    const list = toRaw(subscriptionNodes(sub, clientKey)) || [];
    for (const rawItem of list) {
      const raw = toRaw(rawItem);
      const isObj = Boolean(
        raw && typeof raw === "object" && !Array.isArray(raw) && typeof raw.toJSON !== "function",
      );
      const membership = sourceIds(raw);
      const ids = sub.id === SUBSCRIPTION_MANUAL_ID
        ? (membership.length ? membership : [SUBSCRIPTION_MANUAL_ID])
        : [sub.id];
      const primaryKey = isObj
        ? (typeof raw._native === "string"
            ? "N:" + raw._native
            : typeof raw.name === "string"
              ? "n:" + raw.name
              : typeof raw.tag === "string"
                ? "t:" + raw.tag
                : "")
        : "";
      const bucket = buckets.get(primaryKey);
      if (!bucket && primaryKey !== "") {
        const cloned = stripAndCloneNode(raw);
        cloned._subIds = [...new Set(ids)];
        const entry = markRaw(cloned);
        buckets.set(primaryKey, { node: entry, fp: null });
        result.push(entry);
        continue;
      }
      const clean = stripAndCloneNode(raw);
      const fp = JSON.stringify(clean);
      if (!bucket) {
        const entry = isObj ? markRaw({ ...clean, _subIds: [...new Set(ids)] }) : clean;
        buckets.set(primaryKey, new Map([[fp, entry]]));
        result.push(entry);
      } else if (bucket instanceof Map) {
        const prev = bucket.get(fp);
        if (prev) {
          if (isObj) mergeSubIds(prev, ids);
        } else {
          const entry = isObj ? markRaw({ ...clean, _subIds: [...new Set(ids)] }) : clean;
          bucket.set(fp, entry);
          result.push(entry);
        }
      } else {
        if (bucket.fp === null) {
          const { _subIds: _ignored, ...rest } = bucket.node;
          bucket.fp = JSON.stringify(rest);
        }
        if (bucket.fp === fp) {
          mergeSubIds(bucket.node, ids);
        } else {
          const map = new Map([[bucket.fp, bucket.node]]);
          const entry = isObj ? markRaw({ ...clean, _subIds: [...new Set(ids)] }) : clean;
          map.set(fp, entry);
          buckets.set(primaryKey, map);
          result.push(entry);
        }
      }
    }
  }
  return clientKey === "xray" && Array.isArray(nodeOrder) && nodeOrder.length
    ? applyNodeOrder(result, nodeOrder)
    : result;
}

export function hydratePublishedSources(sources, client) {
  return (toRaw(sources) || []).map(({ nodes, ...source }) => {
    if (!Array.isArray(nodes)) return source;
    return {
      ...source,
      nodesByClient: { [client]: tagNodesWithSub(nodes.map(stripNodeMeta), source.id) },
      nodeCounts: { [client]: nodes.length },
    };
  });
}

export function createSubscriptionController({
  state,
  cfg,
  locale,
  t,
  api,
  save,
  rememberSubCache,
  toast,
  closeModal,
  backendApi,
  backendInfo,
  requiredSiteKey,
  getChallenge,
}) {
  const currentLocale = () => locale?.value ?? resolveLocale(state?.project?.preferences?.locale);
  const tr = (zh, en) => (t ? t(zh, en) : tx(zh, en, currentLocale()));
  // Per-subscription in-flight deduplication shared by ensureSubscriptionNodes and refreshSources
  const inFlightSources = new Map();
  // Remembers backends where 7-client allClients conversion hit Workers Free CPU limits (Error 1102)
  const singleClientBackends = new Set();
  // Remembers backends where multi-source batches hit Workers Free CPU limits (Error 1102)
  const singleSourceBackends = new Set();
  const FALLBACK_SOURCE_CONCURRENCY = 3;
  const requestApi = (path, data, base) =>
    backendApi
      ? backendApi(path, data, undefined, base)
      : api(path, data, { base, locale: currentLocale() });
  const sourceFlightKey = (base, id, url, force = false, scope = "*") =>
    JSON.stringify([base || "", id, url, Boolean(force), scope]);

  function hasUncachedSubscriptionSources(client = state.project.client) {
    return state.project.subscriptions.some(
      (source) => source.url && !Array.isArray(subscriptionNodes(source, client)),
    );
  }

  function hasEmbeddedSubscriptionNodes(client = state.project.client) {
    const config = state.project.clients[client];
    if (!config || usesRemoteSubscriptions(client, config) || excludesSubscriptionNodes(client, config)) {
      return false;
    }
    const subs = state.project.subscriptions || [];
    if (subs.some((sub) => Boolean(sub?.url) || (subscriptionNodes(sub, client)?.length || 0) > 0)) {
      return true;
    }
    const subIds = new Set(subs.map((sub) => sub.id));
    return (toRaw(config.nodes) || []).some((node) =>
      nodeSubscriptionIds(node).some((id) => subIds.has(id)),
    );
  }

  function applySourceEntries(project, key, list, response) {
    const notices = [];
    const touchedClients = new Set();
    const byId = new Map((response.entries || []).map((entry) => [entry.id, entry]));
    let updatedAny = false;
    for (const request of list) {
      const source = project.subscriptions.find(({ id, url }) => id === request.id && url === request.url);
      if (!source) continue;
      const result = byId.get(source.id);
      const hasConversions =
        result?.conversions &&
        typeof result.conversions === "object" &&
        Object.keys(result.conversions).length > 0;
      if (!result || (!hasConversions && result.error)) {
        notices.push(
          tr(
            `${source.name}：${result?.error || "请先填写订阅链接"}`,
            `${source.name}: ${result?.error || "Please enter a subscription URL first"}`,
          ),
        );
        continue;
      }
      const hasLiveCache = Array.isArray(subscriptionNodes(source, key)) && (source.info != null || !result.info);
      if (hasLiveCache && result.updatedAt && Date.parse(source.updatedAt) > Date.parse(result.updatedAt)) continue;
      const warnings = [];
      const clientMap = hasConversions ? result.conversions : { [key]: result };
      for (const [client, converted] of Object.entries(clientMap)) {
        if (!Object.hasOwn(CLIENTS, client)) continue;
        if (Array.isArray(converted?.nodes) && !converted.error) {
          (source.liveNodesByClient ??= {})[client] = tagNodesWithSub(converted.nodes, source.id);
          (source.nodeCounts ??= {})[client] = converted.nodes.length;
          touchedClients.add(client);
          for (const warning of converted.warnings || []) {
            if (client === key) warnings.push(warning);
          }
        } else if (client === key && converted?.error) {
          warnings.push(converted.error);
        }
      }
      source.updatedAt = result.updatedAt || new Date().toISOString();
      source.info = result.info;
      source.warnings = warnings;
      rememberSubCache?.(source);
      updatedAny = true;
      for (const warning of warnings) {
        notices.push(tr(`${source.name}：${warning}`, `${source.name}: ${warning}`));
      }
    }
    for (const client of touchedClients) {
      const config = project.clients[client];
      config.nodes = mergeSubscriptionNodes(project.subscriptions, client, config.nodes, {
        keepUncached: true,
        nodeOrder: config.nodeOrder,
      });
    }
    project.clients[key].nodeWarnings = notices;
    if (updatedAny || touchedClients.size) state.configRevision++;
    return { notices, touchedClients };
  }

  function hasActiveFlightForSourceId(sourceId) {
    for (const entry of inFlightSources.values()) {
      if (entry.sourceId === sourceId) return true;
    }
    return false;
  }

  async function fetchSourcesShared({
    project,
    key,
    base,
    list,
    force = false,
    silent = false,
    allClients = true,
  }) {
    const withUrl = list.filter((source) => Boolean(source?.url));
    if (!withUrl.length) return { fetched: 0, notices: [], skipped: false };

    const backendKey = resolveApiBase(base);
    const useAllClients = Boolean(allClients) && !singleClientBackends.has(backendKey);
    const splitSources = !useAllClients && singleSourceBackends.has(backendKey);
    const scope = useAllClients ? "*" : key;

    const reused = [];
    const toFetch = [];
    for (const source of withUrl) {
      const existingForce =
        inFlightSources.get(sourceFlightKey(base, source.id, source.url, true, "*")) ||
        (!useAllClients ? inFlightSources.get(sourceFlightKey(base, source.id, source.url, true, key)) : undefined);
      const existing =
        existingForce ||
        (!force
          ? inFlightSources.get(sourceFlightKey(base, source.id, source.url, false, "*")) ||
            (!useAllClients ? inFlightSources.get(sourceFlightKey(base, source.id, source.url, false, key)) : undefined)
          : undefined);
      if (existing && (!force || existing.force)) {
        reused.push({ source, entry: existing });
      } else {
        toFetch.push(source);
      }
    }

    let batchTask = null;
    if (toFetch.length) {
      const flightKeys = toFetch.map((source) => ({
        sourceId: source.id,
        fKey: sourceFlightKey(base, source.id, source.url, force, scope),
      }));
      batchTask = (async () => {
        try {
          let challenge;
          if (silent) {
            const info = backendInfo ? await backendInfo(base).catch(() => null) : null;
            if (requiredSiteKey && info && requiredSiteKey(info, base)) {
              return { fetched: 0, notices: [], skipped: true };
            }
          } else {
            challenge = await getChallenge(base);
          }
          const sources = toFetch.map(({ id, name, url }) => ({ id, name, url }));
          const corsOrCpuHint = () => Error(
            tr(
              "自定义后端请求被 CORS 拦截或中断：请检查后端环境变量 SUBGRAFT_ALLOWED_ORIGINS 是否包含当前站点域名（或 *）；若使用 Cloudflare Workers 免费版，大型订阅解析也可能触发 10ms CPU 限制。",
              "Custom backend request failed (CORS or aborted): verify SUBGRAFT_ALLOWED_ORIGINS includes this site origin (or *). On Cloudflare Workers Free plan, very large subscriptions can also hit the 10ms CPU limit.",
            ),
          );
          const fetchSingle = async (source, { withChallenge = false } = {}) => {
            try {
              const single = await requestApi(
                "/api/source",
                {
                  client: key,
                  sources: [source],
                  force: Boolean(force),
                  ...(withChallenge && challenge ? { challenge } : {}),
                },
                base,
              );
              return Array.isArray(single?.entries) ? single.entries : [];
            } catch (fallbackError) {
              if (fallbackError?.status) throw fallbackError;
              if (base && fallbackError instanceof TypeError) {
                throw corsOrCpuHint();
              }
              throw fallbackError;
            }
          };
          const fetchSourcesIndividually = async (items, { withChallenge = false } = {}) => {
            const firstEntries = await fetchSingle(items[0], { withChallenge });
            if (state.project !== project || project.backend !== base) {
              return null;
            }
            const rest = items.slice(1);
            if (!rest.length) {
              return { entries: firstEntries };
            }
            const restGroups = new Array(rest.length);
            let cursor = 0;
            const workerCount = Math.min(FALLBACK_SOURCE_CONCURRENCY, rest.length);
            await Promise.all(
              Array.from({ length: workerCount }, async () => {
                while (cursor < rest.length) {
                  const idx = cursor++;
                  const source = rest[idx];
                  try {
                    restGroups[idx] = await fetchSingle(source);
                  } catch (error) {
                    restGroups[idx] = [
                      {
                        id: source.id,
                        error: error?.message || tr("订阅获取失败", "Failed to fetch subscription"),
                      },
                    ];
                  }
                }
              }),
            );
            if (state.project !== project || project.backend !== base) {
              return null;
            }
            return { entries: [...firstEntries, ...restGroups.flat()] };
          };
          let response;
          if (splitSources && sources.length > 1) {
            response = await fetchSourcesIndividually(sources, { withChallenge: true });
            if (!response) {
              return { fetched: 0, notices: [], skipped: false };
            }
          } else {
            try {
              response = await requestApi(
                "/api/source",
                useAllClients
                  ? { client: key, allClients: true, compact: true, sources, force, challenge }
                  : { client: key, sources, force, challenge },
                base,
              );
            } catch (error) {
              const isTransportFailure = error instanceof TypeError && !error.status;
              if (
                !isTransportFailure ||
                challenge ||
                state.project !== project ||
                project.backend !== base
              ) {
                throw error;
              }
              if (!useAllClients && sources.length <= 1) {
                if (base) throw corsOrCpuHint();
                throw error;
              }
              // On cross-origin Cloudflare Workers Free plan, multi-client allClients conversion
              // (or multi-source batches) for large subscriptions can exceed the 10ms CPU limit
              // (Error 1102), causing Cloudflare to return 503 without CORS headers (surfaced as
              // a fetch TypeError). Probe the first source in active-client mode, then fetch
              // remaining sources with bounded concurrency while preserving the caller's `force`
              // flag so manual refreshes never silently hit the 24-hour snapshot cache.
              response = await fetchSourcesIndividually(sources);
              if (!response) {
                return { fetched: 0, notices: [], skipped: false };
              }
              if (useAllClients) {
                singleClientBackends.add(backendKey);
              } else if (sources.length > 1) {
                singleSourceBackends.add(backendKey);
              }
            }
          }
          if (state.project !== project || project.backend !== base) {
            return { fetched: 0, notices: [], skipped: false };
          }
          const { notices } = applySourceEntries(project, key, toFetch, response);
          return { fetched: toFetch.length, notices, skipped: false };
        } finally {
          for (const { sourceId, fKey } of flightKeys) {
            if (inFlightSources.get(fKey)?.promise === batchTask) {
              inFlightSources.delete(fKey);
            }
            if (!hasActiveFlightForSourceId(sourceId)) {
              state.refreshingSourceIds.delete(sourceId);
            }
          }
        }
      })();
      for (const { sourceId, fKey } of flightKeys) {
        inFlightSources.set(fKey, { promise: batchTask, silent, force: Boolean(force), sourceId });
        state.refreshingSourceIds.add(sourceId);
      }
    }

    const uniqueReused = [...new Set(reused.map(({ entry }) => entry.promise))];
    const tasks = [...uniqueReused, ...(batchTask ? [batchTask] : [])];
    const settled = await Promise.allSettled(tasks);

    let fetched = 0;
    let skipped = false;
    const notices = [];
    const skippedReusedSources = [];

    for (let i = 0; i < tasks.length; i++) {
      const outcome = settled[i];
      if (outcome.status === "rejected") {
        if (!silent) throw outcome.reason;
        notices.push(outcome.reason?.message || tr("订阅获取失败", "Failed to fetch subscription"));
        continue;
      }
      const value = outcome.value;
      if (!value) continue;
      if (value.skipped) {
        if (!silent && tasks[i] !== batchTask) {
          for (const { source, entry } of reused) {
            if (entry.promise === tasks[i]) skippedReusedSources.push(source);
          }
        } else {
          skipped = true;
        }
      } else {
        fetched += value.fetched || 0;
        if (value.notices?.length) notices.push(...value.notices);
      }
    }

    if (skippedReusedSources.length && state.project === project && project.backend === base) {
      const retried = await fetchSourcesShared({
        project,
        key,
        base,
        list: skippedReusedSources,
        force,
        silent: false,
      });
      fetched += retried.fetched;
      notices.push(...retried.notices);
    }

    return { fetched, notices, skipped };
  }

  function manualNodes(client = state.project.client) {
    return filterManualNodes(
      state.project.clients[client]?.nodes || [],
      state.project.subscriptions || [],
    );
  }

  function clearClientManualText(client = state.project.client) {
    delete state.manualNodesTextByClient[client];
    delete state.manualNodesErrorsByClient[client];
    delete state.manualNodesWarningsByClient[client];
    if (Object.keys(CLIENTS).every((id) => !manualNodes(id).length)) {
      state.manualNodesText = "";
      state.manualNodesErrorsByClient = {};
      state.manualNodesWarningsByClient = {};
    }
  }

  async function getManualImportDraft(client = state.project.client) {
    const ownNodes = manualNodes(client);
    const ownSavedText = state.manualNodesTextByClient?.[client] || "";
    const ownError = state.manualNodesErrorsByClient?.[client] || "";
    const ownWarnings = state.manualNodesWarningsByClient?.[client] || [];

    if (ownSavedText && ownNodes.length) {
      return {
        text: ownSavedText,
        error: "",
        warnings: ownWarnings,
        sourceClient: "",
        canSync: false,
      };
    }
    if (ownNodes.length) {
      return {
        text: await nodesText(ownNodes, client),
        error: "",
        warnings: ownWarnings,
        sourceClient: "",
        canSync: false,
      };
    }
    if (state.manualNodesText) {
      return {
        text: state.manualNodesText,
        error: ownError,
        warnings: [],
        sourceClient: "",
        canSync: !ownError,
      };
    }
    for (const other of Object.keys(CLIENTS)) {
      if (other === client) continue;
      const otherNodes = manualNodes(other);
      if (otherNodes.length) {
        return {
          text: await nodesText(otherNodes, other),
          error: "",
          warnings: [],
          sourceClient: other,
          canSync: true,
        };
      }
    }
    return {
      text: "",
      error: "",
      warnings: [],
      sourceClient: "",
      canSync: false,
    };
  }

  async function nodesText(nodes, client = state.project.client) {
    const cleanNodes = (toRaw(nodes) || []).map(stripNodeMeta);
    if (client === "clash") {
      const { default: YAML } = await import("yaml");
      return YAML.stringify({ proxies: cleanNodes });
    }
    if (isSingboxClient(client) || client === "xray") {
      return JSON.stringify({ outbounds: cleanNodes }, null, 2);
    }
    return cleanNodes
      .map((n) => (typeof n === "string" ? n : n._native || n.raw || n.line || ""))
      .join("\n");
  }

  function mergedInlineNodes(client = state.project.client) {
    const config = toRaw(state.project.clients[client]);
    if (!config) return [];
    const entries = inlineNodeEntries(state.project.subscriptions, client, config.nodes, tr("手工节点", "Manual Nodes"));
    const reserved = ["DIRECT", "REJECT", ...(config.groups || []).map(({ name }) => name)];
    const merged = mergeNodes(client, entries, reserved, { remoteProviders: config.remoteProviders });
    return client === "xray" && Array.isArray(config.nodeOrder) && config.nodeOrder.length
      ? applyNodeOrder(merged, config.nodeOrder)
      : merged;
  }

  function nodeFileContent(client = state.project.client, { index } = {}) {
    if (!Object.hasOwn(CLIENTS, client)) throw Error(tr("未知客户端", "Unknown client"));
    const config = state.project.clients[client];
    const subs = state.project.subscriptions || [];
    const hasIndex = index !== undefined && index !== null;
    if (usesRemoteSubscriptions(client, config)) {
      return formatNodeFile(client, config, subs, {
        index,
        manualNodes: hasIndex ? [] : manualNodes(client),
      });
    }
    if (!hasIndex && excludesSubscriptionNodes(client, config)) {
      return formatNodeFile(client, config, subs, {
        manualNodes: manualNodes(client),
      });
    }
    const subscription = hasIndex ? subs[index] : null;
    const subId = subscription?.id;
    const configured = client === "clash" && subId && config?.remoteProviders &&
      Object.hasOwn(config.remoteProviders, subId) ? config.remoteProviders[subId] : undefined;
    const inlineList = !hasIndex
      ? mergedInlineNodes(client)
      : configured?.enabled !== false && clashNodeNameMode(configured) !== "off"
        ? mergedInlineNodes(client).filter((node) => nodeSubscriptionIds(node).includes(subId))
        : subscriptionNodes(subscription, client) || [];
    return formatNodeFile(client, config, subs, {
      index,
      nodes: inlineList,
    });
  }

  async function ensureSubscriptionNodes({
    client,
    force = false,
    silent = false,
    allClients = true,
  } = {}) {
    const project = state.project;
    const key = client && Object.hasOwn(CLIENTS, client) ? client : project.client;
    const base = project.backend;
    const list = project.subscriptions.filter(
      (source) => source.url && (force || !Array.isArray(subscriptionNodes(source, key))),
    );
    if (!list.length) return { fetched: 0, errors: [] };
    try {
      const result = await fetchSourcesShared({
        project,
        key,
        base,
        list,
        force,
        silent,
        allClients,
      });
      if (state.project !== project || project.backend !== base) {
        return { fetched: 0, errors: [] };
      }
      if (result.skipped) {
        return { fetched: 0, errors: [], skipped: true };
      }
      if (result.fetched > 0) save({ prefsOnly: true });
      return { fetched: result.fetched, errors: result.notices };
    } catch (error) {
      if (silent) return { fetched: 0, errors: [error.message] };
      throw error;
    }
  }

  async function refreshSources(index) {
    const list = index === undefined ? [...state.project.subscriptions] : [state.project.subscriptions[index]].filter(Boolean);
    if (!list.length) throw Error(tr("请先添加订阅链接。", "Please add a subscription link first."));
    const key = state.project.client;
    const project = state.project;
    const base = project.backend;
    const withoutUrl = list.filter((source) => !source.url);
    const withUrl = list.filter((source) => Boolean(source.url));
    if (index === undefined) state.refreshingAll = true;
    else state.refreshingSourceIds.add(list[0].id);
    try {
      const notices = [];
      for (const source of withoutUrl) {
        notices.push(tr(`${source.name}：请先填写订阅链接`, `${source.name}: Please enter a subscription URL first`));
      }
      if (withUrl.length) {
        const result = await fetchSourcesShared({
          project,
          key,
          base,
          list: withUrl,
          force: true,
          silent: false,
        });
        notices.push(...result.notices);
      }
      if (state.project !== project || project.backend !== base) return;
      if (withoutUrl.length && !withUrl.length) {
        project.clients[key].nodeWarnings = notices;
      }
      save({ immediatePersist: true });
      toast(
        notices.join(tr("；", "; ")) ||
          tr(
            `已更新 ${list.length} 个订阅，共 ${project.clients[key].nodes.length} 个节点。`,
            `Updated ${list.length} subscription(s), ${project.clients[key].nodes.length} node(s) total.`,
          ),
      );
    } finally {
      if (index === undefined) state.refreshingAll = false;
      else if (!hasActiveFlightForSourceId(list[0].id)) state.refreshingSourceIds.delete(list[0].id);
    }
  }

  function saveSource(index, { name, url: rawUrl, insertAt }) {
    const trimmedUrl = String(rawUrl || "").trim();
    let parsed;
    try {
      parsed = new URL(trimmedUrl);
    } catch {
      throw Error(tr("请填写有效的订阅链接。", "Please enter a valid subscription URL."));
    }
    if (!["http:", "https:"].includes(parsed.protocol))
      throw Error(tr("订阅链接需要使用 HTTP 或 HTTPS。", "Subscription URL must use HTTP or HTTPS."));
    const used = new Set(state.project.subscriptions.filter((_, i) => i !== index).map((source) => String(source.name || "").normalize("NFC").toLowerCase()));
    let label = String(name || "").trim().normalize("NFC");
    if (!label) {
      let n = state.project.subscriptions.length + 1;
      do { label = tr("订阅 ", "Subscription ") + n++; } while (used.has(label.toLowerCase()));
    }
    if (label.length > 80) throw Error(tr("订阅名称最多 80 个字符", "Subscription name can be at most 80 characters"));
    if (used.has(label.toLowerCase())) throw Error(tr("订阅名称不能重复", "Subscription names must be unique"));
    const entry = { id: uid(), name: label, url: trimmedUrl };
    if (index >= 0) {
      const prev = state.project.subscriptions[index];
      state.project.subscriptions[index] = {
        ...prev,
        ...entry,
        id: prev.id,
        ...(prev.url === trimmedUrl
          ? {}
          : { nodesByClient: {}, liveNodesByClient: {}, nodeCounts: {}, info: null, warnings: [], updatedAt: null }),
      };
      if (prev.url !== trimmedUrl) rebuildClientNodes(prev.id);
    } else if (Number.isInteger(insertAt)) {
      const pos = Math.max(0, Math.min(insertAt, state.project.subscriptions.length));
      state.project.subscriptions.splice(pos, 0, entry);
    } else {
      state.project.subscriptions.push(entry);
    }
    state.editedSources.add(state.project.client);
    closeModal();
    save({ immediatePersist: true });
  }

  function deleteSource(index) {
    state.editedSources.add(state.project.client);
    const [removed] = state.project.subscriptions.splice(index, 1);
    if (removed?.url) rememberSubCache?.(removed);
    if (removed?.id) {
      for (const config of Object.values(state.project.clients)) {
        if (config?.remoteProviders && Object.hasOwn(config.remoteProviders, removed.id)) {
          delete config.remoteProviders[removed.id];
          if (!Object.keys(config.remoteProviders).length) delete config.remoteProviders;
        }
      }
    }
    rebuildClientNodes();
    save({ immediatePersist: true });
  }

  function rebuildClientNodes(invalidatedId) {
    for (const [client, config] of Object.entries(state.project.clients)) {
      config.nodes = mergeSubscriptionNodes(state.project.subscriptions, client, config.nodes, {
        keepUncached: true,
        invalidatedId,
        nodeOrder: config.nodeOrder,
      });
    }
  }

  async function saveNodesFromEditor(
    text,
    index,
    { closeModal: shouldClose = true, mode, inputFormat, client: targetClient } = {},
  ) {
    const project = state.project;
    const base = project.backend;
    const activeClient = project.client;
    const hasIndex = index !== undefined && index !== null;
    const effectiveMode = mode || (!hasIndex ? "import" : "view");
    if (!hasIndex && effectiveMode === "import") {
      if (inputFormat) state.manualNodesInputFormat = inputFormat;
      if (!String(text || "").trim()) {
        state.manualNodesText = "";
        state.manualNodesTextByClient = {};
        state.manualNodesErrorsByClient = {};
        state.manualNodesWarningsByClient = {};
        for (const client of Object.keys(CLIENTS)) {
          const config = state.project.clients[client];
          if (!config) continue;
          config.nodes = replaceManualNodes(state.project.subscriptions, client, config.nodes, [], config.nodeOrder);
          if (!config.nodes.length) delete config.nodeOrder;
          config.nodeWarnings = [];
          state.editedSources.add(client);
        }
        if (shouldClose) closeModal();
        save({ immediatePersist: true });
        toast(tr("已清空手动导入节点。", "Cleared manually imported nodes."));
        return;
      }
      const d = await requestApi(
        "/api/parse-nodes",
        {
          client: activeClient,
          text,
          allClients: true,
          ...(inputFormat ? { inputFormat } : {}),
        },
        base,
      );
      if (state.project !== project || state.project.backend !== base) return;
      const conversions =
        d.conversions && typeof d.conversions === "object"
          ? d.conversions
          : { [activeClient]: d };
      const convertible =
        d.convertible ??
        Object.entries(conversions).some(
          ([client, res]) => client !== activeClient && Array.isArray(res?.nodes) && !res?.error,
        );
      state.manualNodesText = text;
      const syncedClients = [];
      const unsupportedClients = [];
      for (const client of Object.keys(CLIENTS)) {
        const config = state.project.clients[client];
        if (!config) continue;
        const converted = conversions[client];
        if (Array.isArray(converted?.nodes) && !converted.error) {
          config.nodes = replaceManualNodes(
            state.project.subscriptions,
            client,
            config.nodes,
            converted.nodes,
            config.nodeOrder,
          );
          config.nodeWarnings = converted.warnings || [];
          state.manualNodesTextByClient[client] = text;
          delete state.manualNodesErrorsByClient[client];
          if (converted.warnings?.length) {
            state.manualNodesWarningsByClient[client] = [...converted.warnings];
          } else {
            delete state.manualNodesWarningsByClient[client];
          }
          state.editedSources.add(client);
          syncedClients.push(client);
        } else {
          if (convertible) {
            config.nodes = replaceManualNodes(
              state.project.subscriptions,
              client,
              config.nodes,
              [],
              config.nodeOrder,
            );
            if (!config.nodes.length) delete config.nodeOrder;
            delete state.manualNodesTextByClient[client];
            delete state.manualNodesWarningsByClient[client];
            state.manualNodesErrorsByClient[client] =
              converted?.error || tr("当前客户端暂不支持该节点协议", "This node protocol is not supported by the current client");
            state.editedSources.add(client);
            unsupportedClients.push(CLIENTS[client].name);
          } else if (
            converted?.error &&
            !filterManualNodes(config.nodes, state.project.subscriptions).length
          ) {
            delete state.manualNodesTextByClient[client];
            delete state.manualNodesWarningsByClient[client];
            state.manualNodesErrorsByClient[client] = converted.error;
            unsupportedClients.push(CLIENTS[client].name);
          }
        }
      }
      if (shouldClose) closeModal();
      save({ immediatePersist: true });
      const importedCount =
        d.importedCount ??
        d.nodes?.length ??
        (syncedClients.length ? conversions[syncedClients[0]]?.nodes?.length || 0 : 0);
      const warningText = (d.warnings || []).join(" ");
      const warningSuffix = warningText ? (currentLocale() === "en" ? " " + warningText : warningText) : "";
      if (syncedClients.length > 1) {
        const suffix = unsupportedClients.length
          ? tr(`（${unsupportedClients.join("、")} 暂不支持）`, ` (unsupported on ${unsupportedClients.join(", ")})`)
          : "";
        toast(
          tr(
            `已导入 ${importedCount} 个节点并同步到多端${suffix}。`,
            `Imported ${importedCount} node(s) and synced across clients${suffix}.`,
          ) + warningSuffix,
        );
      } else if (syncedClients.length === 1) {
        const onlyName = CLIENTS[syncedClients[0]].name;
        const suffix = unsupportedClients.length
          ? tr(`（仅 ${onlyName} 支持）`, ` (supported on ${onlyName} only)`)
          : "";
        toast(
          tr(
            `已保存 ${importedCount} 个节点${suffix}。`,
            `Saved ${importedCount} node(s)${suffix}.`,
          ) + warningSuffix,
        );
      } else {
        toast(
          tr(`已保存 ${importedCount} 个节点。`, `Saved ${importedCount} node(s).`) +
            warningSuffix,
        );
      }
      return;
    }

    const resolvedClient =
      targetClient && Object.hasOwn(CLIENTS, targetClient) ? targetClient : activeClient;
    const targetConfig = state.project.clients[resolvedClient];
    if (usesRemoteSubscriptions(resolvedClient, targetConfig)) {
      throw Error(tr("当前客户端处于远程订阅模式，节点文件为只读预览。", "This client uses remote subscriptions; its node file is read-only."));
    }
    if (!hasIndex && hasEmbeddedSubscriptionNodes(resolvedClient)) {
      throw Error(
        tr(
          "汇总节点文件包含订阅来源节点，为只读预览；请编辑单个订阅或使用「导入节点」修改手动节点。",
          "The combined node file includes subscription nodes and is read-only. Edit an individual subscription or use Import Nodes to modify manual nodes.",
        ),
      );
    }
    const sourceId = hasIndex ? state.project.subscriptions[index]?.id : null;
    if (hasIndex && !sourceId) {
      throw Error(tr("订阅不存在", "Subscription not found"));
    }
    if (!String(text || "").trim()) {
      if (!hasIndex) {
        targetConfig.nodes = replaceManualNodes(
          state.project.subscriptions,
          resolvedClient,
          targetConfig.nodes,
          [],
          targetConfig.nodeOrder,
        );
        if (!targetConfig.nodes.length) delete targetConfig.nodeOrder;
        targetConfig.nodeWarnings = [];
        clearClientManualText(resolvedClient);
      } else {
        const s = state.project.subscriptions.find((sub) => sub.id === sourceId);
        if (!s) return;
        if (s.url) rememberSubCache?.(s);
        if (s.liveNodesByClient) {
          delete s.liveNodesByClient[resolvedClient];
          if (!Object.keys(s.liveNodesByClient).length) delete s.liveNodesByClient;
        }
        (s.nodesByClient ??= {})[resolvedClient] = markRaw([]);
        (s.nodeCounts ??= {})[resolvedClient] = 0;
        s.warnings = [];
        targetConfig.nodes = mergeSubscriptionNodes(
          state.project.subscriptions,
          resolvedClient,
          targetConfig.nodes,
          { keepUncached: true, nodeOrder: targetConfig.nodeOrder },
        );
        if (!targetConfig.nodes.length) delete targetConfig.nodeOrder;
      }
      state.editedSources.add(resolvedClient);
      if (shouldClose) closeModal();
      save({ immediatePersist: true });
      toast(tr("已清空节点。", "Cleared nodes."));
      return;
    }

    // Prefer pure local native parsing for single-client view edits (0 network requests)
    let d = null;
    if (!inputFormat) {
      try {
        const parsed = parseNodes(text, resolvedClient);
        if (Array.isArray(parsed) && parsed.length) {
          d = { nodes: parsed, warnings: [] };
        }
      } catch {
        // Fall back to backend /api/parse-nodes when input is URI list, Base64, or cross-format
      }
    }
    if (!d) {
      d = await requestApi(
        "/api/parse-nodes",
        {
          client: resolvedClient,
          text,
          ...(inputFormat ? { inputFormat } : {}),
        },
        base,
      );
      if (state.project !== project || state.project.backend !== base) return;
    }

    const currentTarget = state.project.clients[resolvedClient];
    if (!hasIndex) {
      currentTarget.nodes = replaceManualNodes(
        state.project.subscriptions,
        resolvedClient,
        currentTarget.nodes,
        d.nodes,
        currentTarget.nodeOrder,
      );
      currentTarget.nodeWarnings = d.warnings || [];
      clearClientManualText(resolvedClient);
    } else {
      const s = state.project.subscriptions.find((sub) => sub.id === sourceId);
      if (!s) return;
      if (s.url) rememberSubCache?.(s);
      if (s.liveNodesByClient) {
        delete s.liveNodesByClient[resolvedClient];
        if (!Object.keys(s.liveNodesByClient).length) delete s.liveNodesByClient;
      }
      (s.nodesByClient ??= {})[resolvedClient] = tagNodesWithSub(
        d.nodes,
        s.id,
      );
      (s.nodeCounts ??= {})[resolvedClient] = d.nodes.length;
      s.warnings = d.warnings || [];
      currentTarget.nodes = mergeSubscriptionNodes(
        state.project.subscriptions,
        resolvedClient,
        currentTarget.nodes,
        { keepUncached: true, nodeOrder: currentTarget.nodeOrder },
      );
    }
    state.editedSources.add(resolvedClient);
    if (shouldClose) closeModal();
    save({ immediatePersist: true });
    const warningText = (d.warnings || []).join(" ");
    const warningSuffix = warningText ? (currentLocale() === "en" ? " " + warningText : warningText) : "";
    toast(tr(`已保存 ${d.nodes.length} 个节点。`, `Saved ${d.nodes.length} node(s).`) + warningSuffix);
  }

  async function exportNodes(index, targetClient = state.project.client) {
    const client = Object.hasOwn(CLIENTS, targetClient) ? targetClient : state.project.client;
    const file = nodeFileContent(client, { index });
    if (!file.text.trim() || (file.mode === "inline" && !file.localCount)) {
      throw Error(tr("尚无节点或远程订阅，请先添加订阅或导入节点文件。", "No nodes or remote subscriptions yet. Add a subscription or import a node file first."));
    }
    download(
      "nodes-" + client + "." + CLIENTS[client].ext,
      file.text,
    );
  }

  function syncSubscriptionNodes() {
    for (const clientKey of Object.keys(state.project.clients)) {
      if (
        state.project.subscriptions.some(
          (sub) => subscriptionNodes(sub, clientKey)?.length,
        )
      ) {
        state.project.clients[clientKey].nodes = mergeSubscriptionNodes(
          state.project.subscriptions,
          clientKey,
          state.project.clients[clientKey].nodes,
          { keepUncached: true, nodeOrder: state.project.clients[clientKey].nodeOrder },
        );
      }
    }
    state.configRevision++;
  }

  return {
    hasUncachedSubscriptionSources,
    hasEmbeddedSubscriptionNodes,
    ensureSubscriptionNodes,
    manualNodes,
    getManualImportDraft,
    clearClientManualText,
    nodesText,
    nodeFileContent,
    refreshSources,
    saveSource,
    deleteSource,
    saveNodesFromEditor,
    exportNodes,
    syncSubscriptionNodes,
  };
}
