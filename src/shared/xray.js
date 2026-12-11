import { getLocale, tx } from "./i18n.js";
import { applyNodeOrder, isEntryEnabled, lines, XRAY_SERVER_INBOUND_PROTOCOLS } from "./model.js";
import {
  addArrayComment,
  addMapComment,
  groupIncludedSubscriptions,
  matchGroupNodes,
  optInt,
  parseHostsMap,
  parseJsonc,
  sectionError,
  shiftArrayComments,
} from "./compiler/shared.js";

export const XRAY_NON_PROXY_PROTOCOLS = new Set([
  "freedom",
  "blackhole",
  "dns",
  "loopback",
]);

export const XRAY_NO_MUX_PROTOCOLS = new Set([
  "hysteria",
  "wireguard",
  "masque",
]);

const DEFAULT_XRAY_BUILTIN_INBOUNDS = ["socks", "http", "tun", "dns"];

const splitLines = (v) =>
  (Array.isArray(v) ? v : String(v ?? "").split(/\r?\n/))
    .map((s) => String(s ?? "").trim())
    .filter(Boolean);

export function isXrayNoMuxNode(node) {
  if (!node || typeof node !== "object") return true;
  if (XRAY_NON_PROXY_PROTOCOLS.has(node.protocol) || XRAY_NO_MUX_PROTOCOLS.has(node.protocol)) {
    return true;
  }
  if (node.protocol === "vless") {
    if (String(node.settings?.flow || "").trim()) return true;
    const vnext = node.settings?.vnext;
    if (Array.isArray(vnext)) {
      for (const srv of vnext) {
        if (Array.isArray(srv?.users) && srv.users.some((u) => String(u?.flow || "").trim())) {
          return true;
        }
      }
    }
  }
  return false;
}

function parseHeaderLines(text) {
  const map = {};
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (key) map[key] = val;
  }
  return Object.keys(map).length ? map : null;
}

function buildXrayBalancer(b, selector = splitLines(b.selector)) {
  return {
    tag: String(b.tag || "").trim(),
    selector,
    strategy: { type: b.strategy || "random" },
    ...(String(b.fallbackTag || "").trim()
      ? { fallbackTag: String(b.fallbackTag).trim() }
      : {}),
  };
}

function buildXrayBalancers(config, rawConfig, outbounds, { mode, comments, locale = getLocale() }) {
  const balancers = [];
  const disabled = [];
  const omittedFallbacks = new Map();
  const nodes = (config.nodes || []).filter(isXrayNode);
  const tags = outbounds.map(({ tag }) => tag).filter(Boolean).sort();
  const prefixTags = new Set(tags.filter((tag, index) => tags[index + 1]?.startsWith(tag)));
  const used = new Set(tags);
  const manualSelectors = (config.balancers || []).flatMap((b) => splitLines(b.selector));
  const outboundsByTag = new Map(outbounds.map((node) => [node.tag, node]));
  const aliases = new Map();
  let aliasIndex = 0;
  const aliasConflicts = (alias) => tags.some((tag) => tag.startsWith(alias) || alias.startsWith(tag)) ||
    manualSelectors.some((prefix) => alias.startsWith(prefix));
  function exactSelector(tag) {
    if (!prefixTags.has(tag)) return tag;
    if (aliases.has(tag)) return aliases.get(tag);
    // Xray expands every selector as a prefix. Give ambiguous tags their own outbound.
    let alias;
    do {
      alias = "SubGraft-" + ++aliasIndex + ":";
      if (aliasConflicts(alias)) {
        alias = String.fromCodePoint(0xf0000 + aliasIndex) + alias;
      }
    } while (used.has(alias) || aliasConflicts(alias));
    used.add(alias);
    aliases.set(tag, alias);
    outbounds.push({ ...outboundsByTag.get(tag), tag: alias });
    return alias;
  }

  for (const [idx, b] of (rawConfig?.balancers || config.balancers || []).entries()) {
    if (rawConfig && !isEntryEnabled(rawConfig, "balancers", b, idx)) {
      if (comments) disabled.push({ idx: balancers.length, block: JSON.stringify(buildXrayBalancer(b), null, 2) });
      continue;
    }
    const tag = String(b.tag || "").trim();
    if (!tag) continue;
    const selector = splitLines(b.selector);
    const includesSources = groupIncludedSubscriptions(b).length > 0;
    const matches = matchGroupNodes(b, nodes, (node) => node.tag, locale);
    const fallbackTag = String(b.fallbackTag || "").trim();
    for (const nodeTag of matches) {
      if (!selector.some((prefix) => nodeTag.startsWith(prefix))) selector.push(exactSelector(nodeTag));
    }
    if (mode === "full" && !selector.length) {
      if (fallbackTag) {
        omittedFallbacks.set(tag, fallbackTag);
        continue;
      }
      if (includesSources) {
        throw sectionError(
          "groups",
          tx(
            "负载均衡器 " + tag + " 没有匹配的出站",
            'Balancer "' + tag + '" has no matching outbounds',
            locale,
          ),
        );
      }
      continue;
    }
    if (selector.length || (mode !== "full" && includesSources)) {
      balancers.push(buildXrayBalancer(b, selector));
    }
  }
  return { balancers, disabled, aliases, omittedFallbacks };
}

function buildXrayDnsServer(s) {
  const address = String(s.address || "").trim();
  if (!address) return null;
  const port = optInt(s.port);
  const timeoutMs = optInt(s.timeoutMs);
  const serveExpiredTTL = optInt(s.serveExpiredTTL);
  const domains = splitLines(s.domains);
  const expectedIPs = lines(s.expectedIPs || s.expectIPs);
  const unexpectedIPs = lines(s.unexpectedIPs);
  const tag = String(s.tag || "").trim();
  const clientIp = String(s.clientIp || "").trim();
  const simple =
    port === undefined &&
    timeoutMs === undefined &&
    !s.queryStrategy &&
    !domains.length &&
    !expectedIPs.length &&
    !unexpectedIPs.length &&
    !tag &&
    !clientIp &&
    !s.disableCache &&
    !s.serveStale &&
    !s.skipFallback &&
    !s.finalQuery;
  if (simple) return address;
  return {
    address,
    ...(port !== undefined ? { port } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(tag ? { tag } : {}),
    ...(clientIp ? { clientIp } : {}),
    ...(s.queryStrategy ? { queryStrategy: s.queryStrategy } : {}),
    ...(domains.length ? { domains } : {}),
    ...(expectedIPs.length ? { expectedIPs } : {}),
    ...(unexpectedIPs.length ? { unexpectedIPs } : {}),
    ...(s.disableCache ? { disableCache: true } : {}),
    ...(s.serveStale
      ? {
          serveStale: true,
          ...(serveExpiredTTL !== undefined ? { serveExpiredTTL } : {}),
        }
      : {}),
    ...(s.skipFallback ? { skipFallback: true } : {}),
    ...(s.finalQuery ? { finalQuery: true } : {}),
  };
}

function parseInboundPort(port, fallback) {
  const raw = String(port ?? "").trim();
  if (!raw) return fallback;
  if (/^\d+$/.test(raw)) return Number(raw);
  return raw;
}

function buildXrayFallbacks(list) {
  const out = [];
  for (const fb of list || []) {
    if (!fb || typeof fb !== "object") continue;
    const rawDest = String(fb.dest ?? "").trim();
    if (!rawDest) continue;
    const dest = /^\d+$/.test(rawDest) ? Number(rawDest) : rawDest;
    const xver = optInt(fb.xver);
    out.push({
      ...(String(fb.name || "").trim() ? { name: String(fb.name).trim() } : {}),
      ...(String(fb.alpn || "").trim() ? { alpn: String(fb.alpn).trim() } : {}),
      ...(String(fb.path || "").trim() ? { path: String(fb.path).trim() } : {}),
      dest,
      ...(xver ? { xver } : {}),
    });
  }
  return out;
}

function buildXrayServerStream(item) {
  const type = item.type;
  if (type === "wireguard") return null;

  const transport = type === "hysteria" ? "hysteria" : String(item.transport || "raw").trim() || "raw";
  const security = String(item.security || (type === "hysteria" ? "tls" : "none")).trim() || "none";
  const allowed = lines(item.allowedSourceIPs);
  const blocked = lines(item.blockedSourceIPs);

  const isPlainSs =
    type === "shadowsocks" &&
    transport === "raw" &&
    security === "none" &&
    !item.acceptProxyProtocol &&
    !allowed.length &&
    !blocked.length;
  if (isPlainSs) return null;

  const stream = {
    network: transport,
    security,
  };

  if (transport === "hysteria") {
    const hy = { version: 2 };
    const idle = optInt(item.udpIdleTimeout);
    if (idle !== undefined && idle !== 60) hy.udpIdleTimeout = idle;
    const masqType = String(item.masqueradeType || "").trim();
    const masqHeaders = parseHeaderLines(item.masqueradeHeaders);
    if (masqType === "proxy") {
      hy.masquerade = {
        type: "proxy",
        url: String(item.masqueradeUrl || "").trim(),
        ...(item.masqueradeRewriteHost ? { rewriteHost: true } : {}),
        ...(item.masqueradeInsecure ? { insecure: true } : {}),
        ...(masqHeaders ? { headers: masqHeaders } : {}),
      };
    } else if (masqType === "file") {
      hy.masquerade = {
        type: "file",
        dir: String(item.masqueradeDir || "").trim(),
        ...(masqHeaders ? { headers: masqHeaders } : {}),
      };
    } else if (masqType === "string") {
      const code = optInt(item.masqueradeStatusCode);
      hy.masquerade = {
        type: "string",
        content: String(item.masqueradeContent || ""),
        ...(code !== undefined ? { statusCode: code } : {}),
        ...(masqHeaders ? { headers: masqHeaders } : {}),
      };
    }
    stream.hysteriaSettings = hy;
  } else if (transport === "xhttp") {
    stream.xhttpSettings = {
      path: String(item.xhttpPath || "/").trim() || "/",
      ...(String(item.xhttpHost || "").trim() ? { host: String(item.xhttpHost).trim() } : {}),
      mode: String(item.xhttpMode || "auto").trim() || "auto",
    };
  } else if (transport === "ws") {
    stream.wsSettings = {
      path: String(item.wsPath || "/").trim() || "/",
      ...(String(item.wsHost || "").trim() ? { host: String(item.wsHost).trim() } : {}),
      ...(item.acceptProxyProtocol ? { acceptProxyProtocol: true } : {}),
    };
  } else if (transport === "httpupgrade") {
    stream.httpupgradeSettings = {
      path: String(item.wsPath || "/").trim() || "/",
      ...(String(item.wsHost || "").trim() ? { host: String(item.wsHost).trim() } : {}),
      ...(item.acceptProxyProtocol ? { acceptProxyProtocol: true } : {}),
    };
  } else if (transport === "grpc") {
    stream.grpcSettings = {
      serviceName: String(item.grpcServiceName || "").trim(),
      ...(String(item.grpcAuthority || "").trim() ? { authority: String(item.grpcAuthority).trim() } : {}),
    };
  } else if (transport === "raw" && item.acceptProxyProtocol) {
    stream.rawSettings = { acceptProxyProtocol: true };
  }

  if (security === "tls") {
    const certFile = String(item.tlsCertFile || "").trim();
    const keyFile = String(item.tlsKeyFile || "").trim();
    const alpn = lines(item.tlsAlpn);
    const tls = {};
    if (certFile || keyFile) {
      tls.certificates = [{ certificateFile: certFile, keyFile }];
    }
    if (alpn.length) tls.alpn = alpn;
    if (String(item.tlsMinVersion || "").trim()) tls.minVersion = String(item.tlsMinVersion).trim();
    if (item.tlsRejectUnknownSni) tls.rejectUnknownSni = true;
    if (String(item.tlsEchServerKeys || "").trim()) tls.echServerKeys = String(item.tlsEchServerKeys).trim();
    stream.tlsSettings = tls;
  } else if (security === "reality") {
    const serverNames = lines(item.realityServerNames);
    const shortIds = lines(item.realityShortIds).map((s) => (s === '""' ? "" : s));
    const xver = optInt(item.realityXver);
    const maxTimeDiff = optInt(item.realityMaxTimeDiff);
    stream.realitySettings = {
      ...(item.realityShow ? { show: true } : {}),
      target: String(item.realityTarget || "www.microsoft.com:443").trim(),
      ...(xver ? { xver } : {}),
      serverNames: serverNames.length ? serverNames : ["www.microsoft.com"],
      privateKey: String(item.realityPrivateKey || "").trim(),
      shortIds: shortIds.length ? shortIds : [""],
      ...(String(item.realityMinClientVer || "").trim()
        ? { minClientVer: String(item.realityMinClientVer).trim() }
        : {}),
      ...(String(item.realityMaxClientVer || "").trim()
        ? { maxClientVer: String(item.realityMaxClientVer).trim() }
        : {}),
      ...(maxTimeDiff ? { maxTimeDiff } : {}),
      ...(String(item.realityMldsa65Seed || "").trim()
        ? { mldsa65Seed: String(item.realityMldsa65Seed).trim() }
        : {}),
    };
  }

  const udpMasks = [];
  const tcpMasks = [];
  if (transport === "hysteria") {
    const salamanderPassword = String(item.salamanderPassword || "").trim();
    if (salamanderPassword) {
      udpMasks.push({
        type: "salamander",
        settings: { password: salamanderPassword },
      });
    }
  }
  if (allowed.length || blocked.length) {
    const filterMask = {
      type: "filter",
      settings: {
        ...(allowed.length ? { allowedSourceIPs: allowed } : {}),
        ...(blocked.length ? { blockedSourceIPs: blocked } : {}),
      },
    };
    if (transport === "hysteria") udpMasks.push(filterMask);
    else tcpMasks.push(filterMask);
  }
  let quicParams;
  if (transport === "hysteria") {
    const congestion = String(item.quicCongestion || "").trim();
    const brutalUp = String(item.quicBrutalUp || "").trim();
    const brutalDown = String(item.quicBrutalDown || "").trim();
    if (congestion || brutalUp || brutalDown) {
      quicParams = {
        ...(congestion ? { congestion } : {}),
        ...(brutalUp ? { brutalUp } : {}),
        ...(brutalDown ? { brutalDown } : {}),
      };
    }
  }
  if (udpMasks.length || tcpMasks.length || quicParams) {
    stream.finalmask = {
      ...(tcpMasks.length ? { tcp: tcpMasks } : {}),
      ...(udpMasks.length ? { udp: udpMasks } : {}),
      ...(quicParams ? { quicParams } : {}),
    };
  }

  return stream;
}

function buildXrayExtraInbound(item, sniffing, locale = getLocale()) {
  if (item.type === "custom") {
    return parseJsonc(String(item.values || "").trim(), locale);
  }
  const tag = String(item.tag || item.type + "-in").trim();
  const serverSniff =
    item.sniffing === false
      ? null
      : sniffing || { enabled: true, destOverride: ["http", "tls", "quic"], routeOnly: true };

  if (item.type === "vless") {
    const users = (item.users || []).map((u) => {
      const level = optInt(u.level);
      return {
        id: String(u.uuid || "").trim(),
        ...(String(u.flow || "").trim() ? { flow: String(u.flow).trim() } : {}),
        ...(String(u.email || "").trim() ? { email: String(u.email).trim() } : {}),
        ...(level ? { level } : {}),
      };
    });
    const fallbacks = buildXrayFallbacks(item.fallbacks);
    const streamSettings = buildXrayServerStream(item);
    return {
      tag,
      listen: item.listen || "0.0.0.0",
      port: parseInboundPort(item.port, 443),
      protocol: "vless",
      settings: {
        users,
        ...(String(item.flow || "").trim() ? { flow: String(item.flow).trim() } : {}),
        decryption: String(item.decryption || "none").trim() || "none",
        ...(fallbacks.length ? { fallbacks } : {}),
      },
      ...(streamSettings ? { streamSettings } : {}),
      ...(serverSniff ? { sniffing: serverSniff } : {}),
    };
  }

  if (item.type === "vmess") {
    const users = (item.users || []).map((u) => {
      const level = optInt(u.level);
      return {
        id: String(u.uuid || "").trim(),
        ...(String(u.email || "").trim() ? { email: String(u.email).trim() } : {}),
        ...(level ? { level } : {}),
      };
    });
    const streamSettings = buildXrayServerStream(item);
    return {
      tag,
      listen: item.listen || "0.0.0.0",
      port: parseInboundPort(item.port, 443),
      protocol: "vmess",
      settings: { users },
      ...(streamSettings ? { streamSettings } : {}),
      ...(serverSniff ? { sniffing: serverSniff } : {}),
    };
  }

  if (item.type === "trojan") {
    const users = (item.users || []).map((u) => {
      const level = optInt(u.level);
      return {
        password: String(u.password || ""),
        ...(String(u.email || "").trim() ? { email: String(u.email).trim() } : {}),
        ...(level ? { level } : {}),
      };
    });
    const fallbacks = buildXrayFallbacks(item.fallbacks);
    const streamSettings = buildXrayServerStream(item);
    return {
      tag,
      listen: item.listen || "0.0.0.0",
      port: parseInboundPort(item.port, 443),
      protocol: "trojan",
      settings: {
        users,
        ...(fallbacks.length ? { fallbacks } : {}),
      },
      ...(streamSettings ? { streamSettings } : {}),
      ...(serverSniff ? { sniffing: serverSniff } : {}),
    };
  }

  if (item.type === "shadowsocks") {
    const users = (item.users || []).map((u) => {
      const level = optInt(u.level);
      return {
        password: String(u.password || ""),
        ...(String(u.method || "").trim() ? { method: String(u.method).trim() } : {}),
        ...(String(u.email || "").trim() ? { email: String(u.email).trim() } : {}),
        ...(level ? { level } : {}),
      };
    });
    const streamSettings = buildXrayServerStream(item);
    return {
      tag,
      listen: item.listen || "0.0.0.0",
      port: parseInboundPort(item.port, 8388),
      protocol: "shadowsocks",
      settings: {
        network: item.network || "tcp,udp",
        method: item.method || "2022-blake3-aes-128-gcm",
        password: String(item.password || ""),
        ...(String(item.email || "").trim() ? { email: String(item.email).trim() } : {}),
        ...(users.length ? { users } : {}),
      },
      ...(streamSettings ? { streamSettings } : {}),
      ...(serverSniff ? { sniffing: serverSniff } : {}),
    };
  }

  if (item.type === "hysteria") {
    const users = (item.users || []).map((u) => {
      const level = optInt(u.level);
      return {
        auth: String(u.auth || ""),
        ...(String(u.email || "").trim() ? { email: String(u.email).trim() } : {}),
        ...(level ? { level } : {}),
      };
    });
    const streamSettings = buildXrayServerStream(item);
    return {
      tag,
      listen: item.listen || "0.0.0.0",
      port: parseInboundPort(item.port, 443),
      protocol: "hysteria",
      settings: {
        version: 2,
        users,
      },
      ...(streamSettings ? { streamSettings } : {}),
      ...(serverSniff ? { sniffing: serverSniff } : {}),
    };
  }

  if (item.type === "wireguard") {
    const peers = (item.peers || []).map((p) => {
      const keepAlive = optInt(p.keepAlive);
      const level = optInt(p.level);
      const allowedIPs = lines(p.allowedIPs);
      return {
        publicKey: String(p.publicKey || "").trim(),
        ...(String(p.preSharedKey || "").trim() ? { preSharedKey: String(p.preSharedKey).trim() } : {}),
        ...(allowedIPs.length ? { allowedIPs } : {}),
        ...(keepAlive ? { keepAlive } : {}),
        ...(String(p.email || "").trim() ? { email: String(p.email).trim() } : {}),
        ...(level ? { level } : {}),
      };
    });
    return {
      tag,
      listen: item.listen || "0.0.0.0",
      port: parseInboundPort(item.port, 51820),
      protocol: "wireguard",
      settings: {
        secretKey: String(item.secretKey || "").trim(),
        peers,
        mtu: optInt(item.mtu) ?? 1420,
      },
    };
  }

  if (item.type === "socks") {
    const accounts =
      item.auth === "password" && item.username
        ? [{ user: item.username, pass: item.password || "" }]
        : undefined;
    return {
      tag,
      listen: item.listen || "127.0.0.1",
      port: optInt(item.port) ?? 10818,
      protocol: "socks",
      settings: {
        auth: item.auth === "password" ? "password" : "noauth",
        ...(accounts ? { accounts } : {}),
        udp: item.udp !== false,
      },
      ...(sniffing ? { sniffing } : {}),
    };
  }
  if (item.type === "http") {
    const httpSettings = {};
    if (item.username)
      httpSettings.accounts = [{ user: item.username, pass: item.password || "" }];
    if (item.allowTransparent) httpSettings.allowTransparent = true;
    return {
      tag,
      listen: item.listen || "127.0.0.1",
      port: optInt(item.port) ?? 10819,
      protocol: "http",
      ...(Object.keys(httpSettings).length ? { settings: httpSettings } : {}),
      ...(sniffing ? { sniffing } : {}),
    };
  }
  if (item.type === "tunnel") {
    return {
      tag,
      listen: item.listen || "127.0.0.1",
      port: optInt(item.port) ?? 1054,
      protocol: "tunnel",
      settings: {
        ...(item.address ? { address: item.address } : {}),
        ...(optInt(item.targetPort) !== undefined
          ? { port: optInt(item.targetPort) }
          : {}),
        network: item.network || "tcp,udp",
        ...(item.followRedirect ? { followRedirect: true } : {}),
      },
    };
  }
  return null;
}

function buildXrayRuleItems(r, { customRules, resolveTarget, locale = getLocale() }) {
  if (r.type === "custom" && customRules) {
    return customRules(r, "xray", locale);
  }
  const vals = r.type === "domain_regex" ? splitLines(r.values) : lines(r.values);
  if (!vals.length) return [];
  const rule = {};
  if (r.type === "domain_suffix") {
    rule.domain = vals.map((v) =>
      /^(?:domain|full|regexp|geosite|ext|keyword|dotless):/.test(v) ? v : "domain:" + v,
    );
  } else if (r.type === "domain") {
    rule.domain = vals.map((v) =>
      /^(?:domain|full|regexp|geosite|ext|keyword|dotless):/.test(v) ? v : "full:" + v,
    );
  } else if (r.type === "domain_keyword") {
    rule.domain = vals;
  } else if (r.type === "domain_regex") {
    rule.domain = vals.map((v) => (v.startsWith("regexp:") ? v : "regexp:" + v));
  } else if (r.type === "geosite") {
    rule.domain = vals.map((v) => (v.startsWith("geosite:") ? v : "geosite:" + v));
  } else if (r.type === "geoip") {
    rule.ip = vals.map((v) => (v.startsWith("geoip:") ? v : "geoip:" + v));
  } else if (r.type === "ip_cidr") {
    rule.ip = vals;
  } else if (r.type === "port") {
    rule.port = vals.join(",");
  } else if (r.type === "source_ip") {
    rule.sourceIP = vals;
  } else if (r.type === "source_port") {
    rule.sourcePort = vals.join(",");
  } else if (r.type === "network") {
    rule.network = vals.join(",");
  } else if (r.type === "protocol") {
    rule.protocol = vals;
  } else if (r.type === "inbound_tag") {
    rule.inboundTag = vals;
  } else if (r.type === "user") {
    rule.user = vals;
  } else if (r.type === "process_name") {
    rule.process = vals;
  } else return [];
  Object.assign(rule, resolveTarget(r.policy));
  return [rule];
}

export function hasXrayServerInbound(config) {
  return (config?.extraInbounds || []).some(
    (item) => item && XRAY_SERVER_INBOUND_PROTOCOLS.has(item.type),
  );
}

export function isXrayServerConfig(config) {
  if (!config || typeof config !== "object") return false;
  if (config.final === "DIRECT" && hasXrayServerInbound(config)) return true;
  if (typeof config.templateId === "string" && config.templateId.startsWith("server-")) return true;
  return false;
}

export function xrayConfig(
  config,
  { customRules, rawConfig = null, comments = null, mode = "template", locale = getLocale(), uiOrder = null } = {},
) {
  const g = config.general || {};
  const d = config.dns || {};
  const i = config.inbound || {};
  const o = config.outbound || {};
  const p = config.panel || {};
  const routing = config.routing || {};

  const formatXrayNode = (node) => {
    const { _native, _subId, _subIds, ...item } = node;
    if (o.muxEnabled && !item.mux && !isXrayNoMuxNode(item)) {
      item.mux = {
        enabled: true,
        concurrency: optInt(o.muxConcurrency) ?? 8,
        ...(optInt(o.xudpConcurrency) !== undefined ? { xudpConcurrency: optInt(o.xudpConcurrency) } : {}),
        ...(o.xudpProxyUDP443 ? { xudpProxyUDP443: o.xudpProxyUDP443 } : {}),
      };
    }
    return item;
  };

  const nodes = [];
  if (mode === "full" && rawConfig) {
    const indexedNodes = (Array.isArray(rawConfig.nodes) ? rawConfig.nodes : []).map(
      (node, rawIdx) => ({ node, rawIdx }),
    );
    const ordered = applyNodeOrder(
      indexedNodes,
      rawConfig.nodeOrder || config.nodeOrder,
      (entry) => entry.node,
    );
    for (const { node, rawIdx } of ordered) {
      if (!node || typeof node !== "object") continue;
      const item = formatXrayNode(node);
      if (isEntryEnabled(rawConfig, "nodes", node, rawIdx)) {
        nodes.push(item);
      } else if (comments) {
        addArrayComment(comments, "outbounds", nodes.length, JSON.stringify(item, null, 2));
      }
    }
  } else {
    const rawNodes = applyNodeOrder(
      Array.isArray(config.nodes) ? config.nodes : [],
      config.nodeOrder,
    );
    for (const node of rawNodes) {
      if (!node || typeof node !== "object") continue;
      nodes.push(formatXrayNode(node));
    }
  }

  const directSettings = {};
  const directStream = {};
  if (o.directDomainStrategy && o.directDomainStrategy !== "AsIs") {
    directStream.sockopt = { domainStrategy: o.directDomainStrategy };
  }
  const directProxyProtocol = optInt(o.directProxyProtocol);
  if (directProxyProtocol === 1 || directProxyProtocol === 2) {
    directSettings.proxyProtocol = directProxyProtocol;
  }
  const finalRules = (o.finalRules || [])
    .filter((r) => r && typeof r === "object")
    .map((r) => {
      const ip = lines(r.ip);
      const port = String(r.port || "").trim();
      const network = String(r.network || "").trim();
      const blockDelay = String(r.blockDelay || "").trim();
      return {
        action: r.action === "allow" ? "allow" : "block",
        ...(network ? { network } : {}),
        ...(port ? { port } : {}),
        ...(ip.length ? { ip } : {}),
        ...(blockDelay && r.action !== "allow" ? { blockDelay } : {}),
      };
    })
    .filter((r) => r.network || r.port || r.ip);
  if (finalRules.length) {
    directSettings.finalRules = finalRules;
  }
  if (o.fragmentEnabled) {
    directStream.finalmask = {
      tcp: [
        {
          type: "fragment",
          settings: {
            packets: o.fragmentPackets || "tlshello",
            length: o.fragmentLength || "100-200",
            interval: o.fragmentInterval || "10-20",
          },
        },
      ],
    };
  }
  const direct = {
    protocol: "freedom",
    tag: "DIRECT",
    ...(Object.keys(directSettings).length ? { settings: directSettings } : {}),
    ...(Object.keys(directStream).length ? { streamSettings: directStream } : {}),
  };
  const reject = {
    protocol: "blackhole",
    tag: "REJECT",
    ...(o.rejectResponse === "http" ? { settings: { response: { type: "http" } } } : {}),
  };
  const outbounds = [...nodes, direct, reject];

  const needDnsOut =
    Boolean(i.dnsInbound) ||
    (config.rules || []).some(
      (r) =>
        r.enabled !== false &&
        (r.policy === "dns-out" ||
          (r.type === "custom" && /["']outboundTag["']\s*:\s*["']dns-out["']/.test(String(r.values || "")))),
    );
  if (needDnsOut) outbounds.push({ tag: "dns-out", protocol: "dns" });
  const { balancers, disabled: disabledBalancerBlocks, aliases, omittedFallbacks } = buildXrayBalancers(
    config, rawConfig, outbounds, { mode, comments, locale },
  );
  const balancerTags = new Set(balancers.map((b) => b.tag));

  // Log
  const log = {
    loglevel: config.logLevel === "warn" ? "warning" : config.logLevel || "warning",
    ...(g.logAccess ? { access: g.logAccess } : {}),
    ...(g.logError ? { error: g.logError } : {}),
    ...(g.dnsLog ? { dnsLog: true } : {}),
    ...(g.maskAddress ? { maskAddress: g.maskAddress } : {}),
  };

  // DNS & FakeDNS
  const dnsServers = [];
  for (const [idx, s] of (rawConfig ? rawConfig.dns?.servers || [] : d.servers || []).entries()) {
    const active = rawConfig
      ? isEntryEnabled(rawConfig, "dns.servers", s, idx)
      : true;
    const built = buildXrayDnsServer(s);
    if (built === null) continue;
    if (active) {
      dnsServers.push(built);
    } else if (comments) {
      addArrayComment(
        comments,
        "dns.servers",
        dnsServers.length,
        JSON.stringify(built, null, 2),
      );
    }
  }
  const fakeDns = Boolean(d.fakeDnsEnabled);
  if (fakeDns && !dnsServers.some((s) => s === "fakedns" || s?.address === "fakedns")) {
    dnsServers.unshift("fakedns");
    shiftArrayComments(comments, "dns.servers", 1);
  }
  const hosts = parseHostsMap(d.hosts);
  const dns = {
    ...(hosts ? { hosts } : {}),
    servers: dnsServers.length ? dnsServers : ["1.1.1.1", "localhost"],
    queryStrategy: d.queryStrategy || "UseIP",
    ...(d.tag ? { tag: d.tag } : {}),
    ...(d.clientIp ? { clientIp: d.clientIp } : {}),
    ...(d.disableCache ? { disableCache: true } : {}),
    ...(d.disableFallback ? { disableFallback: true } : {}),
    ...(d.disableFallbackIfMatch ? { disableFallbackIfMatch: true } : {}),
    ...(d.useSystemHosts ? { useSystemHosts: true } : {}),
    ...(d.enableParallelQuery ? { enableParallelQuery: true } : {}),
    ...(d.serveStale
      ? {
          serveStale: true,
          ...(optInt(d.serveExpiredTTL) !== undefined ? { serveExpiredTTL: optInt(d.serveExpiredTTL) } : {}),
        }
      : {}),
  };

  let fakedns;
  if (fakeDns) {
    fakedns = [];
    if (d.fakeDnsPool4 || !d.fakeDnsPool6) {
      fakedns.push({
        ipPool: d.fakeDnsPool4 || "198.18.0.0/15",
        poolSize: optInt(d.fakeDnsSize4) ?? 65535,
      });
    }
    if (d.fakeDnsPool6) {
      fakedns.push({
        ipPool: d.fakeDnsPool6,
        poolSize: optInt(d.fakeDnsSize6) ?? 65535,
      });
    }
  }

  // Sniffing
  const sniffDest = lines(i.sniffDestOverride || (fakeDns ? "fakedns+others" : "http,tls,quic"));
  const sniffExcluded = lines(i.sniffDomainsExcluded);
  const sniffing = i.sniffEnabled
    ? {
        enabled: true,
        destOverride: sniffDest.length ? sniffDest : ["http", "tls", "quic"],
        ...(i.sniffRouteOnly ? { routeOnly: true } : {}),
        ...(i.sniffMetadataOnly ? { metadataOnly: true } : {}),
        ...(sniffExcluded.length ? { domainsExcluded: sniffExcluded } : {}),
      }
    : null;

  // Inbounds
  const inbounds = [];
  const rawBuiltinOrder =
    config.uiOrder?.inboundEntries ||
    config.inboundEntriesOrder ||
    rawConfig?.uiOrder?.inboundEntries ||
    rawConfig?.inboundEntriesOrder ||
    (Array.isArray(uiOrder) ? uiOrder : uiOrder?.inboundEntries);
  const builtinOrder = Array.isArray(rawBuiltinOrder)
    ? [
        ...rawBuiltinOrder.filter(
          (k, idx) =>
            DEFAULT_XRAY_BUILTIN_INBOUNDS.includes(k) &&
            rawBuiltinOrder.indexOf(k) === idx,
        ),
        ...DEFAULT_XRAY_BUILTIN_INBOUNDS.filter((k) => !rawBuiltinOrder.includes(k)),
      ]
    : DEFAULT_XRAY_BUILTIN_INBOUNDS;
  for (const kind of builtinOrder) {
    if (kind === "socks" && i.socks) {
      const accounts =
        i.socksAuth === "password" && i.socksUsername
          ? [{ user: i.socksUsername, pass: i.socksPassword || "" }]
          : undefined;
      inbounds.push({
        tag: String(i.socksTag || "socks-in").trim(),
        listen: i.socksListen || "127.0.0.1",
        port: optInt(i.socksPort) ?? 10808,
        protocol: "socks",
        settings: {
          auth: i.socksAuth === "password" ? "password" : "noauth",
          ...(accounts ? { accounts } : {}),
          udp: i.socksUdp !== false,
        },
        ...(sniffing ? { sniffing } : {}),
      });
    } else if (kind === "http" && i.http) {
      const httpSettings = {};
      if (i.httpUsername) {
        httpSettings.accounts = [{ user: i.httpUsername, pass: i.httpPassword || "" }];
      }
      if (i.httpAllowTransparent) httpSettings.allowTransparent = true;
      inbounds.push({
        tag: String(i.httpTag || "http-in").trim(),
        listen: i.httpListen || "127.0.0.1",
        port: optInt(i.httpPort) ?? 10809,
        protocol: "http",
        ...(Object.keys(httpSettings).length ? { settings: httpSettings } : {}),
        ...(sniffing ? { sniffing } : {}),
      });
    } else if (kind === "tun" && i.tun) {
      const gateway = lines(i.tunGateway);
      const tunDns = lines(i.tunDns);
      const autoRouting = lines(i.tunAutoSystemRoutingTable);
      const wfpBlock = lines(i.tunAutoSystemWfpBlockLeak);
      inbounds.push({
        tag: String(i.tunTag || "tun-in").trim(),
        protocol: "tun",
        settings: {
          name: i.tunName || "xray0",
          ...(String(i.tunDesc || "").trim() ? { desc: String(i.tunDesc).trim() } : {}),
          mtu: optInt(i.tunMtu) ?? 1500,
          ...(gateway.length ? { gateway } : {}),
          ...(tunDns.length ? { dns: tunDns } : {}),
          ...(autoRouting.length ? { autoSystemRoutingTable: autoRouting } : {}),
          ...(i.tunAutoOutboundsInterface ? { autoOutboundsInterface: i.tunAutoOutboundsInterface } : {}),
          ...(i.tunAutoSystemDns ? { autoSystemDnsToGateway: true } : {}),
          ...(wfpBlock.length ? { autoSystemWfpBlockLeak: wfpBlock } : {}),
        },
        ...(sniffing ? { sniffing } : {}),
      });
    } else if (kind === "dns" && i.dnsInbound) {
      inbounds.push({
        tag: String(i.dnsTag || "dns-in").trim(),
        listen: i.dnsListen || "127.0.0.1",
        port: optInt(i.dnsPort) ?? 1053,
        protocol: "tunnel",
        settings: {
          address: i.dnsAddress || "1.1.1.1",
          port: optInt(i.dnsTargetPort) ?? 53,
          network: i.dnsNetwork || "tcp,udp",
        },
      });
    }
  }
  for (const [idx, item] of (rawConfig ? rawConfig.extraInbounds || [] : config.extraInbounds || []).entries()) {
    const active = rawConfig
      ? isEntryEnabled(rawConfig, "extraInbounds", item, idx)
      : true;
    if (active) {
      const built = buildXrayExtraInbound(item, sniffing, locale);
      if (built) inbounds.push(built);
    } else if (comments) {
      let block;
      try {
        const built = buildXrayExtraInbound(item, sniffing, locale);
        block = built ? JSON.stringify(built, null, 2) : "";
      } catch {
        block = String(item?.values || "").trim();
      }
      if (block) addArrayComment(comments, "inbounds", inbounds.length, block);
    }
  }

  // Routing rules
  const firstProxyTag = nodes[0]?.tag || balancers[0]?.tag || "DIRECT";
  const resolveFallback = (policy) => {
    let cur = policy;
    const seen = new Set();
    while (omittedFallbacks.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      cur = omittedFallbacks.get(cur);
    }
    return cur;
  };
  const resolveTarget = (policy) => {
    const resolved = resolveFallback(policy);
    if (balancerTags.has(resolved)) return { balancerTag: resolved };
    if (resolved === "PROXY") {
      return balancerTags.has(firstProxyTag)
        ? { balancerTag: firstProxyTag }
        : { outboundTag: firstProxyTag };
    }
    return { outboundTag: resolved };
  };

  const rules = [];
  for (const [idx, r] of (rawConfig ? rawConfig.rules || [] : config.rules || []).entries()) {
    const active = rawConfig
      ? isEntryEnabled(rawConfig, "rules", r, idx)
      : r.enabled !== false;
    if (active) {
      rules.push(...buildXrayRuleItems(r, { customRules, resolveTarget, locale }));
    } else if (comments) {
      let blocks;
      try {
        blocks = buildXrayRuleItems(r, { customRules, resolveTarget, locale }).map(
          (item) => JSON.stringify(item, null, 2),
        );
      } catch {
        const rawVal = String(r?.values || "").trim();
        blocks = rawVal ? [rawVal] : [];
      }
      for (const block of blocks) {
        addArrayComment(comments, "routing.rules", rules.length, block);
      }
    }
  }

  const finalPolicy = resolveFallback(config.final || "PROXY");
  if (balancerTags.has(finalPolicy)) {
    rules.push({ network: "tcp,udp", balancerTag: finalPolicy });
  } else if (finalPolicy === "PROXY" && !nodes.length && balancers.length) {
    rules.push({ network: "tcp,udp", balancerTag: balancers[0].tag });
  } else if (finalPolicy !== "PROXY" && finalPolicy !== outbounds[0]?.tag) {
    rules.push({ network: "tcp,udp", outboundTag: finalPolicy });
  }

  if (comments && disabledBalancerBlocks.length) {
    if (balancers.length) {
      for (const { idx, block } of disabledBalancerBlocks) {
        addArrayComment(comments, "routing.balancers", idx, block);
      }
    } else {
      addMapComment(
        comments,
        "routing",
        '"balancers": [\n' +
          disabledBalancerBlocks
            .map(({ block }) =>
              block
                .split(/\r?\n/)
                .map((l) => "  " + l)
                .join("\n"),
            )
            .join(",\n") +
          "\n]",
      );
    }
  }

  const result = {
    log,
    dns,
    ...(fakedns ? { fakedns } : {}),
    inbounds,
    outbounds,
    routing: {
      domainStrategy: routing.domainStrategy || "AsIs",
      rules,
      ...(balancers.length ? { balancers } : {}),
    },
  };

  // Policy & Stats
  const level0 = {};
  const hs = optInt(g.policyHandshake);
  const idle = optInt(g.policyConnIdle);
  const up = optInt(g.policyUplinkOnly);
  const down = optInt(g.policyDownlinkOnly);
  const buf = optInt(g.policyBufferSize);
  if (hs !== undefined && hs !== 4) level0.handshake = hs;
  if (idle !== undefined && idle !== 300) level0.connIdle = idle;
  if (up !== undefined && up !== 2) level0.uplinkOnly = up;
  if (down !== undefined && down !== 5) level0.downlinkOnly = down;
  if (buf !== undefined) level0.bufferSize = buf;

  const sysPolicy = {};
  if (p.statsInboundUplink) sysPolicy.statsInboundUplink = true;
  if (p.statsInboundDownlink) sysPolicy.statsInboundDownlink = true;
  if (p.statsOutboundUplink) sysPolicy.statsOutboundUplink = true;
  if (p.statsOutboundDownlink) sysPolicy.statsOutboundDownlink = true;

  if (Object.keys(level0).length || Object.keys(sysPolicy).length) {
    result.policy = {
      ...(Object.keys(level0).length ? { levels: { 0: level0 } } : {}),
      ...(Object.keys(sysPolicy).length ? { system: sysPolicy } : {}),
    };
  }
  if (p.statsEnabled || Object.keys(sysPolicy).length) {
    result.stats = {};
  }
  if (p.enabled) {
    const services = lines(p.services);
    result.api = {
      tag: p.apiTag || "api",
      ...(p.listen ? { listen: p.listen } : {}),
      services: services.length ? services : ["HandlerService", "LoggerService", "StatsService"],
    };
  }
  if (p.metricsEnabled) {
    result.metrics = {
      tag: p.metricsTag || "metrics",
      ...(p.metricsListen ? { listen: p.metricsListen } : {}),
    };
  }

  // Observatory
  if (g.observatoryEnabled) {
    const subjectSelector = splitLines(g.observatorySubjectSelector);
    for (const [tag, alias] of aliases) {
      if (subjectSelector.some((prefix) => tag.startsWith(prefix)) && !subjectSelector.some((prefix) => alias.startsWith(prefix))) {
        subjectSelector.push(alias);
      }
    }
    if (g.observatoryMode === "burstObservatory") {
      result.burstObservatory = {
        subjectSelector,
        pingConfig: {
          destination: g.observatoryProbeUrl || "https://www.gstatic.com/generate_204",
          ...(String(g.burstConnectivity || "").trim() ? { connectivity: String(g.burstConnectivity).trim() } : {}),
          interval: g.observatoryProbeInterval || "1m",
          sampling: optInt(g.burstSamplingCount) ?? 3,
          ...(g.burstTimeout ? { timeout: g.burstTimeout } : {}),
          ...(String(g.burstHttpMethod || "").trim() ? { httpMethod: String(g.burstHttpMethod).trim() } : {}),
        },
      };
    } else {
      result.observatory = {
        subjectSelector,
        probeURL: g.observatoryProbeUrl || "https://www.gstatic.com/generate_204",
        probeInterval: g.observatoryProbeInterval || "1m",
        ...(g.observatoryConcurrency ? { enableConcurrency: true } : {}),
      };
    }
  }

  return result;
}

export function isXrayNode(node) {
  return node && typeof node.tag === "string" && node.tag.trim() &&
    typeof node.protocol === "string" && node.protocol.trim() &&
    !XRAY_NON_PROXY_PROTOCOLS.has(node.protocol);
}

export function parseXrayNodes(text, locale = getLocale()) {
  const config = parseJsonc(text, locale);
  const outbounds = Array.isArray(config) ? config : config?.outbounds ?? (config?.protocol ? [config] : []);
  if (!Array.isArray(outbounds))
    throw Error(tx("Xray outbounds 须为数组", "Xray outbounds must be an array", locale));
  const nodes = outbounds.filter(node => !XRAY_NON_PROXY_PROTOCOLS.has(node?.protocol));
  if (!nodes.length || !nodes.every(isXrayNode))
    throw Error(
      tx(
        "Xray 代理出站须填写 protocol 和唯一的 tag",
        "Xray proxy outbounds must specify protocol and a unique tag",
        locale,
      ),
    );
  if (new Set(nodes.map(node => node.tag)).size !== nodes.length)
    throw Error(tx("Xray 出站标签重复", "Duplicate Xray outbound tags", locale));
  return nodes;
}

const DEFAULT_XRAY_ECH_DOH = "https://dns.alidns.com/dns-query";

function isInlineEchBase64(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed.length < 16 || /^(?:true|false)$/i.test(trimmed)) return false;
  const match = /^([A-Za-z0-9+/]+|[A-Za-z0-9_-]+)(={0,2})$/.exec(trimmed);
  if (!match) return false;
  const [, body, pad] = match;
  const rem = (4 - (body.length % 4)) % 4;
  return rem !== 3 && (!pad || pad.length === rem);
}

function resolveXrayEch(node) {
  const opts = node["ech-opts"];
  if (opts && typeof opts === "object") {
    if (!opts.enable) return null;
    const config = String(opts.config || "").trim();
    const qsn = String(opts["query-server-name"] || "").trim();
    const dns = String(opts._dns || opts.dns || "").trim();
    let echConfigList = "";
    if (config) {
      if (isInlineEchBase64(config) || config.includes("://")) echConfigList = config;
      else if (config.includes(".")) echConfigList = `${config}+${dns || DEFAULT_XRAY_ECH_DOH}`;
      else echConfigList = dns || DEFAULT_XRAY_ECH_DOH;
    } else if (dns) {
      echConfigList = qsn ? `${qsn}+${dns}` : dns;
    } else if (qsn) {
      echConfigList = `${qsn}+${DEFAULT_XRAY_ECH_DOH}`;
    } else if (String(node._echConfigList || "").trim()) {
      echConfigList = String(node._echConfigList).trim();
    } else {
      echConfigList = DEFAULT_XRAY_ECH_DOH;
    }
    const forceQuery = String(opts["_force-query"] || opts["force-query"] || "").trim();
    const sockopt = opts._sockopt && typeof opts._sockopt === "object" && !Array.isArray(opts._sockopt)
      ? opts._sockopt
      : null;
    return {
      echConfigList,
      ...(["none", "half", "full"].includes(forceQuery) ? { echForceQuery: forceQuery } : {}),
      ...(sockopt ? { echSockopt: sockopt } : {}),
    };
  }
  const raw = String(node._echConfigList || "").trim();
  if (!raw) return null;
  if (isInlineEchBase64(raw) || raw.includes("://")) return { echConfigList: raw };
  if (raw.includes(".")) return { echConfigList: `${raw}+${DEFAULT_XRAY_ECH_DOH}` };
  return { echConfigList: DEFAULT_XRAY_ECH_DOH };
}

function normalizeSha256Pin(value) {
  if (typeof value !== "string") return "";
  const clean = value.replace(/[:\s]/g, "").trim();
  return /^[0-9a-f]{64}$/i.test(clean) ? clean.toLowerCase() : "";
}

function normalizeXrayBandwidth(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  const m = /^(\d+(?:\.\d+)?)\s*(?:([kmgtKMGT])?([bB])ps|([kmgtKMGT]))?$/.exec(raw);
  if (!m) return null;
  const num = Number(m[1]);
  if (!Number.isFinite(num) || num <= 0) return null;
  const isBytes = m[3] === "B";
  const prefix = (m[2] ?? m[4] ?? (m[3] ? "" : "m")).toLowerCase();
  const unit = `${prefix}bps`;
  if (isBytes) {
    const bits = Number((num * 8).toPrecision(12));
    return `${bits} ${unit}`;
  }
  return `${m[1]} ${unit}`;
}

function normalizeWireguardReserved(value) {
  if (value === undefined || value === null || value === "") return undefined;
  if (Array.isArray(value)) {
    if (value.length !== 3) return null;
    const bytes = value.map(Number);
    return bytes.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? bytes : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    if (/^\d+(?:\s*,\s*\d+){2}$/.test(trimmed)) {
      const bytes = trimmed.split(",").map((s) => Number(s.trim()));
      return bytes.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? bytes : null;
    }
    const std = trimmed.replace(/-/g, "+").replace(/_/g, "/");
    const pad = (4 - (std.length % 4)) % 4;
    if (pad === 3) return null;
    try {
      const bin = globalThis.atob(std + "=".repeat(pad));
      if (bin.length !== 3) return null;
      return [bin.charCodeAt(0), bin.charCodeAt(1), bin.charCodeAt(2)];
    } catch {
      return null;
    }
  }
  return null;
}

const XHTTP_KEY_MAP = {
  "no-grpc-header": "noGRPCHeader",
  "no-sse-header": "noSSEHeader",
  "x-padding-bytes": "xPaddingBytes",
  "x-padding-obfs-mode": "xPaddingObfsMode",
  "x-padding-key": "xPaddingKey",
  "x-padding-header": "xPaddingHeader",
  "x-padding-placement": "xPaddingPlacement",
  "x-padding-method": "xPaddingMethod",
  "uplink-http-method": "uplinkHTTPMethod",
  "session-placement": "sessionIDPlacement",
  "session-id-placement": "sessionIDPlacement",
  "session-key": "sessionIDKey",
  "session-id-key": "sessionIDKey",
  "session-table": "sessionIDTable",
  "session-id-table": "sessionIDTable",
  "session-length": "sessionIDLength",
  "session-id-length": "sessionIDLength",
  "seq-placement": "seqPlacement",
  "seq-key": "seqKey",
  "uplink-data-placement": "uplinkDataPlacement",
  "uplink-data-key": "uplinkDataKey",
  "uplink-chunk-size": "uplinkChunkSize",
  "sc-max-each-post-bytes": "scMaxEachPostBytes",
  "sc-min-posts-interval-ms": "scMinPostsIntervalMs",
  "sc-max-buffered-posts": "scMaxBufferedPosts",
  "sc-stream-up-server-secs": "scStreamUpServerSecs",
  "server-max-header-bytes": "serverMaxHeaderBytes",
  "max-receive-buffer-per-stream": "maxReceiveBufferPerStream",
};

const XMUX_KEY_MAP = {
  "max-concurrency": "maxConcurrency",
  "max-connections": "maxConnections",
  "c-max-reuse-times": "cMaxReuseTimes",
  "h-max-request-times": "hMaxRequestTimes",
  "h-max-reusable-secs": "hMaxReusableSecs",
  "h-keep-alive-period": "hKeepAlivePeriod",
};

const XHTTP_DOWNLOAD_ENVELOPE_KEYS = new Set([
  "address",
  "server",
  "port",
  "network",
  "method",
  "security",
  "tls",
  "servername",
  "sni",
  "alpn",
  "client-fingerprint",
  "tls-fingerprint",
  "fingerprint",
  "skip-cert-verify",
  "ech-opts",
  "_echConfigList",
  "reality-opts",
  "tlsSettings",
  "realitySettings",
  "xhttp-opts",
  "xhttpSettings",
  "download-settings",
  "downloadSettings",
]);

function clashXmuxToXray(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v === undefined || v === null || v === "") continue;
    const mapped = XMUX_KEY_MAP[k] || k;
    out[mapped] = structuredClone(v);
  }
  return Object.keys(out).length ? out : undefined;
}

function clashDownloadSettingsToXray(dl) {
  if (!dl || typeof dl !== "object" || Array.isArray(dl)) return undefined;
  const out = {};
  const addr = String(dl.address ?? dl.server ?? "").trim();
  if (addr) out.address = addr;
  const dlPort = optInt(dl.port);
  if (dlPort !== undefined && dlPort >= 1 && dlPort <= 65535) out.port = dlPort;

  const rawNet = String(dl.network ?? dl.method ?? "").trim();
  const net = rawNet === "splithttp" ? "xhttp" : rawNet || "xhttp";
  out.network = net;

  const reality = dl["reality-opts"] && typeof dl["reality-opts"] === "object" && !Array.isArray(dl["reality-opts"])
    ? dl["reality-opts"]
    : null;
  const dlEch = resolveXrayEch(dl);
  const dlPin = normalizeSha256Pin(dl["tls-fingerprint"] ?? dl.fingerprint);
  const sni = String(dl.servername || dl.sni || "").trim();

  if (dl.realitySettings && typeof dl.realitySettings === "object" && !Array.isArray(dl.realitySettings)) {
    out.security = "reality";
    out.realitySettings = structuredClone(dl.realitySettings);
  } else if (reality) {
    out.security = "reality";
    const pqv = reality["mldsa65-verify"] || reality.pqv;
    out.realitySettings = {
      ...(sni ? { serverName: sni } : {}),
      ...(reality["public-key"] ? { password: reality["public-key"] } : {}),
      shortId: reality["short-id"] || "",
      fingerprint: dl["client-fingerprint"] || "chrome",
      ...(reality["spider-x"] ? { spiderX: reality["spider-x"] } : {}),
      ...(pqv ? { mldsa65Verify: pqv } : {}),
    };
  } else if (dl.tlsSettings && typeof dl.tlsSettings === "object" && !Array.isArray(dl.tlsSettings)) {
    out.security = dl.security || "tls";
    out.tlsSettings = structuredClone(dl.tlsSettings);
  } else if (dl.tls || dl.security === "tls") {
    out.security = "tls";
    out.tlsSettings = {
      ...(sni || addr ? { serverName: sni || addr } : {}),
      ...(dl.alpn ? { alpn: Array.isArray(dl.alpn) ? [...dl.alpn] : [dl.alpn] } : {}),
      ...(dlPin ? { pinnedPeerCertSha256: dlPin } : {}),
      ...(dl["client-fingerprint"] ? { fingerprint: dl["client-fingerprint"] } : {}),
      ...(dlEch || {}),
    };
  } else if (dl.security) {
    out.security = String(dl.security);
  }

  const rawXhttp = {};
  if (dl["xhttp-opts"] && typeof dl["xhttp-opts"] === "object" && !Array.isArray(dl["xhttp-opts"])) {
    Object.assign(rawXhttp, dl["xhttp-opts"]);
  }
  if (dl.xhttpSettings && typeof dl.xhttpSettings === "object" && !Array.isArray(dl.xhttpSettings)) {
    Object.assign(rawXhttp, dl.xhttpSettings);
  }
  for (const [k, v] of Object.entries(dl)) {
    if (!XHTTP_DOWNLOAD_ENVELOPE_KEYS.has(k) && v !== undefined) {
      rawXhttp[k] = v;
    }
  }
  if (Object.keys(rawXhttp).length) {
    const xh = clashXhttpToXray(rawXhttp, false);
    if (Object.keys(xh).length) out.xhttpSettings = xh;
  }

  return Object.keys(out).length ? out : undefined;
}

function clashXhttpToXray(opts, allowDownload = true) {
  if (!opts || typeof opts !== "object" || Array.isArray(opts)) return {};
  const out = {};
  for (const [k, v] of Object.entries(opts)) {
    if (v === undefined) continue;
    if (k === "reuse-settings" || k === "xmux") {
      const xmux = clashXmuxToXray(v);
      if (xmux) out.xmux = xmux;
      continue;
    }
    if (k === "download-settings" || k === "downloadSettings") {
      if (allowDownload) {
        const dl = clashDownloadSettingsToXray(v);
        if (dl) out.downloadSettings = dl;
      }
      continue;
    }
    if (k === "headers") {
      if (v && typeof v === "object" && !Array.isArray(v)) {
        const headerHost = v.Host ?? v.host;
        if (!opts.host && headerHost) {
          out.host = String(headerHost);
          const rest = Object.fromEntries(
            Object.entries(v).filter(([hk]) => hk !== "Host" && hk !== "host"),
          );
          if (Object.keys(rest).length) out.headers = structuredClone(rest);
        } else if (Object.keys(v).length) {
          out.headers = structuredClone(v);
        }
      }
      continue;
    }
    const mapped = XHTTP_KEY_MAP[k] || k;
    out[mapped] = structuredClone(v);
  }
  return out;
}

function normalizeXrayHopPorts(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const parts = raw
    .replace(/[;]/g, ",")
    .split(",")
    .map((s) => s.trim().replace(/\s*[:\-]\s*/g, "-"))
    .filter(Boolean);
  if (!parts.length) return null;
  const normalized = [];
  let firstPort = null;
  for (const seg of parts) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(seg);
    if (!m) return null;
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || a > 65535 || b < a || b > 65535) {
      return null;
    }
    if (firstPort === null) firstPort = a;
    normalized.push(a === b ? String(a) : `${a}-${b}`);
  }
  return { port: normalized.join(","), firstPort };
}

function parseSecondsToken(raw) {
  const m = /^(\d+)\s*(s|m|h)?$/i.exec(String(raw || "").trim());
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isInteger(n) || n <= 0) return null;
  const unit = (m[2] || "s").toLowerCase();
  return unit === "h" ? n * 3600 : unit === "m" ? n * 60 : n;
}

function normalizeXrayHopInterval(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return undefined;
  const single = parseSecondsToken(raw);
  if (single !== null) return single;
  const rangeMatch = /^(\d+\s*[smh]?)\s*-\s*(\d+\s*[smh]?)$/i.exec(raw);
  if (!rangeMatch) return null;
  const a = parseSecondsToken(rangeMatch[1]);
  const b = parseSecondsToken(rangeMatch[2]);
  if (a === null || b === null || b < a) return null;
  return a === b ? a : `${a}-${b}`;
}

export function clashToXray(nodes, locale = getLocale()) {
  return (nodes || []).map((node) => {
    const tag = String(node?.name || "").trim();
    const type = String(node?.type || "").toLowerCase();
    const address = String(node?.server || "").trim();
    let port = Number(node?.port);
    const unsupported = (detail) => {
      throw Error(
        tx(
          "Xray 暂不支持该节点配置：" + (tag || type) + " (" + detail + ")",
          "Unsupported Xray node configuration: " + (tag || type) + " (" + detail + ")",
          locale,
        ),
      );
    };
    if (!tag) unsupported("name");
    if (type === "wireguard") {
      if (node["dialer-proxy"]) unsupported("dialer-proxy");
      const firstPeer =
        Array.isArray(node.peers) && node.peers[0] && typeof node.peers[0] === "object"
          ? node.peers[0]
          : null;
      const wgAddress = String(address || firstPeer?.server || "").trim();
      const wgPort =
        Number.isInteger(port) && port >= 1 && port <= 65535
          ? port
          : Number(firstPeer?.port);
      const pubKey = node["public-key"] || firstPeer?.["public-key"];
      const psk =
        node["pre-shared-key"] ||
        node["preshared-key"] ||
        firstPeer?.["pre-shared-key"] ||
        firstPeer?.["preshared-key"];
      const allowedIPs =
        Array.isArray(node["allowed-ips"]) && node["allowed-ips"].length
          ? [...node["allowed-ips"]]
          : Array.isArray(firstPeer?.["allowed-ips"]) && firstPeer["allowed-ips"].length
            ? [...firstPeer["allowed-ips"]]
            : null;
      const rawReserved = node.reserved ?? firstPeer?.reserved;
      const reserved = normalizeWireguardReserved(rawReserved);
      if (rawReserved !== undefined && rawReserved !== null && rawReserved !== "" && reserved === null) {
        unsupported("reserved");
      }
      if (!node["private-key"] || !pubKey || !wgAddress || !Number.isInteger(wgPort) || wgPort < 1 || wgPort > 65535) {
        unsupported("wireguard");
      }
      const addrs = [node.ip, node.ipv6].filter(Boolean);
      if (!addrs.length) unsupported("wireguard-address");
      const keepAlive = optInt(node.keepalive ?? firstPeer?.keepalive);
      const peer = {
        publicKey: pubKey,
        endpoint: wgAddress.includes(":") && !wgAddress.startsWith("[") ? `[${wgAddress}]:${wgPort}` : `${wgAddress}:${wgPort}`,
        ...(psk ? { preSharedKey: psk } : {}),
        ...(allowedIPs ? { allowedIPs } : {}),
        ...(keepAlive ? { keepAlive } : {}),
      };
      return {
        tag,
        protocol: "wireguard",
        settings: {
          secretKey: node["private-key"],
          address: addrs,
          peers: [peer],
          ...(optInt(node.mtu) ? { mtu: optInt(node.mtu) } : {}),
          ...(reserved ? { reserved } : {}),
        },
      };
    }

    let hyHopPorts = null;
    let hyHopInterval;
    let hyBrutalUp = "";
    let hyBrutalDown = "";
    if (type === "hysteria2") {
      const hasPorts = node.ports !== undefined && node.ports !== null && String(node.ports).trim() !== "";
      if (hasPorts) {
        hyHopPorts = normalizeXrayHopPorts(node.ports);
        if (!hyHopPorts) unsupported("ports");
        if (!Number.isInteger(port) || port < 1 || port > 65535) port = hyHopPorts.firstPort;
      }
    }
    const endpoint = { address, port };
    if (!address || !Number.isInteger(port) || port < 1 || port > 65535) unsupported("port");
    for (const key of ["plugin", "smux", "dialer-proxy", "udp-over-tcp", "h2-opts", "http-opts"])
      if (node[key]) unsupported(key);

    const rawCertPin = node["tls-fingerprint"] ?? node.fingerprint;
    const certPin = normalizeSha256Pin(rawCertPin);
    let protocol = type, settings;
    if (type === "vless") {
      if (!node.uuid) unsupported("uuid");
      settings = {
        ...endpoint,
        id: node.uuid,
        encryption: node.encryption || "none",
        ...(node.flow ? { flow: node.flow } : {}),
      };
    } else if (type === "vmess") {
      if (!node.uuid) unsupported("uuid");
      if (+node.alterId) unsupported("alterId");
      settings = {
        ...endpoint,
        id: node.uuid,
        security: node.cipher || "auto",
      };
    } else if (type === "trojan") {
      if (!node.password) unsupported("password");
      settings = { ...endpoint, password: node.password };
    } else if (type === "ss") {
      if (!node.password) unsupported("password");
      if (!/^(?:aes-(?:128|256)-gcm|chacha20-(?:ietf-)?poly1305|xchacha20-ietf-poly1305|2022-blake3-(?:aes-(?:128|256)-gcm|chacha20-poly1305))$/.test(node.cipher || ""))
        unsupported("cipher");
      protocol = "shadowsocks";
      settings = { ...endpoint, method: node.cipher, password: node.password };
    } else if (type === "socks5" || type === "http") {
      protocol = type === "socks5" ? "socks" : type;
      settings = {
        ...endpoint,
        ...(node.username ? { user: node.username, pass: node.password || "" } : {}),
      };
    } else if (type === "hysteria2") {
      if (node.up !== undefined && node.up !== null && String(node.up).trim() !== "") {
        const parsed = normalizeXrayBandwidth(node.up);
        if (parsed === null) unsupported("up");
        hyBrutalUp = parsed;
      }
      if (node.down !== undefined && node.down !== null && String(node.down).trim() !== "") {
        const parsed = normalizeXrayBandwidth(node.down);
        if (parsed === null) unsupported("down");
        hyBrutalDown = parsed;
      }
      if (
        node["hop-interval"] !== undefined &&
        node["hop-interval"] !== null &&
        String(node["hop-interval"]).trim() !== ""
      ) {
        const parsed = normalizeXrayHopInterval(node["hop-interval"]);
        if (parsed === null) unsupported("hop-interval");
        hyHopInterval = parsed;
      }
      if (node.obfs && node.obfs !== "salamander") unsupported("obfs");
      if (node.obfs === "salamander" && !node["obfs-password"]) unsupported("obfs-password");
      if (rawCertPin && !certPin) unsupported("fingerprint");
      if (!node.password) unsupported("password");
      protocol = "hysteria";
      settings = { ...endpoint, version: 2 };
    } else unsupported(type);
    const stream = {};
    const reality = node["reality-opts"];
    const ech = resolveXrayEch(node);
    if (reality) {
      if (ech) unsupported("ech-opts");
      if (!reality["public-key"] || !(node.servername || node.sni)) unsupported("reality-opts");
      stream.security = "reality";
      stream.realitySettings = {
        serverName: node.servername || node.sni,
        password: reality["public-key"],
        shortId: reality["short-id"] || "",
        fingerprint: node["client-fingerprint"] || "chrome",
        ...(reality["spider-x"] ? { spiderX: reality["spider-x"] } : {}),
        ...(reality["mldsa65-verify"] || reality.pqv ? { mldsa65Verify: reality["mldsa65-verify"] || reality.pqv } : {}),
      };
    } else if (node.tls || type === "trojan" || type === "hysteria2") {
      stream.security = "tls";
      stream.tlsSettings = {
        serverName: node.servername || node.sni || address,
        ...(node.alpn ? { alpn: Array.isArray(node.alpn) ? node.alpn : [node.alpn] } : {}),
        ...(certPin ? { pinnedPeerCertSha256: certPin } : {}),
        ...(node["client-fingerprint"] ? { fingerprint: node["client-fingerprint"] } : {}),
        ...(ech || {}),
      };
    } else if (ech) {
      unsupported("ech-opts");
    }
    const network = node.network || "tcp";
    if (type === "hysteria2") {
      if (node.network || reality) unsupported(node.network || "reality-opts");
      stream.network = "hysteria";
      const idle = optInt(node["udp-idle-timeout"] ?? node.udpIdleTimeout);
      stream.hysteriaSettings = {
        version: 2,
        auth: node.password,
        ...(idle && idle !== 60 ? { udpIdleTimeout: idle } : {}),
      };
      const finalmask = {};
      if (node.obfs === "salamander" && node["obfs-password"]) {
        finalmask.udp = [{ type: "salamander", settings: { password: node["obfs-password"] } }];
      }
      const quicParams = {};
      if (hyBrutalUp || hyBrutalDown) {
        quicParams.congestion = "brutal";
        if (hyBrutalUp) quicParams.brutalUp = hyBrutalUp;
        if (hyBrutalDown) quicParams.brutalDown = hyBrutalDown;
      }
      if (hyHopPorts) {
        quicParams.udpHop = {
          port: hyHopPorts.port,
          ...(hyHopInterval !== undefined ? { interval: hyHopInterval } : {}),
        };
      }
      if (Object.keys(quicParams).length) {
        finalmask.quicParams = quicParams;
      }
      if (Object.keys(finalmask).length) {
        stream.finalmask = finalmask;
      }
    } else if (network === "ws" || network === "httpupgrade") {
      const ws = node["ws-opts"] || {};
      const rawHeaders =
        ws.headers && typeof ws.headers === "object" && !Array.isArray(ws.headers)
          ? ws.headers
          : null;
      const host = rawHeaders?.Host ?? rawHeaders?.host;
      const extraHeaders = rawHeaders
        ? Object.fromEntries(
            Object.entries(rawHeaders).filter(([k]) => k !== "Host" && k !== "host"),
          )
        : null;
      if (network === "httpupgrade" || ws["v2ray-http-upgrade"]) {
        stream.network = "httpupgrade";
        stream.httpupgradeSettings = {
          path: ws.path || "/",
          ...(host ? { host } : {}),
          ...(extraHeaders && Object.keys(extraHeaders).length
            ? { headers: extraHeaders }
            : {}),
        };
      } else {
        if (ws["early-data-header-name"] && ws["early-data-header-name"].toLowerCase() !== "sec-websocket-protocol") unsupported("early-data-header-name");
        const path = ws.path || "/";
        stream.network = "ws";
        stream.wsSettings = {
          path: ws["max-early-data"] ? path + (path.includes("?") ? "&" : "?") + "ed=" + ws["max-early-data"] : path,
          ...(host ? { host } : {}),
          ...(extraHeaders && Object.keys(extraHeaders).length
            ? { headers: extraHeaders }
            : {}),
        };
      }
    } else if (network === "grpc") {
      stream.network = "grpc";
      stream.grpcSettings = { serviceName: node["grpc-opts"]?.["grpc-service-name"] || "" };
    } else if (network === "xhttp") {
      stream.network = "xhttp";
      stream.xhttpSettings = clashXhttpToXray(node["xhttp-opts"]);
    } else if (!["tcp", "raw"].includes(network)) unsupported(network);
    return { tag, protocol, settings, ...(Object.keys(stream).length ? { streamSettings: stream } : {}) };
  });
}
