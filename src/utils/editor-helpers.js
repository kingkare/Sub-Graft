const indentUnit = "  ";
const brackets = { "{": "}", "[": "]", "(": ")" };
export const EDITOR_PAIRS = { ...brackets, '"': '"' };

export const lineStartAt = (text, position) =>
  position ? text.lastIndexOf("\n", position - 1) + 1 : 0;

let completionModulePromise;
let completionFn = null;

export function loadEditorCompletion() {
  if (completionFn) return Promise.resolve(completionFn);
  completionModulePromise ??= import("./editor-completion.js")
    .then((mod) => {
      completionFn = mod.editorCompletion;
      return completionFn;
    })
    .catch((err) => {
      completionModulePromise = undefined;
      throw err;
    });
  return completionModulePromise;
}

export function getLoadedCompletion() {
  return completionFn;
}

function isInsideQuotes(str, format) {
  let quote = "";
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (quote) {
      if (quote === '"' && ch === "\\") {
        i++;
        continue;
      }
      if (quote === "'" && ch === "'" && format === "yaml" && str[i + 1] === "'") {
        i++;
        continue;
      }
      if (ch === quote) quote = "";
    } else if (ch === '"' || (format === "yaml" && ch === "'")) {
      quote = ch;
    } else if (
      format === "yaml" &&
      ch === "#" &&
      (i === 0 || str[i - 1] === " " || str[i - 1] === "\t")
    ) {
      break;
    } else if (format === "json" && ch === "/" && str[i + 1] === "/") {
      break;
    }
  }
  return Boolean(quote);
}

export function newlineEdit(text, start, end, format) {
  if (format === "text" || format === "plain") {
    return { start, end, text: "\n" };
  }
  const lineStart = lineStartAt(text, start);
  const before = text.slice(lineStart, start);
  const after = /^[ \t]*([}\])])/.exec(text.slice(end));
  const indent = /^[ \t]*/.exec(before)[0];
  const content = before.slice(indent.length);
  const yamlList = format === "yaml" && /^-[ \t]+/.exec(content);
  if (yamlList && content.trim() === "-") {
    const previousIndent = indent.replace(/(?: {1,2}|\t)$/, "");
    return { start: lineStart, end, text: previousIndent };
  }
  const inQuotes = isInsideQuotes(before, format);
  const significant = (
    format === "yaml" && !inQuotes ? content.replace(/[ \t]+#.*$/, "") : content
  ).trimEnd();
  const close = !inQuotes && format !== "conf" && brackets[significant.at(-1)];
  const yamlBlock =
    !inQuotes &&
    format === "yaml" &&
    /^[^#]*:(?:[ \t]+[|>][+-]?)?$/.test(significant);
  const yamlListMapping =
    !inQuotes && Boolean(yamlList && /^-[ \t]+[\w$.-]+:/.test(content));
  let nextIndent = indent;
  if (yamlList && yamlBlock) {
    nextIndent += " ".repeat(yamlList[0].length) + indentUnit;
  } else if (yamlListMapping) {
    nextIndent += " ".repeat(yamlList[0].length) + (close ? indentUnit : "");
  } else if (close || yamlBlock) {
    nextIndent += indentUnit;
  } else if (yamlList && !inQuotes) {
    nextIndent += "- ";
  }
  const newline = "\n" + nextIndent;
  return close && after?.[1] === close
    ? {
        start,
        end: end + after[0].length - 1,
        text: newline + "\n" + indent,
        cursor: start + newline.length,
      }
    : { start, end, text: newline };
}

export function indentationEdit(text, start, end, outdent) {
  const first = lineStartAt(text, start);
  if (start === end && !outdent) {
    const column = text.slice(first, start).replace(/\t/g, indentUnit).length;
    return {
      start,
      end,
      text: " ".repeat(indentUnit.length - (column % indentUnit.length)),
    };
  }
  const last = lineStartAt(text, end > start ? end - 1 : end);
  const lineEnd = text.indexOf("\n", last);
  const blockEnd = lineEnd < 0 ? text.length : lineEnd;
  const lines = text.slice(first, blockEnd).split("\n");
  const changes = lines.map((line) =>
    outdent ? -(/^(?: {1,2}|\t)/.exec(line)?.[0].length || 0) : indentUnit.length,
  );
  const updated = lines.map((line, i) =>
    outdent ? line.slice(-changes[i]) : indentUnit + line,
  );
  const cursor = Math.max(first, start + changes[0]);
  const selectionEnd =
    end === start
      ? cursor
      : Math.max(
          cursor,
          end + changes.reduce((sum, change) => sum + change, 0),
        );
  return {
    start: first,
    end: blockEnd,
    text: updated.join("\n"),
    cursor,
    selectionEnd,
  };
}

function isWideCodePoint(cp) {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    cp === 0x2329 ||
    cp === 0x232a ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3040 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

function isZeroWidthCodePoint(cp) {
  return (
    cp === 0x200d ||
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0xfe00 && cp <= 0xfe0f)
  );
}

export function visualColumnWidth(lineText, tabSize = 2) {
  const str = String(lineText ?? "");
  const step = Math.max(1, Number(tabSize) || 2);
  let col = 0;
  for (const ch of str) {
    const cp = ch.codePointAt(0);
    if (cp === 9) {
      col += step - (col % step);
    } else if (isZeroWidthCodePoint(cp)) {
      continue;
    } else if (isWideCodePoint(cp)) {
      col += 2;
    } else {
      col += 1;
    }
  }
  return col;
}

export function applyTextareaEdit(editor, edit, execCommand) {
  const prev = editor.value;
  const next = prev.slice(0, edit.start) + edit.text + prev.slice(edit.end);
  const cursor = edit.cursor ?? edit.start + edit.text.length;
  const selectionEnd = edit.selectionEnd ?? cursor;
  if (next === prev) {
    editor.setSelectionRange(cursor, selectionEnd);
    return { next, cursor, selectionEnd, changed: false, appliedNatively: true };
  }
  const runCommand =
    execCommand ??
    (typeof document !== "undefined" && typeof document.execCommand === "function"
      ? document.execCommand.bind(document)
      : null);
  let appliedNatively = false;
  if (runCommand) {
    if (typeof document !== "undefined" && document.activeElement !== editor) {
      editor.focus?.({ preventScroll: true });
    }
    editor.setSelectionRange(edit.start, edit.end);
    try {
      const ok =
        edit.text === ""
          ? runCommand("delete")
          : runCommand("insertText", false, edit.text);
      if (ok && editor.value === next) {
        appliedNatively = true;
      }
    } catch {
      appliedNatively = false;
    }
    if (appliedNatively) {
      editor.setSelectionRange(cursor, selectionEnd);
    } else if (editor.value !== prev) {
      editor.value = next;
    }
  }
  return { next, cursor, selectionEnd, changed: true, appliedNatively };
}

export function editorDiagnostic(message, text) {
  const raw = String(text ?? "");
  const normalized = raw.replace(/\r\n?/g, "\n");
  const yaml = message.match(/line\s+(\d+),?\s+column\s+(\d+)/i);
  const json = message.match(
    /position\s+(\d+)(?:\s+\(line\s+(\d+)\s+column\s+(\d+)\))?/i,
  );
  const conf = message.match(/第\s*(\d+)\s*行|\bline\s+(\d+)\b/i);
  let line = yaml
    ? Number(yaml[1])
    : json?.[2]
      ? Number(json[2])
      : conf
        ? Number(conf[1] || conf[2])
        : 0;
  let column = yaml ? Number(yaml[2]) : json?.[3] ? Number(json[3]) : 0;
  let rawOffset = json ? Number(json[1]) : null;
  let offsetSource = raw;
  if (json && !line) {
    const prefix = raw.slice(0, rawOffset).replace(/\r\n?/g, "\n").split("\n");
    line = prefix.length;
    column = prefix.at(-1).length + 1;
  }
  if (!line && /unexpected end of json|unterminated/i.test(message)) {
    rawOffset = normalized.length;
    offsetSource = normalized;
  }
  if (!line && rawOffset === null) {
    const v8 = message.match(
      /unexpected token '([\s\S]+?)',\s*(\.\.\.)?"([\s\S]+?)"(?:\.\.\.)?\s+is not valid JSON/i,
    );
    if (v8) {
      const [, token, hasLeadEllipsis, snippet] = v8;
      const normSnippet = snippet.replace(/\r\n?/g, "\n");
      const normToken = token.replace(/\r\n?/g, "\n");
      const snipIdx = normalized.indexOf(normSnippet);
      if (snipIdx >= 0) {
        const target = hasLeadEllipsis
          ? Math.min(10, Math.max(0, normSnippet.length - normToken.length))
          : 0;
        let best = -1;
        let pos = normSnippet.indexOf(normToken);
        while (pos >= 0) {
          if (best < 0 || Math.abs(pos - target) < Math.abs(best - target)) {
            best = pos;
          }
          pos = normSnippet.indexOf(normToken, pos + 1);
        }
        rawOffset = snipIdx + Math.max(0, best);
        offsetSource = normalized;
      }
    }
  }
  if (!line && rawOffset === null) {
    const token = message.match(/unexpected token ['"]([\s\S]+?)['"]/i)?.[1];
    if (token) {
      rawOffset = normalized.indexOf(token.replace(/\r\n?/g, "\n"));
      offsetSource = normalized;
    }
  }
  if (!line && rawOffset === null) {
    const field = message
      .match(/(?:此部分不包含配置字段：|does not (?:include|contain)[^:：]*[:：]\s*)(.+)/i)?.[1]
      ?.trim();
    if (field) {
      rawOffset =
        ['"' + field + '"', field + ":", "[" + field + "]"]
          .map((key) => normalized.indexOf(key))
          .find((position) => position >= 0) ?? null;
      offsetSource = normalized;
    }
  }
  if (!line && rawOffset !== null && rawOffset >= 0) {
    const prefix = offsetSource.slice(0, rawOffset).replace(/\r\n?/g, "\n").split("\n");
    line = prefix.length;
    column = prefix.at(-1).length + 1;
  }
  const chunks = normalized.match(/[^\n]*(?:\n|$)/g) || [];
  const offset = line
    ? Math.min(
        normalized.length,
        chunks
          .slice(0, line - 1)
          .reduce((sum, chunk) => sum + chunk.length, 0) +
          Math.max(0, column - 1),
      )
    : 0;
  return { message, line, column, offset };
}
