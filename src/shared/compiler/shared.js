import YAML from "yaml";
import { getLocale, tx } from "../i18n.js";
import { isRestrictedHost } from "../ip-policy.js";
import {
  CLIENTS,
  FORBIDDEN_KEYS,
  SUBSCRIPTION_ALL_ID,
  SUBSCRIPTION_MANUAL_ID,
  fileTag,
  groupIncludedSubscriptions,
  lines,
  nodeSubscriptionIds,
} from "../model.js";
export { FORBIDDEN_KEYS, groupIncludedSubscriptions };
import { parseJsonc } from "./jsonc.js";

export {
  stripJsonComments,
  parseJsonc,
  stringifyJsonWithComments,
} from "./jsonc.js";
export {
  parseIni,
  parseIniWithComments,
  validateConf,
  mergeIni,
} from "./ini.js";
export {
  createDisabledComments,
  addArrayComment,
  shiftArrayComments,
  addMapComment,
  addExtensionComment,
  stringifyYamlWithComments,
} from "./comments.js";
export {
  assertClashProxyDns,
  fullConfigSections,
  sectionError,
  deepMerge,
  validateConfigText,
  parseConfigSection,
  validateConfigSection,
  extractConfigSection,
} from "./sections.js";

export const ruleMap = {
  domain: "DOMAIN",
  domain_suffix: "DOMAIN-SUFFIX",
  domain_keyword: "DOMAIN-KEYWORD",
  domain_regex: "DOMAIN-REGEX",
  geosite: "GEOSITE",
  ip_cidr: "IP-CIDR",
  port: "DST-PORT",
  process_name: "PROCESS-NAME",
  network: "NETWORK",
  protocol: "PROTOCOL",
  inbound_tag: "IN-NAME",
  clash_mode: "MODE",
  geoip: "GEOIP",
  user_agent: "USER-AGENT",
};

export const tagAlias = (tag) =>
  tag === "🟢 DIRECT" ? "DIRECT" : tag === "🔴 REJECT" ? "REJECT" : tag;

export const optInt = (value) => {
  if (value === "" || value === null || value === undefined) return undefined;
  const n = Number(value);
  return Number.isFinite(n) && Number.isInteger(n) ? n : undefined;
};

export function triBool(val) {
  if (val === true || val === "true") return true;
  if (val === false || val === "false") return false;
  return undefined;
}

export function normalizeSingboxInboundNetwork(val) {
  const parts = [
    ...new Set(
      (Array.isArray(val) ? val : String(val || "").split(/[\s,]+/))
        .map((v) => String(v || "").trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
  if (!parts.length || (parts.includes("tcp") && parts.includes("udp"))) return "";
  return parts.length === 1 ? parts[0] : parts.join(",");
}

const GO_DURATION_RE = /^(?:(\d+(?:\.\d+)?)(ns|us|µs|μs|ms|s|m|h))+$/i;

export function parseDurationSeconds(v) {
  if (v === "" || v === null || v === undefined) return undefined;
  if (typeof v === "number")
    return Number.isFinite(v) ? Math.round(v) : undefined;
  const s = String(v).trim();
  if (!s) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(s)) return Math.round(Number(s));
  if (!GO_DURATION_RE.test(s)) return undefined;
  let total = 0;
  for (const [, num, unit] of s.matchAll(
    /(\d+(?:\.\d+)?)(ns|us|µs|μs|ms|s|m|h)/gi,
  )) {
    const n = Number(num);
    const u = unit.toLowerCase();
    if (u === "h") total += n * 3600;
    else if (u === "m") total += n * 60;
    else if (u === "s") total += n;
    else if (u === "ms") total += n / 1000;
    else if (u === "us" || u === "µs" || u === "μs") total += n / 1e6;
    else if (u === "ns") total += n / 1e9;
  }
  return Math.round(total);
}

export function formatDuration(v, fallback = "300s") {
  if (v === "" || v === null || v === undefined) return fallback;
  if (typeof v === "number") {
    return Number.isFinite(v) && v > 0 ? `${Math.round(v)}s` : fallback;
  }
  const s = String(v).trim();
  if (!s) return fallback;
  if (/^\d+(?:\.\d+)?$/.test(s)) {
    const n = Number(s);
    return Number.isFinite(n) && n > 0 ? `${Math.round(n)}s` : fallback;
  }
  if (GO_DURATION_RE.test(s)) return s.toLowerCase();
  return fallback;
}

export function parseHostsMap(text) {
  const entries = {};
  for (const raw of String(text || "").split(/\r?\n/)) {
    const item = raw.trim();
    if (!item || /^[#;]/.test(item)) continue;
    const match =
      /^\s*([^\s=]+)\s*=\s*(.+)$/.exec(item) ||
      /^\s*([^\s=]+?):\s+(.+)$/.exec(item) ||
      /^\s*([^\s=]+)\s+(.+)$/.exec(item);
    if (!match) continue;
    const host = match[1].trim();
    const target = match[2].trim();
    if (!host || !target || FORBIDDEN_KEYS.has(host)) continue;
    const values = target
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean);
    if (values.length === 1) entries[host] = values[0];
    else if (values.length > 1) entries[host] = values;
  }
  return Object.keys(entries).length ? entries : null;
}

export const line = (v, label, locale = getLocale()) => {
  v = String(v ?? "");
  const fieldLabel = label ?? tx("字段", "Field", locale);
  if (/[\r\n]/.test(v))
    throw Error(tx(fieldLabel + "不能包含换行", fieldLabel + " cannot contain line breaks", locale));
  return v;
};

export const atom = (v, label, locale = getLocale()) => {
  v = line(v, label, locale);
  const fieldLabel = label ?? tx("字段", "Field", locale);
  if (/[=,]/.test(v))
    throw Error(
      tx(fieldLabel + "不能包含逗号或等号", fieldLabel + " cannot contain commas or equals signs", locale),
    );
  return v;
};

export const unique = (x) => [...new Set(x)];

const MAX_NODE_REGEX_LENGTH = 256;

function hasNestedQuantifier(body) {
  let escaped = false;
  let inClass = false;
  const stack = [];
  let lastClosedHasQuantifier = false;

  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (escaped) {
      escaped = false;
      lastClosedHasQuantifier = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      lastClosedHasQuantifier = false;
      continue;
    }
    if (inClass) {
      if (ch === "]") {
        inClass = false;
        lastClosedHasQuantifier = false;
      }
      continue;
    }
    if (ch === "[") {
      inClass = true;
      lastClosedHasQuantifier = false;
      continue;
    }
    if (ch === "(") {
      stack.push({ hasQuantifier: false });
      lastClosedHasQuantifier = false;
      continue;
    }
    if (ch === ")") {
      const closed = stack.pop();
      lastClosedHasQuantifier = Boolean(closed?.hasQuantifier);
      if (lastClosedHasQuantifier && stack.length) {
        stack[stack.length - 1].hasQuantifier = true;
      }
      continue;
    }
    if (ch === "+" || ch === "*") {
      if (lastClosedHasQuantifier) return true;
      if (stack.length) stack[stack.length - 1].hasQuantifier = true;
      lastClosedHasQuantifier = false;
      continue;
    }
    if (ch === "{") {
      const m = /^\{(\d+)(?:,(\d*))?\}/.exec(body.slice(i));
      if (m) {
        const min = Number(m[1]);
        const hasComma = m[0].includes(",");
        const max = m[2] ? Number(m[2]) : null;
        const repeats = hasComma ? max === null || max > 1 : min > 1;
        i += m[0].length - 1;
        if (repeats) {
          if (lastClosedHasQuantifier) return true;
          if (stack.length) stack[stack.length - 1].hasQuantifier = true;
        }
        lastClosedHasQuantifier = false;
        continue;
      }
    }
    lastClosedHasQuantifier = false;
  }
  return false;
}

const REGEX_CACHE_LIMIT = 256;
const compiledRegexCache = new Map();

export function compileNodeRegex(pattern, locale = getLocale()) {
  const raw = String(pattern || "").trim();
  if (!raw) return null;
  const cached = compiledRegexCache.get(raw);
  if (cached) {
    compiledRegexCache.delete(raw);
    compiledRegexCache.set(raw, cached);
    return cached;
  }
  if (raw.length > MAX_NODE_REGEX_LENGTH) {
    throw new Error(
      tx(
        `正则表达式过长（最多 ${MAX_NODE_REGEX_LENGTH} 个字符）`,
        `Regular expression is too long (maximum ${MAX_NODE_REGEX_LENGTH} characters)`,
        locale,
      ),
    );
  }
  let flags = "";
  let body = raw;
  const leading = /^\(\?([imsU]+)(?:-[imsU]+)?\)/.exec(body);
  if (leading) {
    for (const ch of leading[1]) {
      if ((ch === "i" || ch === "m" || ch === "s") && !flags.includes(ch)) {
        flags += ch;
      }
    }
    body = body.slice(leading[0].length);
  }
  if (hasNestedQuantifier(body)) {
    throw new Error(
      tx(
        `正则表达式包含危险的嵌套量词「${raw}」`,
        `Regular expression contains unsafe nested quantifiers: "${raw}"`,
        locale,
      ),
    );
  }
  try {
    const re = new RegExp(body, flags);
    if (compiledRegexCache.size >= REGEX_CACHE_LIMIT) {
      const oldestKey = compiledRegexCache.keys().next().value;
      if (oldestKey !== undefined) compiledRegexCache.delete(oldestKey);
    }
    compiledRegexCache.set(raw, re);
    return re;
  } catch (err) {
    throw new Error(
      tx(
        `正则表达式无效「${raw}」：${err.message}`,
        `Invalid regular expression "${raw}": ${err.message}`,
        locale,
      ),
    );
  }
}

export function groupSources(g, subscriptions) {
  const subIds = groupIncludedSubscriptions(g);
  return subIds.includes(SUBSCRIPTION_ALL_ID)
    ? subscriptions
    : subIds.flatMap((id) => subscriptions.filter((source) => source.id === id));
}

const NODE_MATCH_CACHE = Symbol("subgraft.nodeMatchCache");
const defaultNodeName = (node) => node?.name || node?.tag;

export function enableNodeMatchCache(nodes) {
  if (!Array.isArray(nodes)) return nodes;
  Object.defineProperty(nodes, NODE_MATCH_CACHE, {
    value: new Map(),
    enumerable: false,
    configurable: true,
    writable: true,
  });
  return nodes;
}

export function matchGroupNodes(
  group,
  nodes,
  nameOf = defaultNodeName,
  locale = getLocale(),
) {
  const subIds = groupIncludedSubscriptions(group);
  if (!subIds.length || !nodes?.length) return [];
  const cache = nameOf === defaultNodeName ? nodes[NODE_MATCH_CACHE] : null;
  const cacheKey = cache
    ? `${subIds.join("\x1f")}\0${group.filter || ""}\0${group.excludeFilter || ""}`
    : "";
  if (cache && cache.has(cacheKey)) {
    return cache.get(cacheKey).slice();
  }
  const include = compileNodeRegex(group.filter, locale);
  const exclude = compileNodeRegex(group.excludeFilter, locale);
  const all = subIds.includes(SUBSCRIPTION_ALL_ID);
  const subSet = all ? null : new Set(subIds);
  const matched = [];
  for (const node of nodes) {
    if (isSingboxCarrierNode(node)) continue;
    const ids = nodeSubscriptionIds(node);
    if (!all && !(ids.length ? ids : [SUBSCRIPTION_MANUAL_ID]).some((id) => subSet.has(id))) {
      continue;
    }
    const name = nameOf(node);
    if (name && (!include || include.test(name)) && !exclude?.test(name)) {
      matched.push(name);
    }
  }
  if (cache) cache.set(cacheKey, matched);
  return cache ? matched.slice() : matched;
}

export function members(g, c, locale = getLocale()) {
  return unique([...matchGroupNodes(g, c.nodes, undefined, locale), ...(g.members || [])]);
}

const SINGBOX_BASIC_DIALER_JSON_KEYS = [
  "detour",
  "domain_resolver",
  "network_strategy",
  "connect_timeout",
  "tcp_fast_open",
  "udp_fragment",
];

const DIALER_JSON_KEYS = [
  "detour",
  "bind_interface",
  "inet4_bind_address",
  "inet6_bind_address",
  "bind_address_no_port",
  "protect_path",
  "routing_mark",
  "reuse_addr",
  "netns",
  "connect_timeout",
  "tcp_fast_open",
  "tcp_multi_path",
  "disable_tcp_keep_alive",
  "tcp_keep_alive",
  "tcp_keep_alive_interval",
  "udp_fragment",
  "domain_resolver",
  "network_strategy",
  "network_type",
  "fallback_network_type",
  "fallback_delay",
];

export const SINGBOX_DIALER_JSON_KEYS = DIALER_JSON_KEYS;
export const SINGBOX_REMOVED_OUTBOUND_TYPES = new Set(["block", "dns"]);
export const SINGBOX_SERVERLESS_OUTBOUND_TYPES = new Set(["tor", "bridge", "tailcat", "impair"]);
export const SINGBOX_ENDPOINT_TYPES = new Set([
  "wireguard",
  "tailscale",
  "masque-client",
  "masque-server",
  "openconnect",
  "openvpn-client",
  "openvpn-server",
]);

export function isSingboxEndpointNode(node) {
  return Boolean(
    node &&
      typeof node === "object" &&
      (node._singboxEndpoint === true || SINGBOX_ENDPOINT_TYPES.has(node.type)),
  );
}

export function isSingboxCarrierNode(node) {
  return Boolean(node && typeof node === "object" && node.type === "shadowtls");
}
export const SINGBOX_SERVERLESS_DNS_TYPES = new Set([
  "fakeip",
  "local",
  "hosts",
  "dhcp",
  "mdns",
  "resolved",
  "tailscale",
  "openconnect",
  "openvpn",
  "group",
]);

export const SINGBOX_SERVERLESS_DIALER_DNS_TYPES = new Set(["local", "dhcp", "mdns"]);

export function singboxDnsSupportsDialer(type) {
  return !SINGBOX_SERVERLESS_DNS_TYPES.has(type) || SINGBOX_SERVERLESS_DIALER_DNS_TYPES.has(type);
}

export const SINGBOX_DNS_RULE_MATCH_KEYS = [
  "domain",
  "domain_suffix",
  "domain_keyword",
  "domain_regex",
  "ip_cidr",
  "process_name",
  "port",
  "query_type",
  "rule_set",
  "clash_mode",
  "network",
  "protocol",
];

export const SINGBOX_ROUTE_RULE_MATCH_KEYS = [
  "domain",
  "domain_suffix",
  "domain_keyword",
  "domain_regex",
  "ip_cidr",
  "process_name",
  "port",
  "network",
  "protocol",
  "clash_mode",
  "ip_is_private",
  "rule_set",
];

export const SINGBOX_PROTOCOL_OUTBOUND_KEYS = [
  "type",
  "tag",
  "server",
  "server_port",
  "username",
  "password",
  "uuid",
  "method",
  "network",
  ...SINGBOX_BASIC_DIALER_JSON_KEYS,
];

export const SINGBOX_HYSTERIA2_OUTBOUND_KEYS = [
  "server_ports",
  "hop_interval",
  "hop_interval_max",
  "up_mbps",
  "down_mbps",
  "bbr_profile",
  "obfs",
  "tls",
];

export const SINGBOX_LX_DNS_GROUP_KEYS = [
  "servers",
  "mode",
  "error_ttl",
  "win_ttl",
  "hosts",
];

export const SINGBOX_LX_URLTEST_KEYS = ["mode", "balancer"];

export const SINGBOX_LX_CHAIN_KEYS = [
  "type",
  "tag",
  "outbounds",
  "interrupt_exist_connections",
  "rewrite",
];

export const SINGBOX_LX_MASQUE_KEYS = [
  "profile",
  "vhttp",
  "uri",
  "private_key",
  "public_key",
  "ip",
  "ipv6",
  "mtu",
  "idle_timeout",
  "keep_alive_period",
  "network_list",
  "tls",
];

export const SINGBOX_LX_TRUSTTUNNEL_KEYS = [
  "quic",
  "quic_congestion_control",
  "health_check",
  "idle_timeout",
  "tls",
];

export const SINGBOX_LX_IMPAIR_KEYS = ["link_params", "seed", "start"];

export const SINGBOX_LX_WIREGUARD_KEYS = [
  "system",
  "mtu",
  "address",
  "private_key",
  "peers",
  "jc",
  "jmin",
  "jmax",
  "s1",
  "s2",
  "s3",
  "s4",
  "h1",
  "h2",
  "h3",
  "h4",
  "i1",
  "i2",
  "i3",
  "i4",
  "i5",
  "id",
  "ip",
  "ib",
  "header_protection_key",
  "content_padding_addition",
  "rekey_after_time",
  "rekey_timeout",
  "reject_after_time",
  "keepalive_timeout",
  "max_handshake_attempts",
  "random_trailers",
  "disable_cookies",
];

export const SINGBOX_LX_TRUSTTUNNEL_INBOUND_KEYS = [
  "quic_congestion_control",
  "tls",
];

export const SINGBOX_MANAGED_DNS_SERVER_KEYS = [
  "type",
  "tag",
  "server",
  "server_port",
  "path",
  "domain_resolver",
  "detour",
  "inet4_range",
  "inet6_range",
  "predefined",
  "interface",
];
export const SINGBOX_STRUCTURED_ROUTE_MATCH_KEYS = SINGBOX_ROUTE_RULE_MATCH_KEYS.filter(
  (key) => key !== "ip_is_private",
);
export const SINGBOX_MANAGED_DNS_RULE_MATCH_KEYS = [...SINGBOX_DNS_RULE_MATCH_KEYS, "port_range"];
export const SINGBOX_MANAGED_DNS_RULE_ACTION_KEYS = [
  "action",
  "server",
  "method",
  "no_drop",
  "rcode",
  "answer",
  "disable_cache",
  "disable_optimistic_cache",
  "rewrite_ttl",
  "client_subnet",
];
const SINGBOX_DNS_OPTION_ACTION_KEYS = [
  "disable_cache",
  "disable_optimistic_cache",
  "rewrite_ttl",
  "client_subnet",
];
export const SINGBOX_DNS_ACTION_MANAGED_KEYS = {
  route: new Set(["action", "server", ...SINGBOX_DNS_OPTION_ACTION_KEYS]),
  evaluate: new Set(["action", "server", ...SINGBOX_DNS_OPTION_ACTION_KEYS]),
  "route-options": new Set(["action", ...SINGBOX_DNS_OPTION_ACTION_KEYS]),
  reject: new Set(["action", "method", "no_drop"]),
  predefined: new Set(["action", "rcode", "answer"]),
  respond: new Set(["action"]),
};
export const SINGBOX_MANAGED_ROUTE_RULE_MATCH_KEYS = [...SINGBOX_ROUTE_RULE_MATCH_KEYS, "port_range"];
export const SINGBOX_MANAGED_ROUTE_RULE_ACTION_KEYS = [
  "action",
  "outbound",
  "method",
  "no_drop",
  "sniffer",
  "timeout",
  "server",
  "strategy",
  "override_address",
  "override_port",
  "network_strategy",
  "fallback_delay",
  "udp_timeout",
];
export const SINGBOX_ROUTE_ACTION_MANAGED_KEYS = {
  route: new Set(["action", "outbound"]),
  bypass: new Set(["action", "outbound"]),
  reject: new Set(["action", "method", "no_drop"]),
  "hijack-dns": new Set(["action"]),
  sniff: new Set(["action", "sniffer", "timeout"]),
  resolve: new Set(["action", "server", "strategy"]),
  "route-options": new Set([
    "action",
    "override_address",
    "override_port",
    "network_strategy",
    "fallback_delay",
    "udp_timeout",
  ]),
};
export const SINGBOX_MANAGED_OUTBOUND_KEYS = [
  "outbounds",
  "default",
  "url",
  "interval",
  "tolerance",
  "idle_timeout",
  "interrupt_exist_connections",
  ...SINGBOX_PROTOCOL_OUTBOUND_KEYS,
];
export const SINGBOX_MANAGED_INBOUND_KEYS = [
  "type",
  "tag",
  "stack",
  "interface_name",
  "address",
  "mtu",
  "auto_route",
  "strict_route",
  "auto_redirect",
  "dns_mode",
  "dns_address",
  "udp_timeout",
  "udp_mapping",
  "route_exclude_address",
  "route_address",
  "listen",
  "listen_port",
  "users",
  "set_system_proxy",
  "tcp_fast_open",
  "tcp_multi_path",
  "udp_fragment",
  "network",
  "override_address",
  "override_port",
];
export const SINGBOX_MANAGED_ROUTE_KEYS = [
  "rules",
  "rule_set",
  "final",
  "auto_detect_interface",
  "default_domain_resolver",
  "find_process",
  "override_android_vpn",
  "default_interface",
  "default_network_strategy",
];
export const SINGBOX_MANAGED_EXPERIMENTAL_KEYS = ["cache_file", "clash_api", "v2ray_api"];

export function formatSingboxDomainResolver(val, dnsRef = (x) => x) {
  if (!val) return undefined;
  if (typeof val === "string") {
    const trimmed = val.trim();
    return trimmed ? dnsRef(trimmed) : undefined;
  }
  if (typeof val === "object" && !Array.isArray(val)) {
    const out = structuredClone(val);
    if (typeof out.server === "string" && out.server.trim()) {
      out.server = dnsRef(out.server.trim());
    }
    return out;
  }
  return undefined;
}

export function singboxDomainResolverTag(val) {
  if (typeof val === "string") return val.trim();
  if (val && typeof val === "object" && !Array.isArray(val) && typeof val.server === "string") {
    return val.server.trim();
  }
  return "";
}

export function normalizeSingboxPortRange(token) {
  const s = String(token ?? "").trim();
  if (!s) return null;
  const m = /^(\d+)(?:\s*[:\-]\s*(\d+))?$/.exec(s);
  if (!m) return null;
  const a = Number(m[1]);
  const b = m[2] ? Number(m[2]) : a;
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || a > 65535 || b < a || b > 65535) {
    return null;
  }
  return `${a}:${b}`;
}

export function extractSingboxDialerFields(
  o = {},
  tagAliasFn = (x) => x,
  { basicOnly = false } = {},
) {
  const basic = {
    detour: o.detour ? tagAliasFn(String(o.detour)) : "",
    connectTimeout: o.connect_timeout ? String(o.connect_timeout) : "",
    tcpFastOpen: Boolean(o.tcp_fast_open),
    udpFragment: Boolean(o.udp_fragment),
    domainResolver:
      typeof o.domain_resolver === "string"
        ? o.domain_resolver
        : o.domain_resolver && typeof o.domain_resolver === "object" && !Array.isArray(o.domain_resolver)
          ? structuredClone(o.domain_resolver)
          : "",
    networkStrategy: o.network_strategy ? String(o.network_strategy) : "",
  };
  if (basicOnly) return basic;
  const listJoin = (v) =>
    Array.isArray(v) ? v.join(", ") : typeof v === "string" ? v : "";
  return {
    ...basic,
    bindInterface: o.bind_interface ? String(o.bind_interface) : "",
    inet4BindAddress: o.inet4_bind_address ? String(o.inet4_bind_address) : "",
    inet6BindAddress: o.inet6_bind_address ? String(o.inet6_bind_address) : "",
    bindAddressNoPort: Boolean(o.bind_address_no_port),
    protectPath: o.protect_path ? String(o.protect_path) : "",
    routingMark: o.routing_mark != null ? String(o.routing_mark) : "",
    reuseAddr: Boolean(o.reuse_addr),
    netns: o.netns ? String(o.netns) : "",
    tcpMultiPath: Boolean(o.tcp_multi_path),
    disableTcpKeepAlive: Boolean(o.disable_tcp_keep_alive),
    tcpKeepAlive: o.tcp_keep_alive ? String(o.tcp_keep_alive) : "",
    tcpKeepAliveInterval: o.tcp_keep_alive_interval
      ? String(o.tcp_keep_alive_interval)
      : "",
    networkType: listJoin(o.network_type),
    fallbackNetworkType: listJoin(o.fallback_network_type),
    fallbackDelay: o.fallback_delay ? String(o.fallback_delay) : "",
  };
}

export function applySingboxDialerFields(
  obj,
  g,
  { outboundRef = (x) => x, dnsRef = (x) => x, basicOnly = false } = {},
) {
  const clearKeys = basicOnly ? SINGBOX_BASIC_DIALER_JSON_KEYS : DIALER_JSON_KEYS;
  for (const key of clearKeys) delete obj[key];
  if (g.detour) obj.detour = outboundRef(String(g.detour).trim());
  if (g.connectTimeout) obj.connect_timeout = String(g.connectTimeout).trim();
  if (g.tcpFastOpen) obj.tcp_fast_open = true;
  if (g.udpFragment) obj.udp_fragment = true;
  if (g.domainResolver) {
    const resolved = formatSingboxDomainResolver(g.domainResolver, dnsRef);
    if (resolved !== undefined) obj.domain_resolver = resolved;
  }
  if (g.networkStrategy)
    obj.network_strategy = String(g.networkStrategy).trim();
  if (basicOnly) return obj;
  if (g.bindInterface) obj.bind_interface = String(g.bindInterface).trim();
  if (g.inet4BindAddress)
    obj.inet4_bind_address = String(g.inet4BindAddress).trim();
  if (g.inet6BindAddress)
    obj.inet6_bind_address = String(g.inet6BindAddress).trim();
  if (g.bindAddressNoPort) obj.bind_address_no_port = true;
  if (g.protectPath) obj.protect_path = String(g.protectPath).trim();
  if (
    g.routingMark !== "" &&
    g.routingMark !== undefined &&
    g.routingMark !== null
  ) {
    const n = optInt(g.routingMark);
    obj.routing_mark = n !== undefined ? n : String(g.routingMark).trim();
  }
  if (g.reuseAddr) obj.reuse_addr = true;
  if (g.netns) obj.netns = String(g.netns).trim();
  if (g.tcpMultiPath) obj.tcp_multi_path = true;
  if (g.disableTcpKeepAlive) obj.disable_tcp_keep_alive = true;
  if (g.tcpKeepAlive) obj.tcp_keep_alive = String(g.tcpKeepAlive).trim();
  if (g.tcpKeepAliveInterval)
    obj.tcp_keep_alive_interval = String(g.tcpKeepAliveInterval).trim();
  const netTypes = lines(g.networkType);
  if (netTypes.length) obj.network_type = netTypes;
  const fbNetTypes = lines(g.fallbackNetworkType);
  if (fbNetTypes.length) obj.fallback_network_type = fbNetTypes;
  if (g.fallbackDelay) obj.fallback_delay = String(g.fallbackDelay).trim();
  return obj;
}

export function sources(c) {
  const map = new Map();
  if (Array.isArray(c?.ruleSources)) {
    for (const f of c.ruleSources) {
      if (!f || typeof f !== "object") continue;
      const tag = fileTag(f);
      if (!tag) continue;
      map.set(tag, { ...f, tag });
    }
  }
  for (const r of (c?.rules || []).filter((x) => x.enabled !== false && x.type === "ruleset")) {
    for (const f of r.sources || []) {
      const tag = fileTag(f);
      const existing = map.get(tag);
      map.set(tag, existing ? { ...f, ...existing, tag } : { ...f, tag });
    }
  }
  return [...map.values()];
}

export function customRules(rule, client, locale = getLocale()) {
  try {
    const text = String(rule.values || "").trim();
    if (!text) throw Error(tx("请填写配置内容", "Please enter configuration content", locale));
    if (CLIENTS[client].ext === "json") {
      const parsed = parseJsonc(text, locale),
        items = Array.isArray(parsed) ? parsed : [parsed];
      if (
        !items.length ||
        items.some(
          (item) => !item || typeof item !== "object" || Array.isArray(item),
        )
      )
        throw Error(
          tx(
            "JSON 规则须为规则对象或对象数组",
            "JSON rules must be a rule object or an array of rule objects",
            locale,
          ),
        );
      return items;
    }
    const parsed = client === "clash" ? YAML.parse(text) : text;
    const items = Array.isArray(parsed)
      ? parsed
      : typeof parsed === "string"
        ? text.includes("\n")
          ? text.split(/\r?\n/)
          : [parsed]
        : [];
    if (!items.length || items.some((item) => typeof item !== "string"))
      throw Error(
        tx(
          "规则须为原生规则行或 YAML 字符串列表",
          "Rules must be native rule lines or a YAML list of strings",
          locale,
        ),
      );
    const rules = items
      .map((item) => item.trim())
      .filter((item) => item && !/^[#;]/.test(item));
    if (
      !rules.length ||
      rules.some(
        (item) =>
          !item.includes(",") || /[\r\n]/.test(item) || item.startsWith("["),
      )
    )
      throw Error(
        tx(
          "请填写包含匹配类型、匹配值和策略的规则行；完整配置段请使用页面底部的自定义配置",
          "Enter rule lines with match type, value, and policy; use Custom Config at the bottom of the page for full config blocks",
          locale,
        ),
      );
    return rules;
  } catch (error) {
    const isGeneric =
      !rule.name || rule.name === "自定义配置" || rule.name === "Custom Config";
    throw Error(
      !isGeneric
        ? tx(
            "自定义规则「" + rule.name + "」：" + error.message,
            "Custom rule \"" + rule.name + "\": " + error.message,
            locale,
          )
        : error.message,
    );
  }
}

export function validateRuleSourceUrl(url, locale = getLocale(), policy = {}) {
  const raw = String(url ?? "").trim();
  if (!raw || /[\x00-\x1f\x7f\r\n]/.test(raw)) {
    throw Error(tx("规则集地址无效", "Invalid ruleset URL", locale));
  }
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw Error(tx("规则集地址无效", "Invalid ruleset URL", locale));
  }
  if (u.username || u.password) {
    throw Error(
      tx(
        "规则集地址不能包含用户名或密码",
        "Ruleset URL cannot contain a username or password",
        locale,
      ),
    );
  }
  if (policy?.publicMode) {
    if (u.protocol !== "https:") {
      throw Error(
        tx(
          "规则集地址在公共模式下须使用 HTTPS",
          "Ruleset URL must use HTTPS in public mode",
          locale,
        ),
      );
    }
    if (u.port && u.port !== "443") {
      throw Error(
        tx(
          "规则集地址在公共模式下仅允许默认 HTTPS 端口 443",
          "Ruleset URL only allows default HTTPS port 443 in public mode",
          locale,
        ),
      );
    }
    if (isRestrictedHost(u.hostname)) {
      throw Error(
        tx(
          "规则集地址指向受限或内网地址",
          "Ruleset URL points to a restricted or private address",
          locale,
        ),
      );
    }
  } else if (!["http:", "https:"].includes(u.protocol)) {
    throw Error(
      tx(
        "规则集地址须使用 HTTP 或 HTTPS",
        "Ruleset URL must use HTTP or HTTPS",
        locale,
      ),
    );
  }
  const afterScheme = raw.slice(u.protocol.length + 2);
  const rawAuthEnd = afterScheme.search(/[/?#\\]/);
  const rawPathAndRest = rawAuthEnd >= 0 ? afterScheme.slice(rawAuthEnd) : "";
  const rawPathOnly = rawPathAndRest.split(/[?#]/, 1)[0];
  let decodedRawPath;
  let decodedPath;
  try {
    decodedRawPath = decodeURIComponent(rawPathOnly);
    decodedPath = decodeURIComponent(u.pathname);
  } catch {
    throw Error(tx("规则集地址无效", "Invalid ruleset URL", locale));
  }
  const hasBadSegments = (p) =>
    p.includes("\\") || p.split("/").some((part) => part === ".." || part === ".");
  if (hasBadSegments(decodedRawPath) || hasBadSegments(decodedPath)) {
    throw Error(
      tx(
        "规则集地址不能包含非法路径片段",
        "Ruleset URL cannot contain invalid path segments",
        locale,
      ),
    );
  }
  return u.toString();
}

export function omitKeys(source, keys) {
  if (!source || typeof source !== "object") return {};
  const drop = new Set(keys);
  const out = {};
  for (const [k, v] of Object.entries(source)) {
    if (!drop.has(k)) out[k] = structuredClone(v);
  }
  return out;
}
