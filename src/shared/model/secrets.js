import { CLASH_DNS_POLICY_FIELDS } from "./clients.js";
import { clone } from "./defaults.js";

const SENSITIVE_KEY_PATTERN =
  "api[_-]?key|access[_-]?key|secret[_-]?key|client[_-]?secret|refresh[_-]?token|x[_-]?api[_-]?key|x[_-]?auth[_-]?token|proxy[_-]?authorization|set[_-]?cookie|cookie|private[_-]?key(?:[_-]?passphrase)?|pre[_-]?shared[_-]?key|preshared[_-]?key|header[_-]?protection[_-]?key|salamander[_-]?password|reality[_-]?mldsa65[_-]?seed|mldsa65[_-]?seed|tls[_-]?ech[_-]?server[_-]?keys|ech[_-]?server[_-]?keys|ca[_-]?p12|ca[_-]?passphrase|obfs[_-]?password|token|secret|password|passphrase|uuid|psk|users|accounts|authentication|authorization|auth(?:[_-]?str)?|credentials?|p12|pass";

const UUID_PATTERN = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const UUID_EXACT_RE = new RegExp(`^${UUID_PATTERN}$`, "i");

const SENSITIVE_GENERAL_URL_KEYS = [
  "geoxGeoip",
  "geoxGeosite",
  "geoxMmdb",
  "geoxAsn",
  "resourceParser",
  "resourceParserUrl",
  "geoipUrl",
  "ipasnUrl",
  "proxyTestUrl",
  "internetTestUrl",
  "networkCheckUrl",
  "profileImgUrl",
  "serverCheckUrl",
  "geoLocationChecker",
  "observatoryProbeUrl",
  "burstConnectivity",
];

export const SENSITIVE_TEXT_RE = new RegExp(
  `(?:^|[\\s,{[\\-_"'(?&])["']?(?:${SENSITIVE_KEY_PATTERN})["']?\\s*[:=]` +
    `|[a-z][a-z0-9+.-]*:\\/\\/[^\\s/@"']+:[^\\s/@"']+@` +
    `|\\bbearer\\s+\\S+` +
    `|(?:^|[\\s,{[])["']?clients["']?\\s*:` +
    `|(?:^|[\\s,{[])["']?decryption["']?\\s*[:=]\\s*["']?(?!none(?:["'\\s,}]|$))[^\\s"',}]+` +
    `|(?:^|[\\s,{[])["']?id["']?\\s*[:=]\\s*["']?${UUID_PATTERN}["']?`,
  "i",
);

const SENSITIVE_PEM_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i;
const SENSITIVE_INI_SECTION_RE =
  /^\s*\[(?:server_local|server_remote|proxy|remote\s+proxy)\]\s*$/im;
const SENSITIVE_PROXY_PROVIDERS_RE = /(?:^|[\s{,])["']?proxy-providers["']?\s*:/i;
const SENSITIVE_HEADER_LINE_RE =
  /^\s*(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|x-auth-token)\s*:/i;
const SENSITIVE_OBJECT_KEY_RE = new RegExp(
  `^(?:${SENSITIVE_KEY_PATTERN}|username|user|clients|proxy-providers)$`,
  "i",
);

const DNS_LIST_TEXT_KEYS = new Set([
  "servers",
  "nameservers",
  "defaultNameservers",
  "proxyNameservers",
  "directNameservers",
  "fallback",
]);

function stripSensitiveDnsText(value, allowCommaSplit = false) {
  if (typeof value !== "string" || !hasSensitiveText(value)) return value;
  if (value.includes("\n")) {
    const kept = value
      .split(/\r?\n/)
      .filter((row) => !hasSensitiveText(row))
      .join("\n");
    return hasSensitiveText(kept) ? "" : kept;
  }
  if (allowCommaSplit && value.includes(",")) {
    const kept = value
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part && !hasSensitiveText(part))
      .join(", ");
    return hasSensitiveText(kept) ? "" : kept;
  }
  return "";
}

export function hasSensitiveText(value) {
  return (
    typeof value === "string" &&
    (SENSITIVE_TEXT_RE.test(value) ||
      SENSITIVE_PEM_RE.test(value) ||
      SENSITIVE_INI_SECTION_RE.test(value) ||
      SENSITIVE_PROXY_PROVIDERS_RE.test(value))
  );
}

export function stripSensitiveObject(value) {
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    for (let idx = 0; idx < value.length; idx++) {
      const item = value[idx];
      if (item && typeof item === "object") stripSensitiveObject(item);
      else if (typeof item === "string" && hasSensitiveText(item)) {
        value[idx] = "";
      }
    }
    return value;
  }
  for (const [key, item] of Object.entries(value)) {
    if (SENSITIVE_OBJECT_KEY_RE.test(key)) {
      delete value[key];
      continue;
    }
    if (
      key.toLowerCase() === "decryption" &&
      typeof item === "string" &&
      item.trim() &&
      item.trim().toLowerCase() !== "none"
    ) {
      value[key] = "none";
      continue;
    }
    if (
      key.toLowerCase() === "id" &&
      typeof item === "string" &&
      UUID_EXACT_RE.test(item.trim())
    ) {
      delete value[key];
      continue;
    }
    if (item && typeof item === "object") {
      stripSensitiveObject(item);
    } else if (typeof item === "string" && hasSensitiveText(item)) {
      value[key] = "";
    }
  }
  return value;
}

function stripClientSecrets(rawClient) {
  if (!rawClient || typeof rawClient !== "object") return rawClient;
  const {
    nodes: _nodes,
    nodeOrder: _nodeOrder,
    nodeWarnings: _nodeWarnings,
    sectionOverrides: _sectionOverrides,
    advanced: _advanced,
    nativeExtensions: _nativeExtensions,
    nativeIni: _nativeIni,
    ...rest
  } = rawClient;
  const c = clone(rest);
  c.nodes = [];
  c.nodeWarnings = [];
  c.sectionOverrides = {};
  if (c.entryEnabled && typeof c.entryEnabled === "object" && !Array.isArray(c.entryEnabled)) {
    for (const key of Object.keys(c.entryEnabled)) {
      if (key.startsWith("nodes:")) delete c.entryEnabled[key];
    }
  }
  for (const entries of Object.values(c.nativeExtensionEntries || {})) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (hasSensitiveText(entry?.values)) entry.values = "";
    }
  }
  if (Array.isArray(c.groups)) {
    for (const g of c.groups) {
      if (!g || typeof g !== "object") continue;
      if ("password" in g) g.password = "";
      if ("obfsPassword" in g) g.obfsPassword = "";
      if ("uuid" in g) g.uuid = "";
      if ("username" in g) g.username = "";
      if ("privateKey" in g) g.privateKey = "";
      if ("preSharedKey" in g) g.preSharedKey = "";
      if ("headerProtectionKey" in g) g.headerProtectionKey = "";
      if (g.nativeObject && typeof g.nativeObject === "object") {
        stripSensitiveObject(g.nativeObject);
      }
      if (typeof g.url === "string" && hasSensitiveText(g.url)) {
        g.url = "";
      }
      if (hasSensitiveText(g.values)) {
        g.values = "";
      }
      if (typeof g.rewrite === "string" && hasSensitiveText(g.rewrite)) {
        g.rewrite = "";
      }
      if (typeof g.transportExtra === "string" && hasSensitiveText(g.transportExtra)) {
        g.transportExtra = "";
      }
    }
  }
  if (Array.isArray(c.ruleSources)) {
    for (const src of c.ruleSources) {
      if (!src || typeof src !== "object") continue;
      if (typeof src.url === "string" && hasSensitiveText(src.url)) src.url = "";
      if (typeof src.imgUrl === "string" && hasSensitiveText(src.imgUrl)) src.imgUrl = "";
    }
  }
  if (Array.isArray(c.rules)) {
    for (const rule of c.rules) {
      if (!rule || typeof rule !== "object") continue;
      if (rule.nativeRule && typeof rule.nativeRule === "object") {
        stripSensitiveObject(rule.nativeRule);
      }
      if (Array.isArray(rule.sources)) {
        for (const src of rule.sources) {
          if (!src || typeof src !== "object") continue;
          if (typeof src.url === "string" && hasSensitiveText(src.url)) src.url = "";
          if (typeof src.imgUrl === "string" && hasSensitiveText(src.imgUrl)) src.imgUrl = "";
        }
      }
      if (
        (rule.type === "custom" || rule.type === "user") &&
        typeof rule.values === "string" &&
        hasSensitiveText(rule.values)
      ) {
        rule.values = "";
      }
    }
  }
  if (c.general && typeof c.general === "object") {
    if ("updateUrl" in c.general) c.general.updateUrl = "";
    for (const key of SENSITIVE_GENERAL_URL_KEYS) {
      if (typeof c.general[key] === "string" && hasSensitiveText(c.general[key])) {
        c.general[key] = "";
      }
    }
  }
  if (c.panel && typeof c.panel === "object") {
    if ("secret" in c.panel) c.panel.secret = "";
    if (typeof c.panel.url === "string" && hasSensitiveText(c.panel.url)) {
      c.panel.url = "";
    }
    if (typeof c.panel.dohServer === "string" && hasSensitiveText(c.panel.dohServer)) {
      c.panel.dohServer = "";
    }
  }
  if (c.inbound) {
    if ("password" in c.inbound) c.inbound.password = "";
    if ("username" in c.inbound) c.inbound.username = "";
    if ("socksPassword" in c.inbound) c.inbound.socksPassword = "";
    if ("socksUsername" in c.inbound) c.inbound.socksUsername = "";
    if ("httpPassword" in c.inbound) c.inbound.httpPassword = "";
    if ("httpUsername" in c.inbound) c.inbound.httpUsername = "";
  }
  for (const listKey of ["inbounds", "listeners", "extraInbounds"]) {
    if (!Array.isArray(c[listKey])) continue;
    for (const item of c[listKey]) {
      if (!item || typeof item !== "object") continue;
      for (const secretField of [
        "password",
        "username",
        "secretKey",
        "salamanderPassword",
        "realityPrivateKey",
        "realityMldsa65Seed",
        "tlsEchServerKeys",
      ]) {
        if (secretField in item) item[secretField] = "";
      }
      if (
        typeof item.decryption === "string" &&
        item.decryption.trim() &&
        item.decryption.trim() !== "none"
      ) {
        item.decryption = "none";
      }
      if (Array.isArray(item.users)) {
        for (const u of item.users) {
          if (!u || typeof u !== "object") continue;
          if ("uuid" in u) u.uuid = "";
          if ("password" in u) u.password = "";
          if ("auth" in u) u.auth = "";
        }
      }
      if (Array.isArray(item.peers)) {
        for (const peer of item.peers) {
          if (!peer || typeof peer !== "object") continue;
          if ("preSharedKey" in peer) peer.preSharedKey = "";
        }
      }
      if (typeof item.masqueradeUrl === "string" && hasSensitiveText(item.masqueradeUrl)) {
        item.masqueradeUrl = "";
      }
      if (typeof item.masqueradeHeaders === "string" && item.masqueradeHeaders.trim()) {
        item.masqueradeHeaders = item.masqueradeHeaders
          .split(/\r?\n/)
          .filter((row) => !hasSensitiveText(row) && !SENSITIVE_HEADER_LINE_RE.test(row))
          .join("\n");
      }
      if (item.native && typeof item.native === "object") {
        stripSensitiveObject(item.native);
      }
      if (hasSensitiveText(item.values)) item.values = "";
    }
  }
  if (c.dns && typeof c.dns === "object") {
    for (const [key, val] of Object.entries(c.dns)) {
      if (typeof val === "string") {
        c.dns[key] = stripSensitiveDnsText(val, DNS_LIST_TEXT_KEYS.has(key));
      }
    }
    if (Array.isArray(c.dns.servers)) {
      for (const srv of c.dns.servers) {
        if (!srv || typeof srv !== "object") continue;
        if (srv.native && typeof srv.native === "object") {
          stripSensitiveObject(srv.native);
        }
        for (const field of ["address", "server", "path", "predefined", "hostsPath"]) {
          if (typeof srv[field] === "string") {
            srv[field] = stripSensitiveDnsText(srv[field], false);
          }
        }
      }
    }
    for (const [key] of CLASH_DNS_POLICY_FIELDS) {
      if (!Array.isArray(c.dns[key])) continue;
      for (const pol of c.dns[key]) {
        if (!pol || typeof pol !== "object") continue;
        if (typeof pol.servers === "string") {
          pol.servers = stripSensitiveDnsText(pol.servers, true);
        }
        if (typeof pol.domains === "string") {
          pol.domains = stripSensitiveDnsText(pol.domains, true);
        }
      }
    }
    if (Array.isArray(c.dns.rules)) {
      for (const rule of c.dns.rules) {
        if (!rule || typeof rule !== "object") continue;
        if (rule.nativeRule && typeof rule.nativeRule === "object") {
          stripSensitiveObject(rule.nativeRule);
        }
        if (typeof rule.values === "string" && hasSensitiveText(rule.values)) {
          rule.values = "";
        }
      }
    }
  }
  if (c.nativeBase && typeof c.nativeBase === "object") {
    stripSensitiveObject(c.nativeBase);
  }
  if (
    c.remoteProviders &&
    typeof c.remoteProviders === "object" &&
    !Array.isArray(c.remoteProviders)
  ) {
    for (const opt of Object.values(c.remoteProviders)) {
      if (!opt || typeof opt !== "object") continue;
      if (typeof opt.headers === "string" && opt.headers.trim()) {
        opt.headers = opt.headers
          .split(/\r?\n/)
          .filter((row) => !hasSensitiveText(row) && !SENSITIVE_HEADER_LINE_RE.test(row))
          .join("\n");
      }
      if (hasSensitiveText(opt.extraParams)) opt.extraParams = "";
      if (hasSensitiveText(opt.userAgent)) opt.userAgent = "";
    }
  }
  if (c.mitm) {
    c.mitm.p12 = "";
    c.mitm.passphrase = "";
  }
  return c;
}

export function stripSecrets(project) {
  if (!project || typeof project !== "object") return clone(project);
  const {
    subscriptions: rawSubscriptions,
    clients: rawClients,
    customTemplates: rawCustomTemplates,
    ...rest
  } = project;
  const p = clone(rest);
  p.subscriptions = (rawSubscriptions || []).map((s) => {
    if (!s || typeof s !== "object") return s;
    const {
      url: _url,
      nodes: _nodes,
      nodesByClient: _nodesByClient,
      liveNodesByClient: _liveNodes,
      warnings: _warnings,
      info: _info,
      ...subRest
    } = s;
    return {
      ...clone(subRest),
      url: "",
      nodesByClient: {},
    };
  });
  p.clients = Object.fromEntries(
    Object.entries(rawClients || {}).map(([id, client]) => [
      id,
      stripClientSecrets(client),
    ]),
  );
  if (Array.isArray(rawCustomTemplates)) {
    p.customTemplates = rawCustomTemplates.map((t) => {
      if (!t || typeof t !== "object") return t;
      const { config, ...tplRest } = t;
      return {
        ...clone(tplRest),
        config: publicTemplate(config),
      };
    });
  }
  return p;
}

export function publicTemplate(c) {
  return stripSecrets({ clients: { x: c }, subscriptions: [] }).clients.x;
}
