import { tx } from "../i18n.js";
import {
  SUBSCRIPTION_ALL_ID,
  SUBSCRIPTION_MANUAL_ID,
  excludesSubscriptionNodes,
  newRule,
  onlyManualNodes,
  uid,
  withoutRemoteNodes,
} from "../model.js";
import { configSectionKeys } from "../section-meta.js";
import { isRemoteFragment } from "../../utils/remote.js";
import {
  groupIncludedSubscriptions,
  groupSources,
  parseDurationSeconds,
} from "../compiler/shared.js";
import { iniRemoteSubscriptions, remoteNodeFilter } from "../compiler/ios.js";
import {
  boolVal,
  createEntryMatcher,
  iniKV,
  iniSectionLookup,
  intVal,
  preserveOmittedGroups,
  syncGroupMembers,
  syncTextLineEntries,
} from "./helpers.js";

function splitIniCsv(text) {
  const parts = [];
  let current = "";
  let inQuotes = false;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\"" && text[i - 1] !== "\\") {
      inQuotes = !inQuotes;
      current += ch;
      continue;
    }
    if (!inQuotes) {
      if (ch === "(") depth++;
      else if (ch === ")" && depth > 0) depth--;
      else if (ch === "," && depth === 0) {
        parts.push(current.trim());
        current = "";
        continue;
      }
    }
    current += ch;
  }
  if (current.trim() || parts.length) parts.push(current.trim());
  return parts.filter(Boolean);
}

function unquote(value) {
  const s = String(value || "").trim();
  if (s.length >= 2 && s.startsWith("\"") && s.endsWith("\"")) {
    return s.slice(1, -1).replaceAll("\\\"", "\"");
  }
  return s;
}

function normalizeIniPolicy(client, token) {
  const val = String(token || "").trim();
  if (client !== "quantumultx") return val;
  const lower = val.toLowerCase();
  if (lower === "direct") return "DIRECT";
  if (lower === "reject") return "REJECT";
  if (lower === "proxy") return "PROXY";
  return val;
}

function extractTagOption(rawLine) {
  for (const part of splitIniCsv(rawLine)) {
    const m = /^tag\s*=\s*(.+)$/i.exec(part);
    if (m) return m[1].trim();
  }
  return "";
}

function buildRuleSource(url, fields = {}) {
  let pathname = url;
  try {
    pathname = new URL(url).pathname.slice(1);
  } catch {
    pathname = String(url || "");
  }
  const fileName = pathname.split("/").at(-1) || pathname;
  const ext = fileName.includes(".") ? fileName.split(".").at(-1) : "list";
  const fallbackTag = fileName.replace(/\.[^.]+$/, "") || "ruleset";
  const tag = fields.tag || fallbackTag;
  return {
    tag,
    name: tag,
    path: pathname,
    ext,
    url,
    ...fields,
  };
}

function parseLoonRemoteFilters(parsed) {
  const map = new Map();
  const lines = iniSectionLookup(parsed, "Remote Filter") || [];
  for (const raw of lines) {
    const s = String(raw || "").trim();
    if (!s || /^[#;]/.test(s)) continue;
    const eq = s.indexOf("=");
    if (eq < 0) continue;
    const name = s.slice(0, eq).trim();
    const parts = splitIniCsv(s.slice(eq + 1));
    let regex = "";
    const sources = [];
    for (const part of parts) {
      const m = /^FilterKey\s*=\s*(.*)$/i.exec(part);
      if (m) {
        regex = unquote(m[1]);
      } else if (
        !/^(?:NameRegex|NodeType|Type|Keyword|Region)$/i.test(part) &&
        !part.includes("=")
      ) {
        sources.push(part);
      }
    }
    if (name) map.set(name, { regex, sources });
  }
  return map;
}

function matchQxRemoteTags(regexText, remote) {
  if (!regexText || !remote.length) return [];
  try {
    const re = new RegExp(regexText);
    return remote.filter(({ tag }) => re.test(tag)).map(({ id }) => id);
  } catch {
    return [];
  }
}

const QX_POLICY_TYPE_MAP = {
  static: "select",
  available: "fallback",
  "round-robin": "load-balance",
  "url-latency-benchmark": "url-test",
};

const INI_RULE_KIND_MAP = {
  DOMAIN: "domain",
  HOST: "domain",
  "DOMAIN-SUFFIX": "domain_suffix",
  "HOST-SUFFIX": "domain_suffix",
  "DOMAIN-KEYWORD": "domain_keyword",
  "HOST-KEYWORD": "domain_keyword",
  "IP-CIDR": "ip_cidr",
  "IP-CIDR6": "ip_cidr",
  "IP6-CIDR": "ip_cidr",
  "DST-PORT": "port",
  "DEST-PORT": "port",
  GEOIP: "geoip",
  "USER-AGENT": "user_agent",
};

export function syncIni(client, section, parsed, c, subscriptions = [], options = {}) {
  const g = (c.general ??= {});
  const d = (c.dns ??= {});
  const m = (c.mitm ??= {});

  if (section === "general") {
    const kv = iniKV(iniSectionLookup(parsed, "General", "general") || []);
    if (client === "loon") {
      if (kv.has("ip-mode")) d.ipMode = String(kv.get("ip-mode"));
      g.interfaceMode = kv.get("interface-mode") || "";
      g.sniSniffing = boolVal(kv.get("sni-sniffing"), false);
      g.disconnectOnPolicyChange = boolVal(kv.get("disconnect-on-policy-change"), false);
      g.domainRejectMode = kv.get("domain-reject-mode") || "";
      g.dnsRejectMode = kv.get("dns-reject-mode") || "";
      g.udpFallbackMode = kv.get("udp-fallback-mode") || "";
      g.allowUdpProxy = kv.has("allow-udp-proxy") ? boolVal(kv.get("allow-udp-proxy"), true) : true;
      g.allowWifiAccess = boolVal(kv.get("allow-wifi-access"), false);
      if (kv.has("wifi-access-http-port")) g.wifiHttpPort = intVal(kv.get("wifi-access-http-port"), 7222);
      if (kv.has("wifi-access-socket5-port")) g.wifiSocksPort = intVal(kv.get("wifi-access-socket5-port"), 7221);
      g.disableStun = boolVal(kv.get("disable-stun"), false);
      g.enableDnsHijack = boolVal(kv.get("enable-dns-hijack"), false);
      g.hijackDns = kv.get("hijack-dns") || "";
      g.proxyTestUrl = kv.get("proxy-test-url") || "";
      g.internetTestUrl = kv.get("internet-test-url") || "";
      g.testTimeout = intVal(kv.get("test-timeout"), "");
      g.resourceParser = kv.get("resource-parser") || "";
      g.ssidTrigger = kv.get("ssid-trigger") || "";
      g.geoipUrl = kv.get("geoip-url") || "";
      g.ipasnUrl = kv.get("ipasn-url") || "";
      g.skipProxy = kv.get("skip-proxy") || "";
      g.bypassTun = kv.get("bypass-tun") || "";
      g.realIp = kv.get("real-ip") || "";
    } else if (client === "quantumultx") {
      if (kv.has("server_check_url")) g.serverCheckUrl = String(kv.get("server_check_url"));
      g.serverCheckTimeout = intVal(kv.get("server_check_timeout"), "");
      g.networkCheckUrl = kv.get("network_check_url") || "";
      g.geoLocationChecker = kv.get("geo_location_checker") || "";
      g.resourceParserUrl = kv.get("resource_parser_url") || "";
      g.profileImgUrl = kv.get("profile_img_url") || "";
      g.serverCheckUserAgent = kv.get("server_check_user_agent") || "";
      g.dohUserAgent = kv.get("doh_user_agent") || "";
      g.runningModeTrigger = kv.get("running_mode_trigger") || "";
      g.dnsRejectDomainBehavior = kv.get("dns_reject_domain_behavior") || "loopback";
      g.udpPolicyNotSupportedBehavior = kv.get("udp_policy_not_supported_behavior") || "";
      g.fallbackUdpPolicy = kv.get("fallback_udp_policy") || "";
      g.icmpAutoReply = boolVal(kv.get("icmp_auto_reply"), false);
      g.dnsExclusionList = kv.get("dns_exclusion_list") || "";
      g.excludedRoutes = kv.get("excluded_routes") || "";
      g.udpWhitelist = kv.get("udp_whitelist") || "";
      g.udpDropList = kv.get("udp_drop_list") || "";
      g.ssidSuspendedList = kv.get("ssid_suspended_list") || "";
      g.enhancedCompatibilitySsidList = kv.get("enhanced_compatibility_ssid_list") || "";
    } else if (client === "shadowrocket") {
      c.ipv6 = boolVal(kv.get("ipv6"), false);
      g.preferIpv6 = boolVal(kv.get("prefer-ipv6"), false);
      g.bypassSystem = kv.has("bypass-system") ? boolVal(kv.get("bypass-system"), true) : true;
      g.icmpAutoReply = kv.has("icmp-auto-reply") ? boolVal(kv.get("icmp-auto-reply"), true) : true;
      g.alwaysRejectUrlRewrite = boolVal(kv.get("always-reject-url-rewrite"), false);
      g.useLocalHostItemForProxy = boolVal(kv.get("use-local-host-item-for-proxy"), false);
      g.proxyTestUrl = kv.get("proxy-test-url") || "";
      g.internetTestUrl = kv.get("internet-test-url") || "";
      g.testTimeout = intVal(kv.get("test-timeout"), "");
      g.resourceTimeout = intVal(kv.get("resource-timeout"), "");
      g.autoUpdate = boolVal(kv.get("auto-update"), false);
      g.updateUrl = kv.get("update-url") || "";
      g.skipProxy = kv.get("skip-proxy") || "";
      g.bypassTun = kv.get("bypass-tun") || "";
      g.tunExcludedRoutes = kv.get("tun-excluded-routes") || "";
      g.tunIncludedRoutes = kv.get("tun-included-routes") || "";
      g.alwaysRealIp = kv.get("always-real-ip") || "";
      g.hijackDns = kv.get("hijack-dns") || "";
      g.dnsHijack = kv.get("dns-hijack") || "";
      g.privateIpAnswer = kv.get("private-ip-answer") || "";
      g.blockQuic = kv.get("block-quic") || "";
      g.udpPolicyNotSupportedBehaviour = kv.get("udp-policy-not-supported-behaviour") || "";
    }
    return;
  }

  if (section === "dns") {
    if (client === "quantumultx") {
      const dnsLines = iniSectionLookup(parsed, "dns") || [];
      const servers = [];
      const policies = [];
      const dohList = [];
      const doqList = [];
      let civ4 = "",
        civ6 = "",
        noSys = false,
        noV6 = false,
        doh3 = false;
      for (const raw of dnsLines) {
        const l = raw.trim();
        if (!l || /^[#;]/.test(l)) continue;
        if (l === "no-system") noSys = true;
        else if (l === "no-ipv6") noV6 = true;
        else if (l === "prefer-doh3") doh3 = true;
        else if (/^doh-server\s*=/i.test(l)) {
          const val = l.split("=").slice(1).join("=").trim();
          if (val) dohList.push(val);
        } else if (/^doq-server\s*=/i.test(l)) {
          const val = l.split("=").slice(1).join("=").trim();
          if (val) doqList.push(val);
        } else if (/^circumvent-ipv4-answer\s*=/i.test(l)) civ4 = l.split("=").slice(1).join("=").trim();
        else if (/^circumvent-ipv6-answer\s*=/i.test(l)) civ6 = l.split("=").slice(1).join("=").trim();
        else if (/^server\s*=\s*\//i.test(l)) policies.push(l);
        else if (/^server\s*=/i.test(l)) servers.push(l.split("=").slice(1).join("=").trim());
        else policies.push(l);
      }
      d.servers = syncTextLineEntries(c, "dns.textServers:dns.servers", d.servers, servers.join("\n"));
      d.doh = dohList.join("\n");
      d.doq = doqList.join("\n");
      d.policies = policies.join("\n");
      d.circumventIpv4 = civ4;
      d.circumventIpv6 = civ6;
      d.noSystem = noSys;
      d.noIpv6 = noV6;
      d.preferDoh3 = doh3;
    } else {
      const genLines = iniSectionLookup(parsed, "General");
      if (genLines) {
        const kv = iniKV(genLines);
        d.servers = syncTextLineEntries(
          c,
          "dns.textServers:dns.servers",
          d.servers,
          kv.has("dns-server") ? String(kv.get("dns-server")) : "",
        );
        if (client === "loon") {
          if (kv.has("ip-mode")) d.ipMode = String(kv.get("ip-mode"));
          d.doh = kv.get("doh-server") || "";
          d.doq = kv.get("doq-server") || "";
        } else {
          d.fallback = syncTextLineEntries(
            c,
            "dns.textServers:dns.fallback",
            d.fallback,
            kv.get("fallback-dns-server") || "",
          );
          d.dnsFallbackSystem = boolVal(kv.get("dns-fallback-system"), false);
          d.dnsDirectSystem = boolVal(kv.get("dns-direct-system"), false);
          d.dnsDirectFallbackProxy = boolVal(kv.get("dns-direct-fallback-proxy"), false);
        }
      }
      const hostLines = iniSectionLookup(parsed, "Host");
      d.hosts = hostLines ? hostLines.join("\n") : "";
    }
    return;
  }

  if (section === "mitm") {
    const mitmLines = iniSectionLookup(parsed, "MitM", "MITM", "mitm");
    if (!mitmLines || !mitmLines.length) {
      m.enabled = false;
      m.hostname = syncTextLineEntries(c, "mitm.hostnames", m.hostname, "");
      m.h2 = false;
      m.skipCertVerify = false;
      m.p12 = "";
      m.passphrase = "";
    } else {
      const kv = iniKV(mitmLines);
      m.h2 = boolVal(kv.get("h2"), false);
      m.skipCertVerify = boolVal(
        kv.get("skip-server-cert-verify") ?? kv.get("skip_validating_cert"),
        false,
      );
      m.p12 = kv.has("ca-p12") || kv.has("p12")
        ? String(kv.get("ca-p12") ?? kv.get("p12") ?? "")
        : "";
      m.passphrase = kv.has("ca-passphrase") || kv.has("passphrase")
        ? String(kv.get("ca-passphrase") ?? kv.get("passphrase") ?? "")
        : "";
      const parsedHostname = kv.has("hostname")
        ? String(kv.get("hostname"))
            .split(",")
            .map((x) => x.trim())
            .filter(Boolean)
            .join("\n")
        : "";
      m.hostname = syncTextLineEntries(c, "mitm.hostnames", m.hostname, parsedHostname);
      if (client === "quantumultx" && !kv.has("enable")) {
        m.enabled = Boolean(m.hostname || m.p12 || m.passphrase || m.skipCertVerify);
      } else {
        m.enabled = kv.has("enable") ? boolVal(kv.get("enable"), true) : true;
      }
    }

    const mitmSectionNames = new Set(
      configSectionKeys(client, "mitm")
        .filter((name) => name.toLowerCase() !== "mitm")
        .map((name) => name.toLowerCase()),
    );
    const mitmMatcher = createEntryMatcher(c, "extensions:mitm", c.nativeExtensionEntries?.mitm || []);
    const normalizeMitmValues = (text) =>
      String(text || "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .join("\n");
    const entries = [];
    for (const [secName, secLines] of Object.entries(parsed || {})) {
      if (!mitmSectionNames.has(secName.toLowerCase())) continue;
      const cleanLines = (secLines || [])
        .map((raw) => String(raw || "").trim())
        .filter((line) => line && !/^[#;]/.test(line));
      if (!cleanLines.length) continue;
      const remote = isRemoteFragment({ values: "[" + secName + "]\n" }, "mitm");
      const allTagged = cleanLines.every((line) => Boolean(extractTagOption(line)));
      if (remote || allTagged) {
        for (const line of cleanLines) {
          const tag = extractTagOption(line);
          const values = "[" + secName + "]\n" + line;
          const normVal = normalizeMitmValues(values);
          const matched = mitmMatcher.take((x) => normalizeMitmValues(x.values) === normVal);
          entries.push(
            mitmMatcher.track(
              {
                id: matched?.item?.id || uid(),
                name: tag || matched?.item?.name || secName,
                values,
                ...(remote ? { remote: true } : {}),
              },
              matched,
            ),
          );
        }
      } else {
        const values = "[" + secName + "]\n" + cleanLines.join("\n");
        const normVal = normalizeMitmValues(values);
        const matched = mitmMatcher.take((x) => normalizeMitmValues(x.values) === normVal);
        entries.push(
          mitmMatcher.track(
            {
              id: matched?.item?.id || uid(),
              name: matched?.item?.name || secName,
              values,
            },
            matched,
          ),
        );
      }
    }
    (c.nativeExtensionEntries ??= {}).mitm = mitmMatcher.preserveDisabled(entries);
    return;
  }

  if (section === "groups") {
    const groupLines =
      client === "quantumultx"
        ? iniSectionLookup(parsed, "policy")
        : iniSectionLookup(parsed, "Proxy Group");
    if (!groupLines) return;
    const prev = c.groups || [];
    const groupMatcher = createEntryMatcher(c, "groups", prev);
    const { remoteProxies } = iniRemoteSubscriptions(
      subscriptions,
      client,
      prev,
      c.nodes || [],
      c.remoteProviders,
    );
    const byRemoteTag = new Map(remoteProxies.map(({ tag, id }) => [tag, id]));
    const remoteIds = new Set(byRemoteTag.values());
    const remoteSectionLines =
      client === "quantumultx"
        ? iniSectionLookup(parsed, "server_remote")
        : client === "loon"
          ? iniSectionLookup(parsed, "Remote Proxy")
          : null;
    if (remoteProxies.length && Array.isArray(remoteSectionLines)) {
      const nextProviders = { ...(c.remoteProviders || {}) };
      for (const rawLine of remoteSectionLines) {
        const trimmed = String(rawLine || "").trim();
        if (!trimmed || /^[#;]/.test(trimmed)) continue;
        let tag = "";
        let optionParts = [];
        if (client === "loon") {
          const eq = trimmed.indexOf("=");
          if (eq < 0) continue;
          tag = trimmed.slice(0, eq).trim();
          optionParts = splitIniCsv(trimmed.slice(eq + 1)).slice(1);
        } else {
          const allParts = splitIniCsv(trimmed).slice(1);
          for (const part of allParts) {
            const m = /^tag\s*=\s*(.*)$/i.exec(part);
            if (m) tag = m[1].trim();
            else optionParts.push(part);
          }
        }
        const subId = byRemoteTag.get(tag);
        if (!subId) continue;
        const opt = {};
        const extras = [];
        for (const part of optionParts) {
          const kv = /^([a-zA-Z0-9_-]+)\s*=\s*(.*)$/.exec(part);
          if (!kv) {
            if (part) extras.push(part);
            continue;
          }
          const rawKey = kv[1];
          const k = rawKey.toLowerCase();
          const v = kv[2].trim();
          if (k === "enabled") {
            if (v.toLowerCase() === "false") opt.enabled = false;
            continue;
          }
          if (client === "loon") {
            if (k === "udp" && /^(?:true|false)$/i.test(v)) opt.udp = v.toLowerCase();
            else if (k === "fast-open" && /^(?:true|false)$/i.test(v)) opt.fastOpen = v.toLowerCase();
            else if (k === "vmess-aead" && /^(?:true|false)$/i.test(v)) opt.vmessAead = v.toLowerCase();
            else if (k === "block-quic" && /^(?:true|false)$/i.test(v)) opt.blockQuic = v.toLowerCase();
            else if (k === "parser-enabled" && /^(?:true|false)$/i.test(v)) opt.parserEnabled = v.toLowerCase();
            else if (k === "img-url" && v) opt.imgUrl = v;
            else extras.push(rawKey + "=" + v);
          } else {
            if (k === "update-interval") {
              const num = intVal(v, "");
              if (num !== "") opt.updateInterval = num;
            } else if (k === "opt-parser" && /^(?:true|false)$/i.test(v)) opt.optParser = v.toLowerCase();
            else if (k === "img-url" && v) opt.imgUrl = v;
            else if (k === "via-interface" && v) opt.viaInterface = v;
            else if (k === "udp-relay" && /^(?:true|false)$/i.test(v)) opt.udpRelay = v.toLowerCase();
            else if (k === "fast-open" && /^(?:true|false)$/i.test(v)) opt.fastOpen = v.toLowerCase();
            else if (k === "server-tag-regex" && v) opt.serverTagRegex = v.replaceAll("\\x2C", ",");
            else extras.push(rawKey + "=" + v);
          }
        }
        if (extras.length) opt.extraParams = extras.join("\n");
        if (Object.keys(opt).length) nextProviders[subId] = opt;
        else delete nextProviders[subId];
      }
      if (Object.keys(nextProviders).length) c.remoteProviders = nextProviders;
      else delete c.remoteProviders;
    }
    const localConfig = {
      ...c,
      nodes: excludesSubscriptionNodes(client, c)
        ? onlyManualNodes(c.nodes || [])
        : withoutRemoteNodes(c.nodes || [], remoteProxies),
    };
    const extraNodeNames = options.extraNodeNames || new Set();
    const nodeSet = new Set([
      ...(options.mode === "template" ? [] : localConfig.nodes.map((n) => n.name || n.tag)),
      ...extraNodeNames,
    ]);
    const loonFilters = client === "loon" ? parseLoonRemoteFilters(parsed) : new Map();

    const nextGroups = [];
    for (const raw of groupLines) {
      const s = String(raw || "").trim();
      if (!s || /^[#;]/.test(s)) continue;
      const eq = s.indexOf("=");
      if (eq < 0) continue;

      let name = "";
      let type = "select";
      let parts = [];
      if (client === "quantumultx") {
        const rawType = s.slice(0, eq).trim().toLowerCase();
        type = QX_POLICY_TYPE_MAP[rawType] || rawType || "select";
        const rhs = splitIniCsv(s.slice(eq + 1));
        name = rhs[0] || "";
        parts = rhs.slice(1);
      } else {
        name = s.slice(0, eq).trim();
        const rhs = splitIniCsv(s.slice(eq + 1));
        type = (rhs[0] || "select").toLowerCase();
        parts = rhs.slice(1);
      }
      if (!name) continue;

      const matched = groupMatcher.take((x) => x.name === name);
      const existing = matched?.item;
      const existingSubs = groupIncludedSubscriptions(existing);
      const rawMembers = [];
      const sourceMeta = [];
      const selectedRemote = [];
      let filter = "";
      let filterTag = "";
      let hasDynamicFilter = false;
      let url = existing?.url || "https://www.gstatic.com/generate_204";
      let interval = existing?.interval ?? 300;
      let tolerance = "";

      for (const part of parts) {
        const opt = /^([a-zA-Z0-9_-]+)\s*=\s*(.*)$/.exec(part);
        if (opt) {
          const rawKey = opt[1];
          const key = rawKey.toLowerCase();
          const val = opt[2].trim();
          if (client === "quantumultx") {
            if (key === "check-interval") {
              interval = intVal(val, 300);
              continue;
            }
            if (key === "tolerance") {
              tolerance = intVal(val, "");
              continue;
            }
            if (key === "server-tag-regex") {
              filter = val.replaceAll("\\x2C", ",");
              hasDynamicFilter = true;
              continue;
            }
            if (key === "resource-tag-regex") {
              for (const id of matchQxRemoteTags(val, remoteProxies)) {
                if (!selectedRemote.includes(id)) selectedRemote.push(id);
              }
              continue;
            }
            sourceMeta.push(rawKey + "=" + val);
          } else {
            if (key === "url" && type !== "select") {
              url = val;
              continue;
            }
            if (key === "interval" && type !== "select") {
              interval = parseDurationSeconds(val) ?? intVal(val, 300);
              continue;
            }
            if (key === "tolerance" && type === "url-test") {
              tolerance = intVal(val, "");
              continue;
            }
            if (client === "shadowrocket" && key === "policy-regex-filter") {
              filter = val;
              hasDynamicFilter = true;
              continue;
            }
            sourceMeta.push(rawKey + "=" + val);
          }
          continue;
        }

        if (client === "loon" && loonFilters.has(part)) {
          const info = loonFilters.get(part);
          filter = info.regex;
          filterTag = part;
          hasDynamicFilter = true;
          for (const tag of info.sources) {
            const id = byRemoteTag.get(tag);
            if (id && !selectedRemote.includes(id)) selectedRemote.push(id);
          }
          continue;
        }
        if (byRemoteTag.has(part)) {
          const id = byRemoteTag.get(part);
          if (!selectedRemote.includes(id)) selectedRemote.push(id);
          continue;
        }
        rawMembers.push(normalizeIniPolicy(client, part));
      }

      const synced = syncGroupMembers(rawMembers, existing, localConfig, nodeSet, "", extraNodeNames);
      const previousRemote = groupSources(existing, remoteProxies).map(({ id }) => id);
      if (selectedRemote.length || previousRemote.length) {
        if (
          selectedRemote.length === previousRemote.length &&
          selectedRemote.every((id, i) => id === previousRemote[i])
        ) {
          synced.includeSubscriptions = existingSubs;
        } else {
          const local = existingSubs.includes(SUBSCRIPTION_ALL_ID)
            ? [SUBSCRIPTION_MANUAL_ID]
            : existingSubs.filter((id) => !remoteIds.has(id));
          synced.includeSubscriptions = [...new Set([...selectedRemote, ...local])];
        }
      } else if (hasDynamicFilter) {
        synced.includeSubscriptions = existingSubs.length ? existingSubs : [SUBSCRIPTION_ALL_ID];
      }

      let finalFilter = filter;
      let excludeFilter = "";
      if (hasDynamicFilter && existing?.excludeFilter) {
        try {
          if (filter === remoteNodeFilter(existing)) {
            finalFilter = existing.filter || "";
            excludeFilter = existing.excludeFilter || "";
          }
        } catch {
          // Malformed existing filter cannot be matched.
        }
      } else if (!hasDynamicFilter && existing) {
        const clientManagedSubs = excludesSubscriptionNodes(client, c);
        const existingHasClientSubs = existingSubs.some((id) => id !== SUBSCRIPTION_MANUAL_ID);
        const filterWasRendered =
          selectedRemote.length > 0 ||
          previousRemote.length > 0 ||
          (existingSubs.length > 0 &&
            (options.mode === "template" ||
              (client === "shadowrocket" && clientManagedSubs && existingHasClientSubs) ||
              (!localConfig.nodes.length && !extraNodeNames.size)));
        if (!filterWasRendered) {
          finalFilter = existing.filter || "";
          excludeFilter = existing.excludeFilter || "";
        }
      }

      nextGroups.push(
        groupMatcher.track(
          {
            id: existing?.id || uid(),
            name,
            type,
            ...synced,
            filter: finalFilter,
            excludeFilter,
            url,
            interval,
            ...(tolerance !== "" ? { tolerance } : {}),
            ...(filterTag ? { filterTag } : {}),
            ...(sourceMeta.length ? { sourceMeta } : {}),
            ...(existing?.omitWhenEmpty ? { omitWhenEmpty: true } : {}),
            ...(existing?.requireMembers ? { requireMembers: true } : {}),
          },
          matched,
        ),
      );
    }
    if (nextGroups.length) {
      c.groups = groupMatcher.preserveDisabled(
        preserveOmittedGroups(prev, nextGroups, options.baselineGroupNames, c),
      );
    }
    return;
  }

  if (section === "rules") {
    const rawInlineLines = iniSectionLookup(parsed, "Rule", "filter_local");
    const rawRemoteLines =
      client === "quantumultx"
        ? iniSectionLookup(parsed, "filter_remote")
        : iniSectionLookup(parsed, "Remote Rule");
    const inlineLines = rawInlineLines || [];
    const remoteLines = rawRemoteLines || [];

    const ruleMatcher = createEntryMatcher(c, "rules", c.rules || []);
    const takeExisting = (predicate) => ruleMatcher.take(predicate);

    const remoteRules = [];
    for (const rawLine of remoteLines) {
      const s = String(rawLine || "").trim();
      if (!s || /^[#;]/.test(s)) continue;
      const parts = splitIniCsv(s);
      const url = parts[0];
      if (!url || !/^https?:\/\//i.test(url)) continue;
      let rulePolicy = "DIRECT";
      let tag = "";
      let imgUrl = "";
      let updateInterval = "";
      let optParser;
      let enabled = true;
      const sourceMeta = [];
      for (const part of parts.slice(1)) {
        const opt = /^([a-zA-Z0-9_-]+)\s*=\s*(.*)$/.exec(part);
        if (!opt) continue;
        const rawKey = opt[1];
        const key = rawKey.toLowerCase();
        const val = opt[2].trim();
        if (key === "policy" || key === "force-policy") {
          rulePolicy = normalizeIniPolicy(client, val);
        } else if (key === "tag") {
          tag = val;
        } else if (key === "img-url") {
          imgUrl = val;
        } else if (key === "update-interval") {
          updateInterval = intVal(val, "");
        } else if (key === "opt-parser") {
          optParser = boolVal(val, false);
        } else if (key === "enabled") {
          enabled = boolVal(val, true);
        } else {
          sourceMeta.push(rawKey + "=" + val);
        }
      }
      const source = buildRuleSource(url, {
        ...(tag ? { tag } : {}),
        ...(imgUrl ? { imgUrl } : {}),
        ...(updateInterval !== "" ? { updateInterval } : {}),
        ...(typeof optParser === "boolean" ? { optParser } : {}),
        ...(enabled === false ? { enabled: false } : {}),
        ...(sourceMeta.length ? { sourceMeta } : {}),
      });
      const matchedEntry = takeExisting(
        (r) =>
          r.type === "ruleset" &&
          (r.sources || []).length === 1 &&
          r.sources[0]?.url === url,
      );
      const matched = matchedEntry?.item;
      remoteRules.push(
        ruleMatcher.track(
          {
            ...newRule(),
            id: matched?.id || uid(),
            type: "ruleset",
            name: source.tag || matched?.name || "",
            policy: rulePolicy,
            sources: [source],
          },
          matchedEntry,
        ),
      );
    }

    const inlineRules = [];
    for (const rawLine of inlineLines) {
      const s = String(rawLine || "").trim();
      if (!s || /^[#;]/.test(s)) continue;
      const parts = splitIniCsv(s);
      const rawKind = (parts[0] || "").toUpperCase();
      if (rawKind === "FINAL" || rawKind === "MATCH") {
        const target = normalizeIniPolicy(client, parts[1]);
        if (target) c.final = target;
        continue;
      }
      if (client === "shadowrocket" && rawKind === "RULE-SET" && parts.length >= 3 && /^https?:\/\//i.test(parts[1])) {
        const source = buildRuleSource(parts[1]);
        const noResolve = parts.slice(3).some((x) => x.toLowerCase() === "no-resolve");
        const matchedEntry = takeExisting(
          (r) =>
            r.type === "ruleset" &&
            (r.sources || []).length === 1 &&
            r.sources[0]?.url === parts[1],
        );
        const matched = matchedEntry?.item;
        inlineRules.push(
          ruleMatcher.track(
            {
              ...newRule(),
              id: matched?.id || uid(),
              type: "ruleset",
              name: matched?.name || source.tag,
              policy: normalizeIniPolicy(client, parts[2]),
              sources: [source],
              ...(noResolve ? { noResolve: true } : {}),
            },
            matchedEntry,
          ),
        );
        continue;
      }
      const mapped = INI_RULE_KIND_MAP[rawKind];
      const extraFlags = parts.slice(3).map((x) => x.toLowerCase());
      const hasNoResolveFlag =
        extraFlags.length === 1 && extraFlags[0] === "no-resolve";
      const validFlags =
        extraFlags.length === 0 ||
        (client !== "quantumultx" &&
          (mapped === "ip_cidr" || mapped === "geoip") &&
          hasNoResolveFlag);
      if (mapped && parts.length >= 3 && validFlags) {
        const noResolveProp =
          client !== "quantumultx" && mapped === "ip_cidr" && !hasNoResolveFlag
            ? { noResolve: false }
            : client !== "quantumultx" && mapped === "geoip" && hasNoResolveFlag
              ? { noResolve: true }
              : {};
        const matchedEntry = takeExisting((r) => r.type === mapped && r.values === parts[1]);
        const matched = matchedEntry?.item;
        inlineRules.push(
          ruleMatcher.track(
            {
              ...newRule(),
              id: matched?.id || uid(),
              name: matched?.name || (parts[0] + " · " + parts[1]),
              type: mapped,
              values: parts[1],
              policy: normalizeIniPolicy(client, parts[2]),
              ...noResolveProp,
            },
            matchedEntry,
          ),
        );
      } else {
        const matchedEntry = takeExisting((r) => r.type === "custom" && String(r.values || "").trim() === s);
        const matched = matchedEntry?.item;
        inlineRules.push(
          ruleMatcher.track(
            {
              ...newRule(),
              id: matched?.id || uid(),
              name: matched?.name || parts[0] || tx("自定义规则", "Custom Rule"),
              type: "custom",
              values: s,
              policy: matched?.policy || "DIRECT",
            },
            matchedEntry,
          ),
        );
      }
    }

    if (rawInlineLines !== null || rawRemoteLines !== null) {
      c.rules = ruleMatcher.preserveDisabled(
        client === "quantumultx"
          ? [...remoteRules, ...inlineRules]
          : [...inlineRules, ...remoteRules],
      );
    }
  }
}
