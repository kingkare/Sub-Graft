import YAML from "yaml";
import { getLocale, tx } from "../i18n.js";
import {
  CLIENTS,
  SUBSCRIPTION_MANUAL_ID,
  activeClientConfig,
  excludesSubscriptionNodes,
  isEntryEnabled,
  isSingboxClient,
  isSingboxLx,
  lines,
  onlyManualNodes,
  usesRemoteSubscriptions,
  withoutRemoteNodes,
} from "../model.js";
import {
  configSectionHasKey,
  sharedSectionSubkeys,
} from "../section-meta.js";
import { isXrayNode, isXrayServerConfig, xrayConfig } from "../xray.js";
import {
  addExtensionComment,
  assertClashProxyDns,
  compileNodeRegex,
  createDisabledComments,
  customRules,
  deepMerge,
  enableNodeMatchCache,
  extractConfigSection,
  formatDuration,
  fullConfigSections,
  groupIncludedSubscriptions,
  groupSources,
  matchGroupNodes,
  members,
  mergeIni,
  parseConfigSection,
  parseDurationSeconds,
  parseIni,
  parseIniWithComments,
  parseJsonc,
  sectionError,
  sources,
  stringifyJsonWithComments,
  stringifyYamlWithComments,
  stripJsonComments,
  validateConf,
  validateConfigSection,
  validateConfigText,
  validateRuleSourceUrl,
} from "./shared.js";
import {
  assertSingbox115Config,
  validate,
  validateEditor,
  validatePublishedArtifact,
} from "./validate.js";
import { clashConfig, clashSubscriptions } from "./clash.js";
import { singboxConfig } from "./singbox.js";
import { formatIniRemoteProxyLine, iniConfig, iniRemoteSubscriptions } from "./ios.js";
import { formatNodeFile, mergeNodes, parseNodes } from "./nodes.js";

export {
  validateConfigText,
  parseConfigSection,
  validateConfigSection,
  extractConfigSection,
  fullConfigSections,
  deepMerge,
  customRules,
  validateConf,
  validate,
  validateEditor,
  validatePublishedArtifact,
  validateRuleSourceUrl,
  sources,
  parseIni,
  mergeIni,
  formatNodeFile,
  mergeNodes,
  parseNodes,
  stripJsonComments,
  parseJsonc,
  compileNodeRegex,
  formatDuration,
  parseDurationSeconds,
  groupIncludedSubscriptions,
  groupSources,
  matchGroupNodes,
  clashSubscriptions,
  iniRemoteSubscriptions,
  formatIniRemoteProxyLine,
};

function mergeFragments(config, c, client, locale = getLocale()) {
  const sections = Object.entries(c.nativeExtensionEntries || {})
    .flatMap(([section, entries]) =>
      (entries || []).map((entry) => [section, entry.values]),
    )
    .filter(([, v]) => String(v || "").trim());

  let next = config;
  for (const [section, fragment] of sections) {
    let extra;
    try {
      extra =
        client === "clash" ? YAML.parse(fragment) : parseJsonc(fragment, locale);
    } catch (err) {
      throw sectionError(section, err.message);
    }
    if (!extra || typeof extra !== "object" || Array.isArray(extra))
      throw sectionError(
        section,
        tx(
          "各配置页的原生扩展必须是对象片段",
          "Native extensions on each config page must be object fragments",
          locale,
        ),
      );
    try {
      next = deepMerge(next, extra, locale);
    } catch (err) {
      throw sectionError(section, err.message);
    }
  }
  return next;
}

function appendDisabledIniExtensions(text, rawConfig, client, locale = getLocale()) {
  const disabledEntries = [];
  for (const [sec, entries] of Object.entries(
    rawConfig?.nativeExtensionEntries || {},
  )) {
    for (const [idx, entry] of (entries || []).entries()) {
      if (isEntryEnabled(rawConfig, "extensions:" + sec, entry, idx)) continue;
      if (!String(entry?.values || "").trim()) continue;
      disabledEntries.push([sec, String(entry.values).trim()]);
    }
  }
  if (!disabledEntries.length) return text;
  const sections = parseIniWithComments(text, locale);
  const existingKeyFor = (name) =>
    Object.keys(sections).find((k) => k.toLowerCase() === name.toLowerCase()) ||
    name;
  const fallbackSectionFor = (sec) => {
    const q = client === "quantumultx";
    if (sec === "dns") return q ? "dns" : "General";
    if (sec === "rules") return q ? "filter_local" : "Rule";
    if (sec === "groups") return q ? "policy" : "Proxy Group";
    if (sec === "mitm")
      return q ? "rewrite_local" : client === "loon" ? "Rewrite" : "URL Rewrite";
    return q ? "general" : "General";
  };
  for (const [sec, values] of disabledEntries) {
    let parsed = null;
    try {
      parsed = parseIni(values, locale);
    } catch {
      parsed = null;
    }
    const names = parsed ? Object.keys(parsed).filter(Boolean) : [];
    if (names.length) {
      for (const name of names) {
        const key = existingKeyFor(name);
        sections[key] ??= [];
        for (const item of parsed[name]) {
          sections[key].push("# " + item);
        }
      }
      if (parsed[""]?.length) {
        const key = existingKeyFor(fallbackSectionFor(sec));
        sections[key] ??= [];
        for (const item of parsed[""]) {
          sections[key].push("# " + item);
        }
      }
    } else {
      const key = existingKeyFor(fallbackSectionFor(sec));
      sections[key] ??= [];
      for (const rawLine of values.split(/\r?\n/)) {
        if (rawLine.trim()) sections[key].push("# " + rawLine.trim());
      }
    }
  }
  return (
    Object.entries(sections)
      .map(([k, v]) => (k ? "[" + k + "]\n" : "") + v.join("\n"))
      .join("\n\n") + "\n"
  );
}

function clearOverriddenComments(comments, client, section) {
  if (!comments) return;
  if (fullConfigSections.has(section)) {
    comments.arrays.clear();
    comments.maps.clear();
    comments.extensions.clear();
    return;
  }
  comments.extensions.delete(section);
  const matchesPath = (pathKey) => {
    const parts = pathKey.split(".");
    const rootKey = parts[0];
    if (!configSectionHasKey(client, section, rootKey)) return false;
    const subkeys = sharedSectionSubkeys[client]?.[rootKey]?.[section];
    if (subkeys) {
      return parts.length > 1 && subkeys.includes(parts[1]);
    }
    return true;
  };
  for (const pathKey of [...comments.arrays.keys()]) {
    if (matchesPath(pathKey)) {
      comments.arrays.delete(pathKey);
    }
  }
  for (const pathKey of [...comments.maps.keys()]) {
    if (matchesPath(pathKey)) {
      comments.maps.delete(pathKey);
    }
  }
}

export function compile(
  rawInput,
  client,
  { mode = "template", remoteSubscriptions = [], locale = getLocale(), policy = {} } = {},
) {
  if (!Object.hasOwn(CLIENTS, client)) throw Error(tx("未知客户端", "Unknown client", locale));
  const rawConfig = rawInput;
  const c = activeClientConfig(rawConfig);
  remoteSubscriptions = usesRemoteSubscriptions(client, rawConfig) && mode === "full" ? remoteSubscriptions : [];
  const activeRemote = remoteSubscriptions.filter(
    ({ id }) => rawConfig?.remoteProviders?.[id]?.enabled !== false,
  );
  const clientManagedSubs = excludesSubscriptionNodes(client, rawConfig);
  if (mode === "template") {
    c.nodes = [];
    c.nodeWarnings = [];
  } else if (clientManagedSubs) {
    c.nodes = onlyManualNodes(c.nodes);
  } else {
    c.nodes = withoutRemoteNodes(c.nodes, remoteSubscriptions);
  }
  enableNodeMatchCache(c.nodes);
  const omittedGroups = new Set();
  if (mode === "full" && client !== "xray") {
    let changed = true;
    while (changed) {
      changed = false;
      const newlyOmitted = new Set();
      for (const group of c.groups) {
        const hasClientSubs =
          clientManagedSubs &&
          groupIncludedSubscriptions(group).some((id) => id !== SUBSCRIPTION_MANUAL_ID);
        if (
          !group.omitWhenEmpty ||
          hasClientSubs ||
          groupSources(group, activeRemote).length ||
          lines(group.use).length
        )
          continue;
        try {
          if (!members(group, c, locale).length) {
            newlyOmitted.add(group.name);
            omittedGroups.add(group.name);
          }
        } catch {
          // Group validation reports invalid filters.
        }
      }
      if (newlyOmitted.size) {
        changed = true;
        c.groups = c.groups.filter((group) => !newlyOmitted.has(group.name));
        for (const group of c.groups) {
          if (group.members) {
            group.members = group.members.filter((member) => !newlyOmitted.has(member));
          }
          if (group.defaultMember && newlyOmitted.has(group.defaultMember)) {
            group.defaultMember = "";
          }
        }
      }
    }
  }
  const report = validate(c, client, mode, {
    remoteSubscriptions: activeRemote,
    locale,
    policy,
  });
  if (report.errors.length)
    return { ...report, text: "", extension: CLIENTS[client].ext };
  try {
    const comments = createDisabledComments();
    let config, text;
    if (client === "clash") config = clashConfig(c, rawConfig, comments, remoteSubscriptions, mode, locale);
    else if (isSingboxClient(client))
      config = singboxConfig(c, rawConfig, comments, omittedGroups, locale, { isLx: isSingboxLx(client) });
    else if (client === "xray")
      config = xrayConfig(c, { customRules, rawConfig, comments, mode, locale });
    else text = iniConfig(c, client, rawConfig, remoteSubscriptions, mode, locale);

    if (config) {
      config = mergeFragments(config, c, client, locale);
      for (const [sec, entries] of Object.entries(
        rawConfig?.nativeExtensionEntries || {},
      )) {
        for (const [idx, entry] of (entries || []).entries()) {
          if (isEntryEnabled(rawConfig, "extensions:" + sec, entry, idx))
            continue;
          if (!String(entry?.values || "").trim()) continue;
          addExtensionComment(comments, sec, entry.values);
        }
      }
      for (const [section, value] of Object.entries(c.sectionOverrides || {})) {
        const extra = parseConfigSection(client, section, value, locale);
        clearOverriddenComments(comments, client, section);
        if (fullConfigSections.has(section)) config = extra;
        else {
          for (const key of Object.keys(config)) {
            if (!configSectionHasKey(client, section, key)) continue;
            const subkeys = sharedSectionSubkeys[client]?.[key]?.[section];
            if (
              subkeys &&
              config[key] &&
              typeof config[key] === "object" &&
              !Array.isArray(config[key])
            ) {
              for (const sub of subkeys) delete config[key][sub];
              if (!Object.keys(config[key]).length) delete config[key];
            } else {
              delete config[key];
            }
          }
          for (const [key, val] of Object.entries(extra)) {
            const subkeys = sharedSectionSubkeys[client]?.[key]?.[section];
            if (
              subkeys &&
              val &&
              typeof val === "object" &&
              !Array.isArray(val)
            ) {
              config[key] = { ...(config[key] || {}), ...val };
            } else {
              config[key] = val;
            }
          }
        }
      }
      if (client === "clash") assertClashProxyDns(config, locale);
      if (client === "xray") {
        const tags = (config.outbounds || [])
          .map((node) => node?.tag)
          .filter(Boolean);
        if (new Set(tags).size !== tags.length)
          throw sectionError("groups", tx("Xray 出站标签重复", "Duplicate Xray outbound tags", locale));
        if (mode === "full" && !isXrayServerConfig(c) && !(config.outbounds || []).some(isXrayNode)) {
          const msg = tx(
            "当前尚未导入 Xray 节点，已生成不含代理节点的完整配置。",
            "No Xray nodes have been imported yet; generated a full config without proxy nodes.",
            locale,
          );
          if (!report.warnings.includes(msg)) {
            report.warnings.push(msg);
            (report.warningDetails ??= []).push({
              message: msg,
              section: "preview",
            });
          }
        }
      }
      if (isSingboxClient(client)) {
        assertSingbox115Config(config, locale);
      }
      text =
        client === "clash"
          ? stringifyYamlWithComments(config, comments, { client })
          : stringifyJsonWithComments(config, comments, { client }) + "\n";
    } else {
      for (const [section, fragment] of Object.entries(
        c.nativeExtensionEntries || {},
      )
        .flatMap(([sec, entries]) =>
          (entries || []).map((entry) => [sec, entry.values]),
        )
        .filter(([, v]) => String(v || "").trim())) {
        try {
          text = mergeIni(text, fragment, locale);
        } catch (err) {
          throw sectionError(section, err.message);
        }
      }
      text = appendDisabledIniExtensions(text, rawConfig, client, locale);
      const overrideEntries = Object.entries(c.sectionOverrides || {});
      if (overrideEntries.length) {
        let sections = parseIniWithComments(text, locale);
        const sharedGeneral = client === "loon" || client === "shadowrocket";
        for (const [section, value] of overrideEntries) {
          const extra = parseConfigSection(client, section, value, locale);
          if (fullConfigSections.has(section)) {
            sections = Object.assign(Object.create(null), extra);
          } else {
            const extraHasGeneral = Object.keys(extra).some(
              (k) => k.toLowerCase() === "general",
            );
            const nextSections = Object.create(null);
            for (const [name, vals] of Object.entries(sections)) {
              if (
                sharedGeneral &&
                section === "dns" &&
                name.toLowerCase() === "general" &&
                !extraHasGeneral
              ) {
                nextSections[name] = vals;
                continue;
              }
              if (!configSectionHasKey(client, section, name)) {
                nextSections[name] = vals;
              }
            }
            Object.assign(nextSections, extra);
            sections = nextSections;
          }
        }
        text =
          Object.entries(sections)
            .map(
              ([name, values]) =>
                (name ? "[" + name + "]\n" : "") + values.join("\n"),
            )
            .join("\n\n") + "\n";
      }
    }
    if (mode === "template" && client === "clash")
      text = tx("# 无订阅节点的基础模板\n", "# Base template without subscription nodes\n", locale) + text;
    const output = { ...report, text, extension: CLIENTS[client].ext, config };
    if (config) {
      Object.defineProperty(output, "_disabledComments", {
        value: comments,
        enumerable: false,
      });
    }
    return output;
  } catch (e) {
    const detail = { message: e.message, section: e.section || "" };
    return {
      ...report,
      errors: [e.message],
      errorDetails: [detail],
      text: "",
      extension: CLIENTS[client].ext,
    };
  }
}

export function compileSection(
  rawInput,
  client,
  section,
  { remoteSubscriptions = [], locale = getLocale() } = {},
) {
  if (!Object.hasOwn(CLIENTS, client)) throw Error(tx("未知客户端", "Unknown client", locale));
  const effectiveRemote =
    ["groups", "preview"].includes(section) && usesRemoteSubscriptions(client, rawInput)
      ? remoteSubscriptions
      : [];
  const mode =
    rawInput?.nodes?.length || effectiveRemote.length || excludesSubscriptionNodes(client, rawInput)
      ? "full"
      : "template";
  const result = compile(rawInput, client, { mode, remoteSubscriptions: effectiveRemote, locale });
  return extractConfigSection(result, client, String(section || ""), locale);
}
