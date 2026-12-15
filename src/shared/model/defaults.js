import { tx } from "../i18n.js";
import {
  BUILTIN_TEMPLATE_NAMES,
  CLIENTS,
  SUBSCRIPTION_ALL_ID,
  isSingboxClient,
  isSingboxLx,
  supportsOptionalSubscriptionNodes,
  supportsRemoteSubscriptions,
  templatesFor,
} from "./clients.js";

export const uid = () =>
  globalThis.crypto?.randomUUID?.() ||
  "r" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export const clone = (v) => JSON.parse(JSON.stringify(v));

export const newBuiltinBackend = () => ({
  id: "local",
  name: import.meta.env?.VITE_SUBGRAFT_BACKEND_NAME?.trim() || "内置后端",
  url: "",
  storage: "default",
});

export function hasBuiltinBackendDefault() {
  return !(
    import.meta.env?.VITE_SUBGRAFT_FRONTEND_ONLY === "1" &&
    !import.meta.env?.VITE_SUBGRAFT_BACKEND_URL?.trim()
  );
}

export const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"]);

export const lines = (v) =>
  String(v ?? "")
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);

export const splitLines = (v) =>
  String(v ?? "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

export function newXrayDnsServer(address = "1.1.1.1") {
  return {
    id: uid(),
    address,
    port: "",
    queryStrategy: "",
    domains: "",
    expectIPs: "",
    unexpectedIPs: "",
    timeoutMs: "",
    tag: "",
    clientIp: "",
    disableCache: false,
    serveStale: false,
    serveExpiredTTL: "",
    skipFallback: false,
    finalQuery: false,
  };
}

export function reorder(items, from, to) {
  if (from < 0 || to < 0 || from >= items.length || to >= items.length)
    return items;
  const [row] = items.splice(from, 1);
  items.splice(to, 0, row);
  return items;
}

export const newRule = () => ({
  id: uid(),
  name: "",
  enabled: true,
  type: "domain_suffix",
  values: "",
  sources: [],
  policy: "PROXY",
});

export function newSingboxInbound(type = "mixed", index = 1) {
  const suffix = index > 1 ? "-" + index : "";
  if (type === "custom")
    return { id: uid(), type: "custom", enabled: true, name: "", values: "" };
  if (type === "tun")
    return {
      id: uid(),
      type: "tun",
      enabled: true,
      tag: "tun-in" + suffix,
      device: "",
      address: "172.18.0.1/30",
      mtu: 1500,
      autoRoute: true,
      strictRoute: true,
      autoRedirect: false,
      dnsMode: "hijack",
      dnsAddress: "",
      routeExclude: "",
      routeAddress: "",
      udpTimeout: "",
      udpMapping: false,
    };
  if (type === "socks")
    return {
      id: uid(),
      type: "socks",
      enabled: true,
      tag: "socks-in" + suffix,
      listen: "127.0.0.1",
      port: 1080 + (index > 1 ? index - 1 : 0),
      username: "",
      password: "",
      tcpFastOpen: false,
      tcpMultiPath: false,
      udpFragment: false,
    };
  if (type === "http")
    return {
      id: uid(),
      type: "http",
      enabled: true,
      tag: "http-in" + suffix,
      listen: "127.0.0.1",
      port: 8080 + (index > 1 ? index - 1 : 0),
      username: "",
      password: "",
      setSystemProxy: false,
      tcpFastOpen: false,
      tcpMultiPath: false,
      udpFragment: false,
    };
  if (type === "direct")
    return {
      id: uid(),
      type: "direct",
      enabled: true,
      tag: "direct-in" + suffix,
      listen: "127.0.0.1",
      port: 5353 + (index > 1 ? index - 1 : 0),
      network: "",
      overrideAddress: "",
      overridePort: "",
      tcpFastOpen: false,
      tcpMultiPath: false,
      udpFragment: false,
    };
  if (type === "redirect")
    return {
      id: uid(),
      type: "redirect",
      enabled: true,
      tag: "redirect-in" + suffix,
      listen: "127.0.0.1",
      port: 7892 + (index > 1 ? index - 1 : 0),
      tcpFastOpen: false,
      tcpMultiPath: false,
      udpFragment: false,
    };
  if (type === "tproxy")
    return {
      id: uid(),
      type: "tproxy",
      enabled: true,
      tag: "tproxy-in" + suffix,
      listen: "::",
      port: 7893 + (index > 1 ? index - 1 : 0),
      network: "",
      udpMapping: false,
      tcpFastOpen: false,
      tcpMultiPath: false,
      udpFragment: false,
    };
  if (type === "trusttunnel")
    return {
      id: uid(),
      type: "trusttunnel",
      enabled: true,
      tag: "trusttunnel-in" + suffix,
      listen: "::",
      port: 443 + (index > 1 ? index - 1 : 0),
      username: "",
      password: "",
      network: "",
      quicCongestionControl: "bbr",
      tlsServerName: "",
      tlsCertPath: "",
      tlsKeyPath: "",
      tcpFastOpen: false,
      tcpMultiPath: false,
      udpFragment: false,
    };
  return {
    id: uid(),
    type: "mixed",
    enabled: true,
    tag: "mixed-in" + suffix,
    listen: "127.0.0.1",
    port: 7890 + (index > 1 ? index - 1 : 0),
    username: "",
    password: "",
    setSystemProxy: false,
    tcpFastOpen: false,
    tcpMultiPath: false,
    udpFragment: false,
  };
}


export function newClashListener(type = "mixed", index = 1) {
  if (type === "custom")
    return { id: uid(), type: "custom", enabled: true, name: "", values: "" };
  const ports = {
    mixed: 7891,
    socks: 1081,
    http: 8081,
    redir: 7892,
    tproxy: 7893,
    tunnel: 1053,
  };
  return {
    id: uid(),
    type,
    enabled: true,
    name: type + "-in-" + index,
    listen: "127.0.0.1",
    port: (ports[type] || 7891) + (index > 1 ? index - 1 : 0),
    udp: true,
    proxy: "",
    rule: "",
    username: "",
    password: "",
    target: "",
    network: "tcp,udp",
  };
}

export function newXrayInboundUser(type = "vless") {
  if (type === "vless") {
    return { id: uid(), uuid: "", flow: "xtls-rprx-vision", email: "", level: 0 };
  }
  if (type === "vmess") {
    return { id: uid(), uuid: "", email: "", level: 0 };
  }
  if (type === "trojan") {
    return { id: uid(), password: "", email: "", level: 0 };
  }
  if (type === "hysteria") {
    return { id: uid(), auth: "", email: "", level: 0 };
  }
  if (type === "shadowsocks") {
    return { id: uid(), password: "", method: "", email: "", level: 0 };
  }
  return { id: uid(), email: "", level: 0 };
}

export function newXrayWireguardPeer() {
  return {
    id: uid(),
    publicKey: "",
    preSharedKey: "",
    allowedIPs: "10.0.0.2/32",
    keepAlive: 0,
    email: "",
    level: 0,
  };
}

export function newXrayFallback() {
  return {
    id: uid(),
    name: "",
    alpn: "",
    path: "",
    dest: "",
    xver: 0,
  };
}

export function newXrayFinalRule() {
  return {
    id: uid(),
    action: "block",
    network: "",
    port: "",
    ip: "",
    blockDelay: "",
  };
}

export function newXrayExtraInbound(type = "socks", index = 1) {
  if (type === "custom")
    return { id: uid(), type: "custom", enabled: true, name: "", values: "" };
  const isServer = ["vless", "vmess", "trojan", "shadowsocks", "hysteria", "wireguard"].includes(type);
  const ports = {
    vless: 443,
    trojan: 443,
    vmess: 443,
    hysteria: 443,
    shadowsocks: 8388,
    wireguard: 51820,
    socks: 10818,
    http: 10819,
    tunnel: 1054,
  };
  const tagPrefix = {
    vless: "vless-in",
    trojan: "trojan-in",
    vmess: "vmess-in",
    hysteria: "hy2-in",
    shadowsocks: "ss-in",
    wireguard: "wg-in",
    socks: "socks-in",
    http: "http-in",
    tunnel: "tunnel-in",
  };
  const defaultSecurity =
    type === "vless" ? "reality" : type === "trojan" || type === "hysteria" ? "tls" : "none";
  const defaultTransport = type === "hysteria" ? "hysteria" : "raw";
  return {
    id: uid(),
    type,
    enabled: true,
    tag: (tagPrefix[type] || type + "-in") + "-" + index,
    listen: isServer ? "0.0.0.0" : "127.0.0.1",
    port: (ports[type] || 10818) + (index > 1 ? index - 1 : 0),
    // Local inbound fields (socks/http/tunnel)
    auth: "noauth",
    username: "",
    password: "",
    udp: true,
    allowTransparent: false,
    address: "1.1.1.1",
    targetPort: 53,
    network: "tcp,udp",
    followRedirect: false,
    // Server inbound protocol fields
    sniffing: type !== "wireguard",
    users: ["vless", "vmess", "trojan", "hysteria"].includes(type)
      ? [newXrayInboundUser(type)]
      : [],
    decryption: "none",
    flow: "",
    fallbacks: [],
    method: "2022-blake3-aes-128-gcm",
    email: "",
    // WireGuard server fields
    secretKey: "",
    mtu: 1420,
    peers: type === "wireguard" ? [newXrayWireguardPeer()] : [],
    // Hysteria2 server transport/masquerade/finalmask fields
    udpIdleTimeout: 60,
    masqueradeType: "",
    masqueradeUrl: "",
    masqueradeDir: "",
    masqueradeContent: "",
    masqueradeStatusCode: "",
    masqueradeRewriteHost: false,
    masqueradeInsecure: false,
    masqueradeHeaders: "",
    salamanderPassword: "",
    quicCongestion: "",
    quicBrutalUp: "",
    quicBrutalDown: "",
    // Stream transport fields
    transport: defaultTransport,
    xhttpPath: "/xhttp",
    xhttpHost: "",
    xhttpMode: "auto",
    wsPath: "/ws",
    wsHost: "",
    grpcServiceName: "",
    grpcAuthority: "",
    acceptProxyProtocol: false,
    // Stream security fields (TLS / REALITY)
    security: defaultSecurity,
    tlsCertFile: "",
    tlsKeyFile: "",
    tlsAlpn: type === "hysteria" ? "h3" : "",
    tlsMinVersion: "",
    tlsRejectUnknownSni: false,
    tlsEchServerKeys: "",
    realityTarget: "www.microsoft.com:443",
    realityServerNames: "www.microsoft.com",
    realityPrivateKey: "",
    realityShortIds: "0123456789abcdef",
    realityXver: 0,
    realityMinClientVer: "",
    realityMaxClientVer: "",
    realityMaxTimeDiff: "",
    realityMldsa65Seed: "",
    realityShow: false,
    // FinalMask inbound source IP filter
    allowedSourceIPs: "",
    blockedSourceIPs: "",
  };
}

export function defaultSingboxLx() {
  return {
    detourMode: "default",
    detourMtuAlign: "",
    detourStripMode: "default",
    detourStripTlsFragment: "",
    detourStripTlsSpoof: "",
    detourStripTlsKernel: "",
    detourStripTlsEngine: "",
    detourExceptOutbounds: "",
    sniffGuardEnabled: false,
    sniffGuardOverride: false,
    sniffGuardSniMismatch: "",
    sniffGuardOutboundTypes: "",
    sniffGuardDetourType: "",
    sniffGuardTlsMethod: "",
    sniffGuardTlsDelay: "",
    sniffGuardTlsPersist: false,
    sniffGuardQuicMethod: "",
    sniffGuardQuicDelay: "",
    sniffGuardQuicPersist: false,
    masqueIdleTimeout: "",
    trusttunnelIdleTimeout: "",
    wgReadDatagramCount: "",
    wgSendByMtu: true,
    wgConnectedSocket: false,
    wgIdleEnabled: false,
    wgIdleSuspend: "",
    wgIdleSuspendReachable: "",
    wgIdleTeardown: "",
    wgIdleLazyBuild: false,
    wgIdleBuildMax: "",
    wgIdleBuildOverflow: "",
  };
}

export function defaultClient(id) {
  const base = {
    templateId: "simple",
    templateName: BUILTIN_TEMPLATE_NAMES.simple,
    rules: [],
    entryEnabled: {},
    sectionOverrides: {},
    groups: [
      {
        id: uid(),
        name: "PROXY",
        type: "select",
        includeSubscriptions: [SUBSCRIPTION_ALL_ID],
        filter: "",
        excludeFilter: "",
        members: ["DIRECT"],
        url: "https://www.gstatic.com/generate_204",
        interval: 300,
      },
    ],
    final: "PROXY",
    logLevel: "info",
    ipv6: false,
    nativeExtensionEntries: {
      dns: [],
      rules: [],
      groups: [],
      inbounds: [],
      panel: [],
      mitm: [],
      general: [],
    },
    nodes: [],
    nodeWarnings: [],
  };

  if (id === "xray")
    return {
      ...base,
      logLevel: "warning",
      groups: [],
      balancers: [],
      final: "PROXY",
      rules: [],
      routing: { domainStrategy: "AsIs" },
      general: {
        logAccess: "",
        logError: "",
        dnsLog: false,
        maskAddress: "",
        policyHandshake: 4,
        policyConnIdle: 300,
        policyUplinkOnly: 2,
        policyDownlinkOnly: 5,
        policyBufferSize: "",
        observatoryEnabled: false,
        observatoryMode: "observatory",
        observatorySubjectSelector: "",
        observatoryProbeUrl: "https://www.gstatic.com/generate_204",
        observatoryProbeInterval: "1m",
        observatoryConcurrency: false,
        burstSamplingCount: 3,
        burstTimeout: "5s",
        burstConnectivity: "",
        burstHttpMethod: "",
      },
      dns: {
        queryStrategy: "UseIP",
        tag: "",
        clientIp: "",
        disableCache: false,
        disableFallback: false,
        disableFallbackIfMatch: false,
        useSystemHosts: false,
        enableParallelQuery: false,
        serveStale: false,
        serveExpiredTTL: "",
        fakeDnsEnabled: false,
        fakeDnsPool4: "198.18.0.0/15",
        fakeDnsSize4: 65535,
        fakeDnsPool6: "fc00::/18",
        fakeDnsSize6: 65535,
        hosts: "",
        servers: [newXrayDnsServer("1.1.1.1"), newXrayDnsServer("localhost")],
      },
      inbound: {
        socks: true,
        socksTag: "socks-in",
        socksListen: "127.0.0.1",
        socksPort: 10808,
        socksAuth: "noauth",
        socksUsername: "",
        socksPassword: "",
        socksUdp: true,
        http: true,
        httpTag: "http-in",
        httpListen: "127.0.0.1",
        httpPort: 10809,
        httpAllowTransparent: false,
        httpUsername: "",
        httpPassword: "",
        tun: false,
        tunTag: "tun-in",
        tunName: "xray0",
        tunMtu: 1500,
        tunGateway: "",
        tunDns: "",
        tunDesc: "",
        tunAutoSystemRoutingTable: "",
        tunAutoOutboundsInterface: "",
        tunAutoSystemDns: false,
        tunAutoSystemWfpBlockLeak: "",
        dnsInbound: false,
        dnsTag: "dns-in",
        dnsListen: "127.0.0.1",
        dnsPort: 1053,
        dnsAddress: "1.1.1.1",
        dnsTargetPort: 53,
        dnsNetwork: "tcp,udp",
        sniffEnabled: true,
        sniffDestOverride: "http,tls,quic",
        sniffRouteOnly: true,
        sniffMetadataOnly: false,
        sniffDomainsExcluded: "",
      },
      extraInbounds: [],
      outbound: {
        directDomainStrategy: "AsIs",
        directProxyProtocol: 0,
        finalRules: [],
        fragmentEnabled: false,
        fragmentPackets: "tlshello",
        fragmentLength: "100-200",
        fragmentInterval: "10-20",
        rejectResponse: "none",
        muxEnabled: false,
        muxConcurrency: 8,
        xudpConcurrency: 16,
        xudpProxyUDP443: "reject",
      },
      panel: {
        enabled: false,
        apiTag: "api",
        listen: "127.0.0.1:10085",
        services:
          "HandlerService\nLoggerService\nStatsService\nRoutingService",
        statsEnabled: false,
        statsInboundUplink: false,
        statsInboundDownlink: false,
        statsOutboundUplink: false,
        statsOutboundDownlink: false,
        metricsEnabled: false,
        metricsTag: "metrics",
        metricsListen: "127.0.0.1:11111",
      },
    };

  if (id === "clash")
    return {
      ...base,
      general: {
        mode: "rule",
        findProcessMode: "strict",
        unifiedDelay: true,
        tcpConcurrent: false,
        globalClientFingerprint: "",
        globalUa: "",
        interfaceName: "",
        routingMark: "",
        keepAliveIdle: "",
        keepAliveInterval: "",
        disableKeepAlive: false,
        etagSupport: true,
        storeSelected: true,
        storeFakeIp: true,
        geodataMode: false,
        geodataLoader: "standard",
        geositeMatcher: "succinct",
        geoAutoUpdate: false,
        geoUpdateInterval: 24,
        geoxGeoip: "",
        geoxGeosite: "",
        geoxMmdb: "",
        geoxAsn: "",
        snifferEnable: false,
        snifferParsePureIp: true,
        snifferOverrideDestination: false,
        snifferForceDnsMapping: true,
        snifferHttpPorts: "80, 8080-8880",
        snifferTlsPorts: "443, 8443",
        snifferQuicPorts: "443, 8443",
        snifferForceDomain: "",
        snifferSkipDomain: "",
        ntpEnable: false,
        ntpServer: "time.apple.com",
        ntpPort: 123,
        ntpInterval: 30,
        ntpWriteToSystem: false,
        ntpDialerProxy: "",
      },
      dns: {
        enabled: true,
        listen: "127.0.0.1:1053",
        mode: "redir-host",
        ipv6: false,
        preferH3: false,
        useHosts: true,
        useSystemHosts: true,
        fakeip: "198.18.0.1/16",
        fakeip6: "",
        fakeFilter: "*.lan\nlocalhost.ptlogin2.qq.com",
        fakeFilterMode: "blacklist",
        fakeIpTtl: "",
        cacheAlgorithm: "lru",
        nameservers: "https://1.1.1.1/dns-query",
        defaultNameservers: "223.5.5.5\n1.1.1.1",
        proxyNameservers: "223.5.5.5",
        directNameservers: "",
        directNameserverFollowPolicy: false,
        fallback: "",
        fallbackGeoip: true,
        fallbackGeoipCode: "CN",
        fallbackGeosite: "",
        fallbackIpcidr: "",
        fallbackDomain: "",
        respectRules: false,
        policies: [],
        proxyPolicies: [],
        hosts: "",
      },
      inbound: {
        mixed: true,
        listen: "127.0.0.1",
        port: 7890,
        httpPort: "",
        socksPort: "",
        redirPort: "",
        tproxyPort: "",
        allowLan: false,
        inboundTfo: false,
        inboundMptcp: false,
        lanAllowedIps: "",
        lanDisallowedIps: "",
        skipAuthPrefixes: "",
        username: "",
        password: "",
        tun: false,
        stack: "mixed",
        device: "utun",
        mtu: 1500,
        inet4Address: "",
        inet6Address: "",
        autoRoute: true,
        strictRoute: true,
        autoDetectInterface: true,
        autoRedirect: false,
        dnsHijack: "any:53",
        endpointIndependentNat: false,
        gso: false,
        routeAddress: "",
        routeExclude: "",
        udpTimeout: "",
      },
      listeners: [],
      panel: {
        enabled: false,
        listen: "127.0.0.1:9090",
        ui: "ui",
        uiName: "",
        url: "",
        secret: "",
        tlsListen: "",
        unix: "",
        dohServer: "",
        corsOrigins: "",
        corsPrivateNetwork: false,
      },
    };

  if (isSingboxClient(id))
    return {
      ...base,
      version: "1.15",
      ruleDownload: "PROXY",
      ...(isSingboxLx(id) ? { lx: defaultSingboxLx() } : {}),
      general: {
        logDisabled: false,
        logOutput: "",
        logTimestamp: true,
        cacheEnabled: true,
        cachePath: "",
        cacheId: "",
        storeDns: false,
        storeFakeIp: false,
        cacheBufferSize: "",
        cacheFlushInterval: "",
        certStore: "",
        ntpEnabled: false,
        ntpServer: "time.apple.com",
        ntpPort: 123,
        ntpInterval: "30m",
        ntpWriteToSystem: false,
        ntpDetour: "",
        ntpDomainResolver: "",
      },
      route: {
        autoDetectInterface: true,
        findProcess: false,
        overrideAndroidVpn: false,
        defaultDomainResolver: "",
        defaultNetworkStrategy: "",
        defaultInterface: "",
      },
      dns: {
        servers: [
          {
            id: uid(),
            tag: "dns-local",
            type: "udp",
            server: "223.5.5.5",
            port: 53,
            path: "/dns-query",
            detour: "",
            resolver: "",
            inet4: "198.18.0.0/15",
            inet6: "2001:2::/48",
            predefined: "",
            hostsPath: "",
            interfaceName: "",
          },
          {
            id: uid(),
            tag: "dns-remote",
            type: "https",
            server: "1.1.1.1",
            port: 443,
            path: "/dns-query",
            detour: "",
            resolver: "dns-local",
            inet4: "198.18.0.0/15",
            inet6: "2001:2::/48",
            predefined: "",
            hostsPath: "",
            interfaceName: "",
          },
        ],
        rules: [],
        final: "dns-remote",
        strategy: "prefer_ipv4",
        timeout: "",
        reverse: true,
        cache: true,
        disableExpire: false,
        optimistic: false,
        cacheCapacity: "",
        clientSubnet: "",
      },
      inbounds: [
        newSingboxInbound("mixed", 1),
        { ...newSingboxInbound("tun", 1), enabled: false },
      ],
      panel: {
        enabled: false,
        listen: "127.0.0.1:9090",
        ui: "ui",
        url: "",
        downloadDetour: "",
        defaultMode: "",
        secret: "",
        corsOrigins: "",
        corsPrivateNetwork: false,
        v2rayApiEnabled: false,
        v2rayListen: "127.0.0.1:10085",
        v2rayStatsEnabled: true,
      },
    };

  const mitm = {
    enabled: false,
    hostname: "",
    p12: "",
    passphrase: "",
    skipCertVerify: false,
    h2: false,
  };
  if (id === "loon")
    return {
      ...base,
      general: {
        allowWifiAccess: false,
        wifiHttpPort: 7222,
        wifiSocksPort: 7221,
        allowUdpProxy: true,
        interfaceMode: "",
        sniSniffing: false,
        disconnectOnPolicyChange: false,
        domainRejectMode: "",
        dnsRejectMode: "",
        udpFallbackMode: "",
        disableStun: false,
        enableDnsHijack: false,
        hijackDns: "",
        proxyTestUrl: "http://connectivitycheck.gstatic.com/generate_204",
        internetTestUrl: "http://connectivitycheck.gstatic.com/generate_204",
        testTimeout: 5,
        resourceParser: "",
        ssidTrigger: "",
        geoipUrl: "",
        ipasnUrl: "",
        skipProxy: "",
        bypassTun: "",
        realIp: "",
      },
      dns: {
        ipMode: "v4-only",
        servers: "223.5.5.5, 1.1.1.1",
        doh: "https://1.1.1.1/dns-query",
        doq: "",
        hosts: "",
      },
      inbound: {},
      panel: {},
      mitm,
    };
  if (id === "quantumultx")
    return {
      ...base,
      general: {
        serverCheckUrl: "https://www.gstatic.com/generate_204",
        serverCheckTimeout: "",
        networkCheckUrl: "",
        geoLocationChecker: "",
        resourceParserUrl: "",
        profileImgUrl: "",
        serverCheckUserAgent: "",
        dohUserAgent: "",
        dnsRejectDomainBehavior: "loopback",
        udpPolicyNotSupportedBehavior: "",
        fallbackUdpPolicy: "",
        icmpAutoReply: false,
        runningModeTrigger: "",
        dnsExclusionList: "",
        excludedRoutes: "",
        udpWhitelist: "",
        udpDropList: "",
        ssidSuspendedList: "",
        enhancedCompatibilitySsidList: "",
      },
      dns: {
        servers: "223.5.5.5\n1.1.1.1",
        doh: "https://1.1.1.1/dns-query",
        doq: "",
        noSystem: false,
        noIpv6: true,
        preferDoh3: false,
        circumventIpv4: "",
        circumventIpv6: "",
        policies: "",
      },
      inbound: {},
      panel: {},
      mitm,
    };
  return {
    ...base,
    excludeSubscriptionNodes: true,
    general: {
      preferIpv6: false,
      bypassSystem: true,
      icmpAutoReply: true,
      alwaysRejectUrlRewrite: false,
      useLocalHostItemForProxy: false,
      proxyTestUrl: "",
      internetTestUrl: "",
      testTimeout: "",
      resourceTimeout: "",
      autoUpdate: false,
      updateUrl: "",
      skipProxy: "",
      bypassTun: "",
      tunExcludedRoutes: "",
      tunIncludedRoutes: "",
      alwaysRealIp: "",
      hijackDns: "",
      dnsHijack: "",
      privateIpAnswer: "",
      blockQuic: "",
      udpPolicyNotSupportedBehaviour: "",
    },
    dns: {
      servers: "223.5.5.5, 1.1.1.1",
      fallback: "",
      dnsFallbackSystem: false,
      dnsDirectSystem: false,
      dnsDirectFallbackProxy: false,
      hosts: "",
    },
    inbound: {},
    panel: {},
    mitm,
  };
}

const SINGBOX_ANCHOR_ACTION_KEYS = {
  sniff: new Set(["action", "sniffer", "timeout"]),
  "hijack-dns": new Set(["action"]),
  resolve: new Set(["action", "server", "strategy"]),
  reject: new Set(["action", "method", "no_drop"]),
  bypass: new Set(["action", "outbound"]),
  "route-options": new Set([
    "action",
    "override_address",
    "override_port",
    "network_strategy",
    "fallback_delay",
    "udp_timeout",
  ]),
};
const SINGBOX_ANCHOR_MATCH_KEYS = new Set([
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
]);

function singboxAnchorToRule(rule) {
  if (!rule || typeof rule !== "object" || Array.isArray(rule)) return null;
  const action = typeof rule.action === "string" ? rule.action.trim() : "";
  const allowedActionKeys = action ? SINGBOX_ANCHOR_ACTION_KEYS[action] : null;
  if (allowedActionKeys && rule.type !== "logical") {
    const nonActionKeys = Object.keys(rule).filter(
      (k) => rule[k] !== undefined && !allowedActionKeys.has(k),
    );
    const listJoin = (v) =>
      Array.isArray(v) ? v.map(String).join("\n") : v == null ? "" : String(v);
    const actionFields = {
      action,
      policy:
        action === "reject"
          ? "REJECT"
          : rule.outbound
            ? String(rule.outbound).trim()
            : "",
      ...(rule.method ? { rejectMethod: String(rule.method) } : {}),
      ...(rule.no_drop ? { noDrop: true } : {}),
      ...(rule.sniffer !== undefined ? { sniffer: listJoin(rule.sniffer) } : {}),
      ...(rule.timeout ? { actionTimeout: String(rule.timeout) } : {}),
      ...(rule.server ? { resolveServer: String(rule.server) } : {}),
      ...(rule.strategy ? { resolveStrategy: String(rule.strategy) } : {}),
      ...(rule.override_address ? { overrideAddress: String(rule.override_address) } : {}),
      ...(rule.override_port !== undefined ? { overridePort: Number(rule.override_port) || "" } : {}),
      ...(rule.network_strategy ? { networkStrategy: String(rule.network_strategy) } : {}),
      ...(rule.fallback_delay ? { fallbackDelay: String(rule.fallback_delay) } : {}),
      ...(rule.udp_timeout ? { udpTimeout: String(rule.udp_timeout) } : {}),
    };
    if (nonActionKeys.length === 0) {
      return {
        ...newRule(),
        id: uid(),
        name: "",
        type: "all",
        values: "",
        sources: [],
        ...actionFields,
      };
    }
    if (
      nonActionKeys.length === 1 &&
      SINGBOX_ANCHOR_MATCH_KEYS.has(nonActionKeys[0]) &&
      (nonActionKeys[0] !== "clash_mode" || typeof rule.clash_mode === "string")
    ) {
      const key = nonActionKeys[0];
      const vals = listJoin(rule[key]);
      return {
        ...newRule(),
        id: uid(),
        name: vals.split("\n").join(" / "),
        type: key,
        values: vals,
        sources: [],
        ...actionFields,
      };
    }
  }
  return {
    ...newRule(),
    id: uid(),
    name: "",
    type: "custom",
    values: JSON.stringify(rule, null, 2),
    sources: [],
    policy: "DIRECT",
  };
}

export function migrateSingboxNativeRouteAnchors(config) {
  if (!config || typeof config !== "object") return config;
  const anchors = config.nativeRouteAnchors;
  delete config.nativeRouteAnchors;
  if (!Array.isArray(anchors) || !anchors.length) return config;
  const existingRules = Array.isArray(config.rules) ? config.rules : [];
  const enabledCount = existingRules.filter((r) => r?.enabled !== false).length;
  const byPos = new Map();
  for (const anchor of anchors) {
    if (!anchor || typeof anchor !== "object" || !anchor.rule) continue;
    const rule = singboxAnchorToRule(anchor.rule);
    if (!rule) continue;
    const pos = Math.min(Math.max(0, Number(anchor.after) || 0), enabledCount);
    const bucket = byPos.get(pos) || [];
    bucket.push(rule);
    byPos.set(pos, bucket);
  }
  const merged = [];
  const pushAt = (pos) => {
    for (const r of byPos.get(pos) || []) merged.push(r);
  };
  let enabledIdx = 0;
  pushAt(0);
  for (const r of existingRules) {
    merged.push(r);
    if (r?.enabled !== false) {
      enabledIdx++;
      pushAt(enabledIdx);
    }
  }
  config.rules = merged;
  return config;
}

export function hydratePresetConfig(raw, mode = "simple", client = "") {
  const config = migrateSingboxNativeRouteAnchors(structuredClone(raw));
  if (isSingboxLx(client)) {
    config.lx = { ...defaultSingboxLx(), ...(config.lx || {}) };
  }
  for (const entries of [
    config.rules,
    config.groups,
    config.balancers,
    config.inbounds,
    config.listeners,
    config.extraInbounds,
    config.dns?.servers,
    config.dns?.rules,
    config.dns?.policies,
    config.dns?.proxyPolicies,
    config.outbound?.finalRules,
    ...Object.values(config.nativeExtensionEntries || {}),
  ]) {
    for (const entry of entries || []) {
      if (entry && typeof entry === "object") entry.id = uid();
    }
  }
  for (const inb of config.extraInbounds || []) {
    if (!inb || typeof inb !== "object") continue;
    for (const sub of [inb.users, inb.peers, inb.fallbacks]) {
      for (const entry of sub || []) {
        if (entry && typeof entry === "object") entry.id = uid();
      }
    }
  }
  if (Object.hasOwn(BUILTIN_TEMPLATE_NAMES, mode)) {
    config.templateId = mode;
    config.templateName = BUILTIN_TEMPLATE_NAMES[mode];
  }
  return config;
}

export function defaultRoutingPreset(client) {
  const config = defaultClient(client);
  const policy = client === "xray" ? "PROXY" : config.groups[0].name;
  config.rules = [
    { ...newRule(), name: "本地网络直连", type: "ip_cidr", values: "10.0.0.0/8\n172.16.0.0/12\n192.168.0.0/16", policy: "DIRECT" },
    { ...newRule(), name: "国内域名直连", type: "domain_suffix", values: "cn", policy: "DIRECT" },
    ...(isSingboxClient(client)
      ? []
      : [{ ...newRule(), name: "中国 IP 直连", type: "geoip", values: "CN", policy: "DIRECT" }]),
  ];
  if (client === "xray") {
    config.dns.fakeDnsEnabled = true;
    config.inbound.sniffDestOverride = "fakedns+others";
    config.inbound.sniffRouteOnly = false;
    config.inbound.dnsInbound = true;
    config.rules.unshift({ ...newRule(), name: "DNS 入站转发", type: "inbound_tag", values: "dns-in", policy: "dns-out" });
  }
  config.final = policy;
  config.templateId = "routing";
  config.templateName = BUILTIN_TEMPLATE_NAMES.routing;
  return config;
}

export function newProject() {
  return {
    schemaVersion: 1,
    name: "SubGraft",
    client: "clash",
    uiOrder: {
      xray: {
        inboundEntries: ["socks", "http", "tun", "dns"],
      },
    },
    clients: Object.fromEntries(
      Object.keys(CLIENTS).map((id) => [id, defaultClient(id)]),
    ),
    subscriptions: [],
    backend: "",
    publicationScope: uid(),
    customTemplates: [],
    updatedAt: new Date().toISOString(),
  };
}

export function applyTemplate(project, id, presetConfig = null) {
  const key = project.client,
    old = project.clients[key];
  const custom = project.customTemplates.find(
    (t) => t.id === id && t.client === key,
  );
  const t = templatesFor(key).find((t) => t.id === id);
  if (!custom && !t && id !== "custom") throw Error(tx("找不到模板", "Template not found"));
  const c = custom
    ? clone(custom.config)
    : presetConfig
      ? hydratePresetConfig(presetConfig, id, key)
      : id === "routing"
        ? defaultRoutingPreset(key)
        : defaultClient(key);
  c.nodes = old.nodes;
  c.nodeWarnings = old.nodeWarnings;
  if (supportsRemoteSubscriptions(key)) {
    if (old?.inlineNodes === true) c.inlineNodes = true;
    if (old?.remoteProviders && Object.keys(old.remoteProviders).length) {
      c.remoteProviders = clone(old.remoteProviders);
    }
  }
  if (supportsOptionalSubscriptionNodes(key) && typeof old?.excludeSubscriptionNodes === "boolean") {
    c.excludeSubscriptionNodes = old.excludeSubscriptionNodes;
  }
  c.templateId = id;
  c.templateName = custom?.name || t?.name || "自定义配置";
  project.clients[key] = c;
  return c;
}
