import singbox from "./sing-box.json" with { type: "json" };

const baseDefs = singbox.$defs || {};
const dialerProps = baseDefs.DialerOptions?.properties || {};
const durationRef = { $ref: "#/$defs/Duration" };
const intOrRange = { anyOf: [{ type: "integer" }, { type: "string" }] };
const strList = { type: "array", items: { type: "string" } };

const LX_SNIFF_PROTOCOLS = [
  "tls", "http", "quic", "dns", "stun", "bittorrent", "dtls", "ssh", "rdp", "ntp",
  "wireguard", "openvpn", "ike", "tailscale", "sip",
];

const detourTypeMap = {
  type: "object",
  additionalProperties: { type: "string", enum: ["never", "clean", "suspect"] },
};

const lxDefs = {
  LXOptions: {
    type: "object",
    additionalProperties: false,
    properties: {
      wg: {
        type: "object",
        additionalProperties: false,
        properties: {
          idle: {
            type: "object",
            additionalProperties: false,
            properties: {
              suspend: durationRef,
              suspend_reachable: durationRef,
              teardown: durationRef,
              lazy_build: { type: "boolean" },
              build_max: { type: "integer" },
              build_overflow: { type: "string", enum: ["wait", "build"] },
            },
          },
          buffers: {
            type: "object",
            additionalProperties: false,
            properties: {
              read_datagram_count: { type: "integer" },
              send_by_mtu: { type: "boolean" },
            },
          },
          connected_socket: { type: "boolean" },
        },
      },
      masque: {
        type: "object",
        additionalProperties: false,
        properties: {
          idle_timeout: durationRef,
        },
      },
      trusttunnel: {
        type: "object",
        additionalProperties: false,
        properties: {
          idle_timeout: durationRef,
        },
      },
      detour: {
        oneOf: [
          {
            type: "object",
            additionalProperties: false,
            properties: {
              mtu_align: { type: "string", enum: ["clamp", "fill", "off"] },
              strip: {
                oneOf: [
                  {
                    type: "object",
                    additionalProperties: false,
                    properties: {
                      filters: {
                        type: "object",
                        additionalProperties: false,
                        properties: {
                          tls: {
                            type: "object",
                            additionalProperties: false,
                            properties: {
                              fragment: { type: "boolean" },
                              spoof: { type: "boolean" },
                              kernel: { type: "boolean" },
                              engine: { type: "boolean" },
                            },
                          },
                        },
                      },
                    },
                  },
                  { type: "boolean" },
                ],
              },
              except_outbounds: strList,
            },
          },
          { type: "boolean" },
        ],
      },
      sniff_guard: {
        type: "object",
        additionalProperties: false,
        properties: {
          override: { type: "boolean" },
          nodes: {
            type: "object",
            additionalProperties: false,
            properties: {
              sni_mismatch: { type: "boolean" },
              outbound_type: { oneOf: [{ type: "boolean", const: false }, strList] },
            },
          },
          detour_type: detourTypeMap,
          tls: {
            type: "object",
            additionalProperties: false,
            properties: {
              method: { type: "string", enum: ["off", "record_fragment", "fragment", "delay"] },
              delay: durationRef,
              persist: { type: "boolean" },
              detour_type: detourTypeMap,
            },
          },
          quic: {
            type: "object",
            additionalProperties: false,
            properties: {
              method: { type: "string", enum: ["off", "decoy_first_byte", "delay"] },
              delay: durationRef,
              persist: { type: "boolean" },
              detour_type: detourTypeMap,
            },
          },
        },
      },
    },
  },
  LXURLTestBalancer: {
    type: "object",
    additionalProperties: false,
    properties: {
      pool: { type: "integer" },
      pool_tolerance: { type: "integer" },
      sticky_hash: {
        type: "array",
        items: {
          type: "string",
          enum: ["process", "domain", "source_ip", "dest_ip", "dest_port", "none"],
        },
      },
    },
  },
  LXImpairLinkParams: {
    type: "object",
    additionalProperties: false,
    properties: {
      profile: { type: "string" },
      rate: { type: "string" },
      queue: { type: "string" },
      delay: durationRef,
      jitter: durationRef,
      loss: { anyOf: [{ type: "string" }, { type: "number" }] },
      loss_burst: { type: "number" },
      outage: { type: "boolean" },
      reset: { type: "boolean" },
    },
  },
};

const xhttpTransport = {
  type: "object",
  additionalProperties: false,
  required: ["type"],
  properties: {
    type: { const: "xhttp" },
    mode: { type: "string", enum: ["auto", "packet-up", "stream-up", "stream-one"] },
    host: { type: "string" },
    path: { type: "string" },
    headers: { type: "object", additionalProperties: { type: "string" } },
    x_padding_bytes: intOrRange,
    no_grpc_header: { type: "boolean" },
    session_placement: { type: "string", enum: ["path", "query", "header", "cookie"] },
    session_key: { type: "string" },
    seq_placement: { type: "string", enum: ["path", "query", "header", "cookie"] },
    seq_key: { type: "string" },
    session_table: { type: "string" },
    session_length: intOrRange,
    uplink_data_placement: { type: "string", enum: ["auto", "body", "header", "cookie"] },
    uplink_data_key: { type: "string" },
    uplink_chunk_size: intOrRange,
    uplink_http_method: { type: "string", enum: ["POST", "GET", "PUT"] },
    x_padding_obfs_mode: { type: "boolean" },
    x_padding_placement: { type: "string", enum: ["queryInHeader", "cookie", "header", "query"] },
    x_padding_key: { type: "string" },
    x_padding_header: { type: "string" },
    x_padding_method: { type: "string", enum: ["repeat-x", "tokenish"] },
    sc_max_each_post_bytes: intOrRange,
    sc_min_posts_interval_ms: intOrRange,
  },
};

const awgProps = {
  jc: { type: "integer" },
  jmin: { type: "integer" },
  jmax: { type: "integer" },
  s1: { type: "integer" },
  s2: { type: "integer" },
  s3: { type: "integer" },
  s4: { type: "integer" },
  h1: intOrRange,
  h2: intOrRange,
  h3: intOrRange,
  h4: intOrRange,
  i1: { type: "string" },
  i2: { type: "string" },
  i3: { type: "string" },
  i4: { type: "string" },
  i5: { type: "string" },
  id: { type: "string" },
  ip: { type: "string", enum: ["quic", "dns", "stun", "sip"] },
  ib: { type: "string", enum: ["chrome", "firefox", "curl"] },
  header_protection_key: { type: "string" },
  content_padding_addition: intOrRange,
  rekey_after_time: intOrRange,
  rekey_timeout: intOrRange,
  reject_after_time: intOrRange,
  keepalive_timeout: intOrRange,
  max_handshake_attempts: intOrRange,
  random_trailers: { type: "boolean" },
  disable_cookies: { type: "boolean" },
};

const lxExtraOutbounds = [
  {
    type: "object",
    required: ["type"],
    additionalProperties: false,
    properties: {
      type: { const: "chain" },
      tag: { type: "string" },
      outbounds: strList,
      interrupt_exist_connections: { type: "boolean" },
      rewrite: { type: "object" },
    },
  },
  {
    type: "object",
    required: ["type"],
    additionalProperties: false,
    properties: {
      type: { const: "masque" },
      tag: { type: "string" },
      ...dialerProps,
      server: { type: "string" },
      server_port: { type: "integer" },
      profile: { type: "string", enum: ["cloudflare", "standard"] },
      vhttp: { type: "string", enum: ["auto", "h3", "h2"] },
      uri: { type: "string" },
      private_key: { type: "string" },
      public_key: { type: "string" },
      ip: { type: "string" },
      ipv6: { type: "string" },
      mtu: { type: "integer" },
      idle_timeout: durationRef,
      keep_alive_period: durationRef,
      network_list: { type: "array", items: { type: "string", enum: ["tcp", "udp"] } },
      tls: { $ref: "#/$defs/OutboundTLSOptions" },
    },
  },
  {
    type: "object",
    required: ["type"],
    additionalProperties: false,
    properties: {
      type: { const: "trusttunnel" },
      tag: { type: "string" },
      ...dialerProps,
      server: { type: "string" },
      server_port: { type: "integer" },
      username: { type: "string" },
      password: { type: "string" },
      network: { type: "string", enum: ["tcp", "udp"] },
      quic: { type: "boolean" },
      quic_congestion_control: { type: "string", enum: ["bbr", "cubic", "reno"] },
      health_check: { type: "boolean" },
      idle_timeout: durationRef,
      tls: { $ref: "#/$defs/OutboundTLSOptions" },
    },
  },
  {
    type: "object",
    required: ["type"],
    additionalProperties: false,
    properties: {
      type: { const: "impair" },
      tag: { type: "string" },
      ...dialerProps,
      link_params: { $ref: "#/$defs/LXImpairLinkParams" },
      sublinks: { type: "array", items: { type: "object" } },
      schedule: { type: "array", items: { type: "object" } },
      schedule_repeat: durationRef,
      seed: { type: "integer" },
      start: { type: "string", enum: ["process", "first_use"] },
    },
  },
];

const lxTrusttunnelInbound = {
  type: "object",
  required: ["type"],
  additionalProperties: false,
  properties: {
    type: { const: "trusttunnel" },
    tag: { type: "string" },
    listen: { type: "string" },
    listen_port: { type: "integer" },
    tcp_fast_open: { type: "boolean" },
    tcp_multi_path: { type: "boolean" },
    udp_fragment: { type: "boolean" },
    network: { type: "string", enum: ["tcp", "udp"] },
    quic_congestion_control: { type: "string", enum: ["bbr", "cubic", "reno"] },
    users: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          username: { type: "string" },
          password: { type: "string" },
        },
      },
    },
    tls: { $ref: "#/$defs/InboundTLSOptions" },
  },
};

const lxDnsGroupServer = {
  type: "object",
  required: ["type"],
  additionalProperties: false,
  properties: {
    type: { const: "group" },
    tag: { type: "string" },
    servers: strList,
    mode: { type: "string", enum: ["stable", "fastest", "parallel"] },
    error_ttl: durationRef,
    win_ttl: durationRef,
    hosts: strList,
  },
};

const extendedOutbounds = (baseDefs.Outbound?.oneOf || []).map((item) => {
  const kind = item?.properties?.type?.const;
  if (kind === "urltest") {
    return {
      ...item,
      properties: {
        ...item.properties,
        mode: { type: "string", enum: ["fastest", "balancer", "failover"] },
        tolerance: { oneOf: [{ type: "integer" }, { type: "boolean", const: false }] },
        balancer: { $ref: "#/$defs/LXURLTestBalancer" },
      },
    };
  }
  if (kind === "vless") {
    return {
      ...item,
      properties: {
        ...item.properties,
        encryption: { type: "string" },
      },
    };
  }
  return item;
});

const extendedEndpoints = (baseDefs.Endpoint?.oneOf || []).map((item) => {
  if (item?.properties?.type?.const === "wireguard") {
    return {
      ...item,
      properties: {
        ...item.properties,
        ...awgProps,
      },
    };
  }
  return item;
});

const baseUTLS = baseDefs.OutboundUTLSOptions || {};
const baseUTLSFp = baseUTLS.properties?.fingerprint?.enum || [];

const singboxLx = {
  ...singbox,
  properties: {
    ...singbox.properties,
    lx: { $ref: "#/$defs/LXOptions" },
  },
  $defs: {
    ...baseDefs,
    ...lxDefs,
    SnifferProtocolOrList: {
      anyOf: [
        { type: "string", enum: LX_SNIFF_PROTOCOLS },
        { type: "array", items: { type: "string", enum: LX_SNIFF_PROTOCOLS } },
      ],
    },
    OutboundRealityOptions: {
      ...baseDefs.OutboundRealityOptions,
      properties: {
        ...(baseDefs.OutboundRealityOptions?.properties || {}),
        key_share: { type: "string", enum: ["", "hybrid", "classical"] },
      },
    },
    OutboundUTLSOptions: {
      ...baseUTLS,
      properties: {
        ...(baseUTLS.properties || {}),
        fingerprint: {
          type: "string",
          enum: baseUTLSFp.includes("chrome_155") ? baseUTLSFp : ["chrome_155", ...baseUTLSFp],
        },
      },
    },
    V2RayTransport: {
      ...baseDefs.V2RayTransport,
      oneOf: [...(baseDefs.V2RayTransport?.oneOf || []), xhttpTransport],
    },
    WireGuardPeer: {
      ...baseDefs.WireGuardPeer,
      properties: {
        ...(baseDefs.WireGuardPeer?.properties || {}),
        persistent_keepalive_interval: intOrRange,
      },
    },
    Outbound: {
      ...baseDefs.Outbound,
      oneOf: [...extendedOutbounds, ...lxExtraOutbounds],
    },
    Endpoint: {
      ...baseDefs.Endpoint,
      oneOf: extendedEndpoints,
    },
    Inbound: {
      ...baseDefs.Inbound,
      oneOf: [...(baseDefs.Inbound?.oneOf || []), lxTrusttunnelInbound],
    },
    DNSServer: {
      ...baseDefs.DNSServer,
      oneOf: [...(baseDefs.DNSServer?.oneOf || []), lxDnsGroupServer],
    },
  },
};

export default singboxLx;
