import YAML from 'yaml';
import {
  CLIENTS,
  SUBSCRIPTION_MANUAL_ID,
  embedsSubscriptionNodes,
  excludesSubscriptionNodes,
  isSingboxClient,
} from '../shared/model/clients.js';
import { onlyManualNodes, withoutRemoteNodes } from '../shared/model/entries.js';
import { isObjectConfig } from '../shared/section-meta.js';
import { mergeNodes, parseNodes } from '../shared/compiler/nodes.js';
import { clashToXray } from '../shared/xray.js';
import { PROXY_UTILS_SHA256 } from './proxy-utils-meta.mjs';
import { upstreamUrl } from './upstream-policy.mjs';

const targets = {
  clash: 'ClashMeta',
  singbox: 'sing-box',
  'singbox-lx': 'sing-box',
  loon: 'Loon',
  quantumultx: 'QX',
  shadowrocket: 'Surge',
};
const statKeys = ['upload', 'download', 'total', 'expire'];
let utilityPromise;
let loadNodeUpstreamRequest;

async function defaultUpstreamRequest(target, opts) {
  loadNodeUpstreamRequest ??= import(new URL('./upstream.mjs', import.meta.url).href)
    .then((mod) => mod.upstreamRequest)
    .catch((error) => {
      loadNodeUpstreamRequest = undefined;
      throw error;
    });
  const upstreamRequest = await loadNodeUpstreamRequest;
  return upstreamRequest(target, opts);
}

async function loadUtilities() {
  const [{ createHash }, { mkdir, readFile, rename, writeFile }] = await Promise.all([
    import('node:crypto'),
    import('node:fs/promises'),
  ]);
  const code = await readFile(new URL('./vendor/proxy-utils.esm.mjs', import.meta.url));
  if (createHash('sha256').update(code).digest('hex') !== PROXY_UTILS_SHA256) throw Error('节点转换模块校验失败');
  // Disable the upstream host runtime and its input logging in this embedded instance.
  const prelude = 'const process = undefined; const Promise = class extends globalThis.Promise {}; const console = {log(){},info(){},warn(){},error(){},debug(){}};\n';
  const wrapped = prelude + code.toString('utf8');
  const wrappedDigest = createHash('sha256').update(wrapped).digest('hex');
  try {
    const cacheDir = new URL('../../.runtime/', import.meta.url);
    const cacheFile = new URL(`proxy-utils-node-${wrappedDigest.slice(0, 16)}.mjs`, cacheDir);
    let ready = false;
    try {
      const existing = await readFile(cacheFile);
      ready = createHash('sha256').update(existing).digest('hex') === wrappedDigest;
    } catch {}
    if (!ready) {
      await mkdir(cacheDir, { recursive: true });
      const tmpFile = new URL(`proxy-utils-node-${process.pid}-${Date.now()}.tmp.mjs`, cacheDir);
      await writeFile(tmpFile, wrapped, { mode: 0o600 });
      await rename(tmpFile, cacheFile);
    }
    return await import(cacheFile.href);
  } catch {
    return import('data:text/javascript;base64,' + Buffer.from(wrapped).toString('base64'));
  }
}

function defaultUtilities() {
  return (utilityPromise ??= loadUtilities().catch((error) => {
    utilityPromise = undefined;
    throw error;
  }));
}

const NODE_INPUT_FORMATS = new Set(["auto", "uri", "base64", ...Object.keys(CLIENTS)]);

const MAX_STAT_VALUE = 1e20;
const MAX_EXPIRE_SECONDS = 253402300799; // 9999-12-31T23:59:59Z
const BYTE_UNITS = {
  b: 1,
  k: 1024,
  kb: 1024,
  kib: 1024,
  m: 1024 ** 2,
  mb: 1024 ** 2,
  mib: 1024 ** 2,
  g: 1024 ** 3,
  gb: 1024 ** 3,
  gib: 1024 ** 3,
  t: 1024 ** 4,
  tb: 1024 ** 4,
  tib: 1024 ** 4,
  p: 1024 ** 5,
  pb: 1024 ** 5,
  pib: 1024 ** 5,
};

function parseStatNumber(raw, key) {
  let text = String(raw ?? '').trim();
  if (!text) return null;
  if (text.includes('%')) {
    try { text = decodeURIComponent(text).trim(); } catch {}
  }
  if (/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(text)) {
    const num = Number(text);
    if (!Number.isFinite(num) || num < 0 || num > MAX_STAT_VALUE) return null;
    if (key === 'expire') {
      const sec = num >= 1e12 ? Math.floor(num / 1000) : Math.floor(num);
      return sec <= MAX_EXPIRE_SECONDS ? sec : null;
    }
    return Math.round(num);
  }
  if (key === 'expire') {
    const parsed = Date.parse(text);
    if (Number.isFinite(parsed) && parsed >= 0) {
      const sec = Math.floor(parsed / 1000);
      return sec <= MAX_EXPIRE_SECONDS ? sec : null;
    }
  }
  return null;
}

function findHeader(headers, targetName) {
  if (!headers || typeof headers !== 'object') return undefined;
  if (Object.hasOwn(headers, targetName)) return headers[targetName];
  const lower = targetName.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

function parseSizeLiteral(amount, unit) {
  const value = Number(amount);
  const mult = BYTE_UNITS[String(unit || 'b').toLowerCase()];
  if (!Number.isFinite(value) || value < 0 || !mult) return null;
  const bytes = Math.round(value * mult);
  return bytes <= MAX_STAT_VALUE ? bytes : null;
}

function parseBodyUserinfo(text) {
  const raw = String(text || '').trimStart();
  if (!raw) return null;
  const head = raw.slice(0, 768);
  const candidates = [head];
  const compact = head.replace(/\s+/g, '');
  if (compact.length >= 16 && /^[A-Za-z0-9+/_-]+={0,2}$/.test(compact)) {
    const chunk = compact.length % 4 === 0 ? compact : compact.slice(0, compact.length - (compact.length % 4));
    if (chunk.length >= 16) {
      try {
        candidates.push(Buffer.from(chunk, 'base64').toString('utf8'));
      } catch {}
    }
  }
  for (const content of candidates) {
    const firstLine = content.split(/\r?\n/, 1)[0]?.trim() || '';
    if (!firstLine) continue;
    const commentMatch = firstLine.match(/^#\s*subscription[-_]userinfo\s*:\s*(.+)$/i);
    if (commentMatch) {
      const parsed = parseUserinfo(commentMatch[1]);
      if (parsed) return parsed;
    }
    const statusMatch = firstLine.match(/^STATUS\s*=(.+)$/i);
    if (statusMatch) {
      const line = statusMatch[1];
      const info = {};
      const up = line.match(/↑\s*:?\s*(\d+(?:\.\d+)?)\s*([kmgtp]?i?b?)/i);
      const down = line.match(/↓\s*:?\s*(\d+(?:\.\d+)?)\s*([kmgtp]?i?b?)/i);
      const tot = line.match(/(?:TOT(?:AL)?)\s*:?\s*(\d+(?:\.\d+)?)\s*([kmgtp]?i?b?)/i);
      const exp = line.match(/(?:EXPIRES?|EXP)\s*:?\s*([^,;|💡\r\n]+)/i);
      if (up) {
        const val = parseSizeLiteral(up[1], up[2] || 'b');
        if (val !== null) info.upload = val;
      }
      if (down) {
        const val = parseSizeLiteral(down[1], down[2] || 'b');
        if (val !== null) info.download = val;
      }
      if (tot) {
        const val = parseSizeLiteral(tot[1], tot[2] || 'b');
        if (val !== null) info.total = val;
      }
      if (exp) {
        const val = parseStatNumber(exp[1], 'expire');
        if (val !== null) info.expire = val;
      }
      if (Object.keys(info).length) return info;
    }
  }
  return null;
}

export function parseUserinfo(value) {
  if (Array.isArray(value)) {
    for (const item of value) {
      const parsed = parseUserinfo(item);
      if (parsed) return parsed;
    }
    return null;
  }
  const raw = String(value || '').trim();
  if (!raw) return null;
  const result = {};
  const parts = /[;,\r\n]/.test(raw)
    ? raw.split(/[;,\r\n]+/)
    : raw.split(/\s+(?=[a-z_]+\s*=)/i);
  for (const field of parts) {
    const part = field.trim().match(/^([a-z_]+)\s*=\s*(.+)$/i);
    if (!part) continue;
    const key = part[1].toLowerCase();
    if (!statKeys.includes(key)) continue;
    if (Object.hasOwn(result, key)) return null;
    const parsed = parseStatNumber(part[2], key);
    if (parsed === null) continue;
    result[key] = parsed;
  }
  return Object.keys(result).length ? result : null;
}

export function userinfoHeader(info) {
  if (!info || typeof info !== 'object') return info ? '' : info;
  const fields = [];
  for (const key of statKeys) {
    if (!Object.hasOwn(info, key)) continue;
    const num = Number(info[key]);
    if (!Number.isFinite(num) || num < 0 || num > MAX_STAT_VALUE) continue;
    fields.push(key + '=' + Math.round(num).toFixed(0));
  }
  return fields.join('; ');
}

export function normalizeSources(sources, options, { allowInvalidUrls = false, keepNodes = false } = {}) {
  if (!Array.isArray(sources) || sources.length > options.maxSources) throw Error('订阅来源超过配置上限');
  const names = new Set();
  const ids = new Set();
  return sources.map((source) => {
    const id = String(source?.id || '').trim();
    const name = String(source?.name || id).trim().normalize('NFC');
    if (!id || id.length > 100 || id === SUBSCRIPTION_MANUAL_ID || !name || name.length > 100 ||
        /[\r\n]/.test(name) || ids.has(id) || names.has(name.toLowerCase())) throw Error('订阅名称和来源标识必须唯一');
    ids.add(id);
    names.add(name.toLowerCase());
    try {
      const { url } = upstreamUrl(source?.url, { ...options.policy, ignoreFragment: true });
      const normalized = { id, name, url: url.href.replaceAll(',', '%2C') };
      if (keepNodes && source.info && typeof source.info === 'object') {
        normalized.info = parseUserinfo(userinfoHeader(source.info));
      }
      if (keepNodes && Number.isFinite(Date.parse(source.updatedAt))) {
        normalized.updatedAt = new Date(source.updatedAt).toISOString();
      }
      if (keepNodes && source.nodes !== undefined) {
        if (!Array.isArray(source.nodes) || source.nodes.length > 4000 ||
            source.nodes.some((node) => !node || typeof node !== 'object' || Array.isArray(node))) {
          throw Error('保存的节点格式无效或数量过多');
        }
        normalized.nodes = source.nodes;
      }
      return normalized;
    } catch (error) {
      if (!allowInvalidUrls) throw Error('订阅「' + name + '」：' + error.message);
      return { id, name, error: error.message };
    }
  });
}

function decodeBase64Core(text, { strict = false } = {}) {
  const encoded = String(text || '').replace(/\s/g, '');
  if (!encoded || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(encoded)) {
    if (strict) throw Error('内容不是有效的 Base64 编码');
    return text;
  }
  const bytes = Buffer.from(encoded, 'base64');
  if (!bytes.length || ![bytes.toString('base64').replace(/=+$/, ''), bytes.toString('base64url')]
    .includes(encoded.replace(/=+$/, '')) || (encoded.includes('=') && encoded.length % 4 !== 0)) {
    throw Error(strict ? '内容不是有效的 Base64 编码' : '订阅 Base64 编码无效');
  }
  let decoded;
  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim();
  } catch {
    throw Error(strict ? 'Base64 内容不是有效的 UTF-8 文本' : '订阅 Base64 内容不是有效的 UTF-8 文本');
  }
  if (strict && !decoded) throw Error('Base64 解码结果为空');
  return decoded;
}

const decodeSubscription = (text) => decodeBase64Core(text, { strict: false });
const decodeStrictBase64 = (text) => decodeBase64Core(text, { strict: true });

function formatSingboxServerPorts(serverPorts) {
  if (!Array.isArray(serverPorts) || !serverPorts.length) return { ports: "", firstPort: null };
  const out = [];
  let firstPort = null;
  for (const raw of serverPorts) {
    const s = String(raw ?? "").trim();
    const m = /^(\d+)(?:\s*[:\-]\s*(\d+))?$/.exec(s);
    if (!m) continue;
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || a > 65535 || b < a || b > 65535) continue;
    if (firstPort === null) firstPort = a;
    out.push(a === b ? String(a) : `${a}-${b}`);
  }
  return { ports: out.join(","), firstPort };
}

function parseHopIntervalValue(value) {
  if (value === undefined || value === null) return undefined;
  const raw = String(value).trim();
  if (!raw) return undefined;
  const m = /^(\d+)\s*(s|m|h)?$/i.exec(raw);
  if (m) {
    const n = Number(m[1]);
    if (!Number.isInteger(n) || n <= 0) return undefined;
    const u = (m[2] || "s").toLowerCase();
    return u === "h" ? n * 3600 : u === "m" ? n * 60 : n;
  }
  return raw;
}

function applySingboxTls(proxy, tls, { useSni = false } = {}) {
  if (!tls || typeof tls !== 'object') return;
  if (!useSni && tls.enabled) proxy.tls = true;
  if (tls.server_name) {
    if (useSni) proxy.sni = tls.server_name;
    else proxy.servername = tls.server_name;
  }
  if (tls.insecure) proxy['skip-cert-verify'] = true;
  if (tls.alpn) proxy.alpn = Array.isArray(tls.alpn) ? tls.alpn : [tls.alpn];
  if (tls.utls?.fingerprint) proxy['client-fingerprint'] = tls.utls.fingerprint;
  if (tls.certificate) {
    const pem = Array.isArray(tls.certificate) ? tls.certificate.join("\n") : String(tls.certificate);
    if (pem.trim()) proxy['ca-str'] = pem.replace(/\r\n/g, "\n");
  }
  if (tls.certificate_path) proxy.ca = String(tls.certificate_path);
  const certSha = Array.isArray(tls.certificate_sha256) ? tls.certificate_sha256[0] : tls.certificate_sha256;
  if (certSha) proxy['tls-fingerprint'] = String(certSha);
  const pubSha = Array.isArray(tls.certificate_public_key_sha256)
    ? tls.certificate_public_key_sha256[0]
    : tls.certificate_public_key_sha256;
  if (pubSha) proxy['tls-pubkey-sha256'] = String(pubSha);
  if (tls.reality?.enabled && tls.reality.public_key) {
    proxy['reality-opts'] = {
      'public-key': tls.reality.public_key,
      ...(tls.reality.short_id ? { 'short-id': tls.reality.short_id } : {}),
    };
  }
  if (tls.ech?.enabled) {
    const ech = { enable: true };
    if (tls.ech.query_server_name) ech['query-server-name'] = tls.ech.query_server_name;
    const rawConfig = Array.isArray(tls.ech.config)
      ? tls.ech.config.filter((item) => !/^-----/.test(String(item).trim())).join('').trim()
      : typeof tls.ech.config === 'string'
        ? tls.ech.config.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '').trim()
        : '';
    if (rawConfig) ech.config = rawConfig;
    proxy['ech-opts'] = ech;
  }
}

function parsePluginOpts(raw) {
  const out = {};
  for (const part of String(raw || '').split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) out[trimmed.toLowerCase()] = true;
    else out[trimmed.slice(0, eq).trim().toLowerCase()] = trimmed.slice(eq + 1).trim();
  }
  return out;
}

function applySingboxSsPlugin(proxy, plugin, pluginOpts) {
  if (!plugin) return true;
  const name = String(plugin).trim().toLowerCase();
  const opts = parsePluginOpts(pluginOpts);
  if (name === 'obfs-local' || name === 'simple-obfs' || name === 'obfs') {
    const mode = typeof opts.obfs === 'string' ? opts.obfs : typeof opts.mode === 'string' ? opts.mode : '';
    if (mode && mode !== 'http' && mode !== 'tls') return false;
    const host = typeof opts['obfs-host'] === 'string' && opts['obfs-host']
      ? opts['obfs-host']
      : typeof opts.host === 'string' && opts.host
        ? opts.host
        : '';
    proxy.plugin = 'obfs';
    proxy['plugin-opts'] = { mode: mode || 'http', ...(host ? { host } : {}) };
    return true;
  }
  if (name === 'v2ray-plugin') {
    const mode = typeof opts.mode === 'string' ? opts.mode : 'websocket';
    if (mode !== 'websocket') return false;
    proxy.plugin = 'v2ray-plugin';
    proxy['plugin-opts'] = {
      mode: 'websocket',
      ...(opts.tls === true || opts.tls === 'true' || opts.tls === '1' ? { tls: true } : {}),
      ...(typeof opts.host === 'string' && opts.host ? { host: opts.host } : {}),
      ...(typeof opts.path === 'string' && opts.path ? { path: opts.path } : {}),
      ...(opts.mux !== undefined ? { mux: opts.mux !== '0' && opts.mux !== 'false' && opts.mux !== false } : {}),
    };
    return true;
  }
  return false;
}

function applySingboxTransport(proxy, transport, { tlsEnabled = Boolean(proxy.tls) } = {}) {
  if (!transport || typeof transport !== 'object' || !transport.type) return true;
  if (transport.type === 'ws') {
    proxy.network = 'ws';
    proxy['ws-opts'] = {
      ...(transport.path ? { path: transport.path } : {}),
      ...(transport.headers ? { headers: transport.headers } : {}),
      ...(transport.max_early_data ? { 'max-early-data': transport.max_early_data } : {}),
      ...(transport.early_data_header_name ? { 'early-data-header-name': transport.early_data_header_name } : {}),
    };
    return true;
  }
  if (transport.type === 'grpc') {
    proxy.network = 'grpc';
    proxy['grpc-opts'] = { 'grpc-service-name': transport.service_name || '' };
    return true;
  }
  if (transport.type === 'http') {
    const isH2 = Boolean(tlsEnabled);
    proxy.network = isH2 ? 'h2' : 'http';
    proxy[isH2 ? 'h2-opts' : 'http-opts'] = {
      ...(transport.host ? { host: Array.isArray(transport.host) ? transport.host : [transport.host] } : {}),
      ...(transport.path ? { path: isH2 ? transport.path : [transport.path] } : {}),
    };
    return true;
  }
  if (transport.type === 'httpupgrade') {
    proxy.network = 'ws';
    proxy['ws-opts'] = {
      ...(transport.path ? { path: transport.path } : {}),
      ...(transport.host ? { headers: { Host: transport.host } } : {}),
      'v2ray-http-upgrade': true,
    };
    return true;
  }
  if (transport.type === 'xhttp') {
    proxy.network = 'xhttp';
    const opts = {};
    if (transport.mode) opts.mode = transport.mode;
    if (transport.host) opts.host = transport.host;
    if (transport.path) opts.path = transport.path;
    if (transport.headers && typeof transport.headers === 'object') opts.headers = transport.headers;
    if (transport.x_padding_bytes !== undefined) opts['x-padding-bytes'] = transport.x_padding_bytes;
    if (transport.no_grpc_header !== undefined) opts['no-grpc-header'] = transport.no_grpc_header;
    proxy['xhttp-opts'] = opts;
    return true;
  }
  return false;
}

function singboxJsonToClash(decoded) {
  const nodes = parseNodes(decoded, 'singbox');
  const proxies = [];
  for (const n of nodes) {
    const hyPorts = n.type === 'hysteria2' ? formatSingboxServerPorts(n.server_ports) : { ports: "", firstPort: null };
    let port = Number(n.server_port);
    if ((!Number.isInteger(port) || port < 1 || port > 65535) && hyPorts.firstPort) {
      port = hyPorts.firstPort;
    }
    if (!n.tag || !n.server || !Number.isInteger(port) || port < 1 || port > 65535) continue;
    let proxy = null;
    if (n.type === 'shadowsocks') {
      if (!n.method || !n.password) continue;
      proxy = {
        name: n.tag,
        type: 'ss',
        server: n.server,
        port,
        cipher: n.method,
        password: n.password,
        ...(n.udp_over_tcp ? { 'udp-over-tcp': true } : {}),
      };
      if (!applySingboxSsPlugin(proxy, n.plugin, n.plugin_opts)) continue;
    } else if (n.type === 'vmess') {
      if (!n.uuid) continue;
      proxy = {
        name: n.tag,
        type: 'vmess',
        server: n.server,
        port,
        uuid: n.uuid,
        alterId: n.alter_id ?? 0,
        cipher: n.security || 'auto',
        udp: true,
      };
      applySingboxTls(proxy, n.tls);
      if (!applySingboxTransport(proxy, n.transport, { tlsEnabled: Boolean(n.tls?.enabled) })) continue;
    } else if (n.type === 'vless') {
      if (!n.uuid) continue;
      proxy = {
        name: n.tag,
        type: 'vless',
        server: n.server,
        port,
        uuid: n.uuid,
        ...(n.flow ? { flow: n.flow } : {}),
        ...(n.encryption && n.encryption !== 'none' ? { encryption: n.encryption } : {}),
        udp: true,
      };
      applySingboxTls(proxy, n.tls);
      if (!applySingboxTransport(proxy, n.transport, { tlsEnabled: Boolean(n.tls?.enabled) })) continue;
    } else if (n.type === 'trojan') {
      if (!n.password) continue;
      proxy = { name: n.tag, type: 'trojan', server: n.server, port, password: n.password, udp: true };
      applySingboxTls(proxy, n.tls, { useSni: true });
      if (!applySingboxTransport(proxy, n.transport, { tlsEnabled: Boolean(n.tls?.enabled) || n.type === 'trojan' })) continue;
    } else if (n.type === 'hysteria2') {
      if (!n.password) continue;
      const hopInterval = parseHopIntervalValue(n.hop_interval);
      proxy = {
        name: n.tag,
        type: 'hysteria2',
        server: n.server,
        port,
        password: n.password,
        ...(hyPorts.ports ? { ports: hyPorts.ports } : {}),
        ...(hopInterval !== undefined ? { 'hop-interval': hopInterval } : {}),
        ...(n.up_mbps ? { up: n.up_mbps + ' Mbps' } : {}),
        ...(n.down_mbps ? { down: n.down_mbps + ' Mbps' } : {}),
        ...(n.obfs?.type ? { obfs: n.obfs.type, ...(n.obfs.password ? { 'obfs-password': n.obfs.password } : {}) } : {}),
      };
      applySingboxTls(proxy, n.tls, { useSni: true });
    } else if (n.type === 'tuic') {
      if (!n.uuid || !n.password) continue;
      proxy = {
        name: n.tag,
        type: 'tuic',
        server: n.server,
        port,
        uuid: n.uuid,
        password: n.password,
        ...(n.congestion_control ? { 'congestion-controller': n.congestion_control } : {}),
        ...(n.udp_relay_mode ? { 'udp-relay-mode': n.udp_relay_mode } : {}),
      };
      applySingboxTls(proxy, n.tls, { useSni: true });
    } else if (n.type === 'anytls') {
      if (!n.password) continue;
      proxy = { name: n.tag, type: 'anytls', server: n.server, port, password: n.password, udp: true };
      applySingboxTls(proxy, n.tls, { useSni: true });
    } else if (n.type === 'socks') {
      proxy = {
        name: n.tag,
        type: 'socks5',
        server: n.server,
        port,
        ...(n.username ? { username: n.username } : {}),
        ...(n.password ? { password: n.password } : {}),
        udp: true,
      };
    } else if (n.type === 'http') {
      proxy = {
        name: n.tag,
        type: 'http',
        server: n.server,
        port,
        ...(n.username ? { username: n.username } : {}),
        ...(n.password ? { password: n.password } : {}),
      };
      applySingboxTls(proxy, n.tls);
    }
    if (proxy) proxies.push(proxy);
  }
  return { proxies, sourceCount: nodes.length };
}

function applyXrayStream(proxy, stream, { useSni = false, allowHysteria = false } = {}) {
  if (!stream || typeof stream !== 'object') return true;
  if (stream.security === 'tls') {
    const tls = stream.tlsSettings || {};
    if (!useSni) proxy.tls = true;
    if (tls.serverName) {
      if (useSni) proxy.sni = tls.serverName;
      else proxy.servername = tls.serverName;
    }
    if (tls.allowInsecure) proxy['skip-cert-verify'] = true;
    if (tls.alpn) proxy.alpn = Array.isArray(tls.alpn) ? tls.alpn : [tls.alpn];
    if (tls.fingerprint) proxy['client-fingerprint'] = tls.fingerprint;
    if (tls.pinnedPeerCertSha256) proxy['tls-fingerprint'] = String(tls.pinnedPeerCertSha256);
    if (tls.echConfigList) {
      const raw = String(tls.echConfigList).trim();
      if (raw) {
        const ech = { enable: true };
        if (!raw.includes('://')) {
          ech.config = raw;
        } else {
          const parts = raw.split('+');
          if (parts.length === 2 && parts[0].trim() && parts[1].trim()) {
            ech['query-server-name'] = parts[0].trim();
            ech._dns = parts[1].trim();
          } else {
            ech._dns = raw;
          }
        }
        if (['none', 'half', 'full'].includes(tls.echForceQuery)) ech['_force-query'] = tls.echForceQuery;
        if (tls.echSockopt && typeof tls.echSockopt === 'object' && !Array.isArray(tls.echSockopt)) ech._sockopt = tls.echSockopt;
        proxy['ech-opts'] = ech;
      }
    }
  } else if (stream.security === 'reality') {
    const reality = stream.realitySettings || {};
    if (!useSni) proxy.tls = true;
    if (reality.serverName) {
      if (useSni) proxy.sni = reality.serverName;
      else proxy.servername = reality.serverName;
    }
    if (reality.fingerprint) proxy['client-fingerprint'] = reality.fingerprint;
    const pubKey = reality.password || reality.publicKey;
    if (pubKey) {
      proxy['reality-opts'] = {
        'public-key': pubKey,
        ...(reality.shortId ? { 'short-id': reality.shortId } : {}),
      };
    }
  }
  const network = stream.method || stream.network || 'tcp';
  if (network === 'tcp' || network === 'raw') return true;
  if (allowHysteria && network === 'hysteria') return true;
  if (network === 'ws') {
    const ws = stream.wsSettings || {};
    const wsHeaders = ws.headers && typeof ws.headers === 'object' && !Array.isArray(ws.headers)
      ? { ...ws.headers }
      : {};
    if (ws.host && !Object.keys(wsHeaders).some((k) => k.toLowerCase() === 'host')) {
      wsHeaders.Host = ws.host;
    }
    proxy.network = 'ws';
    proxy['ws-opts'] = {
      ...(ws.path ? { path: ws.path } : {}),
      ...(Object.keys(wsHeaders).length ? { headers: wsHeaders } : {}),
    };
    return true;
  }
  if (network === 'httpupgrade') {
    const hu = stream.httpupgradeSettings || {};
    proxy.network = 'ws';
    proxy['ws-opts'] = {
      ...(hu.path ? { path: hu.path } : {}),
      ...(hu.host ? { headers: { Host: hu.host } } : hu.headers ? { headers: hu.headers } : {}),
      'v2ray-http-upgrade': true,
    };
    return true;
  }
  if (network === 'grpc') {
    const grpc = stream.grpcSettings || {};
    proxy.network = 'grpc';
    proxy['grpc-opts'] = { 'grpc-service-name': grpc.serviceName || '' };
    return true;
  }
  if (network === 'xhttp' || network === 'splithttp') {
    proxy.network = 'xhttp';
    proxy['xhttp-opts'] = stream.xhttpSettings || stream.splithttpSettings || {};
    return true;
  }
  return false;
}

function xrayJsonToClash(decoded) {
  const nodes = parseNodes(decoded, 'xray');
  const proxies = [];
  for (const n of nodes) {
    const proto = n.protocol;
    let proxy = null;
    if (proto === 'shadowsocks') {
      const s = n.settings?.address ? n.settings : n.settings?.servers?.[0];
      const port = Number(s?.port);
      if (!s?.address || !Number.isInteger(port) || !s.method || !s.password) continue;
      proxy = { name: n.tag, type: 'ss', server: s.address, port, cipher: s.method, password: s.password };
    } else if (proto === 'vmess') {
      const v = n.settings?.address ? n.settings : n.settings?.vnext?.[0];
      const u = n.settings?.address ? n.settings : v?.users?.[0];
      const port = Number(v?.port);
      if (!v?.address || !Number.isInteger(port) || !u?.id) continue;
      proxy = {
        name: n.tag,
        type: 'vmess',
        server: v.address,
        port,
        uuid: u.id,
        alterId: u.alterId ?? 0,
        cipher: u.security || 'auto',
        udp: true,
      };
      if (!applyXrayStream(proxy, n.streamSettings)) continue;
    } else if (proto === 'vless') {
      const v = n.settings?.address ? n.settings : n.settings?.vnext?.[0];
      const u = n.settings?.address ? n.settings : v?.users?.[0];
      const port = Number(v?.port);
      if (!v?.address || !Number.isInteger(port) || !u?.id) continue;
      proxy = {
        name: n.tag,
        type: 'vless',
        server: v.address,
        port,
        uuid: u.id,
        ...(u.flow ? { flow: u.flow } : {}),
        ...(u.encryption && u.encryption !== 'none' ? { encryption: u.encryption } : {}),
        udp: true,
      };
      if (!applyXrayStream(proxy, n.streamSettings)) continue;
    } else if (proto === 'trojan') {
      const s = n.settings?.address ? n.settings : n.settings?.servers?.[0];
      const port = Number(s?.port);
      if (!s?.address || !Number.isInteger(port) || !s.password) continue;
      proxy = { name: n.tag, type: 'trojan', server: s.address, port, password: s.password, udp: true };
      if (!applyXrayStream(proxy, n.streamSettings, { useSni: true })) continue;
    } else if (proto === 'socks') {
      const s = n.settings?.address ? n.settings : n.settings?.servers?.[0];
      const u = n.settings?.address ? n.settings : s?.users?.[0];
      const port = Number(s?.port);
      if (!s?.address || !Number.isInteger(port)) continue;
      proxy = {
        name: n.tag,
        type: 'socks5',
        server: s.address,
        port,
        ...(u?.user ? { username: u.user, password: u.pass || '' } : {}),
        udp: true,
      };
    } else if (proto === 'http') {
      const s = n.settings?.address ? n.settings : n.settings?.servers?.[0];
      const u = n.settings?.address ? n.settings : s?.users?.[0];
      const port = Number(s?.port);
      if (!s?.address || !Number.isInteger(port)) continue;
      proxy = {
        name: n.tag,
        type: 'http',
        server: s.address,
        port,
        ...(u?.user ? { username: u.user, password: u.pass || '' } : {}),
      };
      if (!applyXrayStream(proxy, n.streamSettings)) continue;
    } else if (
      proto === 'hysteria' &&
      (n.settings?.version === 2 || n.streamSettings?.hysteriaSettings?.version === 2)
    ) {
      const hySettings = n.streamSettings?.hysteriaSettings || {};
      const finalmask = n.streamSettings?.finalmask || {};
      const udpHop = finalmask.quicParams?.udpHop;
      const hopPortsRaw = udpHop?.port ? String(udpHop.port).trim() : "";
      let port = Number(n.settings?.port);
      if ((!Number.isInteger(port) || port < 1 || port > 65535) && hopPortsRaw) {
        const firstMatch = /^(\d+)/.exec(hopPortsRaw);
        if (firstMatch) port = Number(firstMatch[1]);
      }
      const auth = hySettings.auth;
      if (!n.settings?.address || !Number.isInteger(port) || port < 1 || port > 65535 || !auth) continue;
      proxy = { name: n.tag, type: 'hysteria2', server: n.settings.address, port, password: auth };
      if (hySettings.udpIdleTimeout) proxy['udp-idle-timeout'] = Number(hySettings.udpIdleTimeout);
      const udpMasks = Array.isArray(finalmask.udp) ? finalmask.udp : [];
      const salamander = udpMasks.find((m) => m?.type === 'salamander' && m?.settings?.password);
      if (salamander) {
        proxy.obfs = 'salamander';
        proxy['obfs-password'] = String(salamander.settings.password);
      }
      const qp = finalmask.quicParams;
      if (qp && typeof qp === 'object') {
        if (qp.brutalUp) proxy.up = String(qp.brutalUp);
        if (qp.brutalDown) proxy.down = String(qp.brutalDown);
        if (hopPortsRaw) proxy.ports = hopPortsRaw;
        const hopInt = parseHopIntervalValue(udpHop?.interval);
        if (hopInt !== undefined) proxy['hop-interval'] = hopInt;
      }
      if (!applyXrayStream(proxy, n.streamSettings, { useSni: true, allowHysteria: true })) continue;
    }
    if (proxy) proxies.push(proxy);
  }
  return { proxies, sourceCount: nodes.length };
}

function normalizeHysteriaUriLines(text) {
  if (!/^(?:hysteria2|hy2):\/\//im.test(text)) return text;
  return text
    .split(/\r?\n/)
    .map((line) => {
      if (!/^\s*(?:hysteria2|hy2):\/\//i.test(line)) return line;
      const hashIdx = line.indexOf("#");
      const head = hashIdx >= 0 ? line.slice(0, hashIdx) : line;
      const tail = hashIdx >= 0 ? line.slice(hashIdx) : "";
      const fixedHead = head.replace(
        /([?&](?:hop-interval|hop_interval)=)(\d+)([smh])(?=&|$)/gi,
        (_, prefix, num, unit) => {
          const n = Number(num);
          const u = unit.toLowerCase();
          const sec = u === "h" ? n * 3600 : u === "m" ? n * 60 : n;
          return prefix + sec;
        },
      );
      return fixedHead + tail;
    })
    .join("\n");
}

const INI_SECTION_RE = /^\s*\[[^\]]+\]\s*$/m;
const PROXY_URI_RE = /^(?:ss|ssr|vmess|vless|trojan|hysteria|hysteria2|hy2|tuic|anytls|socks|socks5|socks5h|http|https|wireguard|wg|snell|juicity|mieru|naive\+https|naive\+quic):\/\//im;
const NON_HTTP_PROXY_URI_RE = /^(?:ss|ssr|vmess|vless|trojan|hysteria|hysteria2|hy2|tuic|anytls|socks|socks5|socks5h|wireguard|wg|snell|juicity|mieru|naive\+https|naive\+quic):\/\//im;

function hasUriLines(decoded) {
  if (INI_SECTION_RE.test(decoded)) return false;
  if (/^\s*(?:proxies|outbounds|proxy-providers|rule-providers)\s*:/m.test(decoded) || /^\s*[{[]/.test(decoded)) {
    return NON_HTTP_PROXY_URI_RE.test(decoded);
  }
  return PROXY_URI_RE.test(decoded);
}

function hasYamlAnchorOrMerge(text) {
  const unquoted = text.replace(
    /"(?:\\.|[^"\\\n])*"|'(?:''|[^'\n])*'|(?:^|[ \t])#[^\n]*/gm,
    (match) => (match.trimStart().startsWith('#') ? '' : '""'),
  );
  return /(?:^|[\s,{[\]])(?:[&*][^\s,[\]{}]+|<<\s*:)/.test(unquoted);
}

export function extractClashProxiesYaml(text) {
  if (typeof text !== 'string' || !text) return null;
  const normalized = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const lines = normalized.split(/\r?\n/);
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^proxies\s*:/.test(lines[i])) {
      start = i;
      break;
    }
  }
  if (start < 0) return null;
  const rest = lines[start]
    .replace(/^proxies\s*:\s*/, '')
    .replace(/(?:^|[ \t])#.*$/, '')
    .trim();
  let end = start + 1;
  if (!rest) {
    while (end < lines.length) {
      const line = lines[end];
      if (line.length) {
        if (/^(?:---|\.\.\.)(?:\s|$)/.test(line)) break;
        if (/^[^-\s#]/.test(line)) break;
      }
      end++;
    }
  } else if (rest.startsWith('[') && !rest.endsWith(']')) {
    while (end < lines.length) {
      const line = lines[end];
      if (line.length) {
        if (/^(?:---|\.\.\.)(?:\s|$)/.test(line)) break;
        if (/^[A-Za-z0-9_'"][^:]*:/.test(line)) break;
      }
      end++;
    }
  }
  const slice = lines.slice(start, end).join('\n');
  if (hasYamlAnchorOrMerge(slice)) return null;
  return slice;
}

const UNSAFE_FLOW_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const AMBIGUOUS_YAML_SCALAR_RE = /^(?:(?:y|yes|n|no|on|off|true|false|null|~|\.(?:inf|nan)|-0)$|\+|[+-]?(?:0[0-9xob]|[0-9]+(?:\.[0-9]*)?[eE]|[0-9]+:[0-9]))/i;

function parseFlowProxyLine(str) {
  let i = 0;
  const len = str.length;
  const skipWs = () => { while (i < len && (str[i] === ' ' || str[i] === '\t')) i++; };

  function parseDoubleQuoted() {
    const start = i++;
    while (i < len) {
      const ch = str[i++];
      if (ch === '\\') {
        if (i >= len) return null;
        i++;
        continue;
      }
      if (ch === '"') {
        try { return { ok: true, value: JSON.parse(str.slice(start, i)) }; } catch { return null; }
      }
    }
    return null;
  }

  function parseSingleQuoted() {
    i++;
    let out = '';
    while (i < len) {
      const ch = str[i++];
      if (ch === "'") {
        if (str[i] === "'") { out += "'"; i++; continue; }
        return { ok: true, value: out };
      }
      out += ch;
    }
    return null;
  }

  function parsePlain(stopChars) {
    const start = i;
    while (i < len) {
      const ch = str[i];
      if (ch === ':') {
        const next = str[i + 1];
        const boundary = i + 1 >= len || next === ' ' || next === '\t' || next === ',' || next === '}' || next === ']';
        if (boundary) {
          if (stopChars.includes(':')) break;
          return null;
        }
        i++;
        continue;
      }
      if (stopChars.includes(ch)) break;
      if (ch === '#' && i > start && (str[i - 1] === ' ' || str[i - 1] === '\t')) return null;
      if (ch === '"' || ch === "'" || ch === '{' || ch === '}' || ch === '[' || ch === ']') return null;
      i++;
    }
    const raw = str.slice(start, i).trim();
    if (!raw) return null;
    if (/^[&*!|>%@`?\-\s]/.test(raw) && !/^-[0-9]/.test(raw)) return null;
    if (raw === 'true') return { ok: true, value: true };
    if (raw === 'false') return { ok: true, value: false };
    if (raw === 'null' || raw === '~') return { ok: true, value: null };
    if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(raw) && raw !== '-0') {
      const num = Number(raw);
      if (!Number.isFinite(num)) return null;
      if (raw.includes('.') || Number.isSafeInteger(num)) return { ok: true, value: num };
      return null;
    }
    if (AMBIGUOUS_YAML_SCALAR_RE.test(raw)) return null;
    return { ok: true, value: raw };
  }

  function parseValue(depth) {
    if (depth > 8) return null;
    skipWs();
    if (i >= len) return null;
    const ch = str[i];
    if (ch === '"') return parseDoubleQuoted();
    if (ch === "'") return parseSingleQuoted();
    if (ch === '{') return parseMap(depth + 1);
    if (ch === '[') return parseSeq(depth + 1);
    return parsePlain(',}]');
  }

  function parseSeq(depth) {
    i++;
    const arr = [];
    skipWs();
    if (str[i] === ']') { i++; return { ok: true, value: arr }; }
    while (i < len) {
      const item = parseValue(depth);
      if (!item) return null;
      arr.push(item.value);
      skipWs();
      if (str[i] === ',') {
        i++;
        skipWs();
        if (str[i] === ']') { i++; return { ok: true, value: arr }; }
        continue;
      }
      if (str[i] === ']') { i++; return { ok: true, value: arr }; }
      return null;
    }
    return null;
  }

  function parseMap(depth) {
    i++;
    const obj = {};
    skipWs();
    if (str[i] === '}') { i++; return { ok: true, value: obj }; }
    while (i < len) {
      skipWs();
      let keyRes;
      if (str[i] === '"') keyRes = parseDoubleQuoted();
      else if (str[i] === "'") keyRes = parseSingleQuoted();
      else keyRes = parsePlain(':,}]');
      if (!keyRes || typeof keyRes.value !== 'string' || !keyRes.value || UNSAFE_FLOW_KEYS.has(keyRes.value) || keyRes.value === '<<') {
        return null;
      }
      skipWs();
      if (str[i] !== ':') return null;
      i++;
      const valRes = parseValue(depth);
      if (!valRes) return null;
      if (Object.hasOwn(obj, keyRes.value)) return null;
      obj[keyRes.value] = valRes.value;
      skipWs();
      if (str[i] === ',') {
        i++;
        skipWs();
        if (str[i] === '}') { i++; return { ok: true, value: obj }; }
        continue;
      }
      if (str[i] === '}') { i++; return { ok: true, value: obj }; }
      return null;
    }
    return null;
  }

  skipWs();
  if (str[i] !== '{') return null;
  const res = parseMap(0);
  if (!res) return null;
  skipWs();
  if (i !== len) return null;
  return res.value;
}

function parseFastClashProxies(slice) {
  const lines = slice.split(/\r?\n/);
  const first = lines[0]?.replace(/^proxies\s*:\s*/, '').replace(/(?:^|[ \t])#.*$/, '').trim();
  if (first) return null;
  const nodes = [];
  let allJson = true;
  for (let i = 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (!trimmed.startsWith('-')) return null;
    const item = trimmed.slice(1).trim();
    if (!item.startsWith('{') || !item.endsWith('}')) return null;
    let parsed = null;
    if (allJson) {
      try {
        parsed = JSON.parse(item);
      } catch {
        allJson = false;
      }
    }
    if (!parsed) {
      parsed = parseFlowProxyLine(item);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !parsed.name || !parsed.type || !parsed.server) {
      return null;
    }
    nodes.push(parsed);
  }
  return nodes.length ? { nodes, fastJson: allJson } : null;
}

function parseClashNodesFromSlice(slice) {
  const fast = parseFastClashProxies(slice);
  if (fast) return fast;
  return { nodes: parseNodes(slice, 'clash'), fastJson: false };
}

function mayBeBareClashYaml(decoded) {
  if (INI_SECTION_RE.test(decoded)) return false;
  const trimmed = decoded.trimStart();
  if (!trimmed || trimmed.startsWith('{')) return false;
  if (trimmed.startsWith('-')) return true;
  return /(?:^|\n)\s*type\s*:/i.test(decoded) && /(?:^|\n)\s*server\s*:/i.test(decoded);
}

function parseClashWithSubStore(clashNodes, parse, fallbackYaml, canUseNdjson = true) {
  if (canUseNdjson && clashNodes.length) {
    try {
      const ndjson = clashNodes.map((n) => JSON.stringify(n)).join('\n');
      const parsed = parse(ndjson);
      if (parsed?.length) return parsed;
    } catch {}
  }
  if (fallbackYaml) {
    try {
      const parsed = parse(fallbackYaml);
      if (parsed?.length) return parsed;
    } catch {}
  }
  return null;
}

function parseSubStoreInput(decoded, parse) {
  const hasUri = hasUriLines(decoded);
  let directClashNodes = null;
  if (!hasUri) {
    const clashSlice = extractClashProxiesYaml(decoded);
    if (clashSlice) {
      try {
        const { nodes: clashNodes, fastJson } = parseClashNodesFromSlice(clashSlice);
        directClashNodes = clashNodes;
        const canUseNdjson = fastJson || !clashSlice.includes('short-id');
        const parsed = parseClashWithSubStore(clashNodes, parse, clashSlice, canUseNdjson);
        if (parsed?.length) {
          return {
            parsed,
            sourceCount: Math.max(parsed.length, clashNodes.length),
            clashNodes,
          };
        }
      } catch {}
    } else if (mayBeBareClashYaml(decoded)) {
      // Wrap bare Clash proxy YAML arrays or single proxy objects under `proxies:`
      // so Sub-Store does not misparse them with its line-based fallback parser.
      try {
        const yaml = YAML.parse(decoded);
        const bare = Array.isArray(yaml)
          ? yaml
          : yaml && typeof yaml === 'object' && !yaml.proxies && yaml.name && yaml.type && yaml.server
            ? [yaml]
            : null;
        if (bare?.length && bare.every((n) => n && typeof n === 'object' && n.name && n.type && n.server)) {
          directClashNodes = bare;
          const canUseNdjson = !decoded.includes('short-id');
          const parsed = parseClashWithSubStore(
            bare,
            parse,
            canUseNdjson ? null : YAML.stringify({ proxies: bare }),
            canUseNdjson,
          );
          if (parsed?.length) {
            return { parsed, sourceCount: Math.max(parsed.length, bare.length), clashNodes: bare };
          }
        }
      } catch {}
    }
  }
  try {
    const parsed = parse(normalizeHysteriaUriLines(decoded));
    if (parsed?.length) return { parsed, sourceCount: parsed.length, clashNodes: directClashNodes };
  } catch {}
  if (!hasUri) {
    for (const toClash of [singboxJsonToClash, xrayJsonToClash]) {
      try {
        const { proxies, sourceCount } = toClash(decoded);
        if (proxies.length) {
          const parsed = parseClashWithSubStore(proxies, parse, null, true)
            || parse(YAML.stringify({ proxies }));
          if (parsed?.length) return { parsed, sourceCount, clashNodes: null };
        }
      } catch {}
    }
  }
  return { parsed: null, sourceCount: directClashNodes?.length || 0, clashNodes: directClashNodes };
}

function isInlineEchConfig(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length < 16 || /^(?:true|false)$/i.test(trimmed)) return false;
  const match = /^([A-Za-z0-9+/]+|[A-Za-z0-9_-]+)(={0,2})$/.exec(trimmed);
  if (!match) return false;
  const [, body, pad] = match;
  const rem = (4 - (body.length % 4)) % 4;
  return rem !== 3 && (!pad || pad.length === rem);
}

function buildLxXhttpTransport(rawOpts = {}) {
  const opts = rawOpts && typeof rawOpts === 'object' ? rawOpts : {};
  const tr = { type: 'xhttp' };
  const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : '');
  const mode = str(opts.mode);
  if (mode) tr.mode = mode;
  const host = str(opts.host);
  if (host) tr.host = host;
  const path = str(opts.path);
  if (path) tr.path = path;
  if (opts.headers && typeof opts.headers === 'object' && !Array.isArray(opts.headers)) {
    const cleanHeaders = Object.fromEntries(
      Object.entries(opts.headers).filter(([, v]) => v !== undefined && v !== null && String(v) !== ''),
    );
    if (Object.keys(cleanHeaders).length) tr.headers = cleanHeaders;
  }
  const pad = opts.x_padding_bytes ?? opts['x-padding-bytes'] ?? opts.xPaddingBytes;
  if (pad !== undefined && pad !== null && String(pad).trim() !== '') {
    tr.x_padding_bytes = String(pad).trim();
  }
  const noGrpc = opts.no_grpc_header ?? opts['no-grpc-header'] ?? opts.noGRPCHeader;
  if (noGrpc === true) tr.no_grpc_header = true;
  return tr;
}

const AWG_CLASH_FIELD_MAP = [
  ['jc', 'jc'],
  ['jmin', 'jmin'],
  ['jmax', 'jmax'],
  ['s1', 's1'],
  ['s2', 's2'],
  ['s3', 's3'],
  ['s4', 's4'],
  ['h1', 'h1'],
  ['h2', 'h2'],
  ['h3', 'h3'],
  ['h4', 'h4'],
  ['i1', 'i1'],
  ['i2', 'i2'],
  ['i3', 'i3'],
  ['i4', 'i4'],
  ['i5', 'i5'],
  ['id', 'id'],
  ['ip', 'ip'],
  ['ib', 'ib'],
  ['header-protection-key', 'header_protection_key'],
  ['header_protection_key', 'header_protection_key'],
  ['content-padding-addition', 'content_padding_addition'],
  ['content_padding_addition', 'content_padding_addition'],
  ['rekey-after-time', 'rekey_after_time'],
  ['rekey_after_time', 'rekey_after_time'],
  ['rekey-timeout', 'rekey_timeout'],
  ['rekey_timeout', 'rekey_timeout'],
  ['reject-after-time', 'reject_after_time'],
  ['reject_after_time', 'reject_after_time'],
  ['keepalive-timeout', 'keepalive_timeout'],
  ['keepalive_timeout', 'keepalive_timeout'],
  ['max-handshake-attempts', 'max_handshake_attempts'],
  ['max_handshake_attempts', 'max_handshake_attempts'],
  ['random-trailers', 'random_trailers'],
  ['random_trailers', 'random_trailers'],
  ['disable-cookies', 'disable_cookies'],
  ['disable_cookies', 'disable_cookies'],
];

function extractLxAwgFields(item) {
  const src =
    item?.['amnezia-wg-option'] && typeof item['amnezia-wg-option'] === 'object'
      ? item['amnezia-wg-option']
      : item;
  if (!src || typeof src !== 'object') return null;
  const out = {};
  for (const [srcKey, dstKey] of AWG_CLASH_FIELD_MAP) {
    const val = src[srcKey];
    if (val !== undefined && val !== null && val !== '') {
      out[dstKey] = val;
    }
  }
  return Object.keys(out).length ? out : null;
}

function produceSingboxLxNodes(parsed, produce, singboxNodes = null) {
  const xhttpItems = [];
  const encryptionByName = new Map();
  const awgByName = new Map();
  for (const item of parsed || []) {
    if (!item || typeof item !== 'object') continue;
    const net = String(item.network || '').toLowerCase();
    if ((net === 'xhttp' || net === 'splithttp') && ['vless', 'vmess', 'trojan'].includes(item.type)) {
      xhttpItems.push(item);
    }
    if (
      item.type === 'vless' &&
      typeof item.encryption === 'string' &&
      item.encryption.trim() &&
      item.encryption.trim().toLowerCase() !== 'none'
    ) {
      encryptionByName.set(item.name, item.encryption.trim());
    }
    if (item.type === 'wireguard') {
      const awg = extractLxAwgFields(item);
      if (awg) awgByName.set(item.name, awg);
    }
  }

  let baseNodes = [];
  if (Array.isArray(singboxNodes) && singboxNodes.length) {
    baseNodes =
      encryptionByName.size || awgByName.size || xhttpItems.length
        ? structuredClone(singboxNodes)
        : singboxNodes.map((n) => ({ ...n }));
  } else {
    const nonXhttp = xhttpItems.length
      ? (parsed || []).filter((item) => !xhttpItems.includes(item))
      : parsed;
    if (nonXhttp?.length) {
      try {
        baseNodes = parseNodes(produce(structuredClone(nonXhttp), 'sing-box'), 'singbox-lx');
      } catch {}
    }
  }

  const baseByTag = new Map(baseNodes.map((n) => [n.tag, n]));
  const extraXhttpNodes = [];
  if (xhttpItems.length) {
    const missingXhttp = xhttpItems.filter((item) => !baseByTag.has(item.name));
    if (missingXhttp.length) {
      const stripped = missingXhttp.map((item) => {
        const clone = structuredClone(item);
        delete clone.network;
        delete clone['xhttp-opts'];
        delete clone['splithttp-opts'];
        delete clone.encryption;
        return clone;
      });
      try {
        const converted = parseNodes(produce(stripped, 'sing-box'), 'singbox-lx');
        const optsByName = new Map(
          missingXhttp.map((item) => [item.name, item['xhttp-opts'] || item['splithttp-opts'] || {}]),
        );
        for (const node of converted) {
          node.transport = buildLxXhttpTransport(optsByName.get(node.tag));
          extraXhttpNodes.push(node);
          baseByTag.set(node.tag, node);
        }
      } catch {}
    }
  }

  // Reorder to preserve original parsed node order when extra XHTTP nodes were recovered
  let merged = baseNodes;
  if (extraXhttpNodes.length) {
    const used = new Set();
    const ordered = [];
    for (const item of parsed || []) {
      const match = item?.name ? baseByTag.get(item.name) : null;
      if (match && !used.has(match)) {
        used.add(match);
        ordered.push(match);
      }
    }
    for (const node of [...baseNodes, ...extraXhttpNodes]) {
      if (!used.has(node)) {
        used.add(node);
        ordered.push(node);
      }
    }
    merged = ordered;
  }

  for (const node of merged) {
    if (node.type === 'vless' && !node.encryption && encryptionByName.has(node.tag)) {
      node.encryption = encryptionByName.get(node.tag);
    }
    if (node.type === 'wireguard' && awgByName.has(node.tag)) {
      Object.assign(node, awgByName.get(node.tag));
    }
  }
  return merged;
}

function convertParsedForClient(decoded, client, parsed, produce, { allowRawIniFallback = true, sourceCount = parsed?.length || 0, skipDirectObjectParse = false, clashNodes = null, singboxNodes = null } = {}) {
  const hasUri = hasUriLines(decoded);
  if (!skipDirectObjectParse && !hasUri && isObjectConfig(client)) {
    try {
      return { nodes: parseNodes(decoded, client), warnings: [] };
    } catch {}
  }
  try {
    let produced;
    let strippedDynamicEch = 0;
    if (client === 'xray' && Array.isArray(clashNodes) && clashNodes.length) {
      produced = clashNodes;
    } else if (client === 'singbox-lx') {
      if (!parsed?.length || parsed.length > 4000) throw Error();
      produced = produceSingboxLxNodes(parsed, produce, singboxNodes);
      if (!produced.length) throw Error();
    } else {
      if (!parsed?.length || parsed.length > 4000) throw Error();
      const target = Object.hasOwn(targets, client) ? targets[client] : null;
      const produceTarget = client === 'xray' ? 'ClashMeta' : target;
      const input = structuredClone(parsed);
      if (client === 'shadowrocket') {
        for (const item of input) {
          if (!item || typeof item !== 'object' || item['reality-opts']) continue;
          const echOpts = item['ech-opts'] && typeof item['ech-opts'] === 'object' ? item['ech-opts'] : null;
          const hasEch = echOpts ? Boolean(echOpts.enable) : Boolean(String(item._echConfigList || '').trim());
          if (!hasEch) continue;
          const inlineCandidate = echOpts ? echOpts.config : item._echConfigList;
          if (!isInlineEchConfig(inlineCandidate)) {
            delete item['ech-opts'];
            delete item._echConfigList;
            strippedDynamicEch++;
          }
        }
      }
      produced = parseNodes(
        produce(input, produceTarget),
        client === 'xray' ? 'clash' : client,
      );
    }
    let nodes = produced;
    if (client === 'xray') {
      nodes = [];
      let rejected;
      for (const node of produced) {
        try {
          nodes.push(...clashToXray([node]));
        } catch (error) {
          rejected ??= error;
        }
      }
      if (!nodes.length) throw rejected;
    }
    const baseCount = Math.max(parsed?.length || 0, sourceCount, produced.length);
    const skipped = baseCount - nodes.length;
    if (skipped < 0) throw Error();
    const warnings = [];
    if (skipped) warnings.push(`已跳过 ${skipped} 个无法转换为 ${CLIENTS[client].name} 格式的节点。`);
    if (strippedDynamicEch) warnings.push(`Shadowrocket 配置行暂不支持动态 DNS ECH，已保留 ${strippedDynamicEch} 个节点并省略动态 ECH（如需 ECH 请提供 Base64 ECHConfigList）。`);
    return { nodes, warnings };
  } catch (error) {
    if (allowRawIniFallback && !isObjectConfig(client) && (!parsed || !parsed.length) && !hasUri) {
      try {
        return { nodes: parseNodes(decoded, client), warnings: [] };
      } catch {}
    }
    const types =
      error?.message?.match(/未适配的 Xray 参数 ([\w.-]+)/)?.[1] ||
      error?.message?.match(/(?:Xray 暂不支持该节点配置|Unsupported Xray node configuration)[:：].*\(([^)]+)\)/)?.[1];
    throw Error(types ? 'Xray 暂不支持参数或协议 ' + types : '无法解析订阅节点，或来源含目标客户端不支持的协议');
  }
}

export async function parseUpstream(text, client, utilities = defaultUtilities) {
  if (!Object.hasOwn(CLIENTS, client)) throw Error('未知客户端');
  const decoded = decodeSubscription(text.trim());
  const hasUri = hasUriLines(decoded);
  if (!hasUri && isObjectConfig(client)) {
    if (client === 'clash') {
      const clashSlice = extractClashProxiesYaml(decoded);
      if (clashSlice) {
        try {
          return { nodes: parseClashNodesFromSlice(clashSlice).nodes, warnings: [] };
        } catch {}
      }
    }
    try {
      return { nodes: parseNodes(decoded, client), warnings: [] };
    } catch {}
  }
  const { parse, produce } = await utilities();
  const { parsed, sourceCount, clashNodes } = parseSubStoreInput(decoded, parse);
  return convertParsedForClient(decoded, client, parsed, produce, {
    allowRawIniFallback: true,
    sourceCount,
    clashNodes,
  });
}

function parseByInputFormat(trimmed, inputFormat, parse) {
  if (inputFormat === "auto") {
    const decoded = decodeSubscription(trimmed);
    const { parsed, sourceCount, clashNodes } = parseSubStoreInput(decoded, parse);
    return {
      decoded,
      parsed,
      sourceCount,
      nativeByClient: clashNodes ? { clash: { nodes: clashNodes, warnings: [] } } : null,
    };
  }
  if (inputFormat === "base64") {
    const decoded = decodeStrictBase64(trimmed);
    const { parsed, sourceCount, clashNodes } = parseSubStoreInput(decoded, parse);
    if (!parsed?.length) throw Error("Base64 内容未解析到有效节点");
    return {
      decoded,
      parsed,
      sourceCount,
      nativeByClient: clashNodes ? { clash: { nodes: clashNodes, warnings: [] } } : null,
    };
  }
  if (inputFormat === "uri") {
    if (!/^[a-z][\w+.-]*:\/\//im.test(trimmed)) {
      throw Error("未识别到有效的节点链接（如 vless://、vmess://、ss://、trojan:// 等）");
    }
    let parsed = null;
    try {
      parsed = parse(normalizeHysteriaUriLines(trimmed));
    } catch {}
    if (!parsed?.length) throw Error("无法解析节点链接，请检查链接格式或协议是否受支持");
    return { decoded: trimmed, parsed, sourceCount: parsed.length, nativeByClient: null };
  }
  // Specific client native format
  const clashSlice = inputFormat === "clash" ? extractClashProxiesYaml(trimmed) : null;
  const clashParsed = clashSlice ? (() => {
    try { return parseClashNodesFromSlice(clashSlice); } catch { return null; }
  })() : null;
  const nativeNodes = clashParsed ? clashParsed.nodes : parseNodes(trimmed, inputFormat);
  let parsed = null;
  let sourceCount = nativeNodes.length;
  if (inputFormat === "clash") {
    try {
      const canUseNdjson = Boolean(clashParsed?.fastJson) || !trimmed.includes("short-id");
      parsed = parseClashWithSubStore(
        nativeNodes,
        parse,
        clashSlice || YAML.stringify({ proxies: nativeNodes }),
        canUseNdjson,
      );
    } catch {}
  } else if (isSingboxClient(inputFormat)) {
    try {
      const converted = singboxJsonToClash(trimmed);
      sourceCount = converted.sourceCount || nativeNodes.length;
      if (converted.proxies.length) {
        parsed = parse(YAML.stringify({ proxies: converted.proxies }));
      }
    } catch {}
  } else if (inputFormat === "xray") {
    try {
      const converted = xrayJsonToClash(trimmed);
      sourceCount = converted.sourceCount || nativeNodes.length;
      if (converted.proxies.length) {
        parsed = parse(YAML.stringify({ proxies: converted.proxies }));
      }
    } catch {}
  } else {
    const iniSection = inputFormat === "quantumultx" ? "[server_local]" : "[Proxy]";
    const extracted = iniSection + "\n" + nativeNodes.map((n) => n._native).join("\n");
    try {
      parsed = parse(extracted);
    } catch {}
    if (!parsed?.length) {
      try {
        parsed = parse(trimmed);
      } catch {}
    }
  }
  return {
    decoded: trimmed,
    parsed: parsed?.length ? parsed : null,
    sourceCount,
    nativeByClient: { [inputFormat]: { nodes: nativeNodes, warnings: [] } },
  };
}

export async function parseUpstreamAll(
  text,
  client,
  utilities = defaultUtilities,
  { inputFormat = "auto", compact = false, throwOnPrimaryError = true } = {},
) {
  if (!Object.hasOwn(CLIENTS, client)) throw Error("未知客户端");
  if (!NODE_INPUT_FORMATS.has(inputFormat)) throw Error("未知节点输入格式");
  const trimmed = String(text || "").trim();
  if (!trimmed) throw Error("节点内容不能为空");
  const { parse, produce } = await utilities();
  const { decoded, parsed, sourceCount, nativeByClient } = parseByInputFormat(
    trimmed,
    inputFormat,
    parse,
  );
  const conversions = {};
  for (const id of Object.keys(CLIENTS)) {
    if (nativeByClient?.[id]) {
      conversions[id] = nativeByClient[id];
      continue;
    }
    try {
      conversions[id] = convertParsedForClient(decoded, id, parsed, produce, {
        allowRawIniFallback: inputFormat === "auto" && (id === client || !throwOnPrimaryError),
        sourceCount,
        skipDirectObjectParse: inputFormat !== "auto" && inputFormat !== id,
        clashNodes: id === "xray" && !conversions.clash?.error ? conversions.clash?.nodes : null,
        singboxNodes:
          id === "singbox-lx" && !conversions.singbox?.error ? conversions.singbox?.nodes : null,
      });
    } catch (error) {
      conversions[id] = { error: error.message };
    }
  }
  if (inputFormat === "auto") {
    if (throwOnPrimaryError && conversions[client]?.error) throw Error(conversions[client].error);
    const active = conversions[client];
    const base = {
      inputFormat,
      importedCount: active?.error ? 0 : (active?.nodes?.length || 0),
      convertible: Boolean(parsed?.length),
      conversions,
    };
    if (compact) return base;
    return {
      nodes: active?.error ? [] : active.nodes,
      warnings: active?.error ? [] : active.warnings,
      ...(active?.error && { error: active.error }),
      ...base,
    };
  }
  if (Object.hasOwn(CLIENTS, inputFormat) && conversions[inputFormat]?.error) {
    throw Error(conversions[inputFormat].error);
  }
  const succeeded = Object.keys(CLIENTS).filter(
    (id) => !conversions[id]?.error && Array.isArray(conversions[id]?.nodes),
  );
  if (!succeeded.length) {
    throw Error(conversions[client]?.error || "无法解析订阅节点，或来源含目标客户端不支持的协议");
  }
  const primary = Object.hasOwn(CLIENTS, inputFormat)
    ? conversions[inputFormat]
    : !conversions[client]?.error
      ? conversions[client]
      : conversions[succeeded[0]];
  const base = {
    inputFormat,
    importedCount: primary?.nodes?.length || 0,
    convertible: Boolean(parsed?.length),
    conversions,
  };
  if (compact) return base;
  return {
    nodes: conversions[client]?.error ? [] : conversions[client].nodes,
    warnings: conversions[client]?.error ? [] : conversions[client].warnings,
    ...base,
  };
}

const SAFE_UPSTREAM_ERRORS = new Set([
  '上游地址无效',
  '公共后端的上游地址须使用 HTTPS',
  '上游地址须使用 HTTP 或 HTTPS',
  '公共后端的上游地址须使用默认 HTTPS 端口 443',
  '上游地址不能在域名前包含用户名或密码',
  '上游地址不能包含 # 片段',
  '上游地址指向受限网络',
  '上游域名解析失败',
  '上游重定向不受支持',
  '上游重定向地址无效',
  '上游响应超过大小限制',
  '上游响应解压失败',
  '上游响应编码不受支持',
]);

function parseUpdateInterval(value) {
  const raw = Array.isArray(value) ? value[0] : value;
  const text = String(raw ?? '').trim();
  if (!/^\d+$/.test(text)) return null;
  const hours = Number(text);
  if (!Number.isSafeInteger(hours) || hours < 1 || hours > 8760) return null;
  return hours;
}

export async function fetchSource(url, options) {
  const request = options.request || defaultUpstreamRequest;
  const params = {
    method: 'GET', maxBytes: options.upstreamBytes, signal: AbortSignal.timeout(options.upstreamTimeout),
    // Some providers only send subscription-userinfo to recognized clients.
    policy: { ...options.policy, ignoreFragment: true },
    headers: { 'Accept-Encoding': 'identity', 'User-Agent': 'clash.meta/v1.19.34' },
  };
  let response;
  try {
    response = await request(url, params);
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError' || error?.code === 'ABORT_ERR') {
      throw Error('拉取失败（上游请求超时）');
    }
    if (SAFE_UPSTREAM_ERRORS.has(error?.message)) {
      throw Error('拉取失败（' + error.message + '）');
    }
    throw Error('拉取失败');
  }
  if (!response || response.status < 200 || response.status >= 300) {
    const status = response ? '（上游 HTTP ' + response.status + '）' : '';
    throw Error('拉取失败' + status);
  }
  const rawUserinfo =
    findHeader(response.headers, 'subscription-userinfo') ??
    findHeader(response.headers, 'subscription_userinfo');
  const updateInterval = parseUpdateInterval(findHeader(response.headers, 'profile-update-interval'));
  return {
    text: response.text,
    info: parseUserinfo(rawUserinfo) || parseBodyUserinfo(response.text),
    ...(updateInterval !== null && { updateInterval }),
    updatedAt: new Date().toISOString(),
  };
}

export async function mapSources(sources, concurrency, process) {
  const results = [];
  for (let i = 0; i < sources.length; i += concurrency) {
    results.push(...await Promise.all(sources.slice(i, i + concurrency).map(process)));
  }
  return results;
}

async function compileStatic(data, compileRequest) {
  if (!Object.hasOwn(CLIENTS, data.client)) throw Error('未知客户端');
  const manual = excludesSubscriptionNodes(data.client, data.config)
    ? onlyManualNodes(data.config.nodes || [])
    : withoutRemoteNodes(data.config.nodes || [], data.sources || []);
  const config = {
    ...data.config,
    nodes: mergeNodes(
      data.client,
      [{ id: SUBSCRIPTION_MANUAL_ID, name: '手工节点', nodes: manual }],
      ['DIRECT', 'REJECT', ...(data.config.groups || []).map(({ name }) => name)],
    ),
  };
  return compileRequest({ ...data, config, mode: 'full', sources: data.sources || [] });
}

export async function compilePublished(data, options, compileRequest, getSnapshot) {
  if (!Object.hasOwn(CLIENTS, data.client)) throw Error('未知客户端');
  if (!embedsSubscriptionNodes(data.client, data.config)) {
    const result = await compileStatic(data, compileRequest);
    return { ...result, info: null, sourceStats: [], sourceVersions: new Map(), isStatic: true };
  }
  // Fetch and persist all snapshots before CPU-heavy conversion so isolate termination
  // (e.g. Cloudflare Workers Error 1102) cannot leave sibling snapshot leases dangling.
  const snapshots = await mapSources(data.sources, options.concurrency, async (source) => {
    try {
      return { source, snapshot: await getSnapshot(source) };
    } catch (error) {
      if (error.status) throw error;
      throw Error('订阅「' + source.name + '」' + error.message);
    }
  });
  const fetched = await mapSources(snapshots, options.concurrency, async ({ source, snapshot }) => {
    try {
      const converted = await parseUpstream(snapshot.text, data.client, options.loadUtilities);
      return {
        ...source,
        ...converted,
        info: snapshot.info,
        ...(snapshot.updateInterval !== undefined && { updateInterval: snapshot.updateInterval }),
        updatedAt: snapshot.updatedAt,
        version: snapshot.version,
      };
    } catch (error) {
      if (error.status) throw error;
      throw Error('订阅「' + source.name + '」' + error.message);
    }
  });
  const manual = withoutRemoteNodes(data.config.nodes || [], data.sources);
  const config = {
    ...data.config,
    nodeWarnings: [
      ...(data.config.nodeWarnings || []),
      ...fetched.flatMap(({ name, warnings }) => warnings.map((warning) => name + '：' + warning)),
    ],
    nodes: mergeNodes(
      data.client,
      [{ id: SUBSCRIPTION_MANUAL_ID, name: '手工节点', nodes: manual }, ...fetched],
      ['DIRECT', 'REJECT', ...(data.config.groups || []).map(({ name }) => name)],
      { remoteProviders: data.config.remoteProviders },
    ),
  };
  const result = await compileRequest({ ...data, config, mode: 'full', sources: [] });
  const sourceStats = fetched.filter(({ updatedAt }) => updatedAt)
    .map(({ id, info, nodes, updatedAt }) => ({ id, info, updatedAt, nodeCount: nodes.length }));
  const sourceVersions = new Map(fetched.map(({ url, version }) => [url, version]));
  const updateInterval = data.sources.length === 1 ? (fetched[0]?.updateInterval ?? null) : null;
  return {
    ...result,
    info: data.sources.length === 1 ? fetched[0]?.info : null,
    ...(updateInterval !== null && { updateInterval }),
    sourceStats,
    sourceVersions,
    isStatic: data.sources.length === 0,
  };
}
