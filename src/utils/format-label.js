import { getLocale, tx } from "../shared/i18n.js";
import { ruleTypeLabel, uid } from "../shared/model.js";

export function splitFieldLabel(text) {
  const str = String(text ?? "");
  const match = str.match(
    /^(.*?)\s*·\s*([A-Za-z\[(][A-Za-z0-9._\-\s&/()\[\]]*?)(（[^）]*）)?$/,
  );
  if (
    !match ||
    !match[1].trim() ||
    !/[A-Za-z]/.test(match[2]) ||
    (!/[一-鿿]/.test(match[1] + (match[3] || "")) && !/^[a-z\[]/.test(match[2]))
  )
    return null;
  return {
    main: match[1].trim(),
    key: match[2].trim(),
    tail: match[3] || "",
  };
}

export function plainLabel(text) {
  const parts = splitFieldLabel(text);
  if (!parts) return String(text ?? "");
  return parts.main + parts.tail + " " + parts.key;
}

function firstLine(value) {
  return (
    String(value ?? "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) || ""
  );
}

const JSON_RULE_ACTION_KEYS = new Set([
  "action",
  "outbound",
  "server",
  "outboundTag",
  "balancerTag",
  "method",
  "no_drop",
  "sniffer",
  "timeout",
  "strategy",
  "override_address",
  "override_port",
  "network_strategy",
  "fallback_delay",
  "udp_timeout",
  "rcode",
  "answer",
  "disable_cache",
  "disable_optimistic_cache",
  "rewrite_ttl",
  "client_subnet",
  "type",
  "mode",
  "rules",
]);

function parseJsonCandidate(raw) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed || (trimmed[0] !== "{" && trimmed[0] !== "[")) return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object") return null;
    return parsed;
  } catch {
    return null;
  }
}

function formatConditionVal(v) {
  if (Array.isArray(v)) return v.map((x) => String(x)).join(", ");
  if (typeof v === "boolean") return v ? "true" : "false";
  return String(v ?? "");
}

function summarizeJsonRuleConditions(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return "";
  if (obj.type === "logical" && Array.isArray(obj.rules)) {
    const joiner = String(obj.mode || "and").toLowerCase() === "or" ? " | " : " & ";
    return obj.rules
      .map((sub) => summarizeJsonRuleConditions(sub))
      .filter(Boolean)
      .join(joiner);
  }
  const parts = [];
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || JSON_RULE_ACTION_KEYS.has(k)) continue;
    if (typeof v === "boolean") {
      parts.push(v ? k : `${k}: false`);
    } else if (typeof v === "object" && !Array.isArray(v)) {
      parts.push(k);
    } else {
      parts.push(`${k}: ${formatConditionVal(v)}`);
    }
  }
  return parts.join(", ");
}

function extractJsonRuleTarget(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return "";
  if (obj.outbound) return String(obj.outbound);
  if (obj.balancerTag) return String(obj.balancerTag);
  if (obj.outboundTag) return String(obj.outboundTag);
  const act = typeof obj.action === "string" ? obj.action.trim() : "";
  if (act === "reject") {
    return obj.method && obj.method !== "default" ? `reject · ${obj.method}` : "reject";
  }
  if ((act === "route" || act === "evaluate") && obj.server) {
    return act === "route" ? String(obj.server) : `${act} -> ${obj.server}`;
  }
  if (act) return act;
  if (obj.server) return String(obj.server);
  return "";
}

function extractTextRuleTarget(line) {
  const trimmed = String(line || "").trim();
  if (!trimmed || /^[#;\[]/.test(trimmed)) return "";
  let depth = 0;
  let lastComma = -1;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === "(") depth++;
    else if (ch === ")" && depth > 0) depth--;
    else if (ch === "," && depth === 0) lastComma = i;
  }
  if (lastComma < 0) return "";
  let tail = trimmed.slice(lastComma + 1).trim();
  if (tail.toLowerCase() === "no-resolve") {
    const prev = trimmed.slice(0, lastComma);
    let prevComma = -1;
    depth = 0;
    for (let i = 0; i < prev.length; i++) {
      const ch = prev[i];
      if (ch === "(") depth++;
      else if (ch === ")" && depth > 0) depth--;
      else if (ch === "," && depth === 0) prevComma = i;
    }
    if (prevComma < 0) return "";
    tail = prev.slice(prevComma + 1).trim();
  }
  return tail && !/[=()]/.test(tail) ? tail : "";
}

function summarizeJsonRuleTitle(parsed, kind, locale) {
  const obj = Array.isArray(parsed) ? parsed.find((x) => x && typeof x === "object") : parsed;
  if (!obj || typeof obj !== "object") return "";
  if (obj.type === "logical") {
    const mode = String(obj.mode || "and").toUpperCase();
    return `logical (${mode})`;
  }
  const cond = summarizeJsonRuleConditions(obj);
  if (cond) return cond;
  if (obj.action) return String(obj.action);
  return kind === "dns.rules"
    ? tx("自定义 DNS 规则", "Custom DNS Rule", locale)
    : tx("自定义配置", "Custom Config", locale);
}

export function customRuleMeta(item, client = "clash", kind = "rules", locale = getLocale()) {
  const parsed = parseJsonCandidate(item?.values);
  if (parsed) {
    const obj = Array.isArray(parsed) ? parsed.find((x) => x && typeof x === "object") : parsed;
    if (obj && typeof obj === "object") {
      const countSuffix = Array.isArray(parsed) && parsed.length > 1 ? ` (+${parsed.length - 1})` : "";
      const cond = summarizeJsonRuleConditions(obj);
      const targetBadge = extractJsonRuleTarget(obj);
      return {
        preview: cond ? cond + countSuffix : countSuffix.trim(),
        targetBadge,
      };
    }
  }
  const first = firstLine(
    String(item?.values ?? "")
      .split(/\r?\n/)
      .filter((line) => !/^\s*(?:\[[^\]]+\]\s*$|[#;])/.test(line))
      .join("\n"),
  );
  return {
    preview: first,
    targetBadge: extractTextRuleTarget(first),
  };
}

export function ruleDisplayName(item, client = "clash", kind = "rules", locale = getLocale()) {
  const name = String(item?.name ?? "").trim();
  if (name) return name;
  if (kind === "dns.policies" || kind === "dns.proxyPolicies")
    return firstLine(item.domains) || firstLine(item.servers) || tx("未指定域名", "Unspecified Domain", locale);
  if (kind === "dns.rules") {
    if (item.type === "custom") {
      const parsed = parseJsonCandidate(item.values);
      if (parsed) return summarizeJsonRuleTitle(parsed, kind, locale);
      const line = firstLine(item.values);
      return (line && line !== "{" && line !== "[") ? line : tx("自定义 DNS 规则", "Custom DNS Rule", locale);
    }
    return firstLine(item.values) || item.type || tx("DNS 规则", "DNS Rule", locale);
  }
  if (item.type === "ruleset") {
    const source = item.sources?.[0];
    return source?.name || source?.tag || source?.path || source?.url || tx("规则集", "Ruleset", locale);
  }
  if (item.type === "custom") {
    const parsed = parseJsonCandidate(item.values);
    if (parsed) return summarizeJsonRuleTitle(parsed, kind, locale);
    const line = firstLine(item.values);
    return (line && line !== "{" && line !== "[") ? line : tx("自定义配置", "Custom Config", locale);
  }
  if (item.type === "all") return tx("全部流量", "All Traffic", locale);
  const native = item.nativeRule;
  return (
    firstLine(item.values) ||
    firstLine(
      native?.value ||
        native?.protocol ||
        native?.clash_mode ||
        native?.network ||
        native?.raw,
    ) ||
    (native?.ip_is_private
      ? tx("私有 IP", "Private IP", locale)
      : item.type
        ? ruleTypeLabel(item.type, client, locale)
        : tx("分流规则", "Routing Rule", locale))
  );
}

export const fragmentDisplayName = (item, locale = getLocale()) => {
  const explicit = String(item?.name ?? "").trim();
  if (explicit) return explicit;
  const parsed = parseJsonCandidate(item?.values);
  if (parsed && !Array.isArray(parsed)) {
    const tag = String(parsed.tag || parsed.name || "").trim();
    if (tag) return tag;
    const kind = String(parsed.type || parsed.protocol || "").trim();
    if (kind) return kind;
  }
  const line =
    firstLine(
      String(item?.values ?? "")
        .split(/\r?\n/)
        .filter((l) => !/^\s*(?:\[[^\]]+\]\s*$|[#;])/.test(l))
        .join("\n"),
    ) || firstLine(item?.values);
  return (line && line !== "{" && line !== "[") ? line : tx("自定义配置", "Custom Config", locale);
};

export const newConfigFragment = (values = "", name = "") => ({
  id: uid(),
  name,
  values,
});

export function withAddRow(items, addPos, keyOf) {
  const list = (items || []).map((item, idx) => ({
    isAdd: false,
    item,
    idx,
    key: keyOf(item, idx),
  }));
  const pos = Math.max(0, Math.min(list.length, addPos ?? 0));
  list.splice(pos, 0, { isAdd: true, key: "__add_row__" });
  return list;
}
