import YAML from "yaml";
import { getLocale } from "../i18n.js";
import { excludesSubscriptionNodes, isEntryEnabled, isSingboxClient, isSingboxLx, usesRemoteSubscriptions } from "../model.js";
import {
  configSectionHasKey,
  isObjectConfig,
  sharedSectionSubkeys,
} from "../section-meta.js";
import {
  compile,
  extractConfigSection,
  fullConfigSections,
  parseConfigSection,
  parseIni,
} from "../compiler.js";
import { canonicalEqual, iniSectionLookup } from "./helpers.js";
import { prepareClashProviderSync, syncClash } from "./clash.js";
import { syncSingbox } from "./singbox.js";
import { syncXray } from "./xray.js";
import { syncIni } from "./ini.js";

const OBJECT_SECTIONS = ["general", "dns", "inbounds", "panel", "groups", "rules"];
const INI_SECTIONS = ["general", "dns", "groups", "rules", "mitm"];

function sliceParsedSection(client, parsed, sec) {
  if (isObjectConfig(client)) {
    const out = {};
    for (const [key, value] of Object.entries(parsed || {})) {
      if (!configSectionHasKey(client, sec, key)) continue;
      const subkeys = sharedSectionSubkeys[client]?.[key]?.[sec];
      if (subkeys && value && typeof value === "object" && !Array.isArray(value)) {
        const filtered = Object.fromEntries(
          Object.entries(value).filter(([sub]) => subkeys.includes(sub)),
        );
        if (Object.keys(filtered).length) out[key] = filtered;
      } else {
        out[key] = value;
      }
    }
    return out;
  }
  const out = {};
  for (const [name, values] of Object.entries(parsed || {})) {
    if (configSectionHasKey(client, sec, name)) out[name] = values;
  }
  return out;
}

function iniProxyLineName(client, line) {
  const s = String(line || "").trim();
  if (!s || /^[#;]/.test(s)) return "";
  if (client === "quantumultx") {
    const m = /(?:^|,)\s*tag\s*=\s*([^,]+)/i.exec(s);
    return m ? m[1].trim() : "";
  }
  const eq = s.indexOf("=");
  return eq > 0 ? s.slice(0, eq).trim() : "";
}

function extractExtraNodes(client, baselineParsed, currentConfig) {
  const extra = new Set();
  if (!baselineParsed || typeof baselineParsed !== "object") return extra;
  const localNodes = new Set((currentConfig.nodes || []).map((n) => n.tag || n.name).filter(Boolean));
  if (isSingboxClient(client)) {
    const knownGroups = new Set(
      (currentConfig.groups || []).flatMap((g) => [g.name, g.nativeTag].filter(Boolean)),
    );
    for (const o of [...(baselineParsed.outbounds || []), ...(baselineParsed.endpoints || [])]) {
      if (!o || typeof o !== "object" || !o.tag) continue;
      if (["selector", "urltest", "direct", "block", "dns", "chain"].includes(o.type)) continue;
      if (!knownGroups.has(o.tag) && !localNodes.has(o.tag)) extra.add(String(o.tag));
    }
    return extra;
  }
  if (client === "clash") {
    for (const p of baselineParsed.proxies || []) {
      if (p?.name && !localNodes.has(p.name)) extra.add(String(p.name));
    }
    return extra;
  }
  if (!isObjectConfig(client)) {
    const lines =
      client === "quantumultx"
        ? iniSectionLookup(baselineParsed, "server_local") || []
        : iniSectionLookup(baselineParsed, "Proxy") || [];
    for (const raw of lines) {
      const name = iniProxyLineName(client, raw);
      if (name && !localNodes.has(name)) extra.add(name);
    }
  }
  return extra;
}

function extractBaselineGroupNames(client, baselineParsed) {
  if (!baselineParsed || typeof baselineParsed !== "object") return null;
  if (client === "clash") {
    if (!Array.isArray(baselineParsed["proxy-groups"])) return null;
    return new Set(baselineParsed["proxy-groups"].map((g) => g?.name).filter(Boolean));
  }
  if (isSingboxClient(client)) {
    if (!Array.isArray(baselineParsed.outbounds)) return null;
    return new Set(baselineParsed.outbounds.map((o) => o?.tag).filter(Boolean));
  }
  if (!isObjectConfig(client)) {
    const lines =
      client === "quantumultx"
        ? iniSectionLookup(baselineParsed, "policy")
        : iniSectionLookup(baselineParsed, "Proxy Group");
    if (!lines) return null;
    const names = new Set();
    for (const raw of lines) {
      const s = String(raw || "").trim();
      if (!s || /^[#;]/.test(s)) continue;
      const eq = s.indexOf("=");
      if (eq < 0) continue;
      const name =
        client === "quantumultx"
          ? s.slice(eq + 1).split(",")[0]?.trim()
          : s.slice(0, eq).trim();
      if (name) names.add(name);
    }
    return names;
  }
  return null;
}

function normalizeGroupsForCompare(client, slice, extraNodeNames, omittedGroupNames) {
  if (!slice || typeof slice !== "object") return slice;
  const ignore = new Set([...(extraNodeNames || []), ...(omittedGroupNames || [])]);
  if (!ignore.size) return slice;
  if (isSingboxClient(client) && (Array.isArray(slice.outbounds) || Array.isArray(slice.endpoints))) {
    const placeholders = new Set(["PROXY"]);
    const nextSlice = { ...slice };
    if (Array.isArray(slice.outbounds)) {
      nextSlice.outbounds = slice.outbounds
        .filter((o) => o && !ignore.has(o.tag))
        .map((o) =>
          Array.isArray(o.outbounds)
            ? { ...o, outbounds: o.outbounds.filter((t) => !ignore.has(t) && !placeholders.has(t)) }
            : o,
        );
    }
    if (Array.isArray(slice.endpoints)) {
      const eps = slice.endpoints.filter((ep) => ep && !ignore.has(ep.tag));
      if (eps.length) nextSlice.endpoints = eps;
      else delete nextSlice.endpoints;
    }
    return nextSlice;
  }
  if (client === "clash") {
    return {
      ...slice,
      ...(Array.isArray(slice.proxies)
        ? { proxies: slice.proxies.filter((p) => p && !extraNodeNames.has(p.name)) }
        : {}),
      ...(Array.isArray(slice["proxy-groups"])
        ? {
            "proxy-groups": slice["proxy-groups"]
              .filter((g) => g && !omittedGroupNames.has(g.name))
              .map((g) =>
                Array.isArray(g.proxies)
                  ? { ...g, proxies: g.proxies.filter((p) => !ignore.has(p) && p !== "PROXY_NODE") }
                  : g,
              ),
          }
        : {}),
    };
  }
  if (!isObjectConfig(client)) {
    const out = {};
    for (const [k, v] of Object.entries(slice)) {
      const low = k.toLowerCase();
      if (low === "proxy" || low === "server_local") {
        out[k] = (v || []).filter((line) => !extraNodeNames.has(iniProxyLineName(client, line)));
      } else {
        out[k] = v;
      }
    }
    return out;
  }
  return slice;
}

function serializeSectionSlice(client, slice) {
  if (client === "clash") {
    return YAML.stringify(slice, { lineWidth: 0 }).trimEnd() + "\n";
  }
  if (isObjectConfig(client)) {
    return JSON.stringify(slice, null, 2) + "\n";
  }
  return (
    Object.entries(slice)
      .map(([k, v]) => (k ? "[" + k + "]\n" : "") + (v || []).join("\n"))
      .join("\n\n") + "\n"
  );
}

const SINGBOX_LIST_RULE_KEYS = new Set([
  "domain",
  "domain_suffix",
  "domain_keyword",
  "domain_regex",
  "ip_cidr",
  "rule_set",
  "protocol",
  "network",
  "process_name",
  "query_type",
  "port",
  "port_range",
  "sniffer",
  "answer",
]);

function normalizeSingboxRuleList(rules) {
  if (!Array.isArray(rules)) return rules;
  return rules.map((rule) => {
    if (!rule || typeof rule !== "object" || Array.isArray(rule)) return rule;
    const out = { ...rule };
    for (const key of SINGBOX_LIST_RULE_KEYS) {
      if (out[key] !== undefined && !Array.isArray(out[key])) {
        out[key] = [out[key]];
      }
    }
    return out;
  });
}

function normalizeCommaSpacingLine(line) {
  if (typeof line !== "string" || line.includes("\"") || line.includes("'")) return line;
  return line.split(",").map((part) => part.trim()).join(",");
}

function normalizeSectionForCompare(client, sec, value) {
  if (!value || typeof value !== "object") return value;
  if (isSingboxClient(client)) {
    if (sec === "rules" && value.route && Array.isArray(value.route.rules)) {
      return {
        ...value,
        route: { ...value.route, rules: normalizeSingboxRuleList(value.route.rules) },
      };
    }
    if (sec === "dns" && value.dns && Array.isArray(value.dns.rules)) {
      return {
        ...value,
        dns: { ...value.dns, rules: normalizeSingboxRuleList(value.dns.rules) },
      };
    }
    return value;
  }
  if (client === "clash" && sec === "rules" && Array.isArray(value.rules)) {
    return {
      ...value,
      rules: value.rules.map(normalizeCommaSpacingLine),
    };
  }
  if (client === "clash" && sec === "dns") {
    const key = "proxy-server-nameserver-policy";
    const policies = value.dns?.[key];
    if (policies && typeof policies === "object" && !Array.isArray(policies)) {
      const normalized = Object.fromEntries(
        Object.entries(policies).map(([domain, servers]) =>
          [domain, typeof servers === "string" ? [servers] : servers],
        ),
      );
      return { ...value, dns: { ...value.dns, [key]: normalized } };
    }
  }
  if (!isObjectConfig(client) && sec === "rules") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const low = k.toLowerCase();
      if ((low === "rule" || low === "filter_local") && Array.isArray(v)) {
        out[k] = v.map(normalizeCommaSpacingLine);
      } else {
        out[k] = v;
      }
    }
    return out;
  }
  return value;
}

function syncOneSection(client, sec, parsed, next, remoteSubscriptions, groupOptions, compiledBalancers) {
  if (client === "clash") syncClash(sec, parsed, next, remoteSubscriptions, groupOptions);
  else if (isSingboxClient(client))
    syncSingbox(sec, parsed, next, { ...(groupOptions || {}), isLx: isSingboxLx(client) });
  else if (client === "xray") syncXray(sec, parsed, next, compiledBalancers, groupOptions);
  else syncIni(client, sec, parsed, next, remoteSubscriptions, groupOptions);
}

function xrayBaselineBalancers(parsed, next) {
  const hasSourceBalancers = next.balancers?.some(
    (balancer) => balancer.includeSubscriptions?.length || balancer.includeNodes,
  );
  if (!parsed.routing?.balancers || !hasSourceBalancers) return undefined;
  return compile({ ...next, templateId: next.templateId || "custom" }, "xray", {
    mode: next.nodes?.length ? "full" : "template",
  }).config?.routing?.balancers;
}

export function syncSectionToConfig(
  client,
  section,
  text,
  currentConfig,
  remoteSubscriptions = [],
  options = {},
) {
  const locale = options.locale ?? getLocale();
  let parsed;
  try {
    parsed = parseConfigSection(client, section, text, locale);
  } catch (error) {
    return { errors: [error.message], config: currentConfig, exactMatch: false };
  }

  const next = structuredClone(currentConfig);
  const effectiveRemote = usesRemoteSubscriptions(client, next) ? remoteSubscriptions : [];
  const explicitMode = options.mode === "template" || options.mode === "full" ? options.mode : undefined;
  const clashProviders = client === "clash" && effectiveRemote.length &&
    (section === "groups" || fullConfigSections.has(section))
    ? prepareClashProviderSync(next, effectiveRemote, options.baselineText, text)
    : undefined;

  if (fullConfigSections.has(section)) {
    const fullOverrideKeys = Object.keys(next.sectionOverrides || {}).filter((key) =>
      fullConfigSections.has(key),
    );
    const hasFullOverride = fullOverrideKeys.length > 0;

    let baselineParsed = null;
    if (typeof options.baselineText === "string" && options.baselineText.trim()) {
      try {
        baselineParsed = parseConfigSection(client, section, options.baselineText, locale);
      } catch {
        baselineParsed = null;
      }
    }

    const sections = isObjectConfig(client) ? OBJECT_SECTIONS : INI_SECTIONS;
    const changedSections =
      !hasFullOverride && baselineParsed
        ? sections.filter(
            (sec) =>
              (sec === "groups" && clashProviders?.prefixEdited) ||
              !canonicalEqual(
                sliceParsedSection(client, parsed, sec),
                sliceParsedSection(client, baselineParsed, sec),
              ),
          )
        : [...sections];

    if (!changedSections.length) {
      return { errors: [], config: next, exactMatch: true, changedSections: [] };
    }

    if (hasFullOverride && next.sectionOverrides) {
      for (const key of fullOverrideKeys) delete next.sectionOverrides[key];
    }

    const extraNodeNames = extractExtraNodes(client, baselineParsed, currentConfig);
    const baselineGroupNames = extractBaselineGroupNames(client, baselineParsed);
    const omittedGroupNames = new Set(
      baselineGroupNames
        ? (currentConfig.groups || [])
            .filter(
              (g, idx) =>
                isEntryEnabled(currentConfig, "groups", g, idx) &&
                g?.omitWhenEmpty &&
                g.name &&
                !baselineGroupNames.has(g.name),
            )
            .map((g) => g.name)
        : [],
    );
    const groupOptions = { extraNodeNames, baselineGroupNames, mode: explicitMode, clashProviders };
    const compiledBalancers = client === "xray" ? xrayBaselineBalancers(parsed, next) : undefined;

    for (const sec of changedSections) {
      if (next.sectionOverrides) delete next.sectionOverrides[sec];
      syncOneSection(client, sec, parsed, next, effectiveRemote, groupOptions, compiledBalancers);
    }

    let compiled = null;
    const probeMode =
      explicitMode === "template"
        ? "template"
        : isSingboxClient(client) && !next.nodes?.length && extraNodeNames.size > 0
          ? "template"
          : explicitMode || (next.nodes?.length || effectiveRemote.length || excludesSubscriptionNodes(client, next) ? "full" : "template");
    try {
      const probe = structuredClone(next);
      if (!probe.templateId) probe.templateId = "custom";
      compiled = compile(probe, client, { mode: probeMode, remoteSubscriptions: effectiveRemote, locale });
    } catch {
      compiled = null;
    }

    let allExact = true;
    const hasSharedIniGeneral = client === "loon" || client === "shadowrocket";
    for (const sec of changedSections) {
      const parsedSlice = sliceParsedSection(client, parsed, sec);
      let secExact = false;
      if (compiled && !compiled.errors.length) {
        const extracted = extractConfigSection(compiled, client, sec);
        const expected = isObjectConfig(client)
          ? extracted.config || {}
          : parseIni(extracted.text || "");
        if (sec === "groups" && (extraNodeNames.size || omittedGroupNames.size)) {
          secExact = canonicalEqual(
            normalizeGroupsForCompare(client, expected, extraNodeNames, omittedGroupNames),
            normalizeGroupsForCompare(client, parsedSlice, extraNodeNames, omittedGroupNames),
          );
        } else {
          secExact = canonicalEqual(
            normalizeSectionForCompare(client, sec, expected),
            normalizeSectionForCompare(client, sec, parsedSlice),
          );
        }
      }
      if (secExact) {
        if (next.sectionOverrides) delete next.sectionOverrides[sec];
        continue;
      }
      allExact = false;
      // Avoid writing shared [General] into both general and dns overrides for Loon / Shadowrocket.
      if (hasSharedIniGeneral && sec === "dns" && changedSections.includes("general")) {
        const hostOnly = {};
        for (const [k, v] of Object.entries(parsedSlice)) {
          if (k.toLowerCase() !== "general") hostOnly[k] = v;
        }
        const compiledHost = {};
        if (compiled && !compiled.errors.length) {
          for (const [k, v] of Object.entries(parseIni(extractConfigSection(compiled, client, "dns").text || ""))) {
            if (k.toLowerCase() !== "general") compiledHost[k] = v;
          }
        }
        if (canonicalEqual(compiledHost, hostOnly)) continue;
        if (Object.keys(hostOnly).length) {
          (next.sectionOverrides ??= {})[sec] = serializeSectionSlice(client, hostOnly);
        }
        continue;
      }
      const sliceForOverride =
        sec === "groups" && extraNodeNames.size
          ? normalizeGroupsForCompare(client, parsedSlice, extraNodeNames, new Set())
          : parsedSlice;
      if (Object.keys(sliceForOverride).length) {
        (next.sectionOverrides ??= {})[sec] = serializeSectionSlice(client, sliceForOverride);
      }
    }

    return { errors: [], config: next, exactMatch: allExact, changedSections };
  }

  if (next.sectionOverrides) delete next.sectionOverrides[section];

  const compiledBalancers = client === "xray" ? xrayBaselineBalancers(parsed, next) : undefined;
  syncOneSection(client, section, parsed, next, effectiveRemote, { mode: explicitMode, clashProviders }, compiledBalancers);

  let exactMatch = false;
  try {
    const probe = structuredClone(next);
    if (!probe.templateId) probe.templateId = "custom";
    const mode =
      explicitMode || (probe.nodes?.length || effectiveRemote.length || excludesSubscriptionNodes(client, probe) ? "full" : "template");
    const compiled = compile(probe, client, { mode, remoteSubscriptions: effectiveRemote, locale });
    if (!compiled.errors.length) {
      const extracted = extractConfigSection(compiled, client, section);
      if (isObjectConfig(client)) {
        exactMatch = canonicalEqual(
          normalizeSectionForCompare(client, section, extracted.config || {}),
          normalizeSectionForCompare(client, section, parsed),
        );
      } else {
        const expected = parseIni(extracted.text || "");
        exactMatch = canonicalEqual(
          normalizeSectionForCompare(client, section, expected),
          normalizeSectionForCompare(client, section, parsed),
        );
      }
    }
  } catch {
    exactMatch = false;
  }

  return { errors: [], config: next, exactMatch };
}
