import { getLocale, tx } from "../i18n.js";
import {
  lines,
  splitLines,
  fileTag,
  isEntryEnabled,
} from "../model.js";
import {
  FORBIDDEN_KEYS,
  SINGBOX_DIALER_JSON_KEYS,
  SINGBOX_ENDPOINT_TYPES,
  SINGBOX_HYSTERIA2_OUTBOUND_KEYS,
  SINGBOX_LX_CHAIN_KEYS,
  SINGBOX_LX_DNS_GROUP_KEYS,
  SINGBOX_LX_IMPAIR_KEYS,
  SINGBOX_LX_MASQUE_KEYS,
  SINGBOX_LX_TRUSTTUNNEL_INBOUND_KEYS,
  SINGBOX_LX_TRUSTTUNNEL_KEYS,
  SINGBOX_LX_URLTEST_KEYS,
  SINGBOX_LX_WIREGUARD_KEYS,
  SINGBOX_MANAGED_DNS_RULE_ACTION_KEYS as MANAGED_DNS_RULE_ACTION_KEYS,
  SINGBOX_MANAGED_DNS_RULE_MATCH_KEYS as MANAGED_DNS_RULE_MATCH_KEYS,
  SINGBOX_MANAGED_DNS_SERVER_KEYS as MANAGED_DNS_SERVER_KEYS,
  SINGBOX_MANAGED_EXPERIMENTAL_KEYS as MANAGED_EXPERIMENTAL_KEYS,
  SINGBOX_MANAGED_INBOUND_KEYS as MANAGED_INBOUND_KEYS,
  SINGBOX_MANAGED_OUTBOUND_KEYS as MANAGED_OUTBOUND_KEYS,
  SINGBOX_MANAGED_ROUTE_KEYS as MANAGED_ROUTE_KEYS,
  SINGBOX_MANAGED_ROUTE_RULE_ACTION_KEYS as MANAGED_ROUTE_RULE_ACTION_KEYS,
  SINGBOX_MANAGED_ROUTE_RULE_MATCH_KEYS as MANAGED_ROUTE_RULE_MATCH_KEYS,
  SINGBOX_REMOVED_OUTBOUND_TYPES,
  SINGBOX_SERVERLESS_DIALER_DNS_TYPES,
  SINGBOX_SERVERLESS_DNS_TYPES,
  SINGBOX_SERVERLESS_OUTBOUND_TYPES,
  addArrayComment,
  addExtensionComment,
  applySingboxDialerFields,
  customRules,
  deepMerge,
  formatDuration,
  formatSingboxDomainResolver,
  isSingboxEndpointNode,
  members,
  normalizeSingboxInboundNetwork,
  omitKeys,
  normalizeSingboxPortRange,
  optInt,
  parseHostsMap,
  parseJsonc,
  sectionError,
  shiftArrayComments,
  sources,
  triBool,
} from "./shared.js";

const MANAGED_TOP_KEYS = [
  "log",
  "dns",
  "ntp",
  "certificate",
  "inbounds",
  "outbounds",
  "endpoints",
  "route",
  "experimental",
];

const MANAGED_LX_TOP_KEYS = [...MANAGED_TOP_KEYS, "lx"];

const SINGBOX_OUTBOUND_USER_TYPES = new Set(["socks", "http", "naive", "ssh", "trusttunnel"]);
const SINGBOX_OUTBOUND_PASSWORD_TYPES = new Set([
  "socks",
  "http",
  "naive",
  "ssh",
  "shadowsocks",
  "trojan",
  "hysteria2",
  "tuic",
  "anytls",
  "shadowtls",
  "trusttunnel",
]);
const SINGBOX_OUTBOUND_UUID_TYPES = new Set(["vmess", "vless", "tuic"]);
const SINGBOX_OUTBOUND_METHOD_TYPES = new Set(["shadowsocks"]);
const SINGBOX_OUTBOUND_NETWORK_TYPES = new Set([
  "socks",
  "shadowsocks",
  "vmess",
  "trojan",
  "vless",
  "hysteria",
  "hysteria2",
  "tuic",
  "trusttunnel",
]);

function parseIntOrRange(val) {
  if (typeof val === "number" && Number.isInteger(val)) return val;
  const s = String(val ?? "").trim();
  if (!s) return undefined;
  return /^\d+$/.test(s) ? Number(s) : s;
}

function parseDetourTypeMap(text) {
  const out = {};
  for (const raw of String(text || "").split(/\r?\n/)) {
    const item = raw.trim();
    if (!item || /^[#;]/.test(item)) continue;
    const m = /^([^=:\s]+)\s*[:=]\s*(never|clean|suspect)$/i.exec(item);
    if (!m) continue;
    const key = m[1].trim();
    if (!key || FORBIDDEN_KEYS.has(key)) continue;
    out[key] = m[2].toLowerCase();
  }
  return Object.keys(out).length ? out : null;
}

function buildSingboxLxBlock(lx, outboundRef, baseLx = null) {
  const extras =
    baseLx && typeof baseLx === "object" && !Array.isArray(baseLx)
      ? omitKeys(baseLx, ["wg", "masque", "trusttunnel", "detour", "sniff_guard"])
      : {};
  const out = { ...extras };
  if (lx && typeof lx === "object") {
    const wg = {};
    if (lx.wgIdleEnabled) {
      const idle = {};
      if (String(lx.wgIdleSuspend || "").trim()) idle.suspend = String(lx.wgIdleSuspend).trim();
      if (String(lx.wgIdleSuspendReachable || "").trim())
        idle.suspend_reachable = String(lx.wgIdleSuspendReachable).trim();
      if (String(lx.wgIdleTeardown || "").trim()) idle.teardown = String(lx.wgIdleTeardown).trim();
      if (lx.wgIdleLazyBuild) idle.lazy_build = true;
      const bMax = optInt(lx.wgIdleBuildMax);
      if (bMax !== undefined && bMax > 0) idle.build_max = bMax;
      if (String(lx.wgIdleBuildOverflow || "").trim())
        idle.build_overflow = String(lx.wgIdleBuildOverflow).trim();
      if (Object.keys(idle).length) wg.idle = idle;
    }
    const buffers = {};
    const rdc = optInt(lx.wgReadDatagramCount);
    if (rdc !== undefined && rdc > 0) buffers.read_datagram_count = rdc;
    if (lx.wgSendByMtu === false) buffers.send_by_mtu = false;
    if (Object.keys(buffers).length) wg.buffers = buffers;
    if (lx.wgConnectedSocket) wg.connected_socket = true;
    if (Object.keys(wg).length) out.wg = wg;

    if (String(lx.masqueIdleTimeout || "").trim()) {
      out.masque = { idle_timeout: String(lx.masqueIdleTimeout).trim() };
    }
    if (String(lx.trusttunnelIdleTimeout || "").trim()) {
      out.trusttunnel = { idle_timeout: String(lx.trusttunnelIdleTimeout).trim() };
    }

    if (lx.detourMode === "disabled") {
      out.detour = false;
    } else if (lx.detourMode === "custom") {
      const detour = {};
      if (String(lx.detourMtuAlign || "").trim()) detour.mtu_align = String(lx.detourMtuAlign).trim();
      if (lx.detourStripMode === "disabled") {
        detour.strip = false;
      } else if (lx.detourStripMode === "custom") {
        const tlsFilters = {};
        for (const [field, key] of [
          ["detourStripTlsFragment", "fragment"],
          ["detourStripTlsSpoof", "spoof"],
          ["detourStripTlsKernel", "kernel"],
          ["detourStripTlsEngine", "engine"],
        ]) {
          const val = triBool(lx[field]);
          if (val !== undefined) tlsFilters[key] = val;
        }
        if (Object.keys(tlsFilters).length) {
          detour.strip = { filters: { tls: tlsFilters } };
        }
      }
      const except = lines(lx.detourExceptOutbounds).map(outboundRef);
      if (except.length) detour.except_outbounds = except;
      if (Object.keys(detour).length) out.detour = detour;
    }

    if (lx.sniffGuardEnabled) {
      const sg = {};
      const nodes = {};
      const sniMis = triBool(lx.sniffGuardSniMismatch);
      if (sniMis !== undefined) nodes.sni_mismatch = sniMis;
      const rawTypes = String(lx.sniffGuardOutboundTypes || "").trim();
      if (rawTypes) {
        if (rawTypes.toLowerCase() === "false" || rawTypes.toLowerCase() === "none") {
          nodes.outbound_type = false;
        } else {
          const list = lines(rawTypes);
          if (list.length) nodes.outbound_type = list;
        }
      }
      if (Object.keys(nodes).length) sg.nodes = nodes;
      const dtMap = parseDetourTypeMap(lx.sniffGuardDetourType);
      if (dtMap) sg.detour_type = dtMap;
      if (lx.sniffGuardOverride) sg.override = true;
      const tls = {};
      if (String(lx.sniffGuardTlsMethod || "").trim()) tls.method = String(lx.sniffGuardTlsMethod).trim();
      if (String(lx.sniffGuardTlsDelay || "").trim()) tls.delay = String(lx.sniffGuardTlsDelay).trim();
      if (lx.sniffGuardTlsPersist) tls.persist = true;
      if (Object.keys(tls).length) sg.tls = tls;
      const quic = {};
      if (String(lx.sniffGuardQuicMethod || "").trim()) quic.method = String(lx.sniffGuardQuicMethod).trim();
      if (String(lx.sniffGuardQuicDelay || "").trim()) quic.delay = String(lx.sniffGuardQuicDelay).trim();
      if (lx.sniffGuardQuicPersist) quic.persist = true;
      if (Object.keys(quic).length) sg.quic = quic;
      if (Object.keys(sg).length) out.sniff_guard = sg;
    }
  }
  return Object.keys(out).length ? out : undefined;
}

function applySingboxPortMatch(o, values) {
  const ports = [];
  const ranges = [];
  for (const raw of values) {
    const v = String(raw || "").trim();
    if (/^\d+$/.test(v)) {
      ports.push(Number(v));
    } else {
      const closed = /^(\d+)\s*[:\-]\s*(\d+)$/.exec(v);
      if (closed) {
        ranges.push(closed[1] + ":" + closed[2]);
      } else {
        const openStart = /^(\d+)\s*:$/.exec(v);
        const openEnd = /^:\s*(\d+)$/.exec(v);
        if (openStart) ranges.push(openStart[1] + ":");
        else if (openEnd) ranges.push(":" + openEnd[1]);
      }
    }
  }
  if (ports.length) o.port = ports;
  if (ranges.length) o.port_range = ranges;
}


function buildSingboxDnsServer(s, { outboundRef, dnsRef, isLx = false }) {
  const nativeType = s.native?.type || s.nativeType;
  const managedKeys =
    isLx && s.type === "group"
      ? [...MANAGED_DNS_SERVER_KEYS, ...SINGBOX_LX_DNS_GROUP_KEYS]
      : MANAGED_DNS_SERVER_KEYS;
  const extras =
    s.native && (!nativeType || nativeType === s.type)
      ? omitKeys(s.native, managedKeys)
      : {};
  const o = { ...extras, type: s.type, tag: s.tag };
  const resolvedDr = formatSingboxDomainResolver(s.resolver, dnsRef);
  if (isLx && s.type === "group") {
    const memberServers = (
      Array.isArray(s.groupServers) ? s.groupServers : lines(s.groupServers)
    )
      .map((tag) => dnsRef(String(tag || "").trim()))
      .filter(Boolean);
    o.servers = memberServers;
    if (String(s.groupMode || "").trim()) o.mode = String(s.groupMode).trim();
    if (String(s.errorTtl || "").trim()) o.error_ttl = String(s.errorTtl).trim();
    if (String(s.winTtl || "").trim()) o.win_ttl = String(s.winTtl).trim();
    const hostServers = (
      Array.isArray(s.groupHosts) ? s.groupHosts : lines(s.groupHosts)
    )
      .map((tag) => dnsRef(String(tag || "").trim()))
      .filter(Boolean);
    if (hostServers.length) o.hosts = hostServers;
    return o;
  }
  if (s.type === "fakeip") {
    if (s.inet4) o.inet4_range = s.inet4;
    if (s.inet6) o.inet6_range = s.inet6;
    return o;
  }
  if (s.type === "hosts") {
    const mapped = parseHostsMap(s.predefined);
    if (mapped) o.predefined = mapped;
    const paths = lines(s.hostsPath);
    if (paths.length) o.path = paths.length > 1 ? paths : paths[0];
    return o;
  }
  if (s.type === "dhcp" || s.type === "mdns") {
    if (s.interfaceName) o.interface = s.interfaceName;
    if (s.detour) o.detour = outboundRef(s.detour);
    if (resolvedDr !== undefined) o.domain_resolver = resolvedDr;
    return o;
  }
  if (SINGBOX_SERVERLESS_DNS_TYPES.has(s.type)) {
    if (SINGBOX_SERVERLESS_DIALER_DNS_TYPES.has(s.type)) {
      if (s.detour) o.detour = outboundRef(s.detour);
      if (resolvedDr !== undefined) o.domain_resolver = resolvedDr;
    }
    return o;
  }
  o.server = s.server;
  if (s.port) o.server_port = +s.port;
  if (["https", "h3"].includes(s.type)) o.path = s.path || "/dns-query";
  if (s.detour) o.detour = outboundRef(s.detour);
  if (resolvedDr !== undefined) o.domain_resolver = resolvedDr;
  return o;
}

function buildSingboxDnsRule(r, { d, dnsRef, locale = getLocale() }) {
  if (r.type === "custom") return customRules(r, "singbox", locale);
  const prevServer = r.nativeRule?.server;
  const o = omitKeys(
    r.nativeRule,
    r.type === "native"
      ? MANAGED_DNS_RULE_ACTION_KEYS
      : [...MANAGED_DNS_RULE_MATCH_KEYS, ...MANAGED_DNS_RULE_ACTION_KEYS],
  );
  if (r.type !== "native") {
    const values = r.type === "domain_regex" ? splitLines(r.values) : lines(r.values);
    if (r.type === "clash_mode") o.clash_mode = values[0];
    else if (r.type === "port") applySingboxPortMatch(o, values);
    else o[r.type] = values;
    if (r.type === "rule_set" && typeof r.nativeRule?.clash_mode === "string") {
      const mode = r.nativeRule.clash_mode.trim();
      if (mode) o.clash_mode = mode;
    }
  }
  const explicitAction = String(r.action || "").trim();
  const effectiveAction = explicitAction || "route";
  if (explicitAction) o.action = explicitAction;
  if (effectiveAction === "route" || effectiveAction === "evaluate") {
    o.server = dnsRef(r.server || prevServer || d.final);
  } else if (effectiveAction === "reject") {
    if (r.rejectMethod && r.rejectMethod !== "default")
      o.method = r.rejectMethod;
    if (r.noDrop) o.no_drop = true;
  } else if (effectiveAction === "predefined") {
    if (r.rcode) o.rcode = r.rcode;
    const ans = lines(r.answer);
    if (ans.length) o.answer = ans;
  }
  if (["route", "evaluate", "route-options"].includes(effectiveAction)) {
    if (r.disableCache) o.disable_cache = true;
    if (r.disableOptimisticCache) o.disable_optimistic_cache = true;
    if (optInt(r.rewriteTtl) !== undefined) o.rewrite_ttl = optInt(r.rewriteTtl);
    if (r.clientSubnet) o.client_subnet = r.clientSubnet;
  }
  return [o];
}

function buildSingboxRouteRule(r, { c, outboundRef, dnsRef, locale = getLocale() }) {
  if (r.type === "custom") return customRules(r, "singbox", locale);
  const o = omitKeys(
    r.nativeRule,
    r.type === "native"
      ? MANAGED_ROUTE_RULE_ACTION_KEYS
      : [...MANAGED_ROUTE_RULE_MATCH_KEYS, ...MANAGED_ROUTE_RULE_ACTION_KEYS],
  );
  if (r.type !== "native") {
    if (r.type === "ruleset") {
      o.rule_set = (r.sources || []).map(fileTag);
      if (typeof r.nativeRule?.clash_mode === "string") {
        const mode = r.nativeRule.clash_mode.trim();
        if (mode) o.clash_mode = mode;
      }
    } else if (r.type === "clash_mode") o.clash_mode = lines(r.values)[0];
    else if (r.type === "port") applySingboxPortMatch(o, lines(r.values));
    else if (r.type !== "all")
      o[r.type] = r.type === "domain_regex" ? splitLines(r.values) : lines(r.values);
  }
  const explicitAction = String(r.action || "").trim();
  const effectiveAction =
    explicitAction ||
    (r.policy === "REJECT"
      ? "reject"
      : r.action !== "" && r.nativeRule?.action
        ? String(r.nativeRule.action)
        : "route");
  if (explicitAction) {
    o.action = explicitAction;
  } else if (effectiveAction !== "route") {
    o.action = effectiveAction;
  }
  if (effectiveAction === "route") {
    o.outbound = outboundRef(r.policy || c.final || "DIRECT");
  } else if (effectiveAction === "bypass") {
    if (r.policy && r.policy !== "REJECT") o.outbound = outboundRef(r.policy);
  } else if (effectiveAction === "reject") {
    if (r.rejectMethod && r.rejectMethod !== "default")
      o.method = r.rejectMethod;
    if (r.noDrop) o.no_drop = true;
  } else if (effectiveAction === "sniff") {
    const sniffers = lines(r.sniffer);
    if (sniffers.length)
      o.sniffer = sniffers.length === 1 ? sniffers[0] : sniffers;
    if (r.actionTimeout) o.timeout = r.actionTimeout;
  } else if (effectiveAction === "resolve") {
    if (r.resolveServer) o.server = dnsRef(r.resolveServer);
    if (r.resolveStrategy) o.strategy = r.resolveStrategy;
  } else if (effectiveAction === "route-options") {
    if (r.overrideAddress) o.override_address = String(r.overrideAddress).trim();
    if (optInt(r.overridePort) !== undefined) o.override_port = optInt(r.overridePort);
    if (r.networkStrategy) o.network_strategy = String(r.networkStrategy).trim();
    if (r.fallbackDelay) o.fallback_delay = String(r.fallbackDelay).trim();
    if (r.udpTimeout) o.udp_timeout = String(r.udpTimeout).trim();
  }
  return [o];
}

function buildSingboxOutbound(g, baseObj = {}, { c, outboundRef, dnsRef, locale = getLocale(), isLx = false }) {
  if (g.type === "custom") {
    const parsed = parseJsonc(String(g.values || "").trim(), locale);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw sectionError(
        "groups",
        tx("自定义出站须为 JSON 对象", "Custom outbound must be a JSON object", locale),
      );
    }
    const out = { ...parsed };
    if (!out.tag && String(g.name || "").trim()) {
      out.tag = String(g.name).trim();
    }
    return out;
  }

  if (g.type === "select" || g.type === "url-test") {
    const baseType = baseObj?.type || g.nativeType;
    const managedKeys =
      isLx && g.type === "url-test"
        ? [...MANAGED_OUTBOUND_KEYS, ...SINGBOX_LX_URLTEST_KEYS]
        : MANAGED_OUTBOUND_KEYS;
    const extras =
      !baseType || baseType === "selector" || baseType === "urltest"
        ? omitKeys(baseObj, managedKeys)
        : {};
    const obj = {
      ...extras,
      type: g.type === "select" ? "selector" : "urltest",
      tag: g.name,
      outbounds: members(g, c, locale)
        .filter((m) => m !== "REJECT")
        .map(outboundRef),
    };
    if (g.type === "select") {
      if (g.defaultMember) obj.default = outboundRef(g.defaultMember);
    } else {
      obj.url = g.url || "https://www.gstatic.com/generate_204";
      obj.interval = formatDuration(g.interval, "300s");
      const mode = isLx ? String(g.urltestMode || "").trim() : "";
      if (mode && mode !== "fastest") {
        obj.mode = mode;
      }
      if (!mode || mode === "fastest") {
        if (isLx && (g.toleranceHold === true || g.tolerance === false)) {
          obj.tolerance = false;
        } else if (optInt(g.tolerance) !== undefined) {
          obj.tolerance = optInt(g.tolerance);
        }
      }
      if (mode === "balancer") {
        const bal = {};
        const pool = optInt(g.balancerPool);
        if (pool !== undefined && pool > 0) bal.pool = pool;
        const pt = optInt(g.balancerPoolTolerance);
        if (pt !== undefined && pt >= 0) bal.pool_tolerance = pt;
        if (g.balancerStickyDisabled) {
          bal.sticky_hash = ["none"];
        } else {
          const sh = (
            Array.isArray(g.balancerStickyHash) ? g.balancerStickyHash : lines(g.balancerStickyHash)
          )
            .map((x) => String(x || "").trim())
            .filter(Boolean);
          if (sh.length) bal.sticky_hash = sh;
        }
        if (Object.keys(bal).length) obj.balancer = bal;
      }
      if (g.idleTimeout) obj.idle_timeout = String(g.idleTimeout).trim();
    }
    if (g.interruptExistConnections) obj.interrupt_exist_connections = true;
    return obj;
  }

  if (isLx && g.type === "chain") {
    const baseType = baseObj?.type || g.nativeType;
    const extras =
      !baseType || baseType === "chain" ? omitKeys(baseObj, SINGBOX_LX_CHAIN_KEYS) : {};
    const obj = {
      ...extras,
      type: "chain",
      tag: g.name,
      outbounds: (g.members || []).filter((m) => m !== "REJECT").map(outboundRef),
    };
    if (g.interruptExistConnections) obj.interrupt_exist_connections = true;
    if (String(g.rewrite || "").trim()) {
      const parsed = parseJsonc(String(g.rewrite).trim(), locale);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw sectionError(
          "groups",
          tx(
            "代理链 " + g.name + " 的 rewrite 须为 JSON 对象",
            'Chain "' + g.name + '" rewrite must be a JSON object',
            locale,
          ),
        );
      }
      obj.rewrite = parsed;
    }
    return obj;
  }

  if (isLx && g.type === "wireguard") {
    const baseType = baseObj?.type || g.nativeType;
    const managedWgKeys = [
      ...MANAGED_OUTBOUND_KEYS,
      ...SINGBOX_DIALER_JSON_KEYS,
      ...SINGBOX_LX_WIREGUARD_KEYS,
    ];
    const extras =
      (!baseType || baseType === "wireguard") &&
      (Boolean(g.nativeObject) || g.values === undefined)
        ? omitKeys(baseObj, managedWgKeys)
        : {};
    let obj = { ...extras, type: "wireguard", tag: g.name };
    if (g.wgSystem) obj.system = true;
    const mtu = optInt(g.mtu);
    if (mtu !== undefined && mtu > 0) obj.mtu = mtu;
    const addrs = lines(g.address);
    if (addrs.length) obj.address = addrs;
    if (String(g.privateKey || "").trim()) obj.private_key = String(g.privateKey).trim();
    for (const [field, key] of [
      ["jc", "jc"],
      ["jmin", "jmin"],
      ["jmax", "jmax"],
      ["s1", "s1"],
      ["s2", "s2"],
      ["s3", "s3"],
      ["s4", "s4"],
    ]) {
      const n = optInt(g[field]);
      if (n !== undefined && n > 0) obj[key] = n;
    }
    for (const [field, key] of [
      ["h1", "h1"],
      ["h2", "h2"],
      ["h3", "h3"],
      ["h4", "h4"],
      ["contentPaddingAddition", "content_padding_addition"],
      ["rekeyAfterTime", "rekey_after_time"],
      ["rekeyTimeout", "rekey_timeout"],
      ["rejectAfterTime", "reject_after_time"],
      ["keepaliveTimeout", "keepalive_timeout"],
      ["maxHandshakeAttempts", "max_handshake_attempts"],
    ]) {
      const val = parseIntOrRange(g[field]);
      if (val !== undefined) obj[key] = val;
    }
    for (const [field, key] of [
      ["i1", "i1"],
      ["i2", "i2"],
      ["i3", "i3"],
      ["i4", "i4"],
      ["i5", "i5"],
      ["awgId", "id"],
      ["awgIp", "ip"],
      ["awgIb", "ib"],
      ["headerProtectionKey", "header_protection_key"],
    ]) {
      if (String(g[field] || "").trim()) obj[key] = String(g[field]).trim();
    }
    if (g.randomTrailers) obj.random_trailers = true;
    if (g.disableCookies) obj.disable_cookies = true;
    const peer = {};
    if (String(g.server || "").trim()) peer.address = String(g.server).trim();
    const sp = optInt(g.serverPort ?? g.server_port ?? g.port);
    if (sp !== undefined) peer.port = sp;
    if (String(g.publicKey || "").trim()) peer.public_key = String(g.publicKey).trim();
    if (String(g.preSharedKey || "").trim()) peer.pre_shared_key = String(g.preSharedKey).trim();
    const allowedIps = lines(g.allowedIps);
    if (allowedIps.length) peer.allowed_ips = allowedIps;
    const keepalive = parseIntOrRange(g.persistentKeepalive);
    if (keepalive !== undefined) peer.persistent_keepalive_interval = keepalive;
    if (Object.keys(peer).length) obj.peers = [peer];
    applySingboxDialerFields(obj, g, { outboundRef, dnsRef, basicOnly: true });
    if (String(g.values || "").trim()) {
      const extra = parseJsonc(String(g.values).trim(), locale);
      if (!extra || typeof extra !== "object" || Array.isArray(extra)) {
        throw sectionError(
          "groups",
          tx(
            "出站 " + g.name + " 的额外 JSON 须为对象",
            'Extra JSON for outbound "' + g.name + '" must be an object',
            locale,
          ),
        );
      }
      obj = deepMerge(obj, extra, locale);
    }
    return obj;
  }

  if (g.type === "direct") {
    const baseType = baseObj?.type || g.nativeType;
    const extras =
      !baseType || baseType === "direct" ? omitKeys(baseObj, MANAGED_OUTBOUND_KEYS) : {};
    const obj = { ...extras, type: "direct", tag: g.name };
    applySingboxDialerFields(obj, g, { outboundRef, dnsRef });
    return obj;
  }

  const managedProtoKeys =
    g.type === "ssh"
      ? [...MANAGED_OUTBOUND_KEYS, "user"]
      : g.type === "hysteria2"
        ? [...MANAGED_OUTBOUND_KEYS, ...SINGBOX_HYSTERIA2_OUTBOUND_KEYS]
        : isLx && g.type === "masque"
          ? [...MANAGED_OUTBOUND_KEYS, ...SINGBOX_LX_MASQUE_KEYS]
          : isLx && g.type === "trusttunnel"
            ? [...MANAGED_OUTBOUND_KEYS, ...SINGBOX_LX_TRUSTTUNNEL_KEYS]
            : isLx && g.type === "impair"
              ? [...MANAGED_OUTBOUND_KEYS, ...SINGBOX_LX_IMPAIR_KEYS]
              : isLx && g.type === "vless"
                ? [
                    ...MANAGED_OUTBOUND_KEYS,
                    "encryption",
                    ...(g.transportType === "xhttp" ? ["transport"] : []),
                  ]
                : isLx && (g.type === "vmess" || g.type === "trojan") && g.transportType === "xhttp"
                  ? [...MANAGED_OUTBOUND_KEYS, "transport"]
                  : MANAGED_OUTBOUND_KEYS;
  const protoBaseType = baseObj?.type || g.nativeType;
  const extras =
    (!protoBaseType || protoBaseType === g.type) &&
    (Boolean(g.nativeObject) || g.values === undefined)
      ? omitKeys(baseObj, managedProtoKeys)
      : {};
  let obj = { ...extras, type: g.type, tag: g.name };
  const serverless = SINGBOX_SERVERLESS_OUTBOUND_TYPES.has(g.type);
  if (!serverless) {
    if (g.server) obj.server = String(g.server).trim();
    const sp = optInt(g.serverPort ?? g.server_port ?? g.port);
    if (sp !== undefined) obj.server_port = sp;
  }
  if (g.username && SINGBOX_OUTBOUND_USER_TYPES.has(g.type)) {
    if (g.type === "ssh") obj.user = String(g.username);
    else obj.username = String(g.username);
  }
  if (g.password && SINGBOX_OUTBOUND_PASSWORD_TYPES.has(g.type)) {
    obj.password = String(g.password);
  }
  if (g.uuid && SINGBOX_OUTBOUND_UUID_TYPES.has(g.type)) {
    obj.uuid = String(g.uuid).trim();
  }
  if (isLx && g.type === "vless" && String(g.encryption || "").trim()) {
    obj.encryption = String(g.encryption).trim();
  }
  if (g.method && SINGBOX_OUTBOUND_METHOD_TYPES.has(g.type)) {
    obj.method = String(g.method).trim();
  }
  if (g.network && SINGBOX_OUTBOUND_NETWORK_TYPES.has(g.type)) {
    obj.network = String(g.network).trim();
  }
  if (isLx && ["vless", "vmess", "trojan"].includes(g.type) && g.transportType === "xhttp") {
    const tr = { type: "xhttp" };
    if (String(g.xhttpMode || "").trim()) tr.mode = String(g.xhttpMode).trim();
    if (String(g.xhttpHost || "").trim()) tr.host = String(g.xhttpHost).trim();
    if (String(g.xhttpPath || "").trim()) tr.path = String(g.xhttpPath).trim();
    const pad = parseIntOrRange(g.xhttpPaddingBytes);
    if (pad !== undefined) tr.x_padding_bytes = pad;
    if (g.xhttpNoGrpcHeader) tr.no_grpc_header = true;
    obj.transport = tr;
  }
  if (isLx && g.type === "masque") {
    if (String(g.profile || "").trim()) obj.profile = String(g.profile).trim();
    if (String(g.vhttp || "").trim()) obj.vhttp = String(g.vhttp).trim();
    if (String(g.uri || "").trim()) obj.uri = String(g.uri).trim();
    if (String(g.privateKey || "").trim()) obj.private_key = String(g.privateKey).trim();
    if (String(g.publicKey || "").trim()) obj.public_key = String(g.publicKey).trim();
    if (String(g.ip || "").trim()) obj.ip = String(g.ip).trim();
    if (String(g.ipv6 || "").trim()) obj.ipv6 = String(g.ipv6).trim();
    const mtu = optInt(g.mtu);
    if (mtu !== undefined && mtu > 0) obj.mtu = mtu;
    if (String(g.idleTimeout || "").trim()) obj.idle_timeout = String(g.idleTimeout).trim();
    if (String(g.keepAlivePeriod || "").trim()) obj.keep_alive_period = String(g.keepAlivePeriod).trim();
    const netList = lines(g.networkList);
    if (netList.length) obj.network_list = netList;
    const tls = {};
    if (String(g.tlsServerName || "").trim()) tls.server_name = String(g.tlsServerName).trim();
    if (g.tlsDisableSni) tls.disable_sni = true;
    if (g.tlsInsecure) tls.insecure = true;
    if (g.tlsFragment) tls.fragment = true;
    if (g.tlsRecordFragment) tls.record_fragment = true;
    if (String(g.tlsFragmentFallbackDelay || "").trim()) {
      tls.fragment_fallback_delay = String(g.tlsFragmentFallbackDelay).trim();
    }
    if (Object.keys(tls).length) obj.tls = tls;
  }
  if (isLx && g.type === "trusttunnel") {
    if (g.quic) obj.quic = true;
    if (g.quic && String(g.quicCongestionControl || "").trim()) {
      obj.quic_congestion_control = String(g.quicCongestionControl).trim();
    }
    if (g.healthCheck) obj.health_check = true;
    if (String(g.idleTimeout || "").trim()) obj.idle_timeout = String(g.idleTimeout).trim();
    const tlsSni = String(g.tlsServerName || "").trim();
    const tlsAlpn = lines(g.tlsAlpn);
    const tls = {
      enabled: g.tlsEnabled !== false,
      ...(tlsSni ? { server_name: tlsSni } : {}),
      ...(g.tlsInsecure ? { insecure: true } : {}),
      ...(tlsAlpn.length ? { alpn: tlsAlpn } : {}),
      ...(!g.quic && String(g.tlsUtlsFingerprint || "").trim()
        ? { utls: { enabled: true, fingerprint: String(g.tlsUtlsFingerprint).trim() } }
        : {}),
      ...(g.tlsFragment ? { fragment: true } : {}),
      ...(g.tlsRecordFragment ? { record_fragment: true } : {}),
    };
    obj.tls = tls;
  }
  if (isLx && g.type === "impair") {
    const lp = {};
    if (String(g.impairProfile || "").trim()) lp.profile = String(g.impairProfile).trim();
    if (String(g.impairRate || "").trim()) lp.rate = String(g.impairRate).trim();
    if (String(g.impairQueue || "").trim()) lp.queue = String(g.impairQueue).trim();
    if (String(g.impairDelay || "").trim()) lp.delay = String(g.impairDelay).trim();
    if (String(g.impairJitter || "").trim()) lp.jitter = String(g.impairJitter).trim();
    if (String(g.impairLoss ?? "").trim()) {
      const rawLoss = String(g.impairLoss).trim();
      lp.loss = /^\d+(?:\.\d+)?$/.test(rawLoss) ? Number(rawLoss) : rawLoss;
    }
    if (String(g.impairLossBurst ?? "").trim()) {
      const burst = Number(g.impairLossBurst);
      if (Number.isFinite(burst) && burst > 0) lp.loss_burst = burst;
    }
    if (Object.keys(lp).length) obj.link_params = lp;
    const seed = optInt(g.impairSeed);
    if (seed !== undefined) obj.seed = seed;
    if (String(g.impairStart || "").trim()) obj.start = String(g.impairStart).trim();
  }
  if (g.type === "hysteria2") {
    const rawPorts = String(g.serverPorts || "")
      .split(/[\r\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (rawPorts.length) {
      obj.server_ports = rawPorts.map((item) => normalizeSingboxPortRange(item) || item);
    }
    if (String(g.hopInterval || "").trim()) {
      obj.hop_interval = String(g.hopInterval).trim();
    }
    if (String(g.hopIntervalMax || "").trim()) {
      obj.hop_interval_max = String(g.hopIntervalMax).trim();
    }
    const up = optInt(g.upMbps);
    if (up !== undefined && up > 0) obj.up_mbps = up;
    const down = optInt(g.downMbps);
    if (down !== undefined && down > 0) obj.down_mbps = down;
    const obfsType = String(g.obfsType || "").trim();
    if (obfsType) {
      obj.obfs = {
        type: obfsType,
        ...(String(g.obfsPassword || "") ? { password: String(g.obfsPassword) } : {}),
      };
    }
    const bbr = String(g.bbrProfile || "").trim();
    if (bbr) obj.bbr_profile = bbr;
    const tlsSni = String(g.tlsServerName || "").trim();
    const tlsAlpn = lines(g.tlsAlpn);
    const hasTlsFields =
      g.tlsEnabled === true || Boolean(tlsSni) || Boolean(g.tlsInsecure) || tlsAlpn.length > 0;
    if (hasTlsFields) {
      obj.tls = {
        enabled: g.tlsEnabled !== false,
        ...(tlsSni ? { server_name: tlsSni } : {}),
        ...(g.tlsInsecure ? { insecure: true } : {}),
        ...(tlsAlpn.length ? { alpn: tlsAlpn } : {}),
      };
    }
  }
  if (g.type !== "bridge") {
    applySingboxDialerFields(obj, g, { outboundRef, dnsRef, basicOnly: true });
  }
  if (String(g.values || "").trim()) {
    const extra = parseJsonc(String(g.values).trim(), locale);
    if (!extra || typeof extra !== "object" || Array.isArray(extra)) {
      throw sectionError(
        "groups",
        tx(
          "出站 " + g.name + " 的额外 JSON 须为对象",
          "Extra JSON for outbound \"" + g.name + "\" must be an object",
          locale,
        ),
      );
    }
    obj = deepMerge(obj, extra, locale);
  }
  if (serverless) {
    delete obj.server;
    delete obj.server_port;
  }
  return obj;
}

function buildSingboxInbound(item, locale = getLocale(), isLx = false) {
  if (item.type === "custom") {
    return parseJsonc(String(item.values || "").trim(), locale);
  }
  const nativeInbType = item.native?.type || item.nativeType;
  const managedInbKeys =
    isLx && item.type === "trusttunnel"
      ? [...MANAGED_INBOUND_KEYS, ...SINGBOX_LX_TRUSTTUNNEL_INBOUND_KEYS]
      : MANAGED_INBOUND_KEYS;
  const extras =
    item.native && (!nativeInbType || nativeInbType === item.type)
      ? omitKeys(item.native, managedInbKeys)
      : {};
  if (item.type === "tun") {
    const tun = {
      ...extras,
      type: "tun",
      tag: String(item.tag || "tun-in").trim(),
      ...(item.device ? { interface_name: item.device } : {}),
      address: lines(item.address),
      mtu: +item.mtu || 1500,
      auto_route: item.autoRoute !== false,
      strict_route: Boolean(item.strictRoute),
      dns_mode: item.dnsMode || "hijack",
    };
    if (item.autoRedirect) tun.auto_redirect = true;
    const dnsAddrs = lines(item.dnsAddress);
    if (dnsAddrs.length)
      tun.dns_address = dnsAddrs.length === 1 ? dnsAddrs[0] : dnsAddrs;
    if (item.udpTimeout) tun.udp_timeout = item.udpTimeout;
    if (item.udpMapping) tun.udp_mapping = true;
    const routeExclude = lines(item.routeExclude);
    if (routeExclude.length) tun.route_exclude_address = routeExclude;
    const routeAddress = lines(item.routeAddress);
    if (routeAddress.length) tun.route_address = routeAddress;
    return tun;
  }
  const obj = {
    ...extras,
    type: item.type,
    tag: String(item.tag || item.type + "-in").trim(),
    listen: item.listen || "127.0.0.1",
    listen_port: +item.port,
  };
  if (["mixed", "socks", "http"].includes(item.type)) {
    if (item.username && item.password)
      obj.users = [{ username: item.username, password: item.password }];
  }
  if (["mixed", "http"].includes(item.type) && item.setSystemProxy) {
    obj.set_system_proxy = true;
  }
  if (item.tcpFastOpen) obj.tcp_fast_open = true;
  if (item.tcpMultiPath) obj.tcp_multi_path = true;
  if (item.udpFragment) obj.udp_fragment = true;
  if (item.type === "direct") {
    const net = normalizeSingboxInboundNetwork(item.network);
    if (net) obj.network = net;
    if (item.overrideAddress) obj.override_address = item.overrideAddress;
    if (optInt(item.overridePort) !== undefined)
      obj.override_port = optInt(item.overridePort);
  }
  if (item.type === "tproxy") {
    const net = normalizeSingboxInboundNetwork(item.network);
    if (net) obj.network = net;
    if (item.udpMapping) obj.udp_mapping = true;
  }
  if (isLx && item.type === "trusttunnel") {
    if (item.username || item.password) {
      obj.users = [{ username: item.username || "", password: item.password || "" }];
    }
    const net = normalizeSingboxInboundNetwork(item.network);
    if (net) obj.network = net;
    if (String(item.quicCongestionControl || "").trim()) {
      obj.quic_congestion_control = String(item.quicCongestionControl).trim();
    }
    obj.tls = {
      enabled: true,
      ...(String(item.tlsServerName || "").trim() ? { server_name: String(item.tlsServerName).trim() } : {}),
      ...(String(item.tlsCertPath || "").trim() ? { certificate_path: String(item.tlsCertPath).trim() } : {}),
      ...(String(item.tlsKeyPath || "").trim() ? { key_path: String(item.tlsKeyPath).trim() } : {}),
    };
  }
  return obj;
}

function buildSingboxRuleSet(f, baseRuleSetByTag, c, outboundRef) {
  const tag = f.tag || fileTag(f);
  const old = baseRuleSetByTag.get(tag) || {};
  const oldHttpClient = old.http_client;
  const oldHttpClientObj =
    oldHttpClient && typeof oldHttpClient === "object" && !Array.isArray(oldHttpClient)
      ? structuredClone(oldHttpClient)
      : null;
  const explicitDetour = String(f.downloadDetour || "").trim();
  const httpClient = explicitDetour
    ? {
        ...(oldHttpClientObj || {}),
        detour: outboundRef(explicitDetour),
      }
    : typeof oldHttpClient === "string" && oldHttpClient.trim() && !c.ruleDownload
      ? oldHttpClient.trim()
      : {
          ...(oldHttpClientObj || {}),
          detour: outboundRef(
            c.ruleDownload || oldHttpClientObj?.detour || "PROXY",
          ),
        };
  const extLower = String(f.ext || "").trim().toLowerCase();
  const format =
    f.format === "binary" || f.format === "source"
      ? f.format
      : extLower === "json"
        ? "source"
        : extLower === "srs"
          ? "binary"
          : old.format || "binary";
  return {
    ...structuredClone(old),
    type: "remote",
    tag,
    format,
    url: f.url,
    http_client: httpClient,
    update_interval: String(f.updateInterval || "").trim() || old.update_interval || "1d",
  };
}

export function singboxConfig(
  c,
  rawConfig = null,
  comments = null,
  omittedGroups = new Set(),
  locale = getLocale(),
  { isLx = false } = {},
) {
  const d = c.dns,
    p = c.panel,
    gen = c.general || {},
    rt = c.route || {},
    base = c.nativeBase || {},
    managedTypes = new Set(["selector", "urltest", "direct"]);

  const nativeOutbounds = (base.outbounds || [])
    .filter((o) => !SINGBOX_REMOVED_OUTBOUND_TYPES.has(o?.type))
    .map((o) => ({ ...o }));
  const allRawGroups = rawConfig?.groups || c.groups;
  const managedNativeTags = new Set(
    allRawGroups.map((g) => g.nativeTag || g.name).filter(Boolean),
  );
  const isDefaultDirectTag = (tag) => tag === "DIRECT" || tag === "🟢 DIRECT";
  const firstDirectGroup =
    c.groups.find(
      (g) =>
        g.type === "direct" &&
        (isDefaultDirectTag(g.name) || isDefaultDirectTag(g.nativeTag)),
    ) || c.groups.find((g) => g.type === "direct");
  const firstNativeDirect =
    nativeOutbounds.find(
      (o) =>
        o.type === "direct" &&
        !managedNativeTags.has(o.tag) &&
        isDefaultDirectTag(o.tag),
    ) ||
    nativeOutbounds.find(
      (o) => o.type === "direct" && !managedNativeTags.has(o.tag),
    );
  const direct = firstDirectGroup?.name || firstNativeDirect?.tag || "DIRECT";

  const activeGroups = new Map(c.groups.map((group) => [group.id || group.name, group]));
  const groupMap = new Map(
      c.groups.map((g) => [g.nativeTag || g.name, g.name]),
    ),
    dnsMap = new Map(
      d.servers
        .filter((s) => s.nativeTag || s.native?.tag)
        .map((s) => [s.nativeTag || s.native.tag, s.tag]),
    );
  const outboundRef = (tag) =>
    tag === "DIRECT" ? direct : groupMap.get(tag) || tag;
  const dnsRef = (tag) => dnsMap.get(tag) || tag;
  const ctx = { c, d, outboundRef, dnsRef, locale, isLx };

  const servers = [];
  for (const [idx, s] of (rawConfig ? rawConfig.dns?.servers || [] : d.servers).entries()) {
    const active = rawConfig ? isEntryEnabled(rawConfig, "dns.servers", s, idx) : true;
    if (active) {
      servers.push(buildSingboxDnsServer(s, ctx));
    } else if (comments) {
      try {
        addArrayComment(
          comments,
          "dns.servers",
          servers.length,
          JSON.stringify(buildSingboxDnsServer(s, ctx), null, 2),
        );
      } catch {
        addArrayComment(
          comments,
          "dns.servers",
          servers.length,
          JSON.stringify({ type: s?.type, tag: s?.tag }, null, 2),
        );
      }
    }
  }

  const dnsRules = [];
  const activeDnsRuleById = new Map(
    (d.rules || []).filter((r) => r?.id).map((r) => [r.id, r]),
  );
  for (const [idx, r] of (rawConfig ? rawConfig.dns?.rules || [] : d.rules).entries()) {
    const enabled = rawConfig ? isEntryEnabled(rawConfig, "dns.rules", r, idx) : true;
    const activeRule = rawConfig && r?.id ? activeDnsRuleById.get(r.id) : enabled ? r : null;
    if (enabled && activeRule) {
      dnsRules.push(...buildSingboxDnsRule(activeRule, ctx));
    } else if (comments) {
      let blocks;
      try {
        blocks = buildSingboxDnsRule(r, ctx).map((item) =>
          JSON.stringify(item, null, 2),
        );
      } catch {
        const rawVal = String(r?.values || "").trim();
        blocks = rawVal ? [rawVal] : [];
      }
      for (const block of blocks) {
        addArrayComment(comments, "dns.rules", dnsRules.length, block);
      }
    }
  }

  const enabledRouteRules = (c.rules || []).filter((r) => r.enabled !== false);
  const activeRouteRuleById = new Map(
    (c.rules || []).filter((r) => r?.id).map((r) => [r.id, r]),
  );
  const nativeRouteAnchors = c.nativeRouteAnchors || [];
  const anchorsByPosition = new Map();
  for (const anchor of nativeRouteAnchors) {
    const position = Math.min(
      Math.max(0, Number(anchor.after) || 0),
      enabledRouteRules.length,
    );
    const entries = anchorsByPosition.get(position) || [];
    entries.push(anchor.rule);
    anchorsByPosition.set(position, entries);
  }

  const routeRules = [];
  const pushAnchors = (pos) => {
    for (const rule of anchorsByPosition.get(pos) || []) {
      routeRules.push(structuredClone(rule));
    }
  };
  let enabledRuleIdx = 0;
  pushAnchors(0);
  for (const [idx, r] of (rawConfig ? rawConfig.rules || [] : c.rules).entries()) {
    const enabled = rawConfig
      ? isEntryEnabled(rawConfig, "rules", r, idx)
      : r.enabled !== false;
    const activeRule = rawConfig && r?.id ? activeRouteRuleById.get(r.id) : enabled ? r : null;
    if (enabled && activeRule) {
      routeRules.push(...buildSingboxRouteRule(activeRule, ctx));
      enabledRuleIdx++;
      pushAnchors(enabledRuleIdx);
    } else if (comments) {
      let blocks;
      try {
        blocks = buildSingboxRouteRule(r, ctx).map((item) =>
          JSON.stringify(item, null, 2),
        );
      } catch {
        const rawVal = String(r?.values || "").trim();
        blocks = rawVal ? [rawVal] : [];
      }
      for (const block of blocks) {
        addArrayComment(comments, "route.rules", routeRules.length, block);
      }
    }
  }

  const referencedRuleSetTags = new Set();
  const collectRuleSetTags = (ruleList) => {
    for (const rule of ruleList || []) {
      if (!rule || typeof rule !== "object") continue;
      if (typeof rule.rule_set === "string" && rule.rule_set) {
        referencedRuleSetTags.add(rule.rule_set);
      } else if (Array.isArray(rule.rule_set)) {
        for (const tag of rule.rule_set) {
          if (typeof tag === "string" && tag) referencedRuleSetTags.add(tag);
        }
      }
      if (Array.isArray(rule.rules)) collectRuleSetTags(rule.rules);
    }
  };
  collectRuleSetTags(routeRules);
  collectRuleSetTags(dnsRules);

  const baseRuleSets = base.route?.rule_set || [];
  const baseRuleSetByTag = new Map(baseRuleSets.map((x) => [x.tag, x]));
  const configuredSources = sources(c);
  const sets = [];
  if (Array.isArray(c.ruleSources)) {
    const includedTags = new Set();
    if (rawConfig && comments && Array.isArray(rawConfig.ruleSources)) {
      const activeSourceById = new Map(
        c.ruleSources.map((src, i) => [src.id || src.tag || i, src]),
      );
      for (const [idx, src] of rawConfig.ruleSources.entries()) {
        const active = isEntryEnabled(rawConfig, "ruleSources", src, idx);
        const tag = src.tag || fileTag(src);
        if (active) {
          const item = activeSourceById.get(src.id || src.tag || idx) || src;
          if (!includedTags.has(tag)) {
            includedTags.add(tag);
            sets.push(buildSingboxRuleSet(item, baseRuleSetByTag, c, outboundRef));
          }
        } else if (String(src?.url || "").trim()) {
          addArrayComment(
            comments,
            "route.rule_set",
            sets.length,
            JSON.stringify(
              buildSingboxRuleSet(src, baseRuleSetByTag, c, outboundRef),
              null,
              2,
            ),
          );
        }
      }
    } else {
      for (const f of c.ruleSources) {
        const tag = f.tag || fileTag(f);
        if (!includedTags.has(tag)) {
          includedTags.add(tag);
          sets.push(buildSingboxRuleSet(f, baseRuleSetByTag, c, outboundRef));
        }
      }
    }
    for (const x of baseRuleSets) {
      if (!includedTags.has(x.tag) && referencedRuleSetTags.has(x.tag)) {
        includedTags.add(x.tag);
        sets.push(structuredClone(x));
      }
    }
    for (const f of configuredSources) {
      if (!includedTags.has(f.tag)) {
        includedTags.add(f.tag);
        sets.push(buildSingboxRuleSet(f, baseRuleSetByTag, c, outboundRef));
      }
    }
  } else {
    const sourceTags = new Set(configuredSources.map((f) => f.tag));
    for (const x of baseRuleSets) {
      if (!sourceTags.has(x.tag) && referencedRuleSetTags.has(x.tag)) {
        sets.push(structuredClone(x));
      }
    }
    for (const f of configuredSources) {
      sets.push(buildSingboxRuleSet(f, baseRuleSetByTag, c, outboundRef));
    }
  }

  const out = {
    log: {
      ...(gen.logDisabled ? { disabled: true } : {}),
      level: c.logLevel,
      ...(gen.logOutput ? { output: gen.logOutput } : {}),
      ...(gen.logTimestamp !== undefined
        ? { timestamp: Boolean(gen.logTimestamp) }
        : {}),
    },
    dns: {
      servers,
      rules: dnsRules,
      final: dnsRef(d.final),
      ...(d.strategy ? { strategy: d.strategy } : {}),
      ...(d.timeout ? { timeout: d.timeout } : {}),
      reverse_mapping: d.reverse,
      disable_cache: !d.cache,
      ...(d.disableExpire ? { disable_expire: true } : {}),
      ...(d.optimistic ? { optimistic: true } : {}),
      ...(optInt(d.cacheCapacity) !== undefined
        ? { cache_capacity: optInt(d.cacheCapacity) }
        : {}),
      ...(d.clientSubnet ? { client_subnet: d.clientSubnet } : {}),
    },
    ...omitKeys(base, isLx ? MANAGED_LX_TOP_KEYS : MANAGED_TOP_KEYS),
  };

  if (isLx) {
    const lxBlock = buildSingboxLxBlock(c.lx, outboundRef, base.lx);
    if (lxBlock) out.lx = lxBlock;
  }

  if (gen.ntpEnabled) {
    out.ntp = {
      enabled: true,
      server: gen.ntpServer || "time.apple.com",
      server_port: optInt(gen.ntpPort) ?? 123,
      interval: gen.ntpInterval || "30m",
      ...(gen.ntpWriteToSystem ? { write_to_system: true } : {}),
      ...(gen.ntpDetour ? { detour: outboundRef(gen.ntpDetour) } : {}),
      ...(formatSingboxDomainResolver(gen.ntpDomainResolver, dnsRef) !== undefined
        ? { domain_resolver: formatSingboxDomainResolver(gen.ntpDomainResolver, dnsRef) }
        : {}),
    };
  }

  if (gen.certStore) {
    out.certificate = { store: gen.certStore };
  }

  const rawInbounds = rawConfig ? rawConfig.inbounds || [] : c.inbounds || [];
  const nextInbounds = [];
  for (const [idx, item] of rawInbounds.entries()) {
    const active = rawConfig
      ? isEntryEnabled(rawConfig, "inbounds", item, idx)
      : true;
    if (active) {
      nextInbounds.push(buildSingboxInbound(item, locale, isLx));
    } else if (comments) {
      let block;
      try {
        block = JSON.stringify(buildSingboxInbound(item, locale, isLx), null, 2);
      } catch {
        const rawVal = String(item?.values || "").trim();
        block =
          rawVal ||
          JSON.stringify({ type: item?.type, tag: item?.tag }, null, 2);
      }
      addArrayComment(comments, "inbounds", nextInbounds.length, block);
    }
  }
  out.inbounds = nextInbounds;

  const nativeByTag = new Map(nativeOutbounds.map((o) => [o.tag, o]));
  const builtGroups = [];
  const disabledEndpointBlocks = [];
  const builtEndpoints = Array.isArray(base.endpoints)
    ? base.endpoints
        .filter((ep) => !managedNativeTags.has(ep?.tag))
        .map((ep) => (ep && typeof ep === "object" ? { ...ep } : ep))
    : [];
  for (const [idx, g] of allRawGroups.entries()) {
    if (omittedGroups.has(g.name)) continue;
    const active = rawConfig ? isEntryEnabled(rawConfig, "groups", g, idx) : true;
    const baseObj = g.nativeObject || nativeByTag.get(g.nativeTag || g.name) || {};
    if (active) {
      const built = buildSingboxOutbound(activeGroups.get(g.id || g.name), baseObj, ctx);
      if (SINGBOX_ENDPOINT_TYPES.has(built?.type)) {
        builtEndpoints.push(built);
      } else {
        builtGroups.push(built);
      }
    } else if (comments) {
      let block;
      let isEndpoint = SINGBOX_ENDPOINT_TYPES.has(g?.type);
      try {
        const built = buildSingboxOutbound(g, baseObj, ctx);
        isEndpoint = SINGBOX_ENDPOINT_TYPES.has(built?.type);
        block = JSON.stringify(built, null, 2);
      } catch {
        const rawVal = String(g?.values || "").trim();
        block =
          rawVal ||
          JSON.stringify({ type: g?.type, tag: g?.name }, null, 2);
      }
      if (isEndpoint) {
        disabledEndpointBlocks.push({ idx: builtEndpoints.length, block });
      } else {
        addArrayComment(comments, "outbounds", builtGroups.length, block);
      }
    }
  }
  for (const original of nativeOutbounds) {
    if (managedTypes.has(original.type) || managedNativeTags.has(original.tag))
      continue;
    builtGroups.push(original);
  }
  const knownTags = new Set([
    ...builtGroups.map((o) => o.tag),
    ...builtEndpoints.map((ep) => ep?.tag).filter(Boolean),
  ]);
  for (const n of c.nodes) {
    const endpoint = isSingboxEndpointNode(n);
    const { _native, _subId, _subIds, _singboxEndpoint, ...item } = n;
    item.tag = item.tag || item.name;
    if (!item.tag || knownTags.has(item.tag)) continue;
    if (endpoint || SINGBOX_ENDPOINT_TYPES.has(item.type)) {
      builtEndpoints.push(item);
    } else {
      builtGroups.push(item);
    }
    knownTags.add(item.tag);
  }
  if (!builtGroups.some((o) => o.type === "direct")) {
    builtGroups.unshift({ type: "direct", tag: "DIRECT" });
    shiftArrayComments(comments, "outbounds", 1);
  }
  out.outbounds = builtGroups;
  if (builtEndpoints.length) {
    out.endpoints = builtEndpoints;
    for (const { idx, block } of disabledEndpointBlocks) {
      addArrayComment(comments, "endpoints", idx, block);
    }
  } else if (comments && disabledEndpointBlocks.length) {
    const body = disabledEndpointBlocks
      .map(({ block }) =>
        block
          .split(/\r?\n/)
          .map((l) => "  " + l)
          .join("\n"),
      )
      .join(",\n");
    addExtensionComment(comments, "groups", '"endpoints": [\n' + body + "\n]");
  }
  if (Array.isArray(out.http_clients)) {
    const validTags = new Set([
      ...builtGroups.map((o) => o?.tag).filter(Boolean),
      ...builtEndpoints.map((ep) => ep?.tag).filter(Boolean),
    ]);
    const defaultHttpTag = base.route?.default_http_client;
    const ruleDownloadDetour = c.ruleDownload ? outboundRef(c.ruleDownload) : "";
    const fallbackDetour = outboundRef(c.ruleDownload || c.final || direct);
    out.http_clients = out.http_clients.map((clientItem) => {
      if (!clientItem || typeof clientItem !== "object") return clientItem;
      const isDefaultClient = Boolean(defaultHttpTag && clientItem.tag === defaultHttpTag);
      if (!clientItem.detour) {
        if (isDefaultClient && ruleDownloadDetour && validTags.has(ruleDownloadDetour)) {
          return { ...clientItem, detour: ruleDownloadDetour };
        }
        return clientItem;
      }
      const mapped = outboundRef(clientItem.detour);
      if (
        isDefaultClient &&
        ruleDownloadDetour &&
        validTags.has(ruleDownloadDetour) &&
        mapped === clientItem.detour
      ) {
        return { ...clientItem, detour: ruleDownloadDetour };
      }
      return {
        ...clientItem,
        detour: validTags.has(mapped) ? mapped : fallbackDetour,
      };
    });
  }

  const defaultDomainResolver =
    formatSingboxDomainResolver(rt.defaultDomainResolver, dnsRef) ||
    d.servers.find((s) => s.type !== "fakeip")?.tag ||
    undefined;
  out.route = {
    ...omitKeys(base.route, MANAGED_ROUTE_KEYS),
    rules: routeRules,
    rule_set: sets,
    final: outboundRef(c.final),
    auto_detect_interface: rt.autoDetectInterface ?? true,
    ...(defaultDomainResolver
      ? { default_domain_resolver: defaultDomainResolver }
      : {}),
    ...(rt.findProcess ? { find_process: true } : {}),
    ...(rt.overrideAndroidVpn ? { override_android_vpn: true } : {}),
    ...(rt.defaultInterface ? { default_interface: rt.defaultInterface } : {}),
    ...(rt.defaultNetworkStrategy
      ? { default_network_strategy: rt.defaultNetworkStrategy }
      : {}),
  };

  const cacheEnabled = gen.cacheEnabled !== false;
  const cacheFile = { enabled: cacheEnabled };
  if (cacheEnabled) {
    if (gen.cachePath) cacheFile.path = gen.cachePath;
    if (gen.cacheId) cacheFile.cache_id = gen.cacheId;
    cacheFile.store_fakeip = Boolean(gen.storeFakeIp);
    cacheFile.store_dns = Boolean(gen.storeDns);
    if (gen.cacheBufferSize !== "" && gen.cacheBufferSize !== undefined) {
      const num = optInt(gen.cacheBufferSize);
      cacheFile.buffer_size =
        num !== undefined ? num : String(gen.cacheBufferSize).trim();
    }
    if (gen.cacheFlushInterval)
      cacheFile.flush_interval = gen.cacheFlushInterval;
  }

  out.experimental = {
    ...omitKeys(base.experimental, MANAGED_EXPERIMENTAL_KEYS),
    cache_file: cacheFile,
  };
  if (p.enabled) {
    const corsOrigins = lines(p.corsOrigins);
    out.experimental.clash_api = {
      external_controller: p.listen,
      secret: p.secret,
      ...(p.ui ? { external_ui: p.ui } : {}),
      ...(p.url ? { external_ui_download_url: p.url } : {}),
      ...(p.downloadDetour
        ? { external_ui_download_detour: outboundRef(p.downloadDetour) }
        : {}),
      ...(p.defaultMode ? { default_mode: p.defaultMode } : {}),
      ...(corsOrigins.length
        ? { access_control_allow_origin: corsOrigins }
        : {}),
      ...(p.corsPrivateNetwork
        ? { access_control_allow_private_network: true }
        : {}),
    };
  }
  if (p.v2rayApiEnabled) {
    out.experimental.v2ray_api = {
      listen: p.v2rayListen || "127.0.0.1:10085",
      stats: { enabled: p.v2rayStatsEnabled !== false },
    };
  }
  return out;
}
