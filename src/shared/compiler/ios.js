import { getLocale, tx } from "../i18n.js";
import {
  CLIENTS,
  SUBSCRIPTION_MANUAL_ID,
  excludesSubscriptionNodes,
  fileTag,
  isEntryEnabled,
  lines,
} from "../model.js";
import {
  atom as sharedAtom,
  customRules,
  groupIncludedSubscriptions,
  groupSources,
  line as sharedLine,
  matchGroupNodes,
  members,
  optInt,
  parseDurationSeconds,
  ruleMap,
  sectionError,
  triBool,
} from "./shared.js";

const QX_POLICY_OUTPUT_MAP = {
  select: "static",
  fallback: "available",
  "load-balance": "round-robin",
  "url-test": "url-latency-benchmark",
};
const QX_BENCHMARK_POLICY_TYPES = new Set(["fallback", "load-balance", "url-test"]);

export function remoteNodeFilter(g) {
  const nativeFilter = (g?.sourceMeta || [])
    .find((value) => /^(?:server-tag-regex|policy-regex-filter)\s*=/i.test(value))
    ?.replace(/^(?:server-tag-regex|policy-regex-filter)\s*=/i, "")
    .replaceAll("\\x2C", ",");
  const include = String(g?.filter !== undefined ? g.filter : nativeFilter || "").trim();
  const exclude = String(g?.excludeFilter || "").trim();
  if (!exclude) return include;
  const scoped = (pattern) => pattern.replace(/^\(\?([ims]+)\)(.*)$/s, "(?$1:$2)");
  return "^" + (include ? "(?=.*(?:" + scoped(include) + "))" : "") +
    "(?!.*(?:" + scoped(exclude) + ")).*$";
}

function safeIniLines(text, label, locale = getLocale()) {
  const out = [];
  for (const raw of String(text || "").split(/\r\n|\r|\n/)) {
    const trimmed = raw.replace(/\r/g, "").trim();
    if (!trimmed) continue;
    if (/^\[.*\]$/.test(trimmed)) {
      throw sectionError(
        "dns",
        tx(
          label + "不能包含配置段标题：" + trimmed,
          label + " cannot contain a section header: " + trimmed,
          locale,
        ),
      );
    }
    out.push(trimmed);
  }
  return out;
}

export function iniRemoteSubscriptions(
  remoteSubscriptions = [],
  client,
  groups = [],
  localNodes = [],
  remoteProviders = {},
  locale = getLocale(),
) {
  const line = (v, zh, en) => sharedLine(v, zh ? tx(zh, en, locale) : undefined, locale);
  const q = client === "quantumultx";
  const optsMap =
    remoteProviders && typeof remoteProviders === "object" && !Array.isArray(remoteProviders)
      ? remoteProviders
      : {};
  const usedNames = new Set([
    ...(groups || []).map((group) => group?.name),
    ...(localNodes || []).map((node) => node?.name || node?.tag),
    ...(q ? ["proxy", "direct", "reject"] : ["PROXY", "DIRECT", "REJECT"]),
  ]);
  function availableTag(base) {
    let tag = base;
    for (let suffix = 2; usedNames.has(tag); suffix++) tag = base + "-" + suffix;
    usedNames.add(tag);
    return tag;
  }
  return {
    availableTag,
    remoteProxies: (remoteSubscriptions || []).map((source, index) => {
      const name = line(source.name || source.id, "订阅名称", "Subscription name").trim() || "订阅 " + (index + 1);
      const label = name.replaceAll(",", "，").replaceAll("=", "＝");
      const tag = !q && /^(?:[#;\[]|\/\/)/.test(label) ? "订阅 " + label : label;
      const options =
        Object.hasOwn(optsMap, source.id) &&
        optsMap[source.id] &&
        typeof optsMap[source.id] === "object"
          ? optsMap[source.id]
          : {};
      return { ...source, tag: availableTag(tag), options };
    }),
  };
}

export function formatIniRemoteProxyLine(entry, client, locale = getLocale()) {
  const line = (v, zh, en) => sharedLine(v, zh ? tx(zh, en, locale) : undefined, locale);
  const atom = (v, zh, en) => sharedAtom(v, zh ? tx(zh, en, locale) : undefined, locale);
  const q = client === "quantumultx";
  const opt = entry?.options || {};
  const extras = String(opt.extraParams || "")
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean);
  const enabled = opt.enabled === false ? "false" : "true";

  if (q) {
    const parts = [
      line(entry.url, "远程订阅地址", "Remote subscription URL").replaceAll(",", "%2C"),
      "tag=" + entry.tag,
    ];
    if (optInt(opt.updateInterval) !== undefined) {
      parts.push("update-interval=" + optInt(opt.updateInterval));
    }
    if (triBool(opt.optParser) !== undefined) {
      parts.push("opt-parser=" + triBool(opt.optParser));
    }
    if (String(opt.imgUrl || "").trim()) {
      parts.push("img-url=" + line(String(opt.imgUrl).trim(), "图标地址", "Icon URL").replaceAll(",", "%2C"));
    }
    if (String(opt.viaInterface || "").trim()) {
      parts.push("via-interface=" + atom(String(opt.viaInterface).trim(), "出口接口", "Outbound interface"));
    }
    if (triBool(opt.udpRelay) !== undefined) {
      parts.push("udp-relay=" + triBool(opt.udpRelay));
    }
    if (triBool(opt.fastOpen) !== undefined) {
      parts.push("fast-open=" + triBool(opt.fastOpen));
    }
    if (String(opt.serverTagRegex || "").trim()) {
      parts.push(
        "server-tag-regex=" +
          line(String(opt.serverTagRegex).trim(), "节点过滤正则", "Node filter regex").replaceAll(",", "\\x2C"),
      );
    }
    for (const extra of extras) parts.push(line(extra, "远程代理参数", "Remote proxy parameter"));
    parts.push("enabled=" + enabled);
    return parts.join(", ");
  }

  const parts = [
    line(entry.url, "远程订阅地址", "Remote subscription URL").replaceAll(",", "%2C"),
  ];
  if (triBool(opt.udp) !== undefined) parts.push("udp=" + triBool(opt.udp));
  if (triBool(opt.fastOpen) !== undefined) parts.push("fast-open=" + triBool(opt.fastOpen));
  if (triBool(opt.vmessAead) !== undefined) parts.push("vmess-aead=" + triBool(opt.vmessAead));
  if (triBool(opt.blockQuic) !== undefined) parts.push("block-quic=" + triBool(opt.blockQuic));
  if (triBool(opt.parserEnabled) !== undefined) {
    parts.push("parser-enabled=" + triBool(opt.parserEnabled));
  }
  if (String(opt.imgUrl || "").trim()) {
    parts.push("img-url=" + line(String(opt.imgUrl).trim(), "图标地址", "Icon URL").replaceAll(",", "%2C"));
  }
  for (const extra of extras) parts.push(line(extra, "远程代理参数", "Remote proxy parameter"));
  parts.push("enabled=" + enabled);
  return entry.tag + " = " + parts.join(", ");
}

function setMetaOption(metaList, key, val) {
  const re = new RegExp("^" + key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*=", "i");
  const idx = metaList.findIndex((item) => re.test(item));
  if (val === undefined || val === null || val === "") {
    if (idx >= 0) metaList.splice(idx, 1);
    return;
  }
  const entry = key + "=" + val;
  if (idx >= 0) metaList[idx] = entry;
  else metaList.push(entry);
}

function buildIniGroupLine(
  g, c, client, policy,
  { allowEmpty = false, mode, remote = [], addLoonFilter, filterTag, locale = getLocale() } = {},
) {
  const line = (v, zh, en) => sharedLine(v, zh ? tx(zh, en, locale) : undefined, locale);
  const atom = (v, zh, en) => sharedAtom(v, zh ? tx(zh, en, locale) : undefined, locale);
  const q = client === "quantumultx";
  const subIds = groupIncludedSubscriptions(g);
  const selected = groupSources(g, remote);
  const metaList = [...(g.sourceMeta || [])].filter((item) => String(item || "").trim());
  const filter = remoteNodeFilter(g);
  const localMatched = matchGroupNodes(g, c.nodes, undefined, locale);
  const mem = members(g, c, locale).map(policy);
  const hasSubs = subIds.length > 0;
  const hasRemoteMembers = selected.length > 0;

  if (client === "loon") {
    if (selected.length) {
      const labels = selected.map((source) => source.tag);
      if (filter) {
        addLoonFilter(
          filterTag + " = NameRegex," + labels.join(",") +
          ",FilterKey=\"" + line(filter, "节点过滤表达式", "Node filter expression").replaceAll("\"", "\\\"") + "\"",
        );
        mem.unshift(filterTag);
      } else {
        mem.unshift(...labels);
      }
    } else if (mode === "template" && hasSubs && filter && !localMatched.length) {
      addLoonFilter(
        filterTag + " = NameRegex, FilterKey = \"" +
        line(filter, "节点过滤表达式", "Node filter expression").replaceAll("\"", "\\\"") + "\"",
      );
      mem.push(filterTag);
    }
  }

  const intervalSec = parseDurationSeconds(g.interval);
  if (q) {
    setMetaOption(metaList, "resource-tag-regex", "");
    setMetaOption(metaList, "server-tag-regex", "");
    if (selected.length) {
      const tags = selected.map(({ tag }) => tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
      setMetaOption(metaList, "resource-tag-regex", "^(?:" + tags.join("|") + ")$");
      if (filter) setMetaOption(metaList, "server-tag-regex", line(filter, "节点过滤表达式", "Node filter expression").replaceAll(",", "\\x2C"));
    } else if (mode === "template" && hasSubs && filter && !localMatched.length) {
      setMetaOption(metaList, "server-tag-regex", line(filter, "节点过滤表达式", "Node filter expression").replaceAll(",", "\\x2C"));
    }
    const qxType = Object.hasOwn(QX_POLICY_OUTPUT_MAP, g.type)
      ? QX_POLICY_OUTPUT_MAP[g.type]
      : atom(String(g.type || "static").trim(), "策略组类型", "Policy group type");
    if (QX_BENCHMARK_POLICY_TYPES.has(g.type)) {
      if (intervalSec !== undefined) setMetaOption(metaList, "check-interval", intervalSec);
      if (g.type === "url-test") {
        setMetaOption(metaList, "tolerance", "");
        if (optInt(g.tolerance) !== undefined)
          setMetaOption(metaList, "tolerance", optInt(g.tolerance));
      }
    }
    const hasRegex = metaList.some((x) => /^(?:resource|server)-tag-regex\s*=/i.test(x));
    if (!mem.length && hasSubs && !hasRegex && !hasRemoteMembers && (mode !== "full" || !filter))
      mem.push("proxy");
    if (!mem.length && !hasRegex && !hasRemoteMembers && !allowEmpty)
      throw sectionError("groups", tx("策略组 " + g.name + " 没有成员", "Policy group \"" + g.name + "\" has no members", locale));
    const meta = metaList.join(", ");
    return (
      qxType +
      "=" +
      atom(g.name, "组名", "Group name") +
      (mem.length ? ", " + mem.join(", ") : "") +
      (meta ? ", " + meta : "")
    );
  }

  // Loon & Shadowrocket
  const clientManagedSubs = excludesSubscriptionNodes(client, c);
  const hasClientSubs = subIds.some((id) => id !== SUBSCRIPTION_MANUAL_ID);
  setMetaOption(metaList, "policy-regex-filter", "");
  if (
    client === "shadowrocket" &&
    filter &&
    ((mode === "template" && hasSubs && !localMatched.length) ||
      (clientManagedSubs && hasClientSubs))
  ) {
    setMetaOption(
      metaList,
      "policy-regex-filter",
      line(filter, "节点过滤表达式", "Node filter expression").replaceAll(",", "\\x2C"),
    );
  }
  const hasFilterMeta = metaList.some((x) => /^policy-regex-filter\s*=/i.test(x));
  if (
    !mem.length &&
    hasSubs &&
    !hasFilterMeta &&
    !hasRemoteMembers &&
    (mode !== "full" || !filter || (clientManagedSubs && hasClientSubs))
  )
    mem.push("PROXY");
  if (!mem.length && !hasFilterMeta && !hasRemoteMembers && !allowEmpty)
    throw sectionError("groups", tx("策略组 " + g.name + " 没有成员", "Policy group \"" + g.name + "\" has no members", locale));

  const opts = [];
  if (g.type !== "select") {
    setMetaOption(metaList, "url", "");
    setMetaOption(metaList, "interval", "");
    if (g.type === "url-test") setMetaOption(metaList, "tolerance", "");
    opts.push("url=" + line(g.url || "https://www.gstatic.com/generate_204"));
    opts.push("interval=" + (intervalSec ?? 300));
    if (g.type === "url-test" && optInt(g.tolerance) !== undefined)
      opts.push("tolerance=" + optInt(g.tolerance));
  }
  for (const item of metaList) opts.push(line(item, "策略组参数", "Policy group parameter"));

  return (
    atom(g.name, "组名", "Group name") +
    " = " +
    g.type +
    (mem.length ? ", " + mem.join(", ") : "") +
    (opts.length ? ", " + opts.join(", ") : "")
  );
}

function buildIniRuleLines(r, client, q, policy, { disabled = false, locale = getLocale() } = {}) {
  const line = (v, zh, en) => sharedLine(v, zh ? tx(zh, en, locale) : undefined, locale);
  const atom = (v, zh, en) => sharedAtom(v, zh ? tx(zh, en, locale) : undefined, locale);
  const inline = [],
    remote = [];
  if (r.type === "custom") {
    try {
      inline.push(...customRules(r, client, locale));
    } catch (err) {
      if (!disabled) throw err;
      for (const rawLine of String(r.values || "")
        .split(/\r?\n/)
        .map((x) => x.trim())
        .filter(Boolean)) {
        inline.push(rawLine);
      }
    }
    return { inline, remote };
  }
  const target = policy(r.policy || "DIRECT");
  if (r.type === "ruleset") {
    for (const f of r.sources || []) {
      const url = line(f.url, "规则集地址", "Ruleset URL");
      const tag = line(f.tag || f.name || r.name || fileTag(f), "规则集标签", "Ruleset tag").replaceAll(",", "，");
      if (q) {
        const parts = [url, "tag=" + tag, "force-policy=" + atom(target, "策略", "Policy")];
        if (f.imgUrl) parts.push("img-url=" + line(f.imgUrl, "图标地址", "Icon URL"));
        if (optInt(f.updateInterval) !== undefined) parts.push("update-interval=" + optInt(f.updateInterval));
        if (typeof f.optParser === "boolean") parts.push("opt-parser=" + f.optParser);
        for (const extra of f.sourceMeta || []) if (extra) parts.push(line(extra, "规则集参数", "Ruleset parameter"));
        parts.push("enabled=" + (f.enabled === false ? "false" : "true"));
        remote.push(parts.join(", "));
      } else if (client === "loon") {
        const parts = [url, "policy=" + atom(target, "策略", "Policy"), "tag=" + tag];
        if (f.imgUrl) parts.push("img-url=" + line(f.imgUrl, "图标地址", "Icon URL"));
        if (optInt(f.updateInterval) !== undefined) parts.push("update-interval=" + optInt(f.updateInterval));
        for (const extra of f.sourceMeta || []) if (extra) parts.push(line(extra, "规则集参数", "Ruleset parameter"));
        parts.push("enabled=" + (f.enabled === false ? "false" : "true"));
        remote.push(parts.join(", "));
      } else {
        const entryLine =
          "RULE-SET," + url + "," + atom(target, "策略", "Policy") + (r.noResolve ? ",no-resolve" : "");
        inline.push(!disabled && f.enabled === false ? "# " + entryLine : entryLine);
      }
    }
    return { inline, remote };
  }
  if (q && r.type === "native" && r.nativeRule?.raw) {
    const parts = r.nativeRule.raw.split(",");
    if (parts.length >= 3) parts[2] = target;
    else parts[parts.length - 1] = target;
    inline.push(parts.join(","));
    return { inline, remote };
  }
  if (r.type === "native") {
    if (disabled) {
      if (r.nativeRule?.raw) inline.push(String(r.nativeRule.raw));
      return { inline, remote };
    }
    throw sectionError(
      "rules",
      tx(
        "「" +
          r.name +
          "」是 Quantumult X 原生规则，无法无损转换为 " +
          CLIENTS[client].name +
          "。",
        "\"" +
          r.name +
          "\" is a Quantumult X native rule and cannot be losslessly converted to " +
          CLIENTS[client].name +
          ".",
        locale,
      ),
    );
  }
  for (const value of lines(r.values)) {
    const types = q
        ? {
            domain: "host",
            domain_suffix: "host-suffix",
            domain_keyword: "host-keyword",
            ip_cidr: value.includes(":") ? "ip6-cidr" : "ip-cidr",
            port: "dest-port",
            geoip: "geoip",
            user_agent: "user-agent",
          }
        : ruleMap,
      kind =
        r.type === "ip_cidr" && !q && value.includes(":")
          ? "IP-CIDR6"
          : r.type === "port" && !q
            ? "DEST-PORT"
            : types[r.type];
    if (!kind) {
      if (disabled) {
        inline.push(r.type + "," + value + "," + target);
        continue;
      }
      throw sectionError(
        "rules",
        tx("当前客户端不支持规则类型：" + r.type, "Unsupported rule type for this client: " + r.type, locale),
      );
    }
    const emitNoResolve =
      !q &&
      ((r.type === "ip_cidr" && r.noResolve !== false) ||
        (r.type === "geoip" && r.noResolve === true));
    inline.push(
      kind +
        "," +
        atom(value, "规则值", "Rule value") +
        "," +
        atom(target, "策略", "Policy") +
        (emitNoResolve ? ",no-resolve" : ""),
    );
  }
  return { inline, remote };
}

export function iniConfig(
  c,
  client,
  rawConfig = null,
  remoteSubscriptions = [],
  mode = "template",
  locale = getLocale(),
) {
  const line = (v, zh, en) => sharedLine(v, zh ? tx(zh, en, locale) : undefined, locale);
  const q = client === "quantumultx",
    s = {},
    d = c.dns,
    m = c.mitm,
    gen = c.general || {},
    put = (k, v) =>
      (s[k] = v.filter((x) => x !== null && x !== undefined && x !== "")),
    policy = (x) =>
      q
        ? x === "DIRECT"
          ? "direct"
          : x === "REJECT"
            ? "reject"
            : x === "PROXY"
              ? "proxy"
              : x
        : x;
  const localNodes = c.nodes;
  const native = localNodes.map((n) => n._native || "").filter(Boolean);
  if (native.length !== localNodes.length)
    throw sectionError(
      "subscriptions",
      tx(
        "节点格式不匹配，请为当前客户端重新获取",
        "Node format mismatch; please re-fetch nodes for the current client",
        locale,
      ),
    );

  const { availableTag, remoteProxies } = iniRemoteSubscriptions(
    remoteSubscriptions,
    client,
    c.groups,
    localNodes,
    c.remoteProviders,
    locale,
  );
  const activeRemoteProxies = remoteProxies.filter((entry) => entry.options?.enabled !== false);
  const remoteFilters = [];
  const groups = [];
  const activeGroupByName = new Map(c.groups.map((group) => [group.name, group]));
  const rawGroups = rawConfig ? rawConfig.groups || [] : c.groups;
  for (const [idx, g] of rawGroups.entries()) {
    const active = rawConfig
      ? isEntryEnabled(rawConfig, "groups", g, idx) && activeGroupByName.has(g.name)
      : g.enabled !== false;
    const compiledGroup = active ? activeGroupByName.get(g.name) || g : g;
    const baseFilterTag = String(compiledGroup.filterTag || "").trim() || ("SubGraft-Filter-" + (idx + 1));
    const groupOptions = {
      mode,
      remote: activeRemoteProxies,
      addLoonFilter: (value) => remoteFilters.push(active ? value : "# " + value),
      filterTag: availableTag(baseFilterTag),
      locale,
    };
    if (active) {
      groups.push(buildIniGroupLine(compiledGroup, c, client, policy, groupOptions));
    } else if (!rawConfig || isEntryEnabled(rawConfig, "groups", g, idx) === false) {
      try {
        groups.push("# " + buildIniGroupLine(g, c, client, policy, { ...groupOptions, allowEmpty: true }));
      } catch {
        groups.push("# " + String(g?.name || g?.type || "group"));
      }
    }
  }

  const inline = [],
    remote = [];
  for (const [idx, r] of (rawConfig ? rawConfig.rules || [] : c.rules).entries()) {
    const active = rawConfig
      ? isEntryEnabled(rawConfig, "rules", r, idx)
      : r.enabled !== false;
    if (active) {
      const built = buildIniRuleLines(r, client, q, policy, { locale });
      for (const item of built.inline) inline.push(item);
      for (const item of built.remote) remote.push(item);
    } else {
      try {
        const built = buildIniRuleLines(r, client, q, policy, { disabled: true, locale });
        for (const item of built.inline) inline.push("# " + item);
        for (const item of built.remote) remote.push("# " + item);
      } catch {
        const fallback = String(r?.values || r?.name || "").trim();
        if (fallback) {
          for (const rawLine of fallback.split(/\r?\n/)) {
            if (rawLine.trim()) inline.push("# " + rawLine.trim());
          }
        }
      }
    }
  }
  inline.push((q ? "final," : "FINAL,") + policy(c.final));
  const csv = (v) => lines(v).join(", ");

  const disabledMitmHosts =
    rawConfig && m.enabled
      ? lines(rawConfig.mitm?.hostname).filter(
          (item, idx) => !isEntryEnabled(rawConfig, "mitm.hostnames", item, idx),
        )
      : [];

  if (q) {
    put("general", [
      "server_check_url = " +
        line(gen.serverCheckUrl || "https://www.gstatic.com/generate_204"),
      optInt(gen.serverCheckTimeout) !== undefined
        ? "server_check_timeout = " + optInt(gen.serverCheckTimeout)
        : null,
      gen.networkCheckUrl
        ? "network_check_url = " + line(gen.networkCheckUrl)
        : null,
      gen.serverCheckUserAgent
        ? "server_check_user_agent = " + line(gen.serverCheckUserAgent)
        : null,
      gen.dohUserAgent ? "doh_user_agent = " + line(gen.dohUserAgent) : null,
      gen.geoLocationChecker
        ? "geo_location_checker = " + line(gen.geoLocationChecker)
        : null,
      gen.resourceParserUrl
        ? "resource_parser_url = " + line(gen.resourceParserUrl)
        : null,
      gen.profileImgUrl ? "profile_img_url = " + line(gen.profileImgUrl) : null,
      gen.runningModeTrigger
        ? "running_mode_trigger = " + line(gen.runningModeTrigger)
        : null,
      gen.dnsRejectDomainBehavior && gen.dnsRejectDomainBehavior !== "loopback"
        ? "dns_reject_domain_behavior = " + line(gen.dnsRejectDomainBehavior)
        : null,
      gen.udpPolicyNotSupportedBehavior
        ? "udp_policy_not_supported_behavior = " +
          line(gen.udpPolicyNotSupportedBehavior)
        : null,
      gen.fallbackUdpPolicy
        ? "fallback_udp_policy = " + line(gen.fallbackUdpPolicy)
        : null,
      gen.icmpAutoReply ? "icmp_auto_reply = true" : null,
      csv(gen.dnsExclusionList)
        ? "dns_exclusion_list = " + csv(gen.dnsExclusionList)
        : null,
      csv(gen.excludedRoutes)
        ? "excluded_routes = " + csv(gen.excludedRoutes)
        : null,
      gen.udpWhitelist ? "udp_whitelist = " + line(gen.udpWhitelist) : null,
      gen.udpDropList ? "udp_drop_list = " + line(gen.udpDropList) : null,
      gen.ssidSuspendedList
        ? "ssid_suspended_list = " + line(gen.ssidSuspendedList)
        : null,
      gen.enhancedCompatibilitySsidList
        ? "enhanced_compatibility_ssid_list = " +
          line(gen.enhancedCompatibilitySsidList)
        : null,
    ]);
    const qxDnsServerLines = rawConfig
      ? lines(rawConfig.dns?.servers).map((x, idx) =>
          isEntryEnabled(rawConfig, "dns.textServers:dns.servers", x, idx)
            ? "server = " + line(x)
            : "# server = " + line(x),
        )
      : lines(d.servers).map((x) => "server = " + line(x));
    put("dns", [
      d.noSystem ? "no-system" : null,
      d.noIpv6 ? "no-ipv6" : null,
      d.preferDoh3 ? "prefer-doh3" : null,
      ...qxDnsServerLines,
      ...safeIniLines(d.doh, tx("DoH 服务器", "DoH server", locale), locale).map((x) => "doh-server = " + line(x)),
      ...safeIniLines(d.doq, tx("DoQ 服务器", "DoQ server", locale), locale).map((x) => "doq-server = " + line(x)),
      csv(d.circumventIpv4)
        ? "circumvent-ipv4-answer = " + csv(d.circumventIpv4)
        : null,
      csv(d.circumventIpv6)
        ? "circumvent-ipv6-answer = " + csv(d.circumventIpv6)
        : null,
      ...safeIniLines(d.policies, tx("DNS 策略", "DNS policy", locale), locale),
    ]);
    put("policy", groups);
    put("server_local", native);
    if (remoteProxies.length)
      put("server_remote", remoteProxies.map((entry) => formatIniRemoteProxyLine(entry, client, locale)));
    put("filter_remote", remote);
    put("filter_local", inline);
    if (m.enabled) {
      const hosts = lines(m.hostname).join(", ");
      put("mitm", [
        hosts ? "hostname = " + hosts : "hostname =",
        ...disabledMitmHosts.map((h) => "# hostname = " + line(h)),
        m.skipCertVerify ? "skip_validating_cert = true" : null,
        m.passphrase ? "passphrase = " + line(m.passphrase) : null,
        m.p12 ? "p12 = " + line(m.p12) : null,
      ]);
    }
  } else {
    const disabledDnsServers = rawConfig
      ? lines(rawConfig.dns?.servers).filter(
          (x, idx) =>
            !isEntryEnabled(rawConfig, "dns.textServers:dns.servers", x, idx),
        )
      : [];
    const dnsServerValue = csv(d.servers);
    const general =
      client === "loon"
        ? [
            ...(dnsServerValue ? ["dns-server = " + dnsServerValue] : []),
            ...disabledDnsServers.map((x) => "# dns-server = " + line(x)),
            "ip-mode = " + (d.ipMode || "v4-only"),
          ]
        : [
            ...(dnsServerValue ? ["dns-server = " + dnsServerValue] : []),
            ...disabledDnsServers.map((x) => "# dns-server = " + line(x)),
            "ipv6 = " + c.ipv6,
          ];
    if (client === "loon") {
      if (d.doh) general.push("doh-server = " + line(d.doh));
      if (d.doq) general.push("doq-server = " + line(d.doq));
      if (gen.interfaceMode) general.push("interface-mode = " + line(gen.interfaceMode));
      if (gen.sniSniffing) general.push("sni-sniffing = true");
      if (gen.disconnectOnPolicyChange)
        general.push("disconnect-on-policy-change = true");
      if (gen.domainRejectMode)
        general.push("domain-reject-mode = " + line(gen.domainRejectMode));
      if (gen.dnsRejectMode)
        general.push("dns-reject-mode = " + line(gen.dnsRejectMode));
      if (gen.udpFallbackMode)
        general.push("udp-fallback-mode = " + line(gen.udpFallbackMode));
      if (gen.allowUdpProxy === false) general.push("allow-udp-proxy = false");
      if (gen.allowWifiAccess) {
        general.push("allow-wifi-access = true");
        if (optInt(gen.wifiHttpPort) !== undefined)
          general.push("wifi-access-http-port = " + optInt(gen.wifiHttpPort));
        if (optInt(gen.wifiSocksPort) !== undefined)
          general.push(
            "wifi-access-socket5-port = " + optInt(gen.wifiSocksPort),
          );
      }
      if (gen.disableStun) general.push("disable-stun = true");
      if (gen.enableDnsHijack) general.push("enable-dns-hijack = true");
      if (csv(gen.hijackDns)) general.push("hijack-dns = " + csv(gen.hijackDns));
      if (gen.proxyTestUrl)
        general.push("proxy-test-url = " + line(gen.proxyTestUrl));
      if (gen.internetTestUrl)
        general.push("internet-test-url = " + line(gen.internetTestUrl));
      if (optInt(gen.testTimeout) !== undefined)
        general.push("test-timeout = " + optInt(gen.testTimeout));
      if (gen.resourceParser)
        general.push("resource-parser = " + line(gen.resourceParser));
      if (gen.ssidTrigger)
        general.push("ssid-trigger = " + line(gen.ssidTrigger));
      if (gen.geoipUrl) general.push("geoip-url = " + line(gen.geoipUrl));
      if (gen.ipasnUrl) general.push("ipasn-url = " + line(gen.ipasnUrl));
      if (csv(gen.skipProxy)) general.push("skip-proxy = " + csv(gen.skipProxy));
      if (csv(gen.bypassTun)) general.push("bypass-tun = " + csv(gen.bypassTun));
      if (csv(gen.realIp)) general.push("real-ip = " + csv(gen.realIp));
    }
    if (client === "shadowrocket") {
      if (csv(d.fallback)) general.push("fallback-dns-server = " + csv(d.fallback));
      if (rawConfig) {
        for (const [idx, x] of lines(rawConfig.dns?.fallback).entries()) {
          if (!isEntryEnabled(rawConfig, "dns.textServers:dns.fallback", x, idx))
            general.push("# fallback-dns-server = " + line(x));
        }
      }
      if (d.dnsFallbackSystem) general.push("dns-fallback-system = true");
      else if (d.dnsFallbackSystem === false) general.push("dns-fallback-system = false");
      if (d.dnsDirectSystem) general.push("dns-direct-system = true");
      else if (d.dnsDirectSystem === false) general.push("dns-direct-system = false");
      if (d.dnsDirectFallbackProxy)
        general.push("dns-direct-fallback-proxy = true");
      else if (d.dnsDirectFallbackProxy === false)
        general.push("dns-direct-fallback-proxy = false");
      if (gen.preferIpv6) general.push("prefer-ipv6 = true");
      if (gen.bypassSystem === false) general.push("bypass-system = false");
      if (gen.icmpAutoReply === false) general.push("icmp-auto-reply = false");
      if (gen.alwaysRejectUrlRewrite)
        general.push("always-reject-url-rewrite = true");
      if (gen.useLocalHostItemForProxy)
        general.push("use-local-host-item-for-proxy = true");
      if (gen.proxyTestUrl)
        general.push("proxy-test-url = " + line(gen.proxyTestUrl));
      if (gen.internetTestUrl)
        general.push("internet-test-url = " + line(gen.internetTestUrl));
      if (optInt(gen.testTimeout) !== undefined)
        general.push("test-timeout = " + optInt(gen.testTimeout));
      if (optInt(gen.resourceTimeout) !== undefined)
        general.push("resource-timeout = " + optInt(gen.resourceTimeout));
      if (gen.autoUpdate) general.push("auto-update = true");
      if (gen.updateUrl) general.push("update-url = " + line(gen.updateUrl));
      if (csv(gen.skipProxy)) general.push("skip-proxy = " + csv(gen.skipProxy));
      if (csv(gen.bypassTun)) general.push("bypass-tun = " + csv(gen.bypassTun));
      if (csv(gen.tunExcludedRoutes))
        general.push("tun-excluded-routes = " + csv(gen.tunExcludedRoutes));
      if (csv(gen.tunIncludedRoutes))
        general.push("tun-included-routes = " + csv(gen.tunIncludedRoutes));
      if (csv(gen.alwaysRealIp))
        general.push("always-real-ip = " + csv(gen.alwaysRealIp));
      if (csv(gen.hijackDns)) general.push("hijack-dns = " + csv(gen.hijackDns));
      if (csv(gen.dnsHijack)) general.push("dns-hijack = " + csv(gen.dnsHijack));
      if (csv(gen.privateIpAnswer))
        general.push("private-ip-answer = " + csv(gen.privateIpAnswer));
      if (gen.blockQuic) general.push("block-quic = " + line(gen.blockQuic));
      if (gen.udpPolicyNotSupportedBehaviour)
        general.push(
          "udp-policy-not-supported-behaviour = " +
            line(gen.udpPolicyNotSupportedBehaviour),
        );
    }
    put("General", general);
    put("Proxy", native);
    if (client === "loon" && remoteProxies.length)
      put("Remote Proxy", remoteProxies.map((entry) => formatIniRemoteProxyLine(entry, client, locale)));
    if (remoteFilters.length) put("Remote Filter", remoteFilters);
    put("Proxy Group", groups);
    put("Rule", inline);
    if (remote.length) put("Remote Rule", remote);
    const hostLines = safeIniLines(d.hosts, "Hosts", locale);
    if (hostLines.length) put("Host", hostLines);
    if (m.enabled) {
      const hosts = lines(m.hostname).join(", ");
      put(client === "loon" ? "MitM" : "MITM", [
        "enable = true",
        m.h2 ? "h2 = true" : null,
        m.skipCertVerify ? "skip-server-cert-verify = true" : null,
        m.p12 ? "ca-p12 = " + line(m.p12) : null,
        m.passphrase ? "ca-passphrase = " + line(m.passphrase) : null,
        hosts ? "hostname = " + hosts : "hostname =",
        ...disabledMitmHosts.map((h) => "# hostname = " + line(h)),
      ]);
    }
  }
  return (
    Object.entries(s)
      .map(([k, v]) => "[" + k + "]\n" + v.join("\n"))
      .join("\n\n") + "\n"
  );
}
