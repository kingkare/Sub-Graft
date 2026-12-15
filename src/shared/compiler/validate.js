import YAML from "yaml";
import { getLocale, tx } from "../i18n.js";
import {
  CLIENTS,
  XRAY_SERVER_INBOUND_PROTOCOLS,
  SINGBOX_DNS_ACTIONS,
  SINGBOX_GROUP_TYPES,
  SINGBOX_ROUTE_ACTIONS,
  excludesSubscriptionNodes,
  isSingboxClient,
  isSingboxLx,
  lines,
  splitLines,
  compatible,
  inferBehavior,
  ruleTypesFor,
  singboxRuleAction,
  supportsRemoteSubscriptions,
} from "../model.js";
import { isRestrictedHost } from "../ip-policy.js";
import { isObjectConfig } from "../section-meta.js";
import { XRAY_NON_PROXY_PROTOCOLS } from "../xray.js";
import {
  SINGBOX_REMOVED_OUTBOUND_TYPES,
  SINGBOX_SERVERLESS_DNS_TYPES,
  assertClashProxyDns,
  singboxDnsSupportsDialer,
  compileNodeRegex,
  customRules,
  groupIncludedSubscriptions,
  groupSources,
  members,
  normalizeSingboxPortRange,
  optInt,
  parseJsonc,
  ruleMap,
  sectionError,
  singboxDomainResolverTag,
  sources,
  unique,
  validateConf,
  validateConfigSection,
  validateConfigText,
  validateRuleSourceUrl,
} from "./shared.js";

const SINGBOX_VALID_ACTIONS = new Set(SINGBOX_ROUTE_ACTIONS.map(([a]) => a));
const SINGBOX_VALID_DNS_ACTIONS = new Set([
  ...SINGBOX_DNS_ACTIONS.map(([a]) => a),
  "evaluate",
  "respond",
]);

function isValidPort(val) {
  const p = +val;
  return Number.isInteger(p) && p >= 1 && p <= 65535;
}

function isValidPortSpec(val, { allowColonAndOpenEnded = false } = {}) {
  const s = String(val || "").trim();
  if (/^\d+$/.test(s)) return isValidPort(s);
  const closed = allowColonAndOpenEnded
    ? /^(\d+)\s*[:\-]\s*(\d+)$/.exec(s)
    : /^(\d+)-(\d+)$/.exec(s);
  if (closed) {
    const a = Number(closed[1]);
    const b = Number(closed[2]);
    return isValidPort(a) && isValidPort(b) && a <= b;
  }
  if (allowColonAndOpenEnded) {
    const openStart = /^(\d+)\s*:$/.exec(s);
    if (openStart) return isValidPort(openStart[1]);
    const openEnd = /^:\s*(\d+)$/.exec(s);
    if (openEnd) return isValidPort(openEnd[1]);
  }
  return false;
}

function collectGroupTags(c, client, addError, locale = getLocale()) {
  const groupTags = [];
  for (const g of c.groups) {
    if (isSingboxClient(client) && g.type === "custom") {
      try {
        const parsed = parseJsonc(String(g.values || "").trim(), locale);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          addError("groups", tx("自定义出站须为 JSON 对象", "Custom outbound must be a JSON object", locale));
        } else {
          if (SINGBOX_REMOVED_OUTBOUND_TYPES.has(parsed.type)) {
            addError(
              "groups",
              tx(
                `sing-box 1.13+ 已移除 ${parsed.type} 出站类型，请改用路由规则 action（如 action: "reject"）`,
                `sing-box 1.13+ removed the "${parsed.type}" outbound type; use a route rule action instead (such as action: "reject")`,
                locale,
              ),
            );
          }
          const tag = String(parsed.tag || g.name || "").trim();
          if (tag) groupTags.push(tag);
          else addError("groups", tx("自定义出站缺少 tag", "Custom outbound is missing a tag", locale));
        }
      } catch (err) {
        addError(
          "groups",
          tx("自定义出站 JSON 无效：" + err.message, "Invalid custom outbound JSON: " + err.message, locale),
        );
      }
      continue;
    }
    groupTags.push(String(g.name || ""));
  }
  return groupTags;
}

function isValidXrayPortSpec(value) {
  if (isValidPort(value)) return true;
  const s = String(value ?? "").trim();
  if (!s) return false;
  return s.split(",").every((part) => {
    const seg = part.trim();
    const m = /^(\d+)(?:-(\d+))?$/.exec(seg);
    if (!m) return false;
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    return a >= 1 && a <= 65535 && b >= a && b <= 65535;
  });
}

function validateXray(c, balancerTags, addError, addWarning, locale = getLocale()) {
  for (const node of c.nodes || []) {
    const tag = String(node?.tag || "").trim();
    const proto = String(node?.protocol || "").trim();
    if (!tag) {
      addError("groups", tx("Xray 代理出站标签不能为空", "Xray proxy outbound tag cannot be empty", locale));
    } else if (["DIRECT", "REJECT", "dns-out"].includes(tag)) {
      addError(
        "groups",
        tx("DIRECT / REJECT / dns-out 是保留出站标签", "DIRECT, REJECT, and dns-out are reserved outbound tags", locale),
      );
    }
    if (!proto || XRAY_NON_PROXY_PROTOCOLS.has(proto)) {
      addError(
        "groups",
        tx(
          "Xray 代理出站必须指定有效的代理协议",
          "Xray proxy outbounds must specify a valid proxy protocol",
          locale,
        ),
      );
    }
  }
  if (
    balancerTags.some((x) => !x) ||
    new Set(balancerTags).size !== balancerTags.length
  )
    addError(
      "groups",
      tx("负载均衡器标签不能为空或重复", "Balancer tags cannot be empty or duplicated", locale),
    );
  for (const b of c.balancers || []) {
    const label = tx("负载均衡器 " + (b.tag || "未命名"), 'Balancer "' + (b.tag || "Unnamed") + '"', locale);
    if (!lines(b.selector).length && !groupIncludedSubscriptions(b).length)
      addError(
        "groups",
        tx(
          label + " 缺少节点来源或出站前缀",
          label + " is missing node sources or outbound selector prefixes",
          locale,
        ),
      );
    validateNodeFilters(b, label, addError, locale);
    if (b.strategy === "leastPing" && !c.general?.observatoryEnabled) {
      addWarning(
        "groups",
        tx(
          label + " 使用 leastPing 策略，请在常规设置中启用连接观测（observatory）",
          label + " uses leastPing strategy; enable observatory in General settings",
          locale,
        ),
      );
    } else if (
      b.strategy === "leastLoad" &&
      (!c.general?.observatoryEnabled || c.general?.observatoryMode !== "burstObservatory")
    ) {
      addWarning(
        "groups",
        tx(
          label + " 使用 leastLoad 策略，请在常规设置中启用突发观测（burstObservatory）",
          label + " uses leastLoad strategy; enable burstObservatory mode in General settings",
          locale,
        ),
      );
    }
  }

  if (c.inbound?.socks && !isValidPort(c.inbound.socksPort))
    addError("inbounds", tx("SOCKS 端口必须是 1–65535", "SOCKS port must be between 1 and 65535", locale));
  if (
    c.inbound?.socks &&
    c.inbound.socksAuth === "password" &&
    !String(c.inbound.socksUsername || "").trim()
  )
    addError(
      "inbounds",
      tx("SOCKS 密码认证需要填写用户名", "SOCKS password authentication requires a username", locale),
    );
  if (c.inbound?.http && !isValidPort(c.inbound.httpPort))
    addError("inbounds", tx("HTTP 端口必须是 1–65535", "HTTP port must be between 1 and 65535", locale));
  if (c.inbound?.dnsInbound && !isValidPort(c.inbound.dnsPort))
    addError("inbounds", tx("DNS 入站端口必须是 1–65535", "DNS inbound port must be between 1 and 65535", locale));

  const xrayInTags = [];
  if (c.inbound?.socks)
    xrayInTags.push(String(c.inbound.socksTag || "socks-in").trim());
  if (c.inbound?.http)
    xrayInTags.push(String(c.inbound.httpTag || "http-in").trim());
  if (c.inbound?.tun)
    xrayInTags.push(String(c.inbound.tunTag || "tun-in").trim());
  if (c.inbound?.dnsInbound)
    xrayInTags.push(String(c.inbound.dnsTag || "dns-in").trim());
  for (const item of c.extraInbounds || []) {
    if (item.type === "custom") {
      try {
        const parsed = parseJsonc(String(item.values || "").trim(), locale);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
          addError("inbounds", tx("自定义入站须为 JSON 对象", "Custom inbound must be a JSON object", locale));
        else if (parsed.tag) xrayInTags.push(String(parsed.tag).trim());
      } catch (err) {
        addError(
          "inbounds",
          tx("自定义入站 JSON 无效：" + err.message, "Invalid custom inbound JSON: " + err.message, locale),
        );
      }
      continue;
    }
    const tag = String(item.tag || "").trim();
    if (!tag) addError("inbounds", tx("Xray 入站标签不能为空", "Xray inbound tag cannot be empty", locale));
    else xrayInTags.push(tag);
    const portOk = XRAY_SERVER_INBOUND_PROTOCOLS.has(item.type)
      ? isValidXrayPortSpec(item.port)
      : isValidPort(item.port);
    if (!portOk)
      addError(
        "inbounds",
        tx(
          "入站 " + (tag || item.type) + " 端口必须是 1–65535",
          'Inbound "' + (tag || item.type) + '" port must be between 1 and 65535',
          locale,
        ),
      );
    if (
      item.type === "socks" &&
      item.auth === "password" &&
      !String(item.username || "").trim()
    ) {
      addError(
        "inbounds",
        tx(
          "入站 " + (tag || "socks") + " 的密码认证需要填写用户名",
          'Inbound "' + (tag || "socks") + '" password authentication requires a username',
          locale,
        ),
      );
    }
    if (XRAY_SERVER_INBOUND_PROTOCOLS.has(item.type)) {
      const label = tag || item.type;
      const transport = item.type === "hysteria" ? "hysteria" : item.transport || "raw";
      const security = item.security || (item.type === "hysteria" ? "tls" : "none");
      if (security === "reality" && !["raw", "xhttp", "grpc"].includes(transport)) {
        addError(
          "inbounds",
          tx(
            "入站 " + label + " 的 REALITY 仅支持 raw / xhttp / grpc 传输方式",
            'Inbound "' + label + '" REALITY security only supports raw, xhttp, or grpc transport',
            locale,
          ),
        );
      }
      if (security === "reality") {
        if (!String(item.realityTarget || "").trim()) {
          addError("inbounds", tx("入站 " + label + " 缺少 REALITY 目标地址 target", 'Inbound "' + label + '" is missing REALITY target', locale));
        }
        if (!lines(item.realityServerNames).length) {
          addError("inbounds", tx("入站 " + label + " 缺少 REALITY serverNames", 'Inbound "' + label + '" is missing REALITY serverNames', locale));
        }
        if (!String(item.realityPrivateKey || "").trim()) {
          addWarning("inbounds", tx("入站 " + label + " 尚未填写 REALITY 私钥 privateKey（运行 xray x25519 生成）", 'Inbound "' + label + '" has no REALITY privateKey set (generate with xray x25519)', locale));
        }
      }
      if (security === "tls" && (!String(item.tlsCertFile || "").trim() || !String(item.tlsKeyFile || "").trim())) {
        addWarning("inbounds", tx("入站 " + label + " 启用了 TLS，请填写证书与私钥文件路径", 'Inbound "' + label + '" uses TLS; set certificate and key file paths', locale));
      }
      if (item.type === "vless" && item.decryption && String(item.decryption).trim() !== "none" && (item.fallbacks || []).some((f) => String(f?.dest ?? "").trim())) {
        addError("inbounds", tx("入站 " + label + " 不能同时启用 VLESS Encryption（decryption）和 fallbacks", 'Inbound "' + label + '" cannot combine VLESS decryption with fallbacks', locale));
      }
      if (item.type === "vless" || item.type === "vmess") {
        const users = item.users || [];
        if (!users.length || users.every((u) => !String(u?.uuid || "").trim())) {
          addWarning("inbounds", tx("入站 " + label + " 尚未填写用户 UUID（运行 xray uuid 生成）", 'Inbound "' + label + '" has no user UUID set (generate with xray uuid)', locale));
        }
      } else if (item.type === "trojan") {
        const users = item.users || [];
        if (!users.length || users.every((u) => !String(u?.password || "").trim())) {
          addWarning("inbounds", tx("入站 " + label + " 尚未填写用户密码", 'Inbound "' + label + '" has no Trojan password set', locale));
        }
      } else if (item.type === "hysteria") {
        if (security !== "tls") {
          addError(
            "inbounds",
            tx(
              "入站 " + label + " 的 Hysteria2 必须启用 TLS 安全层",
              'Inbound "' + label + '" Hysteria2 requires TLS security',
              locale,
            ),
          );
        }
        const users = item.users || [];
        if (!users.length || users.every((u) => !String(u?.auth || "").trim())) {
          addWarning("inbounds", tx("入站 " + label + " 尚未填写 Hysteria2 认证密码", 'Inbound "' + label + '" has no Hysteria2 auth password set', locale));
        }
        const masqType = String(item.masqueradeType || "").trim();
        if (masqType === "proxy" && !String(item.masqueradeUrl || "").trim()) {
          addError(
            "inbounds",
            tx(
              "入站 " + label + " 的 Hysteria2 反代伪装缺少目标地址 url",
              'Inbound "' + label + '" Hysteria2 proxy masquerade is missing target url',
              locale,
            ),
          );
        } else if (masqType === "file" && !String(item.masqueradeDir || "").trim()) {
          addError(
            "inbounds",
            tx(
              "入站 " + label + " 的 Hysteria2 文件伪装缺少目录路径 dir",
              'Inbound "' + label + '" Hysteria2 file masquerade is missing directory path',
              locale,
            ),
          );
        } else if (masqType === "string" && String(item.masqueradeStatusCode ?? "").trim()) {
          const code = optInt(item.masqueradeStatusCode);
          if (code === undefined || code < 100 || code > 599) {
            addError(
              "inbounds",
              tx(
                "入站 " + label + " 的 Hysteria2 文本伪装状态码须在 100–599 之间",
                'Inbound "' + label + '" Hysteria2 string masquerade statusCode must be between 100 and 599',
                locale,
              ),
            );
          }
        }
        if (
          String(item.quicCongestion || "").trim() === "brutal" &&
          !String(item.quicBrutalUp || "").trim() &&
          !String(item.quicBrutalDown || "").trim()
        ) {
          addWarning(
            "inbounds",
            tx(
              "入站 " + label + " 启用了 Brutal 拥塞控制，建议填写 brutalUp 或 brutalDown 带宽",
              'Inbound "' + label + '" uses Brutal congestion control; set brutalUp or brutalDown bandwidth',
              locale,
            ),
          );
        }
      } else if (item.type === "shadowsocks") {
        const hasUsers = (item.users || []).some((u) => String(u?.password || "").trim());
        if (!String(item.password || "").trim() && !hasUsers) {
          addWarning("inbounds", tx("入站 " + label + " 尚未填写 Shadowsocks 密码 / PSK", 'Inbound "' + label + '" has no Shadowsocks password/PSK set', locale));
        }
      } else if (item.type === "wireguard") {
        if (!String(item.secretKey || "").trim()) {
          addWarning("inbounds", tx("入站 " + label + " 尚未填写 WireGuard 服务端私钥（运行 xray wg 生成）", 'Inbound "' + label + '" has no WireGuard secretKey set (generate with xray wg)', locale));
        }
      }
    }
  }
  if (
    xrayInTags.some((t) => !t) ||
    new Set(xrayInTags).size !== xrayInTags.length
  )
    addError(
      "inbounds",
      tx("Xray 入站标签不能为空或重复", "Xray inbound tags cannot be empty or duplicated", locale),
    );
}

function validateRemoteProviders(c, client, addError, locale = getLocale()) {
  if (!supportsRemoteSubscriptions(client)) return;
  const map = c.remoteProviders;
  if (!map || typeof map !== "object" || Array.isArray(map)) return;
  for (const [subId, opt] of Object.entries(map)) {
    if (!opt || typeof opt !== "object" || opt.enabled === false) continue;
    const label = tx("远程代理 " + subId, "Remote provider \"" + subId + "\"", locale);
    if (client === "clash") {
      for (const pattern of [opt.filter, opt.excludeFilter]) {
        try {
          compileNodeRegex(pattern, locale);
        } catch (err) {
          addError("groups", tx(label + "：" + err.message, label + ": " + err.message, locale));
        }
      }
      if (opt.headers) {
        for (const raw of String(opt.headers).split(/\r?\n/)) {
          const trimmed = raw.trim();
          if (!trimmed) continue;
          if (!/^[^:\r\n]+\s*:/.test(trimmed)) {
            addError(
              "groups",
              tx(
                label + " 请求头格式须为 Key: Value：" + trimmed,
                label + " header must use Key: Value format: " + trimmed,
                locale,
              ),
            );
          }
        }
      }
    } else if (client === "quantumultx" || client === "loon") {
      if (client === "quantumultx" && opt.serverTagRegex) {
        try {
          compileNodeRegex(opt.serverTagRegex, locale);
        } catch (err) {
          addError("groups", tx(label + "：" + err.message, label + ": " + err.message, locale));
        }
      }
      if (opt.extraParams) {
        for (const raw of String(opt.extraParams).split(/\r?\n/)) {
          const trimmed = raw.trim();
          if (!trimmed) continue;
          if (/^\[.*\]$/.test(trimmed) || !/^[^=,\r\n]+\s*=/.test(trimmed)) {
            addError(
              "groups",
              tx(
                label + " 额外参数格式须为 key=value：" + trimmed,
                label + " extra parameter must use key=value format: " + trimmed,
                locale,
              ),
            );
          }
        }
      }
    }
  }
}

function validateNodeFilters(group, label, addError, locale = getLocale()) {
  let valid = true;
  for (const pattern of [group.filter, group.excludeFilter]) {
    try {
      compileNodeRegex(pattern, locale);
    } catch (err) {
      valid = false;
      addError("groups", tx(label + "：" + err.message, label + ": " + err.message, locale));
    }
  }
  return valid;
}

function validateGroups(c, client, mode, { outboundNameSet, nodeNameSet, remoteSubscriptions }, addError, addWarning = () => {}, locale = getLocale()) {
  const isSb = isSingboxClient(client);
  const isLx = isSingboxLx(client);
  const isGroupEntry = (g) =>
    !isSb || SINGBOX_GROUP_TYPES.has(g.type);

  for (const g of c.groups) {
    if (!isGroupEntry(g)) {
      let extraObj = null;
      if (
        isSb &&
        g.type !== "custom" &&
        g.type !== "direct" &&
        g.type !== "chain" &&
        String(g.values || "").trim()
      ) {
        try {
          const parsed = parseJsonc(String(g.values).trim(), locale);
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            addError(
              "groups",
              tx(
                "出站 " + g.name + " 的额外 JSON 须为对象",
                "Extra JSON for outbound \"" + g.name + "\" must be an object",
                locale,
              ),
            );
          } else {
            extraObj = parsed;
          }
        } catch (err) {
          addError(
            "groups",
            tx(
              "出站 " + g.name + " 的额外 JSON 无效：" + err.message,
              "Invalid extra JSON for outbound \"" + g.name + "\": " + err.message,
              locale,
            ),
          );
        }
      }
      if (isLx && g.type === "chain") {
        const label = g.name || "chain";
        const hops = (g.members || []).filter(Boolean);
        if (hops.length < 2) {
          addError(
            "groups",
            tx(
              "代理链 " + label + " 至少需要 2 个出站/策略组作为链路节点",
              'Proxy chain "' + label + '" requires at least 2 outbounds or groups',
              locale,
            ),
          );
        }
        if (new Set(hops).size !== hops.length) {
          addError(
            "groups",
            tx(
              "代理链 " + label + " 不能包含重复的链路成员",
              'Proxy chain "' + label + '" cannot contain duplicate hops',
              locale,
            ),
          );
        }
        for (const hop of hops) {
          if (hop === "REJECT") {
            addError(
              "groups",
              tx(
                "代理链 " + label + " 不能包含 REJECT 成员",
                'Proxy chain "' + label + '" cannot include REJECT',
                locale,
              ),
            );
          } else if (hop === g.name) {
            addError(
              "groups",
              tx(
                "代理链 " + label + " 不能引用自身",
                'Proxy chain "' + label + '" cannot reference itself',
                locale,
              ),
            );
          } else if (!outboundNameSet.has(hop) && !nodeNameSet.has(hop)) {
            addError(
              "groups",
              tx(
                "代理链 " + label + " 的成员不存在：" + hop,
                'Proxy chain "' + label + '" references a missing member: ' + hop,
                locale,
              ),
            );
          }
        }
        if (String(g.rewrite || "").trim()) {
          try {
            const parsedRewrite = parseJsonc(String(g.rewrite).trim(), locale);
            if (!parsedRewrite || typeof parsedRewrite !== "object" || Array.isArray(parsedRewrite)) {
              addError(
                "groups",
                tx(
                  "代理链 " + label + " 的 rewrite 须为 JSON 对象",
                  'Proxy chain "' + label + '" rewrite must be a JSON object',
                  locale,
                ),
              );
            } else if (
              Object.values(parsedRewrite).some(
                (patch) => patch && typeof patch === "object" && "detour" in patch,
              )
            ) {
              addError(
                "groups",
                tx(
                  "代理链 " + label + " 的 rewrite 不能修改 detour 字段",
                  'Proxy chain "' + label + '" rewrite cannot modify detour',
                  locale,
                ),
              );
            }
          } catch (err) {
            addError(
              "groups",
              tx(
                "代理链 " + label + " 的 rewrite JSON 无效：" + err.message,
                'Invalid rewrite JSON for proxy chain "' + label + '": ' + err.message,
                locale,
              ),
            );
          }
        }
        continue;
      }
      if (isLx && g.type === "masque") {
        const label = g.name || "masque";
        const profile = String(g.profile || extraObj?.profile || "cloudflare").trim();
        const ip = String(g.ip || extraObj?.ip || "").trim();
        const ipv6 = String(g.ipv6 || extraObj?.ipv6 || "").trim();
        const uri = String(g.uri || extraObj?.uri || "").trim();
        const mtu = optInt(g.mtu ?? extraObj?.mtu);
        if (!ip && !ipv6) {
          addError(
            "groups",
            tx(
              "MASQUE 出站 " + label + " 至少填写一个隧道地址（ip 或 ipv6）",
              'MASQUE outbound "' + label + '" requires at least one tunnel address (ip or ipv6)',
              locale,
            ),
          );
        }
        if (profile === "standard" && !uri) {
          addError(
            "groups",
            tx(
              "MASQUE 出站 " + label + " 在 standard 模式下必须填写 uri",
              'MASQUE outbound "' + label + '" requires uri when profile is "standard"',
              locale,
            ),
          );
        }
        if (mtu !== undefined && (mtu < 576 || mtu > 16000)) {
          addError(
            "groups",
            tx(
              "MASQUE 出站 " + label + " 的 MTU 须在 576–16000 之间",
              'MASQUE outbound "' + label + '" MTU must be between 576 and 16000',
              locale,
            ),
          );
        }
        if (
          profile === "cloudflare" &&
          (!String(g.privateKey || extraObj?.private_key || "").trim() ||
            !String(g.publicKey || extraObj?.public_key || "").trim())
        ) {
          addWarning(
            "groups",
            tx(
              "MASQUE 出站 " + label + " 尚未填写 WARP private_key 或 public_key",
              'MASQUE outbound "' + label + '" is missing WARP private_key or public_key',
              locale,
            ),
          );
        }
        continue;
      }
      if (isLx && g.type === "trusttunnel") {
        const label = g.name || "trusttunnel";
        if (!String(g.password || extraObj?.password || "").trim()) {
          addError(
            "groups",
            tx(
              "TrustTunnel 出站 " + label + " 必须填写密码",
              'TrustTunnel outbound "' + label + '" requires a password',
              locale,
            ),
          );
        }
        if (g.quic && String(g.tlsUtlsFingerprint || "").trim()) {
          addError(
            "groups",
            tx(
              "TrustTunnel 出站 " + label + " 启用 QUIC（HTTP/3）时不能同时设置 uTLS 指纹",
              'TrustTunnel outbound "' + label + '" cannot combine QUIC (HTTP/3) with uTLS fingerprint',
              locale,
            ),
          );
        }
        continue;
      }
      if (isLx && g.type === "wireguard") {
        const label = g.name || "wireguard";
        const hasI1 = Boolean(String(g.i1 || extraObj?.i1 || "").trim());
        const hasSugar = Boolean(
          String(g.awgId || extraObj?.id || "").trim() ||
            String(g.awgIp || extraObj?.ip || "").trim() ||
            String(g.awgIb || extraObj?.ib || "").trim(),
        );
        if (hasI1 && hasSugar) {
          addError(
            "groups",
            tx(
              "AmneziaWG 端点 " + label + " 不能同时配置自定义 i1 与伪装快捷参数（id / ip / ib）",
              'AmneziaWG endpoint "' + label + '" cannot combine custom i1 with masquerade sugar (id / ip / ib)',
              locale,
            ),
          );
        }
        if (String(g.awgIp || "").trim() === "quic" && !String(g.awgId || "").trim()) {
          addError(
            "groups",
            tx(
              "AmneziaWG 端点 " + label + " 使用 ip=quic 伪装时必须填写伪装域名 id",
              'AmneziaWG endpoint "' + label + '" requires masquerade domain "id" when ip is "quic"',
              locale,
            ),
          );
        }
        if (String(g.headerProtectionKey || extraObj?.header_protection_key || "").trim()) {
          const lowS = ["s1", "s2", "s3", "s4"].filter((k) => {
            const v = optInt(g[k] ?? extraObj?.[k]);
            return v === undefined || v < 12;
          });
          if (lowS.length) {
            addError(
              "groups",
              tx(
                "AmneziaWG 3.x 端点 " + label + " 启用 header_protection_key 时，s1–s4 均须 ≥ 12",
                'AmneziaWG 3.x endpoint "' + label + '" requires s1–s4 >= 12 when header_protection_key is set',
                locale,
              ),
            );
          }
        }
        continue;
      }
      if (isSb && g.type === "hysteria2") {
        const label = g.name || "hysteria2";
        const rawPort = g.serverPort ?? g.server_port ?? g.port;
        if (String(rawPort ?? "").trim() && !isValidPort(rawPort)) {
          addError(
            "groups",
            tx(
              "出站 " + label + " 的端口必须是 1–65535",
              "Outbound \"" + label + "\" server_port must be between 1 and 65535",
              locale,
            ),
          );
        }
        const formPorts = String(g.serverPorts || "")
          .split(/[\r\n,;]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        for (const entry of formPorts) {
          if (!normalizeSingboxPortRange(entry)) {
            addError(
              "groups",
              tx(
                "出站 " + label + " 的跳跃端口格式无效：" + entry + "（应为 50000:51000 或单端口）",
                "Outbound \"" + label + "\" has invalid server_ports entry: " + entry + " (use start:end or a valid port)",
                locale,
              ),
            );
          }
        }
        if (extraObj && extraObj.server_ports !== undefined) {
          if (!Array.isArray(extraObj.server_ports)) {
            addError(
              "groups",
              tx(
                "出站 " + label + " 的 server_ports 须为字符串数组",
                "Outbound \"" + label + "\" server_ports must be an array of strings",
                locale,
              ),
            );
          } else {
            for (const entry of extraObj.server_ports) {
              const s = String(entry ?? "").trim();
              if (!/^\d+:\d+$/.test(s) || !normalizeSingboxPortRange(s)) {
                addError(
                  "groups",
                  tx(
                    "出站 " + label + " 的 server_ports 项格式无效：" + s + "（sing-box 要求冒号格式如 50000:51000）",
                    "Outbound \"" + label + "\" has invalid server_ports item: " + s + " (sing-box requires colon format like 50000:51000)",
                    locale,
                  ),
                );
              }
            }
          }
        }
        for (const [field, name] of [[g.upMbps, "up_mbps"], [g.downMbps, "down_mbps"]]) {
          if (String(field ?? "").trim()) {
            const val = optInt(field);
            if (val === undefined || val <= 0) {
              addError(
                "groups",
                tx(
                  "出站 " + label + " 的 " + name + " 须为正整数",
                  "Outbound \"" + label + "\" " + name + " must be a positive integer",
                  locale,
                ),
              );
            }
          }
        }
        const obfsType = String(extraObj?.obfs?.type ?? g.obfsType ?? "").trim();
        const obfsPass = String(extraObj?.obfs?.password ?? g.obfsPassword ?? "");
        if (obfsType === "salamander" && !obfsPass) {
          addWarning(
            "groups",
            tx(
              "出站 " + label + " 启用了 Salamander 混淆，但尚未填写混淆密码",
              "Outbound \"" + label + "\" uses Salamander obfs without an obfs password",
              locale,
            ),
          );
        }
      }
      continue;
    }
    const validFilters = validateNodeFilters(
      g,
      tx("策略组 " + g.name, "Policy group \"" + g.name + "\"", locale),
      addError,
      locale,
    );
    if (
      client === "shadowrocket" &&
      (String(g.filter || "").includes(",") ||
        String(g.excludeFilter || "").includes(",") ||
        (g.sourceMeta || []).some(
          (m) => /^policy-regex-filter\s*=/i.test(String(m || "")) && String(m).includes(","),
        ))
    ) {
      addError(
        "groups",
        tx(
          "策略组 " +
            g.name +
            "：Shadowrocket 的 policy-regex-filter 不能包含逗号（请改用 \\x2C 转义）",
          "Policy group \"" +
            g.name +
            "\": Shadowrocket policy-regex-filter cannot contain commas (escape with \\x2C instead)",
          locale,
        ),
      );
    }
    if (mode === "full" && g.requireMembers && validFilters && !members(g, c, locale).length)
      addError(
        "groups",
        tx(
          "策略组 " + g.name + " 没有可用代理节点",
          "Policy group \"" + g.name + "\" has no available proxy nodes",
          locale,
        ),
      );
    const hasFilter = Boolean(
      String(g.filter || "").trim() || String(g.excludeFilter || "").trim(),
    );
    let selectedMembers = null;
    let emptyFilterError = false;
    if (
      mode === "full" &&
      (isSb || client === "clash") &&
      validFilters &&
      hasFilter
    ) {
      selectedMembers = members(g, c, locale);
      const hasProvider = client === "clash" &&
        (lines(g.use).length > 0 || groupSources(g, remoteSubscriptions).length > 0);
      if (!selectedMembers.length && !hasProvider) {
        emptyFilterError = true;
        addError(
          "groups",
          tx(
            "策略组 " + g.name + " 没有匹配的节点或额外成员",
            "Policy group \"" + g.name + "\" has no matching nodes or extra members",
            locale,
          ),
        );
      }
    }
    if (
      isSb &&
      g.type === "select" &&
      g.defaultMember &&
      g.defaultMember !== "REJECT" &&
      validFilters &&
      !emptyFilterError
    ) {
      const checkMembers =
        mode === "full"
          ? (selectedMembers ?? members(g, c, locale))
          : groupIncludedSubscriptions(g).length === 0
            ? (g.members || [])
            : null;
      if (checkMembers) {
        const directGroup =
          c.groups.find(
            (grp) =>
              grp.type === "direct" &&
              (grp.name === "DIRECT" ||
                grp.name === "🟢 DIRECT" ||
                grp.nativeTag === "DIRECT" ||
                grp.nativeTag === "🟢 DIRECT"),
          ) || c.groups.find((grp) => grp.type === "direct");
        const directTag = directGroup?.name || "DIRECT";
        const normalizeRef = (tag) => (tag === "DIRECT" ? directTag : tag);
        const targetRef = normalizeRef(g.defaultMember);
        if (!checkMembers.some((member) => normalizeRef(member) === targetRef)) {
          addError(
            "groups",
            hasFilter
              ? tx(
                  "策略组 " + g.name + " 的默认成员不在筛选结果中：" + g.defaultMember,
                  "Default member \"" + g.defaultMember + "\" of policy group \"" + g.name + "\" is not in the filtered results",
                  locale,
                )
              : tx(
                  "策略组 " + g.name + " 的默认成员不在可用成员中：" + g.defaultMember,
                  "Default member \"" + g.defaultMember + "\" of policy group \"" + g.name + "\" is not in the available members",
                  locale,
                ),
          );
        }
      }
    }
    for (const m of g.members || []) {
      if (isSb && m === "REJECT") {
        addError(
          "groups",
          tx(
            "sing-box 1.13+ 已移除 block 出站，策略组 " +
              g.name +
              " 不能包含 REJECT 成员；请在分流规则中直接使用 REJECT 动作",
            "sing-box 1.13+ removed the block outbound; policy group \"" +
              g.name +
              "\" cannot include REJECT as a member—use the REJECT action directly in routing rules",
            locale,
          ),
        );
      } else if (!outboundNameSet.has(m) && !nodeNameSet.has(m)) {
        addError(
          "groups",
          tx(
            "策略组 " + g.name + " 的成员不存在：" + m,
            "Policy group \"" + g.name + "\" references a missing member: " + m,
            locale,
          ),
        );
      }
    }
    if (isSb && g.defaultMember === "REJECT") {
      addError(
        "groups",
        tx(
          "sing-box 1.13+ 已移除 block 出站，策略组 " +
            g.name +
            " 的默认成员不能为 REJECT",
          "sing-box 1.13+ removed the block outbound; default member of policy group \"" +
            g.name +
            "\" cannot be REJECT",
          locale,
        ),
      );
    }
  }

  const groupEntryByName = new Map(
    c.groups
      .filter((g) => isGroupEntry(g) || (isLx && g.type === "chain"))
      .map((g) => [g.name, g]),
  );
  const visiting = new Set(),
    done = new Set();
  function visit(name) {
    if (visiting.has(name)) {
      addError(
        "groups",
        tx("策略组循环引用：" + name, "Circular policy group reference: " + name, locale),
      );
      return;
    }
    if (done.has(name)) return;
    visiting.add(name);
    for (const m of groupEntryByName.get(name)?.members || [])
      if (groupEntryByName.has(m)) visit(m);
    visiting.delete(name);
    done.add(name);
  }
  for (const name of groupEntryByName.keys()) visit(name);
}

function validateRules(c, client, { outboundNameSet, rulePolicySet }, addError, locale = getLocale()) {
  const isSb = isSingboxClient(client);
  const singboxDnsTags = new Set(
    isSb ? (c.dns?.servers || []).map((s) => s.tag) : [],
  );
  const allowedRuleTypes = new Set([
    ...ruleTypesFor(client).map(([type]) => type),
    ...(isSb ? ["all"] : []),
    "custom",
    "native",
  ]);
  for (const r of (c.rules || []).filter((r) => r.enabled !== false)) {
    if (r.type === "custom") {
      try {
        customRules(r, client, locale);
      } catch (error) {
        addError("rules", error.message);
      }
      continue;
    }
    if (isSb) {
      const action = singboxRuleAction(r);
      if (!SINGBOX_VALID_ACTIONS.has(action))
        addError(
          "rules",
          tx(
            "规则「" + r.name + "」的动作无效：" + action,
            "Rule \"" + r.name + "\" has an invalid action: " + action,
            locale,
          ),
        );
      if (action === "route" && !outboundNameSet.has(r.policy))
        addError(
          "rules",
          tx("规则「" + r.name + "」的策略不存在", "Rule \"" + r.name + "\" references a missing policy", locale),
        );
      if (
        action === "bypass" &&
        r.policy &&
        r.policy !== "REJECT" &&
        !outboundNameSet.has(r.policy)
      )
        addError(
          "rules",
          tx("规则「" + r.name + "」的策略不存在", "Rule \"" + r.name + "\" references a missing policy", locale),
        );
      if (
        action === "resolve" &&
        r.resolveServer &&
        !singboxDnsTags.has(r.resolveServer)
      )
        addError(
          "rules",
          tx(
            "规则「" + r.name + "」的解析服务器不存在：" + r.resolveServer,
            "Rule \"" + r.name + "\" references a missing resolver server: " + r.resolveServer,
            locale,
          ),
        );
    } else if (!rulePolicySet.has(r.policy)) {
      addError(
        "rules",
        tx("规则「" + r.name + "」的策略不存在", "Rule \"" + r.name + "\" references a missing policy", locale),
      );
    }
    if (r.type === "ruleset" && !(r.sources || []).length)
      addError(
        "rules",
        tx("规则「" + r.name + "」尚未选择规则集", "Rule \"" + r.name + "\" has no ruleset selected", locale),
      );
    if (r.type === "native" && !r.nativeRule)
      addError(
        "rules",
        tx(
          "原生规则「" + r.name + "」缺少客户端规则对象",
          "Native rule \"" + r.name + "\" is missing the client rule object",
          locale,
        ),
      );
    if (!allowedRuleTypes.has(r.type)) {
      addError(
        "rules",
        ruleMap[r.type] || r.type === "ruleset" || r.type === "all"
          ? tx("当前客户端不支持规则类型：" + r.type, "Unsupported rule type for this client: " + r.type, locale)
          : tx("未知规则类型：" + r.type, "Unknown rule type: " + r.type, locale),
      );
      continue;
    }
    const allowNoMatcher = isSb && r.type === "all";
    const ruleValues = r.type === "domain_regex" ? splitLines(r.values) : lines(r.values);
    if (!allowNoMatcher && !["ruleset", "native"].includes(r.type) && !ruleValues.length)
      addError(
        "rules",
        tx("规则「" + r.name + "」缺少匹配值", "Rule \"" + r.name + "\" is missing match values", locale),
      );
    if (r.type === "ruleset") {
      for (const f of r.sources || []) {
        if (!compatible(f, client))
          addError(
            "rules",
            tx(
              (f.path || f.tag || f.url) + " 不适用于 " + CLIENTS[client].name,
              (f.path || f.tag || f.url) + " is not compatible with " + CLIENTS[client].name,
              locale,
            ),
          );
        if (
          client === "clash" &&
          String(f.ext || "").toLowerCase() === "mrs" &&
          (f.behavior || inferBehavior(f.path || "")) === "classical"
        )
          addError(
            "rules",
            tx(
              "MRS 必须指定 domain 或 ipcidr 类型：" + (f.path || f.tag || f.url),
              "MRS ruleset must specify domain or ipcidr behavior: " + (f.path || f.tag || f.url),
              locale,
            ),
          );
      }
    }
    if (
      r.type === "port" &&
      lines(r.values).some((x) => !isValidPortSpec(x, { allowColonAndOpenEnded: isSb }))
    )
      addError(
        "rules",
        tx(
          "端口规则每行填写一个 1–65535 的整数",
          "Enter one port (1–65535) or port range per line",
          locale,
        ),
      );
  }
}

function validateClashProxyPolicies(dns, addError, locale) {
  if (!dns?.proxyPolicies?.length) return;
  const seen = new Set();
  for (const policy of dns.proxyPolicies) {
    const domains = splitLines(policy.domains);
    if (!domains.length || !lines(policy.servers).length) {
      addError("dns", tx(
        "请为每条节点解析策略填写域名匹配和 DNS 服务器。",
        "Enter a domain match and a DNS server for each proxy DNS policy.",
        locale,
      ));
    }
    for (const domain of domains) {
      if (seen.has(domain)) {
        addError("dns", tx("节点解析策略重复匹配：" + domain, "Duplicate proxy DNS match: " + domain, locale));
      }
      seen.add(domain);
    }
  }
}

function validateClashInbounds(c, addError, locale = getLocale()) {
  if (c.inbound?.mixed && !isValidPort(c.inbound.port))
    addError("inbounds", tx("Mixed 端口必须是 1–65535", "Mixed port must be between 1 and 65535", locale));
  for (const [k, label] of [
    ["httpPort", "HTTP"],
    ["socksPort", "SOCKS5"],
    ["redirPort", "Redir"],
    ["tproxyPort", "TProxy"],
  ]) {
    const val = c.inbound?.[k];
    if (val !== "" && val !== undefined && val !== null && !isValidPort(val))
      addError(
        "inbounds",
        tx(label + " 端口必须是 1–65535", label + " port must be between 1 and 65535", locale),
      );
  }
  const listenerNames = [];
  for (const item of c.listeners || []) {
    if (item.type === "custom") {
      try {
        const parsed = YAML.parse(String(item.values || "").trim());
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
          addError(
            "inbounds",
            tx("自定义监听入站须为 YAML 对象", "Custom listener inbound must be a YAML object", locale),
          );
        else if (parsed.name) listenerNames.push(String(parsed.name).trim());
      } catch (err) {
        addError(
          "inbounds",
          tx("自定义监听入站 YAML 无效：" + err.message, "Invalid custom listener YAML: " + err.message, locale),
        );
      }
      continue;
    }
    const name = String(item.name || "").trim();
    if (!name) addError("inbounds", tx("监听入站名称不能为空", "Listener inbound name cannot be empty", locale));
    else listenerNames.push(name);
    if (!isValidPort(item.port))
      addError(
        "inbounds",
        tx(
          "监听入站 " + (name || item.type) + " 端口必须是 1–65535",
          "Listener inbound \"" + (name || item.type) + "\" port must be between 1 and 65535",
          locale,
        ),
      );
    if (item.type === "tunnel" && !String(item.target || "").trim())
      addError(
        "inbounds",
        tx(
          "Tunnel 入站 " + (name || "") + " 缺少转发目标 target",
          "Tunnel inbound \"" + (name || "") + "\" is missing a target",
          locale,
        ),
      );
  }
  if (new Set(listenerNames).size !== listenerNames.length)
    addError("inbounds", tx("监听入站名称不能重复", "Listener inbound names cannot be duplicated", locale));
}

function validateSingboxInbounds(c, addError, addWarning = () => {}, locale = getLocale(), isLx = false) {
  const sbTags = [];
  for (const item of c.inbounds || []) {
    if (item.type === "custom") {
      try {
        const parsed = parseJsonc(String(item.values || "").trim(), locale);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
          addError("inbounds", tx("自定义入站须为 JSON 对象", "Custom inbound must be a JSON object", locale));
        else {
          if (parsed.type === "tun" && "stack" in parsed)
            addError(
              "inbounds",
              tx(
                "请删除自定义 TUN 入站中的 stack，1.15 模板不输出该字段",
                "Remove stack from the custom TUN inbound; sing-box 1.15 templates do not emit it",
                locale,
              ),
            );
          if (parsed.tag) sbTags.push(String(parsed.tag).trim());
        }
      } catch (err) {
        addError(
          "inbounds",
          tx("自定义入站 JSON 无效：" + err.message, "Invalid custom inbound JSON: " + err.message, locale),
        );
      }
      continue;
    }
    const tag = String(item.tag || "").trim();
    if (!tag) addError("inbounds", tx("入站标签不能为空", "Inbound tag cannot be empty", locale));
    else sbTags.push(tag);
    if (item.type !== "tun" && !isValidPort(item.port))
      addError(
        "inbounds",
        tx(
          "入站 " + (tag || item.type) + " 端口必须是 1–65535",
          "Inbound \"" + (tag || item.type) + "\" port must be between 1 and 65535",
          locale,
        ),
      );
    if (isLx && item.type === "trusttunnel") {
      const hasNativeUsers = Array.isArray(item.native?.users) && item.native.users.length > 0;
      if (!hasNativeUsers && (!String(item.username || "").trim() || !String(item.password || "").trim())) {
        addError(
          "inbounds",
          tx(
            "TrustTunnel 入站 " + (tag || "trusttunnel") + " 必须填写用户名和密码",
            'TrustTunnel inbound "' + (tag || "trusttunnel") + '" requires a username and password',
            locale,
          ),
        );
      }
      if (!String(item.tlsCertPath || "").trim() || !String(item.tlsKeyPath || "").trim()) {
        addWarning(
          "inbounds",
          tx(
            "TrustTunnel 入站 " + (tag || "trusttunnel") + " 尚未填写 TLS 证书与私钥路径",
            'TrustTunnel inbound "' + (tag || "trusttunnel") + '" is missing TLS certificate and key paths',
            locale,
          ),
        );
      }
    }
  }
  if (new Set(sbTags).size !== sbTags.length)
    addError("inbounds", tx("入站标签不能重复", "Inbound tags cannot be duplicated", locale));
}

function validateSingboxLxGeneral(c, outboundNameSet, nodeNameSet, addError, addWarning, locale = getLocale()) {
  const lx = c.lx;
  if (!lx || typeof lx !== "object") return;
  if (lx.detourMode === "custom") {
    for (const tag of lines(lx.detourExceptOutbounds)) {
      if (!outboundNameSet.has(tag) && !nodeNameSet.has(tag)) {
        addError(
          "general",
          tx(
            "lx.detour.except_outbounds 引用了不存在的出站：" + tag,
            "lx.detour.except_outbounds references a missing outbound: " + tag,
            locale,
          ),
        );
      }
    }
  }
  if (lx.sniffGuardEnabled && String(lx.sniffGuardDetourType || "").trim()) {
    for (const raw of String(lx.sniffGuardDetourType).split(/\r?\n/)) {
      const item = raw.trim();
      if (!item || /^[#;]/.test(item)) continue;
      if (!/^[^=:\s]+\s*[:=]\s*(?:never|clean|suspect)$/i.test(item)) {
        addError(
          "general",
          tx(
            "lx.sniff_guard.detour_type 格式须为 协议类型=never|clean|suspect：" + item,
            "lx.sniff_guard.detour_type entries must use type=never|clean|suspect: " + item,
            locale,
          ),
        );
      }
    }
  }
  if (String(lx.wgReadDatagramCount ?? "").trim()) {
    const n = optInt(lx.wgReadDatagramCount);
    if (n === undefined || n < 1 || n > 128) {
      addError(
        "general",
        tx(
          "lx.wg.buffers.read_datagram_count 须为 1–128 的整数",
          "lx.wg.buffers.read_datagram_count must be an integer between 1 and 128",
          locale,
        ),
      );
    }
  }
  if (lx.wgIdleEnabled) {
    if (String(lx.wgIdleSuspendReachable || "").trim() && !String(lx.wgIdleSuspend || "").trim()) {
      addError(
        "general",
        tx(
          "lx.wg.idle.suspend_reachable 必须配合 suspend 一起设置",
          "lx.wg.idle.suspend_reachable requires lx.wg.idle.suspend",
          locale,
        ),
      );
    }
    addWarning(
      "general",
      tx(
        "lx.wg.idle 仅适用于启用 with_lx_idle_suspend 的移动端 AAR 构建，桌面端二进制会拒绝启动。",
        "lx.wg.idle is only supported on mobile AAR builds with with_lx_idle_suspend; desktop binaries reject it.",
        locale,
      ),
    );
  }
}

function validateSingboxDnsAndRefs(c, outboundNameSet, addError, addWarning, locale = getLocale(), isLx = false) {
  const tags = c.dns.servers.map((s) => s.tag);
  const dnsServerTags = new Set(tags);
  const dnsServerByTag = new Map(c.dns.servers.map((s) => [s.tag, s]));
  if (
    !tags.length ||
    tags.some((x) => !x) ||
    dnsServerTags.size !== tags.length
  )
    addError("dns", tx("DNS 服务器标签不能为空或重复", "DNS server tags cannot be empty or duplicated", locale));
  if (!dnsServerTags.has(c.dns.final))
    addError("dns", tx("DNS 默认服务器不存在", "Default DNS server does not exist", locale));
  for (const s of c.dns.servers) {
    if (s.type === "fakeip" && !s.inet4 && !s.inet6)
      addError("dns", tx("FakeIP 至少填写一个地址段", "FakeIP requires at least one address range", locale));
    if (isLx && s.type === "group") {
      const membersList = (Array.isArray(s.groupServers) ? s.groupServers : lines(s.groupServers))
        .map((t) => String(t || "").trim())
        .filter(Boolean);
      if (!membersList.length) {
        addError(
          "dns",
          tx(
            "DNS 服务器组 " + s.tag + " 至少需要选择 1 个成员服务器",
            'DNS server group "' + s.tag + '" requires at least 1 member server',
            locale,
          ),
        );
      }
      for (const m of membersList) {
        if (m === s.tag || !dnsServerTags.has(m)) {
          addError(
            "dns",
            tx(
              "DNS 服务器组 " + s.tag + " 引用了无效或自身的成员：" + m,
              'DNS server group "' + s.tag + '" references a missing or self server: ' + m,
              locale,
            ),
          );
        }
      }
      const hostList = (Array.isArray(s.groupHosts) ? s.groupHosts : lines(s.groupHosts))
        .map((t) => String(t || "").trim())
        .filter(Boolean);
      for (const h of hostList) {
        if (!dnsServerTags.has(h) || dnsServerByTag.get(h)?.type !== "hosts") {
          addError(
            "dns",
            tx(
              "DNS 服务器组 " + s.tag + " 的 hosts 字段仅可引用已存在的 hosts 类型服务器：" + h,
              'DNS server group "' + s.tag + '" hosts must reference existing hosts-type servers: ' + h,
              locale,
            ),
          );
        }
      }
    }
    if (!SINGBOX_SERVERLESS_DNS_TYPES.has(s.type) && !s.server)
      addError(
        "dns",
        tx(
          "DNS 服务器 " + s.tag + " 缺少地址",
          "DNS server \"" + s.tag + "\" is missing an address",
          locale,
        ),
      );
    if (!singboxDnsSupportsDialer(s.type)) continue;
    const resolverTag = singboxDomainResolverTag(s.resolver);
    if (resolverTag && (!dnsServerTags.has(resolverTag) || resolverTag === s.tag))
      addError(
        "dns",
        tx(
          "DNS 解析器不存在或引用自身：" + s.tag,
          "DNS resolver does not exist or references itself: " + s.tag,
          locale,
        ),
      );
    if (s.detour && !outboundNameSet.has(s.detour))
      addError(
        "dns",
        tx(
          "DNS detour 策略不存在：" + s.detour,
          "DNS detour policy does not exist: " + s.detour,
          locale,
        ),
      );
  }
  for (const r of c.dns.rules) {
    if (r.type === "custom") {
      try {
        customRules(r, "singbox", locale);
      } catch (error) {
        addError("dns", error.message);
      }
      continue;
    }
    if (r.action && !SINGBOX_VALID_DNS_ACTIONS.has(r.action))
      addError(
        "dns",
        tx("DNS 规则的动作无效：" + r.action, "Invalid DNS rule action: " + r.action, locale),
      );
    const dnsAction = r.action || "route";
    const targetDnsServer = r.server || r.nativeRule?.server || c.dns.final;
    if ((dnsAction === "route" || dnsAction === "evaluate") && !dnsServerTags.has(targetDnsServer))
      addError("dns", tx("DNS 规则的目标服务器不存在", "DNS rule target server does not exist", locale));
    if (r.type === "native") {
      if (!r.nativeRule)
        addError("dns", tx("DNS 原生规则缺少客户端规则对象", "Native DNS rule is missing the client rule object", locale));
    } else if (!(r.type === "domain_regex" ? splitLines(r.values) : lines(r.values)).length) {
      addError("dns", tx("DNS 规则缺少匹配内容", "DNS rule is missing match criteria", locale));
    } else if (
      r.type === "port" &&
      lines(r.values).some((x) => !isValidPortSpec(x, { allowColonAndOpenEnded: true }))
    ) {
      addError(
        "dns",
        tx(
          "DNS 端口规则每行填写一个 1–65535 的整数或范围",
          "Enter one port (1–65535) or port range per line for DNS port rules",
          locale,
        ),
      );
    }
  }
  const hasFakeipRuleRef = c.dns.rules.some((r) => {
    if (r.type === "custom") {
      try {
        return customRules(r, "singbox", locale).some(
          (item) =>
            (!item.action || item.action === "route") &&
            dnsServerByTag.get(item.server)?.type === "fakeip",
        );
      } catch {
        return false;
      }
    }
    return (
      (!r.action || r.action === "route") &&
      dnsServerByTag.get(r.server || r.nativeRule?.server || c.dns.final)?.type === "fakeip"
    );
  });
  if (c.dns.servers.some((s) => s.type === "fakeip") && !hasFakeipRuleRef)
    addWarning("dns", tx("FakeIP 服务器尚未被 DNS 规则引用。", "The FakeIP server is not referenced by any DNS rule yet.", locale));
  if (c.general?.ntpEnabled && c.general?.ntpDetour && !outboundNameSet.has(c.general.ntpDetour))
    addError(
      "general",
      tx("NTP 出站策略不存在：" + c.general.ntpDetour, "NTP detour policy does not exist: " + c.general.ntpDetour, locale),
    );
  const ntpResolverTag = singboxDomainResolverTag(c.general?.ntpDomainResolver);
  if (c.general?.ntpEnabled && ntpResolverTag && !dnsServerTags.has(ntpResolverTag))
    addError(
      "general",
      tx(
        "NTP 域名解析器不存在：" + ntpResolverTag,
        "NTP domain resolver does not exist: " + ntpResolverTag,
        locale,
      ),
    );
  const defaultResolverTag = singboxDomainResolverTag(c.route?.defaultDomainResolver);
  if (defaultResolverTag && !dnsServerTags.has(defaultResolverTag))
    addError(
      "rules",
      tx(
        "默认域名解析器不存在：" + defaultResolverTag,
        "Default domain resolver does not exist: " + defaultResolverTag,
        locale,
      ),
    );
  if (c.panel?.enabled && c.panel?.downloadDetour && !outboundNameSet.has(c.panel.downloadDetour))
    addError(
      "panel",
      tx(
        "面板下载出站策略不存在：" + c.panel.downloadDetour,
        "Panel download detour policy does not exist: " + c.panel.downloadDetour,
        locale,
      ),
    );
  const baseRuleSets = new Map(
    (c.nativeBase?.route?.rule_set || [])
      .filter((x) => x && typeof x === "object" && x.tag)
      .map((x) => [x.tag, x]),
  );
  const needsFallbackRuleDownload =
    !c.ruleDownload &&
    sources(c).some((f) => {
      if (String(f.downloadDetour || "").trim()) return false;
      const old = baseRuleSets.get(f.tag);
      if (typeof old?.http_client === "string" && old.http_client.trim()) return false;
      const oldDetour = old?.http_client && typeof old.http_client === "object" ? old.http_client.detour : "";
      return !oldDetour;
    });
  if ((c.ruleDownload && !outboundNameSet.has(c.ruleDownload)) || (needsFallbackRuleDownload && !outboundNameSet.has("PROXY")))
    addError("rules", tx("规则下载策略不存在", "Ruleset download policy does not exist", locale));
}

export function validate(c, client, mode = "template", { remoteSubscriptions = [], locale = getLocale(), policy = {} } = {}) {
  const issueMap = new Map();
  const warningMap = new Map();
  const addError = (section, message) => {
    const text = String(message);
    if (!issueMap.has(text)) issueMap.set(text, { message: text, section });
  };
  const addWarning = (section, message) => {
    const text = String(message);
    if (!warningMap.has(text)) warningMap.set(text, { message: text, section });
  };

  if (!c.templateId)
    addError("subscriptions", tx("请先选择现成模板或创建自定义模板。", "Select a preset template or create a custom config first.", locale));
  if (
    mode === "full" &&
    client !== "xray" &&
    !excludesSubscriptionNodes(client, c) &&
    !c.nodes?.length &&
    !remoteSubscriptions.length
  )
    addWarning(
      "preview",
      tx(
        "当前尚未导入或获取订阅节点，已生成不含节点的完整配置。",
        "No subscription nodes have been imported or fetched yet; generated a full config without proxy nodes.",
        locale,
      ),
    );

  const groups = collectGroupTags(c, client, addError, locale);
  const balancerTags = (c.balancers || []).map((b) => String(b.tag || "").trim());
  const nodeNames = c.nodes.map((n) => n.name || n.tag);
  const nodeNameSet = new Set(nodeNames);
  const isSb = isSingboxClient(client);
  const outboundNames =
    client === "xray"
      ? unique([
          "PROXY",
          "DIRECT",
          "REJECT",
          "dns-out",
          ...balancerTags.filter(Boolean),
          ...nodeNames.filter(Boolean),
        ])
      : isSb
        ? unique([...groups.filter(Boolean), "DIRECT"])
        : !isObjectConfig(client)
          ? unique([...groups, "PROXY", "DIRECT", "REJECT"])
          : [...groups, "DIRECT", "REJECT"];
  const outboundNameSet = new Set(outboundNames);
  const rulePolicies =
    isSb ? [...outboundNames, "REJECT"] : outboundNames;
  const rulePolicySet = new Set(rulePolicies);

  if (groups.some((x) => !x.trim()) || new Set(groups).size !== groups.length)
    addError("groups", tx("策略组名称不能为空或重复", "Policy group names cannot be empty or duplicated", locale));
  if (
    c.groups.some(
      (g) =>
        g.type !== "custom" &&
        (g.name === "REJECT" ||
          (g.name === "DIRECT" && !(isSb && g.type === "direct"))),
    )
  )
    addError("groups", tx("DIRECT / REJECT 是保留策略", "DIRECT and REJECT are reserved policy names", locale));
  if (
    nodeNameSet.size !== nodeNames.length ||
    (client !== "xray" && nodeNames.some((n) => rulePolicySet.has(n)))
  )
    addError(
      "subscriptions",
      tx("节点名称重复或与策略组冲突", "Duplicate node names or conflict with policy group names", locale),
    );

  if (client === "xray") validateXray(c, balancerTags, addError, addWarning, locale);

  if (isSb && c.final === "REJECT")
    addError(
      "rules",
      tx(
        "sing-box 1.13+ 已移除 block 出站，兜底策略不能为 REJECT",
        "sing-box 1.13+ removed the block outbound; the final policy cannot be REJECT",
        locale,
      ),
    );
  else if (!outboundNameSet.has(c.final))
    addError("rules", tx("兜底策略不存在：" + c.final, "Final policy does not exist: " + c.final, locale));

  validateGroups(c, client, mode, { outboundNameSet, nodeNameSet, remoteSubscriptions }, addError, addWarning, locale);
  validateRemoteProviders(c, client, addError, locale);
  if (Array.isArray(c.ruleSources)) {
    const seenSourceTags = new Set();
    for (const f of c.ruleSources) {
      if (!f || typeof f !== "object") continue;
      const tag = String(f.tag || "").trim();
      if (!tag) {
        addError("rules", tx("规则集标识不能为空", "Ruleset tag cannot be empty", locale));
      } else if (seenSourceTags.has(tag)) {
        addError("rules", tx("规则集标识重复：" + tag, "Duplicate ruleset tag: " + tag, locale));
      } else {
        seenSourceTags.add(tag);
      }
      if (!String(f.url || "").trim()) {
        addError(
          "rules",
          tx(
            "规则集「" + (tag || f.name || "未命名") + "」缺少地址",
            'Ruleset "' + (tag || f.name || "Unnamed") + '" is missing a URL',
            locale,
          ),
        );
      }
      if (!compatible(f, client)) {
        addError(
          "rules",
          tx(
            (f.path || tag || f.url) + " 不适用于 " + CLIENTS[client].name,
            (f.path || tag || f.url) + " is not compatible with " + CLIENTS[client].name,
            locale,
          ),
        );
      }
      if (
        client === "clash" &&
        String(f.ext || "").toLowerCase() === "mrs" &&
        (f.behavior || inferBehavior(f.path || "")) === "classical"
      ) {
        addError(
          "rules",
          tx(
            "MRS 必须指定 domain 或 ipcidr 类型：" + (f.path || tag || f.url),
            "MRS ruleset must specify domain or ipcidr behavior: " + (f.path || tag || f.url),
            locale,
          ),
        );
      }
      if (client === "clash" && String(f.proxy || "").trim() && !rulePolicySet.has(String(f.proxy).trim())) {
        addError(
          "rules",
          tx(
            "规则集「" + (tag || f.url) + "」的下载代理不存在：" + f.proxy,
            'Download proxy for ruleset "' + (tag || f.url) + '" does not exist: ' + f.proxy,
            locale,
          ),
        );
      }
      if (isSb && String(f.downloadDetour || "").trim() && !outboundNameSet.has(String(f.downloadDetour).trim())) {
        addError(
          "rules",
          tx(
            "规则集「" + (tag || f.url) + "」的下载出站不存在：" + f.downloadDetour,
            'Download detour for ruleset "' + (tag || f.url) + '" does not exist: ' + f.downloadDetour,
            locale,
          ),
        );
      }
    }
  }
  for (const file of sources(c)) {
    if (!String(file.url || "").trim()) continue;
    try {
      validateRuleSourceUrl(file.url, locale, policy);
    } catch (err) {
      addError("rules", err.message);
    }
  }
  validateRules(c, client, { outboundNameSet, rulePolicySet }, addError, locale);

  if (client === "clash") {
    validateClashInbounds(c, addError, locale);
    validateClashProxyPolicies(c.dns, addError, locale);
  }
  if (isSb) {
    const isLx = isSingboxLx(client);
    validateSingboxInbounds(c, addError, addWarning, locale, isLx);
    validateSingboxDnsAndRefs(c, outboundNameSet, addError, addWarning, locale, isLx);
    if (isLx) validateSingboxLxGeneral(c, outboundNameSet, nodeNameSet, addError, addWarning, locale);
  }

  if (c.panel?.enabled && client !== "xray" && !c.panel.secret)
    addWarning(
      "panel",
      tx(
        "面板 token 为空，请限制为本机访问或填写 token。",
        "Panel secret is empty; restrict access to localhost or set a secret.",
        locale,
      ),
    );

  if (c.mitm?.enabled) {
    const hasMitmExtensions = (c.nativeExtensionEntries?.mitm || []).some((entry) =>
      String(entry?.values || "").trim(),
    );
    if (!lines(c.mitm.hostname).length && !hasMitmExtensions)
      addError("mitm", tx("MITM 主机名不能为空", "MITM hostname cannot be empty", locale));
    if (!c.mitm.p12 || !c.mitm.passphrase)
      addWarning(
        "mitm",
        tx(
          "MITM 证书未完整填写，请在客户端生成、配置并信任证书。",
          "MITM certificate is incomplete; generate, configure, and trust the CA certificate in your client.",
          locale,
        ),
      );
  }
  if (mode === "template")
    addWarning(
      "preview",
      tx(
        "无订阅节点的基础模板：生成完整配置前需填充节点。",
        "Base template without subscription nodes: add or fetch nodes before generating a full config.",
        locale,
      ),
    );
  for (const w of c.nodeWarnings || []) addWarning("subscriptions", w);

  const errorDetails = [...issueMap.values()];
  const warningDetails = [...warningMap.values()];
  return {
    errors: errorDetails.map((item) => item.message),
    errorDetails,
    warnings: warningDetails.map((item) => item.message),
    warningDetails,
  };
}

export function validateEditor({ client, scope, text, section = "", locale = getLocale() } = {}) {
  if (!Object.hasOwn(CLIENTS, client)) throw Error(tx("未知客户端", "Unknown client", locale));
  let errors = [];
  if (scope === "section-preview") {
    errors = validateConfigSection(client, String(section || ""), String(text || ""), locale).errors;
  } else if (scope === "rule") {
    try {
      customRules({ name: "自定义配置", values: String(text || "") }, client, locale);
    } catch (error) {
      errors = [error.message];
    }
  } else if (scope === "dns-rule") {
    try {
      const value = parseJsonc(String(text || ""), locale);
      if (
        !(Array.isArray(value)
          ? value.every((item) => item && typeof item === "object" && !Array.isArray(item))
          : value && typeof value === "object" && !Array.isArray(value))
      ) {
        throw Error(
          tx("JSON DNS 规则须为对象或对象数组", "JSON DNS rules must be an object or an array of objects", locale),
        );
      }
    } catch (error) {
      errors = [error.message];
    }
  } else if (scope === "outbound-extra") {
    const trimmed = String(text || "").trim();
    if (trimmed) {
      try {
        const value = parseJsonc(trimmed, locale);
        if (!value || typeof value !== "object" || Array.isArray(value)) {
          throw Error(tx("配置片段必须是对象", "Config fragment must be an object", locale));
        }
      } catch (error) {
        errors = [error.message];
      }
    }
  } else if (
    scope === "fragment" ||
    scope === "outbound" ||
    scope === "inbound" ||
    scope === "listener"
  ) {
    const trimmed = String(text || "").trim();
    try {
      if (!trimmed) throw Error(tx("配置片段不能为空", "Config fragment cannot be empty", locale));
      if (isObjectConfig(client)) {
        const value = client === "clash" ? YAML.parse(trimmed) : parseJsonc(trimmed, locale);
        if (!value || typeof value !== "object" || Array.isArray(value)) {
          throw Error(tx("配置片段必须是对象", "Config fragment must be an object", locale));
        }
      } else {
        validateConf(trimmed, locale);
      }
    } catch (error) {
      errors = [error.message];
    }
  } else {
    errors = validateConfigText(client, String(text || ""), locale).errors;
  }
  return { errors };
}

const PUBLISHED_TOP_KEYS = {
  clash: new Set([
    "proxies", "proxy-providers", "proxy-groups", "rules", "rule-providers",
    "dns", "mode", "allow-lan", "bind-address", "mixed-port", "port",
    "socks-port", "redir-port", "tproxy-port", "listeners", "tun", "profile",
  ]),
  singbox: new Set([
    "outbounds", "inbounds", "route", "dns", "log", "experimental", "ntp", "endpoints",
  ]),
  "singbox-lx": new Set([
    "outbounds", "inbounds", "route", "dns", "log", "experimental", "ntp", "endpoints", "lx",
  ]),
  xray: new Set([
    "outbounds", "inbounds", "routing", "dns", "log", "policy", "stats", "api", "fakedns",
  ]),
};

const PUBLISHED_INI_SECTIONS = {
  quantumultx: new Set([
    "general", "dns", "policy", "server_local", "server_remote",
    "filter_local", "filter_remote", "rewrite_local", "rewrite_remote", "http_backend", "mitm",
  ]),
  loon: new Set([
    "general", "proxy", "remote proxy", "remote filter", "proxy group",
    "rule", "remote rule", "host", "rewrite", "remote rewrite", "mitm", "script", "remote script", "plugin",
  ]),
  shadowrocket: new Set([
    "general", "proxy", "proxy group", "remote proxy", "rule", "remote rule",
    "host", "url rewrite", "mitm", "module", "script", "plugin",
  ]),
};

const CANONICAL_JSON_KEYS = {
  singbox: new Map(
    [
      "route",
      "rule_set",
      "rules",
      "url",
      "type",
      "tag",
      "format",
      "inbounds",
      "outbounds",
      "endpoints",
      "stack",
      "dns",
      "servers",
      "experimental",
      "clash_api",
      "v2ray_api",
      "cache_file",
      "external_ui_download_url",
      "http_client",
      "http_clients",
      "log",
      "ntp",
      "certificate",
      "certificate_providers",
      "services",
    ].map((key) => [key.toLowerCase(), key]),
  ),
  "singbox-lx": new Map(
    [
      "route",
      "rule_set",
      "rules",
      "url",
      "type",
      "tag",
      "format",
      "inbounds",
      "outbounds",
      "endpoints",
      "stack",
      "dns",
      "servers",
      "experimental",
      "clash_api",
      "v2ray_api",
      "cache_file",
      "external_ui_download_url",
      "http_client",
      "http_clients",
      "log",
      "ntp",
      "certificate",
      "certificate_providers",
      "services",
      "lx",
    ].map((key) => [key.toLowerCase(), key]),
  ),
  xray: new Map(
    [
      "routing",
      "rules",
      "balancers",
      "inbounds",
      "outbounds",
      "dns",
      "servers",
      "fakedns",
      "log",
      "policy",
      "api",
      "metrics",
      "stats",
      "observatory",
      "burstObservatory",
      "reverse",
      "protocol",
      "tag",
      "settings",
      "streamSettings",
      "sniffing",
      "url",
    ].map((key) => [key.toLowerCase(), key]),
  ),
};

const ARBITRARY_MAP_PARENT_KEYS = new Set(["headers", "hosts", "predefined"]);

function assertCanonicalJsonKeys(node, canonicalMap, parentKey = "", locale = getLocale()) {
  if (!node || typeof node !== "object") return;
  if (ARBITRARY_MAP_PARENT_KEYS.has(parentKey)) return;
  if (Array.isArray(node)) {
    for (const item of node) assertCanonicalJsonKeys(item, canonicalMap, parentKey, locale);
    return;
  }
  for (const [key, value] of Object.entries(node)) {
    const canonical = canonicalMap.get(key.toLowerCase());
    if (canonical && key !== canonical) {
      throw Error(
        tx("配置包含非规范大小写字段：" + key, "Config contains non-canonical field casing: " + key, locale),
      );
    }
    assertCanonicalJsonKeys(value, canonicalMap, key, locale);
  }
}

export function assertSingbox115Config(config, locale = getLocale()) {
  if (!config || typeof config !== "object") return;
  if (
    Array.isArray(config.inbounds) &&
    config.inbounds.some(
      (item) => item && typeof item === "object" && item.type === "tun" && "stack" in item,
    )
  ) {
    throw sectionError(
      "inbounds",
      tx(
        "请删除原生扩展中的 TUN stack，1.15 模板不输出该字段",
        "Remove TUN stack from native extensions; sing-box 1.15 templates do not emit it",
        locale,
      ),
    );
  }
  if (Array.isArray(config.outbounds)) {
    const removed = config.outbounds.find((item) =>
      SINGBOX_REMOVED_OUTBOUND_TYPES.has(item?.type),
    );
    if (removed) {
      throw sectionError(
        "groups",
        tx(
          `sing-box 1.13+ 已移除 ${removed.type} 出站类型，请改用路由规则 action（如 action: "reject"）`,
          `sing-box 1.13+ removed the "${removed.type}" outbound type; use a route rule action instead (such as action: "reject")`,
          locale,
        ),
      );
    }
  }
}

function assertHttpUrl(value, label, policy = {}, locale = getLocale()) {
  let parsed;
  try {
    parsed = new URL(String(value || "").trim());
  } catch {
    throw Error(tx(label + "地址无效", label + " URL is invalid", locale));
  }
  if (policy?.publicMode) {
    if (parsed.protocol !== "https:") {
      throw Error(tx(label + "在公共模式下须使用 HTTPS", label + " must use HTTPS in public mode", locale));
    }
    if (parsed.port && parsed.port !== "443") {
      throw Error(
        tx(
          label + "在公共模式下仅允许默认 HTTPS 端口 443",
          label + " only allows default HTTPS port 443 in public mode",
          locale,
        ),
      );
    }
    if (parsed.username || parsed.password) {
      throw Error(tx(label + "不能包含用户名或密码", label + " cannot contain a username or password", locale));
    }
    if (isRestrictedHost(parsed.hostname)) {
      throw Error(tx(label + "指向受限或内网地址", label + " points to a restricted or private address", locale));
    }
    return;
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw Error(tx(label + "须使用 HTTP 或 HTTPS", label + " must use HTTP or HTTPS", locale));
  }
}

const URL_SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;

function extractIniRemoteProxyUrl(rawLine) {
  const trimmed = String(rawLine || "").trim();
  const eq = trimmed.indexOf("=");
  if (eq >= 0 && !URL_SCHEME_RE.test(trimmed)) {
    return trimmed.slice(eq + 1).split(",")[0]?.trim() || "";
  }
  return trimmed.split(",")[0]?.trim() || "";
}

function extractScriptPathUrl(rawLine) {
  const match = /(?:^|[\s,])script-path\s*=\s*(?:"([^"]+)"|([^,\s]+))/i.exec(String(rawLine || ""));
  return (match?.[1] || match?.[2] || "").trim();
}

export function validatePublishedArtifact(client, text, policy = {}) {
  const locale = policy?.locale ?? getLocale();
  const remoteSubLabel = tx("远程订阅", "Remote subscription", locale);
  const remoteResLabel = tx("远程资源", "Remote resource", locale);
  if (!Object.hasOwn(CLIENTS, client)) throw Error(tx("未知客户端", "Unknown client", locale));
  if (typeof text !== "string" || !text.trim()) {
    throw Error(tx("发布的配置内容不能为空", "Published config content cannot be empty", locale));
  }
  if (client === "clash") {
    let parsed;
    try {
      parsed = YAML.parse(text);
    } catch (err) {
      throw Error(
        tx("Clash 配置 YAML 语法无效：" + err.message, "Invalid Clash YAML syntax: " + err.message, locale),
      );
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw Error(tx("Clash 配置顶层必须是 YAML 对象", "Clash config top level must be a YAML object", locale));
    }
    if (!Object.keys(parsed).some((key) => PUBLISHED_TOP_KEYS.clash.has(key))) {
      throw Error(tx("Clash 配置缺少有效字段", "Clash config is missing valid fields", locale));
    }
    assertClashProxyDns(parsed, locale);
    if (
      parsed["rule-providers"] &&
      typeof parsed["rule-providers"] === "object" &&
      !Array.isArray(parsed["rule-providers"])
    ) {
      for (const provider of Object.values(parsed["rule-providers"])) {
        if (provider && typeof provider === "object" && provider.url !== undefined) {
          validateRuleSourceUrl(provider.url, locale, policy);
        }
      }
    }
    if (
      parsed["proxy-providers"] &&
      typeof parsed["proxy-providers"] === "object" &&
      !Array.isArray(parsed["proxy-providers"])
    ) {
      for (const provider of Object.values(parsed["proxy-providers"])) {
        if (provider && typeof provider === "object" && provider.url !== undefined) {
          assertHttpUrl(provider.url, remoteSubLabel, policy, locale);
        }
      }
    }
    if (typeof parsed["external-ui-url"] === "string" && parsed["external-ui-url"].trim()) {
      assertHttpUrl(parsed["external-ui-url"], remoteResLabel, policy, locale);
    }
    if (typeof parsed["external-doh-server"] === "string") {
      const dohServer = parsed["external-doh-server"].trim();
      if (dohServer && URL_SCHEME_RE.test(dohServer)) {
        assertHttpUrl(dohServer, remoteResLabel, policy, locale);
      }
    }
    if (
      parsed["geox-url"] &&
      typeof parsed["geox-url"] === "object" &&
      !Array.isArray(parsed["geox-url"])
    ) {
      for (const key of ["geoip", "geosite", "mmdb", "asn"]) {
        const val = parsed["geox-url"][key];
        if (typeof val === "string" && val.trim()) {
          assertHttpUrl(val, remoteResLabel, policy, locale);
        }
      }
    }
  } else if (isSingboxClient(client) || client === "xray") {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      throw Error(
        tx(
          CLIENTS[client].name + " 配置必须是严格 JSON：" + err.message,
          CLIENTS[client].name + " config must be strict JSON: " + err.message,
          locale,
        ),
      );
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw Error(
        tx(
          CLIENTS[client].name + " 配置顶层必须是 JSON 对象",
          CLIENTS[client].name + " config top level must be a JSON object",
          locale,
        ),
      );
    }
    assertCanonicalJsonKeys(parsed, CANONICAL_JSON_KEYS[client], "", locale);
    if (!Object.keys(parsed).some((key) => PUBLISHED_TOP_KEYS[client].has(key))) {
      throw Error(
        tx(
          CLIENTS[client].name + " 配置缺少有效字段",
          CLIENTS[client].name + " config is missing valid fields",
          locale,
        ),
      );
    }
    if (isSingboxClient(client)) {
      assertSingbox115Config(parsed, locale);
      if (Array.isArray(parsed.route?.rule_set)) {
        for (const entry of parsed.route.rule_set) {
          if (entry && typeof entry === "object" && entry.url !== undefined) {
            validateRuleSourceUrl(entry.url, locale, policy);
          }
        }
      }
      const uiUrl = parsed.experimental?.clash_api?.external_ui_download_url;
      if (typeof uiUrl === "string" && uiUrl.trim()) {
        assertHttpUrl(uiUrl, remoteResLabel, policy, locale);
      }
    }
  } else {
    const sections = validateConf(text, locale);
    const allowed = PUBLISHED_INI_SECTIONS[client];
    const entries = Object.entries(sections);
    if (!entries.some(([name]) => allowed.has(name.toLowerCase()))) {
      throw Error(
        tx(
          CLIENTS[client].name + " 配置缺少有效配置段",
          CLIENTS[client].name + " config is missing valid sections",
          locale,
        ),
      );
    }
    for (const [name, list] of entries) {
      const lower = name.toLowerCase();
      if (client === "quantumultx" && lower === "filter_remote") {
        for (const rawLine of list) {
          const url = rawLine.split(",")[0]?.trim();
          if (url) validateRuleSourceUrl(url, locale, policy);
        }
      } else if (client === "loon" && lower === "remote rule") {
        for (const rawLine of list) {
          const url = rawLine.split(",")[0]?.trim();
          if (url) validateRuleSourceUrl(url, locale, policy);
        }
      } else if (client === "shadowrocket" && lower === "rule") {
        for (const rawLine of list) {
          const parts = rawLine.split(",");
          if (/^rule-set$/i.test(parts[0]?.trim() || "") && parts[1]?.trim()) {
            validateRuleSourceUrl(parts[1].trim(), locale, policy);
          }
        }
      } else if (client === "shadowrocket" && lower === "remote rule") {
        for (const rawLine of list) {
          const parts = rawLine.split(",");
          const url = /^rule-set$/i.test(parts[0]?.trim() || "")
            ? parts[1]?.trim()
            : parts[0]?.trim();
          if (url) validateRuleSourceUrl(url, locale, policy);
        }
      } else if (client === "quantumultx" && lower === "server_remote") {
        for (const rawLine of list) {
          const url = rawLine.split(",")[0]?.trim();
          if (url) assertHttpUrl(url, remoteSubLabel, policy, locale);
        }
      } else if (
        (client === "loon" || client === "shadowrocket") &&
        lower === "remote proxy"
      ) {
        for (const rawLine of list) {
          const url = extractIniRemoteProxyUrl(rawLine);
          if (url) assertHttpUrl(url, remoteSubLabel, policy, locale);
        }
      } else if (client === "shadowrocket" && lower === "general") {
        for (const rawLine of list) {
          const match = /^update-url\s*=\s*(.+)$/i.exec(rawLine.trim());
          const url = match?.[1]?.trim();
          if (url) {
            assertHttpUrl(url, remoteResLabel, policy, locale);
          }
        }
      } else if (
        client === "quantumultx" &&
        (lower === "rewrite_remote" || lower === "http_backend")
      ) {
        for (const rawLine of list) {
          const url = rawLine.split(",")[0]?.trim();
          if (url && URL_SCHEME_RE.test(url)) {
            assertHttpUrl(url, remoteResLabel, policy, locale);
          }
        }
      } else if (
        (client === "loon" && (lower === "script" || lower === "remote script")) ||
        (client === "shadowrocket" && lower === "script")
      ) {
        for (const rawLine of list) {
          const scriptPath = extractScriptPathUrl(rawLine);
          if (scriptPath && URL_SCHEME_RE.test(scriptPath)) {
            assertHttpUrl(scriptPath, remoteResLabel, policy, locale);
          }
          if (!scriptPath) {
            const directUrl = extractIniRemoteProxyUrl(rawLine);
            if (directUrl && URL_SCHEME_RE.test(directUrl)) {
              assertHttpUrl(directUrl, remoteResLabel, policy, locale);
            }
          }
        }
      } else if (
        (client === "loon" && (lower === "plugin" || lower === "remote rewrite")) ||
        (client === "shadowrocket" && (lower === "module" || lower === "plugin"))
      ) {
        for (const rawLine of list) {
          const url = extractIniRemoteProxyUrl(rawLine);
          if (url && URL_SCHEME_RE.test(url)) {
            assertHttpUrl(url, remoteResLabel, policy, locale);
          }
        }
      }
    }
  }
  return {
    text: text.trimEnd() + "\n",
    extension: CLIENTS[client].ext,
  };
}
