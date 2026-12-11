import { getLocale, tx } from "../shared/i18n.js";
import { CLIENTS, hydratePresetConfig, isBuiltinTemplateFor, templatesFor, uiClientId } from "../shared/model.js";

export function groupedTemplates(client, locale = getLocale()) {
  const list = templatesFor(client, locale);
  const defaultLabel = tx("内置模板", "Built-in Templates", locale);
  if (!list.some((tpl) => tpl.group)) {
    return [
      {
        key: "builtin",
        label: defaultLabel,
        items: list,
      },
    ];
  }
  const groups = [];
  const byKey = new Map();
  for (const tpl of list) {
    const key = tpl.group || "builtin";
    let grp = byKey.get(key);
    if (!grp) {
      grp = {
        key,
        label: tpl.groupLabel || defaultLabel,
        items: [],
      };
      byKey.set(key, grp);
      groups.push(grp);
    }
    grp.items.push(tpl);
  }
  return groups;
}

export function presetUrl(client, mode = "simple", locale = getLocale()) {
  if (!Object.hasOwn(CLIENTS, client)) {
    throw Error(tx("不支持的客户端", "Unsupported client", locale));
  }
  if (!isBuiltinTemplateFor(client, mode)) {
    throw Error(tx("模板类型无效", "Invalid template type", locale));
  }
  const rawBase = import.meta.env?.BASE_URL || "/";
  const base = rawBase.endsWith("/") ? rawBase : rawBase + "/";
  const fileClient = uiClientId(client);
  return base + "presets/" + encodeURIComponent(fileClient) + "-" + encodeURIComponent(mode) + ".json";
}

const inFlightByCache = new WeakMap();
const defaultInFlight = new Map();

async function fetchBuiltinPresetRaw(
  client,
  mode = "simple",
  { fetchImpl = globalThis.fetch, cache, locale = getLocale() } = {},
) {
  const url = presetUrl(client, mode, locale);
  const cacheKey = client + ":" + mode;
  let raw = cache?.get(cacheKey);
  if (!raw) {
    let inFlight = defaultInFlight;
    if (cache) {
      inFlight = inFlightByCache.get(cache);
      if (!inFlight) {
        inFlight = new Map();
        inFlightByCache.set(cache, inFlight);
      }
    }
    const flightKey = cache ? cacheKey : url;
    let pending = inFlight.get(flightKey);
    if (!pending) {
      pending = (async () => {
        const response = await fetchImpl(url);
        if (!response.ok) {
          throw Error(
            tx(
              "内置预设加载失败（HTTP " + response.status + "）",
              "Failed to load built-in preset (HTTP " + response.status + ")",
              locale,
            ),
          );
        }
        const data = await response.json();
        cache?.set(cacheKey, data);
        return data;
      })().finally(() => {
        if (inFlight.get(flightKey) === pending) inFlight.delete(flightKey);
      });
      inFlight.set(flightKey, pending);
    }
    raw = await pending;
  }
  return raw;
}

export async function prefetchBuiltinPreset(
  client,
  mode = "simple",
  opts = {},
) {
  if (!Object.hasOwn(CLIENTS, client) || !isBuiltinTemplateFor(client, mode)) {
    return false;
  }
  try {
    await fetchBuiltinPresetRaw(client, mode, opts);
    return true;
  } catch {
    return false;
  }
}

export async function fetchBuiltinPreset(
  client,
  mode = "simple",
  opts = {},
) {
  const raw = await fetchBuiltinPresetRaw(client, mode, opts);
  return hydratePresetConfig(raw, mode, client);
}
