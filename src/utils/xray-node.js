import { getLocale, tx } from "../shared/i18n.js";
import { parseJsonc } from "../shared/compiler/shared.js";
import { XRAY_NON_PROXY_PROTOCOLS } from "../shared/xray.js";

const UNSAFE_KEYS = new Set(["__proto__", "prototype", "constructor"]);

export const XRAY_OUTBOUND_PROTOCOLS = [
  "vless",
  "vmess",
  "trojan",
  "shadowsocks",
  "hysteria",
  "wireguard",
  "socks",
  "http",
  "masque",
];

export const XRAY_STRUCTURED_PROTOCOLS = new Set([
  "vless",
  "vmess",
  "trojan",
  "shadowsocks",
  "hysteria",
  "wireguard",
  "socks",
  "http",
]);

export const XRAY_SS_METHODS = [
  "2022-blake3-aes-128-gcm",
  "2022-blake3-aes-256-gcm",
  "2022-blake3-chacha20-poly1305",
  "aes-256-gcm",
  "aes-128-gcm",
  "chacha20-ietf-poly1305",
  "xchacha20-ietf-poly1305",
];

export const XRAY_VMESS_SECURITIES = [
  "auto",
  "aes-128-gcm",
  "chacha20-poly1305",
  "none",
  "zero",
];

export const XRAY_VLESS_FLOWS = [
  "xtls-rprx-vision",
  "xtls-rprx-vision-udp443",
];

export const XRAY_TRANSPORTS = [
  "raw",
  "ws",
  "xhttp",
  "grpc",
  "httpupgrade",
  "kcp",
];

export const XRAY_SECURITIES = ["none", "tls", "reality"];

export const XRAY_FINGERPRINTS = [
  "chrome",
  "firefox",
  "safari",
  "ios",
  "android",
  "edge",
  "360",
  "qq",
  "random",
  "randomized",
];

export const XRAY_XHTTP_MODES = [
  "auto",
  "packet-up",
  "stream-up",
  "stream-one",
];

function sanitizePlain(value) {
  if (Array.isArray(value)) return value.map(sanitizePlain);
  if (!value || typeof value !== "object") return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (UNSAFE_KEYS.has(k) || v === undefined || typeof v === "function" || typeof v === "symbol") {
      continue;
    }
    out[k] = sanitizePlain(v);
  }
  return out;
}

function splitList(value) {
  return String(value ?? "")
    .split(/[,\r\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function formatHostPort(address, port) {
  const host = String(address || "").trim();
  if (!host) return "";
  if (port === undefined || port === null || port === "") return host;
  return host.includes(":") && !host.startsWith("[") ? `[${host}]:${port}` : `${host}:${port}`;
}

function parseHostPort(endpoint) {
  const raw = String(endpoint || "").trim();
  if (!raw) return { address: "", port: "" };
  const v6 = /^\[([^\]]+)\](?::(\d+))?$/.exec(raw);
  if (v6) return { address: v6[1], port: v6[2] ? Number(v6[2]) : "" };
  const idx = raw.lastIndexOf(":");
  if (idx > 0 && raw.indexOf(":") === idx) {
    const portStr = raw.slice(idx + 1).trim();
    if (/^\d+$/.test(portStr)) {
      return { address: raw.slice(0, idx).trim(), port: Number(portStr) };
    }
  }
  return { address: raw, port: "" };
}

export function newXrayProxyNode(tag = "proxy", protocol = "vless") {
  const proto = String(protocol || "vless").trim() || "vless";
  const cleanTag = String(tag ?? "");
  if (proto === "vmess") {
    return {
      tag: cleanTag,
      protocol: "vmess",
      settings: { address: "", port: 443, id: "", security: "auto" },
      streamSettings: { network: "raw", security: "none" },
    };
  }
  if (proto === "trojan") {
    return {
      tag: cleanTag,
      protocol: "trojan",
      settings: { address: "", port: 443, password: "" },
      streamSettings: { network: "raw", security: "tls", tlsSettings: {} },
    };
  }
  if (proto === "shadowsocks") {
    return {
      tag: cleanTag,
      protocol: "shadowsocks",
      settings: {
        address: "",
        port: 8388,
        method: "2022-blake3-aes-128-gcm",
        password: "",
      },
    };
  }
  if (proto === "hysteria") {
    return {
      tag: cleanTag,
      protocol: "hysteria",
      settings: { address: "", port: 443, version: 2 },
      streamSettings: {
        network: "hysteria",
        security: "tls",
        hysteriaSettings: { version: 2, auth: "" },
        tlsSettings: {},
      },
    };
  }
  if (proto === "wireguard") {
    return {
      tag: cleanTag,
      protocol: "wireguard",
      settings: {
        secretKey: "",
        address: ["10.0.0.2/32"],
        peers: [{ publicKey: "", endpoint: "" }],
        mtu: 1420,
      },
    };
  }
  if (proto === "socks") {
    return {
      tag: cleanTag,
      protocol: "socks",
      settings: { address: "", port: 1080 },
    };
  }
  if (proto === "http") {
    return {
      tag: cleanTag,
      protocol: "http",
      settings: { address: "", port: 8080 },
    };
  }
  if (proto === "masque") {
    return {
      tag: cleanTag,
      protocol: "masque",
      settings: { address: "", port: 443 },
    };
  }
  return {
    tag: cleanTag,
    protocol: proto,
    settings: { address: "", port: 443, id: "", encryption: "none" },
    streamSettings: { network: "raw", security: "none" },
  };
}

export function xrayNodeEndpoint(node) {
  const s = node?.settings;
  if (!s || typeof s !== "object") return "";
  if (node.protocol === "wireguard" || s.peers?.[0]?.endpoint) {
    return String(s.peers?.[0]?.endpoint || "").trim();
  }
  if (typeof s.address === "string" && s.address.trim()) {
    return formatHostPort(s.address, s.port);
  }
  const target = s.vnext?.[0] || s.servers?.[0];
  if (target?.address) {
    return formatHostPort(target.address, target.port);
  }
  return "";
}

export function xrayNodeTypeBadge(node) {
  return String(node?.protocol || "").trim();
}

export function xrayNodePreview(node) {
  const addr = xrayNodeEndpoint(node);
  const net = node?.streamSettings?.network || node?.streamSettings?.method || "";
  const sec = node?.streamSettings?.security || "";
  return [addr, net, sec && sec !== "none" ? sec : ""].filter(Boolean).join(" · ");
}

function endpointObj(node) {
  const s = node?.settings;
  if (!s || typeof s !== "object") return null;
  if (s.address !== undefined) return s;
  if (Array.isArray(s.vnext) && s.vnext[0] && typeof s.vnext[0] === "object") return s.vnext[0];
  if (Array.isArray(s.servers) && s.servers[0] && typeof s.servers[0] === "object") return s.servers[0];
  return s;
}

function userObj(node) {
  const s = node?.settings;
  if (!s || typeof s !== "object") return null;
  if (s.id !== undefined) return s;
  if (Array.isArray(s.vnext) && s.vnext[0]?.users?.[0] && typeof s.vnext[0].users[0] === "object") {
    return s.vnext[0].users[0];
  }
  return s;
}

function socksAuthObj(node) {
  const s = node?.settings;
  if (!s || typeof s !== "object") return null;
  if (s.address !== undefined || s.user !== undefined || s.pass !== undefined) return s;
  if (Array.isArray(s.servers) && s.servers[0]?.users?.[0] && typeof s.servers[0].users[0] === "object") {
    return s.servers[0].users[0];
  }
  return s;
}

export function readXrayNodeFields(node) {
  const proto = String(node?.protocol || "vless").trim();
  const s = node?.settings && typeof node.settings === "object" ? node.settings : {};
  const ep = endpointObj(node) || {};
  const u = userObj(node) || {};
  const auth = socksAuthObj(node) || {};
  const st = node?.streamSettings && typeof node.streamSettings === "object" ? node.streamSettings : {};
  const rawNet = String(st.network || st.method || (proto === "hysteria" ? "hysteria" : "raw"));
  const network = rawNet === "tcp" ? "raw" : rawNet === "splithttp" ? "xhttp" : rawNet;
  const security = String(st.security || (proto === "hysteria" ? "tls" : "none"));
  const ws = network === "httpupgrade" ? st.httpupgradeSettings || {} : st.wsSettings || {};
  const xh = st.xhttpSettings || st.splithttpSettings || {};
  const grpc = st.grpcSettings || {};
  const tls = st.tlsSettings || {};
  const reality = st.realitySettings || {};
  const hy = st.hysteriaSettings || {};
  const udpMasks = Array.isArray(st.finalmask?.udp) ? st.finalmask.udp : [];
  const salamander = udpMasks.find((m) => m && m.type === "salamander" && m.settings);
  const peer = Array.isArray(s.peers) && s.peers[0] && typeof s.peers[0] === "object" ? s.peers[0] : {};

  return {
    tag: String(node?.tag ?? ""),
    protocol: proto,
    address: typeof ep.address === "string" ? ep.address : "",
    port: ep.port ?? "",
    uuid: String(u.id ?? ""),
    flow: String(u.flow ?? ""),
    encryption: String(u.encryption ?? "none"),
    vmessSecurity: String(u.security ?? "auto"),
    password: String(ep.password ?? s.password ?? ""),
    method: String(ep.method ?? s.method ?? ""),
    user: String(auth.user ?? ""),
    pass: String(auth.pass ?? ""),
    hysteriaAuth: String(hy.auth ?? ""),
    salamanderPassword: String(salamander?.settings?.password ?? ""),
    wgEndpoint: String(peer.endpoint ?? ""),
    wgPublicKey: String(peer.publicKey ?? ""),
    wgPreSharedKey: String(peer.preSharedKey ?? ""),
    wgSecretKey: String(s.secretKey ?? ""),
    wgAddress: Array.isArray(s.address) ? s.address.join(", ") : String(s.address ?? ""),
    wgMtu: s.mtu ?? "",
    wgReserved: Array.isArray(s.reserved) ? s.reserved.join(",") : "",
    network,
    security,
    wsPath: String(ws.path ?? ""),
    wsHost: String(ws.host ?? ws.headers?.Host ?? ws.headers?.host ?? ""),
    xhttpPath: String(xh.path ?? ""),
    xhttpHost: String(xh.host ?? ""),
    xhttpMode: String(xh.mode ?? "auto"),
    grpcServiceName: String(grpc.serviceName ?? ""),
    grpcAuthority: String(grpc.authority ?? ""),
    tlsServerName: String(tls.serverName ?? ""),
    tlsFingerprint: String(tls.fingerprint ?? ""),
    tlsAlpn: Array.isArray(tls.alpn) ? tls.alpn.join(", ") : String(tls.alpn ?? ""),
    realityServerName: String(reality.serverName ?? ""),
    realityPublicKey: String(reality.password ?? reality.publicKey ?? ""),
    realityShortId: String(reality.shortId ?? ""),
    realityFingerprint: String(reality.fingerprint ?? ""),
    realitySpiderX: String(reality.spiderX ?? ""),
    dialerProxy: String(st.sockopt?.dialerProxy ?? ""),
  };
}

function setOptionalStr(obj, key, value) {
  const str = String(value ?? "");
  if (str.trim()) obj[key] = str;
  else delete obj[key];
}

function cleanEmptyObject(parent, key) {
  if (
    parent[key] &&
    typeof parent[key] === "object" &&
    !Array.isArray(parent[key]) &&
    !Object.keys(parent[key]).length
  ) {
    delete parent[key];
  }
}

function ensureSettings(next) {
  if (!next.settings || typeof next.settings !== "object" || Array.isArray(next.settings)) {
    next.settings = {};
  }
  return next.settings;
}

function ensureStream(next) {
  if (!next.streamSettings || typeof next.streamSettings !== "object" || Array.isArray(next.streamSettings)) {
    next.streamSettings = {};
  }
  return next.streamSettings;
}

function mutableEndpointTarget(next) {
  const s = ensureSettings(next);
  if (s.address === undefined && Array.isArray(s.vnext) && s.vnext[0] && typeof s.vnext[0] === "object") {
    return s.vnext[0];
  }
  if (s.address === undefined && Array.isArray(s.servers) && s.servers[0] && typeof s.servers[0] === "object") {
    return s.servers[0];
  }
  return s;
}

function mutableUserTarget(next) {
  const s = ensureSettings(next);
  if (s.id === undefined && Array.isArray(s.vnext) && s.vnext[0] && typeof s.vnext[0] === "object") {
    if (!Array.isArray(s.vnext[0].users) || !s.vnext[0].users[0] || typeof s.vnext[0].users[0] !== "object") {
      s.vnext[0].users = [{}];
    }
    return s.vnext[0].users[0];
  }
  return s;
}

function ensureWgPeer(next) {
  const s = ensureSettings(next);
  if (!Array.isArray(s.peers) || !s.peers[0] || typeof s.peers[0] !== "object") {
    s.peers = [{}];
  }
  return s.peers[0];
}

export function patchXrayNode(node, field, value) {
  const next = sanitizePlain(node && typeof node === "object" ? node : newXrayProxyNode());

  if (field === "tag") {
    next.tag = String(value ?? "");
    return next;
  }

  if (field === "address") {
    const ep = mutableEndpointTarget(next);
    ep.address = String(value ?? "");
    return next;
  }

  if (field === "port") {
    const ep = mutableEndpointTarget(next);
    if (value === "" || value === null || value === undefined) {
      delete ep.port;
    } else {
      const num = Number(value);
      ep.port = Number.isFinite(num) ? Math.trunc(num) : value;
    }
    return next;
  }

  if (field === "uuid") {
    const u = mutableUserTarget(next);
    u.id = String(value ?? "");
    return next;
  }

  if (field === "flow") {
    const u = mutableUserTarget(next);
    setOptionalStr(u, "flow", value);
    return next;
  }

  if (field === "encryption") {
    const u = mutableUserTarget(next);
    const val = String(value ?? "").trim();
    u.encryption = val || "none";
    return next;
  }

  if (field === "vmessSecurity") {
    const u = mutableUserTarget(next);
    u.security = String(value || "auto");
    return next;
  }

  if (field === "password") {
    const ep = mutableEndpointTarget(next);
    ep.password = String(value ?? "");
    return next;
  }

  if (field === "method") {
    const ep = mutableEndpointTarget(next);
    ep.method = String(value ?? "");
    return next;
  }

  if (field === "user" || field === "pass") {
    const s = ensureSettings(next);
    const useNested =
      s.address === undefined &&
      s.user === undefined &&
      s.pass === undefined &&
      Array.isArray(s.servers) &&
      s.servers[0] &&
      typeof s.servers[0] === "object";
    if (useNested) {
      const srv = s.servers[0];
      const existing = Array.isArray(srv.users) && srv.users[0] && typeof srv.users[0] === "object"
        ? { ...srv.users[0] }
        : {};
      setOptionalStr(existing, field, value);
      if (existing.user || existing.pass) {
        srv.users = [{ user: existing.user || "", pass: existing.pass || "" }];
      } else {
        delete srv.users;
      }
    } else {
      setOptionalStr(s, field, value);
    }
    return next;
  }

  if (field === "hysteriaAuth") {
    const st = ensureStream(next);
    st.network = "hysteria";
    st.hysteriaSettings = {
      ...(st.hysteriaSettings && typeof st.hysteriaSettings === "object" ? st.hysteriaSettings : {}),
      version: 2,
      auth: String(value ?? ""),
    };
    return next;
  }

  if (field === "salamanderPassword") {
    const pw = String(value ?? "").trim();
    const st = ensureStream(next);
    const prevUdp = Array.isArray(st.finalmask?.udp) ? st.finalmask.udp : [];
    const others = prevUdp.filter((m) => !(m && m.type === "salamander"));
    if (pw) {
      st.finalmask = {
        ...(st.finalmask && typeof st.finalmask === "object" ? st.finalmask : {}),
        udp: [{ type: "salamander", settings: { password: pw } }, ...others],
      };
    } else if (st.finalmask && typeof st.finalmask === "object") {
      if (others.length) st.finalmask.udp = others;
      else delete st.finalmask.udp;
      cleanEmptyObject(st, "finalmask");
      cleanEmptyObject(next, "streamSettings");
    }
    return next;
  }

  if (field === "wgEndpoint") {
    ensureWgPeer(next).endpoint = String(value ?? "");
    return next;
  }
  if (field === "wgPublicKey") {
    ensureWgPeer(next).publicKey = String(value ?? "");
    return next;
  }
  if (field === "wgPreSharedKey") {
    setOptionalStr(ensureWgPeer(next), "preSharedKey", value);
    return next;
  }
  if (field === "wgSecretKey") {
    ensureSettings(next).secretKey = String(value ?? "");
    return next;
  }
  if (field === "wgAddress") {
    const list = splitList(value);
    ensureSettings(next).address = list;
    return next;
  }
  if (field === "wgMtu") {
    const s = ensureSettings(next);
    if (value === "" || value === null || value === undefined) delete s.mtu;
    else {
      const num = Number(value);
      if (Number.isFinite(num) && num > 0) s.mtu = Math.trunc(num);
    }
    return next;
  }
  if (field === "wgReserved") {
    const s = ensureSettings(next);
    const raw = String(value ?? "").trim();
    if (!raw) {
      delete s.reserved;
    } else {
      const parts = raw.split(",").map((x) => Number(x.trim()));
      if (parts.length === 3 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
        s.reserved = parts;
      }
    }
    return next;
  }

  if (field === "network") {
    const nextNet = String(value || "raw").trim() || "raw";
    const st = ensureStream(next);
    delete st.method;
    st.network = nextNet;
    const transportBlocks = [
      ["ws", "wsSettings"],
      ["httpupgrade", "httpupgradeSettings"],
      ["xhttp", "xhttpSettings"],
      ["xhttp", "splithttpSettings"],
      ["grpc", "grpcSettings"],
      ["kcp", "kcpSettings"],
      ["raw", "rawSettings"],
      ["raw", "tcpSettings"],
      ["hysteria", "hysteriaSettings"],
    ];
    for (const [owner, prop] of transportBlocks) {
      if (owner !== nextNet && prop in st) delete st[prop];
    }
    if (nextNet === "ws" && !st.wsSettings) st.wsSettings = { path: "/" };
    else if (nextNet === "httpupgrade" && !st.httpupgradeSettings) st.httpupgradeSettings = { path: "/" };
    else if (nextNet === "xhttp" && !st.xhttpSettings) st.xhttpSettings = { path: "/", mode: "auto" };
    else if (nextNet === "grpc" && !st.grpcSettings) st.grpcSettings = { serviceName: "" };
    return next;
  }

  if (field === "security") {
    const nextSec = String(value || "none").trim() || "none";
    const st = ensureStream(next);
    const prevSni = st.tlsSettings?.serverName || st.realitySettings?.serverName || "";
    const prevFp = st.tlsSettings?.fingerprint || st.realitySettings?.fingerprint || "";
    st.security = nextSec;
    if (nextSec === "none") {
      delete st.tlsSettings;
      delete st.realitySettings;
    } else if (nextSec === "tls") {
      delete st.realitySettings;
      st.tlsSettings = {
        ...(st.tlsSettings && typeof st.tlsSettings === "object" ? st.tlsSettings : {}),
        ...(prevSni && !st.tlsSettings?.serverName ? { serverName: prevSni } : {}),
        ...(prevFp && !st.tlsSettings?.fingerprint ? { fingerprint: prevFp } : {}),
      };
    } else if (nextSec === "reality") {
      delete st.tlsSettings;
      const existing = st.realitySettings && typeof st.realitySettings === "object" ? st.realitySettings : {};
      st.realitySettings = {
        ...(prevSni && !existing.serverName ? { serverName: prevSni } : {}),
        fingerprint: existing.fingerprint || prevFp || "chrome",
        ...(existing.password === undefined && existing.publicKey === undefined ? { password: "" } : {}),
        ...(existing.shortId === undefined ? { shortId: "" } : {}),
        ...existing,
      };
    }
    return next;
  }

  if (field === "wsPath" || field === "wsHost") {
    const st = ensureStream(next);
    const key = st.network === "httpupgrade" ? "httpupgradeSettings" : "wsSettings";
    const block = (st[key] = { ...(st[key] && typeof st[key] === "object" ? st[key] : {}) });
    if (field === "wsPath") {
      block.path = String(value ?? "");
    } else {
      setOptionalStr(block, "host", value);
      if (block.headers && typeof block.headers === "object") {
        delete block.headers.Host;
        delete block.headers.host;
        cleanEmptyObject(block, "headers");
      }
    }
    return next;
  }

  if (field === "xhttpPath" || field === "xhttpHost" || field === "xhttpMode") {
    const st = ensureStream(next);
    const block = (st.xhttpSettings = {
      ...(st.xhttpSettings && typeof st.xhttpSettings === "object" ? st.xhttpSettings : {}),
    });
    delete st.splithttpSettings;
    if (field === "xhttpPath") block.path = String(value ?? "");
    else if (field === "xhttpHost") setOptionalStr(block, "host", value);
    else block.mode = String(value || "auto");
    return next;
  }

  if (field === "grpcServiceName" || field === "grpcAuthority") {
    const st = ensureStream(next);
    const block = (st.grpcSettings = {
      ...(st.grpcSettings && typeof st.grpcSettings === "object" ? st.grpcSettings : {}),
    });
    if (field === "grpcServiceName") block.serviceName = String(value ?? "");
    else setOptionalStr(block, "authority", value);
    return next;
  }

  if (field === "tlsServerName" || field === "tlsFingerprint" || field === "tlsAlpn") {
    const st = ensureStream(next);
    const tls = (st.tlsSettings = {
      ...(st.tlsSettings && typeof st.tlsSettings === "object" ? st.tlsSettings : {}),
    });
    if (field === "tlsServerName") setOptionalStr(tls, "serverName", value);
    else if (field === "tlsFingerprint") setOptionalStr(tls, "fingerprint", value);
    else {
      const list = splitList(value);
      if (list.length) tls.alpn = list;
      else delete tls.alpn;
    }
    return next;
  }

  if (
    field === "realityServerName" ||
    field === "realityPublicKey" ||
    field === "realityShortId" ||
    field === "realityFingerprint" ||
    field === "realitySpiderX"
  ) {
    const st = ensureStream(next);
    const reality = (st.realitySettings = {
      ...(st.realitySettings && typeof st.realitySettings === "object" ? st.realitySettings : {}),
    });
    if (field === "realityServerName") setOptionalStr(reality, "serverName", value);
    else if (field === "realityPublicKey") {
      const pubKeyField =
        reality.publicKey !== undefined && reality.password === undefined ? "publicKey" : "password";
      reality[pubKeyField] = String(value ?? "");
    } else if (field === "realityShortId") {
      reality.shortId = String(value ?? "");
    } else if (field === "realityFingerprint") {
      setOptionalStr(reality, "fingerprint", value);
    } else if (field === "realitySpiderX") {
      setOptionalStr(reality, "spiderX", value);
    }
    return next;
  }

  if (field === "dialerProxy") {
    const dp = String(value ?? "").trim();
    if (dp) {
      const st = ensureStream(next);
      st.sockopt = {
        ...(st.sockopt && typeof st.sockopt === "object" ? st.sockopt : {}),
        dialerProxy: dp,
      };
    } else if (next.streamSettings?.sockopt && typeof next.streamSettings.sockopt === "object") {
      delete next.streamSettings.sockopt.dialerProxy;
      cleanEmptyObject(next.streamSettings, "sockopt");
      cleanEmptyObject(next, "streamSettings");
    }
    return next;
  }

  return next;
}

export function changeXrayNodeProtocol(node, nextProtocol) {
  const prev = node && typeof node === "object" ? node : {};
  const prevFields = readXrayNodeFields(prev);
  const next = newXrayProxyNode(prevFields.tag, nextProtocol);
  if (prev.sendThrough) next.sendThrough = prev.sendThrough;
  if (prev.targetStrategy) next.targetStrategy = prev.targetStrategy;
  if (prev.mux) next.mux = sanitizePlain(prev.mux);
  if (Array.isArray(prev._subIds) && prev._subIds.length) next._subIds = [...prev._subIds];

  if (next.protocol === "wireguard") {
    const endpoint =
      prevFields.wgEndpoint || formatHostPort(prevFields.address, prevFields.port);
    if (endpoint) next.settings.peers[0].endpoint = endpoint;
  } else {
    let address = prevFields.address;
    let port = prevFields.port;
    if (!address && prevFields.wgEndpoint) {
      const parsed = parseHostPort(prevFields.wgEndpoint);
      address = parsed.address;
      if (parsed.port) port = parsed.port;
    }
    if (address) next.settings.address = address;
    if (port !== "" && port !== undefined && port !== null) next.settings.port = port;
  }
  return next;
}

export function serializeXrayNode(node) {
  if (!node || typeof node !== "object") return "{}";
  const { _subId, _subIds, _native, ...clean } = node;
  return JSON.stringify(clean, null, 2);
}

export function parseEditedXrayNode(text, locale = getLocale()) {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) {
    return { error: tx("出站配置不能为空", "Outbound config cannot be empty", locale) };
  }
  let parsed;
  try {
    parsed = parseJsonc(trimmed, locale);
  } catch (err) {
    return { error: err.message };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { error: tx("Xray 出站配置须为 JSON 对象", "Xray outbound config must be a JSON object", locale) };
  }
  const clean = sanitizePlain(parsed);
  delete clean._subId;
  delete clean._subIds;
  delete clean._native;
  const proto = String(clean.protocol || "").trim();
  if (!proto || XRAY_NON_PROXY_PROTOCOLS.has(proto)) {
    return {
      error: tx(
        "Xray 代理出站必须指定代理协议（不能为 freedom / blackhole / dns / loopback）",
        "Xray proxy outbound must specify a proxy protocol (cannot be freedom, blackhole, dns, or loopback)",
        locale,
      ),
    };
  }
  return { node: clean };
}

