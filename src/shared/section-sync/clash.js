import YAML from "yaml";
import { tx } from "../i18n.js";
import { clashNodeNameMode } from "../model/clash-node-names.js";
import {
  CLASH_DNS_POLICY_FIELDS, CLASH_LISTENER_TYPES, SUBSCRIPTION_ALL_ID, SUBSCRIPTION_MANUAL_ID,
  activeClientConfig, extractUrlExtension, fileTag, uid, newClashListener, newRule, lines, ruleTypesFor, withoutRemoteNodes,
} from "../model.js";
import { FORBIDDEN_KEYS, groupIncludedSubscriptions, groupSources, parseDurationSeconds, ruleMap } from "../compiler/shared.js";
import { clashDnsPolicyMap, clashDnsRuleSetTags, clashExcludeFilter, clashSubscriptions } from "../compiler/clash.js";
import {
  boolVal,
  canonicalEqual,
  clearEntryDisabled,
  createEntryMatcher,
  csvStr,
  hostsStr,
  intVal,
  listStr,
  preserveOmittedGroups,
  syncGroupMembers,
  syncTextLineEntries,
} from "./helpers.js";

const CLASH_SUPPORTED_RULE_TYPES = new Set(ruleTypesFor("clash").map(([type]) => type));
const REVERSE_CLASH_RULE_MAP = Object.fromEntries(
  Object.entries(ruleMap)
    .filter(([k]) => k !== "ip_cidr" && CLASH_SUPPORTED_RULE_TYPES.has(k))
    .map(([k, v]) => [v.toUpperCase(), k]),
);

const DEFAULT_CLASH_PROVIDER_URL = "https://www.gstatic.com/generate_204";

function triBoolStr(v) {
  if (v === true || v === "true") return "true";
  if (v === false || v === "false") return "false";
  return "";
}

// Only a scalar carried through unchanged from an automatic preview is automatic.
// Literal imports and explicit edits are fixed, even when they spell "[subscription]".
export function prepareClashProviderSync(c, subscriptions, baseline, text) {
  const remote = clashSubscriptions(subscriptions, c.groups, c.remoteProviders);
  const auto = new Set();
  let prefixEdited = false;
  let previous, edited;
  for (const { id, tag, provider } of remote) {
    if (typeof baseline !== "string" || !baseline) break;
    const opt = c.remoteProviders?.[id];
    if (
      opt?.nodeNameMode !== "all" || String(opt.overridePrefix ?? "").trim() || opt.nodeNamePrefixSource === "none"
    ) continue;
    previous ??= YAML.parseDocument(baseline);
    edited ??= YAML.parseDocument(text);
    const path = ["proxy-providers", tag, "override", "additional-prefix"];
    const before = previous.getIn(path, true);
    const after = edited.getIn(path, true);
    if (!YAML.isScalar(before) || !YAML.isScalar(after) ||
        before.value !== provider.override?.["additional-prefix"] || after.value !== before.value) continue;
    const literal = baseline.slice(before.range[0], before.range[1]);
    if (text.slice(after.range[0], after.range[1]) === literal) auto.add(tag);
    else prefixEdited = true;
  }
  return { remote, auto, prefixEdited };
}

function parseClashRemoteProviderEntry(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const opt = {};
  const interval = parseDurationSeconds(raw.interval);
  if (interval !== undefined && interval !== 3600) opt.interval = interval;
  if (raw.path) opt.path = String(raw.path).trim();
  if (raw.proxy) opt.proxy = String(raw.proxy).trim();
  const sizeLimit = intVal(raw["size-limit"], "");
  if (sizeLimit !== "") opt.sizeLimit = sizeLimit;
  if (raw.filter) opt.filter = String(raw.filter).trim();
  if (raw["exclude-filter"]) opt.excludeFilter = String(raw["exclude-filter"]).trim();
  if (raw["exclude-type"]) opt.excludeType = String(raw["exclude-type"]).trim();

  if (raw.header && typeof raw.header === "object" && !Array.isArray(raw.header)) {
    const headerLines = [];
    for (const [key, val] of Object.entries(raw.header)) {
      if (FORBIDDEN_KEYS.has(key)) continue;
      const vals = Array.isArray(val) ? val.map(String) : val !== undefined && val !== null ? [String(val)] : [];
      if (key.toLowerCase() === "user-agent" && vals.length === 1 && !opt.userAgent) {
        opt.userAgent = vals[0].trim();
      } else {
        for (const item of vals) headerLines.push(key + ": " + item);
      }
    }
    if (headerLines.length) opt.headers = headerLines.join("\n");
  }

  const hc = raw["health-check"];
  if (hc && typeof hc === "object" && !Array.isArray(hc)) {
    if (hc.enable === false) {
      opt.healthCheckEnable = false;
    } else {
      const hcUrl = hc.url ? String(hc.url).trim() : "";
      if (hcUrl && hcUrl !== DEFAULT_CLASH_PROVIDER_URL) opt.healthCheckUrl = hcUrl;
      const hcInt = parseDurationSeconds(hc.interval);
      if (hcInt !== undefined && hcInt !== 300) opt.healthCheckInterval = hcInt;
      const hcTimeout = intVal(hc.timeout, "");
      if (hcTimeout !== "") opt.healthCheckTimeout = hcTimeout;
      if (hc.lazy === false) opt.healthCheckLazy = false;
      if (hc["expected-status"] !== undefined && String(hc["expected-status"]).trim()) {
        opt.healthCheckExpectedStatus = String(hc["expected-status"]).trim();
      }
    }
  }

  const ov = raw.override;
  if (ov && typeof ov === "object" && !Array.isArray(ov)) {
    const prefix = String(ov["additional-prefix"] ?? "");
    const suffix = String(ov["additional-suffix"] ?? "");
    if (prefix.trim() || suffix.trim()) {
      opt.nodeNameMode = "all";
      if (prefix.trim()) opt.overridePrefix = prefix;
      else opt.nodeNamePrefixSource = "none";
      if (suffix.trim()) opt.overrideSuffix = suffix;
    }
    if (ov["dialer-proxy"]) opt.overrideDialerProxy = String(ov["dialer-proxy"]).trim();
    if (ov["interface-name"]) opt.overrideInterfaceName = String(ov["interface-name"]).trim();
    const mark = intVal(ov["routing-mark"], "");
    if (mark !== "") opt.overrideRoutingMark = mark;
    for (const [yamlKey, fieldKey] of [
      ["udp", "overrideUdp"],
      ["tfo", "overrideTfo"],
      ["mptcp", "overrideMptcp"],
      ["skip-cert-verify", "overrideSkipCertVerify"],
      ["udp-over-tcp", "overrideUdpOverTcp"],
    ]) {
      const val = triBoolStr(ov[yamlKey]);
      if (val) opt[fieldKey] = val;
    }
  }
  return opt;
}

function syncClashRemoteProviders(parsedProviders, { remote, auto }, c) {
  if (!remote.length) return;
  const providersObj =
    parsedProviders && typeof parsedProviders === "object" && !Array.isArray(parsedProviders)
      ? parsedProviders
      : parsedProviders === undefined || parsedProviders === null
        ? {}
        : null;
  if (!providersObj) return;
  const next = { ...(c.remoteProviders || {}) };
  for (const { id, tag } of remote) {
    if (Object.hasOwn(providersObj, tag)) {
      const parsedOpt = parseClashRemoteProviderEntry(providersObj[tag]);
      if (auto.has(tag)) delete parsedOpt.overridePrefix;
      const ov = providersObj[tag]?.override;
      const hasAffixes = ov && (Object.hasOwn(ov, "additional-prefix") || Object.hasOwn(ov, "additional-suffix"));
      if (!hasAffixes && clashNodeNameMode(next[id]) === "duplicates") {
        // A dormant inline-only setting has no representation in a remote provider.
        for (const key of ["nodeNameMode", "overridePrefix", "overrideSuffix", "nodeNamePrefixSource"]) {
          if (Object.hasOwn(next[id], key)) parsedOpt[key] = next[id][key];
        }
      }
      if (Object.keys(parsedOpt).length) next[id] = parsedOpt;
      else delete next[id];
    } else {
      const existing = Object.hasOwn(next, id) && next[id] && typeof next[id] === "object" ? next[id] : {};
      next[id] = { ...existing, enabled: false };
    }
  }
  if (Object.keys(next).length) c.remoteProviders = next;
  else delete c.remoteProviders;
}

function buildClashProviderSource(tag, raw, existing) {
  const url = String(raw?.url || existing?.url || "").trim();
  let path = existing?.path || tag;
  let ext =
    existing?.ext !== undefined && existing?.ext !== null
      ? String(existing.ext)
      : raw?.format === "yaml"
        ? "yaml"
        : raw?.format === "text"
          ? "list"
          : "mrs";
  if (url && url !== existing?.url) {
    try {
      const pathname = new URL(url).pathname.replace(/^\/+/, "");
      if (pathname) path = pathname;
      ext = extractUrlExtension(url);
    } catch {
      // Keep fallback path/ext for draft URLs.
    }
  }
  const extLower = String(ext || "").toLowerCase();
  const inferredFormat =
    extLower === "mrs" ? "mrs" : ["yaml", "yml"].includes(extLower) ? "yaml" : "text";
  const rawFormat = raw?.format ? String(raw.format).toLowerCase() : "";
  const explicitFormat = ["mrs", "yaml", "text"].includes(rawFormat)
    ? rawFormat
    : existing?.format || "";
  const effectiveFormat = explicitFormat || inferredFormat;
  const defaultCacheExt =
    extLower || (effectiveFormat === "mrs" ? "mrs" : effectiveFormat === "yaml" ? "yaml" : "list");
  const defaultCachePath = "./rules/" + tag + "." + defaultCacheExt;
  const rawCachePath = typeof raw?.path === "string" ? raw.path.trim() : "";
  const cachePath =
    rawCachePath && rawCachePath !== defaultCachePath
      ? rawCachePath
      : !rawCachePath && existing?.cachePath
        ? existing.cachePath
        : "";
  return {
    ...(existing?.id ? { id: existing.id } : {}),
    tag,
    name: existing?.name || tag,
    path,
    ext,
    url,
    ...(explicitFormat && explicitFormat !== inferredFormat ? { format: explicitFormat } : {}),
    ...(raw?.behavior ? { behavior: String(raw.behavior) } : existing?.behavior ? { behavior: existing.behavior } : {}),
    ...(raw?.proxy ? { proxy: String(raw.proxy) } : {}),
    ...(cachePath ? { cachePath } : {}),
    ...(raw?.interval !== undefined
      ? { interval: intVal(raw.interval, 86400) }
      : existing?.interval !== undefined
        ? { interval: existing.interval }
        : {}),
  };
}

export function syncClash(section, parsed, c, subscriptions = [], options = {}) {
  const g = (c.general ??= {});
  const d = (c.dns ??= {});
  const i = (c.inbound ??= {});
  const p = (c.panel ??= {});

  if (section === "general") {
    if ("mode" in parsed) g.mode = String(parsed.mode || "rule");
    if ("log-level" in parsed) c.logLevel = String(parsed["log-level"] || "info");
    if ("ipv6" in parsed) c.ipv6 = boolVal(parsed.ipv6, c.ipv6);
    g.findProcessMode = parsed["find-process-mode"] ? String(parsed["find-process-mode"]) : "strict";
    g.unifiedDelay = boolVal(parsed["unified-delay"], false);
    g.tcpConcurrent = boolVal(parsed["tcp-concurrent"], false);
    g.globalClientFingerprint = parsed["global-client-fingerprint"]
      ? String(parsed["global-client-fingerprint"])
      : "";
    g.globalUa = parsed["global-ua"] ? String(parsed["global-ua"]) : "";
    g.interfaceName = parsed["interface-name"] ? String(parsed["interface-name"]) : "";
    g.routingMark = intVal(parsed["routing-mark"], "");
    g.disableKeepAlive = boolVal(parsed["disable-keep-alive"], false);
    g.keepAliveIdle = intVal(parsed["keep-alive-idle"], "");
    g.keepAliveInterval = intVal(parsed["keep-alive-interval"], "");

    const prof = parsed.profile || {};
    g.storeSelected = prof["store-selected"] !== false;
    g.storeFakeIp = prof["store-fake-ip"] !== false;
    g.etagSupport = parsed["etag-support"] !== false;

    const sn = parsed.sniffer;
    g.snifferEnable = Boolean(sn?.enable);
    if (sn && typeof sn === "object") {
      g.snifferParsePureIp = sn["parse-pure-ip"] !== false;
      g.snifferForceDnsMapping = sn["force-dns-mapping"] !== false;
      g.snifferOverrideDestination = boolVal(sn["override-destination"], false);
      g.snifferHttpPorts = csvStr(sn.sniff?.HTTP?.ports);
      g.snifferHttpOverrideDestination = typeof sn.sniff?.HTTP?.["override-destination"] === "boolean"
        ? sn.sniff.HTTP["override-destination"]
        : undefined;
      g.snifferTlsPorts = csvStr(sn.sniff?.TLS?.ports);
      g.snifferQuicPorts = csvStr(sn.sniff?.QUIC?.ports);
      g.snifferForceDomain = listStr(sn["force-domain"]);
      g.snifferSkipDomain = listStr(sn["skip-domain"]);
    }

    g.geodataMode = boolVal(parsed["geodata-mode"], false);
    g.geodataLoader = parsed["geodata-loader"] ? String(parsed["geodata-loader"]) : "standard";
    g.geositeMatcher = parsed["geosite-matcher"] ? String(parsed["geosite-matcher"]) : "succinct";
    g.geoAutoUpdate = boolVal(parsed["geo-auto-update"], false);
    if (parsed["geo-update-interval"] !== undefined) {
      g.geoUpdateInterval = intVal(parsed["geo-update-interval"], 24);
    }
    const geox = parsed["geox-url"] || {};
    g.geoxGeoip = geox.geoip ? String(geox.geoip) : "";
    g.geoxGeosite = geox.geosite ? String(geox.geosite) : "";
    g.geoxMmdb = geox.mmdb ? String(geox.mmdb) : "";
    g.geoxAsn = geox.asn ? String(geox.asn) : "";

    const ntp = parsed.ntp;
    g.ntpEnable = Boolean(ntp?.enable);
    if (ntp && typeof ntp === "object") {
      if (ntp.server !== undefined) g.ntpServer = String(ntp.server);
      if (ntp.port !== undefined) g.ntpPort = intVal(ntp.port, 123);
      if (ntp.interval !== undefined) g.ntpInterval = intVal(ntp.interval, 30);
      g.ntpDialerProxy = ntp["dialer-proxy"] ? String(ntp["dialer-proxy"]) : "";
      g.ntpWriteToSystem = boolVal(ntp["write-to-system"], false);
    }
    return;
  }

  if (section === "dns") {
    const dns = parsed.dns;
    if (dns && typeof dns === "object") {
      if ("enable" in dns) d.enabled = boolVal(dns.enable, true);
      if ("listen" in dns) d.listen = String(dns.listen || "");
      if ("ipv6" in dns) d.ipv6 = boolVal(dns.ipv6, c.ipv6);
      if ("enhanced-mode" in dns) d.mode = String(dns["enhanced-mode"] || "fake-ip");
      d.cacheAlgorithm = dns["cache-algorithm"] ? String(dns["cache-algorithm"]) : "lru";
      d.respectRules = boolVal(dns["respect-rules"], false);
      d.preferH3 = boolVal(dns["prefer-h3"], false);
      d.useHosts = dns["use-hosts"] !== false;
      d.useSystemHosts = dns["use-system-hosts"] !== false;
      d.directNameserverFollowPolicy = boolVal(dns["direct-nameserver-follow-policy"], false);
      if ("fake-ip-range" in dns) d.fakeip = String(dns["fake-ip-range"] || "");
      d.fakeip6 = dns["fake-ip-range6"] ? String(dns["fake-ip-range6"]) : "";
      d.fakeIpTtl = intVal(dns["fake-ip-ttl"], "");
      d.fakeFilterMode = dns["fake-ip-filter-mode"] ? String(dns["fake-ip-filter-mode"]) : "blacklist";
      if ("fake-ip-filter" in dns) d.fakeFilter = listStr(dns["fake-ip-filter"]);
      if ("nameserver" in dns) {
        d.nameservers = syncTextLineEntries(c, "dns.textServers:dns.nameservers", d.nameservers, listStr(dns.nameserver));
      }
      if ("default-nameserver" in dns) {
        d.defaultNameservers = syncTextLineEntries(c, "dns.textServers:dns.defaultNameservers", d.defaultNameservers, listStr(dns["default-nameserver"]));
      }
      if ("proxy-server-nameserver" in dns) {
        d.proxyNameservers = syncTextLineEntries(c, "dns.textServers:dns.proxyNameservers", d.proxyNameservers, listStr(dns["proxy-server-nameserver"]));
      }
      d.directNameservers = syncTextLineEntries(c, "dns.textServers:dns.directNameservers", d.directNameservers, listStr(dns["direct-nameserver"]));
      d.fallback = syncTextLineEntries(c, "dns.textServers:dns.fallback", d.fallback, listStr(dns.fallback));
      const ff = dns["fallback-filter"];
      if (ff && typeof ff === "object") {
        d.fallbackGeoip = ff.geoip !== false;
        d.fallbackGeoipCode = ff["geoip-code"] ? String(ff["geoip-code"]) : "CN";
        d.fallbackGeosite = listStr(ff.geosite);
        d.fallbackIpcidr = listStr(ff.ipcidr);
        d.fallbackDomain = listStr(ff.domain);
      } else {
        d.fallbackGeoip = true;
        d.fallbackGeoipCode = "CN";
        d.fallbackGeosite = "";
        d.fallbackIpcidr = "";
        d.fallbackDomain = "";
      }
      for (const [key, yamlKey] of CLASH_DNS_POLICY_FIELDS) {
        const policies = dns[yamlKey];
        const entries = policies && typeof policies === "object" ? Object.entries(policies) : [];
        // Preserve grouped matches and hidden rule-set tags when only other DNS fields changed.
        if (key === "proxyPolicies" && d[key]?.length) {
          const active = activeClientConfig({
            dns: { [key]: d[key] }, ruleSources: c.ruleSources, entryEnabled: c.entryEnabled,
          });
          if (canonicalEqual(entries, Object.entries(clashDnsPolicyMap(active.dns[key])))) continue;
        }
        const policyMatcher = createEntryMatcher(c, "dns." + key, d[key] || []);
        const nextPolicies = entries.map(([dom, srv], idx) => {
          const matched = policyMatcher.take((p) => p.domains === dom) || policyMatcher.takeActiveAt(idx);
          return policyMatcher.track(
            {
              id: matched?.item?.id || uid(),
              domains: dom,
              servers: listStr(srv),
            },
            matched,
          );
        });
        d[key] = policyMatcher.preserveDisabled(nextPolicies);
      }
    }
    if ("hosts" in parsed) d.hosts = hostsStr(parsed.hosts);
    else d.hosts = "";
    return;
  }

  if (section === "inbounds") {
    if ("bind-address" in parsed) i.listen = String(parsed["bind-address"] || "*");
    if ("mixed-port" in parsed) {
      i.mixed = true;
      clearEntryDisabled(c, "inbound.entries", "mixed");
      i.port = intVal(parsed["mixed-port"], i.port);
    } else {
      i.mixed = false;
    }
    if ("allow-lan" in parsed) i.allowLan = boolVal(parsed["allow-lan"], false);
    i.httpPort = intVal(parsed.port, "");
    i.socksPort = intVal(parsed["socks-port"], "");
    i.redirPort = intVal(parsed["redir-port"], "");
    i.tproxyPort = intVal(parsed["tproxy-port"], "");
    i.lanAllowedIps = listStr(parsed["lan-allowed-ips"]);
    i.lanDisallowedIps = listStr(parsed["lan-disallowed-ips"]);
    i.skipAuthPrefixes = listStr(parsed["skip-auth-prefixes"]);
    i.inboundTfo = boolVal(parsed["inbound-tfo"], false);
    i.inboundMptcp = boolVal(parsed["inbound-mptcp"], false);
    if (Array.isArray(parsed.authentication) && parsed.authentication[0]) {
      const pair = String(parsed.authentication[0]);
      const sep = pair.indexOf(":");
      if (sep >= 0) {
        i.username = pair.slice(0, sep);
        i.password = pair.slice(sep + 1);
      }
    } else if (!("authentication" in parsed)) {
      i.username = "";
      i.password = "";
    }
    const tun = parsed.tun;
    i.tun = Boolean(tun?.enable);
    if (i.tun) clearEntryDisabled(c, "inbound.entries", "tun");
    if (tun && typeof tun === "object") {
      i.device = tun.device ? String(tun.device) : "";
      if (tun.mtu !== undefined) i.mtu = intVal(tun.mtu, 1500);
      if (tun.stack !== undefined) i.stack = String(tun.stack);
      i.autoRoute = tun["auto-route"] !== false;
      i.strictRoute = boolVal(tun["strict-route"], false);
      i.autoDetectInterface = tun["auto-detect-interface"] !== false;
      i.autoRedirect = boolVal(tun["auto-redirect"], false);
      i.endpointIndependentNat = boolVal(tun["endpoint-independent-nat"], false);
      i.gso = boolVal(tun.gso, false);
      i.inet4Address = listStr(tun["inet4-address"]);
      i.inet6Address = listStr(tun["inet6-address"]);
      i.dnsHijack = listStr(tun["dns-hijack"]);
      i.routeAddress = listStr(tun["route-address"]);
      i.routeExclude = listStr(tun["route-exclude-address"]);
      i.udpTimeout = intVal(tun["udp-timeout"], "");
    }
    if (Array.isArray(parsed.listeners)) {
      const supported = new Set(CLASH_LISTENER_TYPES.map(([t]) => t));
      const isManagedListener = (item) => {
        if (!item || typeof item !== "object" || Array.isArray(item) || !supported.has(item.type)) {
          return false;
        }
        const allowed = new Set(["name", "type", "port", "listen", "proxy", "rule"]);
        if (["mixed", "socks", "http"].includes(item.type)) allowed.add("users");
        if (["mixed", "socks", "tproxy"].includes(item.type)) allowed.add("udp");
        if (item.type === "tunnel") {
          allowed.add("target");
          allowed.add("network");
        }
        if (Object.keys(item).some((k) => item[k] !== undefined && !allowed.has(k))) return false;
        if (item.users !== undefined) {
          if (!Array.isArray(item.users) || item.users.length > 1) return false;
          const u = item.users[0];
          if (u && (!u.username || !u.password || Object.keys(u).some((k) => k !== "username" && k !== "password"))) {
            return false;
          }
        }
        return true;
      };
      const listenerMatcher = createEntryMatcher(c, "listeners", c.listeners || []);
      const matchesCustomListener = (prevItem, rawItem) => {
        if (prevItem?.type !== "custom" || !prevItem.values) return false;
        try {
          return canonicalEqual(YAML.parse(prevItem.values), rawItem);
        } catch {
          return false;
        }
      };
      const nextListeners = parsed.listeners.map((item, idx) => {
        const matched = listenerMatcher.take(
          (x) => (x.name && x.name === item?.name) || matchesCustomListener(x, item),
        );
        const match = matched?.item;
        if (!isManagedListener(item)) {
          return listenerMatcher.track(
            {
              ...newClashListener("custom", idx + 1),
              id: match?.id || uid(),
              enabled: true,
              name: item?.name || tx("自定义监听", "Custom Listener"),
              values: YAML.stringify(item, { lineWidth: 0 }).trimEnd(),
            },
            matched,
          );
        }
        const auth = Array.isArray(item.users) && item.users[0] ? item.users[0] : null;
        return listenerMatcher.track(
          {
            ...newClashListener(item.type, idx + 1),
            id: match?.id || uid(),
            enabled: true,
            name: String(item.name || item.type + "-" + (idx + 1)),
            listen: item.listen ? String(item.listen) : "",
            port: intVal(item.port, 7890),
            udp: ["mixed", "socks", "tproxy"].includes(item.type)
              ? boolVal(item.udp, false)
              : item.udp !== false,
            proxy: item.proxy ? String(item.proxy) : "",
            rule: item.rule ? String(item.rule) : "",
            target: item.target ? String(item.target) : "",
            network: Array.isArray(item.network)
              ? item.network.join(",")
              : item.network
                ? String(item.network)
                : "tcp,udp",
            username: auth?.username || "",
            password: auth?.password || "",
          },
          matched,
        );
      });
      c.listeners = listenerMatcher.preserveDisabled(nextListeners);
    } else if (!("listeners" in parsed)) {
      c.listeners = createEntryMatcher(c, "listeners", c.listeners || []).preserveDisabled([]);
    }
    return;
  }

  if (section === "panel") {
    p.enabled = Boolean(
      parsed["external-controller"] ||
        parsed["external-controller-tls"] ||
        parsed["external-controller-unix"],
    );
    if ("external-controller" in parsed) p.listen = String(parsed["external-controller"] || "");
    else if (p.enabled) p.listen = "";
    if ("secret" in parsed) p.secret = String(parsed.secret || "");
    else if (p.enabled) p.secret = "";
    p.ui = parsed["external-ui"] ? String(parsed["external-ui"]) : "";
    p.url = parsed["external-ui-url"] ? String(parsed["external-ui-url"]) : "";
    p.uiName = parsed["external-ui-name"] ? String(parsed["external-ui-name"]) : "";
    p.tlsListen = parsed["external-controller-tls"] ? String(parsed["external-controller-tls"]) : "";
    p.unix = parsed["external-controller-unix"] ? String(parsed["external-controller-unix"]) : "";
    p.dohServer = parsed["external-doh-server"] ? String(parsed["external-doh-server"]) : "";
    const cors = parsed["external-controller-cors"];
    p.corsOrigins = listStr(cors?.["allow-origins"]);
    p.corsPrivateNetwork = boolVal(cors?.["allow-private-network"], false);
    return;
  }

  if (section === "groups" && (Array.isArray(parsed["proxy-groups"]) || parsed["proxy-providers"])) {
    const providers = options.clashProviders ?? prepareClashProviderSync(c, subscriptions);
    const { remote } = providers;
    syncClashRemoteProviders(parsed["proxy-providers"], providers, c);
    if (!Array.isArray(parsed["proxy-groups"])) return;
    const prev = c.groups || [];
    const groupMatcher = createEntryMatcher(c, "groups", prev);
    const byTag = new Map(remote.map(({ tag, id }) => [tag, id]));
    const remoteIds = new Set(byTag.values());
    const localConfig = { ...c, nodes: withoutRemoteNodes(c.nodes || [], remote) };
    const extraNodeNames = options.extraNodeNames || new Set();
    const nodeSet = new Set([
      ...(options.mode === "template" ? [] : localConfig.nodes.map((n) => n.name || n.tag)),
      ...extraNodeNames,
    ]);
    const mapped = parsed["proxy-groups"].map((grp) => {
      const matched = groupMatcher.take((x) => x.name === grp.name);
      const existing = matched?.item;
      const proxies = Array.isArray(grp.proxies) ? grp.proxies.map(String) : [];
      const providerNames = lines(listStr(grp.use));
      const use = providerNames.filter((tag) => !byTag.has(tag)).join("\n");
      const hasIncludeAll = Boolean(
        grp["include-all"] || grp["include-all-proxies"] || grp["include-all-providers"],
      );
      const synced = syncGroupMembers(proxies, existing, localConfig, nodeSet, "PROXY_NODE", extraNodeNames);
      const selectedRemote = providerNames.flatMap((tag) => byTag.has(tag) ? [byTag.get(tag)] : []);
      const activeRemote = remote.filter(({ id }) => c.remoteProviders?.[id]?.enabled !== false);
      const previousRemote = groupSources(existing, activeRemote).map(({ id }) => id);
      const previous = groupIncludedSubscriptions(existing);
      if (selectedRemote.length || previousRemote.length) {
        if (selectedRemote.length === previousRemote.length && selectedRemote.every((id, i) => id === previousRemote[i])) {
          synced.includeSubscriptions = previous;
        } else {
          const local = previous.includes(SUBSCRIPTION_ALL_ID)
            ? [SUBSCRIPTION_MANUAL_ID]
            : previous.filter((id) => !remoteIds.has(id));
          synced.includeSubscriptions = [...new Set([...selectedRemote, ...local])];
        }
      } else if (hasIncludeAll) {
        synced.includeSubscriptions = previous.length ? previous : [SUBSCRIPTION_ALL_ID];
      } else if (!nodeSet.size && !remote.length && !proxies.includes("PROXY_NODE")) {
        synced.includeSubscriptions = [];
      }
      const preserveLocalFilters =
        !hasIncludeAll && !providerNames.length && !previousRemote.length && !lines(existing?.use).length;
      let excludeFilter = String(grp["exclude-filter"] ?? (preserveLocalFilters ? existing?.excludeFilter || "" : ""));
      if (existing?.excludeFilter && excludeFilter !== existing.excludeFilter) {
        try {
          if (excludeFilter === clashExcludeFilter(existing)) excludeFilter = existing.excludeFilter;
        } catch {
          // A malformed draft has no compiled exclusion to restore.
        }
      }
      return groupMatcher.track(
        {
          id: existing?.id || uid(),
          name: String(grp.name || ""),
          type: String(grp.type || "select"),
          ...synced,
          ...(existing?.omitWhenEmpty ? { omitWhenEmpty: true } : {}),
          ...(existing?.requireMembers ? { requireMembers: true } : {}),
          url: grp.url ? String(grp.url) : existing?.url || "https://www.gstatic.com/generate_204",
          interval: parseDurationSeconds(grp.interval) ?? (existing?.interval || 300),
          tolerance: intVal(grp.tolerance, ""),
          timeout: intVal(grp.timeout, ""),
          strategy: grp.strategy
            ? String(grp.strategy)
            : grp.type === "load-balance"
              ? ""
              : existing?.strategy || "",
          filter: String(grp.filter ?? (preserveLocalFilters ? existing?.filter || "" : "")),
          excludeFilter,
          use,
          icon: grp.icon ? String(grp.icon) : "",
          lazy: grp.lazy !== false,
          hidden: boolVal(grp.hidden, false),
          disableUdp: boolVal(grp["disable-udp"], false),
        },
        matched,
      );
    });
    c.groups = groupMatcher.preserveDisabled(
      preserveOmittedGroups(prev, mapped, options.baselineGroupNames, c),
    );
    return;
  }

  if (section === "rules" && Array.isArray(parsed.rules)) {
    const existingProviders = new Map();
    for (const source of c.ruleSources || []) {
      const tag = source.tag || fileTag(source);
      if (tag) existingProviders.set(tag, source);
    }
    for (const source of c.nativeBase?.ruleProviders || []) {
      const tag = source.tag || fileTag(source);
      if (tag && !existingProviders.has(tag)) existingProviders.set(tag, source);
    }
    for (const rule of c.rules || []) {
      for (const source of rule.sources || []) {
        const tag = source.tag || fileTag(source);
        if (tag && !existingProviders.has(tag)) existingProviders.set(tag, source);
      }
    }
    const providersByTag = new Map(existingProviders);
    const parsedProviders = parsed["rule-providers"];
    if (parsedProviders && typeof parsedProviders === "object" && !Array.isArray(parsedProviders)) {
      for (const [tag, raw] of Object.entries(parsedProviders)) {
        if (raw && typeof raw === "object" && !Array.isArray(raw)) {
          providersByTag.set(tag, buildClashProviderSource(tag, raw, existingProviders.get(tag)));
        }
      }
    }

    const ruleMatcher = createEntryMatcher(c, "rules", c.rules || []);
    const takeExisting = (predicate) => ruleMatcher.take(predicate);

    const nextRules = [];
    for (const rawRule of parsed.rules) {
      if (typeof rawRule !== "string") continue;
      const trimmed = rawRule.trim();
      if (!trimmed || /^[#;]/.test(trimmed)) continue;
      const matchTarget = /^MATCH,([^,]+)$/i.exec(trimmed);
      if (matchTarget) {
        const target = matchTarget[1].trim();
        if (target) c.final = target;
        continue;
      }
      const ruleSetMatch = /^RULE-SET\s*,\s*([^,]+?)\s*,\s*([^,]+?)(?:\s*,\s*(no-resolve))?$/i.exec(trimmed);
      if (ruleSetMatch && providersByTag.has(ruleSetMatch[1].trim())) {
        const tag = ruleSetMatch[1].trim();
        const policy = ruleSetMatch[2].trim();
        const noResolve = Boolean(ruleSetMatch[3]);
        const matchedEntry = takeExisting(
          (r) =>
            r.type === "ruleset" &&
            (r.sources || []).length === 1 &&
            fileTag(r.sources[0]) === tag,
        );
        const matched = matchedEntry?.item;
        nextRules.push(
          ruleMatcher.track(
            {
              ...newRule(),
              id: matched?.id || uid(),
              type: "ruleset",
              name: matched?.name || tag,
              policy,
              sources: [providersByTag.get(tag)],
              ...(noResolve ? { noResolve: true } : {}),
            },
            matchedEntry,
          ),
        );
        continue;
      }
      const parts = trimmed.split(",").map((part) => part.trim());
      const kind = (parts[0] || "").toUpperCase();
      if (parts.length === 3 && Object.hasOwn(REVERSE_CLASH_RULE_MAP, kind)) {
        const type = REVERSE_CLASH_RULE_MAP[kind];
        const values = parts[1];
        const policy = parts[2];
        const matchedEntry = takeExisting((r) => r.type === type && r.values === values);
        const matched = matchedEntry?.item;
        nextRules.push(
          ruleMatcher.track(
            {
              ...newRule(),
              id: matched?.id || uid(),
              type,
              name: matched?.name || "",
              values,
              policy,
            },
            matchedEntry,
          ),
        );
        continue;
      }
      if (
        (kind === "IP-CIDR" || kind === "IP-CIDR6") &&
        (parts.length === 3 || (parts.length === 4 && parts[3].toLowerCase() === "no-resolve"))
      ) {
        const values = parts[1];
        const policy = parts[2];
        const hasNoResolve = parts.length === 4;
        const matchedEntry = takeExisting((r) => r.type === "ip_cidr" && r.values === values);
        const matched = matchedEntry?.item;
        nextRules.push(
          ruleMatcher.track(
            {
              ...newRule(),
              id: matched?.id || uid(),
              type: "ip_cidr",
              name: matched?.name || "",
              values,
              policy,
              ...(hasNoResolve ? {} : { noResolve: false }),
            },
            matchedEntry,
          ),
        );
        continue;
      }
      if (kind === "GEOIP" && parts.length === 4 && parts[3].toLowerCase() === "no-resolve") {
        const values = parts[1];
        const policy = parts[2];
        const matchedEntry = takeExisting((r) => r.type === "geoip" && r.values === values);
        const matched = matchedEntry?.item;
        nextRules.push(
          ruleMatcher.track(
            {
              ...newRule(),
              id: matched?.id || uid(),
              type: "geoip",
              name: matched?.name || "",
              values,
              policy,
              noResolve: true,
            },
            matchedEntry,
          ),
        );
        continue;
      }
      const matchedEntry = takeExisting((r) => r.type === "custom" && String(r.values || "").trim() === trimmed);
      const matched = matchedEntry?.item;
      nextRules.push(
        ruleMatcher.track(
          {
            ...newRule(),
            id: matched?.id || uid(),
            type: "custom",
            name: matched?.name || parts[0] || tx("自定义规则", "Custom Rule"),
            values: trimmed,
            policy: matched?.policy || "PROXY",
          },
          matchedEntry,
        ),
      );
    }
    c.rules = ruleMatcher.preserveDisabled(nextRules);

    if (parsedProviders && typeof parsedProviders === "object" && !Array.isArray(parsedProviders)) {
      const extraProviderTags = clashDnsRuleSetTags(d);
      const rulesetTags = new Set(
        nextRules.flatMap((r) => (r.type === "ruleset" ? (r.sources || []).map(fileTag) : [])),
      );
      for (const r of nextRules) {
        if (r.type !== "custom" || typeof r.values !== "string") continue;
        for (const m of r.values.matchAll(/\bRULE-SET\s*,\s*([^,)\s]+)/gi)) {
          const tag = m[1].trim();
          if (tag && !rulesetTags.has(tag)) extraProviderTags.add(tag);
        }
      }
      const extraRuleProviders = [...extraProviderTags]
        .filter((tag) => providersByTag.has(tag))
        .map((tag) => providersByTag.get(tag));
      if (extraRuleProviders.length) {
        c.nativeBase = { ...(c.nativeBase || {}), ruleProviders: extraRuleProviders };
      } else if (c.nativeBase?.ruleProviders) {
        delete c.nativeBase.ruleProviders;
      }
      const parsedProviderTags = Object.entries(parsedProviders)
        .filter(([, raw]) => raw && typeof raw === "object" && !Array.isArray(raw))
        .map(([tag]) => tag);
      const hasStandaloneProviders = parsedProviderTags.some(
        (tag) => !rulesetTags.has(tag) && !extraProviderTags.has(tag),
      );
      if (Array.isArray(c.ruleSources) || hasStandaloneProviders) {
        const sourceMatcher = createEntryMatcher(c, "ruleSources", c.ruleSources || []);
        const nextSources = parsedProviderTags.map((tag) => {
          const matched = sourceMatcher.take((s) => (s.tag || fileTag(s)) === tag);
          const built = providersByTag.get(tag);
          return sourceMatcher.track(
            {
              ...built,
              id: matched?.item?.id || built?.id || tag || uid(),
            },
            matched,
          );
        });
        c.ruleSources = sourceMatcher.preserveDisabled(nextSources);
      }
    }
  }
}

