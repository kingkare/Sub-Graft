const objectSections = {
  clash: {
    dns: "dns hosts",
    rules: "rules rule-providers sub-rules",
    groups: "proxy-groups proxy-providers proxies",
    inbounds: "mixed-port port socks-port redir-port tproxy-port allow-lan bind-address authentication skip-auth-prefixes lan-allowed-ips lan-disallowed-ips inbound-tfo inbound-mptcp tun listeners tunnels ss-config vmess-config tuic-server",
    panel: "external-controller external-controller-tls external-controller-unix external-controller-pipe external-controller-routing-mark external-controller-cors external-doh-server external-ui external-ui-name external-ui-url secret tls",
  },
  singbox: {
    dns: "dns",
    rules: "route",
    groups: "outbounds endpoints",
    inbounds: "inbounds",
    panel: "experimental",
  },
  "singbox-lx": {
    dns: "dns",
    rules: "route",
    groups: "outbounds endpoints",
    inbounds: "inbounds",
    panel: "experimental",
  },
  xray: {
    dns: "dns fakedns",
    rules: "routing",
    groups: "outbounds routing",
    inbounds: "inbounds",
    panel: "api metrics stats policy",
  },
};

const generalSections = {
  clash: [
    "mode", "unified-delay", "log-level", "ipv6", "interface-name", "routing-mark",
    "geo-auto-update", "geo-update-interval", "geodata-mode", "geodata-loader", "geosite-matcher",
    "tcp-concurrent", "find-process-mode", "global-client-fingerprint", "global-ua", "etag-support",
    "keep-alive-idle", "keep-alive-interval", "disable-keep-alive", "iptables", "experimental",
    "geox-url", "clash-for-android", "profile", "ntp", "sniffer",
  ],
  singbox: [
    "$schema", "log", "ntp", "certificate", "certificate_providers",
    "http_clients", "network_namespaces", "services", "experimental",
  ],
  "singbox-lx": [
    "$schema", "log", "ntp", "certificate", "certificate_providers",
    "http_clients", "network_namespaces", "services", "experimental", "lx",
  ],
  xray: ["log", "policy", "observatory", "burstObservatory", "geodata", "version", "env"],
  loon: ["General"],
  quantumultx: ["general"],
  shadowrocket: ["General"],
};

export const sharedSectionSubkeys = {
  singbox: {
    experimental: {
      general: ["cache_file"],
      panel: ["clash_api", "v2ray_api", "debug"],
    },
  },
  "singbox-lx": {
    experimental: {
      general: ["cache_file"],
      panel: ["clash_api", "v2ray_api", "debug"],
    },
  },
  xray: {
    policy: {
      general: ["levels"],
      panel: ["system"],
    },
    routing: {
      groups: ["balancers"],
      rules: ["domainStrategy", "script", "rules"],
    },
  },
};

const iniSections = {
  loon: {
    dns: ["General", "Host"],
    rules: ["Rule", "Remote Rule"],
    groups: ["Proxy", "Proxy Group", "Remote Proxy", "Remote Filter"],
    mitm: ["MitM", "Rewrite", "Remote Rewrite", "Script", "Remote Script", "Plugin"],
  },
  quantumultx: {
    dns: ["dns"],
    rules: ["filter_local", "filter_remote"],
    groups: ["policy", "server_local", "server_remote"],
    mitm: ["mitm", "rewrite_local", "rewrite_remote", "task_local", "http_backend"],
  },
  shadowrocket: {
    dns: ["General", "Host"],
    rules: ["Rule", "Remote Rule"],
    groups: ["Proxy", "Proxy Group", "Remote Proxy"],
    mitm: ["MITM", "URL Rewrite", "Header Rewrite", "Body Rewrite", "Script", "Plugin"],
  },
};

const NON_GENERAL_SECTIONS = ["dns", "rules", "groups", "inbounds", "panel", "mitm"];

const objectSectionArrays = Object.fromEntries(
  Object.entries(objectSections).map(([client, sections]) => [
    client,
    Object.fromEntries(
      Object.entries(sections).map(([sec, keys]) => [sec, Object.freeze(keys.split(" "))]),
    ),
  ]),
);

const sectionKeySets = {};
const nonGeneralKeySets = {};
for (const client of Object.keys(generalSections)) {
  const isObj = Object.hasOwn(objectSections, client);
  const norm = (value) => (isObj ? value : value.toLowerCase());
  const bySec = {
    general: new Set((generalSections[client] || []).map(norm)),
  };
  const nonGeneral = new Set();
  for (const sec of NON_GENERAL_SECTIONS) {
    const keys = objectSectionArrays[client]?.[sec] ?? iniSections[client]?.[sec] ?? [];
    bySec[sec] = new Set(keys.map(norm));
    for (const k of keys) nonGeneral.add(norm(k));
  }
  sectionKeySets[client] = bySec;
  nonGeneralKeySets[client] = nonGeneral;
}

export function isObjectConfig(client) {
  return Object.hasOwn(objectSections, client);
}

export function configSectionKeys(client, section) {
  if (section === "general") return generalSections[client] ?? [];
  return objectSectionArrays[client]?.[section] ?? iniSections[client]?.[section] ?? [];
}

export function configSectionHasKey(client, section, key) {
  const name = isObjectConfig(client) ? key : key.toLowerCase();
  if (sectionKeySets[client]?.[section]?.has(name)) return true;
  return section === "general" && !nonGeneralKeySets[client]?.has(name);
}

// Split native fragments by their section headers; a URL in a local rewrite
// or script is not by itself a remote configuration.
const REMOTE_FRAGMENT_SECTIONS = {
  mitm: /^(?:rewrite[_ -]remote|remote[_ -]rewrite|remote[_ -]script|script[_ -]remote|modules?|plugins?|remote[_ -](?:modules?|plugins?)|(?:module|plugin)[_ -]remote)$/i,
  groups:
    /^(?:server[_ -]remote|proxy[_ -]remote|remote[_ -](?:server|proxy|filter)|proxy[_ -]providers?)$/i,
  rules: /^(?:filter[_ -]remote|remote[_ -]rule|rule[_ -]remote)$/i,
};

export function isRemoteFragment(item, key) {
  if (item?.remote) return true;
  const text = String(item?.values ?? "");
  if (
    key === "groups" &&
    /^(?:proxy-providers|["']proxy-providers["']):/m.test(text)
  )
    return true;
  return [...text.matchAll(/^\s*\[([^\]\r\n]+)\]\s*$/gm)].some(([, section]) =>
    REMOTE_FRAGMENT_SECTIONS[key]?.test(section.trim()),
  );
}
