import test from "node:test";
import assert from "node:assert/strict";
import { compile, parseNodes, parseIni, extractConfigSection } from "../src/shared/compiler.js";
import { createPreset } from "../src/server/presets.mjs";
import { clashToXray } from "../src/shared/xray.js";
import { editorRootSchema, schemaAt, schemaNode } from "../src/shared/config-schema.js";
import { newProject, validateProject, defaultClient, stripSecrets, ruleTypesFor, templatesFor, isBuiltinTemplateFor, newXrayExtraInbound, newXrayInboundUser, newXrayWireguardPeer, newXrayFallback, newXrayFinalRule } from "../src/shared/model.js";
import { syncSectionToConfig } from "../src/shared/section-sync.js";
import { editorCompletion } from "../src/utils/editor-completion.js";

const completion = (client, format, text, scope = "preview", section) =>
  editorCompletion(text, text.length, { client, format, scope, section });

test("completions follow client, native section, protocol, value and schema kinds", () => {
  const xray = completion("xray", "json", '{"outbounds":[{"protocol":"vless","streamSettings":{"network":"ws","wsSettings":{"pa');
  assert.ok(xray.fields.includes("path"));
  assert.equal(xray.insert("path"), '"path": ');
  assert.equal(xray.kinds.path, "str");
  assert.doesNotMatch(xray.fields.join(" "), /grpcSettings|server_port/);

  const mode = completion("xray", "json", '{"routing":{"domainStrategy":"IP');
  assert.ok(mode.fields.includes("IPIfNonMatch"));
  assert.equal(mode.insert("IPIfNonMatch"), '"IPIfNonMatch"');
  assert.equal(mode.kinds.IPIfNonMatch, "val");

  const singbox = completion("singbox", "json", '{"route":{"rules":[{"action":"sniff","sni');
  assert.ok(singbox.fields.includes("sniffer"));

  const yaml = completion("clash", "yaml", "dns:\n  fallback-filter:\n    geo");
  assert.ok(yaml.fields.includes("geoip-code"));
  assert.ok(!yaml.fields.includes("fake-ip-range"));

  const clashGeox = completion("clash", "yaml", "geox-url:\n  geo");
  assert.ok(clashGeox.fields.includes("geoip"));
  assert.ok(clashGeox.fields.includes("geosite"));

  const clashFp = completion("clash", "yaml", "global-client-fingerprint: ch");
  assert.ok(clashFp.fields.includes("chrome"));

  const qx = completion("quantumultx", "conf", "[dns]\nprefer");
  assert.equal(qx.insert("prefer-doh3"), "prefer-doh3");
  assert.ok(qx.fields.includes("prefer-doh3"));

  const loon = completion("loon", "conf", "[Remote Proxy]\nhttps://example.net/proxy, en");
  assert.ok(loon.fields.includes("enabled"));
  assert.equal(loon.insert("enabled"), "enabled=");

  const loonOptVal = completion("loon", "conf", "[Remote Proxy]\nhttps://example.net/proxy, enabled=t");
  assert.ok(loonOptVal.fields.includes("true"));

  const shadowrocket = completion("shadowrocket", "conf", "[General]\nprefer");
  assert.ok(shadowrocket.fields.includes("prefer-ipv6"));

  const section = completion("xray", "json", '{"', "section-preview", "dns");
  assert.deepEqual(section.fields, ["dns", "fakedns"]);
});

test("sing-box presents both composed DNS rule and route rule forms", () => {
  const fields = (path, data) => schemaAt("singbox", path, data).properties;
  const dnsRule = fields(["dns", "rules", 0], { dns: { rules: [{ action: "reject", domain: "example.net" }] } });
  assert.ok(dnsRule.domain);
  assert.ok(dnsRule.method);
  assert.equal(dnsRule.server, undefined);
  const logical = fields(["route", "rules", 0], { route: { rules: [{ type: "logical", mode: "and", action: "route" }] } });
  assert.ok(logical.mode && logical.rules && logical.outbound);
  assert.equal(logical.domain, undefined);
});

test("Xray client presets, visual fields, routing rules, balancers and secrets compile cleanly", () => {
  const project = newProject();
  delete project.clients.xray;
  Object.assign(project.clients.clash, { templateId: "routing", templateName: "分流" });
  project.clients.singbox.templateName = "简洁默认";
  const migrated = validateProject(project);
  assert.equal(migrated.clients.xray.templateId, "simple");
  assert.equal(migrated.clients.clash.templateName, "完整分流+去广告");
  assert.equal(migrated.clients.singbox.templateName, "默认分流");
  assert.deepEqual(migrated.uiOrder.xray.inboundEntries, ["socks", "http", "tun", "dns"]);
  assert.ok(ruleTypesFor("xray").some(([t]) => t === "geosite"));

  const realip = createPreset("xray", "simple");
  const base = compile(realip, "xray").config;
  assert.deepEqual(base.inbounds.map(inbound => [inbound.protocol, inbound.listen]), [["socks", "127.0.0.1"], ["http", "127.0.0.1"]]);
  assert.equal(base.fakedns, undefined);

  const fakeip = createPreset("xray", "routing");
  const fakeCompiled = compile(fakeip, "xray");
  assert.deepEqual(fakeCompiled.errors, []);
  assert.equal(fakeCompiled.config.dns.servers[0], "fakedns");
  assert.ok(fakeCompiled.config.fakedns.length >= 1);
  assert.ok(fakeCompiled.config.inbounds.some(inb => inb.tag === "dns-in" && inb.protocol === "tunnel"));
  assert.ok(fakeCompiled.config.outbounds.some(out => out.tag === "dns-out" && out.protocol === "dns"));

  const nodes = clashToXray([{ name: "Example", type: "trojan", server: "example.net", port: 443, password: "sample" }]);
  realip.nodes = parseNodes(JSON.stringify({ ...base, outbounds: [...nodes, ...base.outbounds] }), "xray");
  realip.inbound.socksPort = 10818;
  realip.inbound.socksAuth = "password";
  realip.inbound.socksUsername = "alice";
  realip.inbound.socksPassword = "secret-password";
  realip.inbound.tun = true;
  realip.outbound.fragmentEnabled = true;
  realip.outbound.muxEnabled = true;
  realip.outbound.rejectResponse = "http";
  realip.routing.domainStrategy = "IPIfNonMatch";
  realip.balancers = [{ id: "b1", tag: "auto-bal", selector: "Example", strategy: "leastPing", fallbackTag: "DIRECT" }];
  realip.general.observatoryEnabled = true;
  realip.general.observatorySubjectSelector = "Example";
  realip.panel.enabled = true;
  realip.panel.statsEnabled = true;
  realip.panel.metricsEnabled = true;

  const output = compile(realip, "xray", { mode: "full" });
  assert.deepEqual(output.errors, []);
  assert.equal(output.config.outbounds[0].tag, "Example");
  assert.equal(output.config.outbounds[0].mux.enabled, true);
  assert.equal(output.config.inbounds.find(i => i.tag === "socks-in").port, 10818);
  assert.ok(output.config.inbounds.some(i => i.protocol === "tun"));
  assert.equal(output.config.routing.domainStrategy, "IPIfNonMatch");
  assert.equal(output.config.routing.balancers[0].tag, "auto-bal");
  assert.ok(output.config.observatory);
  assert.ok(output.config.api);
  assert.ok(output.config.stats);
  assert.ok(output.config.metrics);

  const generalSec = extractConfigSection(output, "xray", "general");
  assert.ok(JSON.parse(generalSec.text).log);
  assert.ok(JSON.parse(generalSec.text).observatory);

  const saved = stripSecrets({ clients: { xray: realip } }).clients.xray;
  assert.equal(saved.inbound.socksPassword, "");
  assert.equal(saved.inbound.socksUsername, "");
  assert.deepEqual(saved.nodes, []);
});

test("visualized schema fields compile accurately for Clash, sing-box, and iOS clients", () => {
  // Clash
  const clash = defaultClient("clash");
  clash.templateId = "custom";
  clash.general.mode = "global";
  clash.general.findProcessMode = "always";
  clash.general.tcpConcurrent = true;
  clash.general.globalClientFingerprint = "chrome";
  clash.general.snifferEnable = true;
  clash.general.ntpEnable = true;
  clash.general.geodataMode = true;
  clash.general.geoxGeoip = "https://example.com/geoip.dat";
  clash.dns.preferH3 = true;
  clash.dns.cacheAlgorithm = "arc";
  clash.dns.hosts = "dns.google = 8.8.8.8";
  clash.inbound.httpPort = 7891;
  clash.inbound.tun = true;
  clash.inbound.gso = true;
  clash.panel.enabled = true;
  clash.panel.corsOrigins = "*";
  const mOut = compile(clash, "clash");
  assert.deepEqual(mOut.errors, []);
  assert.equal(mOut.config.mode, "global");
  assert.equal(mOut.config["find-process-mode"], "always");
  assert.equal(mOut.config["tcp-concurrent"], true);
  assert.equal(mOut.config["global-client-fingerprint"], "chrome");
  assert.equal(mOut.config.sniffer.enable, true);
  assert.equal(mOut.config.ntp.enable, true);
  assert.equal(mOut.config["geox-url"].geoip, "https://example.com/geoip.dat");
  assert.equal(mOut.config.dns["prefer-h3"], true);
  assert.equal(mOut.config.dns["cache-algorithm"], "arc");
  assert.equal(mOut.config.hosts["dns.google"], "8.8.8.8");
  assert.equal(mOut.config.port, 7891);
  assert.equal(mOut.config.tun.gso, true);
  assert.deepEqual(mOut.config["external-controller-cors"]["allow-origins"], ["*"]);

  // sing-box 1.15
  const sb = createPreset("singbox", "simple");
  sb.general.certStore = "mozilla";
  sb.general.ntpEnabled = true;
  sb.general.storeDns = true;
  sb.route.findProcess = true;
  sb.route.defaultNetworkStrategy = "hybrid";
  sb.dns.clientSubnet = "1.0.1.0/24";
  sb.panel.enabled = true;
  sb.panel.defaultMode = "rule";
  sb.panel.v2rayApiEnabled = true;
  const sOut = compile(sb, "singbox");
  assert.deepEqual(sOut.errors, []);
  assert.equal(sOut.config.certificate.store, "mozilla");
  assert.equal(sOut.config.ntp.enabled, true);
  assert.equal(sOut.config.experimental.cache_file.store_dns, true);
  assert.equal(sOut.config.route.find_process, true);
  assert.equal(sOut.config.route.default_network_strategy, "hybrid");
  assert.equal(sOut.config.dns.client_subnet, "1.0.1.0/24");
  assert.equal(sOut.config.experimental.clash_api.default_mode, "rule");
  assert.ok(sOut.config.experimental.v2ray_api);

  // Loon
  const loon = defaultClient("loon");
  loon.templateId = "custom";
  loon.general.allowWifiAccess = true;
  loon.general.disableStun = true;
  loon.general.skipProxy = "192.168.0.0/16\nlocalhost";
  const lOut = compile(loon, "loon");
  assert.deepEqual(lOut.errors, []);
  assert.ok(parseIni(lOut.text).General.includes("allow-wifi-access = true"));
  assert.ok(parseIni(lOut.text).General.includes("disable-stun = true"));
  assert.ok(parseIni(lOut.text).General.includes("skip-proxy = 192.168.0.0/16, localhost"));

  // Quantumult X
  const qx = defaultClient("quantumultx");
  qx.templateId = "custom";
  qx.general.dnsRejectDomainBehavior = "nxdomain";
  qx.general.icmpAutoReply = true;
  qx.dns.preferDoh3 = true;
  qx.dns.doq = "quic://dns.adguard-dns.com";
  const qOut = compile(qx, "quantumultx");
  assert.deepEqual(qOut.errors, []);
  assert.ok(parseIni(qOut.text).general.includes("dns_reject_domain_behavior = nxdomain"));
  assert.ok(parseIni(qOut.text).general.includes("icmp_auto_reply = true"));
  assert.ok(parseIni(qOut.text).dns.includes("prefer-doh3"));
  assert.ok(parseIni(qOut.text).dns.includes("doq-server = quic://dns.adguard-dns.com"));

  // Shadowrocket
  const sr = defaultClient("shadowrocket");
  sr.templateId = "custom";
  sr.general.preferIpv6 = true;
  sr.dns.dnsFallbackSystem = true;
  const srOut = compile(sr, "shadowrocket");
  assert.deepEqual(srOut.errors, []);
  assert.ok(parseIni(srOut.text).General.includes("prefer-ipv6 = true"));
  assert.ok(parseIni(srOut.text).General.includes("dns-fallback-system = true"));
});

test("multi-inbounds, sing-box dual cache decoupling, DNS 1.15 schema compliance, and client fixes", () => {
  // 1. sing-box multi-inbounds, cache decoupling, hosts/dhcp DNS, and stale-key cleanup
  const sb = createPreset("singbox", "routing");
  assert.equal(sb.general.cacheEnabled, true);
  assert.equal(sb.general.storeDns, true);
  assert.equal(sb.general.storeFakeIp, true);
  sb.dns.cache = false;
  sb.general.cacheEnabled = true;
  sb.general.storeDns = true;
  sb.general.storeFakeIp = false;
  sb.general.cacheBufferSize = "64k";
  sb.general.cacheFlushInterval = "1m";
  sb.dns.timeout = "5s";
  sb.dns.servers.push(
    { id: "h1", tag: "dns-hosts", type: "hosts", predefined: "dns.google = 8.8.8.8, 8.8.4.4" },
    { id: "d1", tag: "dns-dhcp", type: "dhcp", interfaceName: "en0" },
  );
  sb.dns.rules.push({
    id: "dr1",
    type: "domain",
    values: "example.com",
    action: "route",
    server: "dns-hosts",
    strategy: "ipv4_only", // legacy field must NOT leak into sing-box 1.15 DNSRule
    disableCache: true,
    disableOptimisticCache: true,
    rewriteTtl: 60,
    clientSubnet: "1.0.1.0/24",
  });
  sb.inbounds.push(
    { id: "m1", type: "mixed", enabled: true, tag: "mixed-extra", listen: "127.0.0.1", port: 7890 },
    { id: "s1", type: "socks", enabled: true, tag: "socks-extra", listen: "127.0.0.1", port: 1080, username: "u", password: "secret-sb-pass" },
    { id: "h1", type: "http", enabled: true, tag: "http-extra", listen: "127.0.0.1", port: 8080, setSystemProxy: true },
    { id: "dir1", type: "direct", enabled: true, tag: "dns-direct", listen: "127.0.0.1", port: 5353, network: "udp", overrideAddress: "1.1.1.1", overridePort: 53 },
    { id: "off1", type: "tproxy", enabled: false, tag: "tproxy-disabled", listen: "::", port: 7893 },
  );
  sb.panel.enabled = true;
  const sbCompiled = compile(sb, "singbox", { mode: "template" });
  assert.deepEqual(sbCompiled.errors, []);
  const out = sbCompiled.config;
  assert.equal(out.dns.disable_cache, true);
  assert.equal(out.dns.timeout, "5s");
  assert.equal(out.experimental.cache_file.enabled, true);
  assert.equal(out.experimental.cache_file.store_dns, true);
  assert.equal(out.experimental.cache_file.store_fakeip, false);
  assert.equal(out.experimental.cache_file.buffer_size, "64k");
  assert.equal(out.experimental.cache_file.flush_interval, "1m");
  assert.deepEqual(out.dns.servers.find((s) => s.tag === "dns-hosts").predefined, { "dns.google": ["8.8.8.8", "8.8.4.4"] });
  assert.equal(out.dns.servers.find((s) => s.tag === "dns-dhcp").interface, "en0");
  const addedRule = out.dns.rules.find((r) => r.domain?.includes("example.com"));
  assert.equal("strategy" in addedRule, false);
  assert.equal(addedRule.disable_cache, true);
  assert.equal(addedRule.disable_optimistic_cache, true);
  assert.equal(addedRule.rewrite_ttl, 60);
  assert.equal(addedRule.client_subnet, "1.0.1.0/24");
  assert.ok(out.inbounds.some((i) => i.tag === "socks-extra" && i.users?.[0]?.password === "secret-sb-pass"));
  assert.ok(out.inbounds.some((i) => i.tag === "http-extra" && i.set_system_proxy === true && !("users" in i)));
  assert.ok(out.inbounds.some((i) => i.tag === "dns-direct" && i.override_port === 53));
  assert.ok(!out.inbounds.some((i) => i.tag === "tproxy-disabled"));
  assert.equal("users" in out.inbounds.find((i) => i.type === "mixed"), false);

  // Section preview splits experimental.cache_file (general) vs clash_api (panel)
  const sbGeneralSec = extractConfigSection(sbCompiled, "singbox", "general").config;
  const sbPanelSec = extractConfigSection(sbCompiled, "singbox", "panel").config;
  assert.ok(sbGeneralSec.experimental?.cache_file);
  assert.equal(sbGeneralSec.experimental?.clash_api, undefined);
  assert.ok(sbPanelSec.experimental?.clash_api);
  assert.equal(sbPanelSec.experimental?.cache_file, undefined);

  // 2. Clash listeners, profile false, use providers, and singbox->clash nameserver-policy fix
  const mh = createPreset("clash", "routing");
  for (const policy of mh.dns.policies) {
    assert.doesNotMatch(policy.servers, /^Local-DNS/);
  }
  mh.general.storeSelected = false;
  mh.general.storeFakeIp = false;
  mh.groups[0].use = "provider-a\nprovider-b";
  mh.listeners.push({
    id: "l1",
    type: "socks",
    enabled: true,
    name: "socks-extra",
    listen: "127.0.0.1",
    port: 1081,
    udp: true,
    username: "bob",
    password: "secret-mh-pass",
  });
  const mhOut = compile(mh, "clash", { mode: "template" });
  assert.deepEqual(mhOut.errors, []);
  assert.deepEqual(mhOut.config.profile, { "store-selected": false, "store-fake-ip": false });
  assert.deepEqual(mhOut.config["proxy-groups"][0].use, ["provider-a", "provider-b"]);
  assert.equal(mhOut.config.listeners[0].name, "socks-extra");
  assert.equal(mhOut.config.listeners[0].users[0].password, "secret-mh-pass");

  // 3. Xray extraInbounds + custom tags + policy split
  const xr = createPreset("xray", "simple");
  xr.inbound.socksTag = "my-socks";
  xr.extraInbounds.push({
    id: "x1",
    type: "http",
    enabled: true,
    tag: "http-lan",
    listen: "0.0.0.0",
    port: 18080,
    username: "carol",
    password: "secret-xr-pass",
  });
  xr.panel.statsInboundUplink = true;
  xr.general.policyHandshake = 8;
  const xrOut = compile(xr, "xray", { mode: "template" });
  assert.deepEqual(xrOut.errors, []);
  assert.ok(xrOut.config.inbounds.some((i) => i.tag === "my-socks"));
  assert.ok(xrOut.config.inbounds.some((i) => i.tag === "http-lan" && i.port === 18080));
  assert.ok(extractConfigSection(xrOut, "xray", "general").config.policy?.levels);
  assert.equal(extractConfigSection(xrOut, "xray", "general").config.policy?.system, undefined);
  assert.ok(extractConfigSection(xrOut, "xray", "panel").config.policy?.system);
  assert.equal(extractConfigSection(xrOut, "xray", "panel").config.policy?.levels, undefined);

  // 4. stripSecrets strips credentials from all new multi-inbound/listener arrays
  const stripped = stripSecrets({
    clients: { singbox: sb, clash: mh, xray: xr },
    subscriptions: [],
  });
  assert.equal(stripped.clients.singbox.inbounds.find((i) => i.tag === "socks-extra").password, "");
  assert.equal(stripped.clients.clash.listeners[0].password, "");
  assert.equal(stripped.clients.xray.extraInbounds[0].password, "");

  // 5. Loon MitM enable = true & h2, Quantumult X policy interval/tolerance & disabled MITM
  const loon = defaultClient("loon");
  loon.templateId = "custom";
  loon.mitm.enabled = true;
  loon.mitm.h2 = true;
  loon.mitm.hostname = "*.example.com";
  const loonOut = compile(loon, "loon");
  assert.deepEqual(loonOut.errors, []);
  assert.ok(parseIni(loonOut.text).MitM.includes("enable = true"));
  assert.ok(parseIni(loonOut.text).MitM.includes("h2 = true"));

  const qx = defaultClient("quantumultx");
  qx.templateId = "custom";
  qx.groups[0].type = "url-test";
  qx.groups[0].interval = 600;
  qx.groups[0].tolerance = 80;
  qx.mitm.enabled = false;
  qx.mitm.hostname = "ignored.example.com";
  const qxOut = compile(qx, "quantumultx");
  assert.deepEqual(qxOut.errors, []);
  assert.match(parseIni(qxOut.text).policy[0], /check-interval=600/);
  assert.match(parseIni(qxOut.text).policy[0], /tolerance=80/);
  assert.equal(parseIni(qxOut.text).mitm, undefined);

  // 6. sing-box uses inbounds array exclusively; validateProject normalizes entries and strips legacy fields
  const sbProject = newProject();
  sbProject.clients.singbox.inbounds.push({ type: "mixed", tag: "mixed-extra", enabled: false });
  sbProject.clients.singbox.inbounds[0].port = 7899;
  sbProject.clients.singbox.inbounds[1].enabled = true;
  delete sbProject.clients.singbox.inbounds[0].id;
  sbProject.clients.singbox.inbound = { tun: true, port: 9999 };
  sbProject.clients.singbox.advanced = '{"secret":"stale"}';
  const normalized = validateProject(sbProject);
  assert.equal(normalized.clients.singbox.inbounds.length, 3);
  assert.equal(normalized.clients.singbox.inbounds[0].port, 7899);
  assert.ok(normalized.clients.singbox.inbounds[0].id);
  assert.equal(normalized.clients.singbox.inbounds[1].enabled, true);
  assert.equal("inbound" in normalized.clients.singbox, false);
  assert.equal("advanced" in normalized.clients.singbox, false);

  const missingInbounds = newProject();
  delete missingInbounds.clients.singbox.inbounds;
  const fallbackInbounds = validateProject(missingInbounds);
  assert.equal(fallbackInbounds.clients.singbox.inbounds.length, 2);
  assert.equal(fallbackInbounds.clients.singbox.inbounds[0].type, "mixed");
  assert.equal(fallbackInbounds.clients.singbox.inbounds[1].type, "tun");
});

test("INI schemas and newly added client fields complete and compile cleanly", () => {
  const loonGeneral = completion("loon", "conf", "[General]\n");
  for (const key of ["interface-mode", "sni-sniffing", "disconnect-on-policy-change", "domain-reject-mode", "dns-reject-mode", "udp-fallback-mode", "hijack-dns", "geoip-url", "ipasn-url"]) {
    assert.ok(loonGeneral.fields.includes(key), "loon missing " + key);
  }
  const qxMitm = completion("quantumultx", "conf", "[mitm]\nskip");
  assert.ok(qxMitm.fields.includes("skip_validating_cert"));
  const srGeneral = completion("shadowrocket", "conf", "[General]\n");
  for (const key of ["block-quic", "udp-policy-not-supported-behaviour", "hijack-dns"]) {
    assert.ok(srGeneral.fields.includes(key), "shadowrocket missing " + key);
  }

  // Clash group icon & Xray DNS unexpectedIPs/timeoutMs
  const mh = createPreset("clash", "simple");
  mh.groups[0].icon = "https://example.com/icon.png";
  const mhOut = compile(mh, "clash", { mode: "template" });
  assert.deepEqual(mhOut.errors, []);
  assert.equal(mhOut.config["proxy-groups"][0].icon, "https://example.com/icon.png");

  const xr = createPreset("xray", "simple");
  xr.dns.servers[0].unexpectedIPs = "geoip:private";
  xr.dns.servers[0].timeoutMs = 4000;
  const xrOut = compile(xr, "xray", { mode: "template" });
  assert.deepEqual(xrOut.errors, []);
  assert.deepEqual(xrOut.config.dns.servers[0].unexpectedIPs, ["geoip:private"]);
  assert.equal(xrOut.config.dns.servers[0].timeoutMs, 4000);
});

test("section-meta stays schema-free so server and worker runtimes never bundle heavy JSON schemas", async () => {
  const { readFile } = await import("node:fs/promises");
  const metaSrc = await readFile(new URL("../src/shared/section-meta.js", import.meta.url), "utf8");
  assert.doesNotMatch(metaSrc, /schemas\/|config-schema/);
  for (const rel of [
    "../src/shared/compiler/index.js",
    "../src/shared/compiler/sections.js",
    "../src/shared/compiler/comments.js",
    "../src/shared/compiler/jsonc.js",
    "../src/shared/compiler/validate.js",
    "../src/shared/section-sync/index.js",
  ]) {
    const code = await readFile(new URL(rel, import.meta.url), "utf8");
    assert.doesNotMatch(code, /config-schema|schemas\//, rel + " must not import heavy schemas");
  }
  for (const rel of [
    "../src/server/handler.mjs",
    "../src/server/publications.mjs",
    "../src/server/subscriptions.mjs",
    "../workers.js",
  ]) {
    const code = await readFile(new URL(rel, import.meta.url), "utf8");
    assert.doesNotMatch(code, /config-schema|schemas\/|section-sync/, rel + " must not import editor schemas or section-sync");
  }
});

test("clashToXray converts ech-opts and httpupgrade to native Xray streamSettings", () => {
  const [dnsNode, b64Node, disabledNode, huNode] = clashToXray([
    {
      name: "ECH-DNS", type: "vless", server: "198.51.100.1", port: 443,
      uuid: "11111111-1111-4111-8111-111111111111", tls: true, servername: "example.com",
      network: "ws", "ws-opts": { path: "/ws", headers: { Host: "example.com" } },
      "ech-opts": { enable: true, "query-server-name": "cloudflare-ech.com", _dns: "https://dns.alidns.com/dns-query", "_force-query": "full" },
    },
    {
      name: "ECH-B64", type: "vless", server: "198.51.100.2", port: 443,
      uuid: "11111111-1111-4111-8111-111111111111", tls: true, servername: "example.com",
      "ech-opts": { enable: true, config: "AEX+DQBB5QAgACBl1234567890==" },
    },
    {
      name: "ECH-Off", type: "vless", server: "198.51.100.3", port: 443,
      uuid: "11111111-1111-4111-8111-111111111111", tls: true, servername: "example.com",
      "ech-opts": { enable: false, config: "AEX+DQBB5QAgACBl1234567890==" },
    },
    {
      name: "HU-ECH", type: "vless", server: "198.51.100.4", port: 443,
      uuid: "11111111-1111-4111-8111-111111111111", tls: true, servername: "example.com",
      network: "ws", "ws-opts": { path: "/hu", headers: { Host: "example.com" }, "v2ray-http-upgrade": true },
      "ech-opts": { enable: true, "query-server-name": "cloudflare-ech.com" },
    },
  ]);
  assert.equal(dnsNode.streamSettings.tlsSettings.echConfigList, "cloudflare-ech.com+https://dns.alidns.com/dns-query");
  assert.equal(dnsNode.streamSettings.tlsSettings.echForceQuery, "full");
  assert.equal(b64Node.streamSettings.tlsSettings.echConfigList, "AEX+DQBB5QAgACBl1234567890==");
  assert.equal(disabledNode.streamSettings.tlsSettings.echConfigList, undefined);
  assert.equal(huNode.streamSettings.network, "httpupgrade");
  assert.deepEqual(huNode.streamSettings.httpupgradeSettings, { path: "/hu", host: "example.com" });
  assert.equal(huNode.streamSettings.tlsSettings.echConfigList, "cloudflare-ech.com+https://dns.alidns.com/dns-query");
});

test("Loon [Remote Proxy] and Quantumult X [server_remote] completions include remote provider flags", () => {
  const loon = completion("loon", "conf", "[Remote Proxy]\nsub = https://example.com/sub, ");
  for (const key of ["udp", "fast-open", "vmess-aead", "block-quic", "parser-enabled", "img-url", "enabled"]) {
    assert.ok(loon.fields.includes(key), "loon Remote Proxy missing " + key);
  }
  const qx = completion("quantumultx", "conf", "[server_remote]\nhttps://example.com/sub, ");
  for (const key of ["tag", "update-interval", "opt-parser", "udp-relay", "fast-open", "via-interface", "server-tag-regex", "img-url", "enabled"]) {
    assert.ok(qx.fields.includes(key), "qx server_remote missing " + key);
  }
});


test("editorRootSchema trims shared section subkeys and supports outbound, inbound, and listener scopes", () => {
  const sbGeneralRoot = editorRootSchema("singbox", "section-preview", "general");
  const sbGeneralExp = schemaAt("singbox", ["experimental"], {}, sbGeneralRoot);
  assert.deepEqual(Object.keys(sbGeneralExp.properties), ["cache_file"]);

  const sbPanelRoot = editorRootSchema("singbox", "section-preview", "panel");
  const sbPanelExp = schemaAt("singbox", ["experimental"], {}, sbPanelRoot);
  assert.deepEqual(Object.keys(sbPanelExp.properties).sort(), ["clash_api", "debug", "v2ray_api"]);

  const xrGroupsRoot = editorRootSchema("xray", "section-preview", "groups");
  const xrGroupsRouting = schemaAt("xray", ["routing"], {}, xrGroupsRoot);
  assert.deepEqual(Object.keys(xrGroupsRouting.properties), ["balancers"]);

  const xrRulesRoot = editorRootSchema("xray", "section-preview", "rules");
  const xrRulesRouting = schemaAt("xray", ["routing"], {}, xrRulesRoot);
  assert.equal("balancers" in xrRulesRouting.properties, false);
  assert.ok("domainStrategy" in xrRulesRouting.properties);
  assert.ok("rules" in xrRulesRouting.properties);

  const xrPanelRoot = editorRootSchema("xray", "section-preview", "panel");
  assert.deepEqual(Object.keys(schemaAt("xray", ["policy"], {}, xrPanelRoot).properties), ["system"]);

  const sbOutItem = schemaNode("singbox", editorRootSchema("singbox", "outbound"), { type: "socks" });
  assert.ok(sbOutItem.properties.server_port);
  const sbInItem = schemaNode("singbox", editorRootSchema("singbox", "inbound"), { type: "mixed" });
  assert.ok(sbInItem.properties.listen_port);
  const xrInItem = schemaNode("xray", editorRootSchema("xray", "inbound"), { protocol: "socks" });
  assert.ok(xrInItem.properties.protocol);
  const clListenerItem = schemaNode("clash", editorRootSchema("clash", "listener"), { type: "mixed" });
  assert.ok(clListenerItem.properties.listen);

  const sbOutComp = completion("singbox", "json", '{"type":"socks","ser', "outbound");
  assert.ok(sbOutComp.fields.includes("server_port"));
  const clListComp = completion("clash", "yaml", "type: mixed\nli", "listener");
  assert.ok(clListComp.fields.includes("listen"));
});

test("clashToXray httpupgradeSettings strips only Host/host and keeps remaining custom headers", () => {
  const [n1, n2] = clashToXray([
    {
      name: "HU-CustomHeaders",
      type: "vless",
      server: "198.51.100.8",
      port: 443,
      uuid: "11111111-1111-4111-8111-111111111111",
      tls: true,
      servername: "example.com",
      network: "httpupgrade",
      "ws-opts": {
        path: "/upgrade",
        headers: { Host: "cdn.example.com", "User-Agent": "SubGraft", "X-Custom": "keep-me" },
      },
    },
    {
      name: "HU-LowerHost",
      type: "vless",
      server: "198.51.100.9",
      port: 443,
      uuid: "11111111-1111-4111-8111-111111111111",
      tls: true,
      servername: "example.com",
      network: "ws",
      "ws-opts": {
        path: "/u2",
        "v2ray-http-upgrade": true,
        headers: { host: "lower.example.com", "X-Mode": "fast" },
      },
    },
  ]);
  assert.deepEqual(n1.streamSettings.httpupgradeSettings, {
    path: "/upgrade",
    host: "cdn.example.com",
    headers: { "User-Agent": "SubGraft", "X-Custom": "keep-me" },
  });
  assert.deepEqual(n2.streamSettings.httpupgradeSettings, {
    path: "/u2",
    host: "lower.example.com",
    headers: { "X-Mode": "fast" },
  });
});

test("Xray v26.x client & server presets compile cleanly, omit proxy warnings on servers, and enforce per-client preset validation", () => {
  const xrayTemplates = templatesFor("xray", "zh-CN");
  const clientPresets = xrayTemplates.filter((t) => t.group === "client").map((t) => t.id);
  const serverPresets = xrayTemplates.filter((t) => t.group === "server").map((t) => t.id);
  assert.deepEqual(clientPresets, ["simple", "routing", "client-tun"]);
  assert.deepEqual(serverPresets, ["server-reality", "server-xhttp", "server-hysteria2", "server-ss2022"]);
  assert.equal(isBuiltinTemplateFor("xray", "server-reality"), true);
  assert.equal(isBuiltinTemplateFor("clash", "server-reality"), false);
  assert.throws(() => createPreset("clash", "server-reality"), /模板类型无效/);

  // Client TUN preset
  const tunPreset = createPreset("xray", "client-tun");
  const tunCompiled = compile(tunPreset, "xray", { mode: "template" });
  assert.deepEqual(tunCompiled.errors, []);
  const tunIn = tunCompiled.config.inbounds.find((i) => i.protocol === "tun");
  assert.ok(tunIn);
  assert.deepEqual(tunIn.settings.autoSystemRoutingTable, ["0.0.0.0/0", "::/0"]);
  assert.equal(tunIn.settings.autoOutboundsInterface, "auto");
  assert.deepEqual(tunIn.settings.autoSystemWfpBlockLeak, ["dns"]);
  assert.ok(tunCompiled.config.outbounds.some((o) => o.tag === "dns-out" && o.protocol === "dns"));
  assert.equal(tunCompiled.config.dns.servers[0], "fakedns");
  assert.ok(!tunCompiled.config.dns.servers.includes("localhost"));

  // Client Routing preset uses expectedIPs & adblock
  const routingPreset = createPreset("xray", "routing");
  const routingCompiled = compile(routingPreset, "xray", { mode: "template" });
  assert.deepEqual(routingCompiled.errors, []);
  const cnDns = routingCompiled.config.dns.servers.find((srv) => typeof srv === "object" && srv.domains?.includes("geosite:cn"));
  assert.ok(cnDns?.expectedIPs?.includes("geoip:cn"));
  assert.equal(cnDns.expectIPs, undefined);
  assert.ok(routingCompiled.config.routing.rules.some((r) => r.domain?.includes("geosite:category-ads-all") && r.outboundTag === "REJECT"));

  // All 4 server presets
  for (const mode of serverPresets) {
    const preset = createPreset("xray", mode);
    const full = compile(preset, "xray", { mode: "full" });
    assert.deepEqual(full.errors, [], mode);
    assert.ok(!full.warnings.some((w) => w.includes("尚未导入 Xray 节点")), mode + " should not warn about missing proxy nodes");
    assert.equal(full.config.outbounds[0].tag, "DIRECT", mode);
    assert.ok(Array.isArray(full.config.outbounds[0].settings?.finalRules), mode + " should have freedom finalRules");
    const inbSec = extractConfigSection(full, "xray", "inbounds");
    const syncedInb = syncSectionToConfig("xray", "inbounds", inbSec.text, preset);
    assert.deepEqual(syncedInb.errors, [], mode + " inbounds sync");
    assert.equal(syncedInb.exactMatch, true, mode + " inbounds exactMatch");
    const grpSec = extractConfigSection(full, "xray", "groups");
    const syncedGrp = syncSectionToConfig("xray", "groups", grpSec.text, preset);
    assert.deepEqual(syncedGrp.errors, [], mode + " groups sync");
    assert.equal(syncedGrp.exactMatch, true, mode + " groups exactMatch");
  }
});

test("Xray structured server inbounds compile, round-trip, validate, and strip secrets cleanly", () => {
  const cfg = defaultClient("xray");
  cfg.inbound.socks = false;
  cfg.inbound.http = false;
  cfg.final = "DIRECT";

  const vless = newXrayExtraInbound("vless", 1);
  vless.tag = "vless-reality";
  vless.users = [{ ...newXrayInboundUser("vless"), uuid: "11111111-1111-4111-8111-111111111111", flow: "xtls-rprx-vision", email: "a@example.com" }];
  vless.realityPrivateKey = "test-reality-privkey";
  vless.realityMldsa65Seed = "test-mldsa65-seed";
  vless.allowedSourceIPs = "10.0.0.0/8";

  const trojan = newXrayExtraInbound("trojan", 2);
  trojan.tag = "trojan-tls";
  trojan.port = 8443;
  trojan.users = [{ ...newXrayInboundUser("trojan"), password: "trojan-secret-password", email: "t@example.com" }];
  trojan.fallbacks = [{ ...newXrayFallback(), dest: "80", xver: 1 }];
  trojan.tlsCertFile = "/etc/xray/cert.pem";
  trojan.tlsKeyFile = "/etc/xray/key.pem";
  trojan.tlsEchServerKeys = "ech-server-secret";

  const hy2 = newXrayExtraInbound("hysteria", 3);
  hy2.tag = "hy2-in";
  hy2.port = 9443;
  hy2.users = [{ ...newXrayInboundUser("hysteria"), auth: "hy2-secret-pass", email: "h@example.com" }];
  hy2.tlsCertFile = "/etc/xray/cert.pem";
  hy2.tlsKeyFile = "/etc/xray/key.pem";
  hy2.masqueradeType = "proxy";
  hy2.masqueradeUrl = "https://example.com";
  hy2.masqueradeRewriteHost = true;

  const wg = newXrayExtraInbound("wireguard", 4);
  wg.tag = "wg-in";
  wg.secretKey = "wg-server-privkey";
  wg.peers = [{ ...newXrayWireguardPeer(), publicKey: "client-pubkey", preSharedKey: "wg-psk", allowedIPs: "10.0.0.2/32", keepAlive: 25 }];

  cfg.extraInbounds = [vless, trojan, hy2, wg];
  cfg.general.observatoryEnabled = true;
  cfg.general.observatoryMode = "burstObservatory";
  cfg.general.observatorySubjectSelector = "proxy";
  cfg.general.burstSamplingCount = 5;
  cfg.general.burstConnectivity = "https://cp.cloudflare.com/generate_204";
  cfg.general.burstHttpMethod = "GET";
  cfg.outbound.fragmentEnabled = true;
  cfg.outbound.directDomainStrategy = "UseIPv4";
  cfg.outbound.directProxyProtocol = 2;
  cfg.outbound.finalRules = [{ ...newXrayFinalRule(), action: "block", network: "tcp", port: "25", blockDelay: "30-60" }];

  const res = compile(cfg, "xray", { mode: "full" });
  assert.deepEqual(res.errors, []);
  assert.equal(res.config.burstObservatory.pingConfig.sampling, 5);
  assert.equal(res.config.burstObservatory.pingConfig.samplingCount, undefined);
  assert.equal(res.config.burstObservatory.pingConfig.httpMethod, "GET");
  assert.equal(res.config.burstObservatory.pingConfig.connectivity, "https://cp.cloudflare.com/generate_204");

  const direct = res.config.outbounds.find((o) => o.tag === "DIRECT");
  assert.equal(direct.streamSettings.sockopt.domainStrategy, "UseIPv4");
  assert.equal(direct.streamSettings.finalmask.tcp[0].type, "fragment");
  assert.equal(direct.settings.proxyProtocol, 2);
  assert.equal(direct.settings.finalRules[0].port, "25");

  const compiledVless = res.config.inbounds.find((i) => i.tag === "vless-reality");
  assert.equal(compiledVless.streamSettings.realitySettings.mldsa65Seed, "test-mldsa65-seed");
  assert.deepEqual(compiledVless.streamSettings.finalmask.tcp[0].settings.allowedSourceIPs, ["10.0.0.0/8"]);

  // Round-trip inbounds, general, and groups
  for (const sec of ["inbounds", "general", "groups"]) {
    const ext = extractConfigSection(res, "xray", sec);
    const synced = syncSectionToConfig("xray", sec, ext.text, cfg);
    assert.deepEqual(synced.errors, [], sec);
    assert.equal(synced.exactMatch, true, sec + " exactMatch");
  }

  // Secret stripping preserves structure while redacting credentials
  const stripped = stripSecrets({ clients: { xray: cfg }, subscriptions: [] }).clients.xray;
  assert.equal(stripped.extraInbounds.length, 4);
  assert.equal(stripped.extraInbounds[0].users[0].uuid, "");
  assert.equal(stripped.extraInbounds[0].realityPrivateKey, "");
  assert.equal(stripped.extraInbounds[0].realityMldsa65Seed, "");
  assert.equal(stripped.extraInbounds[0].realityTarget, "www.microsoft.com:443");
  assert.equal(stripped.extraInbounds[1].users[0].password, "");
  assert.equal(stripped.extraInbounds[1].tlsEchServerKeys, "");
  assert.equal(stripped.extraInbounds[1].tlsCertFile, "/etc/xray/cert.pem");
  assert.equal(stripped.extraInbounds[2].users[0].auth, "");
  assert.equal(stripped.extraInbounds[3].secretKey, "");
  assert.equal(stripped.extraInbounds[3].peers[0].preSharedKey, "");
  assert.equal(stripped.extraInbounds[3].peers[0].publicKey, "client-pubkey");

  // Validation catches invalid REALITY over WS and decryption + fallbacks conflict
  const bad = structuredClone(cfg);
  bad.extraInbounds[0].transport = "ws";
  bad.extraInbounds[0].decryption = "mlkem768x25519plus.native.600s.key";
  bad.extraInbounds[0].fallbacks = [{ ...newXrayFallback(), dest: "80" }];
  const badRes = compile(bad, "xray", { mode: "template" });
  assert.ok(badRes.errors.some((e) => e.includes("REALITY")));
  assert.ok(badRes.errors.some((e) => e.includes("fallbacks")));
});

test("clashToXray emits flattened v26.x outbounds without allowInsecure and supports WireGuard + Hysteria2 salamander", () => {
  const [vless, hy2, wg] = clashToXray([
    {
      name: "Vless-Flat",
      type: "vless",
      server: "198.51.100.1",
      port: 443,
      uuid: "11111111-1111-4111-8111-111111111111",
      flow: "xtls-rprx-vision",
      tls: true,
      "skip-cert-verify": true,
      servername: "example.com",
    },
    {
      name: "Hy2-Obfs",
      type: "hysteria2",
      server: "198.51.100.2",
      port: 443,
      password: "secret",
      sni: "hy2.example.com",
      obfs: "salamander",
      "obfs-password": "obfs-secret",
    },
    {
      name: "WG-Out",
      type: "wireguard",
      server: "198.51.100.3",
      port: 51820,
      ip: "10.0.0.2/32",
      "private-key": "wg-priv",
      "public-key": "wg-pub",
    },
  ]);
  assert.equal(vless.settings.address, "198.51.100.1");
  assert.equal(vless.settings.id, "11111111-1111-4111-8111-111111111111");
  assert.equal(vless.settings.vnext, undefined);
  assert.equal(vless.streamSettings.tlsSettings.allowInsecure, undefined);
  assert.equal(hy2.streamSettings.finalmask.udp[0].type, "salamander");
  assert.equal(hy2.streamSettings.finalmask.udp[0].settings.password, "obfs-secret");
  assert.equal(wg.protocol, "wireguard");
  assert.equal(wg.settings.peers[0].endpoint, "198.51.100.3:51820");
});

test("Xray v26.x editor completions cover server inbounds, REALITY/TLS server fields, finalmask filter, and burstObservatory sampling", () => {
  const vlessIn = completion("xray", "json", '{"inbounds":[{"protocol":"vless","settings":{"dec');
  assert.ok(vlessIn.fields.includes("decryption"));
  const realitySrv = completion("xray", "json", '{"inbounds":[{"protocol":"vless","streamSettings":{"security":"reality","realitySettings":{"mld');
  assert.ok(realitySrv.fields.includes("mldsa65Seed"));
  const realityTarget = completion("xray", "json", '{"inbounds":[{"protocol":"vless","streamSettings":{"security":"reality","realitySettings":{"ser');
  assert.ok(realityTarget.fields.includes("serverNames"));
  const filterMask = completion("xray", "json", '{"inbounds":[{"protocol":"vless","streamSettings":{"finalmask":{"tcp":[{"type":"filter","settings":{"all');
  assert.ok(filterMask.fields.includes("allowedSourceIPs"));
  const freedomFinal = completion("xray", "json", '{"outbounds":[{"protocol":"freedom","settings":{"fin');
  assert.ok(freedomFinal.fields.includes("finalRules"));
  const burstSampling = completion("xray", "json", '{"burstObservatory":{"pingConfig":{"sam');
  assert.ok(burstSampling.fields.includes("sampling"));
  assert.ok(!burstSampling.fields.includes("samplingCount"));
});

test("clashToXray supports Hysteria2 quicParams (brutal/udpHop), tls-fingerprint, port-range-only, and global mux skips hysteria/wireguard", () => {
  const pinUpper = "B2:FA:12:3E:E3:E1:6B:08:54:EA:B1:A9:78:CD:A5:1B:BC:06:A2:A1:FF:78:2B:4A:0F:A6:5F:6A:B2:B6:36:56";
  const pinLower = pinUpper.replace(/:/g, "").toLowerCase();
  const [hy2Full, hy2HopOnly, vless, wg] = clashToXray([
    {
      name: "Hy2-Full",
      type: "hysteria2",
      server: "198.51.100.10",
      port: 8882,
      password: "secret",
      sni: "addons.mozilla.org",
      "tls-fingerprint": pinUpper,
      up: "50 Mbps",
      down: "300 Mbps",
      ports: "50000-51000",
      "hop-interval": "30s",
      obfs: "salamander",
      "obfs-password": "obfs-secret",
      "udp-idle-timeout": 120,
    },
    {
      name: "Hy2-HopOnly",
      type: "hysteria2",
      server: "198.51.100.11",
      ports: "20000:20010,20020",
      "hop-interval": "15s-30s",
      password: "secret",
      sni: "hy2.example.com",
    },
    {
      name: "Vless-Mux",
      type: "vless",
      server: "198.51.100.12",
      port: 443,
      uuid: "11111111-1111-4111-8111-111111111111",
      tls: true,
      servername: "example.com",
    },
    {
      name: "WG-NoMux",
      type: "wireguard",
      server: "198.51.100.13",
      port: 51820,
      ip: "10.0.0.2/32",
      "private-key": "wg-priv",
      "public-key": "wg-pub",
    },
  ]);

  assert.equal(hy2Full.protocol, "hysteria");
  assert.equal(hy2Full.settings.port, 8882);
  assert.equal(hy2Full.streamSettings.tlsSettings.pinnedPeerCertSha256, pinLower);
  assert.equal(hy2Full.streamSettings.hysteriaSettings.udpIdleTimeout, 120);
  assert.equal(hy2Full.streamSettings.finalmask.udp[0].type, "salamander");
  assert.equal(hy2Full.streamSettings.finalmask.udp[0].settings.password, "obfs-secret");
  assert.deepEqual(hy2Full.streamSettings.finalmask.quicParams, {
    congestion: "brutal",
    brutalUp: "50 mbps",
    brutalDown: "300 mbps",
    udpHop: { port: "50000-51000", interval: 30 },
  });

  assert.equal(hy2HopOnly.settings.port, 20000);
  assert.deepEqual(hy2HopOnly.streamSettings.finalmask.quicParams, {
    udpHop: { port: "20000-20010,20020", interval: "15-30" },
  });

  assert.throws(() => clashToXray([{ name: "BadObfs", type: "hysteria2", server: "1.1.1.1", port: 443, password: "p", obfs: "gecko" }]), /\(obfs\)/);
  assert.throws(() => clashToXray([{ name: "BadPorts", type: "hysteria2", server: "1.1.1.1", port: 443, password: "p", ports: "99999-100" }]), /\(ports\)/);
  assert.throws(() => clashToXray([{ name: "BadInt", type: "hysteria2", server: "1.1.1.1", port: 443, password: "p", ports: "1000-2000", "hop-interval": "invalid" }]), /\(hop-interval\)/);

  // Global mux applies to VLESS but skips Hysteria2 and WireGuard
  const cfg = createPreset("xray", "simple");
  cfg.nodes = [hy2Full, vless, wg];
  cfg.outbound.muxEnabled = true;
  const compiled = compile(cfg, "xray", { mode: "full" });
  assert.deepEqual(compiled.errors, []);
  const outByTag = new Map(compiled.config.outbounds.map((o) => [o.tag, o]));
  assert.equal(outByTag.get("Vless-Mux").mux?.enabled, true);
  assert.equal(outByTag.get("Hy2-Full").mux, undefined);
  assert.equal(outByTag.get("WG-NoMux").mux, undefined);
});

test("Xray Hysteria2 server inbound compiles, validates, redacts, and round-trips salamander, quicParams, and masquerade headers", () => {
  const cfg = createPreset("xray", "server-hysteria2");
  const hy2 = cfg.extraInbounds[0];
  hy2.users = [{ ...newXrayInboundUser("hysteria"), auth: "hy2-auth-secret", email: "hy2@example.com" }];
  hy2.salamanderPassword = "sal-secret-password";
  hy2.allowedSourceIPs = "10.0.0.0/8";
  hy2.quicCongestion = "brutal";
  hy2.quicBrutalUp = "100 mbps";
  hy2.quicBrutalDown = "200 mbps";
  hy2.masqueradeHeaders = "Server: nginx\nX-Frame-Options: DENY";

  const res = compile(cfg, "xray", { mode: "full" });
  assert.deepEqual(res.errors, []);
  const inb = res.config.inbounds.find((i) => i.tag === "hy2-in");
  assert.deepEqual(inb.streamSettings.hysteriaSettings.masquerade.headers, {
    Server: "nginx",
    "X-Frame-Options": "DENY",
  });
  assert.equal(inb.streamSettings.finalmask.udp.length, 2);
  assert.deepEqual(inb.streamSettings.finalmask.udp[0], {
    type: "salamander",
    settings: { password: "sal-secret-password" },
  });
  assert.deepEqual(inb.streamSettings.finalmask.udp[1], {
    type: "filter",
    settings: { allowedSourceIPs: ["10.0.0.0/8"] },
  });
  assert.deepEqual(inb.streamSettings.finalmask.quicParams, {
    congestion: "brutal",
    brutalUp: "100 mbps",
    brutalDown: "200 mbps",
  });

  const ext = extractConfigSection(res, "xray", "inbounds");
  const synced = syncSectionToConfig("xray", "inbounds", ext.text, cfg);
  assert.deepEqual(synced.errors, []);
  assert.equal(synced.exactMatch, true);
  assert.equal(synced.config.extraInbounds[0].salamanderPassword, "sal-secret-password");
  assert.equal(synced.config.extraInbounds[0].quicCongestion, "brutal");
  assert.equal(synced.config.extraInbounds[0].quicBrutalUp, "100 mbps");
  assert.equal(synced.config.extraInbounds[0].quicBrutalDown, "200 mbps");
  assert.equal(synced.config.extraInbounds[0].masqueradeHeaders, "Server: nginx\nX-Frame-Options: DENY");

  const stripped = stripSecrets({ clients: { xray: cfg }, subscriptions: [] }).clients.xray;
  assert.equal(stripped.extraInbounds[0].users[0].auth, "");
  assert.equal(stripped.extraInbounds[0].salamanderPassword, "");
  assert.equal(stripped.extraInbounds[0].quicCongestion, "brutal");
  assert.equal(stripped.extraInbounds[0].masqueradeHeaders, "Server: nginx\nX-Frame-Options: DENY");

  // Validation catches non-TLS, missing masquerade url, and invalid statusCode
  const bad = structuredClone(cfg);
  bad.extraInbounds[0].security = "none";
  bad.extraInbounds[0].masqueradeUrl = "";
  const badRes = compile(bad, "xray", { mode: "template" });
  assert.ok(badRes.errors.some((e) => e.includes("TLS")));
  assert.ok(badRes.errors.some((e) => e.includes("url")));
});

test("sing-box 1.15 Hysteria2 outbound compiles structured fields + extra JSON, validates, redacts secrets, and round-trips losslessly", () => {
  const cfg = createPreset("singbox", "simple");
  cfg.groups.push({
    id: "sb-hy2-1",
    name: "Hy2-Direct",
    type: "hysteria2",
    server: "hy2.example.com",
    serverPort: 8882,
    password: "hy2-secret-password",
    serverPorts: "50000-51000\n52000",
    hopInterval: "30s",
    hopIntervalMax: "60s",
    upMbps: 50,
    downMbps: 300,
    obfsType: "gecko",
    obfsPassword: "gecko-secret-password",
    bbrProfile: "aggressive",
    tlsEnabled: true,
    tlsServerName: "addons.mozilla.org",
    tlsInsecure: true,
    tlsAlpn: "h3",
    values: JSON.stringify({
      obfs: { min_packet_size: 64, max_packet_size: 1024 },
      tls: { certificate: ["-----BEGIN CERTIFICATE-----\nDEMO\n-----END CERTIFICATE-----"] },
      brutal_debug: true,
      idle_timeout: "45s",
    }, null, 2),
  });

  const res = compile(cfg, "singbox", { mode: "template" });
  assert.deepEqual(res.errors, []);
  const out = res.config.outbounds.find((o) => o.tag === "Hy2-Direct");
  assert.equal(out.type, "hysteria2");
  assert.equal(out.server, "hy2.example.com");
  assert.equal(out.server_port, 8882);
  assert.deepEqual(out.server_ports, ["50000:51000", "52000:52000"]);
  assert.equal(out.hop_interval, "30s");
  assert.equal(out.hop_interval_max, "60s");
  assert.equal(out.up_mbps, 50);
  assert.equal(out.down_mbps, 300);
  assert.equal(out.bbr_profile, "aggressive");
  assert.deepEqual(out.obfs, {
    type: "gecko",
    password: "gecko-secret-password",
    min_packet_size: 64,
    max_packet_size: 1024,
  });
  assert.deepEqual(out.tls, {
    enabled: true,
    server_name: "addons.mozilla.org",
    insecure: true,
    alpn: ["h3"],
    certificate: ["-----BEGIN CERTIFICATE-----\nDEMO\n-----END CERTIFICATE-----"],
  });
  assert.equal(out.brutal_debug, true);
  assert.equal(out.idle_timeout, "45s");

  // Lossless round-trip via section-sync
  const ext = extractConfigSection(res, "singbox", "groups");
  const synced = syncSectionToConfig("singbox", "groups", ext.text, cfg, { mode: "template" });
  assert.deepEqual(synced.errors, []);
  assert.equal(synced.exactMatch, true);
  const syncedGroup = synced.config.groups.find((g) => g.name === "Hy2-Direct");
  assert.equal(syncedGroup.obfsType, "gecko");
  assert.equal(syncedGroup.obfsPassword, "gecko-secret-password");
  assert.equal(syncedGroup.bbrProfile, "aggressive");
  assert.equal(syncedGroup.tlsServerName, "addons.mozilla.org");
  assert.equal(syncedGroup.tlsEnabled, true);
  const syncedExtra = JSON.parse(syncedGroup.values);
  assert.deepEqual(syncedExtra.obfs, { min_packet_size: 64, max_packet_size: 1024 });
  assert.deepEqual(syncedExtra.tls, { certificate: ["-----BEGIN CERTIFICATE-----\nDEMO\n-----END CERTIFICATE-----"] });
  assert.equal(syncedExtra.brutal_debug, true);

  // Secret stripping redacts password + obfsPassword while keeping non-sensitive fields and values
  const stripped = stripSecrets({ clients: { singbox: cfg }, subscriptions: [] }).clients.singbox;
  const strippedHy2 = stripped.groups.find((g) => g.name === "Hy2-Direct");
  assert.equal(strippedHy2.password, "");
  assert.equal(strippedHy2.obfsPassword, "");
  assert.equal(strippedHy2.obfsType, "gecko");
  assert.equal(strippedHy2.serverPorts, "50000-51000\n52000");
  assert.equal(strippedHy2.tlsServerName, "addons.mozilla.org");
  assert.ok(strippedHy2.values.includes("brutal_debug"));

  // Validation catches invalid server_ports format in extra JSON and negative bandwidth
  const bad = structuredClone(cfg);
  const badHy2 = bad.groups.find((g) => g.name === "Hy2-Direct");
  badHy2.upMbps = -5;
  badHy2.values = JSON.stringify({ server_ports: ["50000-51000"] });
  const badRes = compile(bad, "singbox", { mode: "template" });
  assert.ok(badRes.errors.some((e) => e.includes("server_ports")));
  assert.ok(badRes.errors.some((e) => e.includes("up_mbps")));
});

test('sing-box 1.15 nested oneOf completion resolves inbounds/outbounds/services, DNSRule.query_type, and JSON/YAML/CONF edge cases', () => {
  // C4: sing-box inbounds & outbounds do not collapse to anytls
  const inbText = '{\n  "inbounds": [\n    {\n      "type": ""\n    }\n  ]\n}';
  const inbPos = inbText.indexOf('""') + 1;
  const inbComp = editorCompletion(inbText, inbPos, { client: 'singbox', format: 'json', scope: 'full' });
  const inbLabels = inbComp?.fields || [];
  assert.ok(inbLabels.includes('tun') && inbLabels.includes('mixed') && inbLabels.includes('socks'), 'inbounds type choices: ' + inbLabels.join(','));

  const outText = '{\n  "outbounds": [\n    {\n      "type": ""\n    }\n  ]\n}';
  const outPos = outText.indexOf('""') + 1;
  const outComp = editorCompletion(outText, outPos, { client: 'singbox', format: 'json', scope: 'full' });
  const outLabels = outComp?.fields || [];
  assert.ok(outLabels.includes('selector') && outLabels.includes('urltest') && outLabels.includes('direct'), 'outbounds type choices: ' + outLabels.join(','));

  // H17: DNSRule.query_type array completion
  const qtText = '{\n  "dns": {\n    "rules": [\n      {\n        "query_type": [""]\n      }\n    ]\n  }\n}';
  const qtPos = qtText.indexOf('""') + 1;
  const qtComp = editorCompletion(qtText, qtPos, { client: 'singbox', format: 'json', scope: 'full' });
  assert.ok((qtComp?.fields || []).includes('A') && (qtComp?.fields || []).includes('AAAA'));

  // H17: JSON enum with comma/plus (Xray "tcp,udp" & "fakedns+others")
  const xrNet = '{\n  "routing": {\n    "rules": [\n      {\n        "network": "tcp,"\n      }\n    ]\n  }\n}';
  const xrNetComp = editorCompletion(xrNet, xrNet.indexOf('tcp,') + 4, { client: 'xray', format: 'json', scope: 'full' });
  assert.ok((xrNetComp?.fields || []).includes('tcp,udp'));

  // H17: Loon emoji/spaced group name & comment line suppression
  const loonGrp = '[Proxy Group]\n🟣 Default = ';
  const loonComp = editorCompletion(loonGrp, loonGrp.length, { client: 'loon', format: 'conf', scope: 'full' });
  assert.ok((loonComp?.fields || []).includes('select'));
  const loonCmt = '[General]\n# dns-s';
  assert.equal(editorCompletion(loonCmt, loonCmt.length, { client: 'loon', format: 'conf', scope: 'full' }), null);
});

test('sing-box-lx schema overlays LX root, outbounds, endpoints, DNS group, XHTTP, and LAN sniffers without mutating vanilla singbox', () => {
  // Root lx schema exists only on singbox-lx
  const lxDetour = schemaAt('singbox-lx', ['lx', 'detour']);
  assert.ok(lxDetour && lxDetour.properties?.mtu_align);
  assert.deepEqual(schemaAt('singbox', ['lx']), {});

  // Root completion includes lx for singbox-lx but not singbox
  const rootText = '{\n  ""\n}';
  const rootPos = rootText.indexOf('""') + 1;
  const lxRootComp = editorCompletion(rootText, rootPos, { client: 'singbox-lx', format: 'json', scope: 'full' });
  const sbRootComp = editorCompletion(rootText, rootPos, { client: 'singbox', format: 'json', scope: 'full' });
  assert.ok((lxRootComp?.fields || []).includes('lx'));
  assert.equal((sbRootComp?.fields || []).includes('lx'), false);

  // Outbound types include chain, masque, trusttunnel, impair for singbox-lx
  const outText = '{\n  "outbounds": [\n    {\n      "type": ""\n    }\n  ]\n}';
  const outPos = outText.indexOf('""') + 1;
  const lxOutComp = editorCompletion(outText, outPos, { client: 'singbox-lx', format: 'json', scope: 'full' });
  const sbOutComp = editorCompletion(outText, outPos, { client: 'singbox', format: 'json', scope: 'full' });
  for (const t of ['chain', 'masque', 'trusttunnel', 'impair']) {
    assert.ok((lxOutComp?.fields || []).includes(t), 'expected LX outbound type ' + t);
    assert.equal((sbOutComp?.fields || []).includes(t), false, 'vanilla singbox should not include ' + t);
  }

  // Inbound types include trusttunnel for singbox-lx
  const inbText = '{\n  "inbounds": [\n    {\n      "type": ""\n    }\n  ]\n}';
  const inbPos = inbText.indexOf('""') + 1;
  const lxInbComp = editorCompletion(inbText, inbPos, { client: 'singbox-lx', format: 'json', scope: 'full' });
  const sbInbComp = editorCompletion(inbText, inbPos, { client: 'singbox', format: 'json', scope: 'full' });
  assert.ok((lxInbComp?.fields || []).includes('trusttunnel'));
  assert.equal((sbInbComp?.fields || []).includes('trusttunnel'), false);

  // DNS server types include group for singbox-lx
  const dnsText = '{\n  "dns": {\n    "servers": [\n      {\n        "type": ""\n      }\n    ]\n  }\n}';
  const dnsPos = dnsText.indexOf('""') + 1;
  const lxDnsComp = editorCompletion(dnsText, dnsPos, { client: 'singbox-lx', format: 'json', scope: 'full' });
  assert.ok((lxDnsComp?.fields || []).includes('group'));
});
