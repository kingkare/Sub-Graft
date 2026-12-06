import { getLocale, tx } from "../i18n.js";
import { configSectionKeys } from "../section-meta.js";
import { hasApplicableComments } from "./comments.js";

export function stripJsonComments(text, locale = getLocale()) {
  const s = String(text ?? "");
  let out = "";
  let i = 0;
  let inString = false;
  let escaped = false;
  while (i < s.length) {
    const ch = s[i];
    const next = s[i + 1];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i++;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i++;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < s.length && s[i] !== "\n" && s[i] !== "\r") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      let closed = false;
      while (i < s.length) {
        if (s[i] === "*" && s[i + 1] === "/") {
          i += 2;
          closed = true;
          break;
        }
        if (s[i] === "\n" || s[i] === "\r") out += s[i];
        i++;
      }
      if (!closed) throw new SyntaxError(tx("未闭合的块注释 /*", "Unclosed block comment /*", locale));
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

export function parseJsonc(text, locale = getLocale()) {
  return JSON.parse(stripJsonComments(text, locale));
}

export function stringifyJsonWithComments(
  obj,
  comments,
  { client, sectionFilter } = {},
) {
  if (!hasApplicableComments(obj, comments, sectionFilter)) {
    return JSON.stringify(obj, null, 2);
  }

  const sectionExtBuckets = new Map();
  const leftoverExtBlocks = [];
  const extEntries = sectionFilter
    ? [[sectionFilter, comments.extensions.get(sectionFilter) || []]]
    : [...comments.extensions.entries()];
  const rootKeys = Object.keys(obj || {});
  for (const [sec, blocks] of extEntries) {
    if (!blocks?.length) continue;
    let anchorKey = null;
    if (client) {
      const secKeys = configSectionKeys(client, sec);
      for (let idx = rootKeys.length - 1; idx >= 0; idx--) {
        if (secKeys.includes(rootKeys[idx])) {
          anchorKey = rootKeys[idx];
          break;
        }
      }
    }
    if (anchorKey) {
      const bucket = sectionExtBuckets.get(anchorKey) || [];
      bucket.push(...blocks);
      sectionExtBuckets.set(anchorKey, bucket);
    } else {
      leftoverExtBlocks.push(...blocks);
    }
  }

  const pushCommentedBlock = (linesOut, block, childPad) => {
    for (const rawLine of String(block).trimEnd().split(/\r?\n/)) {
      linesOut.push(childPad + "// " + rawLine);
    }
  };

  const isJsonUnserializable = (v) =>
    v === undefined || typeof v === "function" || typeof v === "symbol";

  function renderNode(value, path, indent) {
    if (value && typeof value === "object" && typeof value.toJSON === "function") {
      value = value.toJSON();
    }
    if (value === null || typeof value !== "object") {
      return JSON.stringify(value);
    }
    const pad = " ".repeat(indent);
    const childPad = " ".repeat(indent + 2);
    const pathKey = path.join(".");

    if (Array.isArray(value)) {
      const renderArrayItem = (item, idx) => {
        if (isJsonUnserializable(item)) return "null";
        const rendered = renderNode(item, [...path, idx], indent + 2);
        return rendered === undefined ? "null" : rendered;
      };
      const slotMap = comments.arrays.get(pathKey);
      if (!slotMap || !slotMap.size) {
        if (!value.length) return "[]";
        const items = value.map(
          (item, idx) =>
            childPad +
            renderArrayItem(item, idx) +
            (idx < value.length - 1 ? "," : ""),
        );
        return "[\n" + items.join("\n") + "\n" + pad + "]";
      }
      const linesOut = [];
      for (let idx = 0; idx <= value.length; idx++) {
        if (slotMap.has(idx)) {
          for (const block of slotMap.get(idx)) {
            pushCommentedBlock(linesOut, block, childPad);
          }
        }
        if (idx < value.length) {
          const rendered = renderArrayItem(value[idx], idx);
          linesOut.push(
            childPad + rendered + (idx < value.length - 1 ? "," : ""),
          );
        }
      }
      for (const idx of [...slotMap.keys()].filter((k) => k > value.length).sort((a, b) => a - b)) {
        for (const block of slotMap.get(idx)) {
          pushCommentedBlock(linesOut, block, childPad);
        }
      }
      return "[\n" + linesOut.join("\n") + "\n" + pad + "]";
    }

    const entries = Object.entries(value).filter(([, v]) => !isJsonUnserializable(v));
    const mapBlocks = comments.maps.get(pathKey) || [];
    const trailingBlocks =
      path.length === 0 ? [...mapBlocks, ...leftoverExtBlocks] : mapBlocks;
    if (!entries.length && !trailingBlocks.length) return "{}";

    const linesOut = [];
    for (let idx = 0; idx < entries.length; idx++) {
      const [k, v] = entries[idx];
      const rendered = renderNode(v, [...path, k], indent + 2);
      linesOut.push(
        childPad +
          JSON.stringify(k) +
          ": " +
          rendered +
          (idx < entries.length - 1 ? "," : ""),
      );
      if (path.length === 0 && sectionExtBuckets.has(k)) {
        for (const block of sectionExtBuckets.get(k)) {
          pushCommentedBlock(linesOut, block, childPad);
        }
      }
    }
    for (const block of trailingBlocks) {
      pushCommentedBlock(linesOut, block, childPad);
    }
    return "{\n" + linesOut.join("\n") + "\n" + pad + "}";
  }

  return renderNode(obj, [], 0);
}
