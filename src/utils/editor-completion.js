import {
  configSchemas,
  editorRootSchema,
  iniLineKeywords,
  iniOptions,
  iniRuleTypes,
  iniSectionName,
  clashRuleTypes,
  schemaAt,
  schemaChoices,
  schemaNode,
  schemaType,
} from "../shared/config-schema.js";

const tokenPattern =
  /"(?:[^"\\\r\n]|\\.)*"?|\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|[{}\[\]:,]|(?:[^\s{}\[\]:,"\/]|\/(?![\/\*]))+/g;
const at = (root, path) =>
  path.reduce(
    (value, key) =>
      value != null && Object.hasOwn(value, key) ? value[key] : undefined,
    root,
  );
const words = (text) => (text ? text.split(" ") : []);
const matches = (re, text) => re.exec(text)?.[0] || "";
const values = (schema) =>
  schemaChoices(schema).length
    ? schemaChoices(schema).map(String)
    : schemaType(schema) === "boolean"
      ? ["true", "false"]
      : [];

const shortKind = (client, schema) => {
  const node = schemaNode(client, schema);
  if (schemaChoices(node).length) return "enum";
  const type = schemaType(node);
  return (
    {
      boolean: "bool",
      integer: "int",
      number: "num",
      string: "str",
      array: "list",
      object: "obj",
    }[type] || ""
  );
};

const propKinds = (client, properties = {}) =>
  Object.fromEntries(
    Object.entries(properties).map(([key, schema]) => [
      key,
      shortKind(client, schema),
    ]),
  );

function parseJsonStringToken(token) {
  if (token.length < 2 || token[0] !== '"' || token[token.length - 1] !== '"') {
    return null;
  }
  if (!token.includes("\\")) return token.slice(1, -1);
  try {
    return JSON.parse(token);
  } catch {
    return null;
  }
}

function parseJsonScalarToken(token) {
  if (token[0] === '"') {
    const parsed = parseJsonStringToken(token);
    return parsed !== null ? parsed : token;
  }
  if (token === "true") return true;
  if (token === "false") return false;
  if (token === "null") return null;
  const num = Number(token);
  if (token !== "" && Number.isFinite(num)) return num;
  try {
    return JSON.parse(token);
  } catch {
    return token;
  }
}

function lineEndAt(text, position) {
  const nl = text.indexOf("\n", position);
  return nl < 0 ? text.length : nl;
}

function isInsideJsonString(text, position, lineStart) {
  let inStr = false;
  for (let i = lineStart; i < position; i++) {
    const ch = text[i];
    if (inStr) {
      if (ch === "\\") {
        i++;
        continue;
      }
      if (ch === '"') inStr = false;
    } else if (ch === '"') {
      inStr = true;
    } else if (ch === "/" && text[i + 1] === "*") {
      const close = text.indexOf("*/", i + 2);
      if (close < 0 || close >= position) return false;
      i = close + 1;
    } else if (ch === "/" && text[i + 1] === "/") {
      return false;
    }
  }
  return inStr;
}

// Fast character-level prescan of 0..start: checks comments covering `position`
// and records O(1) skip spans for closed sibling subtrees of each still-open ancestor.
function prescanJsonBeforeStart(text, start, position) {
  const len = text.length;
  const openStack = [];
  let rootSkips = null;
  let i = 0;

  while (i < start) {
    const ch = text.charCodeAt(i);
    if (ch === 34) {
      // String literal: matches /"(?:[^"\\\r\n]|\\.)*"?/
      i++;
      while (i < len) {
        const c = text.charCodeAt(i);
        if (c === 10 || c === 13) break;
        if (c === 92) {
          if (
            i + 1 < len &&
            text.charCodeAt(i + 1) !== 10 &&
            text.charCodeAt(i + 1) !== 13
          ) {
            i += 2;
            continue;
          }
          i++;
          continue;
        }
        i++;
        if (c === 34) break;
      }
      continue;
    }
    if (ch === 47 && i + 1 < len) {
      const next = text.charCodeAt(i + 1);
      if (next === 47) {
        const tokStart = i;
        i += 2;
        while (i < len) {
          const c = text.charCodeAt(i);
          if (c === 10 || c === 13) break;
          i++;
        }
        if (tokStart < position && position <= i) {
          return { insideComment: true, openStack, rootSkips };
        }
        continue;
      }
      if (next === 42) {
        const tokStart = i;
        const close = text.indexOf("*/", i + 2);
        const tokEnd = close < 0 ? len : close + 2;
        if (
          tokStart < position &&
          (position < tokEnd || (position === tokEnd && close < 0))
        ) {
          return { insideComment: true, openStack, rootSkips };
        }
        i = tokEnd;
        continue;
      }
    }
    if (ch === 123 || ch === 91) {
      openStack.push({ pos: i, isArray: ch === 91, skips: null });
    } else if (ch === 125 || ch === 93) {
      const top = openStack.length ? openStack[openStack.length - 1] : null;
      if (top && top.isArray === (ch === 93)) {
        openStack.pop();
        const parent = openStack.length
          ? openStack[openStack.length - 1]
          : null;
        if (parent) {
          if (!parent.skips) parent.skips = new Map();
          parent.skips.set(top.pos, i);
        } else {
          if (!rootSkips) rootSkips = new Map();
          rootSkips.set(top.pos, i);
        }
      }
    }
    i++;
  }

  return { insideComment: false, openStack, rootSkips };
}

// Bounded JSONC scanner: skips closed sibling subtrees before `start` in O(1),
// checks comment state at `position`, captures the parser frame at `start`,
// skips sibling subtrees after capture, and exits early once targetFrame closes.
function scanJsonAt(text, start, position) {
  const { insideComment, openStack, rootSkips } = prescanJsonBeforeStart(
    text,
    start,
    position,
  );
  if (insideComment) {
    return { insideComment: true, frame: undefined, data: undefined };
  }
  const stack = [];
  let data;
  let captured = false;
  let targetFrame;
  let stopDepth = 0;
  let skipDepth = 0;
  const snapshotFrame = () => {
    const top = stack.at(-1);
    if (!top) return undefined;
    return {
      state: top.state,
      path: top.path,
      key: top.key,
      isArray: Array.isArray(top.data),
      arrayLength: Array.isArray(top.data) ? top.data.length : 0,
    };
  };
  const computeStopDepth = () => {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (!Array.isArray(stack[i].data)) return i + 1;
    }
    return stack.length;
  };
  const add = (value) => {
    const frame = stack.at(-1);
    if (!frame) {
      data = value;
      return [];
    }
    if (frame.state !== "value") return null;
    const key = Array.isArray(frame.data) ? frame.data.length : frame.key;
    frame.data[key] = value;
    frame.state = "comma";
    return [...frame.path, key];
  };

  const re = new RegExp(tokenPattern.source, "g");
  let match;
  while ((match = re.exec(text)) !== null) {
    const token = match[0];
    const tokStart = match.index;
    const tokEnd = tokStart + token.length;
    if (token.startsWith("//")) {
      if (tokStart < position && position <= tokEnd) {
        return { insideComment: true, frame: undefined, data: undefined };
      }
      continue;
    }
    if (token.startsWith("/*")) {
      if (
        tokStart < position &&
        (position < tokEnd || (position === tokEnd && !token.endsWith("*/")))
      ) {
        return { insideComment: true, frame: undefined, data: undefined };
      }
      continue;
    }
    if (!captured && tokStart >= start) {
      captured = true;
      targetFrame = snapshotFrame();
      stopDepth = computeStopDepth();
      if (!targetFrame || !["key", "value"].includes(targetFrame.state)) {
        return { insideComment: false, frame: targetFrame, data };
      }
    } else if (!captured && tokStart < start && tokEnd > start) {
      captured = true;
      const top = stack.at(-1);
      if (top?.state === "value") {
        return {
          insideComment: false,
          frame: { ...snapshotFrame(), state: "comma" },
          data,
        };
      }
      targetFrame = snapshotFrame();
      stopDepth = computeStopDepth();
      if (!targetFrame || !["key", "value"].includes(targetFrame.state)) {
        return { insideComment: false, frame: targetFrame, data };
      }
    }

    if (skipDepth > 0) {
      if (token === "{" || token === "[") skipDepth++;
      else if (token === "}" || token === "]") skipDepth--;
      continue;
    }

    const frame = stack.at(-1);
    if (token === "{" || token === "[") {
      if (!captured) {
        const activeSkips = frame ? frame.skips : rootSkips;
        const skipEnd = activeSkips?.get(tokStart);
        if (skipEnd !== undefined) {
          add(token === "{" ? Object.create(null) : []);
          re.lastIndex = skipEnd + 1;
          continue;
        }
      }
      const value = token === "{" ? Object.create(null) : [];
      const nextAncestor =
        !captured && openStack[stack.length]?.pos === tokStart
          ? openStack[stack.length]
          : null;
      const path = add(value);
      if (captured && stack.length >= stopDepth) {
        skipDepth = 1;
      } else if (path) {
        stack.push({
          data: value,
          path,
          state: token === "{" ? "key" : "value",
          skips: nextAncestor?.skips || null,
        });
      }
    } else if (token === "}" || token === "]") {
      if (frame && Array.isArray(frame.data) === (token === "]")) {
        stack.pop();
        if (captured && tokStart >= position && stack.length < stopDepth) {
          break;
        }
      }
    } else if (token === ",") {
      if (frame) frame.state = Array.isArray(frame.data) ? "value" : "key";
    } else if (token === ":") {
      if (frame?.state === "colon") frame.state = "value";
    } else if (frame?.state === "key") {
      const key = parseJsonStringToken(token);
      if (key === null) continue;
      frame.key = key;
      frame.state = "colon";
    } else if (frame?.state === "value") {
      add(parseJsonScalarToken(token));
    }
  }
  if (!captured) targetFrame = snapshotFrame();
  return { insideComment: false, frame: targetFrame, data };
}

function jsonRoot(client, scope, section, data) {
  const schema = editorRootSchema(client, scope, section);
  if (scope === "node-import") {
    const items =
      schema.properties.outbounds?.items ||
      schemaNode(client, schema.properties.outbounds).items;
    if (Array.isArray(data)) return { type: "array", items };
    const outbound = schemaNode(client, items, data, true);
    if (!Object.hasOwn(data || {}, "outbounds"))
      return {
        ...schema,
        properties: {
          ...outbound.properties,
          outbounds: schema.properties.outbounds,
        },
      };
  }
  if (Array.isArray(data) && ["rule", "dns-rule"].includes(scope))
    return { type: "array", items: schema };
  return schema;
}

function jsonCompletion(text, position, { client, scope, section }) {
  const lineStart = position ? text.lastIndexOf("\n", position - 1) + 1 : 0;
  const lineEnd = lineEndAt(text, position);
  const inQuotes = isInsideJsonString(text, position, lineStart);
  const partial = matches(
    inQuotes ? /"[\w$./+,-]*$/ : /[\w$./+-]*$/,
    text.slice(lineStart, position),
  );
  const start = position - partial.length,
    prefix = partial.replace(/^"/, "");
  const { insideComment, frame, data } = scanJsonAt(text, start, position);
  if (insideComment || !frame || !["key", "value"].includes(frame.state))
    return null;
  const isKey = frame.state === "key";
  const lineAfter = text.slice(position, lineEnd);
  const tail = isKey
    ? matches(/^[\w$./+-]*"?[ \t]*(?::[ \t]*)?/, lineAfter)
    : matches(inQuotes ? /^[\w$./+,-]*"?/ : /^[\w$./+-]*"?/, lineAfter);
  const root = jsonRoot(client, scope, section, data);
  const path = isKey
    ? frame.path
    : [...frame.path, frame.isArray ? frame.arrayLength : frame.key];
  const shape = schemaAt(client, path, data, root, true);
  const existing = at(data, path);
  const fields = isKey
    ? Object.keys(shape.properties || {}).filter(
        (name) => !Object.hasOwn(existing || {}, name) || name === prefix,
      )
    : values(shape);
  const kinds = isKey
    ? propKinds(client, shape.properties)
    : Object.fromEntries(fields.map((name) => [name, "val"]));
  const choices = schemaChoices(shape);
  const numeric = choices.length
    ? choices.every((c) => typeof c === "number" || typeof c === "boolean")
    : ["number", "integer", "boolean"].includes(schemaType(shape));
  return {
    start,
    end: position + tail.length,
    prefix,
    fields,
    kinds,
    insert: (name) =>
      isKey ? JSON.stringify(name) + ": " : numeric ? name : JSON.stringify(name),
  };
}

function indentWidth(str) {
  let width = 0;
  for (let i = 0; i < str.length; i++) {
    width += str.charCodeAt(i) === 9 ? 2 : 1;
  }
  return width;
}

function measureLineStart(text, from, to) {
  let indent = 0;
  let pos = from;
  while (pos < to) {
    const ch = text.charCodeAt(pos);
    if (ch === 32) {
      indent += 1;
      pos += 1;
    } else if (ch === 9) {
      indent += 2;
      pos += 1;
    } else {
      break;
    }
  }
  return { indent, pos };
}

function parseYamlScalar(raw) {
  if (raw == null) return undefined;
  const trimmed = raw.replace(/[ \t]+#.*$/, "").trim();
  if (!trimmed) return undefined;
  if (
    (trimmed.startsWith("\"") && trimmed.endsWith("\"") && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1);
  }
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed === "null" || trimmed === "~") return null;
  if (/^-?\d+$/.test(trimmed)) return Number(trimmed);
  return trimmed;
}

function parseYamlMappingFragment(fragment) {
  const m =
    /^(?:"([^"]+)"|'([^']+)'|([^:#\s][^:#]*?)):(?:[ \t]+(.*)|[ \t]*)$/.exec(
      fragment,
    );
  if (!m) return null;
  const key = (m[1] ?? m[2] ?? m[3]).trim();
  const rawVal = m[4];
  const cleanRaw = rawVal ? rawVal.replace(/[ \t]+#.*$/, "").trim() : "";
  const isBlockScalar = /^[|>][+-]?$/.test(cleanRaw);
  return {
    key,
    hasVal: Boolean(cleanRaw),
    val: isBlockScalar ? "" : parseYamlScalar(rawVal),
    isBlockScalar,
  };
}

function parseYamlLineContent(content, indent) {
  if (content === "---" || content === "..." || content.startsWith("#")) {
    return null;
  }
  if (
    content.charCodeAt(0) === 45 &&
    (content.length === 1 || content.charCodeAt(1) === 32 || content.charCodeAt(1) === 9)
  ) {
    const afterDash = content.slice(1);
    const leadingWs = /^[ \t]+/.exec(afterDash)?.[0] || "";
    const keyIndent = indent + 1 + indentWidth(leadingWs);
    const trimmedAfter = afterDash.slice(leadingWs.length);
    if (!trimmedAfter || trimmedAfter.startsWith("#")) {
      return { isDash: true, indent, keyIndent, key: null, hasVal: false, val: undefined, isBlockScalar: false };
    }
    const kv = parseYamlMappingFragment(trimmedAfter);
    if (kv) return { isDash: true, indent, keyIndent, ...kv };
    return { isDash: true, indent, keyIndent, key: null, hasVal: false, val: undefined, isBlockScalar: false };
  }
  const kv = parseYamlMappingFragment(content);
  if (kv) return { isDash: false, indent, ...kv };
  return { isDash: false, indent, key: null, hasVal: false, val: undefined, isBlockScalar: false };
}

function scanYamlContext(text, lineStart, before, keyMatch, valueMatch) {
  let isDashLine = false;
  let dashIndent = -1;
  let cursorIndent = 0;
  let currentKey = null;

  if (keyMatch) {
    const lead = keyMatch[1];
    const dashPrefix = /^([ \t]*)-[ \t]+$/.exec(lead);
    if (dashPrefix) {
      isDashLine = true;
      dashIndent = indentWidth(dashPrefix[1]);
      cursorIndent = indentWidth(lead);
    } else {
      cursorIndent = indentWidth(lead);
    }
  } else if (valueMatch) {
    const parts = /^([ \t]*)(-[ \t]+)?([\w$.-]+):[ \t]*$/.exec(valueMatch[1]);
    if (!parts) return null;
    isDashLine = Boolean(parts[2]);
    dashIndent = isDashLine ? indentWidth(parts[1]) : -1;
    cursorIndent = indentWidth(parts[1]) + (parts[2] ? indentWidth(parts[2]) : 0);
    currentKey = parts[3];
  } else {
    return null;
  }

  const currentObj = Object.create(null);

  // Collect sibling keys immediately below the cursor within the same mapping object
  let nextNl = text.indexOf("\n", lineStart);
  while (nextNl !== -1) {
    const startIdx = nextNl + 1;
    const endIdx = text.indexOf("\n", startIdx);
    const lineEnd = endIdx === -1 ? text.length : endIdx;
    const trimEnd = lineEnd > startIdx && text.charCodeAt(lineEnd - 1) === 13 ? lineEnd - 1 : lineEnd;
    const { indent, pos } = measureLineStart(text, startIdx, trimEnd);
    if (pos < trimEnd && text.charCodeAt(pos) !== 35) {
      if (indent < cursorIndent) break;
      if (isDashLine && indent === dashIndent) break;
      if (indent === cursorIndent) {
        const parsed = parseYamlLineContent(text.slice(pos, trimEnd), indent);
        if (parsed) {
          if (parsed.isDash) break;
          if (parsed.key && !Object.hasOwn(currentObj, parsed.key)) {
            currentObj[parsed.key] = parsed.val;
          }
        }
      }
    }
    nextNl = endIdx;
  }

  // Walk upward from the current line using an indentation stack
  const reversedPath = [];
  let activeNode = currentObj;
  let mode = isDashLine ? "seq" : "map";
  let targetIndent = isDashLine ? dashIndent : cursorIndent;
  if (isDashLine) {
    reversedPath.push(0);
    activeNode = [activeNode];
  }

  let prevEnd = lineStart - 1;
  while (prevEnd >= 0) {
    const prevStart = prevEnd > 0 ? text.lastIndexOf("\n", prevEnd - 1) + 1 : 0;
    const trimEnd = prevEnd > prevStart && text.charCodeAt(prevEnd - 1) === 13 ? prevEnd - 1 : prevEnd;
    const { indent, pos } = measureLineStart(text, prevStart, trimEnd);
    if (pos < trimEnd) {
      const firstCh = text.charCodeAt(pos);
      if (firstCh !== 35) {
        if (indent > targetIndent) {
          prevEnd = prevStart - 1;
          continue;
        }
        if (
          mode === "seq" &&
          indent === targetIndent &&
          firstCh === 45 &&
          (pos + 1 === trimEnd ||
            text.charCodeAt(pos + 1) === 32 ||
            text.charCodeAt(pos + 1) === 9)
        ) {
          prevEnd = prevStart - 1;
          continue;
        }
        const parsed = parseYamlLineContent(text.slice(pos, trimEnd), indent);
        if (parsed) {
          if (mode === "map") {
            if (parsed.indent === targetIndent) {
              if (!parsed.isDash && parsed.key) {
                if (!Object.hasOwn(activeNode, parsed.key)) {
                  activeNode[parsed.key] = parsed.val;
                }
              } else if (parsed.isDash) {
                reversedPath.push(0);
                activeNode = [activeNode];
                mode = "seq";
                targetIndent = parsed.indent;
              }
            } else if (parsed.indent < targetIndent) {
              if (parsed.isDash) {
                if (
                  parsed.isBlockScalar &&
                  reversedPath.length === 0 &&
                  targetIndent > parsed.keyIndent
                ) {
                  return null;
                }
                if (parsed.key && !Object.hasOwn(activeNode, parsed.key)) {
                  activeNode[parsed.key] = parsed.val;
                }
                reversedPath.push(0);
                activeNode = [activeNode];
                mode = "seq";
                targetIndent = parsed.indent;
              } else if (parsed.key) {
                if (parsed.isBlockScalar && reversedPath.length === 0) {
                  return null;
                }
                reversedPath.push(parsed.key);
                const parentObj = Object.create(null);
                parentObj[parsed.key] = activeNode;
                activeNode = parentObj;
                targetIndent = parsed.indent;
                mode = "map";
              } else {
                break;
              }
            }
          } else {
            // mode === "seq"
            if (parsed.indent < targetIndent) {
              if (parsed.isDash) {
                if (
                  parsed.isBlockScalar &&
                  reversedPath.length <= 1 &&
                  targetIndent > parsed.keyIndent
                ) {
                  return null;
                }
                reversedPath.push(0);
                activeNode = [activeNode];
                targetIndent = parsed.indent;
              } else if (parsed.key) {
                if (parsed.isBlockScalar && reversedPath.length <= 1) {
                  return null;
                }
                reversedPath.push(parsed.key);
                const parentObj = Object.create(null);
                parentObj[parsed.key] = activeNode;
                activeNode = parentObj;
                targetIndent = parsed.indent;
                mode = "map";
              } else {
                break;
              }
            } else if (
              parsed.indent === targetIndent &&
              !parsed.isDash &&
              parsed.key &&
              !parsed.hasVal
            ) {
              reversedPath.push(parsed.key);
              const parentObj = Object.create(null);
              parentObj[parsed.key] = activeNode;
              activeNode = parentObj;
              targetIndent = parsed.indent;
              mode = "map";
            }
          }
        }
      }
    }
    prevEnd = prevStart - 1;
  }

  const path = reversedPath.reverse();
  if (valueMatch && currentKey) {
    path.push(currentKey);
  }
  return { data: activeNode, path };
}

function yamlCompletion(
  text,
  position,
  { client, scope, section },
  lineStart,
  before,
) {
  const keyMatch = /^([ \t]*(?:-[ \t]+)?)([\w$.-]*)$/.exec(before);
  const valueMatch = keyMatch
    ? null
    : /^([ \t]*(?:-[ \t]+)?[\w$.-]+:[ \t]*)(["']?[\w./-]*)$/.exec(before);
  const match = keyMatch || valueMatch;
  const lineEnd = lineEndAt(text, position);
  if (!match || /^[ \t]*#/.test(text.slice(lineStart, lineEnd))) return null;
  const [, lead, partial] = match;
  const start = lineStart + lead.length;
  const tailText = text.slice(position, lineEnd);
  const rule = scope === "rule";
  const tail = matches(
    rule
      ? /^[\w-]*(?:,[ \t]*)?/
      : keyMatch
        ? /^[\w$.-]*[ \t]*(?::[ \t]*)?/
        : /^[\w./-]*["']?/,
    tailText,
  );
  if (rule) {
    const list = words(clashRuleTypes);
    return {
      start,
      end: position + matches(/^[\w-]*(?:,[ \t]*)?/, tailText).length,
      prefix: partial,
      fields: list,
      kinds: Object.fromEntries(list.map((name) => [name, "rule"])),
      insert: (name) => name + ",",
    };
  }
  const ctx = scanYamlContext(text, lineStart, before, keyMatch, valueMatch);
  if (!ctx) return null;
  const { data, path } = ctx;
  const listRule =
    Boolean(path?.length) &&
    (path.includes("rules") || (path[0] === "sub-rules" && path.length >= 2));
  if (listRule) {
    const list = words(clashRuleTypes);
    return {
      start,
      end: position + matches(/^[\w-]*(?:,[ \t]*)?/, tailText).length,
      prefix: partial,
      fields: list,
      kinds: Object.fromEntries(list.map((name) => [name, "rule"])),
      insert: (name) => name + ",",
    };
  }
  if (!path) return null;
  let root = editorRootSchema(client, scope, section);
  if (scope === "node-import") {
    const proxiesSchema = configSchemas.clash.properties.proxies;
    if (Array.isArray(data)) {
      root = proxiesSchema;
    } else if (!Object.hasOwn(data || {}, "proxies")) {
      const proxy = schemaNode(client, proxiesSchema.items, data, true);
      root = {
        ...proxy,
        properties: {
          ...proxy.properties,
          proxies: proxiesSchema,
        },
      };
    }
  }
  const shape = schemaAt(client, path, data, root, true);
  const existing = at(data, path);
  const fields = keyMatch
    ? Object.keys(shape.properties || {}).filter(
        (name) => !Object.hasOwn(existing || {}, name) || name === partial,
      )
    : values(shape);
  const kinds = keyMatch
    ? propKinds(client, shape.properties)
    : Object.fromEntries(fields.map((name) => [name, "val"]));
  return {
    start,
    end: position + tail.length,
    prefix: partial.replace(/^["']/, ""),
    fields,
    kinds,
    insert: (name) =>
      keyMatch
        ? name + ": "
        : /^["']/.test(partial) || name === ""
          ? JSON.stringify(name)
          : name,
  };
}

function confRowSchema(shape) {
  const item =
    shape?.items?.anyOf?.find((entry) => entry?.type === "object") ||
    shape?.items;
  return item?.properties || null;
}

function confRowOptions(shape, name) {
  const rowProps = confRowSchema(shape);
  if (rowProps?.options?.properties) return rowProps.options.properties;
  return /remote|plugin/i.test(name)
    ? iniOptions.remote
    : /group|policy/i.test(name)
      ? iniOptions.group
      : /proxy|server_local/i.test(name)
        ? iniOptions.node
        : {};
}

function findPrecedingIniSection(text, lineStart) {
  let end = lineStart - 1;
  while (end >= 0) {
    const prevStart = end > 0 ? text.lastIndexOf("\n", end - 1) + 1 : 0;
    const m = /^\s*\[([^\]\r\n]+)\]\s*$/.exec(text.slice(prevStart, end));
    if (m) return m[1].trim();
    end = prevStart - 1;
  }
  return "";
}

function confCompletion(
  text,
  position,
  { client, scope, section },
  lineStart,
  before,
) {
  const lineEnd = lineEndAt(text, position);
  if (/^[ \t]*(?:#|;|\/\/)/.test(text.slice(lineStart, lineEnd))) return null;
  const after = text.slice(position, lineEnd);
  const schema = editorRootSchema(client, scope, section);
  const heading = /^[ \t]*\[([\w -]*)$/.exec(before);
  if (heading) {
    const fields = Object.keys(schema.properties || {});
    return {
      start: position - heading[1].length,
      end: position + matches(/^[\w -]*\]?/, after).length,
      prefix: heading[1],
      fields,
      kinds: Object.fromEntries(fields.map((name) => [name, "section"])),
      insert: (name) => name + "]",
    };
  }
  const title = findPrecedingIniSection(text, lineStart);
  const name = iniSectionName(client, title);
  const shape = schema?.properties?.[name];
  const isRule =
    scope === "rule" ||
    (Boolean(shape) && ["rule", "filter_local"].includes(name.toLowerCase()));
  const optionVal = /,(\s*[\w-]+)\s*=\s*([\w.-]*)$/.exec(before);
  if (optionVal && !isRule && shape?.ini === "rows") {
    const optKey = optionVal[1].trim();
    const options = confRowOptions(shape, name);
    const vals = values(options[optKey] || {});
    if (vals.length) {
      return {
        start: position - optionVal[2].length,
        end: position + matches(/^[\w.-]*/, after).length,
        prefix: optionVal[2],
        fields: vals,
        kinds: Object.fromEntries(vals.map((v) => [v, "val"])),
        insert: (key) => key,
      };
    }
  }
  const value = /^([^=#;\r\n]+?)\s*=\s*([\w.-]*)$/.exec(before);
  if (value && !isRule && shape) {
    const key = value[1].trim();
    const prefix = value[2];
    const options = values(shape?.properties?.[key] || {});
    const rowType = confRowSchema(shape)?.type;
    if (shape?.ini === "rows" && rowType && (name === "Proxy Group" || name === "Remote Filter")) {
      options.push(...values(rowType));
    } else if (name === "Proxy Group") {
      options.push(...words(iniOptions.groupTypes));
    }
    if (options.length || shape?.ini === "directives") {
      return {
        start: position - prefix.length,
        end: position + matches(/^[\w.-]*/, after).length,
        prefix,
        fields: options,
        kinds: Object.fromEntries(options.map((v) => [v, "val"])),
        insert: (k) => k,
      };
    }
  }
  const option = /,(\s*[\w-]*)$/.exec(before);
  if (option && !isRule && shape?.ini === "rows") {
    const prefix = option[1].trimStart();
    const options = confRowOptions(shape, name);
    return {
      start: position - prefix.length,
      end: position + matches(/^[\w-]*[ \t]*(?:=[ \t]*)?/, after).length,
      prefix,
      fields: Object.keys(options),
      kinds: propKinds(client, options),
      insert: (key) => key + "=",
    };
  }
  const prefix = /^[ \t]*([\w-]*)$/.exec(before)?.[1];
  if (prefix === undefined || (!isRule && !shape)) return null;
  const fields = isRule
    ? words(iniRuleTypes[client])
    : shape?.ini === "directives"
      ? Object.keys(shape.properties)
      : words(iniLineKeywords[client]?.[name]);
  const kinds = isRule
    ? Object.fromEntries(fields.map((k) => [k, "rule"]))
    : shape?.ini === "directives"
      ? propKinds(client, shape.properties)
      : Object.fromEntries(fields.map((k) => [k, "kw"]));
  return {
    start: position - prefix.length,
    end: position + matches(/^[\w-]*[ \t]*(?:[=,][ \t]*)?/, after).length,
    prefix,
    fields,
    kinds,
    insert: (key) =>
      key +
      (isRule ? "," : shape?.properties?.[key]?.ini === "flag" ? "" : " = "),
  };
}

export function editorCompletion(text, position, options) {
  const { format } = options;
  if (format === "json") return jsonCompletion(text, position, options);
  const lineStart = position ? text.lastIndexOf("\n", position - 1) + 1 : 0;
  const before = text.slice(lineStart, position);
  if (format === "yaml")
    return yamlCompletion(text, position, options, lineStart, before);
  if (format === "conf")
    return confCompletion(text, position, options, lineStart, before);
  return null;
}
