import { SUBSCRIPTION_ALL_ID, entryStateKey, isEntryEnabled, lines } from "../model.js";
import { groupIncludedSubscriptions, matchGroupNodes } from "../compiler/shared.js";

export const listStr = (v, sep = "\n") =>
  Array.isArray(v) ? v.map((x) => String(x)).join(sep) : v == null ? "" : String(v);

export function syncGroupMembers(names, existing, config, nodeNames, placeholder, extraNodeNames = new Set()) {
  const existingSubs = groupIncludedSubscriptions(existing);
  if (existing?.filter || existing?.excludeFilter) {
    let automatic = new Set();
    try {
      automatic = new Set(matchGroupNodes(existing, config.nodes));
    } catch {
      // An invalid draft filter has no generated members to recover.
    }
    const explicit = new Set(existing.members || []);
    return {
      includeSubscriptions: existingSubs,
      members: names.filter((name) =>
        name !== placeholder && (explicit.has(name) || (!automatic.has(name) && !extraNodeNames.has(name))),
      ),
    };
  }
  if (!existingSubs.length && !names.includes(placeholder)) {
    return { includeSubscriptions: [], members: [...names] };
  }
  const includesNodes = names.includes(placeholder) || names.some((name) => nodeNames.has(name));
  let includeSubscriptions = existingSubs;
  if (includesNodes && !existingSubs.length) includeSubscriptions = [SUBSCRIPTION_ALL_ID];
  if (!includesNodes && names.length) includeSubscriptions = [];
  return {
    includeSubscriptions,
    members: names.filter((name) => name !== placeholder && !nodeNames.has(name)),
  };
}

export const csvStr = (v) =>
  Array.isArray(v) ? v.map((x) => String(x)).join(", ") : v == null ? "" : String(v);

export const hostsStr = (obj) => {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return "";
  return Object.entries(obj)
    .map(([k, v]) => `${k} = ${Array.isArray(v) ? v.join(", ") : v}`)
    .join("\n");
};

export const boolVal = (v, fallback = false) => {
  if (typeof v === "boolean") return v;
  if (typeof v === "string") {
    const lower = v.trim().toLowerCase();
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
  }
  return fallback;
};

export const intVal = (v, fallback = "") => {
  if (v === "" || v === null || v === undefined) return fallback;
  const n = Number(String(v).replace(/s$/i, ""));
  return Number.isFinite(n) && Number.isInteger(n) ? n : fallback;
};

export function iniKV(linesArr = []) {
  const map = new Map();
  for (const raw of linesArr) {
    const line = String(raw || "").trim();
    if (!line || /^[#;]/.test(line)) continue;
    const eq = line.indexOf("=");
    if (eq < 0) {
      map.set(line.toLowerCase(), true);
      continue;
    }
    const key = line.slice(0, eq).trim().toLowerCase();
    const val = line.slice(eq + 1).trim();
    map.set(key, val);
  }
  return map;
}

export function iniSectionLookup(parsed, ...names) {
  for (const [k, v] of Object.entries(parsed || {})) {
    if (names.some((n) => n.toLowerCase() === k.toLowerCase())) return v;
  }
  return null;
}

export function canonicalEqual(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    return a.every((item, i) => canonicalEqual(item, b[i]));
  }
  const ka = Object.keys(a).filter((k) => a[k] !== undefined).sort();
  const kb = Object.keys(b).filter((k) => b[k] !== undefined).sort();
  if (ka.length !== kb.length) return false;
  return ka.every((k, i) => k === kb[i] && canonicalEqual(a[k], b[k]));
}

export function clearEntryDisabled(config, kind, item, index = 0) {
  if (!config?.entryEnabled) return;
  const key = entryStateKey(kind, item, index);
  if (Object.hasOwn(config.entryEnabled, key)) {
    delete config.entryEnabled[key];
  }
}

export function createEntryMatcher(config, kind, prevList = []) {
  const entries = (prevList || []).map((item, index) => ({
    item,
    index,
    enabled: isEntryEnabled(config, kind, item, index),
    used: false,
  }));
  const disabledCount = entries.reduce((count, e) => count + (e.enabled ? 0 : 1), 0);
  const trackedIndex = new WeakMap();
  const prevIndexById = new Map();
  for (const e of entries) {
    if (e.item?.id && !prevIndexById.has(e.item.id)) {
      prevIndexById.set(e.item.id, e.index);
    }
  }

  function consume(entry) {
    if (!entry) return null;
    entry.used = true;
    if (!entry.enabled) clearEntryDisabled(config, kind, entry.item, entry.index);
    return entry;
  }

  function take(predicate) {
    let entry = entries.find((e) => !e.used && e.enabled && predicate(e.item));
    if (!entry) {
      entry = entries.find((e) => !e.used && !e.enabled && predicate(e.item));
    }
    return consume(entry);
  }

  function takeActiveAt(activePos) {
    let seen = 0;
    for (const e of entries) {
      if (!e.enabled) continue;
      if (seen === activePos) {
        return e.used ? null : consume(e);
      }
      seen++;
    }
    return null;
  }

  function track(nextItem, matchedEntry) {
    if (nextItem && typeof nextItem === "object" && matchedEntry) {
      trackedIndex.set(nextItem, matchedEntry.index);
    }
    return nextItem;
  }

  function getPrevIndex(item) {
    if (item && typeof item === "object") {
      if (trackedIndex.has(item)) return trackedIndex.get(item);
      if (item.id && prevIndexById.has(item.id)) return prevIndexById.get(item.id);
    }
    return -1;
  }

  function preserveDisabled(nextList = []) {
    if (!disabledCount) return nextList;
    const remainingDisabled = entries.filter((e) => !e.used && !e.enabled);
    if (!remainingDisabled.length) return nextList;

    const result = [...nextList];
    for (const entry of remainingDisabled) {
      let insertAt = -1;
      for (let i = entry.index + 1; i < entries.length; i++) {
        const pos = result.findIndex((item) => getPrevIndex(item) === i);
        if (pos >= 0) {
          insertAt = pos;
          break;
        }
      }
      if (insertAt < 0) {
        for (let i = entry.index - 1; i >= 0; i--) {
          const pos = result.findIndex((item) => getPrevIndex(item) === i);
          if (pos >= 0) {
            insertAt = pos + 1;
            break;
          }
          if (entries[i].enabled) break;
        }
      }
      if (insertAt < 0) {
        insertAt = entry.index === 0 ? 0 : result.length;
      }
      const cloned = structuredClone(entry.item);
      trackedIndex.set(cloned, entry.index);
      result.splice(insertAt, 0, cloned);
    }

    if (config?.entryEnabled) {
      const indexKeyMoves = [];
      for (const entry of remainingDisabled) {
        const usesIndexKey =
          !(entry.item && typeof entry.item === "object" && (entry.item.id ?? entry.item.tag) !== undefined);
        if (!usesIndexKey) continue;
        const oldKey = entryStateKey(kind, entry.item, entry.index);
        if (config.entryEnabled[oldKey] === false) {
          const newIdx = result.findIndex((item) => getPrevIndex(item) === entry.index);
          const newKey = entryStateKey(kind, entry.item, newIdx);
          if (newIdx >= 0 && newKey !== oldKey) {
            indexKeyMoves.push([oldKey, newKey]);
          }
        }
      }
      for (const [oldKey] of indexKeyMoves) delete config.entryEnabled[oldKey];
      for (const [, newKey] of indexKeyMoves) config.entryEnabled[newKey] = false;
    }

    return result;
  }

  return { take, takeActiveAt, track, preserveDisabled };
}

export function syncTextLineEntries(config, kind, prevText, nextText) {
  const prevItems = lines(prevText);
  if (!prevItems.length) return nextText;
  const disabledEntries = [];
  for (let i = 0; i < prevItems.length; i++) {
    if (!isEntryEnabled(config, kind, prevItems[i], i)) {
      disabledEntries.push({ value: prevItems[i], index: i });
    }
  }
  if (!disabledEntries.length) return nextText;

  const nextItems = lines(nextText);
  const nextSet = new Set(nextItems);
  const remainingDisabled = [];
  for (const entry of disabledEntries) {
    if (nextSet.has(entry.value)) {
      clearEntryDisabled(config, kind, entry.value, entry.index);
    } else {
      remainingDisabled.push(entry);
    }
  }
  if (!remainingDisabled.length) return nextText;

  const result = [...nextItems];
  for (const entry of remainingDisabled) {
    let insertAt = -1;
    for (let i = entry.index + 1; i < prevItems.length; i++) {
      const pos = result.indexOf(prevItems[i]);
      if (pos >= 0) {
        insertAt = pos;
        break;
      }
    }
    if (insertAt < 0) {
      for (let i = entry.index - 1; i >= 0; i--) {
        const pos = result.indexOf(prevItems[i]);
        if (pos >= 0) {
          insertAt = pos + 1;
          break;
        }
        if (isEntryEnabled(config, kind, prevItems[i], i)) break;
      }
    }
    if (insertAt < 0) {
      insertAt = entry.index === 0 ? 0 : result.length;
    }
    result.splice(insertAt, 0, entry.value);
  }

  const nextStr = String(nextText ?? "");
  const prevStr = String(prevText ?? "");
  const useComma =
    (/,/.test(nextStr) && !/\n/.test(nextStr)) ||
    (!/\n/.test(nextStr) && /,/.test(prevStr) && !/\n/.test(prevStr));
  return result.join(useComma ? ", " : "\n");
}

export function preserveOmittedGroups(prevGroups = [], nextGroups = [], baselineGroupNames = null, config = null) {
  if (!baselineGroupNames || !prevGroups.length) return nextGroups;
  const omitted = prevGroups.filter(
    (g, idx) =>
      (!config || isEntryEnabled(config, "groups", g, idx)) &&
      g?.omitWhenEmpty &&
      g.name &&
      !baselineGroupNames.has(g.name),
  );
  if (!omitted.length) return nextGroups;
  const omittedNames = new Set(omitted.map((g) => g.name));
  const prevByName = new Map(prevGroups.map((g) => [g.name, g]));
  const result = nextGroups.map((group) => {
    const prev = prevByName.get(group.name);
    if (!prev?.members?.length) return group;
    const current = Array.isArray(group.members) ? [...group.members] : [];
    const missing = prev.members.filter((m) => omittedNames.has(m) && !current.includes(m));
    if (!missing.length) return group;
    const merged = [...current];
    for (const member of missing) {
      const prevIdx = prev.members.indexOf(member);
      let insertAt = merged.length;
      for (let i = prevIdx + 1; i < prev.members.length; i++) {
        const nextPos = merged.indexOf(prev.members[i]);
        if (nextPos >= 0) {
          insertAt = nextPos;
          break;
        }
      }
      merged.splice(insertAt, 0, member);
    }
    return { ...group, members: merged };
  });
  for (const group of omitted) {
    if (result.some((g) => g.name === group.name)) continue;
    const prevIdx = prevGroups.findIndex((g) => g.name === group.name);
    let insertAt = result.length;
    for (let i = prevIdx + 1; i < prevGroups.length; i++) {
      const nextPos = result.findIndex((g) => g.name === prevGroups[i].name);
      if (nextPos >= 0) {
        insertAt = nextPos;
        break;
      }
    }
    result.splice(insertAt, 0, structuredClone(group));
  }
  return result;
}
