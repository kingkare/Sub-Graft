import { tx } from "../i18n.js";
import {
  SINGBOX_INBOUND_TYPES,
  SINGBOX_OUTBOUND_TYPES,
  SINGBOX_ROUTE_ACTIONS,
  defaultSingboxLx,
  extractUrlExtension,
  uid,
  newRule,
  newSingboxInbound,
} from "../model.js";
import {
  SINGBOX_DIALER_JSON_KEYS,
  SINGBOX_DNS_ACTION_MANAGED_KEYS,
  SINGBOX_DNS_RULE_MATCH_KEYS,
  SINGBOX_HYSTERIA2_OUTBOUND_KEYS,
  SINGBOX_LX_CHAIN_KEYS,
  SINGBOX_LX_DNS_GROUP_KEYS,
  SINGBOX_LX_IMPAIR_KEYS,
  SINGBOX_LX_MASQUE_KEYS,
  SINGBOX_LX_TRUSTTUNNEL_INBOUND_KEYS,
  SINGBOX_LX_TRUSTTUNNEL_KEYS,
  SINGBOX_LX_URLTEST_KEYS,
  SINGBOX_LX_WIREGUARD_KEYS,
  SINGBOX_MANAGED_DNS_SERVER_KEYS,
  SINGBOX_MANAGED_INBOUND_KEYS,
  SINGBOX_MANAGED_OUTBOUND_KEYS,
  SINGBOX_MANAGED_ROUTE_KEYS,
  SINGBOX_PROTOCOL_OUTBOUND_KEYS,
  SINGBOX_REMOVED_OUTBOUND_TYPES,
  SINGBOX_ROUTE_ACTION_MANAGED_KEYS,
  SINGBOX_SERVERLESS_OUTBOUND_TYPES,
  SINGBOX_STRUCTURED_ROUTE_MATCH_KEYS,
  extractSingboxDialerFields,
  formatDuration,
  normalizeSingboxInboundNetwork,
  parseDurationSeconds,
  parseJsonc,
  tagAlias,
} from "../compiler/shared.js";
import {
  boolVal,
  canonicalEqual,
  createEntryMatcher,
  hostsStr,
  intVal,
  listStr,
  preserveOmittedGroups,
  syncGroupMembers,
} from "./helpers.js";

const SINGBOX_INBOUND_TYPE_SET = new Set(SINGBOX_INBOUND_TYPES.map(([t]) => t));
const SINGBOX_PROTOCOL_KEY_SET = new Set(SINGBOX_PROTOCOL_OUTBOUND_KEYS);
const SINGBOX_ROUTE_ACTION_SET = new Set(SINGBOX_ROUTE_ACTIONS.map(([a]) => a));
const SINGBOX_DNS_MATCH_KEY_SET = new Set(SINGBOX_DNS_RULE_MATCH_KEYS);
const SINGBOX_ROUTE_MATCH_KEY_SET = new Set(SINGBOX_STRUCTURED_ROUTE_MATCH_KEYS);

const MANAGED_DNS_SERVER_KEY_SET = new Set(SINGBOX_MANAGED_DNS_SERVER_KEYS);
const MANAGED_LX_DNS_GROUP_KEY_SET = new Set([
  ...SINGBOX_MANAGED_DNS_SERVER_KEYS,
  ...SINGBOX_LX_DNS_GROUP_KEYS,
]);
const MANAGED_LX_INBOUND_KEY_SET = new Set([
  ...SINGBOX_MANAGED_INBOUND_KEYS,
  ...SINGBOX_LX_TRUSTTUNNEL_INBOUND_KEYS,
]);
const MANAGED_LX_URLTEST_KEY_SET = new Set([
  ...SINGBOX_MANAGED_OUTBOUND_KEYS,
  ...SINGBOX_LX_URLTEST_KEYS,
]);
const MANAGED_LX_CHAIN_KEY_SET = new Set(SINGBOX_LX_CHAIN_KEYS);
const MANAGED_LX_WIREGUARD_KEY_SET = new Set([
  ...SINGBOX_MANAGED_OUTBOUND_KEYS,
  ...SINGBOX_DIALER_JSON_KEYS,
  ...SINGBOX_LX_WIREGUARD_KEYS,
]);

function syncSingboxLxBlock(parsedLx, c) {
  const nextLx = defaultSingboxLx();
  if (!parsedLx || typeof parsedLx !== "object" || Array.isArray(parsedLx)) {
    c.lx = nextLx;
    if (c.nativeBase?.lx) {
      delete c.nativeBase.lx;
      if (!Object.keys(c.nativeBase).length) delete c.nativeBase;
    }
    return;
  }
  const wg = parsedLx.wg;
  if (wg && typeof wg === "object" && !Array.isArray(wg)) {
    if (wg.idle && typeof wg.idle === "object" && !Array.isArray(wg.idle)) {
      nextLx.wgIdleEnabled = true;
      nextLx.wgIdleSuspend = wg.idle.suspend ? String(wg.idle.suspend) : "";
      nextLx.wgIdleSuspendReachable = wg.idle.suspend_reachable
        ? String(wg.idle.suspend_reachable)
        : "";
      nextLx.wgIdleTeardown = wg.idle.teardown ? String(wg.idle.teardown) : "";
      nextLx.wgIdleLazyBuild = boolVal(wg.idle.lazy_build, false);
      nextLx.wgIdleBuildMax = intVal(wg.idle.build_max, "");
      nextLx.wgIdleBuildOverflow = wg.idle.build_overflow ? String(wg.idle.build_overflow) : "";
    }
    if (wg.buffers && typeof wg.buffers === "object" && !Array.isArray(wg.buffers)) {
      nextLx.wgReadDatagramCount = intVal(wg.buffers.read_datagram_count, "");
      nextLx.wgSendByMtu = wg.buffers.send_by_mtu !== false;
    }
    nextLx.wgConnectedSocket = boolVal(wg.connected_socket, false);
  }
  if (parsedLx.masque && typeof parsedLx.masque === "object") {
    nextLx.masqueIdleTimeout = parsedLx.masque.idle_timeout
      ? String(parsedLx.masque.idle_timeout)
      : "";
  }
  if (parsedLx.trusttunnel && typeof parsedLx.trusttunnel === "object") {
    nextLx.trusttunnelIdleTimeout = parsedLx.trusttunnel.idle_timeout
      ? String(parsedLx.trusttunnel.idle_timeout)
      : "";
  }
  if (parsedLx.detour === false) {
    nextLx.detourMode = "disabled";
  } else if (parsedLx.detour && typeof parsedLx.detour === "object" && !Array.isArray(parsedLx.detour)) {
    nextLx.detourMode = "custom";
    nextLx.detourMtuAlign = parsedLx.detour.mtu_align ? String(parsedLx.detour.mtu_align) : "";
    if (parsedLx.detour.strip === false) {
      nextLx.detourStripMode = "disabled";
    } else if (
      parsedLx.detour.strip &&
      typeof parsedLx.detour.strip === "object" &&
      parsedLx.detour.strip.filters?.tls &&
      typeof parsedLx.detour.strip.filters.tls === "object"
    ) {
      nextLx.detourStripMode = "custom";
      const tls = parsedLx.detour.strip.filters.tls;
      for (const [field, key] of [
        ["detourStripTlsFragment", "fragment"],
        ["detourStripTlsSpoof", "spoof"],
        ["detourStripTlsKernel", "kernel"],
        ["detourStripTlsEngine", "engine"],
      ]) {
        if (typeof tls[key] === "boolean") nextLx[field] = String(tls[key]);
      }
    }
    nextLx.detourExceptOutbounds = listStr(parsedLx.detour.except_outbounds);
  }
  const sg = parsedLx.sniff_guard;
  if (sg && typeof sg === "object" && !Array.isArray(sg)) {
    nextLx.sniffGuardEnabled = true;
    nextLx.sniffGuardOverride = boolVal(sg.override, false);
    if (sg.nodes && typeof sg.nodes === "object") {
      if (typeof sg.nodes.sni_mismatch === "boolean") {
        nextLx.sniffGuardSniMismatch = String(sg.nodes.sni_mismatch);
      }
      if (sg.nodes.outbound_type === false) {
        nextLx.sniffGuardOutboundTypes = "false";
      } else if (Array.isArray(sg.nodes.outbound_type)) {
        nextLx.sniffGuardOutboundTypes = listStr(sg.nodes.outbound_type);
      }
    }
    if (sg.detour_type && typeof sg.detour_type === "object" && !Array.isArray(sg.detour_type)) {
      nextLx.sniffGuardDetourType = Object.entries(sg.detour_type)
        .map(([k, v]) => `${k}=${v}`)
        .join("\n");
    }
    if (sg.tls && typeof sg.tls === "object") {
      nextLx.sniffGuardTlsMethod = sg.tls.method ? String(sg.tls.method) : "";
      nextLx.sniffGuardTlsDelay = sg.tls.delay ? String(sg.tls.delay) : "";
      nextLx.sniffGuardTlsPersist = boolVal(sg.tls.persist, false);
    }
    if (sg.quic && typeof sg.quic === "object") {
      nextLx.sniffGuardQuicMethod = sg.quic.method ? String(sg.quic.method) : "";
      nextLx.sniffGuardQuicDelay = sg.quic.delay ? String(sg.quic.delay) : "";
      nextLx.sniffGuardQuicPersist = boolVal(sg.quic.persist, false);
    }
  }
  c.lx = nextLx;
  const rem = unmanagedRemainder(
    parsedLx,
    new Set(["wg", "masque", "trusttunnel", "detour", "sniff_guard"]),
  );
  if (rem) {
    c.nativeBase = { ...(c.nativeBase || {}), lx: rem };
  } else if (c.nativeBase?.lx) {
    delete c.nativeBase.lx;
    if (!Object.keys(c.nativeBase).length) delete c.nativeBase;
  }
}

function matchesCustomJsonRule(existing, targetObj, serialized) {
  if (existing?.type !== "custom") return false;
  const rawText = String(existing.values || "").trim();
  if (rawText === serialized) return true;
  if (!rawText) return false;
  try {
    return canonicalEqual(parseJsonc(rawText), targetObj);
  } catch {
    return false;
  }
}
const MANAGED_INBOUND_KEY_SET = new Set(SINGBOX_MANAGED_INBOUND_KEYS);
const MANAGED_OUTBOUND_KEY_SET = new Set(SINGBOX_MANAGED_OUTBOUND_KEYS);
const MANAGED_DIRECT_OUTBOUND_KEY_SET = new Set([
  ...SINGBOX_MANAGED_OUTBOUND_KEYS,
  ...SINGBOX_DIALER_JSON_KEYS,
]);
const MANAGED_ROUTE_KEY_SET = new Set(SINGBOX_MANAGED_ROUTE_KEYS);

function preserveDomainResolver(raw) {
  if (typeof raw === "string") return raw;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return structuredClone(raw);
  }
  return "";
}

function unmanagedRemainder(obj, managedKeySet, extraPreserveKeys = null) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return undefined;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (!managedKeySet.has(k) || (extraPreserveKeys && extraPreserveKeys.has(k))) {
      out[k] = structuredClone(v);
    }
  }
  return Object.keys(out).length ? out : undefined;
}

function formatSyncedPortRange(v) {
  const s = String(v).trim();
  return /^\d+:\d+$/.test(s) ? s.replace(":", "-") : s;
}

function buildRuleSetSource(entry, existing, { includeRuleSourceMeta = false } = {}) {
  const tag = String(entry.tag || "").trim();
  const url = String(entry.url || "").trim();
  let pathname = existing?.path || tag;
  let ext =
    existing?.ext !== undefined && existing?.ext !== null
      ? String(existing.ext)
      : entry.format === "binary"
        ? "srs"
        : "json";
  if (url && url !== existing?.url) {
    try {
      pathname = new URL(url).pathname.replace(/^\/+/, "") || tag;
      ext = extractUrlExtension(url);
    } catch {
      // Keep fallback pathname/ext for draft URLs.
    }
  }
  const extLower = String(ext || "").toLowerCase();
  const inferredFormat = extLower === "json" ? "source" : "binary";
  const rawFormat =
    entry.format === "binary" || entry.format === "source" ? entry.format : "";
  const rawInterval = typeof entry.update_interval === "string" ? entry.update_interval.trim() : "";
  const updateInterval =
    (includeRuleSourceMeta || existing?.updateInterval) &&
    rawInterval &&
    rawInterval !== "1d"
      ? rawInterval
      : "";
  const rawDetour =
    entry.http_client &&
    typeof entry.http_client === "object" &&
    !Array.isArray(entry.http_client) &&
    typeof entry.http_client.detour === "string"
      ? tagAlias(entry.http_client.detour.trim())
      : "";
  return {
    ...(existing?.id ? { id: existing.id } : {}),
    tag,
    name: existing?.name || tag,
    path: pathname,
    ext,
    url,
    ...(rawFormat && rawFormat !== inferredFormat ? { format: rawFormat } : {}),
    ...(updateInterval ? { updateInterval } : {}),
    ...(rawDetour && existing?.downloadDetour ? { downloadDetour: rawDetour } : {}),
  };
}

function syncUrltestInterval(raw, fallback) {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return Math.round(raw);
  }
  const s = String(raw ?? "").trim();
  if (!s) return fallback;
  if (/^\d+s$/.test(s)) return Number(s.slice(0, -1));
  if (/^\d+$/.test(s)) return Number(s);
  if (formatDuration(s, "") === s) return s;
  return parseDurationSeconds(s) ?? fallback;
}

export function syncSingbox(section, parsed, c, options) {
  const opts = options || {};
  const isLx = Boolean(opts.isLx);
  const g = (c.general ??= {});
  const d = (c.dns ??= {});
  const p = (c.panel ??= {});
  const rt = (c.route ??= {});

  if (section === "general") {
    const log = parsed.log;
    if (log && typeof log === "object") {
      g.logDisabled = boolVal(log.disabled, false);
      if (log.level) c.logLevel = String(log.level);
      g.logOutput = log.output ? String(log.output) : "";
      g.logTimestamp = log.timestamp !== false;
    }
    const cf = parsed.experimental?.cache_file;
    if (cf && typeof cf === "object") {
      g.cacheEnabled = cf.enabled !== false;
      g.cachePath = cf.path ? String(cf.path) : "";
      g.cacheId = cf.cache_id ? String(cf.cache_id) : "";
      g.storeDns = boolVal(cf.store_dns, false);
      g.storeFakeIp = boolVal(cf.store_fakeip, false);
      g.cacheBufferSize = cf.buffer_size != null ? String(cf.buffer_size) : "";
      g.cacheFlushInterval = cf.flush_interval ? String(cf.flush_interval) : "";
    } else {
      g.cacheEnabled = false;
    }
    g.certStore = parsed.certificate?.store ? String(parsed.certificate.store) : "";
    const ntp = parsed.ntp;
    g.ntpEnabled = Boolean(ntp?.enabled);
    if (ntp && typeof ntp === "object") {
      if (ntp.server !== undefined) g.ntpServer = String(ntp.server);
      if (ntp.server_port !== undefined) g.ntpPort = intVal(ntp.server_port, 123);
      g.ntpInterval = ntp.interval ? String(ntp.interval) : "";
      g.ntpWriteToSystem = boolVal(ntp.write_to_system, false);
      g.ntpDetour = ntp.detour ? tagAlias(String(ntp.detour)) : "";
      g.ntpDomainResolver = preserveDomainResolver(ntp.domain_resolver);
    }
    if (isLx) syncSingboxLxBlock(parsed.lx, c);
    return;
  }

  if (section === "dns" && parsed.dns && typeof parsed.dns === "object") {
    const dns = parsed.dns;
    if ("final" in dns) d.final = String(dns.final || "");
    d.strategy = dns.strategy ? String(dns.strategy) : "";
    d.timeout = dns.timeout ? String(dns.timeout) : "";
    d.reverse = boolVal(dns.reverse_mapping, false);
    d.cache = !boolVal(dns.disable_cache, false);
    d.disableExpire = boolVal(dns.disable_expire, false);
    d.optimistic = boolVal(dns.optimistic, false);
    d.cacheCapacity = intVal(dns.cache_capacity, "");
    d.clientSubnet = dns.client_subnet ? String(dns.client_subnet) : "";
    if (Array.isArray(dns.servers)) {
      const serverMatcher = createEntryMatcher(c, "dns.servers", d.servers || []);
      const nextServers = dns.servers.map((s) => {
        const matched = serverMatcher.take((x) => x.tag === s.tag);
        const existing = matched?.item;
        const isGroupSrv = isLx && s.type === "group";
        const rem = unmanagedRemainder(
          s,
          isGroupSrv ? MANAGED_LX_DNS_GROUP_KEY_SET : MANAGED_DNS_SERVER_KEY_SET,
        );
        return serverMatcher.track(
          {
            id: existing?.id || uid(),
            tag: String(s.tag || ""),
            type: String(s.type || "udp"),
            server: s.server ? String(s.server) : "",
            port: s.server_port !== undefined ? intVal(s.server_port, "") : "",
            path: s.path && s.type !== "hosts" ? String(s.path) : "/dns-query",
            detour: s.detour ? tagAlias(String(s.detour)) : "",
            resolver: preserveDomainResolver(s.domain_resolver),
            inet4: s.inet4_range ? String(s.inet4_range) : "",
            inet6: s.inet6_range ? String(s.inet6_range) : "",
            predefined: s.predefined ? hostsStr(s.predefined) : "",
            hostsPath: s.type === "hosts" && s.path ? listStr(s.path) : "",
            interfaceName: s.interface ? String(s.interface) : "",
            ...(isGroupSrv
              ? {
                  groupServers: Array.isArray(s.servers) ? s.servers.map(String) : [],
                  groupMode: s.mode ? String(s.mode) : "",
                  errorTtl: s.error_ttl ? String(s.error_ttl) : "",
                  winTtl: s.win_ttl ? String(s.win_ttl) : "",
                  groupHosts: Array.isArray(s.hosts) ? s.hosts.map(String) : [],
                }
              : {}),
            ...(s.tag ? { nativeTag: String(s.tag) } : {}),
            nativeType: String(s.type || "udp"),
            ...(rem ? { native: rem } : {}),
          },
          matched,
        );
      });
      d.servers = serverMatcher.preserveDisabled(nextServers);
    }
    if (Array.isArray(dns.rules)) {
      const dnsRuleMatcher = createEntryMatcher(c, "dns.rules", d.rules || []);
      const takePrev = (predicate) => dnsRuleMatcher.take(predicate);
      const nextDnsRules = [];
      for (const r of dns.rules) {
        if (!r || typeof r !== "object" || Array.isArray(r)) continue;
        const explicitAction = typeof r.action === "string" ? r.action.trim() : "";
        const effectiveAction = explicitAction || "route";
        const allowedActionKeys = Object.hasOwn(SINGBOX_DNS_ACTION_MANAGED_KEYS, effectiveAction)
          ? SINGBOX_DNS_ACTION_MANAGED_KEYS[effectiveAction]
          : null;
        const needsServer = effectiveAction === "route" || effectiveAction === "evaluate";
        const hasServer = typeof r.server === "string" && r.server.trim().length > 0;
        const nonActionKeys = allowedActionKeys
          ? Object.keys(r).filter((k) => r[k] !== undefined && !allowedActionKeys.has(k))
          : [];

        let type = "custom";
        let values = "";
        let clashMode = "";

        if (allowedActionKeys && r.type !== "logical" && (!needsServer || hasServer)) {
          if (nonActionKeys.length > 0 && nonActionKeys.every((k) => k === "port" || k === "port_range")) {
            const singlePorts = r.port !== undefined ? [r.port].flat().map(String) : [];
            const rangePorts = r.port_range !== undefined ? [r.port_range].flat().map(formatSyncedPortRange) : [];
            values = [...singlePorts, ...rangePorts].filter(Boolean).join("\n");
            if (values) type = "port";
          } else if (nonActionKeys.length === 1) {
            const key = nonActionKeys[0];
            if (key === "clash_mode") {
              if (typeof r.clash_mode === "string" && r.clash_mode.trim()) {
                type = "clash_mode";
                values = r.clash_mode.trim();
              }
            } else if (SINGBOX_DNS_MATCH_KEY_SET.has(key)) {
              values = listStr(r[key]).trim();
              if (values) type = key;
            }
          } else if (
            nonActionKeys.length === 2 &&
            nonActionKeys.includes("rule_set") &&
            nonActionKeys.includes("clash_mode") &&
            typeof r.clash_mode === "string" &&
            r.clash_mode.trim()
          ) {
            values = listStr(r.rule_set).trim();
            if (values) {
              type = "rule_set";
              clashMode = r.clash_mode.trim();
            }
          }
        }

        if (type === "custom") {
          const serialized = JSON.stringify(r, null, 2);
          const matchedEntry = takePrev((prevItem) => matchesCustomJsonRule(prevItem, r, serialized));
          const matched = matchedEntry?.item;
          nextDnsRules.push(
            dnsRuleMatcher.track(
              {
                id: matched?.id || uid(),
                type: "custom",
                name: matched?.name || "",
                values: serialized,
                action: explicitAction,
                server: r.server || d.final || "",
              },
              matchedEntry,
            ),
          );
          continue;
        }

        const matchedEntry = takePrev(
          (prevItem) =>
            prevItem.type === type &&
            prevItem.values === values &&
            (prevItem.action || "") === explicitAction,
        );
        const matched = matchedEntry?.item;
        nextDnsRules.push(
          dnsRuleMatcher.track(
            {
              id: matched?.id || uid(),
              type,
              values,
              server: r.server || d.final || "",
              action: explicitAction,
              rejectMethod: r.method ? String(r.method) : "",
              noDrop: boolVal(r.no_drop, false),
              rcode: r.rcode ? String(r.rcode) : "",
              answer: listStr(r.answer),
              disableCache: boolVal(r.disable_cache, false),
              disableOptimisticCache: boolVal(r.disable_optimistic_cache, false),
              rewriteTtl: intVal(r.rewrite_ttl, ""),
              clientSubnet: r.client_subnet ? String(r.client_subnet) : "",
              ...(clashMode ? { nativeRule: { clash_mode: clashMode } } : {}),
            },
            matchedEntry,
          ),
        );
      }
      d.rules = dnsRuleMatcher.preserveDisabled(nextDnsRules);
    }
    return;
  }

  if (section === "inbounds" && Array.isArray(parsed.inbounds)) {
    const allowedInbounds = isLx
      ? new Set([...SINGBOX_INBOUND_TYPE_SET, "trusttunnel"])
      : SINGBOX_INBOUND_TYPE_SET;
    const inboundMatcher = createEntryMatcher(c, "inbounds", c.inbounds || []);
    const nextInbounds = parsed.inbounds.map((inb, idx) => {
      const serialized = !inb || typeof inb !== "object" || !allowedInbounds.has(inb.type)
        ? JSON.stringify(inb, null, 2)
        : "";
      const matched = inboundMatcher.take((x) => {
        if (inb?.tag && x.tag && x.tag === inb.tag) return true;
        if (x.type === "custom" && inb && typeof inb === "object") {
          if (inb.tag && x.name === inb.tag) return true;
          return matchesCustomJsonRule(x, inb, serialized || JSON.stringify(inb, null, 2));
        }
        return false;
      });
      const existing = matched?.item;
      if (!inb || typeof inb !== "object" || !allowedInbounds.has(inb.type)) {
        return inboundMatcher.track(
          {
            ...newSingboxInbound("custom", idx + 1),
            id: existing?.id || uid(),
            enabled: true,
            name: inb?.tag || inb?.type || tx("自定义入站", "Custom Inbound"),
            values: serialized,
          },
          matched,
        );
      }
      const isTt = isLx && inb.type === "trusttunnel";
      const rem = unmanagedRemainder(
        inb,
        isTt ? MANAGED_LX_INBOUND_KEY_SET : MANAGED_INBOUND_KEY_SET,
      );
      const item = {
        ...newSingboxInbound(inb.type, idx + 1),
        id: existing?.id || uid(),
        tag: String(inb.tag || inb.type + "-in"),
        enabled: true,
        ...(rem ? { native: rem, nativeType: inb.type } : {}),
      };
      if (inb.type === "tun") {
        Object.assign(item, {
          device: inb.interface_name ? String(inb.interface_name) : "",
          address: listStr(inb.address),
          mtu: intVal(inb.mtu, 1500),
          autoRoute: inb.auto_route !== false,
          strictRoute: boolVal(inb.strict_route, false),
          autoRedirect: boolVal(inb.auto_redirect, false),
          dnsMode: inb.dns_mode ? String(inb.dns_mode) : "hijack",
          dnsAddress: listStr(inb.dns_address),
          routeExclude: listStr(inb.route_exclude_address),
          routeAddress: listStr(inb.route_address),
          udpTimeout: inb.udp_timeout ? String(inb.udp_timeout) : "",
          udpMapping: boolVal(inb.udp_mapping, false),
        });
      } else {
        const user = Array.isArray(inb.users) && inb.users[0] ? inb.users[0] : null;
        Object.assign(item, {
          listen: String(inb.listen || (isTt ? "::" : "127.0.0.1")),
          port: intVal(inb.listen_port, item.port),
          username: user?.username || "",
          password: user?.password || "",
          setSystemProxy: boolVal(inb.set_system_proxy, false),
          tcpFastOpen: boolVal(inb.tcp_fast_open, false),
          tcpMultiPath: boolVal(inb.tcp_multi_path, false),
          udpFragment: boolVal(inb.udp_fragment, false),
          network: normalizeSingboxInboundNetwork(inb.network),
          overrideAddress: inb.override_address ? String(inb.override_address) : "",
          overridePort: intVal(inb.override_port, ""),
          udpMapping: boolVal(inb.udp_mapping, false),
          ...(isTt
            ? {
                quicCongestionControl: inb.quic_congestion_control
                  ? String(inb.quic_congestion_control)
                  : "",
                tlsServerName: inb.tls?.server_name ? String(inb.tls.server_name) : "",
                tlsCertPath: inb.tls?.certificate_path ? String(inb.tls.certificate_path) : "",
                tlsKeyPath: inb.tls?.key_path ? String(inb.tls.key_path) : "",
              }
            : {}),
        });
      }
      return inboundMatcher.track(item, matched);
    });
    c.inbounds = inboundMatcher.preserveDisabled(nextInbounds);
    return;
  }

  if (section === "panel") {
    const clash = parsed.experimental?.clash_api;
    p.enabled = Boolean(clash);
    if (clash && typeof clash === "object") {
      if (clash.external_controller !== undefined) p.listen = String(clash.external_controller);
      p.secret = clash.secret ? String(clash.secret) : "";
      p.ui = clash.external_ui ? String(clash.external_ui) : "";
      p.url = clash.external_ui_download_url ? String(clash.external_ui_download_url) : "";
      p.downloadDetour = clash.external_ui_download_detour
        ? tagAlias(String(clash.external_ui_download_detour))
        : "";
      p.defaultMode = clash.default_mode ? String(clash.default_mode) : "";
      p.corsOrigins = listStr(clash.access_control_allow_origin);
      p.corsPrivateNetwork = boolVal(clash.access_control_allow_private_network, false);
    }
    const v2 = parsed.experimental?.v2ray_api;
    p.v2rayApiEnabled = Boolean(v2);
    if (v2 && typeof v2 === "object") {
      if (v2.listen) p.v2rayListen = String(v2.listen);
      p.v2rayStatsEnabled = v2.stats?.enabled !== false;
    }
    return;
  }

  if (section === "groups" && (Array.isArray(parsed.outbounds) || Array.isArray(parsed.endpoints))) {
    const prev = c.groups || [];
    const groupMatcher = createEntryMatcher(c, "groups", prev);
    const extraNodeNames = opts.extraNodeNames || new Set();
    const nodeTags = new Set([
      ...(opts.mode === "template" ? [] : (c.nodes || []).map((n) => n.tag || n.name)),
      ...extraNodeNames,
    ]);
    const protocolTypes = new Set([
      ...SINGBOX_OUTBOUND_TYPES.map(([t]) => t).filter(
        (t) => !["select", "url-test", "direct", "custom"].includes(t),
      ),
      ...(isLx ? ["masque", "trusttunnel", "impair"] : []),
    ]);
    const managedOutbounds = (Array.isArray(parsed.outbounds) ? parsed.outbounds : []).filter(
      (o) =>
        o &&
        typeof o === "object" &&
        !SINGBOX_REMOVED_OUTBOUND_TYPES.has(o.type) &&
        !nodeTags.has(o.tag),
    );
    const mapped = managedOutbounds.map((o) => {
      const matched = groupMatcher.take((x) => x.name === o.tag || x.nativeTag === o.tag);
      const existing = matched?.item;
      if (["selector", "urltest"].includes(o.type)) {
        const membersRaw = (o.outbounds || []).map((t) => tagAlias(String(t)));
        const isLxUrltest = isLx && o.type === "urltest";
        const rem = unmanagedRemainder(
          o,
          isLxUrltest ? MANAGED_LX_URLTEST_KEY_SET : MANAGED_OUTBOUND_KEY_SET,
        );
        const bal = isLxUrltest && o.balancer && typeof o.balancer === "object" ? o.balancer : null;
        const stickyRaw = Array.isArray(bal?.sticky_hash) ? bal.sticky_hash.map(String) : [];
        const stickyDisabled = stickyRaw.includes("none");
        return groupMatcher.track({
          id: existing?.id || uid(),
          name: String(o.tag || ""),
          type: o.type === "selector" ? "select" : "url-test",
          ...syncGroupMembers(membersRaw, existing, c, nodeTags, undefined, extraNodeNames),
          ...(existing?.omitWhenEmpty ? { omitWhenEmpty: true } : {}),
          ...(existing?.requireMembers ? { requireMembers: true } : {}),
          filter: existing?.filter || "",
          excludeFilter: existing?.excludeFilter || "",
          url: o.url ? String(o.url) : existing?.url || "https://www.gstatic.com/generate_204",
          interval: syncUrltestInterval(o.interval, existing?.interval || 300),
          defaultMember: o.default ? tagAlias(String(o.default)) : "",
          tolerance: o.tolerance === false ? "" : intVal(o.tolerance, ""),
          ...(isLxUrltest
            ? {
                urltestMode: o.mode ? String(o.mode) : "",
                toleranceHold: o.tolerance === false,
                balancerPool: bal?.pool !== undefined ? intVal(bal.pool, "") : "",
                balancerPoolTolerance:
                  bal?.pool_tolerance !== undefined ? intVal(bal.pool_tolerance, "") : "",
                balancerStickyDisabled: stickyDisabled,
                balancerStickyHash: stickyDisabled ? [] : stickyRaw,
              }
            : {}),
          idleTimeout: o.idle_timeout ? String(o.idle_timeout) : "",
          interruptExistConnections: boolVal(o.interrupt_exist_connections, false),
          ...(rem ? { nativeObject: rem, nativeType: o.type } : {}),
          nativeTag: o.tag,
        }, matched);
      }
      if (isLx && o.type === "chain") {
        const rem = unmanagedRemainder(o, MANAGED_LX_CHAIN_KEY_SET);
        return groupMatcher.track({
          id: existing?.id || uid(),
          name: String(o.tag || ""),
          type: "chain",
          includeSubscriptions: [],
          filter: "",
          excludeFilter: "",
          members: (o.outbounds || []).map((t) => tagAlias(String(t))),
          interruptExistConnections: boolVal(o.interrupt_exist_connections, false),
          rewrite:
            o.rewrite && typeof o.rewrite === "object"
              ? JSON.stringify(o.rewrite, null, 2)
              : "",
          ...(rem ? { nativeObject: rem, nativeType: "chain" } : {}),
          nativeTag: o.tag,
        }, matched);
      }
      if (o.type === "direct") {
        const rem = unmanagedRemainder(o, MANAGED_DIRECT_OUTBOUND_KEY_SET);
        return groupMatcher.track({
          id: existing?.id || uid(),
          name: String(o.tag || "DIRECT"),
          type: "direct",
          includeSubscriptions: [],
          filter: "",
          excludeFilter: "",
          members: [],
          ...extractSingboxDialerFields(o, tagAlias),
                    ...(rem ? { nativeObject: rem, nativeType: "direct" } : {}),
          nativeTag: o.tag,
        }, matched);
      }
      if (protocolTypes.has(o.type)) {
        const hasVisualXhttp =
          isLx &&
          ["vless", "vmess", "trojan"].includes(o.type) &&
          o.transport?.type === "xhttp";
        const excludeKeys =
          o.type === "ssh"
            ? new Set([...SINGBOX_PROTOCOL_KEY_SET, "user"])
            : o.type === "hysteria2"
              ? new Set([...SINGBOX_PROTOCOL_KEY_SET, ...SINGBOX_HYSTERIA2_OUTBOUND_KEYS])
              : isLx && o.type === "masque"
                ? new Set([...SINGBOX_PROTOCOL_KEY_SET, ...SINGBOX_LX_MASQUE_KEYS])
                : isLx && o.type === "trusttunnel"
                  ? new Set([...SINGBOX_PROTOCOL_KEY_SET, ...SINGBOX_LX_TRUSTTUNNEL_KEYS])
                  : isLx && o.type === "impair"
                    ? new Set([...SINGBOX_PROTOCOL_KEY_SET, ...SINGBOX_LX_IMPAIR_KEYS])
                    : isLx && o.type === "vless"
                      ? new Set([
                          ...SINGBOX_PROTOCOL_KEY_SET,
                          "encryption",
                          ...(hasVisualXhttp ? ["transport"] : []),
                        ])
                      : hasVisualXhttp
                        ? new Set([...SINGBOX_PROTOCOL_KEY_SET, "transport"])
                        : SINGBOX_PROTOCOL_KEY_SET;
        const rest = Object.fromEntries(
          Object.entries(o).filter(([k]) => !excludeKeys.has(k)),
        );
        let extraProtoFields = {};
        if (o.type === "hysteria2") {
          const obfsObj = o.obfs && typeof o.obfs === "object" && !Array.isArray(o.obfs) ? o.obfs : null;
          const obfsRest = obfsObj
            ? Object.fromEntries(
                Object.entries(obfsObj).filter(([k]) => k !== "type" && k !== "password"),
              )
            : null;
          if (obfsRest && Object.keys(obfsRest).length) rest.obfs = obfsRest;

          const tlsObj = o.tls && typeof o.tls === "object" && !Array.isArray(o.tls) ? o.tls : null;
          let tlsEnabled = false;
          let tlsServerName = "";
          let tlsInsecure = false;
          let tlsAlpn = "";
          if (tlsObj) {
            const tlsRest = {};
            for (const [k, v] of Object.entries(tlsObj)) {
              if (k === "enabled") {
                if (v === true) tlsEnabled = true;
                else tlsRest.enabled = v;
              } else if (k === "server_name" && typeof v === "string" && v.trim()) {
                tlsServerName = v.trim();
              } else if (k === "insecure" && v === true) {
                tlsInsecure = true;
              } else if (k === "alpn" && Array.isArray(v) && v.length) {
                tlsAlpn = listStr(v);
              } else {
                tlsRest[k] = v;
              }
            }
            if (Object.keys(tlsRest).length) rest.tls = tlsRest;
          }
          extraProtoFields = {
            serverPorts: Array.isArray(o.server_ports) ? o.server_ports.join("\n") : "",
            hopInterval: o.hop_interval ? String(o.hop_interval) : "",
            hopIntervalMax: o.hop_interval_max ? String(o.hop_interval_max) : "",
            upMbps: intVal(o.up_mbps, ""),
            downMbps: intVal(o.down_mbps, ""),
            bbrProfile: o.bbr_profile ? String(o.bbr_profile) : "",
            obfsType: obfsObj?.type ? String(obfsObj.type) : "",
            obfsPassword: obfsObj?.password ? String(obfsObj.password) : "",
            tlsEnabled,
            tlsServerName,
            tlsInsecure,
            tlsAlpn,
          };
        } else if (isLx && o.type === "masque") {
          const tlsObj = o.tls && typeof o.tls === "object" && !Array.isArray(o.tls) ? o.tls : null;
          if (tlsObj) {
            const tlsRest = {};
            for (const [k, v] of Object.entries(tlsObj)) {
              if (
                !["server_name", "disable_sni", "insecure", "fragment", "record_fragment", "fragment_fallback_delay"].includes(k)
              ) {
                tlsRest[k] = v;
              }
            }
            if (Object.keys(tlsRest).length) rest.tls = tlsRest;
          }
          extraProtoFields = {
            profile: o.profile ? String(o.profile) : "",
            vhttp: o.vhttp ? String(o.vhttp) : "",
            uri: o.uri ? String(o.uri) : "",
            privateKey: o.private_key ? String(o.private_key) : "",
            publicKey: o.public_key ? String(o.public_key) : "",
            ip: o.ip ? String(o.ip) : "",
            ipv6: o.ipv6 ? String(o.ipv6) : "",
            mtu: intVal(o.mtu, ""),
            idleTimeout: o.idle_timeout ? String(o.idle_timeout) : "",
            keepAlivePeriod: o.keep_alive_period ? String(o.keep_alive_period) : "",
            networkList: listStr(o.network_list),
            tlsServerName: tlsObj?.server_name ? String(tlsObj.server_name) : "",
            tlsDisableSni: boolVal(tlsObj?.disable_sni, false),
            tlsInsecure: boolVal(tlsObj?.insecure, false),
            tlsFragment: boolVal(tlsObj?.fragment, false),
            tlsRecordFragment: boolVal(tlsObj?.record_fragment, false),
            tlsFragmentFallbackDelay: tlsObj?.fragment_fallback_delay
              ? String(tlsObj.fragment_fallback_delay)
              : "",
          };
        } else if (isLx && o.type === "trusttunnel") {
          const tlsObj = o.tls && typeof o.tls === "object" && !Array.isArray(o.tls) ? o.tls : null;
          if (tlsObj) {
            const tlsRest = {};
            for (const [k, v] of Object.entries(tlsObj)) {
              if (!["enabled", "server_name", "insecure", "alpn", "utls", "fragment", "record_fragment"].includes(k)) {
                tlsRest[k] = v;
              }
            }
            if (Object.keys(tlsRest).length) rest.tls = tlsRest;
          }
          extraProtoFields = {
            quic: boolVal(o.quic, false),
            quicCongestionControl: o.quic_congestion_control ? String(o.quic_congestion_control) : "",
            healthCheck: boolVal(o.health_check, false),
            idleTimeout: o.idle_timeout ? String(o.idle_timeout) : "",
            tlsEnabled: tlsObj?.enabled !== false,
            tlsServerName: tlsObj?.server_name ? String(tlsObj.server_name) : "",
            tlsInsecure: boolVal(tlsObj?.insecure, false),
            tlsAlpn: listStr(tlsObj?.alpn),
            tlsUtlsFingerprint: tlsObj?.utls?.fingerprint ? String(tlsObj.utls.fingerprint) : "",
            tlsFragment: boolVal(tlsObj?.fragment, false),
            tlsRecordFragment: boolVal(tlsObj?.record_fragment, false),
          };
        } else if (isLx && o.type === "impair") {
          const lp = o.link_params && typeof o.link_params === "object" ? o.link_params : null;
          if (lp) {
            const lpRest = {};
            for (const [k, v] of Object.entries(lp)) {
              if (!["profile", "rate", "queue", "delay", "jitter", "loss", "loss_burst"].includes(k)) {
                lpRest[k] = v;
              }
            }
            if (Object.keys(lpRest).length) rest.link_params = lpRest;
          }
          extraProtoFields = {
            impairProfile: lp?.profile ? String(lp.profile) : "",
            impairRate: lp?.rate ? String(lp.rate) : "",
            impairQueue: lp?.queue ? String(lp.queue) : "",
            impairDelay: lp?.delay ? String(lp.delay) : "",
            impairJitter: lp?.jitter ? String(lp.jitter) : "",
            impairLoss: lp?.loss !== undefined ? String(lp.loss) : "",
            impairLossBurst: lp?.loss_burst !== undefined ? String(lp.loss_burst) : "",
            impairSeed: o.seed !== undefined ? intVal(o.seed, "") : "",
            impairStart: o.start ? String(o.start) : "",
          };
        } else if (isLx && (o.type === "vless" || hasVisualXhttp)) {
          if (o.type === "vless") {
            extraProtoFields.encryption = o.encryption ? String(o.encryption) : "";
          }
          if (hasVisualXhttp) {
            const tr = o.transport;
            const trRest = {};
            for (const [k, v] of Object.entries(tr)) {
              if (!["type", "mode", "host", "path", "x_padding_bytes", "no_grpc_header"].includes(k)) {
                trRest[k] = v;
              }
            }
            if (Object.keys(trRest).length) rest.transport = trRest;
            Object.assign(extraProtoFields, {
              transportType: "xhttp",
              xhttpMode: tr.mode ? String(tr.mode) : "",
              xhttpHost: tr.host ? String(tr.host) : "",
              xhttpPath: tr.path ? String(tr.path) : "",
              xhttpPaddingBytes: tr.x_padding_bytes !== undefined ? String(tr.x_padding_bytes) : "",
              xhttpNoGrpcHeader: boolVal(tr.no_grpc_header, false),
            });
          }
        }
        const serverless = SINGBOX_SERVERLESS_OUTBOUND_TYPES.has(o.type);
        return groupMatcher.track({
          id: existing?.id || uid(),
          name: String(o.tag || ""),
          type: o.type,
          includeSubscriptions: [],
          filter: "",
          excludeFilter: "",
          members: [],
          server: serverless ? "" : o.server ? String(o.server) : "",
          serverPort: serverless ? "" : (o.server_port ?? ""),
          username:
            o.type === "ssh"
              ? o.user
                ? String(o.user)
                : ""
              : o.username
                ? String(o.username)
                : "",
          password: o.password ? String(o.password) : "",
          uuid: o.uuid ? String(o.uuid) : "",
          method: o.method ? String(o.method) : "",
          network: o.network ? String(o.network) : "",
          ...extraProtoFields,
          ...extractSingboxDialerFields(o, tagAlias, { basicOnly: true }),
          values: Object.keys(rest).length ? JSON.stringify(rest, null, 2) : "",
          nativeTag: o.tag,
        }, matched);
      }
      return groupMatcher.track(
        {
          id: existing?.id || uid(),
          name: String(o.tag || o.type || tx("自定义出站", "Custom Outbound")),
          type: "custom",
          includeSubscriptions: [],
          filter: "",
          excludeFilter: "",
          members: [],
          values: JSON.stringify(o, null, 2),
          nativeTag: o.tag,
        },
        matched,
      );
    });
    const managedEndpoints = (Array.isArray(parsed.endpoints) ? parsed.endpoints : [])
      .filter((ep) => ep && typeof ep === "object" && !Array.isArray(ep) && !nodeTags.has(ep.tag))
      .map((ep) => {
        const matched = groupMatcher.take((x) => x.name === ep.tag || x.nativeTag === ep.tag);
        const existing = matched?.item;
        if (isLx && ep.type === "wireguard") {
          const singlePeer =
            Array.isArray(ep.peers) && ep.peers.length === 1 ? ep.peers[0] : null;
          const rest = Object.fromEntries(
            Object.entries(ep).filter(([k]) => !MANAGED_LX_WIREGUARD_KEY_SET.has(k)),
          );
          if (Array.isArray(ep.peers) && ep.peers.length > 1) {
            rest.peers = ep.peers;
          } else if (singlePeer) {
            const peerRest = {};
            for (const [k, v] of Object.entries(singlePeer)) {
              if (!["address", "port", "public_key", "pre_shared_key", "allowed_ips", "persistent_keepalive_interval"].includes(k)) {
                peerRest[k] = v;
              }
            }
            if (Object.keys(peerRest).length) rest.peers = [peerRest];
          }
          return groupMatcher.track(
            {
              id: existing?.id || uid(),
              name: String(ep.tag || "wireguard"),
              type: "wireguard",
              includeSubscriptions: [],
              filter: "",
              excludeFilter: "",
              members: [],
              wgSystem: boolVal(ep.system, false),
              mtu: intVal(ep.mtu, ""),
              address: listStr(ep.address),
              privateKey: ep.private_key ? String(ep.private_key) : "",
              server: singlePeer?.address ? String(singlePeer.address) : "",
              serverPort: singlePeer?.port ?? "",
              publicKey: singlePeer?.public_key ? String(singlePeer.public_key) : "",
              preSharedKey: singlePeer?.pre_shared_key ? String(singlePeer.pre_shared_key) : "",
              allowedIps: listStr(singlePeer?.allowed_ips),
              persistentKeepalive:
                singlePeer?.persistent_keepalive_interval !== undefined
                  ? String(singlePeer.persistent_keepalive_interval)
                  : "",
              jc: intVal(ep.jc, ""),
              jmin: intVal(ep.jmin, ""),
              jmax: intVal(ep.jmax, ""),
              s1: intVal(ep.s1, ""),
              s2: intVal(ep.s2, ""),
              s3: intVal(ep.s3, ""),
              s4: intVal(ep.s4, ""),
              h1: ep.h1 !== undefined ? String(ep.h1) : "",
              h2: ep.h2 !== undefined ? String(ep.h2) : "",
              h3: ep.h3 !== undefined ? String(ep.h3) : "",
              h4: ep.h4 !== undefined ? String(ep.h4) : "",
              i1: ep.i1 ? String(ep.i1) : "",
              i2: ep.i2 ? String(ep.i2) : "",
              i3: ep.i3 ? String(ep.i3) : "",
              i4: ep.i4 ? String(ep.i4) : "",
              i5: ep.i5 ? String(ep.i5) : "",
              awgId: ep.id ? String(ep.id) : "",
              awgIp: ep.ip ? String(ep.ip) : "",
              awgIb: ep.ib ? String(ep.ib) : "",
              headerProtectionKey: ep.header_protection_key ? String(ep.header_protection_key) : "",
              contentPaddingAddition:
                ep.content_padding_addition !== undefined ? String(ep.content_padding_addition) : "",
              rekeyAfterTime: ep.rekey_after_time !== undefined ? String(ep.rekey_after_time) : "",
              rekeyTimeout: ep.rekey_timeout !== undefined ? String(ep.rekey_timeout) : "",
              rejectAfterTime:
                ep.reject_after_time !== undefined ? String(ep.reject_after_time) : "",
              keepaliveTimeout:
                ep.keepalive_timeout !== undefined ? String(ep.keepalive_timeout) : "",
              maxHandshakeAttempts:
                ep.max_handshake_attempts !== undefined ? String(ep.max_handshake_attempts) : "",
              randomTrailers: boolVal(ep.random_trailers, false),
              disableCookies: boolVal(ep.disable_cookies, false),
              ...extractSingboxDialerFields(ep, tagAlias, { basicOnly: true }),
              values: Object.keys(rest).length ? JSON.stringify(rest, null, 2) : "",
              nativeTag: ep.tag,
            },
            matched,
          );
        }
        return groupMatcher.track(
          {
            id: existing?.id || uid(),
            name: String(ep.tag || ep.type || tx("自定义端点", "Custom Endpoint")),
            type: "custom",
            includeSubscriptions: [],
            filter: "",
            excludeFilter: "",
            members: [],
            values: JSON.stringify(ep, null, 2),
            nativeTag: ep.tag,
          },
          matched,
        );
      });
    if (c.nativeBase?.endpoints) {
      delete c.nativeBase.endpoints;
      if (!Object.keys(c.nativeBase).length) delete c.nativeBase;
    }
    c.groups = groupMatcher.preserveDisabled(
      preserveOmittedGroups(prev, [...mapped, ...managedEndpoints], opts.baselineGroupNames, c),
    );
    return;
  }

  if (section === "rules" && parsed.route && typeof parsed.route === "object") {
    const route = parsed.route;
    if (route.final) c.final = tagAlias(String(route.final));
    rt.autoDetectInterface = route.auto_detect_interface !== false;
    rt.findProcess = boolVal(route.find_process, false);
    rt.overrideAndroidVpn = boolVal(route.override_android_vpn, false);
    rt.defaultDomainResolver = preserveDomainResolver(route.default_domain_resolver);
    rt.defaultNetworkStrategy = route.default_network_strategy
      ? String(route.default_network_strategy)
      : "";
    rt.defaultInterface = route.default_interface ? String(route.default_interface) : "";


    const existingSources = new Map();
    for (const src of c.ruleSources || []) {
      if (src?.tag && src?.url) existingSources.set(src.tag, src);
    }
    for (const rs of c.nativeBase?.route?.rule_set || []) {
      if (rs && typeof rs === "object" && rs.tag && rs.type === "remote" && rs.url && !existingSources.has(rs.tag)) {
        existingSources.set(rs.tag, buildRuleSetSource(rs));
      }
    }
    for (const rule of c.rules || []) {
      for (const src of rule.sources || []) {
        if (src?.tag && src?.url && !existingSources.has(src.tag)) existingSources.set(src.tag, src);
      }
    }

    const unmanagedRoute = {};
    for (const [k, v] of Object.entries(route)) {
      if (!MANAGED_ROUTE_KEY_SET.has(k)) unmanagedRoute[k] = structuredClone(v);
    }

    const ruleSetSources = new Map(existingSources);
    const parsedRemoteRuleSets = [];
    if (Array.isArray(route.rule_set)) {
      unmanagedRoute.rule_set = structuredClone(route.rule_set);
      ruleSetSources.clear();
      for (const rs of route.rule_set) {
        if (rs && typeof rs === "object" && rs.tag && rs.type === "remote" && rs.url) {
          const built = buildRuleSetSource(rs, existingSources.get(rs.tag));
          ruleSetSources.set(rs.tag, built);
          parsedRemoteRuleSets.push(
            buildRuleSetSource(rs, existingSources.get(rs.tag), {
              includeRuleSourceMeta: true,
            }),
          );
        }
      }
      const detourFromRuleSet = route.rule_set.find(
        (rs) =>
          rs &&
          typeof rs === "object" &&
          rs.http_client &&
          typeof rs.http_client === "object" &&
          !Array.isArray(rs.http_client) &&
          typeof rs.http_client.detour === "string" &&
          rs.http_client.detour.trim(),
      )?.http_client?.detour;
      const hasStringHttpClient = route.rule_set.some(
        (rs) => rs && typeof rs === "object" && typeof rs.http_client === "string" && rs.http_client.trim(),
      );
      if (detourFromRuleSet) {
        c.ruleDownload = tagAlias(detourFromRuleSet.trim());
      } else if (hasStringHttpClient) {
        c.ruleDownload = "";
      } else if (route.default_http_client) {
        const httpClients = Array.isArray(parsed.http_clients)
          ? parsed.http_clients
          : Array.isArray(c.nativeBase?.http_clients)
            ? c.nativeBase.http_clients
            : [];
        const matchedClient = httpClients.find(
          (hc) => hc && typeof hc === "object" && hc.tag === route.default_http_client,
        );
        if (typeof matchedClient?.detour === "string" && matchedClient.detour.trim()) {
          c.ruleDownload = tagAlias(matchedClient.detour.trim());
        }
      }
    }

    if (Object.keys(unmanagedRoute).length) {
      c.nativeBase = { ...(c.nativeBase || {}), route: unmanagedRoute };
    } else if (c.nativeBase?.route) {
      delete c.nativeBase.route;
    }

    if (Array.isArray(route.rules)) {
      const ruleMatcher = createEntryMatcher(c, "rules", c.rules || []);
      const takeExisting = (predicate) => ruleMatcher.take(predicate);

      const nextRules = [];
      for (const rule of route.rules) {
        if (!rule || typeof rule !== "object" || Array.isArray(rule)) continue;

        const explicitAction = typeof rule.action === "string" ? rule.action.trim() : "";
        const validAction = !explicitAction || SINGBOX_ROUTE_ACTION_SET.has(explicitAction);
        const effectiveAction = explicitAction || "route";
        const allowedActionKeys = validAction
          ? SINGBOX_ROUTE_ACTION_MANAGED_KEYS[effectiveAction] || null
          : null;
        const hasOutbound = typeof rule.outbound === "string" && rule.outbound.trim().length > 0;
        const nonActionKeys = allowedActionKeys
          ? Object.keys(rule).filter((k) => rule[k] !== undefined && !allowedActionKeys.has(k))
          : [];

        let type = "custom";
        let values = "";
        let ruleSources = [];
        let clashMode = "";

        if (allowedActionKeys && rule.type !== "logical" && (effectiveAction !== "route" || hasOutbound)) {
          if (nonActionKeys.length === 0) {
            if (explicitAction) type = "all";
          } else if (nonActionKeys.every((k) => k === "port" || k === "port_range")) {
            const singlePorts = rule.port !== undefined ? [rule.port].flat().map(String) : [];
            const rangePorts = rule.port_range !== undefined ? [rule.port_range].flat().map(formatSyncedPortRange) : [];
            values = [...singlePorts, ...rangePorts].filter(Boolean).join("\n");
            if (values) type = "port";
          } else if (nonActionKeys.length === 1) {
            const key = nonActionKeys[0];
            if (key === "rule_set") {
              const tags = [rule.rule_set].flat().filter(Boolean).map(String);
              if (tags.length && tags.every((tag) => ruleSetSources.has(tag))) {
                type = "ruleset";
                ruleSources = tags.map((tag) => ruleSetSources.get(tag));
                values = tags.join("\n");
              }
            } else if (key === "clash_mode") {
              if (typeof rule.clash_mode === "string" && rule.clash_mode.trim()) {
                type = "clash_mode";
                values = rule.clash_mode.trim();
              }
            } else if (SINGBOX_ROUTE_MATCH_KEY_SET.has(key)) {
              values = listStr(rule[key]).trim();
              if (values) type = key;
            }
          } else if (
            nonActionKeys.length === 2 &&
            nonActionKeys.includes("rule_set") &&
            nonActionKeys.includes("clash_mode") &&
            typeof rule.clash_mode === "string" &&
            rule.clash_mode.trim()
          ) {
            const tags = [rule.rule_set].flat().filter(Boolean).map(String);
            if (tags.length && tags.every((tag) => ruleSetSources.has(tag))) {
              type = "ruleset";
              ruleSources = tags.map((tag) => ruleSetSources.get(tag));
              values = tags.join("\n");
              clashMode = rule.clash_mode.trim();
            }
          }
        }

        if (type === "custom") {
          const serialized = JSON.stringify(rule, null, 2);
          const matchedEntry = takeExisting((r) => matchesCustomJsonRule(r, rule, serialized));
          const matched = matchedEntry?.item;
          nextRules.push(
            ruleMatcher.track(
              {
                ...newRule(),
                id: matched?.id || uid(),
                name: matched?.name || "",
                type: "custom",
                values: serialized,
                policy: rule.outbound ? tagAlias(String(rule.outbound)) : matched?.policy || "DIRECT",
              },
              matchedEntry,
            ),
          );
          continue;
        }

        const policy =
          effectiveAction === "reject"
            ? "REJECT"
            : rule.outbound
              ? tagAlias(String(rule.outbound))
              : effectiveAction === "route"
                ? c.final || "DIRECT"
                : "";

        const matchedEntry = takeExisting((r) => {
          if (r.type !== type) return false;
          if (type === "ruleset") {
            const prevTags = (r.sources || []).map((s) => s.tag).join(",");
            const nextTags = ruleSources.map((s) => s.tag).join(",");
            return prevTags === nextTags;
          }
          if (type === "all") return (r.action || "") === explicitAction;
          return r.values === values;
        });
        const matched = matchedEntry?.item;

        const defaultName =
          type === "ruleset"
            ? ruleSources.map((s) => s.tag).join(" / ")
            : type === "all"
              ? ""
              : values
                ? values.split("\n").join(" / ")
                : explicitAction || "";

        nextRules.push(
          ruleMatcher.track(
            {
              ...newRule(),
              id: matched?.id || uid(),
              name: matched?.name ?? defaultName,
              type,
              values: type === "all" ? "" : values,
              sources: ruleSources,
              action: explicitAction,
              policy,
              ...(rule.method ? { rejectMethod: String(rule.method) } : {}),
              ...(boolVal(rule.no_drop, false) ? { noDrop: true } : {}),
              ...(rule.sniffer !== undefined ? { sniffer: listStr(rule.sniffer) } : {}),
              ...(rule.timeout ? { actionTimeout: String(rule.timeout) } : {}),
              ...(rule.server ? { resolveServer: String(rule.server) } : {}),
              ...(rule.strategy ? { resolveStrategy: String(rule.strategy) } : {}),
              ...(rule.override_address ? { overrideAddress: String(rule.override_address) } : {}),
              ...(rule.override_port !== undefined ? { overridePort: intVal(rule.override_port, "") } : {}),
              ...(rule.network_strategy ? { networkStrategy: String(rule.network_strategy) } : {}),
              ...(rule.fallback_delay ? { fallbackDelay: String(rule.fallback_delay) } : {}),
              ...(rule.udp_timeout ? { udpTimeout: String(rule.udp_timeout) } : {}),
              ...(clashMode ? { nativeRule: { clash_mode: clashMode } } : {}),
            },
            matchedEntry,
          ),
        );
      }

      c.rules = ruleMatcher.preserveDisabled(nextRules);
      delete c.nativeRouteAnchors;
    }

    if (Array.isArray(route.rule_set) && Array.isArray(c.ruleSources)) {
      const sourceMatcher = createEntryMatcher(c, "ruleSources", c.ruleSources || []);
      const nextRuleSources = parsedRemoteRuleSets.map((built) => {
        const matched = sourceMatcher.take((s) => s.tag === built.tag);
        return sourceMatcher.track(
          {
            ...built,
            id: matched?.item?.id || built.id || built.tag || uid(),
          },
          matched,
        );
      });
      c.ruleSources = sourceMatcher.preserveDisabled(nextRuleSources);
    }
  }
}
