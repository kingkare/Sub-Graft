import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import {
  BUILTIN_TEMPLATE_NAMES,
  SUBSCRIPTION_ALL_ID,
  defaultClient,
  newRule,
} from "../shared/model.js";
import { parseIni } from "../shared/compiler/shared.js";
import { syncClash } from "../shared/section-sync/clash.js";
import { syncSingbox } from "../shared/section-sync/singbox.js";
import { syncIni } from "../shared/section-sync/ini.js";
import { buildXraySimplePreset, buildXrayTunPreset } from "./xray-client-simple-presets.mjs";
import { buildXrayRoutingPreset } from "./xray-client-routing-preset.mjs";
import { buildXrayServerPresets } from "./xray-server-presets.mjs";

const sections = ["general", "dns", "inbounds", "panel", "groups", "rules"];
const iniSections = ["general", "dns", "groups", "rules", "mitm"];
const defaultsDir = new URL("../../src/defaults/", import.meta.url);
const presetsDir = new URL("../../public/presets/", import.meta.url);
const read = (file) => readFileSync(new URL(file, defaultsDir), "utf8");
const sourceFile = (tag, url, fields = {}) => {
  const path = new URL(url).pathname.slice(1);
  return { tag, name: tag, path, ext: path.split(".").at(-1), url, ...fields };
};

function clashPreset(native, mode) {
  const config = defaultClient("clash");
  for (const section of sections) syncClash(section, native, config);
  for (const group of config.groups) {
    const raw = native["proxy-groups"].find((g) => g.name === group.name);
    if (raw["include-all"]) {
      group.includeSubscriptions = [SUBSCRIPTION_ALL_ID];
      if ((group.filter || group.excludeFilter) && !group.members.length) group.omitWhenEmpty = true;
    }
  }

  const providers = new Map(
    Object.entries(native["rule-providers"]).map(([tag, raw]) => [
      tag, sourceFile(tag, raw.url, { behavior: raw.behavior, proxy: raw.proxy, interval: raw.interval }),
    ]),
  );
  config.rules = native.rules.filter((line) => !line.startsWith("MATCH,")).map((line) => {
    const source = /^RULE-SET,([^,]+),([^,]+)(,no-resolve)?$/.exec(line);
    if (!source) return { ...newRule(), type: "custom", name: line.split(",")[0], values: line };
    const [, tag, policy, noResolve] = source;
    if (!providers.has(tag)) throw Error("缺少 Clash 规则集：" + tag);
    return {
      ...newRule(), type: "ruleset", name: tag, policy,
      sources: [providers.get(tag)], ...(noResolve ? { noResolve: true } : {}),
    };
  });
  const dnsKeys = [...native.dns["fake-ip-filter"], ...Object.keys(native.dns["nameserver-policy"])];
  config.nativeBase = {
    ruleProviders: [...providers.values()].filter((source) => dnsKeys.includes("rule-set:" + source.tag)),
  };
  config.templateId = mode;
  config.templateName = BUILTIN_TEMPLATE_NAMES[mode];
  return config;
}

function singboxPreset(native, clashGroups, mode) {
  const config = defaultClient("singbox");
  for (const section of sections) syncSingbox(section, native, config);
  config.ruleDownload = native.http_clients.find((c) => c.tag === native.route.default_http_client).detour;
  for (const group of config.groups) {
    if (!["select", "url-test"].includes(group.type) || group.members.length) continue;
    const clashGroup = clashGroups.find((g) => g.name === group.name);
    group.includeSubscriptions = [SUBSCRIPTION_ALL_ID];
    group.filter = clashGroup?.filter || "";
    group.excludeFilter = clashGroup?.excludeFilter || "";
    if (group.filter || group.excludeFilter) group.omitWhenEmpty = true;
    else group.requireMembers = true;
  }
  config.nativeBase = {
    http_clients: native.http_clients,
    route: { rule_set: native.route.rule_set, default_http_client: native.route.default_http_client },
  };
  const ruleSetTags = new Set(native.route.rule_set.map((s) => s.tag));
  for (const rule of native.route.rules) {
    for (const tag of [rule.rule_set].flat().filter(Boolean)) {
      if (!ruleSetTags.has(tag)) throw Error("缺少 sing-box 规则集：" + tag);
    }
  }
  delete config.nativeRouteAnchors;
  config.templateId = mode;
  config.templateName = BUILTIN_TEMPLATE_NAMES[mode];
  return config;
}

function iniPreset(client, text, mode) {
  const config = defaultClient(client);
  const parsed = parseIni(text);
  for (const section of iniSections) syncIni(client, section, parsed, config);
  for (const [idx, group] of config.groups.entries()) {
    if (idx === 0 && !group.includeSubscriptions?.length && group.members?.includes("PROXY")) {
      group.includeSubscriptions = [SUBSCRIPTION_ALL_ID];
    }
    if (group.filter && !group.members.length) group.omitWhenEmpty = true;
  }
  config.templateId = mode;
  config.templateName = BUILTIN_TEMPLATE_NAMES[mode];
  return config;
}

function xrayPresets() {
  const map = new Map([
    ["simple", buildXraySimplePreset()],
    ["routing", buildXrayRoutingPreset()],
    ["client-tun", buildXrayTunPreset()],
  ]);
  for (const [mode, config] of buildXrayServerPresets()) {
    map.set(mode, config);
  }
  return map;
}

export function buildAllPresets() {
  const outputs = new Map();
  for (const [mode, suffix] of [["simple", ""], ["routing", "-filter"]]) {
    const clash = clashPreset(YAML.parse(read("clash" + suffix + ".yaml")), mode);
    const singbox = singboxPreset(JSON.parse(read("singbox" + suffix + ".json")), clash.groups, mode);
    outputs.set(`clash-${mode}.json`, clash);
    outputs.set(`singbox-${mode}.json`, singbox);
    for (const client of ["loon", "quantumultx", "shadowrocket"]) {
      outputs.set(`${client}-${mode}.json`, iniPreset(client, read(client + suffix + ".conf"), mode));
    }
  }
  for (const [mode, config] of xrayPresets()) {
    outputs.set(`xray-${mode}.json`, config);
  }
  return outputs;
}

const serialize = (value) =>
  JSON.stringify(value, (key, item) => (key === "id" ? undefined : item), 2) + "\n";

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const outputs = buildAllPresets();
  const check = process.argv.includes("--check");
  if (!check) mkdirSync(presetsDir, { recursive: true });
  for (const [file, config] of outputs) {
    const target = new URL(file, presetsDir);
    const result = serialize(config);
    if (check) {
      let existing = "";
      try {
        existing = readFileSync(target, "utf8");
      } catch {
        throw Error("缺少内置预设文件：" + file + "，请运行 pnpm presets");
      }
      if (existing !== result) throw Error("内置预设已过期：" + file + "，请运行 pnpm presets");
    } else {
      writeFileSync(target, result, "utf8");
    }
  }
}
