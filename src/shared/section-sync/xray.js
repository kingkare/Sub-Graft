import { tx } from "../i18n.js";
import {
  XRAY_EXTRA_INBOUND_TYPES,
  XRAY_SERVER_INBOUND_PROTOCOLS,
  applyNodeOrder,
  isEntryEnabled,
  lines,
  newRule,
  uid,
  newXrayExtraInbound,
  newXrayFallback,
  newXrayFinalRule,
  newXrayInboundUser,
  newXrayWireguardPeer,
} from "../model.js";
import { parseJsonc } from "../compiler/shared.js";
import { isXrayNoMuxNode } from "../xray.js";
import {
  boolVal,
  canonicalEqual,
  clearEntryDisabled,
  createEntryMatcher,
  hostsStr,
  intVal,
  listStr,
} from "./helpers.js";

const XRAY_EXTRA_INBOUND_TYPE_SET = new Set(
  XRAY_EXTRA_INBOUND_TYPES.map(([t]) => t),
);

const SYNTHETIC_ALIAS_RE = /^[\u{f0000}-\u{ffffd}]?SubGraft-\d+:$/u;
const stripSyntheticAliases = (list) =>
  Array.isArray(list)
    ? list.filter((entry) => !SYNTHETIC_ALIAS_RE.test(String(entry ?? "")))
    : list;

function syncBalancers(parsed, previous, compiled, config) {
  const matcher = createEntryMatcher(config, "balancers", previous);
  const nextBalancers = (Array.isArray(parsed) ? parsed : []).map((b, idx) => {
    const matched = matcher.take(({ tag }) => tag === b.tag);
    const existing = matched?.item;
    const selector = listStr(b.selector);
    const generated = compiled.find(({ tag }) => tag === b.tag);
    const preserveSources = existing && generated && selector === listStr(generated.selector);
    return matcher.track(
      {
        id: existing?.id || uid(),
        tag: String(b.tag || "balancer-" + (idx + 1)),
        selector: preserveSources ? existing.selector : selector,
        strategy: b.strategy?.type || "random",
        fallbackTag: b.fallbackTag ? String(b.fallbackTag) : "",
        ...(preserveSources && {
          includeSubscriptions: existing.includeSubscriptions,
          includeNodes: existing.includeNodes,
          filter: existing.filter,
          excludeFilter: existing.excludeFilter,
        }),
      },
      matched,
    );
  });
  return matcher.preserveDisabled(nextBalancers);
}

function syncFallbacks(rawList, prevList = []) {
  if (!Array.isArray(rawList)) return [];
  return rawList
    .filter((fb) => fb && typeof fb === "object" && fb.dest !== undefined)
    .map((fb, idx) => ({
      ...newXrayFallback(),
      id: prevList[idx]?.id || uid(),
      name: fb.name ? String(fb.name) : "",
      alpn: fb.alpn ? String(fb.alpn) : "",
      path: fb.path ? String(fb.path) : "",
      dest: String(fb.dest),
      xver: intVal(fb.xver, 0),
    }));
}

function syncServerStream(item, stream) {
  if (!stream || typeof stream !== "object") {
    item.transport = item.type === "hysteria" ? "hysteria" : "raw";
    item.security = "none";
    return;
  }
  const rawNet = String(stream.method || stream.network || (item.type === "hysteria" ? "hysteria" : "raw")).toLowerCase();
  const net = rawNet === "tcp" ? "raw" : rawNet === "splithttp" ? "xhttp" : rawNet === "websocket" ? "ws" : rawNet;
  item.transport = net;
  item.security = String(stream.security || "none").toLowerCase();

  if (net === "xhttp") {
    const xh = stream.xhttpSettings || stream.splithttpSettings || {};
    item.xhttpPath = xh.path ? String(xh.path) : "/";
    item.xhttpHost = xh.host ? String(xh.host) : "";
    item.xhttpMode = xh.mode ? String(xh.mode) : "auto";
  } else if (net === "ws") {
    const ws = stream.wsSettings || {};
    item.wsPath = ws.path ? String(ws.path) : "/";
    item.wsHost = ws.host ? String(ws.host) : "";
    item.acceptProxyProtocol = boolVal(ws.acceptProxyProtocol, false);
  } else if (net === "httpupgrade") {
    const hu = stream.httpupgradeSettings || {};
    item.wsPath = hu.path ? String(hu.path) : "/";
    item.wsHost = hu.host ? String(hu.host) : "";
    item.acceptProxyProtocol = boolVal(hu.acceptProxyProtocol, false);
  } else if (net === "grpc") {
    const grpc = stream.grpcSettings || {};
    item.grpcServiceName = grpc.serviceName ? String(grpc.serviceName) : "";
    item.grpcAuthority = grpc.authority ? String(grpc.authority) : "";
  } else if (net === "raw") {
    const raw = stream.rawSettings || stream.tcpSettings || {};
    item.acceptProxyProtocol = boolVal(raw.acceptProxyProtocol, false);
  } else if (net === "hysteria") {
    const hy = stream.hysteriaSettings || {};
    item.udpIdleTimeout = intVal(hy.udpIdleTimeout, 60);
    const masq = hy.masquerade || {};
    item.masqueradeType = masq.type ? String(masq.type) : "";
    item.masqueradeUrl = masq.url ? String(masq.url) : "";
    item.masqueradeDir = masq.dir ? String(masq.dir) : "";
    item.masqueradeContent = masq.content ? String(masq.content) : "";
    item.masqueradeStatusCode = intVal(masq.statusCode, "");
    item.masqueradeRewriteHost = boolVal(masq.rewriteHost, false);
    item.masqueradeInsecure = boolVal(masq.insecure, false);
    item.masqueradeHeaders =
      masq.headers && typeof masq.headers === "object" && !Array.isArray(masq.headers)
        ? Object.entries(masq.headers)
            .filter(([k]) => String(k || "").trim())
            .map(([k, v]) => `${k}: ${v ?? ""}`)
            .join("\n")
        : "";
  }

  if (item.security === "tls") {
    const tls = stream.tlsSettings || {};
    const cert = Array.isArray(tls.certificates) ? tls.certificates[0] : null;
    item.tlsCertFile = cert?.certificateFile ? String(cert.certificateFile) : "";
    item.tlsKeyFile = cert?.keyFile ? String(cert.keyFile) : "";
    item.tlsAlpn = listStr(tls.alpn);
    item.tlsMinVersion = tls.minVersion ? String(tls.minVersion) : "";
    item.tlsRejectUnknownSni = boolVal(tls.rejectUnknownSni, false);
    item.tlsEchServerKeys = tls.echServerKeys ? String(tls.echServerKeys) : "";
  } else if (item.security === "reality") {
    const r = stream.realitySettings || {};
    const targetVal = r.target ?? r.dest;
    item.realityTarget = targetVal !== undefined ? String(targetVal) : "";
    item.realityServerNames = listStr(r.serverNames);
    item.realityPrivateKey = r.privateKey ? String(r.privateKey) : "";
    const rawShortIds = Array.isArray(r.shortIds) ? r.shortIds.map((x) => String(x ?? "")) : [];
    const hasNonEmptyShortId = rawShortIds.some((x) => x !== "");
    item.realityShortIds = hasNonEmptyShortId
      ? rawShortIds.map((x) => (x === "" ? '""' : x)).join("\n")
      : "";
    item.realityXver = intVal(r.xver, 0);
    item.realityMinClientVer = r.minClientVer ? String(r.minClientVer) : "";
    item.realityMaxClientVer = r.maxClientVer ? String(r.maxClientVer) : "";
    item.realityMaxTimeDiff = intVal(r.maxTimeDiff, "");
    item.realityMldsa65Seed = r.mldsa65Seed ? String(r.mldsa65Seed) : "";
    item.realityShow = boolVal(r.show, false);
  }

  const udpMasks = Array.isArray(stream.finalmask?.udp) ? stream.finalmask.udp : [];
  const masks = [
    ...(Array.isArray(stream.finalmask?.tcp) ? stream.finalmask.tcp : []),
    ...udpMasks,
  ];
  const salamanderMask = udpMasks.find((m) => m && m.type === "salamander" && m.settings);
  item.salamanderPassword = salamanderMask?.settings?.password
    ? String(salamanderMask.settings.password)
    : "";
  const qp = stream.finalmask?.quicParams;
  if (qp && typeof qp === "object" && !Array.isArray(qp)) {
    item.quicCongestion = qp.congestion ? String(qp.congestion) : "";
    item.quicBrutalUp = qp.brutalUp ? String(qp.brutalUp) : "";
    item.quicBrutalDown = qp.brutalDown ? String(qp.brutalDown) : "";
  } else {
    item.quicCongestion = "";
    item.quicBrutalUp = "";
    item.quicBrutalDown = "";
  }
  const filterMask = masks.find((m) => m && m.type === "filter" && m.settings);
  if (filterMask) {
    item.allowedSourceIPs = listStr(filterMask.settings.allowedSourceIPs);
    item.blockedSourceIPs = listStr(filterMask.settings.blockedSourceIPs);
  } else {
    item.allowedSourceIPs = "";
    item.blockedSourceIPs = "";
  }
}

export function syncXray(section, parsed, c, compiledBalancers = [], options = {}) {
  const g = (c.general ??= {});
  const d = (c.dns ??= {});
  const i = (c.inbound ??= {});
  const o = (c.outbound ??= {});
  const p = (c.panel ??= {});

  if (section === "general") {
    if (parsed.log && typeof parsed.log === "object") {
      if (parsed.log.loglevel) c.logLevel = String(parsed.log.loglevel);
      g.maskAddress = parsed.log.maskAddress ? String(parsed.log.maskAddress) : "";
      g.logAccess = parsed.log.access ? String(parsed.log.access) : "";
      g.logError = parsed.log.error ? String(parsed.log.error) : "";
      g.dnsLog = boolVal(parsed.log.dnsLog, false);
    }
    const lv0 = parsed.policy?.levels?.["0"];
    if (lv0 && typeof lv0 === "object") {
      g.policyHandshake = lv0.handshake !== undefined ? intVal(lv0.handshake, 4) : 4;
      g.policyConnIdle = lv0.connIdle !== undefined ? intVal(lv0.connIdle, 300) : 300;
      g.policyUplinkOnly = lv0.uplinkOnly !== undefined ? intVal(lv0.uplinkOnly, 2) : 2;
      g.policyDownlinkOnly = lv0.downlinkOnly !== undefined ? intVal(lv0.downlinkOnly, 5) : 5;
      g.policyBufferSize = intVal(lv0.bufferSize, "");
    } else {
      g.policyHandshake = 4;
      g.policyConnIdle = 300;
      g.policyUplinkOnly = 2;
      g.policyDownlinkOnly = 5;
      g.policyBufferSize = "";
    }
    if (parsed.burstObservatory && typeof parsed.burstObservatory === "object") {
      g.observatoryEnabled = true;
      g.observatoryMode = "burstObservatory";
      g.observatorySubjectSelector = listStr(stripSyntheticAliases(parsed.burstObservatory.subjectSelector));
      const pc = parsed.burstObservatory.pingConfig || {};
      if (pc.destination) g.observatoryProbeUrl = String(pc.destination);
      g.burstConnectivity = pc.connectivity ? String(pc.connectivity) : "";
      if (pc.interval) g.observatoryProbeInterval = String(pc.interval);
      if (pc.sampling !== undefined) {
        g.burstSamplingCount = intVal(pc.sampling, 3);
      } else if (pc.samplingCount !== undefined) {
        g.burstSamplingCount = intVal(pc.samplingCount, 3);
      }
      if (pc.timeout) g.burstTimeout = String(pc.timeout);
      else g.burstTimeout = "";
      g.burstHttpMethod = pc.httpMethod ? String(pc.httpMethod) : "";
    } else if (parsed.observatory && typeof parsed.observatory === "object") {
      g.observatoryEnabled = true;
      g.observatoryMode = "observatory";
      g.observatorySubjectSelector = listStr(stripSyntheticAliases(parsed.observatory.subjectSelector));
      const probeUrl =
        parsed.observatory.probeURL ?? parsed.observatory.probeUrl;
      if (probeUrl) g.observatoryProbeUrl = String(probeUrl);
      if (parsed.observatory.probeInterval)
        g.observatoryProbeInterval = String(parsed.observatory.probeInterval);
      g.observatoryConcurrency = boolVal(parsed.observatory.enableConcurrency, false);
    } else {
      g.observatoryEnabled = false;
    }
    return;
  }

  if (section === "dns") {
    const dns = parsed.dns;
    if (dns && typeof dns === "object") {
      d.queryStrategy = dns.queryStrategy ? String(dns.queryStrategy) : "UseIP";
      d.tag = dns.tag ? String(dns.tag) : "";
      d.clientIp = dns.clientIp ? String(dns.clientIp) : "";
      d.useSystemHosts = boolVal(dns.useSystemHosts, false);
      d.disableCache = boolVal(dns.disableCache, false);
      d.disableFallback = boolVal(dns.disableFallback, false);
      d.disableFallbackIfMatch = boolVal(dns.disableFallbackIfMatch, false);
      d.enableParallelQuery = boolVal(dns.enableParallelQuery, false);
      d.serveStale = boolVal(dns.serveStale, false);
      d.serveExpiredTTL = intVal(dns.serveExpiredTTL, "");
      d.hosts = hostsStr(dns.hosts);
      if (Array.isArray(dns.servers)) {
        const serverMatcher = createEntryMatcher(c, "dns.servers", d.servers || []);
        const nextServers = dns.servers
          .filter(
            (s) =>
              s !== "fakedns" &&
              (typeof s === "string" ||
                (s !== null && typeof s === "object" && !Array.isArray(s))),
          )
          .map((s, idx) => {
            if (typeof s === "string") {
              const matched =
                serverMatcher.take((x) => String(x.address || "") === s && !x.tag) ||
                serverMatcher.takeActiveAt(idx);
              return serverMatcher.track(
                {
                  id: matched?.item?.id || uid(),
                  address: s,
                  port: "",
                  domains: "",
                  expectIPs: "",
                  unexpectedIPs: "",
                  timeoutMs: "",
                  tag: "",
                  clientIp: "",
                  queryStrategy: "",
                  disableCache: false,
                  serveStale: false,
                  serveExpiredTTL: "",
                  skipFallback: false,
                  finalQuery: false,
                },
                matched,
              );
            }
            const addr = String(s.address || "");
            const tag = s.tag ? String(s.tag) : "";
            const matched =
              serverMatcher.take((x) => String(x.address || "") === addr && String(x.tag || "") === tag) ||
              serverMatcher.takeActiveAt(idx);
            return serverMatcher.track(
              {
                id: matched?.item?.id || uid(),
                address: addr,
                port: intVal(s.port, ""),
                domains: listStr(s.domains),
                expectIPs: listStr(s.expectedIPs ?? s.expectIPs),
                unexpectedIPs: listStr(s.unexpectedIPs),
                timeoutMs: intVal(s.timeoutMs, ""),
                tag,
                clientIp: s.clientIp ? String(s.clientIp) : "",
                queryStrategy: s.queryStrategy ? String(s.queryStrategy) : "",
                disableCache: boolVal(s.disableCache, false),
                serveStale: boolVal(s.serveStale, false),
                serveExpiredTTL: intVal(s.serveExpiredTTL, ""),
                skipFallback: boolVal(s.skipFallback, false),
                finalQuery: boolVal(s.finalQuery, false),
              },
              matched,
            );
          });
        d.servers = serverMatcher.preserveDisabled(nextServers);
      }
    }
    const fd = Array.isArray(parsed.fakedns)
      ? parsed.fakedns.filter((item) => item && typeof item === "object" && item.ipPool)
      : parsed.fakedns && typeof parsed.fakedns === "object" && parsed.fakedns.ipPool
        ? [parsed.fakedns]
        : [];
    if (fd.length) {
      d.fakeDnsEnabled = true;
      const v4 = fd.find((item) => !String(item.ipPool).includes(":"));
      const v6 = fd.find((item) => String(item.ipPool).includes(":"));
      d.fakeDnsPool4 = v4 ? String(v4.ipPool) : "";
      if (v4?.poolSize !== undefined) d.fakeDnsSize4 = intVal(v4.poolSize, 65535);
      d.fakeDnsPool6 = v6 ? String(v6.ipPool) : "";
      if (v6?.poolSize !== undefined) d.fakeDnsSize6 = intVal(v6.poolSize, 65535);
    } else {
      d.fakeDnsEnabled = false;
    }
    return;
  }

  if (section === "inbounds" && Array.isArray(parsed.inbounds)) {
    const used = new Set();
    const extraTags = new Set(
      (c.extraInbounds || []).map((x) => x?.tag).filter(Boolean),
    );
    const pickPrimary = (matchProto, primaryTag, wasEnabled) =>
      parsed.inbounds.find((x) => matchProto(x) && x.tag === primaryTag) ||
      (wasEnabled
        ? parsed.inbounds.find((x) => matchProto(x) && !extraTags.has(x.tag))
        : parsed.inbounds.find(
            (x) => matchProto(x) && !extraTags.has(x.tag) && x.tag === primaryTag,
          ));
    const socks = pickPrimary(
      (x) => x.protocol === "socks",
      i.socksTag || "socks-in",
      Boolean(i.socks),
    );
    const http = pickPrimary(
      (x) => x.protocol === "http",
      i.httpTag || "http-in",
      Boolean(i.http),
    );
    const tun = pickPrimary(
      (x) => x.protocol === "tun",
      i.tunTag || "tun-in",
      Boolean(i.tun),
    );
    const dnsIn = pickPrimary(
      (x) => x.protocol === "tunnel" || x.protocol === "dokodemo-door",
      i.dnsTag || "dns-in",
      Boolean(i.dnsInbound),
    );

    i.socks = Boolean(socks);
    if (socks) {
      clearEntryDisabled(c, "inbound.entries", "socks");
      used.add(socks);
      i.socksTag = socks.tag || "socks-in";
      i.socksListen = socks.listen || "127.0.0.1";
      i.socksPort = intVal(socks.port, 10808);
      i.socksAuth = socks.settings?.auth || "noauth";
      i.socksUdp = socks.settings?.udp !== false;
      const acc = socks.settings?.accounts?.[0];
      i.socksUsername = acc?.user || "";
      i.socksPassword = acc?.pass || "";
    }
    i.http = Boolean(http);
    if (http) {
      clearEntryDisabled(c, "inbound.entries", "http");
      used.add(http);
      i.httpTag = http.tag || "http-in";
      i.httpListen = http.listen || "127.0.0.1";
      i.httpPort = intVal(http.port, 10809);
      i.httpAllowTransparent = boolVal(http.settings?.allowTransparent, false);
      const acc = http.settings?.accounts?.[0];
      i.httpUsername = acc?.user || "";
      i.httpPassword = acc?.pass || "";
    }
    i.tun = Boolean(tun);
    if (tun) {
      clearEntryDisabled(c, "inbound.entries", "tun");
      used.add(tun);
      i.tunTag = tun.tag || "tun-in";
      i.tunName = tun.settings?.name || "xray0";
      i.tunDesc = tun.settings?.desc ? String(tun.settings.desc) : "";
      i.tunMtu = intVal(tun.settings?.mtu, 1500);
      i.tunGateway = listStr(tun.settings?.gateway);
      i.tunDns = listStr(tun.settings?.dns);
      i.tunAutoSystemRoutingTable = listStr(tun.settings?.autoSystemRoutingTable);
      i.tunAutoOutboundsInterface = tun.settings?.autoOutboundsInterface || "";
      i.tunAutoSystemDns = boolVal(tun.settings?.autoSystemDnsToGateway, false);
      i.tunAutoSystemWfpBlockLeak = listStr(tun.settings?.autoSystemWfpBlockLeak);
    }
    i.dnsInbound = Boolean(dnsIn);
    if (dnsIn) {
      clearEntryDisabled(c, "inbound.entries", "dns");
      used.add(dnsIn);
      i.dnsTag = dnsIn.tag || "dns-in";
      i.dnsListen = dnsIn.listen || "127.0.0.1";
      i.dnsPort = intVal(dnsIn.port, 1053);
      i.dnsAddress = dnsIn.settings?.address || "1.1.1.1";
      i.dnsTargetPort = intVal(dnsIn.settings?.port, 53);
      i.dnsNetwork = dnsIn.settings?.network || "tcp,udp";
    }
    const extras = parsed.inbounds.filter((x) => !used.has(x));
    const builtinSniffSrc = socks || http || tun;
    const nonServerSniffSrc = extras.find(
      (x) => !XRAY_SERVER_INBOUND_PROTOCOLS.has(x.protocol) && x.sniffing,
    );
    const serverSniffSrc = extras.find(
      (x) => XRAY_SERVER_INBOUND_PROTOCOLS.has(x.protocol) && x.sniffing,
    );
    const sniffSrc =
      builtinSniffSrc ||
      nonServerSniffSrc ||
      (i.sniffEnabled === false ? null : serverSniffSrc);
    if (sniffSrc?.sniffing) {
      i.sniffEnabled = sniffSrc.sniffing.enabled !== false;
      if (Array.isArray(sniffSrc.sniffing.destOverride))
        i.sniffDestOverride = sniffSrc.sniffing.destOverride.join(",");
      i.sniffDomainsExcluded = listStr(sniffSrc.sniffing.domainsExcluded);
      i.sniffRouteOnly = boolVal(sniffSrc.sniffing.routeOnly, false);
      i.sniffMetadataOnly = boolVal(sniffSrc.sniffing.metadataOnly, false);
    } else if (builtinSniffSrc) {
      i.sniffEnabled = false;
    }

    const extraMatcher = createEntryMatcher(c, "extraInbounds", c.extraInbounds || []);
    const matchesCustomExtra = (prevItem, rawInb) => {
      if (prevItem?.type !== "custom" || !prevItem.values) return false;
      try {
        return canonicalEqual(parseJsonc(prevItem.values), rawInb);
      } catch {
        return false;
      }
    };
    const nextExtras = extras.map((inb, idx) => {
      const matched = extraMatcher.take((x) => {
        if (inb.tag && x.tag && x.tag === inb.tag) return true;
        if (x.type === "custom") {
          if (inb.tag && x.name === inb.tag) return true;
          return matchesCustomExtra(x, inb);
        }
        return false;
      });
      const existing = matched?.item;
      const proto = inb.protocol === "dokodemo-door" ? "tunnel" : inb.protocol;
      if (!XRAY_EXTRA_INBOUND_TYPE_SET.has(proto)) {
        return extraMatcher.track(
          {
            ...newXrayExtraInbound("custom", idx + 1),
            id: existing?.id || uid(),
            enabled: true,
            name: inb.tag || inb.protocol || tx("自定义入站", "Custom Inbound"),
            values: JSON.stringify(inb, null, 2),
          },
          matched,
        );
      }
      const base = newXrayExtraInbound(proto, idx + 1);
      const next = {
        ...base,
        id: existing?.id || uid(),
        tag: inb.tag || `${proto}-${idx + 1}`,
        listen: inb.listen || (XRAY_SERVER_INBOUND_PROTOCOLS.has(proto) ? "0.0.0.0" : "127.0.0.1"),
        port: inb.port !== undefined ? (typeof inb.port === "string" && !/^\d+$/.test(inb.port) ? inb.port : intVal(inb.port, base.port)) : base.port,
      };

      if (XRAY_SERVER_INBOUND_PROTOCOLS.has(proto)) {
        const st = inb.settings || {};
        next.sniffing = Boolean(inb.sniffing && inb.sniffing.enabled !== false);
        if (proto === "vless") {
          const rawUsers = Array.isArray(st.users) ? st.users : Array.isArray(st.clients) ? st.clients : [];
          next.users = rawUsers.map((u, uIdx) => ({
            ...newXrayInboundUser("vless"),
            id: existing?.users?.[uIdx]?.id || uid(),
            uuid: u?.id ? String(u.id) : "",
            flow: u?.flow ? String(u.flow) : "",
            email: u?.email ? String(u.email) : "",
            level: intVal(u?.level, 0),
          }));
          next.flow = st.flow ? String(st.flow) : "";
          next.decryption = st.decryption ? String(st.decryption) : "none";
          next.fallbacks = syncFallbacks(st.fallbacks, existing?.fallbacks);
        } else if (proto === "vmess") {
          const rawUsers = Array.isArray(st.users) ? st.users : Array.isArray(st.clients) ? st.clients : [];
          next.users = rawUsers.map((u, uIdx) => ({
            ...newXrayInboundUser("vmess"),
            id: existing?.users?.[uIdx]?.id || uid(),
            uuid: u?.id ? String(u.id) : "",
            email: u?.email ? String(u.email) : "",
            level: intVal(u?.level, 0),
          }));
        } else if (proto === "trojan") {
          const rawUsers = Array.isArray(st.users) ? st.users : Array.isArray(st.clients) ? st.clients : [];
          next.users = rawUsers.map((u, uIdx) => ({
            ...newXrayInboundUser("trojan"),
            id: existing?.users?.[uIdx]?.id || uid(),
            password: u?.password ? String(u.password) : "",
            email: u?.email ? String(u.email) : "",
            level: intVal(u?.level, 0),
          }));
          next.fallbacks = syncFallbacks(st.fallbacks, existing?.fallbacks);
        } else if (proto === "shadowsocks") {
          next.network = st.network ? String(st.network) : "tcp,udp";
          next.method = st.method ? String(st.method) : "2022-blake3-aes-128-gcm";
          next.password = st.password ? String(st.password) : "";
          next.email = st.email ? String(st.email) : "";
          const rawUsers = Array.isArray(st.users) ? st.users : Array.isArray(st.clients) ? st.clients : [];
          next.users = rawUsers.map((u, uIdx) => ({
            ...newXrayInboundUser("shadowsocks"),
            id: existing?.users?.[uIdx]?.id || uid(),
            password: u?.password ? String(u.password) : "",
            method: u?.method ? String(u.method) : "",
            email: u?.email ? String(u.email) : "",
            level: intVal(u?.level, 0),
          }));
        } else if (proto === "hysteria") {
          const rawUsers = Array.isArray(st.users) ? st.users : [];
          next.users = rawUsers.map((u, uIdx) => ({
            ...newXrayInboundUser("hysteria"),
            id: existing?.users?.[uIdx]?.id || uid(),
            auth: u?.auth ? String(u.auth) : "",
            email: u?.email ? String(u.email) : "",
            level: intVal(u?.level, 0),
          }));
        } else if (proto === "wireguard") {
          next.secretKey = st.secretKey ? String(st.secretKey) : "";
          next.mtu = intVal(st.mtu, 1420);
          next.peers = (Array.isArray(st.peers) ? st.peers : []).map((peer, pIdx) => ({
            ...newXrayWireguardPeer(),
            id: existing?.peers?.[pIdx]?.id || uid(),
            publicKey: peer?.publicKey ? String(peer.publicKey) : "",
            preSharedKey: peer?.preSharedKey ? String(peer.preSharedKey) : "",
            allowedIPs: listStr(peer?.allowedIPs),
            keepAlive: intVal(peer?.keepAlive, 0),
            email: peer?.email ? String(peer.email) : "",
            level: intVal(peer?.level, 0),
          }));
        }
        syncServerStream(next, inb.streamSettings);
        return extraMatcher.track(next, matched);
      }

      const acc = inb.settings?.accounts?.[0];
      return extraMatcher.track(
        {
          ...next,
          auth: inb.settings?.auth || "noauth",
          username: acc?.user || "",
          password: acc?.pass || "",
          udp: inb.settings?.udp !== false,
          allowTransparent: boolVal(inb.settings?.allowTransparent, false),
          address: inb.settings?.address || "",
          targetPort: intVal(inb.settings?.port, 53),
          network: inb.settings?.network || "tcp,udp",
          followRedirect: boolVal(inb.settings?.followRedirect, false),
        },
        matched,
      );
    });
    c.extraInbounds = extraMatcher.preserveDisabled(nextExtras);
    return;
  }

  if (section === "panel") {
    p.enabled = Boolean(parsed.api);
    if (parsed.api) {
      if (parsed.api.tag) p.apiTag = String(parsed.api.tag);
      p.listen = parsed.api.listen ? String(parsed.api.listen) : "";
      if (parsed.api.services) p.services = listStr(parsed.api.services);
    }
    p.statsEnabled = Boolean(parsed.stats);
    const sys = parsed.policy?.system || {};
    p.statsInboundUplink = boolVal(sys.statsInboundUplink, false);
    p.statsInboundDownlink = boolVal(sys.statsInboundDownlink, false);
    p.statsOutboundUplink = boolVal(sys.statsOutboundUplink, false);
    p.statsOutboundDownlink = boolVal(sys.statsOutboundDownlink, false);
    p.metricsEnabled = Boolean(parsed.metrics);
    if (parsed.metrics) {
      if (parsed.metrics.tag) p.metricsTag = String(parsed.metrics.tag);
      p.metricsListen = parsed.metrics.listen ? String(parsed.metrics.listen) : "";
    }
    return;
  }

  if (section === "groups") {
    if (Array.isArray(parsed.outbounds)) {
      const direct = parsed.outbounds.find((x) => x.tag === "DIRECT" || x.protocol === "freedom");
      if (direct) {
        o.directDomainStrategy =
          direct.targetStrategy ||
          direct.streamSettings?.sockopt?.domainStrategy ||
          direct.settings?.domainStrategy ||
          "AsIs";
        o.directProxyProtocol = intVal(direct.settings?.proxyProtocol, 0);
        const rawFinal = Array.isArray(direct.settings?.finalRules) ? direct.settings.finalRules : [];
        const prevFinal = o.finalRules || [];
        o.finalRules = rawFinal
          .filter((r) => r && typeof r === "object")
          .map((r, idx) => ({
            ...newXrayFinalRule(),
            id: prevFinal[idx]?.id || uid(),
            action: r.action === "allow" ? "allow" : "block",
            network: Array.isArray(r.network) ? r.network.join(",") : r.network ? String(r.network) : "",
            port: r.port !== undefined ? String(r.port) : "",
            ip: listStr(r.ip),
            blockDelay: r.blockDelay ? String(r.blockDelay) : "",
          }));
        const maskFrag = Array.isArray(direct.streamSettings?.finalmask?.tcp)
          ? direct.streamSettings.finalmask.tcp.find((m) => m?.type === "fragment")?.settings
          : null;
        const frag = maskFrag || direct.settings?.fragment;
        o.fragmentEnabled = Boolean(frag);
        if (frag) {
          o.fragmentPackets = frag.packets || "tlshello";
          o.fragmentLength = frag.length || "100-200";
          o.fragmentInterval = frag.interval || "10-20";
        }
      }
      const reject = parsed.outbounds.find((x) => x.tag === "REJECT" || x.protocol === "blackhole");
      if (reject) {
        o.rejectResponse = reject.settings?.response?.type || "none";
      }
      const muxEligible = parsed.outbounds.filter((x) => !isXrayNoMuxNode(x));
      if (muxEligible.length) {
        const muxNode = muxEligible.find((n) => n.mux?.enabled);
        o.muxEnabled = Boolean(muxNode);
        if (muxNode?.mux) {
          if (muxNode.mux.concurrency !== undefined) o.muxConcurrency = intVal(muxNode.mux.concurrency, 8);
          if (muxNode.mux.xudpConcurrency !== undefined)
            o.xudpConcurrency = intVal(muxNode.mux.xudpConcurrency, 16);
          else o.xudpConcurrency = "";
          if (muxNode.mux.xudpProxyUDP443) o.xudpProxyUDP443 = String(muxNode.mux.xudpProxyUDP443);
          else o.xudpProxyUDP443 = "";
        }
      }
    }
    if (parsed.routing && typeof parsed.routing === "object") {
      c.balancers = syncBalancers(parsed.routing.balancers, c.balancers || [], compiledBalancers, c);
    } else {
      c.balancers = syncBalancers([], c.balancers || [], compiledBalancers, c);
    }
    return;
  }

  if (section === "rules" && parsed.routing && typeof parsed.routing === "object") {
    c.routing ??= {};
    if (parsed.routing.domainStrategy) c.routing.domainStrategy = String(parsed.routing.domainStrategy);
    if (Array.isArray(parsed.routing.rules)) {
      const rawRules = parsed.routing.rules.filter(
        (r) => r && typeof r === "object" && !Array.isArray(r),
      );
      const activeBalancers = (c.balancers || []).filter(
        (b, idx) => b?.tag && isEntryEnabled(c, "balancers", b, idx),
      );
      const balancerTags = new Set(activeBalancers.map((b) => b.tag));
      const effectiveNodes =
        options?.mode === "template"
          ? []
          : applyNodeOrder(
              (c.nodes || []).filter((n, idx) => isEntryEnabled(c, "nodes", n, idx)),
              c.nodeOrder,
            );
      const firstProxyTag = effectiveNodes[0]?.tag || activeBalancers[0]?.tag || "DIRECT";
      const proxyTarget = balancerTags.has(firstProxyTag)
        ? { kind: "balancer", tag: firstProxyTag }
        : { kind: "outbound", tag: firstProxyTag };

      const firstOutboundTag = effectiveNodes[0]?.tag || "DIRECT";
      const prevFinal = c.final || "PROXY";
      const prevEmittedFinal =
        balancerTags.has(prevFinal) ||
        (prevFinal === "PROXY" && !effectiveNodes.length && activeBalancers.length > 0) ||
        (prevFinal !== "PROXY" && prevFinal !== firstOutboundTag);

      const isSyntheticCatchAll = (r) => {
        const keys = Object.keys(r).filter((k) => r[k] !== undefined);
        if (keys.length !== 2 || r.network !== "tcp,udp") return false;
        return (
          (typeof r.outboundTag === "string" && r.outboundTag.trim().length > 0) ||
          (typeof r.balancerTag === "string" && r.balancerTag.trim().length > 0)
        );
      };

      const prevLastRule = (c.rules || []).filter((r, idx) => isEntryEnabled(c, "rules", r, idx)).at(-1);
      const prevEndedWithExplicitTcpUdp =
        prevLastRule?.type === "network" &&
        lines(prevLastRule.values).join(",") === "tcp,udp";

      if (rawRules.length && isSyntheticCatchAll(rawRules.at(-1))) {
        const trailingCount = rawRules.length >= 2 && isSyntheticCatchAll(rawRules.at(-2)) ? 2 : 1;
        if (prevEmittedFinal || !prevEndedWithExplicitTcpUdp || trailingCount >= 2) {
          const catchAll = rawRules.pop();
          if (catchAll.balancerTag) {
            const tag = String(catchAll.balancerTag).trim();
            if (!(prevFinal === "PROXY" && !effectiveNodes.length && activeBalancers[0]?.tag === tag)) {
              c.final = tag;
            }
          } else if (catchAll.outboundTag) {
            c.final = String(catchAll.outboundTag).trim();
          }
        }
      } else if (prevEmittedFinal && !activeBalancers.length) {
        c.final = effectiveNodes.length ? "PROXY" : "DIRECT";
      }

      const ruleMatcher = createEntryMatcher(c, "rules", c.rules || []);
      const takeExisting = (predicate) => ruleMatcher.take(predicate);
      const matchesCustomXray = (existing, targetObj, serialized) => {
        if (existing?.type !== "custom") return false;
        const rawText = String(existing.values || "").trim();
        if (rawText === serialized) return true;
        if (!rawText) return false;
        try {
          return canonicalEqual(parseJsonc(rawText), targetObj);
        } catch {
          return false;
        }
      };
      const isStringArray = (val, allowComma = false) =>
        Array.isArray(val) &&
        val.length > 0 &&
        val.every(
          (item) =>
            typeof item === "string" &&
            item.trim().length > 0 &&
            (allowComma || !item.includes(",")),
        );

      const nextRules = [];
      for (const r of rawRules) {
        const hasOut = typeof r.outboundTag === "string" && r.outboundTag.trim().length > 0;
        const hasBal = typeof r.balancerTag === "string" && r.balancerTag.trim().length > 0;
        const targetKind = hasBal ? "balancer" : "outbound";
        const targetTag = hasBal ? r.balancerTag.trim() : hasOut ? r.outboundTag.trim() : "";
        const targetKey = hasBal ? "balancerTag" : "outboundTag";
        const nonTargetKeys = Object.keys(r).filter(
          (k) => r[k] !== undefined && k !== targetKey,
        );

        let type = "custom";
        let values = "";

        if (hasOut !== hasBal && nonTargetKeys.length === 1) {
          const key = nonTargetKeys[0];
          const val = r[key];
          if (key === "domain" && Array.isArray(val) && val.length > 0 && val.every((x) => typeof x === "string" && x.trim())) {
            const trimmed = val.map((x) => x.trim());
            if (trimmed.every((x) => x.startsWith("geosite:") && !x.includes(","))) {
              type = "geosite";
              values = trimmed.map((x) => x.slice("geosite:".length)).join("\n");
            } else if (trimmed.every((x) => x.startsWith("full:") && !x.includes(","))) {
              type = "domain";
              values = trimmed.map((x) => x.slice("full:".length)).join("\n");
            } else if (trimmed.every((x) => x.startsWith("domain:") && !x.includes(","))) {
              type = "domain_suffix";
              values = trimmed.map((x) => x.slice("domain:".length)).join("\n");
            } else if (trimmed.every((x) => x.startsWith("regexp:"))) {
              type = "domain_regex";
              values = trimmed.map((x) => x.slice("regexp:".length)).join("\n");
            } else if (
              trimmed.every(
                (x) => !/^(?:domain|full|regexp|geosite|ext|keyword|dotless):/.test(x) && !x.includes(","),
              )
            ) {
              type = "domain_keyword";
              values = trimmed.join("\n");
            }
          } else if (key === "ip" && isStringArray(val)) {
            const trimmed = val.map((x) => x.trim());
            if (trimmed.every((x) => x.startsWith("geoip:"))) {
              type = "geoip";
              values = trimmed.map((x) => x.slice("geoip:".length)).join("\n");
            } else if (trimmed.every((x) => !x.startsWith("geoip:") && !x.startsWith("ext:"))) {
              type = "ip_cidr";
              values = trimmed.join("\n");
            }
          } else if (key === "port" && typeof val === "string" && val.trim()) {
            const parts = val.split(",").map((s) => s.trim()).filter(Boolean);
            if (parts.length && parts.join(",") === val.trim()) {
              type = "port";
              values = parts.join("\n");
            }
          } else if (key === "sourceIP" && isStringArray(val)) {
            type = "source_ip";
            values = val.map((x) => x.trim()).join("\n");
          } else if (key === "sourcePort" && typeof val === "string" && val.trim()) {
            const parts = val.split(",").map((s) => s.trim()).filter(Boolean);
            if (parts.length && parts.join(",") === val.trim()) {
              type = "source_port";
              values = parts.join("\n");
            }
          } else if (key === "network" && typeof val === "string" && val.trim()) {
            const parts = val.split(",").map((s) => s.trim()).filter(Boolean);
            if (parts.length && parts.join(",") === val.trim()) {
              type = "network";
              values = parts.join("\n");
            }
          } else if (key === "protocol" && isStringArray(val)) {
            type = "protocol";
            values = val.map((x) => x.trim()).join("\n");
          } else if (key === "inboundTag" && isStringArray(val)) {
            type = "inbound_tag";
            values = val.map((x) => x.trim()).join("\n");
          } else if (key === "user" && isStringArray(val)) {
            type = "user";
            values = val.map((x) => x.trim()).join("\n");
          } else if (key === "process" && isStringArray(val)) {
            type = "process_name";
            values = val.map((x) => x.trim()).join("\n");
          }
        }

        if (type === "custom") {
          const serialized = JSON.stringify(r, null, 2);
          const matchedEntry = takeExisting((prev) => matchesCustomXray(prev, r, serialized));
          const matched = matchedEntry?.item;
          nextRules.push(
            ruleMatcher.track(
              {
                ...newRule(),
                id: matched?.id || uid(),
                name: matched?.name || "",
                type: "custom",
                values: serialized,
                policy: targetTag || matched?.policy || "DIRECT",
              },
              matchedEntry,
            ),
          );
          continue;
        }

        const matchedEntry = takeExisting((prev) => prev.type === type && prev.values === values);
        const matched = matchedEntry?.item;
        const policy =
          matched?.policy === "PROXY" &&
          proxyTarget.kind === targetKind &&
          proxyTarget.tag === targetTag
            ? "PROXY"
            : targetTag;

        nextRules.push(
          ruleMatcher.track(
            {
              ...newRule(),
              id: matched?.id || uid(),
              name: matched?.name ?? "",
              type,
              values,
              policy,
            },
            matchedEntry,
          ),
        );
      }
      c.rules = ruleMatcher.preserveDisabled(nextRules);
    }
  }
}
