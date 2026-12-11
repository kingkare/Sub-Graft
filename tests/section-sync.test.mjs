import test from "node:test";
import assert from "node:assert/strict";
import { createPreset } from "../src/server/presets.mjs";
import { compile, extractConfigSection, parseIni } from "../src/shared/compiler.js";
import {
  defaultClient,
  entryStateKey,
  isEntryEnabled,
  newClashListener,
  newRule,
  newSingboxInbound,
  newXrayExtraInbound,
} from "../src/shared/model.js";
import { syncSectionToConfig } from "../src/shared/section-sync.js";

test("sing-box fixed members survive section sync and later subscription growth", () => {
  const config = defaultClient("singbox");
  const node = (tag) => ({ type: "socks", tag, server: "node.example", server_port: 1080, _subIds: ["feed"] });
  config.nodes = [node("First")];
  config.groups.push({ id: "fixed", name: "Fixed", type: "select", includeSubscriptions: [], members: ["First", "PROXY"] });
  const original = compile(config, "singbox", { mode: "full" });
  assert.deepEqual(original.errors, []);
  const section = extractConfigSection(original, "singbox", "groups");
  const synced = syncSectionToConfig("singbox", "groups", section.text, config, [], { mode: "full" });
  assert.deepEqual(synced.errors, []);
  const fixed = synced.config.groups.find(({ name }) => name === "Fixed");
  assert.deepEqual(fixed.includeSubscriptions, []);
  assert.deepEqual(fixed.members, ["First", "PROXY"]);
  synced.config.nodes.push(node("Second"));
  const rebuilt = compile(synced.config, "singbox", { mode: "full" });
  assert.deepEqual(rebuilt.errors, []);
  assert.deepEqual(rebuilt.config.outbounds.find(({ tag }) => tag === "Fixed").outbounds, ["First", "PROXY"]);
});

test("full preview sync clears stale sectionOverrides.preview across clients and reconciles all sections", () => {
  // Clash: stale preview override differs in general + inbounds; edit general only
  const clash = createPreset("clash", "routing");
  const clashBase = compile(clash, "clash", { mode: "template" });
  assert.deepEqual(clashBase.errors, []);
  clash.sectionOverrides = {
    preview: clashBase.text
      .replace("log-level: info", "log-level: warning")
      .replace("mtu: 9000", "mtu: 1400"),
  };
  const clashWithOverride = compile(clash, "clash", { mode: "template" });
  assert.match(clashWithOverride.text, /log-level: warning/);
  assert.match(clashWithOverride.text, /mtu: 1400/);

  const clashEdited = clashWithOverride.text.replace("log-level: warning", "log-level: debug");
  const clashSynced = syncSectionToConfig("clash", "preview", clashEdited, clash, [], {
    baselineText: clashWithOverride.text,
    mode: "template",
  });
  assert.deepEqual(clashSynced.errors, []);
  assert.equal(clashSynced.exactMatch, true);
  assert.deepEqual(clashSynced.config.sectionOverrides, {});
  assert.equal(clashSynced.config.logLevel, "debug");
  assert.equal(clashSynced.config.inbound.mtu, 1400);
  const clashRecompiled = compile(clashSynced.config, "clash", { mode: "template" });
  assert.deepEqual(clashRecompiled.errors, []);
  assert.equal(clashRecompiled.config["log-level"], "debug");
  assert.equal(clashRecompiled.config.tun.mtu, 1400);

  // sing-box: stale preview override + uncached remote node + omitWhenEmpty regional groups
  const sb = createPreset("singbox", "routing");
  const sbWithRemote = structuredClone(sb);
  sbWithRemote.nodes = [
    {
      type: "vless",
      tag: "Remote-HK-01",
      server: "203.0.113.1",
      server_port: 443,
      uuid: "00000000-0000-0000-0000-000000000001",
    },
  ];
  const sbBase = compile(sbWithRemote, "singbox", { mode: "full" });
  assert.deepEqual(sbBase.errors, []);
  const sbOverrideObj = JSON.parse(sbBase.text);
  sbOverrideObj.log.level = "warn";
  const sbOverrideText = JSON.stringify(sbOverrideObj, null, 2) + "\n";
  sb.sectionOverrides = { preview: sbOverrideText };
  const sbEditedObj = structuredClone(sbOverrideObj);
  sbEditedObj.log.level = "debug";
  const sbSynced = syncSectionToConfig("singbox", "preview", JSON.stringify(sbEditedObj, null, 2), sb, [], {
    baselineText: sbOverrideText,
    mode: "full",
  });
  assert.deepEqual(sbSynced.errors, []);
  assert.equal(sbSynced.exactMatch, true);
  assert.deepEqual(sbSynced.config.sectionOverrides, {});
  assert.equal(sbSynced.config.logLevel, "debug");
  assert.equal(sbSynced.config.groups.some((g) => g.name === "Remote-HK-01"), false);
  assert.equal(sbSynced.config.groups.some((g) => g.name === "🇯🇵 JP"), true);

  // Loon (INI): stale preview override clears cleanly on full preview edit
  const loon = createPreset("loon", "simple");
  const loonBase = compile(loon, "loon", { mode: "template" });
  assert.deepEqual(loonBase.errors, []);
  loon.sectionOverrides = {
    preview: loonBase.text.replace("test-timeout = 3", "test-timeout = 5"),
  };
  const loonWithOverride = compile(loon, "loon", { mode: "template" });
  const loonEdited = loonWithOverride.text.replace("test-timeout = 5", "test-timeout = 9");
  const loonSynced = syncSectionToConfig("loon", "preview", loonEdited, loon, [], {
    baselineText: loonWithOverride.text,
    mode: "template",
  });
  assert.deepEqual(loonSynced.errors, []);
  assert.equal(loonSynced.exactMatch, true);
  assert.deepEqual(loonSynced.config.sectionOverrides, {});
  assert.equal(loonSynced.config.general.testTimeout, 9);

  // Xray: stale preview override under other fullConfigSections key clears too
  const xr = createPreset("xray", "simple");
  const xrBase = compile(xr, "xray", { mode: "template" });
  assert.deepEqual(xrBase.errors, []);
  const xrOverrideObj = JSON.parse(xrBase.text);
  xrOverrideObj.log.loglevel = "error";
  xr.sectionOverrides = {
    preview: JSON.stringify(xrOverrideObj, null, 2) + "\n",
    settings: JSON.stringify(xrOverrideObj, null, 2) + "\n",
  };
  const xrEditedObj = structuredClone(xrOverrideObj);
  xrEditedObj.log.loglevel = "debug";
  const xrSynced = syncSectionToConfig("xray", "preview", JSON.stringify(xrEditedObj, null, 2), xr, [], {
    baselineText: JSON.stringify(xrOverrideObj, null, 2),
    mode: "template",
  });
  assert.deepEqual(xrSynced.errors, []);
  assert.equal(xrSynced.exactMatch, true);
  assert.deepEqual(xrSynced.config.sectionOverrides, {});
  assert.equal(xrSynced.config.logLevel, "debug");
});

test("full preview sync migrates custom unmapped fields out of sectionOverrides.preview, handles no-op sync, and rolls back on parse error", () => {
  const clash = createPreset("clash", "routing");
  const base = compile(clash, "clash", { mode: "template" });
  assert.deepEqual(base.errors, []);
  const overrideText = base.text
    .replace("log-level: info", "log-level: warning\ncustom-extra: true")
    .replace("mtu: 9000", "mtu: 1450");
  clash.sectionOverrides = { preview: overrideText };
  const withOverride = compile(clash, "clash", { mode: "template" });

  // 1) Parse error keeps currentConfig and its sectionOverrides.preview untouched
  const broken = syncSectionToConfig("clash", "preview", "log-level: [unterminated", clash, [], {
    baselineText: withOverride.text,
    mode: "template",
  });
  assert.ok(broken.errors.length > 0);
  assert.equal(broken.exactMatch, false);
  assert.equal(broken.config.sectionOverrides.preview, overrideText);
  assert.equal(clash.sectionOverrides.preview, overrideText);

  // 2) Keeping custom-extra clears preview override and narrows override to general only
  const editedKeepCustom = withOverride.text.replace("log-level: warning", "log-level: debug");
  const partialSynced = syncSectionToConfig("clash", "preview", editedKeepCustom, clash, [], {
    baselineText: withOverride.text,
    mode: "template",
  });
  assert.deepEqual(partialSynced.errors, []);
  assert.equal(partialSynced.exactMatch, false);
  assert.equal(partialSynced.config.sectionOverrides.preview, undefined);
  assert.ok(partialSynced.config.sectionOverrides.general);
  assert.equal(partialSynced.config.sectionOverrides.inbounds, undefined);
  assert.equal(partialSynced.config.logLevel, "debug");
  assert.equal(partialSynced.config.inbound.mtu, 1450);

  // 3) Removing custom-extra clears the remaining general override completely
  const cleanedText = compile(partialSynced.config, "clash", { mode: "template" }).text.replace(
    "custom-extra: true\n",
    "",
  );
  const cleanedSynced = syncSectionToConfig("clash", "preview", cleanedText, partialSynced.config, [], {
    baselineText: compile(partialSynced.config, "clash", { mode: "template" }).text,
    mode: "template",
  });
  assert.deepEqual(cleanedSynced.errors, []);
  assert.equal(cleanedSynced.exactMatch, true);
  assert.deepEqual(cleanedSynced.config.sectionOverrides, {});

  // 4) Re-syncing unchanged clean text still clears a stale sectionOverrides.preview
  const stale = createPreset("clash", "simple");
  const staleBase = compile(stale, "clash", { mode: "template" });
  stale.sectionOverrides = { preview: staleBase.text };
  const noopSynced = syncSectionToConfig("clash", "preview", staleBase.text, stale, [], {
    baselineText: staleBase.text,
    mode: "template",
  });
  assert.deepEqual(noopSynced.errors, []);
  assert.equal(noopSynced.exactMatch, true);
  assert.deepEqual(noopSynced.config.sectionOverrides, {});
});

test("sing-box section-sync preserves default disabled tun inbound and disabled DNS, group, and route entries while keeping exactMatch", () => {
  const sb = defaultClient("singbox");
  sb.templateId = "custom";
  const disabledServer = { id: "sb-dns-off", tag: "disabled-dns", type: "udp", server: "9.9.9.9" };
  const disabledDnsRule = {
    id: "sb-dns-rule-off",
    type: "domain",
    values: "disabled-dns.example",
    server: sb.dns.final,
    action: "reject",
  };
  const disabledGroup = {
    id: "sb-grp-off",
    name: "Disabled Group",
    type: "select",
    includeSubscriptions: [],
    members: ["DIRECT"],
  };
  const disabledRule = {
    ...newRule(),
    id: "sb-rule-off",
    name: "Disabled Rule",
    type: "domain",
    values: "disabled-route.example",
    policy: "DIRECT",
    enabled: false,
  };
  const disabledRuleset = {
    ...newRule(),
    id: "sb-rs-off",
    name: "Disabled Ruleset",
    type: "ruleset",
    sources: [
      {
        tag: "geosite-disabled",
        name: "geosite-disabled",
        path: "geosite-disabled.srs",
        ext: "srs",
        url: "https://raw.githubusercontent.com/SagerNet/sing-geosite/rule-set/geosite-category-ads-all.srs",
      },
    ],
    policy: "REJECT",
  };
  const activeRule = {
    ...newRule(),
    id: "sb-rule-on",
    name: "Active Rule",
    type: "domain",
    values: "active-route.example",
    policy: "DIRECT",
  };
  sb.dns.servers.unshift(disabledServer);
  sb.dns.rules = [
    disabledDnsRule,
    { id: "sb-dns-rule-on", type: "domain", values: "active-dns.example", server: sb.dns.final, action: "" },
  ];
  sb.groups.splice(1, 0, disabledGroup);
  sb.rules = [disabledRule, activeRule, disabledRuleset];
  Object.assign(sb.entryEnabled, {
    [entryStateKey("dns.servers", disabledServer)]: false,
    [entryStateKey("dns.rules", disabledDnsRule)]: false,
    [entryStateKey("groups", disabledGroup)]: false,
    [entryStateKey("rules", disabledRuleset)]: false,
  });

  const compiled = compile(sb, "singbox", { mode: "template" });
  assert.deepEqual(compiled.errors, []);

  // Single-section inbounds edit: change mixed-in port -> disabled tun-in survives
  const inbSec = extractConfigSection(compiled, "singbox", "inbounds");
  const inbObj = structuredClone(inbSec.config);
  inbObj.inbounds[0].listen_port = 7899;
  const inbSynced = syncSectionToConfig("singbox", "inbounds", JSON.stringify(inbObj, null, 2), sb, [], {
    mode: "template",
  });
  assert.deepEqual(inbSynced.errors, []);
  assert.equal(inbSynced.exactMatch, true);
  assert.equal(inbSynced.config.inbounds.length, 2);
  assert.equal(inbSynced.config.inbounds[0].port, 7899);
  assert.equal(inbSynced.config.inbounds[1].tag, "tun-in");
  assert.equal(inbSynced.config.inbounds[1].enabled, false);

  // Uncommenting tun-in re-enables it in place without creating duplicates
  const inbRecompiled = extractConfigSection(
    compile(inbSynced.config, "singbox", { mode: "template" }),
    "singbox",
    "inbounds",
  );
  const uncommentedTun = inbRecompiled.text
    .replace(/\n(\s*)\/\/\s*/g, "\n$1")
    .replace(/\}\n(\s*)\{/, "},\n$1{");
  const tunEnabled = syncSectionToConfig("singbox", "inbounds", uncommentedTun, inbSynced.config, [], {
    mode: "template",
  });
  assert.deepEqual(tunEnabled.errors, []);
  assert.equal(tunEnabled.exactMatch, true);
  assert.equal(tunEnabled.config.inbounds.length, 2);
  assert.equal(tunEnabled.config.inbounds[1].tag, "tun-in");
  assert.equal(tunEnabled.config.inbounds[1].enabled, true);

  // Full preview edit touching dns, inbounds, groups, rules -> every disabled entry survives & exactMatch stays true
  const fullObj = structuredClone(compiled.config);
  fullObj.inbounds[0].listen_port = 7898;
  fullObj.dns.rules[0].domain = ["edited-dns.example"];
  fullObj.outbounds.find((o) => o.tag === "PROXY").type = "selector";
  fullObj.route.rules[0].domain = ["edited-route.example"];
  const fullSynced = syncSectionToConfig("singbox", "preview", JSON.stringify(fullObj, null, 2), sb, [], {
    mode: "template",
  });
  assert.deepEqual(fullSynced.errors, []);
  assert.equal(fullSynced.exactMatch, true);
  assert.deepEqual(fullSynced.config.sectionOverrides, {});
  assert.equal(fullSynced.config.inbounds.find((x) => x.tag === "tun-in")?.enabled, false);
  assert.equal(fullSynced.config.dns.servers[0].id, "sb-dns-off");
  assert.equal(isEntryEnabled(fullSynced.config, "dns.servers", fullSynced.config.dns.servers[0], 0), false);
  assert.equal(fullSynced.config.dns.rules[0].id, "sb-dns-rule-off");
  assert.equal(isEntryEnabled(fullSynced.config, "dns.rules", fullSynced.config.dns.rules[0], 0), false);
  assert.equal(fullSynced.config.groups.some((g) => g.id === "sb-grp-off"), true);
  assert.equal(fullSynced.config.rules[0].id, "sb-rule-off");
  assert.equal(fullSynced.config.rules[0].enabled, false);
  assert.equal(fullSynced.config.rules[2].id, "sb-rs-off");
  assert.equal(fullSynced.config.rules[2].sources[0].tag, "geosite-disabled");
  assert.equal(isEntryEnabled(fullSynced.config, "rules", fullSynced.config.rules[2], 2), false);

  // Uncommenting a disabled entryEnabled rule clears entryEnabled and avoids duplicate
  const uncommentRuleObj = structuredClone(extractConfigSection(compiled, "singbox", "rules").config);
  uncommentRuleObj.route.rules.unshift({ domain: ["disabled-route.example"], outbound: "DIRECT" });
  const ruleReenabled = syncSectionToConfig(
    "singbox",
    "rules",
    JSON.stringify(uncommentRuleObj, null, 2),
    sb,
    [],
    { mode: "template" },
  );
  assert.deepEqual(ruleReenabled.errors, []);
  assert.equal(ruleReenabled.exactMatch, true);
  assert.equal(
    ruleReenabled.config.rules.filter((r) => r.values === "disabled-route.example").length,
    1,
  );
  assert.equal(
    isEntryEnabled(
      ruleReenabled.config,
      "rules",
      ruleReenabled.config.rules.find((r) => r.values === "disabled-route.example"),
      0,
    ),
    true,
  );
});

test("Clash section-sync preserves disabled DNS text servers, policies, listeners, groups, and rules without ID stealing", () => {
  const clash = defaultClient("clash");
  clash.templateId = "custom";
  clash.dns.nameservers = "223.5.5.5\n119.29.29.29\n8.8.8.8";
  const disabledPolicy = { id: "cl-pol-off", domains: "+.disabled.example", servers: "1.1.1.1" };
  const activePolicy = { id: "cl-pol-on", domains: "+.active.example", servers: "223.5.5.5" };
  clash.dns.policies = [disabledPolicy, activePolicy];
  const disabledListener = { ...newClashListener("socks", 1), id: "cl-lis-off", name: "muted-socks", enabled: false };
  clash.listeners = [disabledListener];
  const disabledGroup = {
    id: "cl-grp-off",
    name: "Muted Group",
    type: "select",
    includeSubscriptions: [],
    members: ["DIRECT"],
  };
  clash.groups.push(disabledGroup);
  const disabledRule = {
    ...newRule(),
    id: "cl-rule-off",
    type: "domain",
    values: "muted.example",
    policy: "DIRECT",
    enabled: false,
  };
  const activeRule = {
    ...newRule(),
    id: "cl-rule-on",
    type: "domain",
    values: "active.example",
    policy: "DIRECT",
  };
  clash.rules = [disabledRule, activeRule];
  Object.assign(clash.entryEnabled, {
    [entryStateKey("dns.textServers:dns.nameservers", "119.29.29.29", 1)]: false,
    [entryStateKey("dns.policies", disabledPolicy)]: false,
    [entryStateKey("groups", disabledGroup)]: false,
  });

  const compiled = compile(clash, "clash", { mode: "template" });
  assert.deepEqual(compiled.errors, []);

  // DNS edit: disabled policy at index 0 must NOT have its ID stolen by active policy
  const dnsSec = extractConfigSection(compiled, "clash", "dns");
  const editedDns = dnsSec.text.replace("8.8.8.8", "1.1.1.1");
  const dnsSynced = syncSectionToConfig("clash", "dns", editedDns, clash, [], { mode: "template" });
  assert.deepEqual(dnsSynced.errors, []);
  assert.equal(dnsSynced.exactMatch, true);
  assert.ok(dnsSynced.config.dns.nameservers.includes("119.29.29.29"));
  assert.equal(
    isEntryEnabled(dnsSynced.config, "dns.textServers:dns.nameservers", "119.29.29.29", 1),
    false,
  );
  assert.equal(dnsSynced.config.dns.policies.length, 2);
  assert.equal(dnsSynced.config.dns.policies[0].id, "cl-pol-off");
  assert.equal(dnsSynced.config.dns.policies[1].id, "cl-pol-on");
  assert.equal(isEntryEnabled(dnsSynced.config, "dns.policies", dnsSynced.config.dns.policies[0], 0), false);
  assert.equal(isEntryEnabled(dnsSynced.config, "dns.policies", dnsSynced.config.dns.policies[1], 1), true);

  // Inbounds edit when ALL listeners are disabled (no listeners key in YAML)
  const inbSec = extractConfigSection(compiled, "clash", "inbounds");
  const editedInb = inbSec.text.replace("mixed-port: 7890", "mixed-port: 7895");
  const inbSynced = syncSectionToConfig("clash", "inbounds", editedInb, clash, [], { mode: "template" });
  assert.deepEqual(inbSynced.errors, []);
  assert.equal(inbSynced.exactMatch, true);
  assert.equal(inbSynced.config.inbound.port, 7895);
  assert.equal(inbSynced.config.listeners.length, 1);
  assert.equal(inbSynced.config.listeners[0].id, "cl-lis-off");
  assert.equal(inbSynced.config.listeners[0].enabled, false);

  // Full preview edit preserves disabled group, rule, listener, DNS policy, DNS text server
  const editedFull = compiled.text
    .replace("log-level: info", "log-level: debug")
    .replace("DOMAIN,active.example,DIRECT", "DOMAIN,active-edited.example,DIRECT");
  const fullSynced = syncSectionToConfig("clash", "preview", editedFull, clash, [], { mode: "template" });
  assert.deepEqual(fullSynced.errors, []);
  assert.equal(fullSynced.exactMatch, true);
  assert.deepEqual(fullSynced.config.sectionOverrides, {});
  assert.equal(fullSynced.config.groups.some((g) => g.id === "cl-grp-off"), true);
  assert.equal(fullSynced.config.rules[0].id, "cl-rule-off");
  assert.equal(fullSynced.config.rules[0].enabled, false);
  assert.equal(fullSynced.config.rules[1].values, "active-edited.example");

  // Uncommenting disabled DNS server clears its entryEnabled flag
  const uncommentDns = dnsSec.text.replace("# - 119.29.29.29", "- 119.29.29.29");
  const dnsReenabled = syncSectionToConfig("clash", "dns", uncommentDns, clash, [], { mode: "template" });
  assert.deepEqual(dnsReenabled.errors, []);
  assert.equal(dnsReenabled.exactMatch, true);
  assert.equal(
    isEntryEnabled(dnsReenabled.config, "dns.textServers:dns.nameservers", "119.29.29.29", 1),
    true,
  );
});

test("Xray section-sync preserves disabled DNS servers, extraInbounds, balancers, and rules", () => {
  const xr = createPreset("xray", "simple");
  const disabledDns = { id: "xr-dns-off", address: "9.9.9.9", port: "", domains: "", tag: "" };
  const disabledExtra = { ...newXrayExtraInbound("socks", 1), id: "xr-extra-off", tag: "extra-socks", enabled: false };
  const disabledBalancer = { id: "xr-bal-off", tag: "bal-off", selector: "DIRECT", strategy: "random", fallbackTag: "" };
  const disabledRule = {
    ...newRule(),
    id: "xr-rule-off",
    type: "domain",
    values: "muted-xr.example",
    policy: "DIRECT",
    enabled: false,
  };
  xr.dns.servers = [disabledDns, ...(xr.dns.servers || [])];
  xr.extraInbounds = [disabledExtra];
  xr.balancers = [disabledBalancer];
  xr.rules = [disabledRule, ...(xr.rules || [])];
  Object.assign(xr.entryEnabled, {
    [entryStateKey("dns.servers", disabledDns)]: false,
    [entryStateKey("balancers", disabledBalancer)]: false,
  });

  const compiled = compile(xr, "xray", { mode: "template" });
  assert.deepEqual(compiled.errors, []);

  // DNS section: disabled server at index 0 survives and active server keeps active ID
  const dnsObj = structuredClone(extractConfigSection(compiled, "xray", "dns").config);
  const dnsSynced = syncSectionToConfig("xray", "dns", JSON.stringify(dnsObj, null, 2), xr, [], {
    mode: "template",
  });
  assert.deepEqual(dnsSynced.errors, []);
  assert.equal(dnsSynced.exactMatch, true);
  assert.equal(dnsSynced.config.dns.servers[0].id, "xr-dns-off");
  assert.equal(isEntryEnabled(dnsSynced.config, "dns.servers", dnsSynced.config.dns.servers[0], 0), false);
  assert.equal(isEntryEnabled(dnsSynced.config, "dns.servers", dnsSynced.config.dns.servers[1], 1), true);

  // Inbounds section: disabled extraInbound survives
  const inbObj = structuredClone(extractConfigSection(compiled, "xray", "inbounds").config);
  inbObj.inbounds[0].port = 10880;
  const inbSynced = syncSectionToConfig("xray", "inbounds", JSON.stringify(inbObj, null, 2), xr, [], {
    mode: "template",
  });
  assert.deepEqual(inbSynced.errors, []);
  assert.equal(inbSynced.exactMatch, true);
  assert.equal(inbSynced.config.inbound.socksPort, 10880);
  assert.equal(inbSynced.config.extraInbounds.length, 1);
  assert.equal(inbSynced.config.extraInbounds[0].id, "xr-extra-off");
  assert.equal(inbSynced.config.extraInbounds[0].enabled, false);

  // Groups section when all balancers are disabled (no routing.balancers emitted)
  const grpObj = structuredClone(extractConfigSection(compiled, "xray", "groups").config);
  const grpSynced = syncSectionToConfig("xray", "groups", JSON.stringify(grpObj, null, 2), xr, [], {
    mode: "template",
  });
  assert.deepEqual(grpSynced.errors, []);
  assert.equal(grpSynced.exactMatch, true);
  assert.equal(grpSynced.config.balancers.length, 1);
  assert.equal(grpSynced.config.balancers[0].id, "xr-bal-off");
  assert.equal(isEntryEnabled(grpSynced.config, "balancers", grpSynced.config.balancers[0], 0), false);

  // Rules section preserves disabled rule
  const rulesObj = structuredClone(extractConfigSection(compiled, "xray", "rules").config);
  const rulesSynced = syncSectionToConfig("xray", "rules", JSON.stringify(rulesObj, null, 2), xr, [], {
    mode: "template",
  });
  assert.deepEqual(rulesSynced.errors, []);
  assert.equal(rulesSynced.exactMatch, true);
  assert.equal(rulesSynced.config.rules[0].id, "xr-rule-off");
  assert.equal(rulesSynced.config.rules[0].enabled, false);
});

test("iOS section-sync preserves disabled DNS servers, groups, rules, MITM hostnames, and MITM rewrite extensions", () => {
  for (const client of ["loon", "quantumultx", "shadowrocket"]) {
    const cfg = createPreset(client, "simple");
    cfg.dns.servers = client === "quantumultx" ? "223.5.5.5\n119.29.29.29" : "223.5.5.5, 119.29.29.29";
    if (client === "shadowrocket") {
      cfg.dns.fallback = "8.8.8.8, 1.1.1.1";
    }
    const disabledGroup = {
      id: client + "-grp-off",
      name: "Muted Group",
      type: "select",
      includeSubscriptions: [],
      members: ["DIRECT"],
    };
    cfg.groups.push(disabledGroup);
    const disabledRule = {
      ...newRule(),
      id: client + "-rule-off",
      type: "domain",
      values: "muted-ios.example",
      policy: "DIRECT",
      enabled: false,
    };
    cfg.rules.unshift(disabledRule);
    cfg.mitm.enabled = true;
    cfg.mitm.hostname = "active-mitm.example\nmuted-mitm.example";
    const rewriteSection =
      client === "loon" ? "[Rewrite]" : client === "quantumultx" ? "[rewrite_local]" : "[URL Rewrite]";
    const disabledExt = {
      id: client + "-mitm-off",
      name: "Muted Rewrite",
      values: rewriteSection + "\n^https://muted\.example/ - reject",
    };
    const activeExt = {
      id: client + "-mitm-on",
      name: "Active Rewrite",
      values: rewriteSection + "\n^https://active\.example/ - reject",
    };
    cfg.nativeExtensionEntries = { mitm: [disabledExt, activeExt] };
    Object.assign(cfg.entryEnabled, {
      [entryStateKey("dns.textServers:dns.servers", "119.29.29.29", 1)]: false,
      ...(client === "shadowrocket"
        ? { [entryStateKey("dns.textServers:dns.fallback", "1.1.1.1", 1)]: false }
        : {}),
      [entryStateKey("groups", disabledGroup)]: false,
      [entryStateKey("mitm.hostnames", "muted-mitm.example", 1)]: false,
      [entryStateKey("extensions:mitm", disabledExt)]: false,
    });

    const compiled = compile(cfg, client, { mode: "template" });
    assert.deepEqual(compiled.errors, [], client);

    for (const sec of ["dns", "groups", "rules", "mitm"]) {
      const ext = extractConfigSection(compiled, client, sec);
      const synced = syncSectionToConfig(client, sec, ext.text, cfg, [], { mode: "template" });
      assert.deepEqual(synced.errors, [], client + " " + sec);
      assert.equal(synced.exactMatch, true, client + " " + sec + " exactMatch");
      if (sec === "dns") {
        assert.ok(synced.config.dns.servers.includes("119.29.29.29"), client + " dns.servers");
        if (client === "shadowrocket") {
          assert.ok(synced.config.dns.fallback.includes("1.1.1.1"), "shadowrocket dns.fallback");
        }
      } else if (sec === "groups") {
        assert.ok(synced.config.groups.some((g) => g.id === client + "-grp-off"), client + " groups");
      } else if (sec === "rules") {
        assert.equal(synced.config.rules[0].id, client + "-rule-off", client + " rules");
        assert.equal(synced.config.rules[0].enabled, false, client + " rules disabled");
      } else if (sec === "mitm") {
        assert.ok(synced.config.mitm.hostname.includes("muted-mitm.example"), client + " mitm.hostname");
        assert.equal(synced.config.nativeExtensionEntries.mitm.length, 2, client + " mitm ext count");
        assert.equal(synced.config.nativeExtensionEntries.mitm[0].id, client + "-mitm-off", client + " mitm ext");
        assert.equal(
          isEntryEnabled(synced.config, "extensions:mitm", synced.config.nativeExtensionEntries.mitm[0], 0),
          false,
          client + " mitm ext disabled",
        );
      }
    }

    // Quantumult X with ALL mitm hostnames disabled still round-trips cleanly
    if (client === "quantumultx") {
      const qxAllDisabled = structuredClone(cfg);
      qxAllDisabled.mitm.hostname = "only-muted.example";
      qxAllDisabled.entryEnabled[entryStateKey("mitm.hostnames", "only-muted.example", 0)] = false;
      const qxComp = compile(qxAllDisabled, "quantumultx", { mode: "template" });
      const qxMitm = extractConfigSection(qxComp, "quantumultx", "mitm");
      const qxSynced = syncSectionToConfig("quantumultx", "mitm", qxMitm.text, qxAllDisabled, [], {
        mode: "template",
      });
      assert.deepEqual(qxSynced.errors, []);
      assert.equal(qxSynced.exactMatch, true);
      assert.equal(qxSynced.config.mitm.enabled, true);
      assert.equal(qxSynced.config.mitm.hostname, "only-muted.example");
      assert.ok(parseIni(compile(qxSynced.config, "quantumultx", { mode: "template" }).text).mitm);
    }
  }
});

test("preserveDisabled handles disabled+omitWhenEmpty groups without polluting members and remaps index-keyed legacy disabled entries", () => {
  // 1) Group that is both omitWhenEmpty and disabled must NOT be re-injected into active group members
  const sb = createPreset("singbox", "routing");
  const jp = sb.groups.find((g) => g.name === "🇯🇵 JP");
  assert.ok(jp?.omitWhenEmpty);
  sb.entryEnabled[entryStateKey("groups", jp)] = false;
  for (const g of sb.groups) {
    if (Array.isArray(g.members)) g.members = g.members.filter((m) => m !== "🇯🇵 JP");
  }
  const sbComp = compile(sb, "singbox", { mode: "template" });
  assert.deepEqual(sbComp.errors, []);
  const sbEdited = structuredClone(sbComp.config);
  sbEdited.outbounds.find((o) => o.tag === "🟡 AUTO").interval = "600s";
  const sbSynced = syncSectionToConfig("singbox", "preview", JSON.stringify(sbEdited, null, 2), sb, [], {
    baselineText: sbComp.text,
    mode: "template",
  });
  assert.deepEqual(sbSynced.errors, []);
  assert.equal(sbSynced.exactMatch, true);
  assert.equal(sbSynced.config.groups.some((g) => g.name === "🇯🇵 JP"), true);
  assert.equal(
    isEntryEnabled(
      sbSynced.config,
      "groups",
      sbSynced.config.groups.find((g) => g.name === "🇯🇵 JP"),
    ),
    false,
  );
  assert.equal(
    sbSynced.config.groups.some((g) => (g.members || []).includes("🇯🇵 JP")),
    false,
  );

  // 2) Legacy object without id/tag disabled by index keeps disabled state even when index shifts
  const clash = defaultClient("clash");
  clash.templateId = "custom";
  clash.rules = [
    { type: "domain", values: "legacy-off.example", policy: "DIRECT" },
    { ...newRule(), id: "r-active", type: "domain", values: "keep.example", policy: "DIRECT" },
  ];
  clash.entryEnabled[entryStateKey("rules", clash.rules[0], 0)] = false;
  const clComp = compile(clash, "clash", { mode: "template" });
  assert.deepEqual(clComp.errors, []);
  const rulesText = extractConfigSection(clComp, "clash", "rules").text.replace(
    "- DOMAIN,keep.example,DIRECT",
    "- DOMAIN,inserted-top.example,DIRECT\n  - DOMAIN,keep.example,DIRECT",
  );
  const clSynced = syncSectionToConfig("clash", "rules", rulesText, clash, [], { mode: "template" });
  assert.deepEqual(clSynced.errors, []);
  assert.equal(clSynced.exactMatch, true);
  const legacyIdx = clSynced.config.rules.findIndex((r) => r.values === "legacy-off.example");
  assert.ok(legacyIdx > 0);
  assert.equal(
    isEntryEnabled(clSynced.config, "rules", clSynced.config.rules[legacyIdx], legacyIdx),
    false,
  );
});

test("sing-box-lx section-sync round-trips lx general, DNS group, trusttunnel inbound, and LX outbounds/AWG endpoints losslessly", () => {
  const cfg = createPreset("singbox-lx", "simple");
  cfg.lx = {
    ...cfg.lx,
    detourMode: "custom",
    detourMtuAlign: "clamp",
    detourExceptOutbounds: "🟢 DIRECT",
    sniffGuardEnabled: true,
    sniffGuardSniMismatch: "true",
    sniffGuardOutboundTypes: "vless\nhysteria2",
    sniffGuardDetourType: "wireguard=clean",
    sniffGuardTlsMethod: "fragment",
    sniffGuardTlsDelay: "15ms",
    masqueIdleTimeout: "4m",
    trusttunnelIdleTimeout: "8m",
    wgConnectedSocket: true,
    wgReadDatagramCount: 16,
    wgSendByMtu: false,
  };
  const dnsTags = cfg.dns.servers.filter((s) => s.type !== "fakeip").slice(0, 2).map((s) => s.tag);
  cfg.dns.servers.push({
    id: "lx-dns-g",
    tag: "dns-race",
    type: "group",
    groupServers: dnsTags,
    groupMode: "race",
    errorTtl: "20s",
    winTtl: "3m",
  });
  cfg.inbounds.push({
    ...newSingboxInbound("trusttunnel", 1),
    tag: "tt-in",
    listen: "::",
    port: 443,
    username: "u1",
    password: "p1",
    quicCongestionControl: "bbr",
    tlsServerName: "tt.example.com",
    tlsCertPath: "/cert.pem",
    tlsKeyPath: "/key.pem",
  });
  cfg.groups.push(
    {
      id: "lx-vl",
      name: "VL-XHTTP",
      type: "vless",
      server: "vl.example.com",
      serverPort: 443,
      uuid: "22222222-2222-2222-2222-222222222222",
      encryption: "mlkem768x25519plus.native.0rtt.pub",
      transportType: "xhttp",
      xhttpMode: "stream-up",
      xhttpHost: "host.example.com",
      xhttpPath: "/up",
      xhttpPaddingBytes: "50-150",
      xhttpNoGrpcHeader: true,
    },
    {
      id: "lx-msq",
      name: "MASQUE-1",
      type: "masque",
      profile: "cloudflare",
      server: "162.159.192.1",
      serverPort: 443,
      privateKey: "m-priv",
      publicKey: "m-pub",
      ip: "172.16.0.2",
      mtu: 1280,
      idleTimeout: "3m",
      tlsServerName: "consumer-masque.cloudflareclient.com",
    },
    {
      id: "lx-tt",
      name: "TT-1",
      type: "trusttunnel",
      server: "tt.example.com",
      serverPort: 443,
      username: "u2",
      password: "p2",
      quic: true,
      quicCongestionControl: "bbr",
      healthCheck: true,
      tlsEnabled: true,
      tlsServerName: "tt.example.com",
    },
    {
      id: "lx-awg",
      name: "AWG-1",
      type: "wireguard",
      server: "198.51.100.20",
      serverPort: 51820,
      mtu: 1280,
      address: "10.0.0.2/32",
      privateKey: "wg-priv",
      publicKey: "wg-pub",
      preSharedKey: "wg-psk",
      allowedIps: "0.0.0.0/0",
      jc: 5,
      jmin: 30,
      jmax: 60,
      s1: 14,
      s2: 18,
      s3: 14,
      s4: 18,
      h1: "100-200",
      i1: "<r 12>",
      headerProtectionKey: "hp-key",
    },
    {
      id: "lx-imp",
      name: "Impair-1",
      type: "impair",
      impairProfile: "custom",
      impairDelay: "50ms",
      impairLoss: "0.05",
      impairSeed: 7,
    },
    {
      id: "lx-ch",
      name: "Chain-1",
      type: "chain",
      members: ["MASQUE-1", "VL-XHTTP"],
      rewrite: '{"tls":{"server_name":"chain.example"}}',
    },
    {
      id: "lx-bal",
      name: "Bal-1",
      type: "url-test",
      urltestMode: "balancer",
      members: ["VL-XHTTP", "TT-1", "AWG-1"],
      balancerPool: 2,
      balancerPoolTolerance: 25,
      balancerStickyDisabled: true,
    },
    {
      id: "lx-hold",
      name: "Hold-1",
      type: "url-test",
      members: ["VL-XHTTP", "TT-1"],
      toleranceHold: true,
    },
  );

  const compiled = compile(cfg, "singbox-lx", { mode: "template" });
  assert.deepEqual(compiled.errors, []);

  let cur = structuredClone(cfg);
  for (const section of ["general", "dns", "inbounds", "groups"]) {
    const ext = extractConfigSection(compiled, "singbox-lx", section);
    const synced = syncSectionToConfig("singbox-lx", section, ext.text, cur, [], { mode: "template" });
    assert.deepEqual(synced.errors, [], section);
    assert.equal(synced.exactMatch, true, section);
    cur = synced.config;
  }

  const recompiled = compile(cur, "singbox-lx", { mode: "template" });
  assert.deepEqual(recompiled.errors, []);
  assert.deepEqual(recompiled.config.lx, compiled.config.lx);
  assert.deepEqual(recompiled.config.dns.servers, compiled.config.dns.servers);
  assert.deepEqual(recompiled.config.inbounds, compiled.config.inbounds);
  assert.deepEqual(recompiled.config.endpoints, compiled.config.endpoints);
  assert.deepEqual(recompiled.config.outbounds, compiled.config.outbounds);
});
