import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  applyTextareaEdit,
  editorDiagnostic,
  indentationEdit,
  newlineEdit,
  visualColumnWidth,
} from "../src/utils/editor-helpers.js";
import {
  initialHighlightState,
  normalizeHighlightFormat,
  tokenizeCode,
  tokenizeLine,
} from "../src/utils/editor-highlight.js";
import { editorCompletion } from "../src/utils/editor-completion.js";

test("#13 editor-themes.css uses semi-transparent --ed-selection for every theme including solarized-light and one-monokai", () => {
  const css = readFileSync(new URL("../src/styles/editor-themes.css", import.meta.url), "utf8");
  const matches = [...css.matchAll(/--ed-selection:\s*([^;]+);/g)].map((m) => m[1].trim());
  assert.ok(matches.length >= 7, "expected at least 7 theme --ed-selection declarations");
  for (const val of matches) {
    assert.doesNotMatch(val, /^#/, `--ed-selection must not be opaque hex: ${val}`);
    const alphaMatch =
      val.match(/rgb\([^/]+\/\s*([0-9.]+)\s*\)/i) ||
      val.match(/rgba\([^,]+,[^,]+,[^,]+,\s*([0-9.]+)\s*\)/i);
    assert.ok(alphaMatch, `--ed-selection must specify alpha transparency: ${val}`);
    const alpha = Number(alphaMatch[1]);
    assert.ok(alpha > 0 && alpha < 1, `--ed-selection alpha must be in (0, 1): ${val}`);
  }
});

test("#14 applyTextareaEdit uses execCommand insertText/delete to preserve undo stack and falls back safely", () => {
  function makeEditor(initial, selStart = initial.length, selEnd = initial.length) {
    return {
      value: initial,
      selectionStart: selStart,
      selectionEnd: selEnd,
      focused: false,
      focus() {
        this.focused = true;
      },
      setSelectionRange(start, end) {
        this.selectionStart = start;
        this.selectionEnd = end;
      },
    };
  }

  function makeExec(editor, { fail = false, throwErr = false, partialCorrupt = false } = {}) {
    const calls = [];
    const fn = (cmd, showUi, arg) => {
      calls.push([cmd, showUi, arg]);
      if (throwErr) throw new Error("execCommand unsupported");
      if (partialCorrupt) {
        editor.value = "CORRUPTED";
        return false;
      }
      if (fail) return false;
      const before = editor.value.slice(0, editor.selectionStart);
      const after = editor.value.slice(editor.selectionEnd);
      if (cmd === "delete") {
        editor.value = before + after;
        editor.selectionStart = editor.selectionEnd = before.length;
        return true;
      }
      if (cmd === "insertText") {
        const text = String(arg ?? "");
        editor.value = before + text + after;
        editor.selectionStart = editor.selectionEnd = before.length + text.length;
        return true;
      }
      return false;
    };
    return { fn, calls };
  }

  // 1. Enter between brackets places custom cursor inside block
  const ed1 = makeEditor("{}", 1, 1);
  const { fn: exec1, calls: calls1 } = makeExec(ed1);
  const nlEdit = newlineEdit(ed1.value, 1, 1, "json");
  const r1 = applyTextareaEdit(ed1, nlEdit, exec1);
  assert.equal(r1.changed, true);
  assert.equal(r1.appliedNatively, true);
  assert.equal(ed1.value, "{\n  \n}");
  assert.equal(ed1.selectionStart, 4);
  assert.equal(ed1.selectionEnd, 4);
  assert.equal(calls1[0][0], "insertText");

  // 2. Backspace deletion of empty pair uses execCommand("delete")
  const ed2 = makeEditor('""', 1, 1);
  const { fn: exec2, calls: calls2 } = makeExec(ed2);
  const r2 = applyTextareaEdit(ed2, { start: 0, end: 2, text: "" }, exec2);
  assert.equal(r2.changed, true);
  assert.equal(r2.appliedNatively, true);
  assert.equal(ed2.value, "");
  assert.equal(ed2.selectionStart, 0);
  assert.deepEqual(calls2, [["delete", undefined, undefined]]);

  // 3. Auto-pair wrapping selection preserves wrapped selection range
  const ed3 = makeEditor("hello", 0, 5);
  const { fn: exec3 } = makeExec(ed3);
  const r3 = applyTextareaEdit(
    ed3,
    { start: 0, end: 5, text: '"hello"', cursor: 1, selectionEnd: 6 },
    exec3,
  );
  assert.equal(r3.appliedNatively, true);
  assert.equal(ed3.value, '"hello"');
  assert.equal(ed3.selectionStart, 1);
  assert.equal(ed3.selectionEnd, 6);

  // 4. No-op Shift+Tab on unindented line skips execCommand and reports changed: false
  const ed4 = makeEditor("port: 7890", 0, 0);
  const { fn: exec4, calls: calls4 } = makeExec(ed4);
  const r4 = applyTextareaEdit(ed4, indentationEdit(ed4.value, 0, 0, true), exec4);
  assert.equal(r4.changed, false);
  assert.equal(calls4.length, 0);

  // 5. Fallback when execCommand returns false / throws / partially mutates
  const ed5 = makeEditor("abc", 3, 3);
  const { fn: execFail } = makeExec(ed5, { fail: true });
  const r5 = applyTextareaEdit(ed5, { start: 3, end: 3, text: "\n" }, execFail);
  assert.equal(r5.changed, true);
  assert.equal(r5.appliedNatively, false);
  assert.equal(r5.next, "abc\n");
  assert.equal(ed5.value, "abc");

  const ed6 = makeEditor("abc", 3, 3);
  const { fn: execThrow } = makeExec(ed6, { throwErr: true });
  const r6 = applyTextareaEdit(ed6, { start: 3, end: 3, text: "d" }, execThrow);
  assert.equal(r6.changed, true);
  assert.equal(r6.appliedNatively, false);
  assert.equal(r6.next, "abcd");

  const ed7 = makeEditor("abc", 3, 3);
  const { fn: execCorrupt } = makeExec(ed7, { partialCorrupt: true });
  const r7 = applyTextareaEdit(ed7, { start: 3, end: 3, text: "d" }, execCorrupt);
  assert.equal(r7.appliedNatively, false);
  assert.equal(ed7.value, "abcd");
});

test("#38 editorDiagnostic computes LF textarea offsets accurately under CRLF and CR line endings", () => {
  const crlfYaml = "mode: rule\r\nport: 7890\r\nrules:\r\n  - BAD\r\n";
  const lfYaml = crlfYaml.replace(/\r\n?/g, "\n");
  const yamlDiag = editorDiagnostic("Nested mappings are not allowed at line 4, column 5", crlfYaml);
  assert.equal(yamlDiag.line, 4);
  assert.equal(yamlDiag.column, 5);
  assert.equal(lfYaml.slice(yamlDiag.offset, yamlDiag.offset + 3), "BAD");

  const crlfConf = "[General]\r\nipv6 = true\r\n[Broken\r\n";
  const lfConf = crlfConf.replace(/\r\n?/g, "\n");
  const confDiag = editorDiagnostic("CONF 第 3 行的配置段标题无效", crlfConf);
  assert.equal(confDiag.line, 3);
  assert.equal(lfConf.slice(confDiag.offset, confDiag.offset + 7), "[Broken");

  const crlfJson = '{\r\n  "a": 1,\r\n  bad\r\n}';
  const lfJson = crlfJson.replace(/\r\n?/g, "\n");
  // V8 message with explicit line & column
  const jsonDiag1 = editorDiagnostic(
    "Expected double-quoted property name in JSON at position 16 (line 3 column 3)",
    crlfJson,
  );
  assert.equal(jsonDiag1.line, 3);
  assert.equal(jsonDiag1.column, 3);
  assert.equal(lfJson.slice(jsonDiag1.offset, jsonDiag1.offset + 3), "bad");

  // Legacy position-only JSON error (offset counted against CRLF source)
  const jsonDiag2 = editorDiagnostic("Unexpected token b in JSON at position 16", crlfJson);
  assert.equal(jsonDiag2.line, 3);
  assert.equal(jsonDiag2.column, 3);
  assert.equal(lfJson.slice(jsonDiag2.offset, jsonDiag2.offset + 3), "bad");

  // V8 snippet containing literal CRLF matched against both CRLF and LF inputs
  const crlfJson2 = '{\r\n  "a": 1,\r\n  "b": ]\r\n}';
  const lfJson2 = crlfJson2.replace(/\r\n?/g, "\n");
  let v8Msg = "";
  try {
    JSON.parse(crlfJson2);
  } catch (err) {
    v8Msg = err.message;
  }
  const v8DiagFromCrlf = editorDiagnostic(v8Msg, crlfJson2);
  const v8DiagFromLf = editorDiagnostic(v8Msg, lfJson2);
  assert.equal(v8DiagFromCrlf.line, 3);
  assert.equal(lfJson2[v8DiagFromCrlf.offset], "]");
  assert.deepEqual(v8DiagFromLf, v8DiagFromCrlf);

  // EOF & lone CR
  const crOnly = '{\r  "a": 1\r';
  const lfCrOnly = crOnly.replace(/\r\n?/g, "\n");
  const eofDiag = editorDiagnostic("Unexpected end of JSON input", crOnly);
  assert.equal(eofDiag.line, 3);
  assert.equal(eofDiag.offset, lfCrOnly.length);
});

test("Optimization 1.2: tokenizeLine matches tokenizeCode 100% losslessly across formats and incremental edits", () => {
  const samples = {
    yaml: [
      "--- # doc start",
      "# top comment",
      "mixed-port: 7890",
      "allow-lan: true",
      "flow-obj: { a: [1, 2,",
      '  "three": false',
      "  ], b: null }",
      "script: |-",
      "  line inside block: not-a-key",
      "  still inside block # not-a-comment",
      "",
      "  after empty line still inside block",
      "rules:",
      "  - DOMAIN-SUFFIX,example.com,PROXY,no-resolve",
      "  - &anchor 'quoted''str'",
      "... ",
      "tail: 42",
    ].join("\n"),
    json: [
      "{",
      '  "commentLike": "/* not a comment */",',
      "  /* multi-line",
      "     block comment",
      '  */ "log": {',
      '    "level": "info", // line comment',
      '    "disabled": false,',
      '    "count": -12.5e3,',
      '    "empty": null',
      "  }",
      "}",
    ].join("\n"),
    conf: [
      "[General] # section comment",
      "ipv6 = true",
      "dns-server = 223.5.5.5, 119.29.29.29",
      "[Remote Proxy]",
      "https://example.net/sub, tag=机场, enabled=true, update-interval=86400",
      "[Rule]",
      "; semicolon comment",
      "// slash comment",
      "DOMAIN-SUFFIX,example.com,PROXY,no-resolve",
      "event-interaction https://example.net/script.js",
    ].join("\n"),
    text: "vless://uuid@example.com:443#香港\n\nss://abc@1.1.1.1:8388#US",
  };

  for (const [format, sample] of Object.entries(samples)) {
    const full = tokenizeCode(sample, format);
    const lines = sample.split("\n");
    const fmt = normalizeHighlightFormat(format);
    let state = initialHighlightState(fmt);
    const streamed = [];
    for (const line of lines) {
      const res = tokenizeLine(line, fmt, state);
      streamed.push(res.tokens);
      state = res.state;
    }
    assert.deepEqual(streamed, full, `tokenizeLine must match tokenizeCode for ${format}`);
    const rebuilt = streamed.map((toks) => toks.map((t) => t.text).join("")).join("\n");
    assert.equal(rebuilt, sample, `lossless reconstruction for ${format}`);
  }

  // Incremental state convergence test: inserting & closing a multi-line JSON block comment
  function incrementalTokenize(oldLines, oldTokens, oldStates, nextLines, format) {
    const fmt = normalizeHighlightFormat(format);
    let firstDiff = 0;
    const minLen = Math.min(oldLines.length, nextLines.length);
    while (firstDiff < minLen && oldLines[firstDiff] === nextLines[firstDiff]) firstDiff++;
    let suffix = 0;
    while (
      oldLines.length - 1 - suffix >= firstDiff &&
      nextLines.length - 1 - suffix >= firstDiff &&
      oldLines[oldLines.length - 1 - suffix] === nextLines[nextLines.length - 1 - suffix]
    ) {
      suffix++;
    }
    const oldEnd = oldLines.length - suffix;
    const newEnd = nextLines.length - suffix;
    const nextTokens = oldTokens.slice(0, firstDiff);
    const nextStates = oldStates.slice(0, firstDiff);
    let state = firstDiff > 0 ? oldStates[firstDiff - 1] : initialHighlightState(fmt);
    for (let i = firstDiff; i < newEnd; i++) {
      const res = tokenizeLine(nextLines[i], fmt, state);
      nextTokens.push(res.tokens);
      nextStates.push(res.state);
      state = res.state;
    }
    let expectedOldEntry = oldEnd > 0 ? oldStates[oldEnd - 1] : initialHighlightState(fmt);
    let tailNew = newEnd;
    let tailOld = oldEnd;
    while (tailNew < nextLines.length && state !== expectedOldEntry) {
      const res = tokenizeLine(nextLines[tailNew], fmt, state);
      nextTokens.push(res.tokens);
      nextStates.push(res.state);
      state = res.state;
      expectedOldEntry = oldStates[tailOld];
      tailNew++;
      tailOld++;
    }
    for (let i = tailOld; i < oldTokens.length; i++) {
      nextTokens.push(oldTokens[i]);
      nextStates.push(oldStates[i]);
    }
    return { tokens: nextTokens, states: nextStates };
  }

  const baseJson = '{\n  "a": 1,\n  "b": 2,\n  "c": 3\n}';
  const baseLines = baseJson.split("\n");
  let s = initialHighlightState("json");
  const baseTokens = [];
  const baseStates = [];
  for (const line of baseLines) {
    const r = tokenizeLine(line, "json", s);
    baseTokens.push(r.tokens);
    baseStates.push(r.state);
    s = r.state;
  }
  const editedJson = '{\n  /* "a": 1,\n  "b": 2,\n  "c": 3\n}';
  const inc = incrementalTokenize(baseLines, baseTokens, baseStates, editedJson.split("\n"), "json");
  assert.deepEqual(inc.tokens, tokenizeCode(editedJson, "json"));
});

test("Optimization 1.3: editorCompletion skips preceding closed JSON subtrees & limits slices to current line accurately", () => {
  // Build a large sing-box config with 200 preceding outbounds (including strings with braces/quotes and comments)
  const outbounds = Array.from({ length: 200 }, (_, i) =>
    `    { "type": "vless", "tag": "node-{${i}}-\\"x\\"", "server": "1.1.1.${i % 255}", "server_port": 443, "tls": { "enabled": true, "server_name": "a.example" } }`,
  ).join(",\n");
  const largeSingbox = [
    "{",
    '  "log": { "level": "info" },',
    '  "outbounds": [',
    outbounds,
    "  ],",
    '  "route": {',
    '    "rules": [',
    '      { "protocol": "dns", "action": "hijack-dns" },',
    '      { "action": "sniff", "sni',
    '      },',
    '      { "outbound": "DIRECT" }',
    "    ]",
    "  }",
    "}",
  ].join("\n");
  const pos = largeSingbox.lastIndexOf('"sni') + 4;
  const res = editorCompletion(largeSingbox, pos, {
    client: "singbox",
    format: "json",
    scope: "preview",
  });
  assert.ok(res, "expected completion inside large sing-box route rule");
  assert.ok(res.fields.includes("sniffer"), "discriminator action=sniff must still resolve sniffer");
  assert.equal(res.fields.includes("action"), false, "existing key action must be excluded");

  // Root-level sibling exclusion when preceding closed outbounds/log AND trailing route exist
  const rootKeyText = largeSingbox.replace(
    '  "route": {',
    '  "dn\n  ,"route": {',
  );
  const rootPos = rootKeyText.indexOf('"dn') + 3;
  const rootRes = editorCompletion(rootKeyText, rootPos, {
    client: "singbox",
    format: "json",
    scope: "preview",
  });
  assert.ok(rootRes.fields.includes("dns"), "unadded root key dns should be offered");
  assert.equal(rootRes.fields.includes("log"), false, "preceding closed log must remain excluded");
  assert.equal(rootRes.fields.includes("outbounds"), false, "preceding closed outbounds must remain excluded");
  assert.equal(rootRes.fields.includes("route"), false, "trailing sibling route must remain excluded");

  // Nested sibling object inside the same object (tls: {...}) stays excluded while sibling discriminator (type: vless) works
  const nestedObjText = '{\r\n  "outbounds": [\r\n    { "type": "vless", "tls": { "enabled": true, "alpn": ["h2"] }, "ser\r\n    }\r\n  ]\r\n}';
  const nestedPos = nestedObjText.lastIndexOf('"ser') + 4;
  const nestedRes = editorCompletion(nestedObjText, nestedPos, {
    client: "singbox",
    format: "json",
    scope: "preview",
  });
  assert.ok(nestedRes?.fields.includes("server"));
  assert.ok(nestedRes?.fields.includes("server_port"));
  assert.equal(nestedRes?.fields.includes("tls"), false);
  assert.equal(nestedRes?.fields.includes("type"), false);

  // Xray deeply nested streamSettings after 100 preceding outbounds
  const xrayOuts = Array.from({ length: 100 }, (_, i) =>
    `    { "tag": "n-${i}", "protocol": "trojan", "settings": { "servers": [{ "address": "1.1.1.1", "port": 443 }] } }`,
  ).join(",\n");
  const xrayBig = `{\n  "outbounds": [\n${xrayOuts},\n    { "protocol": "vless", "streamSettings": { "network": "ws", "wsSettings": { "pa\n    } } }\n  ]\n}`;
  const xrayPos = xrayBig.lastIndexOf('"pa') + 3;
  const xrayRes = editorCompletion(xrayBig, xrayPos, {
    client: "xray",
    format: "json",
    scope: "preview",
  });
  assert.ok(xrayRes?.fields.includes("path"));

  // node-import scope with preceding closed outbounds array
  const nodeImportText = '{\n  "outbounds": [ { "type": "direct", "tag": "DIRECT" } ],\n  "';
  const nodeImportRes = editorCompletion(nodeImportText, nodeImportText.length, {
    client: "singbox",
    format: "json",
    scope: "node-import",
  });
  assert.ok(nodeImportRes);
  assert.equal(nodeImportRes.fields.includes("outbounds"), false);

  // Unclosed block comment before cursor must suppress completion
  const unclosedBlock = '{\n  /* unclosed\n  "outbounds": [],\n  "ro';
  assert.equal(
    editorCompletion(unclosedBlock, unclosedBlock.length, {
      client: "singbox",
      format: "json",
      scope: "preview",
    }),
    null,
  );

  // Comment right after */ is NOT inside comment
  const afterBlock = '{\n  "log": { /* ok */ "level": "info" },\n  /* ok */"ro';
  const afterBlockRes = editorCompletion(afterBlock, afterBlock.length, {
    client: "singbox",
    format: "json",
    scope: "preview",
  });
  assert.ok(afterBlockRes?.fields.includes("route"));

  // CONF backward section lookup with many preceding lines
  const largeConf = [
    "[General]",
    ...Array.from({ length: 100 }, (_, i) => `custom-${i} = ${i}`),
    "[Proxy Group]",
    "香港 = sel",
    "[Rule]",
    "DOMAIN-SUFFIX,example.com,PROXY",
  ].join("\n");
  const confPos = largeConf.indexOf("香港 = sel") + "香港 = sel".length;
  const confRes = editorCompletion(largeConf, confPos, {
    client: "loon",
    format: "conf",
    scope: "preview",
  });
  assert.ok(confRes?.fields.includes("select"));
  assert.equal(confRes.end, confPos);

  // YAML completion on mid-file line with comment on a later line
  const yamlMid = "dns:\n  en\n# later comment\n  ipv6: true\n";
  const yamlPos = yamlMid.indexOf("  en") + 4;
  const yamlRes = editorCompletion(yamlMid, yamlPos, {
    client: "clash",
    format: "yaml",
    scope: "preview",
  });
  assert.ok(yamlRes?.fields.includes("enable"));
  assert.equal(yamlRes.end, yamlPos);
});

test("Optimization 1.4: visualColumnWidth handles ASCII, tabs, CJK double-width chars, and emojis", () => {
  assert.equal(visualColumnWidth("hello", 2), 5);
  assert.equal(visualColumnWidth("\t", 2), 2);
  assert.equal(visualColumnWidth(" \t", 2), 2);
  assert.equal(visualColumnWidth("  \t", 2), 4);
  assert.equal(visualColumnWidth("节点: ", 2), 6);
  assert.equal(visualColumnWidth("香港-HK", 2), 7);
  assert.equal(visualColumnWidth("🟣 Default = ", 2), 13);
  assert.equal(visualColumnWidth("\t中文", 2), 6);
});

test("SFC structural guards for #39, #61, #62, UiTabs keyboard nav, and UiField non-nested form", () => {
  const appVue = readFileSync(new URL("../src/App.vue", import.meta.url), "utf8");
  assert.match(appVue, /stopWorkspaceSync\s*=\s*watch\(/);
  assert.match(appVue, /stopWorkspaceSync\?\.\(\)/);

  const uiField = readFileSync(new URL("../src/components/ui/UiField.vue", import.meta.url), "utf8");
  assert.doesNotMatch(uiField, /<form\b/);

  const uiTabs = readFileSync(new URL("../src/components/ui/UiTabs.vue", import.meta.url), "utf8");
  assert.match(uiTabs, /:tabindex="activeId === id \? 0 : -1"/);
  assert.match(uiTabs, /ArrowRight/);
  assert.match(uiTabs, /ArrowLeft/);

  const codeEditorModal = readFileSync(
    new URL("../src/components/modals/CodeEditorModal.vue", import.meta.url),
    "utf8",
  );
  assert.match(codeEditorModal, /:inert="confirmExit"/);
  assert.match(codeEditorModal, /confirmDialogRef/);

  const nodesModal = readFileSync(
    new URL("../src/components/modals/NodesModal.vue", import.meta.url),
    "utf8",
  );
  assert.match(nodesModal, /:inert="Boolean\(pendingSwitchClient\)"/);
  assert.match(nodesModal, /switchDialogRef/);

  const ruleSourcesEditor = readFileSync(
    new URL("../src/components/subgraft/RuleSourcesEditor.vue", import.meta.url),
    "utf8",
  );
  assert.match(ruleSourcesEditor, /const \{ tag: _removed, \.\.\.rest \} = file/);
  assert.match(ruleSourcesEditor, /canRename\.value && file\.tag/);
});
