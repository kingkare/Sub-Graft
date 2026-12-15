import YAML from "yaml";
import { getLocale, tx } from "../i18n.js";
import { clashNodeNameAffixes, clashNodeNameMode } from "../model/clash-node-names.js";
import {
  CLASH_DNS_POLICY_FIELDS,
  lines,
  splitLines,
  fileTag,
  inferBehavior,
  isEntryEnabled,
} from "../model.js";
import {
  FORBIDDEN_KEYS,
  addArrayComment,
  addExtensionComment,
  addMapComment,
  compileNodeRegex,
  customRules,
  groupIncludedSubscriptions,
  groupSources,
  members,
  optInt,
  parseDurationSeconds,
  parseHostsMap,
  ruleMap,
  sectionError,
  sources,
  triBool,
} from "./shared.js";

const DEFAULT_PROVIDER_INTERVAL = 3600;
const DEFAULT_HEALTH_CHECK_URL = "https://www.gstatic.com/generate_204";
const DEFAULT_HEALTH_CHECK_INTERVAL = 300;

function parseClashProviderHeaders(opt) {
  const header = Object.create(null);
  let hasUserAgent = false;
  for (const raw of String(opt?.headers || "").split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const match = /^([^:\r\n]+?)\s*:\s*(.*)$/.exec(trimmed);
    if (!match) continue;
    const key = match[1].trim();
    const val = match[2].trim();
    if (!key || FORBIDDEN_KEYS.has(key)) continue;
    if (key.toLowerCase() === "user-agent") hasUserAgent = true;
    (header[key] ??= []).push(val);
  }
  const ua = String(opt?.userAgent || "").trim();
  if (ua && !hasUserAgent) {
    header["User-Agent"] = [ua];
  }
  return Object.keys(header).length ? header : null;
}

export function clashSubscriptions(remoteSubscriptions, groups = [], remoteProviders = {}) {
  const used = new Set([
    "default", "GLOBAL", "__proto__", "prototype", "constructor",
    ...groups.map(({ name }) => name),
  ]);
  const optsMap =
    remoteProviders && typeof remoteProviders === "object" && !Array.isArray(remoteProviders)
      ? remoteProviders
      : {};
  return remoteSubscriptions.map(({ id, name, url }) => {
    const base = String(name || "").replace(/[\r\n]/g, "").trim() || id;
    let tag = base;
    for (let i = 2; used.has(tag); i++) tag = base + " " + i;
    used.add(tag);
    const opt =
      Object.hasOwn(optsMap, id) && optsMap[id] && typeof optsMap[id] === "object"
        ? optsMap[id]
        : {};
    const enabled = opt.enabled !== false;
    const interval = parseDurationSeconds(opt.interval) ?? DEFAULT_PROVIDER_INTERVAL;
    const path = String(opt.path || "").trim();
    const proxy = String(opt.proxy || "").trim();
    const sizeLimit = optInt(opt.sizeLimit);
    const filter = String(opt.filter || "").trim();
    const excludeFilter = String(opt.excludeFilter || "").trim();
    const excludeType = String(opt.excludeType || "").trim();
    const header = parseClashProviderHeaders(opt);

    const healthCheck =
      opt.healthCheckEnable === false
        ? { enable: false }
        : {
            enable: true,
            url: String(opt.healthCheckUrl || "").trim() || DEFAULT_HEALTH_CHECK_URL,
            interval: parseDurationSeconds(opt.healthCheckInterval) ?? DEFAULT_HEALTH_CHECK_INTERVAL,
            ...(optInt(opt.healthCheckTimeout) !== undefined
              ? { timeout: optInt(opt.healthCheckTimeout) }
              : {}),
            ...(opt.healthCheckLazy === false ? { lazy: false } : {}),
            ...(String(opt.healthCheckExpectedStatus || "").trim()
              ? { "expected-status": String(opt.healthCheckExpectedStatus).trim() }
              : {}),
          };

    const { prefix, suffix } = clashNodeNameMode(opt) === "all"
      ? clashNodeNameAffixes(opt, name, id)
      : {};
    const override = {
      ...(prefix ? { "additional-prefix": prefix } : {}),
      ...(suffix ? { "additional-suffix": suffix } : {}),
      ...(triBool(opt.overrideUdp) !== undefined ? { udp: triBool(opt.overrideUdp) } : {}),
      ...(triBool(opt.overrideTfo) !== undefined ? { tfo: triBool(opt.overrideTfo) } : {}),
      ...(triBool(opt.overrideMptcp) !== undefined ? { mptcp: triBool(opt.overrideMptcp) } : {}),
      ...(triBool(opt.overrideSkipCertVerify) !== undefined
        ? { "skip-cert-verify": triBool(opt.overrideSkipCertVerify) }
        : {}),
      ...(triBool(opt.overrideUdpOverTcp) !== undefined
        ? { "udp-over-tcp": triBool(opt.overrideUdpOverTcp) }
        : {}),
      ...(String(opt.overrideDialerProxy || "").trim()
        ? { "dialer-proxy": String(opt.overrideDialerProxy).trim() }
        : {}),
      ...(String(opt.overrideInterfaceName || "").trim()
        ? { "interface-name": String(opt.overrideInterfaceName).trim() }
        : {}),
      ...(optInt(opt.overrideRoutingMark) !== undefined
        ? { "routing-mark": optInt(opt.overrideRoutingMark) }
        : {}),
    };

    const provider = {
      type: "http",
      url,
      ...(path ? { path } : {}),
      interval,
      ...(proxy ? { proxy } : {}),
      ...(sizeLimit !== undefined ? { "size-limit": sizeLimit } : {}),
      ...(filter ? { filter } : {}),
      ...(excludeFilter ? { "exclude-filter": excludeFilter } : {}),
      ...(excludeType ? { "exclude-type": excludeType } : {}),
      ...(header ? { header } : {}),
      "health-check": healthCheck,
      ...(Object.keys(override).length ? { override } : {}),
    };
    return {
      id,
      tag,
      enabled,
      provider,
    };
  });
}

export function clashExcludeFilter(group, locale = getLocale()) {
  const pattern = String(group.excludeFilter || "").trim();
  if (!pattern || !group.members?.length) return pattern;
  const regex = compileNodeRegex(pattern, locale);
  const explicit = group.members.filter((name) => regex.test(name));
  if (!explicit.length) return pattern;
  const alternatives = explicit.map((name) =>
    name.replace(/[.*+?^$\{\}()|[\]\\]/g, "\\$&").replaceAll(String.fromCharCode(96), "\\x60"),
  );
  // Clash's group exclusion also applies to explicitly listed proxies.
  return "^(?!(?:" + alternatives.join("|") + ")$).*(?:" + pattern + ")";
}

function buildClashGroup(grp, c, remoteSubscriptions, mode = "template", locale = getLocale()) {
  const providerNames = groupSources(grp, remoteSubscriptions).map(({ tag }) => tag);
  const use = [...new Set([...providerNames, ...lines(grp.use)])];
  const proxies = members(grp, c, locale);
  const includeAll =
    mode === "template" && !use.length && groupIncludedSubscriptions(grp).length > 0;
  const nativeFilters = use.length > 0 || includeAll;
  const excludeFilter = nativeFilters ? clashExcludeFilter(grp, locale) : "";
  return {
    name: grp.name,
    type: grp.type,
    ...(proxies.length || (!use.length && !includeAll) ? { proxies } : {}),
    ...(grp.type !== "select"
      ? {
          url: grp.url,
          interval: parseDurationSeconds(grp.interval) ?? 300,
          ...(grp.type === "url-test" && optInt(grp.tolerance) !== undefined
            ? { tolerance: optInt(grp.tolerance) }
            : {}),
          ...(grp.type === "load-balance" && grp.strategy
            ? { strategy: grp.strategy }
            : {}),
          ...(optInt(grp.timeout) !== undefined
            ? { timeout: optInt(grp.timeout) }
            : {}),
          ...(grp.lazy === false ? { lazy: false } : {}),
        }
      : {}),
    ...(includeAll ? { "include-all": true } : {}),
    ...(use.length ? { use } : {}),
    ...(nativeFilters
      ? {
          ...(grp.filter ? { filter: grp.filter } : {}),
          ...(excludeFilter ? { "exclude-filter": excludeFilter } : {}),
        }
      : {}),
    ...(grp.icon ? { icon: grp.icon } : {}),
    ...(grp.hidden ? { hidden: true } : {}),
    ...(grp.disableUdp ? { "disable-udp": true } : {}),
  };
}

function buildClashListener(item) {
  if (item.type === "custom")
    return YAML.parse(String(item.values || "").trim());
  const entry = {
    name: String(item.name || "").trim(),
    type: item.type,
    port: +item.port,
    ...(item.listen ? { listen: item.listen } : {}),
  };
  if (
    ["mixed", "socks", "http"].includes(item.type) &&
    item.username &&
    item.password
  ) {
    entry.users = [{ username: item.username, password: item.password }];
  }
  if (["mixed", "socks", "tproxy"].includes(item.type) && item.udp !== false) {
    entry.udp = true;
  }
  if (item.type === "tunnel") {
    entry.target = String(item.target || "").trim();
    const nets = lines(item.network || "tcp,udp");
    if (nets.length) entry.network = nets;
  }
  if (item.proxy) entry.proxy = item.proxy;
  if (item.rule) entry.rule = item.rule;
  return entry;
}

function buildClashRuleItems(r, locale = getLocale()) {
  const out = [];
  if (r.type === "custom") {
    out.push(...customRules(r, "clash", locale));
    return out;
  }
  if (r.type === "ruleset") {
    for (const f of r.sources || [])
      out.push("RULE-SET," + fileTag(f) + "," + r.policy + (r.noResolve ? ",no-resolve" : ""));
    return out;
  }
  if (r.type === "native") {
    const n = r.nativeRule || {};
    if (n.ip_is_private) {
      for (const value of [
        "10.0.0.0/8",
        "172.16.0.0/12",
        "192.168.0.0/16",
        "fc00::/7",
      ])
        out.push(
          (value.includes(":") ? "IP-CIDR6" : "IP-CIDR") +
            "," +
            value +
            "," +
            r.policy +
            ",no-resolve",
        );
      return out;
    }
    if (n.type === "logical" && Array.isArray(n.rules)) {
      const buildTerms = (subRules, parentMode) => {
        const result = [];
        for (const x of subRules || []) {
          if (!x || typeof x !== "object") {
            throw sectionError(
              "rules",
              tx(
                "逻辑规则含有无法转换的条件：" + JSON.stringify(x),
                "Logical rule contains an unsupported condition: " + JSON.stringify(x),
                locale,
              ),
            );
          }
          if (x.type === "logical" && Array.isArray(x.rules)) {
            const subMode = String(x.mode || "and").toUpperCase() === "OR" ? "OR" : "AND";
            const nested = buildTerms(x.rules, subMode);
            if (!nested.length) {
              throw sectionError(
                "rules",
                tx(
                  "逻辑规则含有无法转换的条件：" + JSON.stringify(x),
                  "Logical rule contains an unsupported condition: " + JSON.stringify(x),
                  locale,
                ),
              );
            }
            if (subMode === parentMode) result.push(...nested);
            else result.push("(" + subMode + ",(" + nested.join(",") + "))");
            continue;
          }
          const matchedKeys = Object.keys(x).filter((k) => ruleMap[k]);
          if (!matchedKeys.length) {
            throw sectionError(
              "rules",
              tx(
                "逻辑规则含有无法转换的条件：" + JSON.stringify(x),
                "Logical rule contains an unsupported condition: " + JSON.stringify(x),
                locale,
              ),
            );
          }
          const keyClauses = [];
          const leafTargetMode = matchedKeys.length > 1 ? "AND" : parentMode;
          for (const key of matchedKeys) {
            const rawVal = x[key];
            const splitVal = key === "domain_regex" ? splitLines : lines;
            const vals = Array.isArray(rawVal)
              ? rawVal.flatMap((v) => splitVal(v))
              : splitVal(rawVal);
            if (!vals.length) {
              throw sectionError(
                "rules",
                tx(
                  "逻辑规则含有无法转换的条件：" + JSON.stringify(x),
                  "Logical rule contains an unsupported condition: " + JSON.stringify(x),
                  locale,
                ),
              );
            }
            const clauses = vals.map((v) => {
              const kind = key === "ip_cidr" && v.includes(":") ? "IP-CIDR6" : ruleMap[key];
              return "(" + kind + "," + v + ")";
            });
            if (clauses.length === 1) {
              keyClauses.push(clauses[0]);
            } else if (leafTargetMode === "OR") {
              keyClauses.push(...clauses);
            } else {
              keyClauses.push("(OR,(" + clauses.join(",") + "))");
            }
          }
          if (matchedKeys.length > 1 && parentMode === "OR") {
            result.push("(AND,(" + keyClauses.join(",") + "))");
          } else {
            result.push(...keyClauses);
          }
        }
        return result;
      };
      const logicalMode = String(n.mode || "and").toUpperCase() === "OR" ? "OR" : "AND";
      const terms = buildTerms(n.rules, logicalMode);
      if (!terms.length) {
        throw sectionError(
          "rules",
          tx(
            "逻辑规则缺少有效条件",
            "Logical rule has no valid conditions",
            locale,
          ),
        );
      }
      out.push(logicalMode + ",(" + terms.join(",") + ")," + r.policy);
      return out;
    }
    throw sectionError(
      "rules",
      tx(
        "无法将 " +
          r.name +
          " 的 sing-box 原生规则转换为 Clash；请在分流规则中手动重建。",
        "Cannot convert sing-box native rule \"" +
          r.name +
          "\" to Clash; please recreate it manually in Routing Rules.",
        locale,
      ),
    );
  }
  const emitNoResolve =
    (r.type === "ip_cidr" && r.noResolve !== false) ||
    (r.type === "geoip" && r.noResolve === true);
  const ruleVals = r.type === "domain_regex" ? splitLines(r.values) : lines(r.values);
  for (const value of ruleVals) {
    const kind =
      r.type === "ip_cidr" && value.includes(":")
        ? "IP-CIDR6"
        : ruleMap[r.type];
    if (!kind)
      throw sectionError(
        "rules",
        tx("无法转换规则类型：" + r.type, "Cannot convert rule type: " + r.type, locale),
      );
    out.push(
      kind +
        "," +
        value +
        "," +
        r.policy +
        (emitNoResolve ? ",no-resolve" : ""),
    );
  }
  return out;
}

function buildClashRuleProvider(f) {
  const ext = String(f.ext || "").trim().toLowerCase();
  const format =
    f.format ||
    (ext === "mrs"
      ? "mrs"
      : ["yaml", "yml"].includes(ext)
        ? "yaml"
        : "text");
  const defaultExt = ext || (format === "mrs" ? "mrs" : format === "yaml" ? "yaml" : "list");
  const cachePath = String(f.cachePath || "").trim() || ("./rules/" + f.tag + "." + defaultExt);
  const interval = parseDurationSeconds(f.interval) ?? 86400;
  return {
    type: "http",
    behavior: f.behavior || inferBehavior(f.path || ""),
    url: f.url,
    path: cachePath,
    format,
    interval,
    ...(f.proxy ? { proxy: f.proxy } : {}),
  };
}

export function clashDnsPolicyMap(policies) {
  return Object.fromEntries(
    policies.flatMap((r) =>
      splitLines(r.domains).map((domain) => [domain, lines(r.servers)]),
    ),
  );
}

export function clashDnsRuleSetTags(d) {
  return new Set(
    [
      ...splitLines(d.mode === "fake-ip" ? d.fakeFilter : ""),
      ...CLASH_DNS_POLICY_FIELDS.flatMap(([key]) =>
        (d[key] || []).flatMap((r) => splitLines(r.domains)),
      ),
    ]
      .filter((name) => name.startsWith("rule-set:"))
      .flatMap((name) =>
        name
          .slice("rule-set:".length)
          .split(",")
          .map((tag) => tag.replace(/^rule-set:/, "").trim())
          .filter(Boolean),
      ),
  );
}

function buildClashBase(c, remoteSubscriptions, mode = "template", locale = getLocale()) {
  const d = c.dns,
    i = c.inbound,
    p = c.panel,
    g = c.general || {};
  const dnsProviderTags = clashDnsRuleSetTags(d);
  const customRuleProviderTags = new Set();
  for (const r of c.rules || []) {
    if (r.type !== "custom" || typeof r.values !== "string") continue;
    for (const rawLine of r.values.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      for (const m of trimmed.matchAll(/\bRULE-SET\s*,\s*([^,)\s"']+)/gi)) {
        const tag = m[1].trim();
        if (tag) customRuleProviderTags.add(tag);
      }
    }
  }
  const ruleSources = new Map();
  if (Array.isArray(c.ruleSources)) {
    for (const source of c.ruleSources) {
      if (!source || typeof source !== "object") continue;
      const tag = source.tag || fileTag(source);
      if (tag) ruleSources.set(tag, { ...source, tag });
    }
    for (const source of c.nativeBase?.ruleProviders || []) {
      if (
        (dnsProviderTags.has(source.tag) || customRuleProviderTags.has(source.tag)) &&
        !ruleSources.has(source.tag)
      ) {
        ruleSources.set(source.tag, source);
      }
    }
    for (const source of sources(c)) {
      if (!ruleSources.has(source.tag)) ruleSources.set(source.tag, source);
    }
  } else {
    for (const source of c.nativeBase?.ruleProviders || []) {
      if (dnsProviderTags.has(source.tag) || customRuleProviderTags.has(source.tag)) {
        ruleSources.set(source.tag, source);
      }
    }
    for (const source of sources(c)) ruleSources.set(source.tag, source);
  }
  const providers = Object.fromEntries(
    [...ruleSources.values()].map((f) => [f.tag, buildClashRuleProvider(f)]),
  );
  const logLevel = c.logLevel === "warn" ? "warning" : c.logLevel;
  const out = {
    "allow-lan": i.allowLan,
    "bind-address": i.listen,
    mode: g.mode || "rule",
    "log-level": logLevel,
    ipv6: c.ipv6,
    ...(g.findProcessMode && g.findProcessMode !== "strict"
      ? { "find-process-mode": g.findProcessMode }
      : {}),
    ...(g.unifiedDelay ? { "unified-delay": true } : {}),
    ...(g.tcpConcurrent ? { "tcp-concurrent": true } : {}),
    ...(g.globalClientFingerprint
      ? { "global-client-fingerprint": g.globalClientFingerprint }
      : {}),
    ...(g.globalUa ? { "global-ua": g.globalUa } : {}),
    ...(g.interfaceName ? { "interface-name": g.interfaceName } : {}),
    ...(optInt(g.routingMark) !== undefined
      ? { "routing-mark": optInt(g.routingMark) }
      : {}),
    ...(optInt(g.keepAliveIdle) !== undefined
      ? { "keep-alive-idle": optInt(g.keepAliveIdle) }
      : {}),
    ...(optInt(g.keepAliveInterval) !== undefined
      ? { "keep-alive-interval": optInt(g.keepAliveInterval) }
      : {}),
    ...(g.disableKeepAlive ? { "disable-keep-alive": true } : {}),
    ...(g.etagSupport === false ? { "etag-support": false } : {}),
    profile: {
      "store-selected": g.storeSelected !== false,
      "store-fake-ip": g.storeFakeIp !== false,
    },
    ...(g.geodataMode ? { "geodata-mode": true } : {}),
    ...(g.geodataLoader && g.geodataLoader !== "standard"
      ? { "geodata-loader": g.geodataLoader }
      : {}),
    ...(g.geositeMatcher && g.geositeMatcher !== "succinct"
      ? { "geosite-matcher": g.geositeMatcher }
      : {}),
    ...(g.geoAutoUpdate
      ? {
          "geo-auto-update": true,
          "geo-update-interval": optInt(g.geoUpdateInterval) ?? 24,
        }
      : {}),
    dns: {
      enable: d.enabled,
      listen: d.listen,
      ipv6: d.ipv6 ?? c.ipv6,
      ...(d.preferH3 ? { "prefer-h3": true } : {}),
      ...(d.useHosts === false ? { "use-hosts": false } : {}),
      ...(d.useSystemHosts === false ? { "use-system-hosts": false } : {}),
      "enhanced-mode": d.mode,
      ...(d.cacheAlgorithm && d.cacheAlgorithm !== "lru"
        ? { "cache-algorithm": d.cacheAlgorithm }
        : {}),
      "default-nameserver": lines(d.defaultNameservers),
      nameserver: lines(d.nameservers),
      "proxy-server-nameserver": lines(d.proxyNameservers),
      ...(lines(d.directNameservers).length
        ? { "direct-nameserver": lines(d.directNameservers) }
        : {}),
      ...(d.directNameserverFollowPolicy
        ? { "direct-nameserver-follow-policy": true }
        : {}),
      "respect-rules": d.respectRules,
    },
    proxies: c.nodes.map(({ _native, _subId, _subIds, ...n }) => n),
    ...(remoteSubscriptions.length ? {
      "proxy-providers": Object.fromEntries(remoteSubscriptions.map(({ tag, provider }) => [tag, provider])),
    } : {}),
    "proxy-groups": c.groups.map((grp) => buildClashGroup(grp, c, remoteSubscriptions, mode, locale)),
    "rule-providers": providers,
    rules: [],
  };
  const geoxUrl = {
    ...(g.geoxGeoip ? { geoip: g.geoxGeoip } : {}),
    ...(g.geoxGeosite ? { geosite: g.geoxGeosite } : {}),
    ...(g.geoxMmdb ? { mmdb: g.geoxMmdb } : {}),
    ...(g.geoxAsn ? { asn: g.geoxAsn } : {}),
  };
  if (Object.keys(geoxUrl).length) out["geox-url"] = geoxUrl;
  if (g.snifferEnable) {
    const parsePorts = (raw) =>
      lines(raw).map((token) => (/^\d+$/.test(token) ? Number(token) : token));
    const sniff = {};
    if (lines(g.snifferHttpPorts).length)
      sniff.HTTP = {
        ports: parsePorts(g.snifferHttpPorts),
        ...(g.snifferHttpOverrideDestination === undefined ? {} : {
          "override-destination": g.snifferHttpOverrideDestination,
        }),
      };
    if (lines(g.snifferTlsPorts).length)
      sniff.TLS = { ports: parsePorts(g.snifferTlsPorts) };
    if (lines(g.snifferQuicPorts).length)
      sniff.QUIC = { ports: parsePorts(g.snifferQuicPorts) };
    out.sniffer = {
      enable: true,
      "parse-pure-ip": g.snifferParsePureIp !== false,
      "override-destination": Boolean(g.snifferOverrideDestination),
      "force-dns-mapping": g.snifferForceDnsMapping !== false,
      ...(Object.keys(sniff).length ? { sniff } : {}),
      ...(lines(g.snifferForceDomain).length
        ? { "force-domain": lines(g.snifferForceDomain) }
        : {}),
      ...(lines(g.snifferSkipDomain).length
        ? { "skip-domain": lines(g.snifferSkipDomain) }
        : {}),
    };
  }
  if (g.ntpEnable) {
    out.ntp = {
      enable: true,
      server: g.ntpServer || "time.apple.com",
      port: optInt(g.ntpPort) ?? 123,
      interval: optInt(g.ntpInterval) ?? 30,
      ...(g.ntpWriteToSystem ? { "write-to-system": true } : {}),
      ...(g.ntpDialerProxy ? { "dialer-proxy": g.ntpDialerProxy } : {}),
    };
  }
  const hosts = parseHostsMap(d.hosts);
  if (hosts) out.hosts = hosts;
  if (i.mixed) out["mixed-port"] = +i.port;
  if (optInt(i.httpPort) !== undefined) out.port = optInt(i.httpPort);
  if (optInt(i.socksPort) !== undefined) out["socks-port"] = optInt(i.socksPort);
  if (optInt(i.redirPort) !== undefined) out["redir-port"] = optInt(i.redirPort);
  if (optInt(i.tproxyPort) !== undefined)
    out["tproxy-port"] = optInt(i.tproxyPort);
  if (i.inboundTfo) out["inbound-tfo"] = true;
  if (i.inboundMptcp) out["inbound-mptcp"] = true;
  if (i.allowLan) {
    if (lines(i.lanAllowedIps).length)
      out["lan-allowed-ips"] = lines(i.lanAllowedIps);
    if (lines(i.lanDisallowedIps).length)
      out["lan-disallowed-ips"] = lines(i.lanDisallowedIps);
  }
  if (i.username && i.password) {
    out.authentication = [i.username + ":" + i.password];
    if (lines(i.skipAuthPrefixes).length)
      out["skip-auth-prefixes"] = lines(i.skipAuthPrefixes);
  }
  if (d.mode === "fake-ip") {
    out.dns["fake-ip-range"] = d.fakeip;
    if (d.fakeip6) out.dns["fake-ip-range6"] = d.fakeip6;
    if (d.fakeFilterMode && d.fakeFilterMode !== "blacklist")
      out.dns["fake-ip-filter-mode"] = d.fakeFilterMode;
    if (optInt(d.fakeIpTtl) !== undefined)
      out.dns["fake-ip-ttl"] = optInt(d.fakeIpTtl);
    out.dns["fake-ip-filter"] = splitLines(d.fakeFilter);
  }
  if (lines(d.fallback).length) {
    out.dns.fallback = lines(d.fallback);
    const fbFilter = {};
    if (d.fallbackGeoip === false) fbFilter.geoip = false;
    else if (d.fallbackGeoipCode && d.fallbackGeoipCode !== "CN") {
      fbFilter.geoip = true;
      fbFilter["geoip-code"] = d.fallbackGeoipCode;
    }
    if (lines(d.fallbackGeosite).length)
      fbFilter.geosite = lines(d.fallbackGeosite);
    if (lines(d.fallbackIpcidr).length)
      fbFilter.ipcidr = lines(d.fallbackIpcidr);
    if (lines(d.fallbackDomain).length)
      fbFilter.domain = lines(d.fallbackDomain);
    if (Object.keys(fbFilter).length) out.dns["fallback-filter"] = fbFilter;
  }
  for (const [key, yamlKey] of CLASH_DNS_POLICY_FIELDS) {
    if (!d[key]?.length) continue;
    out.dns[yamlKey] = clashDnsPolicyMap(d[key]);
  }
  if (i.tun)
    out.tun = {
      enable: true,
      stack: i.stack,
      ...(i.device ? { device: i.device } : {}),
      mtu: +i.mtu,
      ...(lines(i.inet4Address).length
        ? { "inet4-address": lines(i.inet4Address) }
        : {}),
      ...(lines(i.inet6Address).length
        ? { "inet6-address": lines(i.inet6Address) }
        : {}),
      "auto-route": i.autoRoute,
      "strict-route": i.strictRoute,
      "auto-detect-interface": i.autoDetectInterface !== false,
      ...(i.autoRedirect ? { "auto-redirect": true } : {}),
      ...(i.dnsHijack === undefined
        ? { "dns-hijack": ["any:53"] }
        : lines(i.dnsHijack).length
          ? { "dns-hijack": lines(i.dnsHijack) }
          : {}),
      ...(i.endpointIndependentNat
        ? { "endpoint-independent-nat": true }
        : {}),
      ...(i.gso ? { gso: true } : {}),
      ...(lines(i.routeAddress).length
        ? { "route-address": lines(i.routeAddress) }
        : {}),
      ...(lines(i.routeExclude).length
        ? { "route-exclude-address": lines(i.routeExclude) }
        : {}),
      ...(optInt(i.udpTimeout) !== undefined
        ? { "udp-timeout": optInt(i.udpTimeout) }
        : {}),
    };
  if (Array.isArray(c.listeners) && c.listeners.length) {
    out.listeners = c.listeners.map((item) => buildClashListener(item));
  }
  if (p.enabled) {
    if (p.listen || (!p.tlsListen && !p.unix)) {
      out["external-controller"] = p.listen;
    }
    out.secret = p.secret;
    if (p.ui) out["external-ui"] = p.ui;
    if (p.uiName) out["external-ui-name"] = p.uiName;
    if (p.url) out["external-ui-url"] = p.url;
    if (p.tlsListen) out["external-controller-tls"] = p.tlsListen;
    if (p.unix) out["external-controller-unix"] = p.unix;
    if (p.dohServer) out["external-doh-server"] = p.dohServer;
    if (lines(p.corsOrigins).length || p.corsPrivateNetwork) {
      out["external-controller-cors"] = {
        ...(lines(p.corsOrigins).length
          ? { "allow-origins": lines(p.corsOrigins) }
          : {}),
        ...(p.corsPrivateNetwork ? { "allow-private-network": true } : {}),
      };
    }
  }
  return out;
}

function collectClashDisabledComments(
  raw,
  c,
  out,
  comments,
  remoteSubscriptions,
  mode = "template",
  disabledProviders = [],
  locale = getLocale(),
) {
  // Disabled proxy-providers
  if (disabledProviders.length) {
    const orphanProviders = [];
    for (const { tag, provider } of disabledProviders) {
      const block = YAML.stringify({ [tag]: provider }, { lineWidth: 0 }).trimEnd();
      if (out["proxy-providers"]) {
        addMapComment(comments, "proxy-providers", block);
      } else {
        orphanProviders.push(block);
      }
    }
    if (orphanProviders.length) {
      const indented = orphanProviders
        .map((b) =>
          b
            .split(/\r?\n/)
            .map((l) => "  " + l)
            .join("\n"),
        )
        .join("\n");
      addExtensionComment(comments, "groups", "proxy-providers:\n" + indented);
    }
  }
  if (!raw || !comments) return;

  // Disabled proxy-groups
  const activeGroupNames = new Set((c.groups || []).map((g) => g.name));
  let activeGroupIdx = 0;
  for (const [idx, grp] of (raw.groups || []).entries()) {
    if (isEntryEnabled(raw, "groups", grp, idx)) {
      if (activeGroupNames.has(grp.name)) activeGroupIdx++;
    } else {
      try {
        const block = YAML.stringify([buildClashGroup(grp, c, remoteSubscriptions, mode, locale)], {
          lineWidth: 0,
        }).trimEnd();
        addArrayComment(comments, "proxy-groups", activeGroupIdx, block);
      } catch {
        addArrayComment(
          comments,
          "proxy-groups",
          activeGroupIdx,
          `- name: ${grp?.name || tx("未命名", "Unnamed", locale)}`,
        );
      }
    }
  }

  // Disabled listeners
  const orphanListeners = [];
  let activeListenerIdx = 0;
  for (const [idx, item] of (raw.listeners || []).entries()) {
    if (isEntryEnabled(raw, "listeners", item, idx)) {
      activeListenerIdx++;
    } else {
      let block;
      try {
        block = YAML.stringify([buildClashListener(item)], {
          lineWidth: 0,
        }).trimEnd();
      } catch {
        const rawText = String(item?.values || "").trim();
        block = rawText || `- name: ${item?.name || item?.type || "listener"}`;
      }
      if (Array.isArray(out.listeners)) {
        addArrayComment(comments, "listeners", activeListenerIdx, block);
      } else {
        orphanListeners.push(block);
      }
    }
  }
  if (orphanListeners.length) {
    const indented = orphanListeners
      .map((b) =>
        b
          .split(/\r?\n/)
          .map((l) => "  " + l)
          .join("\n"),
      )
      .join("\n");
    addExtensionComment(comments, "inbounds", "listeners:\n" + indented);
  }

  // Disabled DNS text servers
  const dnsTextFields = [
    ["defaultNameservers", "default-nameserver"],
    ["nameservers", "nameserver"],
    ["proxyNameservers", "proxy-server-nameserver"],
    ["directNameservers", "direct-nameserver"],
    ["fallback", "fallback"],
  ];
  for (const [key, yamlKey] of dnsTextFields) {
    const vals = lines(raw.dns?.[key]);
    if (!vals.length) continue;
    let activeIdx = 0;
    const orphans = [];
    for (const [idx, val] of vals.entries()) {
      if (isEntryEnabled(raw, "dns.textServers:dns." + key, val, idx)) {
        activeIdx++;
      } else {
        const block = YAML.stringify([val], { lineWidth: 0 }).trimEnd();
        if (Array.isArray(out.dns?.[yamlKey])) {
          addArrayComment(comments, "dns." + yamlKey, activeIdx, block);
        } else {
          orphans.push(block);
        }
      }
    }
    if (orphans.length) {
      const indented = orphans
        .map((b) =>
          b
            .split(/\r?\n/)
            .map((l) => "  " + l)
            .join("\n"),
        )
        .join("\n");
      addMapComment(comments, "dns", yamlKey + ":\n" + indented);
    }
  }

  // Disabled rule-providers
  if (Array.isArray(raw.ruleSources)) {
    for (const [idx, src] of raw.ruleSources.entries()) {
      if (isEntryEnabled(raw, "ruleSources", src, idx)) continue;
      if (!String(src?.url || "").trim()) continue;
      const tag = src.tag || fileTag(src);
      const block = YAML.stringify(
        { [tag]: buildClashRuleProvider({ ...src, tag }) },
        { lineWidth: 0 },
      ).trimEnd();
      addMapComment(comments, "rule-providers", block);
    }
  }

  for (const [key, yamlKey] of CLASH_DNS_POLICY_FIELDS) {
    const orphanPolicies = [];
    for (const [idx, pol] of (raw.dns?.[key] || []).entries()) {
      if (isEntryEnabled(raw, "dns." + key, pol, idx)) continue;
      const doms = splitLines(pol.domains);
      if (!doms.length) continue;
      const entry = Object.fromEntries(doms.map((d) => [d, lines(pol.servers)]));
      const block = YAML.stringify(entry, { lineWidth: 0 }).trimEnd();
      if (out.dns?.[yamlKey]) addMapComment(comments, "dns." + yamlKey, block);
      else orphanPolicies.push(block);
    }
    if (orphanPolicies.length) {
      const indented = orphanPolicies.join("\n").replace(/^/gm, "  ");
      addMapComment(comments, "dns", yamlKey + ":\n" + indented);
    }
  }
}

export function clashConfig(
  c,
  rawConfig = null,
  comments = null,
  remote = [],
  mode = "template",
  locale = getLocale(),
) {
  const allRemoteSubscriptions = clashSubscriptions(
    remote,
    rawConfig?.groups || c.groups,
    c.remoteProviders,
  );
  const remoteSubscriptions = allRemoteSubscriptions.filter((item) => item.enabled);
  const disabledProviders = allRemoteSubscriptions.filter((item) => !item.enabled);
  const out = buildClashBase(c, remoteSubscriptions, mode, locale),
    rules = [];
  if (rawConfig && comments) {
    const activeRuleById = new Map(
      (c.rules || []).filter((r) => r?.id).map((r) => [r.id, r]),
    );
    for (const [idx, r] of (rawConfig.rules || []).entries()) {
      const enabled = isEntryEnabled(rawConfig, "rules", r, idx);
      const activeRule = r?.id ? activeRuleById.get(r.id) : enabled ? r : null;
      if (enabled && activeRule) {
        if (
          r.type === "ruleset" &&
          Array.isArray(r.sources) &&
          (activeRule.sources || []).length < r.sources.length
        ) {
          const activeSet = new Set(
            (activeRule.sources || []).map((f) => fileTag(f) + "|" + String(f.url || "")),
          );
          for (const f of r.sources) {
            const lineItem =
              "RULE-SET," + fileTag(f) + "," + r.policy + (r.noResolve ? ",no-resolve" : "");
            if (activeSet.has(fileTag(f) + "|" + String(f.url || ""))) {
              rules.push(lineItem);
            } else {
              const block = YAML.stringify([lineItem], { lineWidth: 0 }).trimEnd();
              addArrayComment(comments, "rules", rules.length, block);
            }
          }
        } else {
          rules.push(...buildClashRuleItems(activeRule, locale));
        }
      } else {
        let disabledLines;
        try {
          disabledLines = buildClashRuleItems(r, locale);
        } catch {
          const rawVal = String(r?.values || "").trim();
          disabledLines = rawVal
            ? rawVal
                .split(/\r?\n/)
                .map((s) => s.trim())
                .filter(Boolean)
            : [];
        }
        if (disabledLines.length) {
          const block = YAML.stringify(disabledLines, {
            lineWidth: 0,
          }).trimEnd();
          addArrayComment(comments, "rules", rules.length, block);
        }
      }
    }
    collectClashDisabledComments(
      rawConfig,
      c,
      out,
      comments,
      remoteSubscriptions,
      mode,
      disabledProviders,
      locale,
    );
  } else {
    for (const r of (c.rules || []).filter((r) => r.enabled !== false)) {
      rules.push(...buildClashRuleItems(r, locale));
    }
  }
  rules.push("MATCH," + c.final);
  out.rules = rules;
  return out;
}
