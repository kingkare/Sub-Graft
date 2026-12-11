<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useId, watch } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import { DEFAULT_EDITOR_THEME } from "@/shared/editor-themes.js";
import { validateEditor } from "@/shared/compiler.js";
import {
  EDITOR_PAIRS,
  applyTextareaEdit,
  editorDiagnostic,
  getLoadedCompletion,
  indentationEdit,
  lineStartAt,
  loadEditorCompletion,
  newlineEdit,
  visualColumnWidth,
} from "@/utils/editor-helpers.js";
import {
  initialHighlightState,
  normalizeHighlightFormat,
  tokenizeLine,
} from "@/utils/editor-highlight.js";
import UiIcon from "@/components/ui/UiIcon.vue";
import UiScrollbar from "@/components/ui/UiScrollbar.vue";

const EDITOR_LINE_HEIGHT = 20; // Matches the fixed line height in editor-themes.css.
const SCROLL_OVERSCAN_LINES = 12;
const HIGHLIGHT_DEBOUNCE_LINES = 600;
const HIGHLIGHT_DEBOUNCE_MS = 80;
const COMPLETION_DEBOUNCE_MS = 120;
const COMPLETION_POPUP_MAX_WIDTH = 280;
const COMPLETION_POPUP_MAX_HEIGHT = 224;
const COMPLETION_FLIP_THRESHOLD = 160;

function countLines(text) {
  let lines = 1;
  let idx = -1;
  while ((idx = text.indexOf("\n", idx + 1)) !== -1) lines++;
  return lines;
}

const props = defineProps({
  modelValue: { type: String, default: "" },
  format: { type: String, default: "yaml" }, // yaml | json | conf | text
  scope: { type: String, default: "fragment" }, // preview | section-preview | rule | dns-rule | fragment | node-import
  section: { type: String, default: "" },
  readonly: { type: Boolean, default: false },
  rows: { type: Number, default: 8 },
  placeholder: { type: String, default: "" },
  tall: { type: Boolean, default: false },
});

const emit = defineEmits(["update:modelValue", "typing", "save"]);

const store = useSubGraft();
const { t, locale, isEn } = useI18n();
const editorId = useId();
const textareaRef = ref(null);
const completionPopupRef = ref(null);
const completionListRef = ref(null);
const gutterInnerRef = ref(null);
const highlightRef = ref(null);

const diagnostics = ref([]);
const diagnosticIndex = ref(0);
const activeDiagnosticIndex = ref(0);
const statusState = ref("idle"); // idle | pending | valid | invalid
const validKind = ref("format"); // format | config

const completionOpen = ref(false);
const completionItems = ref([]);
const completionKinds = ref({});
const completionRange = ref(null);
const completionIndex = ref(0);
const completionStyle = ref({});

const isComposing = ref(false);
const highlightStale = ref(false);
const showHighlightOverlay = computed(() => !isComposing.value && !highlightStale.value);

let validationTimer = null;
let validationSeq = 0;
let completionTimer = null;
let completionSeq = 0;
let highlightTimer = null;
let scrollRaf = 0;
let resizeObserver;
let completionListenersBound = false;
let localEditValue = null;
let isApplyingEdit = false;

let cachedFormat = "";
let cachedLines = [];
let cachedTokens = [];
let cachedExitStates = [];

const activeTheme = computed(
  () => store.prefs.value.editorTheme || DEFAULT_EDITOR_THEME,
);

const normalizedText = computed(() =>
  String(props.modelValue ?? "").replace(/\r\n?/g, "\n"),
);

const lineCount = computed(() => countLines(normalizedText.value));

const gutterWidth = computed(
  () => Math.min(6, Math.max(2, String(lineCount.value).length)) * 8 + 16,
);

const scrollTop = ref(0);
const scrollLeft = ref(0);
const viewportHeight = ref(props.rows * EDITOR_LINE_HEIGHT);
const firstRenderedLine = computed(() =>
  Math.min(
    lineCount.value - 1,
    Math.max(0, Math.floor(scrollTop.value / EDITOR_LINE_HEIGHT) - SCROLL_OVERSCAN_LINES),
  ),
);
const lastRenderedLine = computed(() =>
  Math.min(
    lineCount.value,
    Math.ceil((scrollTop.value + viewportHeight.value) / EDITOR_LINE_HEIGHT) + SCROLL_OVERSCAN_LINES,
  ),
);
const virtualOffsetY = computed(
  () => firstRenderedLine.value * EDITOR_LINE_HEIGHT - scrollTop.value,
);
const gutterTransformStyle = computed(() => ({
  transform: `translate3d(0, ${virtualOffsetY.value}px, 0)`,
}));
const highlightTransformStyle = computed(() => ({
  transform: `translate3d(${-scrollLeft.value}px, ${virtualOffsetY.value}px, 0)`,
}));

const highlightedLines = shallowRef([]);
const renderedHighlights = computed(() =>
  highlightedLines.value.slice(firstRenderedLine.value, lastRenderedLine.value),
);

function diffLineBounds(oldLines, nextLines) {
  const minLen = Math.min(oldLines.length, nextLines.length);
  let firstDiff = 0;
  while (firstDiff < minLen && oldLines[firstDiff] === nextLines[firstDiff]) {
    firstDiff++;
  }
  let suffixMatch = 0;
  while (
    oldLines.length - 1 - suffixMatch >= firstDiff &&
    nextLines.length - 1 - suffixMatch >= firstDiff &&
    oldLines[oldLines.length - 1 - suffixMatch] ===
      nextLines[nextLines.length - 1 - suffixMatch]
  ) {
    suffixMatch++;
  }
  return {
    firstDiff,
    oldEnd: oldLines.length - suffixMatch,
    newEnd: nextLines.length - suffixMatch,
  };
}

function updateHighlightCache(text, format, precomputed = null) {
  const fmt = normalizeHighlightFormat(format);
  const nextLines = precomputed?.nextLines ?? text.split("\n");

  if (fmt !== cachedFormat || !cachedLines.length) {
    const tokens = new Array(nextLines.length);
    const states = new Array(nextLines.length);
    let state = initialHighlightState(fmt);
    for (let i = 0; i < nextLines.length; i++) {
      const res = tokenizeLine(nextLines[i], fmt, state);
      tokens[i] = res.tokens;
      states[i] = res.state;
      state = res.state;
    }
    cachedFormat = fmt;
    cachedLines = nextLines;
    cachedTokens = tokens;
    cachedExitStates = states;
    highlightedLines.value = tokens;
    return;
  }

  const { firstDiff, oldEnd, newEnd } =
    precomputed?.bounds ?? diffLineBounds(cachedLines, nextLines);
  if (firstDiff === cachedLines.length && firstDiff === nextLines.length) {
    return;
  }

  const nextTokens = cachedTokens.slice(0, firstDiff);
  const nextStates = cachedExitStates.slice(0, firstDiff);
  let state = firstDiff > 0 ? cachedExitStates[firstDiff - 1] : initialHighlightState(fmt);

  for (let i = firstDiff; i < newEnd; i++) {
    const res = tokenizeLine(nextLines[i], fmt, state);
    nextTokens.push(res.tokens);
    nextStates.push(res.state);
    state = res.state;
  }

  let expectedOldEntry = oldEnd > 0 ? cachedExitStates[oldEnd - 1] : initialHighlightState(fmt);
  let tailNewIdx = newEnd;
  let tailOldIdx = oldEnd;

  while (tailNewIdx < nextLines.length && state !== expectedOldEntry) {
    const res = tokenizeLine(nextLines[tailNewIdx], fmt, state);
    nextTokens.push(res.tokens);
    nextStates.push(res.state);
    state = res.state;
    expectedOldEntry = cachedExitStates[tailOldIdx];
    tailNewIdx++;
    tailOldIdx++;
  }

  for (let i = tailOldIdx; i < cachedTokens.length; i++) {
    nextTokens.push(cachedTokens[i]);
    nextStates.push(cachedExitStates[i]);
  }

  cachedLines = nextLines;
  cachedTokens = nextTokens;
  cachedExitStates = nextStates;
  highlightedLines.value = nextTokens;
}

watch(
  [normalizedText, () => props.format],
  ([text, format], previous) => {
    clearTimeout(highlightTimer);
    highlightTimer = null;
    const fmt = normalizeHighlightFormat(format);
    const sameFormat = previous && fmt === cachedFormat && cachedLines.length > 0;

    if (!previous?.[0] || !sameFormat || props.readonly) {
      updateHighlightCache(text, format);
      highlightStale.value = false;
      return;
    }

    const nextLines = text.split("\n");
    const bounds = diffLineBounds(cachedLines, nextLines);
    const changedSpan = Math.max(
      bounds.oldEnd - bounds.firstDiff,
      bounds.newEnd - bounds.firstDiff,
    );

    if (changedSpan <= HIGHLIGHT_DEBOUNCE_LINES) {
      updateHighlightCache(text, format, { nextLines, bounds });
      highlightStale.value = false;
    } else {
      highlightStale.value = true;
      highlightTimer = setTimeout(() => {
        highlightTimer = null;
        updateHighlightCache(normalizedText.value, props.format);
        highlightStale.value = false;
      }, HIGHLIGHT_DEBOUNCE_MS);
    }
  },
  { immediate: true },
);

const errorLines = computed(
  () => new Set(diagnostics.value.filter((d) => d.line).map((d) => d.line)),
);

const hasJumpableDiagnostic = computed(() =>
  diagnostics.value.some((d) => d.line),
);

function formatDiagnosticStatus(idx = activeDiagnosticIndex.value) {
  const item = diagnostics.value[idx];
  if (!item) return "";
  const count = diagnostics.value.length;
  const pos = item.line
    ? isEn.value
      ? `Line ${item.line}${item.column ? `, Col ${item.column}` : ""}  `
      : `第 ${item.line} 行${item.column ? ` · 第 ${item.column} 列` : ""}  `
    : "";
  return `${count > 1 ? `${idx + 1}/${count}  ` : ""}${pos}${item.message}`;
}

const statusText = computed(() => {
  if (statusState.value === "pending") return t("检查中…", "Checking...");
  if (statusState.value === "valid") {
    return validKind.value === "config"
      ? t("配置有效", "Valid config")
      : t("格式有效", "Valid syntax");
  }
  if (statusState.value === "invalid") return formatDiagnosticStatus();
  return t("自动检查", "Auto-check");
});

function clearDiagnostics(nextStatus = "idle") {
  clearTimeout(validationTimer);
  validationTimer = null;
  validationSeq++;
  diagnostics.value = [];
  diagnosticIndex.value = 0;
  activeDiagnosticIndex.value = 0;
  statusState.value = nextStatus;
}

function setDiagnostics(errors, kind = "format", sourceText = props.modelValue || "") {
  const list = (errors || []).map((msg) =>
    editorDiagnostic(msg, sourceText),
  );
  diagnostics.value = list;
  diagnosticIndex.value = 0;
  activeDiagnosticIndex.value = 0;
  validKind.value = kind;
  statusState.value = list.length ? "invalid" : "valid";
}

function jumpToDiagnostic(advance = true) {
  const editor = textareaRef.value;
  if (!editor || !diagnostics.value.length) return;
  const diag = diagnostics.value[diagnosticIndex.value];
  activeDiagnosticIndex.value = diagnosticIndex.value;
  editor.focus({ preventScroll: true });
  if (diag?.offset !== undefined) {
    const pos = Math.min(editor.value.length, Math.max(0, diag.offset));
    editor.setSelectionRange(pos, pos);
    editor.scrollTop = Math.max(0, (diag.line - 2) * EDITOR_LINE_HEIGHT);
    syncScroll();
  }
  if (advance) {
    diagnosticIndex.value = (diagnosticIndex.value + 1) % diagnostics.value.length;
  }
}

function focusErrors(errors) {
  clearTimeout(validationTimer);
  setDiagnostics(errors);
  jumpToDiagnostic(false);
}

function scheduleCheck(text) {
  if (props.readonly || props.scope === "node-import") {
    return;
  }
  clearTimeout(validationTimer);
  if (props.scope === "outbound-extra" && !String(text || "").trim()) {
    diagnostics.value = [];
    diagnosticIndex.value = 0;
    activeDiagnosticIndex.value = 0;
    statusState.value = "idle";
    return;
  }
  statusState.value = "pending";
  const seq = ++validationSeq;
  validationTimer = setTimeout(() => {
    if (seq !== validationSeq) return;
    try {
      const client = store.state.project.client;
      const result = validateEditor({
        client,
        scope: props.scope,
        text,
        section: props.scope === "section-preview"
          ? props.section || store.state.previewSection
          : "",
        locale: locale.value,
      });
      if (seq !== validationSeq) return;
      setDiagnostics(
        result.errors,
        props.scope === "preview" ? "config" : "format",
        text,
      );
    } catch (error) {
      if (seq === validationSeq) setDiagnostics([error.message], "format", text);
    }
  }, 150);
}

function flushScroll() {
  scrollRaf = 0;
  const editor = textareaRef.value;
  if (!editor) return;
  scrollTop.value = editor.scrollTop;
  scrollLeft.value = editor.scrollLeft;
}

function syncScroll() {
  if (scrollRaf) return;
  scrollRaf = requestAnimationFrame(flushScroll);
}

function onEditorScroll() {
  if (completionOpen.value) {
    cancelCompletions();
  }
  syncScroll();
}

function onViewportChange(event) {
  if (!completionOpen.value) return;
  if (
    event?.type === "scroll" &&
    event.target instanceof Node &&
    completionPopupRef.value?.contains(event.target)
  ) {
    return;
  }
  cancelCompletions();
}

function bindCompletionListeners() {
  if (completionListenersBound || typeof window === "undefined") return;
  completionListenersBound = true;
  window.addEventListener("resize", onViewportChange);
  window.addEventListener("scroll", onViewportChange, {
    capture: true,
    passive: true,
  });
}

function unbindCompletionListeners() {
  if (!completionListenersBound || typeof window === "undefined") return;
  completionListenersBound = false;
  window.removeEventListener("resize", onViewportChange);
  window.removeEventListener("scroll", onViewportChange, true);
}

function hideCompletionPopover() {
  try {
    if (completionPopupRef.value?.matches?.(":popover-open")) {
      completionPopupRef.value.hidePopover();
    }
  } catch {
    // Ignore environments without Popover API
  }
}

function cancelCompletions(close = true) {
  clearTimeout(completionTimer);
  completionTimer = null;
  completionSeq++;
  if (close) {
    hideCompletionPopover();
    unbindCompletionListeners();
    completionOpen.value = false;
  }
}

watch(completionOpen, (open) => {
  if (!open) {
    hideCompletionPopover();
    unbindCompletionListeners();
  }
});

watch(completionIndex, (idx) => {
  if (!completionOpen.value) return;
  void nextTick(() => {
    const item = completionListRef.value?.children?.[idx];
    item?.scrollIntoView?.({ block: "nearest" });
  });
});

function positionCompletionPopup(editor) {
  const rect = editor.getBoundingClientRect();
  const pad = 8;
  const gap = 4;
  const before = editor.value.slice(0, editor.selectionStart);
  const lineIdx = countLines(before) - 1;
  const lineBefore = before.slice(before.lastIndexOf("\n") + 1);
  const colIdx = visualColumnWidth(lineBefore, 2);
  const charWidth = 7.8;

  const popupWidth = Math.min(
    COMPLETION_POPUP_MAX_WIDTH,
    Math.max(160, window.innerWidth - pad * 2),
  );
  const rawCaretTop = rect.top + 8 + lineIdx * EDITOR_LINE_HEIGHT - editor.scrollTop;
  const caretTop = Math.max(
    rect.top,
    Math.min(rawCaretTop, rect.bottom - EDITOR_LINE_HEIGHT),
  );
  const caretBottom = caretTop + EDITOR_LINE_HEIGHT;

  const rawCaretLeft = rect.left + 12 + colIdx * charWidth - editor.scrollLeft;
  const anchoredLeft = Math.max(rect.left + 8, Math.min(rawCaretLeft, rect.right - 24));
  const left = Math.max(
    pad,
    Math.min(anchoredLeft, window.innerWidth - popupWidth - pad),
  );

  const spaceBelow = window.innerHeight - caretBottom - gap - pad;
  const spaceAbove = caretTop - gap - pad;
  const openAbove = spaceBelow < COMPLETION_FLIP_THRESHOLD && spaceAbove > spaceBelow;
  const maxHeight = Math.min(
    COMPLETION_POPUP_MAX_HEIGHT,
    Math.max(96, openAbove ? spaceAbove : spaceBelow),
  );

  completionStyle.value = openAbove
    ? {
        left: `${left}px`,
        bottom: `${Math.max(pad, window.innerHeight - caretTop + gap)}px`,
        maxHeight: `${maxHeight}px`,
        "--subgraft-popover-max-h": `${maxHeight}px`,
      }
    : {
        left: `${left}px`,
        top: `${Math.max(pad, Math.min(caretBottom + gap, window.innerHeight - maxHeight - pad))}px`,
        maxHeight: `${maxHeight}px`,
        "--subgraft-popover-max-h": `${maxHeight}px`,
      };
}

function onFocus() {
  if (!props.readonly && props.format !== "text") {
    void loadEditorCompletion().catch(() => {});
  }
}

async function openCompletions(explicit = false, expectedSeq) {
  const editor = textareaRef.value;
  if (
    !editor ||
    props.readonly ||
    props.format === "text" ||
    isComposing.value ||
    editor.selectionStart !== editor.selectionEnd
  ) {
    cancelCompletions();
    return;
  }
  const seq = expectedSeq ?? ++completionSeq;
  let engine = getLoadedCompletion();
  if (!engine) {
    try {
      engine = await loadEditorCompletion();
    } catch {
      return;
    }
    if (
      seq !== completionSeq ||
      editor !== textareaRef.value ||
      props.readonly ||
      props.format === "text" ||
      isComposing.value ||
      editor.selectionStart !== editor.selectionEnd
    ) {
      return;
    }
  }
  const range = engine(editor.value, editor.selectionStart, {
    format: props.format,
    scope: props.scope === "outbound-extra" ? "outbound" : props.scope,
    client: store.state.project.client,
    section:
      props.scope === "section-preview"
        ? props.section || store.state.previewSection
        : props.section,
  });
  if (!range?.fields?.length) {
    cancelCompletions();
    return;
  }
  const prefix = (range.prefix || "").toLowerCase();
  const filtered = range.fields
    .filter((f) => !prefix || f.toLowerCase().includes(prefix))
    .sort((a, b) => {
      const aStarts = a.toLowerCase().startsWith(prefix) ? 0 : 1;
      const bStarts = b.toLowerCase().startsWith(prefix) ? 0 : 1;
      return aStarts - bStarts || a.localeCompare(b);
    })
    .slice(0, 40);

  if (!filtered.length || (!explicit && !prefix && filtered.length > 24)) {
    cancelCompletions();
    return;
  }

  completionRange.value = range;
  completionItems.value = filtered;
  completionKinds.value = range.kinds || {};
  completionIndex.value = 0;

  positionCompletionPopup(editor);
  completionOpen.value = true;
  bindCompletionListeners();
  await nextTick();
  if (!completionOpen.value) return;
  try {
    if (
      completionPopupRef.value &&
      !completionPopupRef.value.matches?.(":popover-open")
    ) {
      completionPopupRef.value.showPopover?.();
    }
  } catch {
    // Fallback to fixed positioning
  }
}

function applyEdit(edit) {
  const editor = textareaRef.value;
  if (!editor) return;
  isApplyingEdit = true;
  let res;
  try {
    res = applyTextareaEdit(editor, edit);
  } finally {
    isApplyingEdit = false;
  }
  if (!res.changed) return;
  const { next, cursor, selectionEnd, appliedNatively } = res;
  if (next !== props.modelValue) localEditValue = next;
  emit("update:modelValue", next);
  emit("typing", next);
  diagnostics.value = [];
  scheduleCheck(next);
  if (appliedNatively) {
    syncScroll();
    nextTick(() => {
      if (textareaRef.value === editor && editor.value === next) {
        if (
          editor.selectionStart !== cursor ||
          editor.selectionEnd !== selectionEnd
        ) {
          editor.setSelectionRange(cursor, selectionEnd);
        }
        syncScroll();
      }
    });
  } else {
    nextTick(() => {
      if (textareaRef.value === editor) {
        editor.setSelectionRange(cursor, selectionEnd);
        syncScroll();
      }
    });
  }
}

function insertCompletion(field) {
  const range = completionRange.value;
  if (!range) return;
  cancelCompletions();
  applyEdit({
    start: range.start,
    end: range.end,
    text: range.insert(field),
  });
}

function onCompositionStart() {
  isComposing.value = true;
  cancelCompletions();
}

function onCompositionEnd(event) {
  isComposing.value = false;
  const val = event?.target?.value;
  if (typeof val === "string" && val !== props.modelValue) {
    localEditValue = val;
    diagnostics.value = [];
    emit("update:modelValue", val);
    emit("typing", val);
    scheduleCheck(val);
  }
  syncScroll();
}

function onInput(event) {
  if (isApplyingEdit) return;
  const val = event.target.value;
  if (val !== props.modelValue) localEditValue = val;
  diagnostics.value = [];
  emit("update:modelValue", val);
  emit("typing", val);
  scheduleCheck(val);
  syncScroll();
  clearTimeout(completionTimer);
  completionTimer = null;
  if (
    props.format !== "text" &&
    !isComposing.value &&
    !event.isComposing &&
    [
      "insertText",
      "deleteContentBackward",
      "deleteContentForward",
    ].includes(event.inputType)
  ) {
    const seq = ++completionSeq;
    completionTimer = setTimeout(() => {
      completionTimer = null;
      if (seq !== completionSeq) return;
      void openCompletions(false, seq);
    }, COMPLETION_DEBOUNCE_MS);
  } else {
    cancelCompletions();
  }
}

function onKeydown(event) {
  const editor = textareaRef.value;
  if (!editor || isComposing.value || event.isComposing || event.defaultPrevented) {
    return;
  }

  if (
    !props.readonly &&
    (event.ctrlKey || event.metaKey) &&
    !event.altKey &&
    event.key.toLowerCase() === "s"
  ) {
    event.preventDefault();
    cancelCompletions();
    emit("save");
    return;
  }

  if (props.readonly) return;

  if (event.ctrlKey && !event.altKey && event.code === "Space") {
    event.preventDefault();
    cancelCompletions(false);
    void openCompletions(true);
    return;
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return;

  if (completionOpen.value && completionItems.value.length) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const len = completionItems.value.length;
      completionIndex.value =
        (completionIndex.value + (event.key === "ArrowDown" ? 1 : len - 1)) % len;
      return;
    }
    if (!event.shiftKey && ["Enter", "Tab"].includes(event.key)) {
      event.preventDefault();
      insertCompletion(completionItems.value[completionIndex.value]);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      cancelCompletions();
      return;
    }
    if (
      ["ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"].includes(
        event.key,
      )
    ) {
      cancelCompletions();
    }
  }

  const { value, selectionStart: start, selectionEnd: end } = editor;
  const { key } = event;

  if (key === "Tab" || key === "Enter") {
    event.preventDefault();
    cancelCompletions();
    applyEdit(
      key === "Tab"
        ? indentationEdit(value, start, end, event.shiftKey)
        : newlineEdit(value, start, end, props.format),
    );
    return;
  }

  if (props.format === "text") return;

  const prev = value[start - 1];
  const next = value[start];
  if (key === "Backspace" && start === end && EDITOR_PAIRS[prev] === next) {
    event.preventDefault();
    cancelCompletions();
    applyEdit({ start: start - 1, end: start + 1, text: "" });
    return;
  }
  if (key === "Backspace" && start === end) {
    const indent = value.slice(lineStartAt(value, start), start);
    if (/^ +$/.test(indent)) {
      event.preventDefault();
      applyEdit({ start: start - (indent.length % 2 || 2), end, text: "" });
      return;
    }
  }

  const escapedQuote =
    key === '"' &&
    /(?<!\\)(?:\\\\)*\\$/.test(value.slice(lineStartAt(value, start), start));
  if (escapedQuote) return;

  if (["}", "]", ")", '"'].includes(key) && next === key && start === end) {
    event.preventDefault();
    cancelCompletions();
    editor.setSelectionRange(start + 1, start + 1);
    return;
  }

  const close = EDITOR_PAIRS[key];
  if (!close || (start === end && next && !/[\s}\])",:]/.test(next))) return;
  event.preventDefault();
  applyEdit({
    start,
    end,
    text: key + value.slice(start, end) + close,
    cursor: start + 1,
    selectionEnd: end + 1,
  });
  if (key === '"' || (key === "[" && props.format === "conf")) {
    cancelCompletions(false);
    nextTick(() => void openCompletions(true));
  }
}

watch(
  () => props.readonly,
  (isRo) => {
    if (!isRo) {
      if (props.modelValue) {
        scheduleCheck(props.modelValue);
      } else {
        clearDiagnostics("idle");
      }
    } else {
      cancelCompletions();
      clearTimeout(validationTimer);
      validationTimer = null;
      validationSeq++;
    }
  },
);

watch(
  () => props.modelValue,
  (val) => {
    if (localEditValue !== null && val === localEditValue) {
      localEditValue = null;
      return;
    }
    localEditValue = null;
    cancelCompletions();
    clearDiagnostics("idle");
    if (!props.readonly && props.scope !== "node-import" && String(val || "")) {
      scheduleCheck(val);
    }
  },
);

watch(
  [() => props.format, () => props.scope, () => props.section],
  () => {
    cancelCompletions();
    clearDiagnostics("idle");
    if (!props.readonly && props.scope !== "node-import" && String(props.modelValue || "")) {
      scheduleCheck(props.modelValue);
    }
  },
);

watch(() => props.modelValue, syncScroll, { flush: "post" });

watch(locale, () => {
  if (!props.readonly && props.scope !== "node-import" && diagnostics.value.length) {
    scheduleCheck(props.modelValue || "");
  }
});

function updateViewportHeight() {
  const editor = textareaRef.value;
  if (editor && editor.clientHeight) {
    viewportHeight.value = editor.clientHeight;
  }
}

onMounted(() => {
  resizeObserver = new ResizeObserver(() => {
    updateViewportHeight();
    syncScroll();
  });
  resizeObserver.observe(textareaRef.value);
  updateViewportHeight();
  syncScroll();
  if (!props.readonly && props.modelValue) {
    scheduleCheck(props.modelValue);
  }
  if (!props.readonly && props.format !== "text") {
    void loadEditorCompletion().catch(() => {});
  }
});

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  clearTimeout(validationTimer);
  cancelCompletions(true);
  clearTimeout(highlightTimer);
  if (scrollRaf) {
    cancelAnimationFrame(scrollRaf);
    scrollRaf = 0;
  }
});

defineExpose({
  focus: () => textareaRef.value?.focus({ preventScroll: true }),
  focusErrors,
});
</script>

<template>
  <div
    :data-editor-theme="activeTheme"
    :class="[
      'subgraft-editor overflow-hidden rounded-lg border border-line',
      tall ? 'flex min-h-0 flex-1 flex-col' : '',
    ]"
  >
    <div
      :class="['subgraft-editor-surface relative flex min-w-0', tall ? 'min-h-0 flex-1' : '']"
      :style="{ paddingLeft: `${gutterWidth}px` }"
    >
      <div
        aria-hidden="true"
        class="subgraft-editor-gutter"
        :style="{ width: `${gutterWidth}px` }"
      >
        <div
          ref="gutterInnerRef"
          class="subgraft-editor-gutter-inner"
          :style="gutterTransformStyle"
        >
          <div
            v-for="n in lastRenderedLine - firstRenderedLine"
            :key="firstRenderedLine + n"
            :class="[
              'subgraft-editor-gutter-line',
              errorLines.has(firstRenderedLine + n) ? 'is-error-line' : '',
            ]"
          >
            {{ firstRenderedLine + n }}
          </div>
        </div>
      </div>

      <div :class="['subgraft-editor-body', tall ? 'flex min-h-0 flex-col' : '']">
        <div class="subgraft-editor-highlight-clip">
          <pre
            v-show="showHighlightOverlay"
            ref="highlightRef"
            aria-hidden="true"
            class="subgraft-editor-layer subgraft-editor-highlight"
            :style="highlightTransformStyle"
          ><span
              v-for="(tokens, lineIdx) in renderedHighlights"
              :key="firstRenderedLine + lineIdx"
              :class="[
                'subgraft-editor-line',
                errorLines.has(firstRenderedLine + lineIdx + 1) ? 'is-error-line' : '',
              ]"
            ><span
                v-for="(tok, tokIdx) in tokens"
                :key="tokIdx"
                :class="`ed-tok-${tok.type}`"
              >{{ tok.text }}</span></span></pre>
        </div>

        <textarea
          :id="editorId"
          :name="editorId"
          ref="textareaRef"
          :value="modelValue"
          :readonly="readonly"
          :rows="rows"
          :placeholder="placeholder || undefined"
          :aria-label="format === 'text' ? t('纯文本节点编辑器', 'Plain text node editor') : isEn ? `${format.toUpperCase()} config editor` : `${format.toUpperCase()} 配置编辑器`"
          :aria-invalid="statusState === 'invalid'"
          wrap="off"
          spellcheck="false"
          :class="[
            'subgraft-editor-layer subgraft-editor-textarea',
            showHighlightOverlay ? 'is-highlighted' : '',
            tall ? 'h-full min-h-0 flex-1 resize-none' : 'min-h-36 resize-y',
            readonly ? 'cursor-text' : '',
          ]"
          @focus="onFocus"
          @input="onInput"
          @compositionstart="onCompositionStart"
          @compositionend="onCompositionEnd"
          @keydown="onKeydown"
          @scroll.passive="onEditorScroll"
          @blur="cancelCompletions()"
          @pointerdown="cancelCompletions()"
        />
        <UiScrollbar :target="textareaRef" axis="both" :watch-key="`${lineCount}:${modelValue.length}`" />
      </div>

      <Teleport to="body">
        <div
          v-if="completionOpen && completionItems.length"
          ref="completionPopupRef"
          popover="manual"
          data-subgraft-popover
          :style="completionStyle"
          class="animate-subgraft-completion fixed inset-auto z-[100] m-0 flex h-auto w-[min(280px,calc(100vw-16px))] flex-col overflow-hidden rounded-xl border border-line bg-popover p-0 text-ink shadow-popover"
          @mousedown.prevent
        >
          <div
            ref="completionListRef"
            role="listbox"
            class="flex min-h-0 flex-auto max-h-[calc(var(--subgraft-popover-max-h,220px)-2px)] flex-col gap-0.5 overflow-y-auto overscroll-contain p-1"
          >
            <button
              v-for="(field, idx) in completionItems"
              :key="field"
              type="button"
              role="option"
              :aria-selected="idx === completionIndex"
              class="subgraft-menu-item shrink-0 font-mono text-xs"
              @click="insertCompletion(field)"
              @mouseenter="completionIndex = idx"
            >
              <span class="min-w-0 truncate">{{ field }}</span>
              <span
                v-if="completionKinds[field]"
                class="subgraft-badge font-sans font-medium"
              >
                {{ completionKinds[field] }}
              </span>
            </button>
          </div>
          <UiScrollbar :target="completionListRef" :inset="4" :watch-key="completionItems.length" />
        </div>
      </Teleport>
    </div>

    <div
      v-if="!readonly && scope !== 'node-import'"
      class="flex min-h-8 flex-none items-center justify-between gap-2 border-t border-line bg-surface px-3 py-1 text-xs"
    >
      <span
        role="status"
        :title="diagnostics.map((d) => d.message).join('\n') || undefined"
        :class="[
          'flex min-w-0 flex-1 items-center gap-1.5 truncate',
          statusState === 'invalid'
            ? 'text-danger'
            : statusState === 'valid'
              ? 'text-success'
              : 'text-muted',
        ]"
      >
        <span
          aria-hidden="true"
          :class="[
            'size-1.5 flex-none rounded-full',
            statusState === 'invalid'
              ? 'bg-danger'
              : statusState === 'valid'
                ? 'bg-success'
                : statusState === 'pending'
                  ? 'bg-accent'
                  : 'bg-muted',
          ]"
        />
        <span class="truncate">{{ statusText }}</span>
      </span>
      <button
        v-if="hasJumpableDiagnostic"
        type="button"
        class="inline-flex h-6 shrink-0 items-center gap-1 rounded-sm px-2 text-xs font-medium text-danger transition-colors duration-150 ease-subgraft hover:bg-danger-soft"
        @click="jumpToDiagnostic(true)"
      >
        <UiIcon name="arrow" :size="12" />
        <span>{{ t("定位", "Go to") }}</span>
      </button>
    </div>
  </div>
</template>
