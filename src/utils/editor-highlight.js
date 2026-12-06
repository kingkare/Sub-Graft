const RULE_KEYWORDS = new Set([
  "DOMAIN",
  "DOMAIN-SUFFIX",
  "DOMAIN-KEYWORD",
  "DOMAIN-REGEX",
  "DOMAIN-SET",
  "DOMAIN-WILDCARD",
  "GEOSITE",
  "GEOIP",
  "IP-CIDR",
  "IP-CIDR6",
  "IP-ASN",
  "IP-SUFFIX",
  "SRC-IP-CIDR",
  "SRC-IP",
  "SRC-PORT",
  "SRC-GEOIP",
  "DST-PORT",
  "DEST-PORT",
  "IN-PORT",
  "IN-TYPE",
  "IN-USER",
  "IN-NAME",
  "PROCESS-NAME",
  "PROCESS-PATH",
  "PROCESS-NAME-REGEX",
  "PROCESS-PATH-REGEX",
  "UID",
  "NETWORK",
  "DSCP",
  "RULE-SET",
  "SUB-RULE",
  "AND",
  "OR",
  "NOT",
  "MATCH",
  "FINAL",
  "URL-REGEX",
  "USER-AGENT",
  "PROTOCOL",
  "SCRIPT",
  "HOST",
  "HOST-SUFFIX",
  "HOST-KEYWORD",
  "HOST-WILDCARD",
  "IP6-CIDR",
]);

const CONF_MODIFIERS = new Set([
  "no-resolve",
  "no-ipv6",
  "no-system",
  "prefer-doh3",
  "event-interaction",
  "http-request",
  "http-response",
  "network-changed",
  "cron",
]);

const YAML_BOOL_RE = /^(?:true|false|null|yes|no|on|off|~)$/i;
const YAML_NUM_RE =
  /^[+-]?(?:0x[0-9a-fA-F_]+|0o[0-7_]+|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?)$/;
const JSON_NUM_RE = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const CONF_NUM_RE = /^[+-]?\d+(?:\.\d+)?$/;
const URL_RE = /^(?:https?|tls|quic|h3|udp|tcp|dhcp|system|rcode|ws|wss):\/\//i;

function isWs(ch) {
  return ch === " " || ch === "\t" || ch === "\r";
}

function pushToken(out, type, text) {
  if (!text) return;
  const last = out.length ? out[out.length - 1] : null;
  if (last && last.type === type) {
    last.text += text;
  } else {
    out.push({ type, text });
  }
}

function scanQuoted(line, start, quote) {
  const len = line.length;
  let i = start + 1;
  while (i < len) {
    const ch = line[i];
    if (quote === '"' && ch === "\\") {
      i += 2;
      continue;
    }
    if (quote === "'" && ch === "'" && line[i + 1] === "'") {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    i++;
  }
  return len;
}

function skipWs(line, start) {
  const len = line.length;
  let i = start;
  while (i < len && isWs(line[i])) i++;
  return i;
}

function skipJsonWsAndBlockComments(line, start) {
  const len = line.length;
  let i = start;
  while (i < len) {
    i = skipWs(line, i);
    if (line[i] === "/" && line[i + 1] === "*") {
      const close = line.indexOf("*/", i + 2);
      if (close < 0) return len;
      i = close + 2;
      continue;
    }
    break;
  }
  return i;
}

function tokenizeJsonLine(line, prevState = false) {
  let inBlockComment = Boolean(prevState);
  const len = line.length;
  const tokens = [];
  let i = 0;

    while (i < len) {
      if (inBlockComment) {
        const end = line.indexOf("*/", i);
        if (end < 0) {
          pushToken(tokens, "comment", line.slice(i));
          i = len;
        } else {
          pushToken(tokens, "comment", line.slice(i, end + 2));
          inBlockComment = false;
          i = end + 2;
        }
        continue;
      }

      const ch = line[i];
      if (isWs(ch)) {
        const next = skipWs(line, i);
        pushToken(tokens, "plain", line.slice(i, next));
        i = next;
        continue;
      }

      if (ch === "/" && line[i + 1] === "/") {
        pushToken(tokens, "comment", line.slice(i));
        break;
      }

      if (ch === "/" && line[i + 1] === "*") {
        const end = line.indexOf("*/", i + 2);
        if (end < 0) {
          pushToken(tokens, "comment", line.slice(i));
          inBlockComment = true;
          break;
        }
        pushToken(tokens, "comment", line.slice(i, end + 2));
        i = end + 2;
        continue;
      }

      if (ch === '"') {
        const end = scanQuoted(line, i, '"');
        const after = skipJsonWsAndBlockComments(line, end);
        const type = line[after] === ":" ? "key" : "string";
        pushToken(tokens, type, line.slice(i, end));
        i = end;
        continue;
      }

      if (
        ch === "{" ||
        ch === "}" ||
        ch === "[" ||
        ch === "]" ||
        ch === "," ||
        ch === ":"
      ) {
        pushToken(tokens, "punct", ch);
        i++;
        continue;
      }

      if (
        (ch >= "0" && ch <= "9") ||
        (ch === "-" && line[i + 1] >= "0" && line[i + 1] <= "9")
      ) {
        JSON_NUM_RE.lastIndex = i;
        const m = JSON_NUM_RE.exec(line);
        if (m) {
          const end = i + m[0].length;
          const after = line[end];
          if (
            end === len ||
            isWs(after) ||
            after === "," ||
            after === "}" ||
            after === "]" ||
            after === "/" ||
            after === ":"
          ) {
            pushToken(tokens, "number", m[0]);
            i = end;
            continue;
          }
        }
      }

      if (ch === "t" || ch === "f" || ch === "n") {
        const kw =
          line.startsWith("true", i)
            ? "true"
            : line.startsWith("false", i)
              ? "false"
              : line.startsWith("null", i)
                ? "null"
                : "";
        if (kw) {
          const end = i + kw.length;
          const after = line[end];
          if (end === len || !/[A-Za-z0-9_$]/.test(after)) {
            pushToken(tokens, "boolean", kw);
            i = end;
            continue;
          }
        }
      }

      let end = i + 1;
      while (
        end < len &&
        !isWs(line[end]) &&
        !'"{}[],:/'.includes(line[end])
      ) {
        end++;
      }
      pushToken(tokens, "plain", line.slice(i, end));
      i = end;
    }

  return { tokens, state: inBlockComment };
}

function findYamlMappingColon(line, start) {
  const len = line.length;
  const first = line[start];
  if (
    !first ||
    first === "#" ||
    first === "{" ||
    first === "}" ||
    first === "[" ||
    first === "]" ||
    first === "&" ||
    first === "*" ||
    first === "!"
  ) {
    return -1;
  }

  if (first === '"' || first === "'") {
    const end = scanQuoted(line, start, first);
    const after = skipWs(line, end);
    if (
      line[after] === ":" &&
      (after + 1 === len || isWs(line[after + 1]))
    ) {
      return after;
    }
    return -1;
  }

  for (let i = start; i < len; i++) {
    const ch = line[i];
    if (ch === "#" && i > start && isWs(line[i - 1])) return -1;
    if (ch === "{" || ch === "}" || ch === "[" || ch === "]" || ch === ",") {
      return -1;
    }
    if (ch === ":" && (i + 1 === len || isWs(line[i + 1]))) {
      return i;
    }
  }
  return -1;
}

function classifyYamlScalar(raw, isRuleHead) {
  if (YAML_BOOL_RE.test(raw)) return "boolean";
  if (YAML_NUM_RE.test(raw)) return "number";
  if (isRuleHead && RULE_KEYWORDS.has(raw.toUpperCase())) return "keyword";
  if (raw === "no-resolve") return "keyword";
  return "string";
}

function tokenizeYamlValue(line, start, tokens, allowRuleHead, initialFlowDepth = 0) {
  const len = line.length;
  let i = start;
  let flowDepth = initialFlowDepth;
  let startsBlockScalar = false;
  let segmentIndex = 0;

  while (i < len) {
    const ch = line[i];

    if (isWs(ch)) {
      const next = skipWs(line, i);
      pushToken(tokens, "plain", line.slice(i, next));
      i = next;
      continue;
    }

    if (ch === "#" && (i === 0 || isWs(line[i - 1]))) {
      pushToken(tokens, "comment", line.slice(i));
      break;
    }

    if (ch === '"' || ch === "'") {
      const end = scanQuoted(line, i, ch);
      const after = skipWs(line, end);
      const isKey =
        flowDepth > 0 &&
        line[after] === ":" &&
        (after + 1 === len || isWs(line[after + 1]) || "}]".includes(line[after + 1]));
      pushToken(tokens, isKey ? "key" : "string", line.slice(i, end));
      i = end;
      segmentIndex++;
      continue;
    }

    if (ch === "{" || ch === "[") {
      flowDepth++;
      pushToken(tokens, "punct", ch);
      i++;
      continue;
    }

    if (ch === "}" || ch === "]") {
      flowDepth = Math.max(0, flowDepth - 1);
      pushToken(tokens, "punct", ch);
      i++;
      continue;
    }

    if (ch === "," || ch === ":") {
      pushToken(tokens, "punct", ch);
      i++;
      continue;
    }

    if ((ch === "&" || ch === "*" || ch === "!") && i + 1 < len && !isWs(line[i + 1])) {
      let end = i + 1;
      while (end < len && !isWs(line[end]) && !",{}[]".includes(line[end])) {
        end++;
      }
      pushToken(tokens, "keyword", line.slice(i, end));
      i = end;
      segmentIndex++;
      continue;
    }

    if (
      flowDepth === 0 &&
      segmentIndex === 0 &&
      (ch === "|" || ch === ">")
    ) {
      let end = i + 1;
      while (end < len && "+-0123456789".includes(line[end])) end++;
      const after = skipWs(line, end);
      if (after === len || line[after] === "#") {
        pushToken(tokens, "keyword", line.slice(i, end));
        startsBlockScalar = true;
        i = end;
        segmentIndex++;
        continue;
      }
    }

    // Plain scalar (or flow mapping key)
    let end = i;
    let isFlowKey = false;
    while (end < len) {
      const c = line[end];
      if (c === "#" && end > i && isWs(line[end - 1])) break;
      if (c === "," || c === "{" || c === "}" || c === "[" || c === "]") break;
      if (
        flowDepth > 0 &&
        c === ":" &&
        (end + 1 === len || isWs(line[end + 1]) || ",}]".includes(line[end + 1]))
      ) {
        isFlowKey = true;
        break;
      }
      end++;
    }

    let trimmedEnd = end;
    while (trimmedEnd > i && isWs(line[trimmedEnd - 1])) trimmedEnd--;

    if (trimmedEnd > i) {
      const word = line.slice(i, trimmedEnd);
      if (isFlowKey) {
        pushToken(tokens, "key", word);
      } else {
        const type = classifyYamlScalar(
          word,
          allowRuleHead && flowDepth === 0 && segmentIndex === 0,
        );
        pushToken(tokens, type, word);
      }
      segmentIndex++;
    }
    if (end > trimmedEnd) {
      pushToken(tokens, "plain", line.slice(trimmedEnd, end));
    }
    if (end === i) {
      pushToken(tokens, "plain", line[i]);
      i++;
    } else {
      i = end;
    }
  }

  return { startsBlockScalar, flowDepth };
}

function packYamlState(blockIndent, flowDepth) {
  return blockIndent === -1 && flowDepth === 0
    ? "-1:0"
    : `${blockIndent}:${flowDepth}`;
}

function tokenizeYamlLine(line, prevState = "-1:0") {
  let blockIndent = -1;
  let flowDepth = 0;
  if (prevState && prevState !== "-1:0") {
    const sep = prevState.indexOf(":");
    if (sep > 0) {
      blockIndent = Number(prevState.slice(0, sep));
      flowDepth = Number(prevState.slice(sep + 1));
    }
  }
  const len = line.length;
  const tokens = [];

  const firstNonWs = skipWs(line, 0);
  if (firstNonWs === len) {
    pushToken(tokens, "plain", line);
    return { tokens, state: packYamlState(blockIndent, flowDepth) };
  }

  if (blockIndent >= 0) {
    if (firstNonWs > blockIndent) {
      pushToken(tokens, "plain", line.slice(0, firstNonWs));
      pushToken(tokens, "string", line.slice(firstNonWs));
      return { tokens, state: packYamlState(blockIndent, flowDepth) };
    }
    blockIndent = -1;
  }

  let i = firstNonWs;
  if (i > 0) pushToken(tokens, "plain", line.slice(0, i));

  if (line[i] === "#") {
    pushToken(tokens, "comment", line.slice(i));
    return { tokens, state: packYamlState(blockIndent, flowDepth) };
  }

  if (
    (line.startsWith("---", i) || line.startsWith("...", i)) &&
    (i + 3 === len || isWs(line[i + 3]))
  ) {
    flowDepth = 0;
    pushToken(tokens, "section", line.slice(i, i + 3));
    i += 3;
    if (i < len) {
      const state = tokenizeYamlValue(line, i, tokens, false, flowDepth);
      flowDepth = state.flowDepth;
    }
    return { tokens, state: packYamlState(blockIndent, flowDepth) };
  }

  if (flowDepth > 0) {
    const state = tokenizeYamlValue(line, i, tokens, false, flowDepth);
    flowDepth = state.flowDepth;
    return { tokens, state: packYamlState(blockIndent, flowDepth) };
  }

  let hadListDash = false;
  while (
    i < len &&
    line[i] === "-" &&
    (i + 1 === len || isWs(line[i + 1]))
  ) {
    hadListDash = true;
    pushToken(tokens, "punct", "-");
    i++;
    const next = skipWs(line, i);
    if (next > i) {
      pushToken(tokens, "plain", line.slice(i, next));
      i = next;
    }
  }

  if (i >= len) {
    return { tokens, state: packYamlState(blockIndent, flowDepth) };
  }

  if (line[i] === "#") {
    pushToken(tokens, "comment", line.slice(i));
    return { tokens, state: packYamlState(blockIndent, flowDepth) };
  }

  const colonIdx = findYamlMappingColon(line, i);
  if (colonIdx >= 0) {
    let keyEnd = colonIdx;
    while (keyEnd > i && isWs(line[keyEnd - 1])) keyEnd--;
    pushToken(tokens, "key", line.slice(i, keyEnd));
    if (colonIdx > keyEnd) {
      pushToken(tokens, "plain", line.slice(keyEnd, colonIdx));
    }
    pushToken(tokens, "punct", ":");
    const state = tokenizeYamlValue(line, colonIdx + 1, tokens, false, flowDepth);
    flowDepth = state.flowDepth;
    if (state.startsBlockScalar) blockIndent = firstNonWs;
  } else {
    const state = tokenizeYamlValue(line, i, tokens, hadListDash, flowDepth);
    flowDepth = state.flowDepth;
    if (state.startsBlockScalar) blockIndent = firstNonWs;
  }

  return { tokens, state: packYamlState(blockIndent, flowDepth) };
}

function classifyConfAtom(raw) {
  const lower = raw.toLowerCase();
  if (lower === "true" || lower === "false") return "boolean";
  if (CONF_NUM_RE.test(raw)) return "number";
  if (CONF_MODIFIERS.has(lower)) return "keyword";
  if (URL_RE.test(raw)) return "string";
  return "plain";
}

function tokenizeConfSegments(line, start, tokens, isFirstRuleKeyword) {
  const len = line.length;
  let i = start;
  let segIdx = 0;

  while (i < len) {
    const ch = line[i];

    if (isWs(ch)) {
      const next = skipWs(line, i);
      pushToken(tokens, "plain", line.slice(i, next));
      i = next;
      continue;
    }

    if ((ch === "#" || ch === ";") && (i === 0 || isWs(line[i - 1]))) {
      pushToken(tokens, "comment", line.slice(i));
      break;
    }

    if (ch === ",") {
      pushToken(tokens, "punct", ",");
      i++;
      segIdx++;
      continue;
    }

    if (ch === '"' || ch === "'") {
      const end = scanQuoted(line, i, ch);
      pushToken(tokens, "string", line.slice(i, end));
      i = end;
      continue;
    }

    // Consume until next comma or whitespace-preceded comment
    let end = i;
    while (end < len) {
      const c = line[end];
      if (c === ",") break;
      if ((c === "#" || c === ";") && end > i && isWs(line[end - 1])) break;
      if (c === '"' || c === "'") {
        end = scanQuoted(line, end, c);
        continue;
      }
      end++;
    }

    let trimmedEnd = end;
    while (trimmedEnd > i && isWs(line[trimmedEnd - 1])) trimmedEnd--;

    if (trimmedEnd > i) {
      const seg = line.slice(i, trimmedEnd);

      if (isFirstRuleKeyword && segIdx === 0) {
        pushToken(tokens, "keyword", seg);
      } else {
        // Check for inline key=value parameter (e.g. tag=..., enabled=true, update-interval=86400)
        const eqOffset = seg.indexOf("=");
        const leftPart = eqOffset > 0 ? seg.slice(0, eqOffset) : "";
        const leftTrimmed = leftPart.trimEnd();
        const isParam =
          eqOffset > 0 &&
          leftTrimmed.length > 0 &&
          !leftTrimmed.includes("://") &&
          !/\s/.test(leftTrimmed);

        if (isParam) {
          pushToken(tokens, "key", leftTrimmed);
          if (leftPart.length > leftTrimmed.length) {
            pushToken(tokens, "plain", leftPart.slice(leftTrimmed.length));
          }
          pushToken(tokens, "punct", "=");
          const valStart = eqOffset + 1;
          let wsEnd = valStart;
          while (wsEnd < seg.length && isWs(seg[wsEnd])) wsEnd++;
          if (wsEnd > valStart) {
            pushToken(tokens, "plain", seg.slice(valStart, wsEnd));
          }
          const val = seg.slice(wsEnd);
          if (val) {
            const valType =
              val[0] === '"' || val[0] === "'"
                ? "string"
                : classifyConfAtom(val);
            pushToken(tokens, valType === "plain" ? "string" : valType, val);
          }
        } else {
          // Check leading directive keyword + space + payload (e.g. "event-interaction https://...")
          const firstSpace = seg.search(/[ \t]/);
          if (
            segIdx === 0 &&
            firstSpace > 0 &&
            CONF_MODIFIERS.has(seg.slice(0, firstSpace).toLowerCase())
          ) {
            pushToken(tokens, "keyword", seg.slice(0, firstSpace));
            let afterSpace = firstSpace;
            while (afterSpace < seg.length && isWs(seg[afterSpace])) afterSpace++;
            pushToken(tokens, "plain", seg.slice(firstSpace, afterSpace));
            const rest = seg.slice(afterSpace);
            if (rest) {
              pushToken(tokens, classifyConfAtom(rest), rest);
            }
          } else {
            pushToken(tokens, classifyConfAtom(seg), seg);
          }
        }
      }
    }

    if (end > trimmedEnd) {
      pushToken(tokens, "plain", line.slice(trimmedEnd, end));
    }
    if (end === i) {
      pushToken(tokens, "plain", line[i]);
      i++;
    } else {
      i = end;
    }
  }
}

function tokenizeConfLine(line) {
  const len = line.length;
  const tokens = [];

  const firstNonWs = skipWs(line, 0);
  if (firstNonWs === len) {
    pushToken(tokens, "plain", line);
    return { tokens, state: 0 };
  }

  let i = firstNonWs;
  if (i > 0) pushToken(tokens, "plain", line.slice(0, i));

  const ch = line[i];
  if (ch === "#" || ch === ";" || (ch === "/" && line[i + 1] === "/")) {
    pushToken(tokens, "comment", line.slice(i));
    return { tokens, state: 0 };
  }

  // [Section] header
  if (ch === "[") {
    const closeIdx = line.indexOf("]", i + 1);
    if (closeIdx > i) {
      const afterClose = skipWs(line, closeIdx + 1);
      if (
        afterClose === len ||
        line[afterClose] === "#" ||
        line[afterClose] === ";"
      ) {
        pushToken(tokens, "section", line.slice(i, closeIdx + 1));
        if (afterClose > closeIdx + 1) {
          pushToken(tokens, "plain", line.slice(closeIdx + 1, afterClose));
        }
        if (afterClose < len) {
          pushToken(tokens, "comment", line.slice(afterClose));
        }
        return { tokens, state: 0 };
      }
    }
  }

  // Rule line: RULE-TYPE,...
  const firstComma = line.indexOf(",", i);
  if (firstComma > i) {
    const head = line.slice(i, firstComma).trim();
    if (RULE_KEYWORDS.has(head.toUpperCase())) {
      tokenizeConfSegments(line, i, tokens, true);
      return { tokens, state: 0 };
    }
  }

  // Key = Value line (no comma or URL scheme before '=')
  const eqIdx = line.indexOf("=", i);
  if (eqIdx > i && (firstComma < 0 || eqIdx < firstComma)) {
    const keyRaw = line.slice(i, eqIdx);
    const keyTrimmed = keyRaw.trimEnd();
    if (
      keyTrimmed.length > 0 &&
      !keyTrimmed.includes("://") &&
      !keyTrimmed.includes("#") &&
      !keyTrimmed.includes(";")
    ) {
      pushToken(tokens, "key", keyTrimmed);
      if (keyRaw.length > keyTrimmed.length) {
        pushToken(tokens, "plain", keyRaw.slice(keyTrimmed.length));
      }
      pushToken(tokens, "punct", "=");
      tokenizeConfSegments(line, eqIdx + 1, tokens, false);
      return { tokens, state: 0 };
    }
  }

  // Standalone flag / URL / rewrite / task line
  tokenizeConfSegments(line, i, tokens, false);
  return { tokens, state: 0 };
}

export function normalizeHighlightFormat(format = "yaml") {
  const fmt = String(format || "yaml").toLowerCase();
  if (fmt === "text" || fmt === "plain" || fmt === "txt") return "text";
  if (fmt === "json" || fmt === "jsonc") return "json";
  if (fmt === "conf" || fmt === "ini") return "conf";
  return "yaml";
}

export function initialHighlightState(format = "yaml") {
  const fmt = normalizeHighlightFormat(format);
  if (fmt === "json") return false;
  if (fmt === "yaml") return "-1:0";
  return 0;
}

export function tokenizeLine(
  line,
  format = "yaml",
  state = initialHighlightState(format),
) {
  const s = String(line ?? "");
  const fmt = normalizeHighlightFormat(format);
  if (fmt === "text") {
    return { tokens: s ? [{ type: "plain", text: s }] : [], state: 0 };
  }
  if (fmt === "json") return tokenizeJsonLine(s, state);
  if (fmt === "conf") return tokenizeConfLine(s);
  return tokenizeYamlLine(s, state);
}

export function tokenizeCode(text, format = "yaml") {
  const lines = String(text ?? "").split("\n");
  const fmt = normalizeHighlightFormat(format);
  if (fmt === "text") {
    return lines.map((line) => (line ? [{ type: "plain", text: line }] : []));
  }
  const result = new Array(lines.length);
  let state = initialHighlightState(fmt);
  if (fmt === "json") {
    for (let i = 0; i < lines.length; i++) {
      const res = tokenizeJsonLine(lines[i], state);
      result[i] = res.tokens;
      state = res.state;
    }
    return result;
  }
  if (fmt === "conf") {
    for (let i = 0; i < lines.length; i++) {
      result[i] = tokenizeConfLine(lines[i]).tokens;
    }
    return result;
  }
  for (let i = 0; i < lines.length; i++) {
    const res = tokenizeYamlLine(lines[i], state);
    result[i] = res.tokens;
    state = res.state;
  }
  return result;
}
