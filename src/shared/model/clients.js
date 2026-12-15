import { getLocale, isEnglish, tx } from "../i18n.js";

export const CLIENTS = {
  clash: { name: "Clash", ext: "yaml", mitm: false, ruleSetNames: true, remoteSubscriptions: true },
  singbox: { name: "sing-box", ext: "json", mitm: false, ruleSetNames: true },
  "singbox-lx": {
    name: "sing-box-lx",
    ext: "json",
    mitm: false,
    ruleSetNames: true,
    parent: "singbox",
  },
  xray: { name: "Xray", ext: "json", mitm: false },
  loon: { name: "Loon", ext: "conf", mitm: true, ruleSetNames: true, remoteSubscriptions: true },
  quantumultx: {
    name: "Quantumult X",
    ext: "conf",
    mitm: true,
    ruleSetNames: true,
    remoteSubscriptions: true,
  },
  shadowrocket: { name: "Shadowrocket", ext: "conf", mitm: true, optionalSubscriptionNodes: true },
};

export const UI_CLIENTS = Object.freeze(
  Object.fromEntries(Object.entries(CLIENTS).filter(([, meta]) => !meta.parent)),
);

export function isSingboxClient(client) {
  return client === "singbox" || client === "singbox-lx";
}

export function isSingboxLx(client) {
  return client === "singbox-lx";
}

export function uiClientId(client) {
  return Object.hasOwn(CLIENTS, client) ? CLIENTS[client].parent || client : client;
}

export function clientVariants(client) {
  const base = uiClientId(client);
  const list = Object.entries(CLIENTS)
    .filter(([id, meta]) => id === base || meta.parent === base)
    .map(([id]) => id);
  return list.length > 1 ? list : [];
}

export function supportsRemoteSubscriptions(client) {
  return Object.hasOwn(CLIENTS, client) && CLIENTS[client].remoteSubscriptions === true;
}

export function usesRemoteSubscriptions(client, config) {
  return supportsRemoteSubscriptions(client) && config?.inlineNodes !== true;
}

export function supportsOptionalSubscriptionNodes(client) {
  return Object.hasOwn(CLIENTS, client) && CLIENTS[client].optionalSubscriptionNodes === true;
}

export function excludesSubscriptionNodes(client, config) {
  return supportsOptionalSubscriptionNodes(client) && config?.excludeSubscriptionNodes === true;
}

export function embedsSubscriptionNodes(client, config) {
  return !usesRemoteSubscriptions(client, config) && !excludesSubscriptionNodes(client, config);
}

export const REPOS = [
  {
    id: "meta",
    label: "MetaCubeX · meta",
    owner: "MetaCubeX",
    repo: "meta-rules-dat",
    branch: "meta",
    prefix: "",
  },
  {
    id: "sing",
    label: "MetaCubeX · sing",
    owner: "MetaCubeX",
    repo: "meta-rules-dat",
    branch: "sing",
    prefix: "",
  },
  {
    id: "karing",
    label: "KaringX · ACL4SSR",
    owner: "KaringX",
    repo: "karing-ruleset",
    branch: "sing",
    prefix: "ACL4SSR/",
  },
  {
    id: "acl",
    label: "ACL4SSR · Ruleset",
    owner: "ACL4SSR",
    repo: "ACL4SSR",
    branch: "master",
    prefix: "Clash/Ruleset/",
  },
];

const RULE_TYPES = {
  ruleset: "远程规则集",
  domain_suffix: "域名后缀",
  domain: "域名",
  domain_keyword: "域名关键词",
  domain_regex: "域名正则",
  geosite: "GeoSite 分类",
  ip_cidr: "IP CIDR",
  port: "端口",
  source_ip: "源 IP",
  source_port: "源端口",
  user: "用户邮箱",
  process_name: "进程名称",
  network: "网络类型",
  protocol: "协议",
  inbound_tag: "入站标签",
  clash_mode: "客户端模式",
  geoip: "GeoIP 国家代码",
  user_agent: "User-Agent",
  all: "全部流量",
  native: "原生规则",
  custom: "自定义配置",
};

const RULE_TYPES_EN = {
  ruleset: "Remote Ruleset",
  domain_suffix: "Domain Suffix",
  domain: "Exact Domain",
  domain_keyword: "Domain Keyword",
  domain_regex: "Domain Regex",
  geosite: "GeoSite Category",
  ip_cidr: "IP CIDR",
  port: "Port",
  source_ip: "Source IP",
  source_port: "Source Port",
  user: "User Email",
  process_name: "Process Name",
  network: "Network",
  protocol: "Protocol",
  inbound_tag: "Inbound Tag",
  clash_mode: "Client Mode",
  geoip: "GeoIP Country Code",
  user_agent: "User-Agent",
  all: "All Traffic",
  native: "Native Rule",
  custom: "Custom Config",
};

export const SINGBOX_SNIFF_PROTOCOLS = [
  "http",
  "tls",
  "quic",
  "dns",
  "stun",
  "bittorrent",
  "dtls",
  "ssh",
  "rdp",
  "ntp",
];

export const SINGBOX_LX_EXTRA_SNIFF_PROTOCOLS = [
  "wireguard",
  "openvpn",
  "ike",
  "tailscale",
  "sip",
];

export function singboxSniffProtocols(client = "singbox") {
  return isSingboxLx(client)
    ? [...SINGBOX_SNIFF_PROTOCOLS, ...SINGBOX_LX_EXTRA_SNIFF_PROTOCOLS]
    : SINGBOX_SNIFF_PROTOCOLS;
}

export const XRAY_SNIFF_PROTOCOLS = [
  "http",
  "tls",
  "quic",
  "fakedns",
  "fakedns+others",
];

export const SUBSCRIPTION_ALL_ID = "__all__";
export const SUBSCRIPTION_MANUAL_ID = "__manual__";

export const SINGBOX_OUTBOUND_TYPES = [
  ["select", "selector（手动选择）"],
  ["url-test", "urltest（自动测速）"],
  ["direct", "direct（直连出站）"],
  ["socks", "socks（SOCKS 代理）"],
  ["http", "http（HTTP 代理）"],
  ["shadowsocks", "shadowsocks"],
  ["vmess", "vmess"],
  ["trojan", "trojan"],
  ["vless", "vless"],
  ["hysteria2", "hysteria2"],
  ["tuic", "tuic"],
  ["anytls", "anytls"],
  ["shadowtls", "shadowtls"],
  ["hysteria", "hysteria"],
  ["ssh", "ssh"],
  ["tor", "tor"],
  ["naive", "naive"],
  ["bridge", "bridge"],
  ["tailcat", "tailcat"],
  ["custom", "自定义 JSON 出站"],
];

const SINGBOX_OUTBOUND_TYPES_EN = [
  ["select", "Manual Selector"],
  ["url-test", "Auto Latency Test"],
  ["direct", "Direct Outbound"],
  ["socks", "SOCKS Proxy"],
  ["http", "HTTP Proxy"],
  ["shadowsocks", "Shadowsocks"],
  ["vmess", "VMess"],
  ["trojan", "Trojan"],
  ["vless", "VLESS"],
  ["hysteria2", "Hysteria2"],
  ["tuic", "TUIC"],
  ["anytls", "AnyTLS"],
  ["shadowtls", "ShadowTLS"],
  ["hysteria", "Hysteria"],
  ["ssh", "SSH"],
  ["tor", "Tor"],
  ["naive", "Naive"],
  ["bridge", "Bridge"],
  ["tailcat", "Tailcat"],
  ["custom", "Custom JSON Outbound"],
];

const SINGBOX_LX_OUTBOUND_TYPES = [
  ["chain", "chain（代理链）"],
  ["masque", "masque（MASQUE / WARP）"],
  ["trusttunnel", "trusttunnel（TrustTunnel）"],
  ["wireguard", "wireguard（WireGuard / AmneziaWG）"],
  ["impair", "impair（网络损伤测试）"],
];

const SINGBOX_LX_OUTBOUND_TYPES_EN = [
  ["chain", "Proxy Chain"],
  ["masque", "MASQUE / WARP"],
  ["trusttunnel", "TrustTunnel"],
  ["wireguard", "WireGuard / AmneziaWG"],
  ["impair", "Network Impair"],
];

export function singboxOutboundTypes(locale = getLocale(), client = "singbox") {
  const base = isEnglish(locale) ? SINGBOX_OUTBOUND_TYPES_EN : SINGBOX_OUTBOUND_TYPES;
  if (!isSingboxLx(client)) return base;
  const lx = isEnglish(locale) ? SINGBOX_LX_OUTBOUND_TYPES_EN : SINGBOX_LX_OUTBOUND_TYPES;
  return [...base.slice(0, -1), ...lx, base.at(-1)];
}

export const SINGBOX_GROUP_TYPES = new Set(["select", "url-test"]);

export const SINGBOX_ROUTE_ACTIONS = [
  ["route", "route（路由出站）"],
  ["reject", "reject（拒绝连接）"],
  ["hijack-dns", "hijack-dns（劫持 DNS）"],
  ["sniff", "sniff（协议嗅探）"],
  ["resolve", "resolve（域名解析）"],
  ["route-options", "route-options（路由选项）"],
  ["bypass", "bypass（绕过出站）"],
];

const SINGBOX_ROUTE_ACTIONS_EN = [
  ["route", "Route to Outbound"],
  ["reject", "Reject Connection"],
  ["hijack-dns", "Hijack DNS"],
  ["sniff", "Protocol Sniff"],
  ["resolve", "Resolve Domain"],
  ["route-options", "Route Options"],
  ["bypass", "Bypass Outbound"],
];

export function singboxRouteActions(locale = getLocale()) {
  return isEnglish(locale) ? SINGBOX_ROUTE_ACTIONS_EN : SINGBOX_ROUTE_ACTIONS;
}

export const SINGBOX_DNS_ACTIONS = [
  ["route", "route（转发解析）"],
  ["evaluate", "evaluate（评估响应）"],
  ["reject", "reject（拒绝查询）"],
  ["route-options", "route-options（解析选项）"],
  ["predefined", "predefined（预定义应答）"],
];

const SINGBOX_DNS_ACTIONS_EN = [
  ["route", "Forward Query"],
  ["evaluate", "Evaluate Response"],
  ["reject", "Reject Query"],
  ["route-options", "Query Options"],
  ["predefined", "Predefined Answer"],
];

export function singboxDnsActions(locale = getLocale()) {
  return isEnglish(locale) ? SINGBOX_DNS_ACTIONS_EN : SINGBOX_DNS_ACTIONS;
}

export function singboxRuleAction(rule) {
  if (rule?.action) return String(rule.action);
  if (rule?.policy === "REJECT") return "reject";
  if (rule?.action !== "" && rule?.nativeRule?.action)
    return String(rule.nativeRule.action);
  return "route";
}

export const SINGBOX_INBOUND_TYPES = [
  ["mixed", "Mixed（HTTP + SOCKS）"],
  ["tun", "TUN 虚拟网卡"],
  ["socks", "SOCKS5"],
  ["http", "HTTP"],
  ["direct", "Direct 端口转发"],
  ["redirect", "Redirect（Linux）"],
  ["tproxy", "TProxy（Linux）"],
];

const SINGBOX_INBOUND_TYPES_EN = [
  ["mixed", "Mixed (HTTP + SOCKS)"],
  ["tun", "TUN Virtual Interface"],
  ["socks", "SOCKS5"],
  ["http", "HTTP"],
  ["direct", "Direct Port Forward"],
  ["redirect", "Redirect (Linux)"],
  ["tproxy", "TProxy (Linux)"],
];

const SINGBOX_LX_INBOUND_TYPES = [
  ["trusttunnel", "TrustTunnel（H2 / H3）"],
];

const SINGBOX_LX_INBOUND_TYPES_EN = [
  ["trusttunnel", "TrustTunnel (H2 / H3)"],
];

export function singboxInboundTypes(locale = getLocale(), client = "singbox") {
  const base = isEnglish(locale) ? SINGBOX_INBOUND_TYPES_EN : SINGBOX_INBOUND_TYPES;
  if (!isSingboxLx(client)) return base;
  const lx = isEnglish(locale) ? SINGBOX_LX_INBOUND_TYPES_EN : SINGBOX_LX_INBOUND_TYPES;
  return [...base, ...lx];
}

export const CLASH_DNS_POLICY_FIELDS = [
  ["policies", "nameserver-policy"],
  ["proxyPolicies", "proxy-server-nameserver-policy"],
];

export const CLASH_LISTENER_TYPES = [
  ["mixed", "Mixed（HTTP + SOCKS）"],
  ["socks", "SOCKS5"],
  ["http", "HTTP"],
  ["redir", "Redir（Linux）"],
  ["tproxy", "TProxy（Linux）"],
  ["tunnel", "Tunnel 端口转发"],
];

const CLASH_LISTENER_TYPES_EN = [
  ["mixed", "Mixed (HTTP + SOCKS)"],
  ["socks", "SOCKS5"],
  ["http", "HTTP"],
  ["redir", "Redir (Linux)"],
  ["tproxy", "TProxy (Linux)"],
  ["tunnel", "Tunnel Port Forward"],
];

export function clashListenerTypes(locale = getLocale()) {
  return isEnglish(locale) ? CLASH_LISTENER_TYPES_EN : CLASH_LISTENER_TYPES;
}

export const XRAY_SERVER_INBOUND_PROTOCOLS = new Set([
  "vless",
  "vmess",
  "trojan",
  "shadowsocks",
  "hysteria",
  "wireguard",
]);

export const XRAY_EXTRA_INBOUND_TYPES = [
  ["vless", "VLESS 服务端入站"],
  ["trojan", "Trojan 服务端入站"],
  ["shadowsocks", "Shadowsocks / SS-2022 入站"],
  ["hysteria", "Hysteria2 服务端入站"],
  ["vmess", "VMess 服务端入站"],
  ["wireguard", "WireGuard 服务端入站"],
  ["socks", "SOCKS5 本地入站"],
  ["http", "HTTP 本地入站"],
  ["tunnel", "Tunnel / 端口转发"],
];

const XRAY_EXTRA_INBOUND_TYPES_EN = [
  ["vless", "VLESS Server Inbound"],
  ["trojan", "Trojan Server Inbound"],
  ["shadowsocks", "Shadowsocks / SS-2022 Inbound"],
  ["hysteria", "Hysteria2 Server Inbound"],
  ["vmess", "VMess Server Inbound"],
  ["wireguard", "WireGuard Server Inbound"],
  ["socks", "SOCKS5 Local Inbound"],
  ["http", "HTTP Local Inbound"],
  ["tunnel", "Tunnel / Port Forward"],
];

export function xrayExtraInboundTypes(locale = getLocale()) {
  return isEnglish(locale) ? XRAY_EXTRA_INBOUND_TYPES_EN : XRAY_EXTRA_INBOUND_TYPES;
}

const ruleFields = {
  ruleset: "RULE-SET",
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
  native: "native",
};

export function ruleTypeField(type, client) {
  if (type === "custom") return Object.hasOwn(CLIENTS, client) ? CLIENTS[client].ext.toUpperCase() : "CUSTOM";
  if (type === "all") return "*";
  const qxFields = {
    domain: "host",
    domain_suffix: "host-suffix",
    domain_keyword: "host-keyword",
    ip_cidr: "ip-cidr / ip6-cidr",
    port: "dest-port",
    geoip: "geoip",
    user_agent: "user-agent",
    ruleset: "filter_remote",
  };
  const xrayFields = {
    domain: "full:",
    domain_suffix: "domain",
    domain_keyword: "keyword",
    domain_regex: "regexp:",
    geosite: "geosite:",
    geoip: "geoip:",
    ip_cidr: "ip",
    port: "port",
    source_ip: "sourceIP",
    source_port: "sourcePort",
    network: "network",
    protocol: "protocol",
    inbound_tag: "inboundTag",
    user: "user",
    process_name: "process",
  };
  if (isSingboxClient(client)) return type === "ruleset" ? "rule_set" : type;
  if (client === "xray") return xrayFields[type] || type;
  if (client === "quantumultx") return qxFields[type] || ruleFields[type] || type;
  if ((client === "loon" || client === "shadowrocket") && type === "port") return "DEST-PORT";
  return ruleFields[type] || type;
}

const normalizeRuleToken = (value) =>
  String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

export function ruleTypeLabel(type, client, locale = getLocale()) {
  if (isEnglish(locale)) {
    if (type === "custom") return "Custom " + (Object.hasOwn(CLIENTS, client) ? CLIENTS[client].ext.toUpperCase() : "Config");
    if (type === "all") return "All Traffic (Unconditional)";
    return RULE_TYPES_EN[type] || type;
  }
  if (type === "custom") return "自定义 " + (Object.hasOwn(CLIENTS, client) ? CLIENTS[client].ext.toUpperCase() : "CUSTOM");
  if (type === "all") return "全部流量（无匹配条件）";
  const field = ruleTypeField(type, client);
  const desc = RULE_TYPES[type] || type;
  if (
    !desc ||
    normalizeRuleToken(field) === normalizeRuleToken(desc) ||
    (type === "ip_cidr" && client === "quantumultx")
  ) {
    return field;
  }
  return field + "（" + desc + "）";
}

export function ruleTypesFor(client, locale = getLocale()) {
  if (client === "xray") {
    return [
      "domain_suffix",
      "domain",
      "domain_keyword",
      "domain_regex",
      "geosite",
      "geoip",
      "ip_cidr",
      "port",
      "source_ip",
      "source_port",
      "network",
      "protocol",
      "inbound_tag",
      "user",
      "process_name",
    ].map((type) => [type, ruleTypeLabel(type, client, locale)]);
  }
  const supported = [
    "ruleset",
    "domain_suffix",
    "domain",
    "domain_keyword",
    "ip_cidr",
    "port",
  ];
  if (client === "clash" || isSingboxClient(client)) {
    supported.push("domain_regex", "process_name", "network", "protocol");
  }
  if (client === "clash") supported.push("geosite");
  if (isSingboxClient(client)) supported.push("clash_mode");
  if (!isSingboxClient(client)) supported.push("geoip");
  if (["loon", "shadowrocket", "quantumultx"].includes(client))
    supported.push("user_agent");
  return supported.map((type) => [type, ruleTypeLabel(type, client, locale)]);
}

export const BUILTIN_TEMPLATE_NAMES = Object.freeze({
  routing: "完整分流+去广告",
  simple: "默认分流",
  "client-tun": "TUN 透明代理",
  "server-reality": "VLESS + Vision + REALITY",
  "server-xhttp": "VLESS + XHTTP + REALITY",
  "server-hysteria2": "Hysteria2 服务端",
  "server-ss2022": "Shadowsocks-2022 服务端",
});

export const BUILTIN_TEMPLATE_NAMES_EN = Object.freeze({
  routing: "Full Routing + AdBlock",
  simple: "Default Routing",
  "client-tun": "TUN Transparent Proxy",
  "server-reality": "VLESS + Vision + REALITY",
  "server-xhttp": "VLESS + XHTTP + REALITY",
  "server-hysteria2": "Hysteria2 Server",
  "server-ss2022": "Shadowsocks-2022 Server",
});

export function templateDisplayName(templateId, fallbackName = "", locale = getLocale()) {
  const en = isEnglish(locale);
  if (Object.hasOwn(BUILTIN_TEMPLATE_NAMES, templateId)) {
    return en ? BUILTIN_TEMPLATE_NAMES_EN[templateId] : BUILTIN_TEMPLATE_NAMES[templateId];
  }
  if (!fallbackName || (templateId === "custom" && fallbackName === "自定义配置")) {
    return tx("自定义配置", "Custom Config", locale);
  }
  return fallbackName;
}

export function backendDisplayName(backend, locale = getLocale()) {
  if (!backend) return tx("内置后端", "Built-in Backend", locale);
  const name = typeof backend === "string" ? backend : backend.name;
  const isBuiltin = typeof backend === "object" && (backend.id === "local" || backend.id === "builtin" || backend.url === "");
  if ((isBuiltin || !name) && (!name || name === "内置后端")) {
    return tx("内置后端", "Built-in Backend", locale);
  }
  return name;
}

export function templatesFor(client, locale = getLocale()) {
  const en = isEnglish(locale);
  if (client === "xray") {
    const clientGroupLabel = en ? "Client Presets" : "客户端预设";
    const serverGroupLabel = en ? "Server Presets" : "服务端预设";
    return [
      {
        id: "simple",
        group: "client",
        groupLabel: clientGroupLabel,
        name: en ? BUILTIN_TEMPLATE_NAMES_EN.simple : BUILTIN_TEMPLATE_NAMES.simple,
        description: en
          ? "Clean SOCKS5/HTTP local proxy with Real-IP routing and direct LAN/CN bypass."
          : "精简本地 SOCKS5 / HTTP 代理，Real-IP 路由与局域网/国内直连，开箱即用。",
        icon: "globe",
        tags: en ? ["Client", "Starter"] : ["客户端", "基础"],
      },
      {
        id: "routing",
        group: "client",
        groupLabel: clientGroupLabel,
        name: en ? BUILTIN_TEMPLATE_NAMES_EN.routing : BUILTIN_TEMPLATE_NAMES.routing,
        description: en
          ? "FakeDNS + split DoH DNS with ad blocking, private bypass, and CN GeoSite/GeoIP routing."
          : "内置 FakeDNS 与分流 DoH，含广告拦截、私网直连和国内外 GeoSite/GeoIP 完整分流。",
        icon: "route",
        tags: en ? ["Client", "FakeDNS", "AdBlock"] : ["客户端", "FakeDNS", "去广告"],
      },
      {
        id: "client-tun",
        group: "client",
        groupLabel: clientGroupLabel,
        name: en ? BUILTIN_TEMPLATE_NAMES_EN["client-tun"] : BUILTIN_TEMPLATE_NAMES["client-tun"],
        description: en
          ? "Native Xray TUN transparent proxy with automatic routing table, outbound binding, and DNS hijack."
          : "原生 Xray TUN 透明代理，自动接管路由表、物理网卡防环回与 DNS 劫持分流。",
        icon: "shield",
        tags: en ? ["Client", "TUN"] : ["客户端", "TUN"],
      },
      {
        id: "server-reality",
        group: "server",
        groupLabel: serverGroupLabel,
        name: en ? BUILTIN_TEMPLATE_NAMES_EN["server-reality"] : BUILTIN_TEMPLATE_NAMES["server-reality"],
        description: en
          ? "Zero-certificate VLESS + XTLS Vision + REALITY server with private IP and BitTorrent blocking."
          : "免证书 VLESS + XTLS Vision + REALITY 服务端，默认直连出站并拦截私网与 BT 流量。",
        icon: "server",
        tags: en ? ["Server", "REALITY"] : ["服务端", "REALITY"],
      },
      {
        id: "server-xhttp",
        group: "server",
        groupLabel: serverGroupLabel,
        name: en ? BUILTIN_TEMPLATE_NAMES_EN["server-xhttp"] : BUILTIN_TEMPLATE_NAMES["server-xhttp"],
        description: en
          ? "Next-gen VLESS + XHTTP + REALITY server supporting H2/H3 multiplexing and CDN-friendly split transport."
          : "新一代 VLESS + XHTTP + REALITY 服务端，支持 H2/H3 传输与抗干扰分流。",
        icon: "server",
        tags: en ? ["Server", "XHTTP"] : ["服务端", "XHTTP"],
      },
      {
        id: "server-hysteria2",
        group: "server",
        groupLabel: serverGroupLabel,
        name: en ? BUILTIN_TEMPLATE_NAMES_EN["server-hysteria2"] : BUILTIN_TEMPLATE_NAMES["server-hysteria2"],
        description: en
          ? "High-throughput Hysteria2 QUIC/UDP server with TLS and HTTP/3 masquerade."
          : "高速 Hysteria2 QUIC/UDP 服务端，配置 TLS 证书与 HTTP/3 伪装回落。",
        icon: "server",
        tags: en ? ["Server", "QUIC"] : ["服务端", "QUIC"],
      },
      {
        id: "server-ss2022",
        group: "server",
        groupLabel: serverGroupLabel,
        name: en ? BUILTIN_TEMPLATE_NAMES_EN["server-ss2022"] : BUILTIN_TEMPLATE_NAMES["server-ss2022"],
        description: en
          ? "Lightweight Shadowsocks-2022 (2022-blake3-aes-128-gcm) TCP/UDP server ideal for relay or landing nodes."
          : "轻量 Shadowsocks-2022（2022-blake3-aes-128-gcm）服务端，适合中转与落地节点。",
        icon: "server",
        tags: en ? ["Server", "SS-2022"] : ["服务端", "SS-2022"],
      },
    ];
  }
  return [
    {
      id: "routing",
      name: en ? BUILTIN_TEMPLATE_NAMES_EN.routing : BUILTIN_TEMPLATE_NAMES.routing,
      description: en
        ? "Routes traffic by local network, domain, and GeoIP rules with ad blocking."
        : "按本地网络、域名和地理规则选择出口，并拦截广告。",
      icon: "route",
      tags: en ? ["Policy Groups", "Routing Rules"] : ["策略组", "分流规则"],
    },
    {
      id: "simple",
      name: en ? BUILTIN_TEMPLATE_NAMES_EN.simple : BUILTIN_TEMPLATE_NAMES.simple,
      description: en
        ? "Streamlined local, domain, and GeoIP routing ready out of the box."
        : "按本地网络、域名和地理规则精简分流，开箱即用。",
      icon: "globe",
      tags: en ? ["Starter"] : ["基础配置"],
    },
  ];
}

export function isBuiltinTemplateFor(client, mode) {
  return (
    Object.hasOwn(CLIENTS, client) &&
    templatesFor(client).some((template) => template.id === mode)
  );
}

export function selectedTemplate(project, locale = getLocale()) {
  const { client, clients, customTemplates } = project;
  const id = clients && Object.hasOwn(clients, client) ? clients[client]?.templateId : undefined;
  return (
    templatesFor(client, locale).find((template) => template.id === id) ??
    customTemplates.find(
      (template) => template.id === id && template.client === client,
    )
  );
}

export function extractUrlExtension(url) {
  try {
    const pathname = new URL(String(url || "").trim()).pathname;
    const file = pathname.split("/").filter(Boolean).at(-1) || "";
    const dot = file.lastIndexOf(".");
    if (dot <= 0 || dot === file.length - 1) return "";
    const ext = file.slice(dot + 1).toLowerCase();
    return /^[a-z0-9]{1,10}$/.test(ext) ? ext : "";
  } catch {
    return "";
  }
}

export function buildRuleSourceFromUrl(rawUrl, client, overrides = {}) {
  const url = String(rawUrl || "").trim();
  let pathname = "";
  let filename = "";
  try {
    const u = new URL(url);
    pathname = u.pathname.replace(/^\/+/, "");
    filename = pathname.split("/").filter(Boolean).at(-1) || u.hostname || "";
  } catch {
    pathname = url;
    filename = url.split("/").filter(Boolean).at(-1) || "";
  }
  const ext =
    overrides.ext !== undefined && overrides.ext !== null
      ? String(overrides.ext)
      : extractUrlExtension(url);
  const stem = filename.replace(/\.[^.]+$/, "").trim();
  const rawTag = String(overrides.tag || stem || "").trim();
  const tag = rawTag || fileTag({ url: url || "custom" });
  const name = String(overrides.name || rawTag || filename || tag).trim();
  const path = overrides.path || pathname || tag;
  const inferredBehavior =
    client === "clash" && !overrides.behavior && ext.toLowerCase() === "mrs"
      ? (() => {
          const b = inferBehavior(path);
          return b === "classical" ? "domain" : b;
        })()
      : undefined;
  return {
    ...overrides,
    tag,
    name,
    path,
    ext,
    url,
    ...(inferredBehavior ? { behavior: inferredBehavior } : {}),
  };
}

export function compatible(file, client) {
  const ext = String(file?.ext ?? "").trim().toLowerCase();
  if (!ext) return true;
  if (client === "clash")
    return ["mrs", "yaml", "yml", "list", "txt", "conf"].includes(ext);
  if (isSingboxClient(client)) return ["srs", "json"].includes(ext);
  return ["list", "txt", "conf"].includes(ext);
}

export function fileTag(file) {
  if (file?.tag) return file.tag;
  const url = String(file?.url || "");
  let h = 2166136261;
  for (const c of url) {
    h ^= c.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return "rs_" + (h >>> 0).toString(36);
}

export function configuredRuleSources(config) {
  const files = new Map();
  const mergeSource = (source) => {
    if (!source || typeof source !== "object" || !source.url) return;
    let pathname = "";
    try {
      pathname = new URL(source.url).pathname;
    } catch {
      return;
    }
    const ext =
      source.ext !== undefined && source.ext !== null
        ? String(source.ext)
        : extractUrlExtension(source.url);
    const key = source.tag || source.url;
    const prev = files.get(key) || [...files.values()].find((item) => item.url === source.url);
    const finalKey = prev ? prev.tag || prev.url : key;
    files.set(finalKey, {
      ...prev,
      ...source,
      name:
        source.name ||
        source.tag ||
        prev?.name ||
        pathname.split("/").filter(Boolean).at(-1) ||
        finalKey,
      path: source.path || prev?.path || pathname.replace(/^\/+/, ""),
      ext,
    });
  };
  if (Array.isArray(config?.ruleSources)) {
    for (const source of config.ruleSources) mergeSource(source);
  }
  for (const source of [
    ...(config?.nativeBase?.ruleProviders || []),
    ...(config?.nativeBase?.route?.rule_set || []),
    ...(config?.rules || []).flatMap((rule) => rule.sources || []),
  ]) {
    if (Array.isArray(config?.ruleSources)) {
      const tag = String(source?.tag || "").trim();
      const url = String(source?.url || "").trim();
      if (
        (tag && files.has(tag)) ||
        (url && [...files.values()].some((item) => item.url === url))
      ) {
        continue;
      }
    }
    mergeSource(source);
  }
  return [...files.values()];
}

export function inferBehavior(path) {
  if (/(^|\/)(geoip|ipcidr|ip)\//i.test(path)) return "ipcidr";
  if (/(^|\/)(geosite|domain)\//i.test(path)) return "domain";
  return "classical";
}
