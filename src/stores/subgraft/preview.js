import { markRaw, toRaw } from "vue";
import { resolveLocale, tx } from "../../shared/i18n.js";
import {
  SUBSCRIPTION_MANUAL_ID,
  clone,
  embedsSubscriptionNodes,
  excludesSubscriptionNodes,
  nodeSubscriptionIds,
  onlyManualNodes,
  usesRemoteSubscriptions,
  withoutRemoteNodes,
} from "../../shared/model.js";
import {
  compile,
  compileSection,
  mergeNodes,
  validateConfigText,
} from "../../shared/compiler.js";
import { download } from "../../utils/backup.js";
import { subscriptionNodes } from "./subscriptions.js";

const COMPILE_DEBOUNCE_MS = 120;
const LARGE_COMPILE_DEBOUNCE_MS = 250;
const LARGE_NODE_THRESHOLD = 200;

let sectionSyncModulePromise;
function loadSectionSync() {
  sectionSyncModulePromise ??= import("../../shared/section-sync.js").catch((err) => {
    sectionSyncModulePromise = undefined;
    throw err;
  });
  return sectionSyncModulePromise;
}

export function createPreviewController({
  state,
  cfg,
  locale,
  t,
  ensureSubscriptionNodes,
  hasUncachedSubscriptionSources,
  toast,
  save,
  closeModal,
}) {
  const currentLocale = () => locale?.value ?? resolveLocale(state?.project?.preferences?.locale);
  const tr = (zh, en) => (t ? t(zh, en) : tx(zh, en, currentLocale()));
  let compileTimer = null;
  let compileSeq = 0;
  let sectionPreviewSeq = 0;

  function activeSubscriptionSources() {
    return (toRaw(state.project.subscriptions) || [])
      .filter((source) => source?.url)
      .map(({ id, name, url }) => ({
        id,
        name,
        url: String(url).replaceAll(",", "%2C"),
      }));
  }

  function hasPreviewSources(client = state.project.client) {
    const config = toRaw(state.project.clients[client]);
    if (excludesSubscriptionNodes(client, config)) return true;
    return (
      (config?.nodes?.length || 0) > 0 ||
      state.project.subscriptions.some((source) => Boolean(source?.url))
    );
  }

  function defaultPreviewMode(client = state.project.client) {
    return hasPreviewSources(client) ? "full" : "template";
  }

  function prepareCompileInput(client, rawConfig, mode) {
    const raw = toRaw(rawConfig);
    const { nodes: rawNodes, ...rest } = raw;
    const config = clone(rest);
    if (!config.templateId) config.templateId = "custom";
    if (mode !== "full") {
      config.nodes = [];
      return { config, remoteSubscriptions: [] };
    }
    const existingNodes = toRaw(rawNodes) || [];
    const activeSubs = activeSubscriptionSources();
    const remoteSubscriptions = usesRemoteSubscriptions(client, config) ? activeSubs : [];
    const reserved = ["DIRECT", "REJECT", ...(config.groups || []).map(({ name }) => name)];
    if (remoteSubscriptions.length || excludesSubscriptionNodes(client, config)) {
      const manual = excludesSubscriptionNodes(client, config)
        ? onlyManualNodes(existingNodes)
        : withoutRemoteNodes(existingNodes, remoteSubscriptions);
      config.nodes = mergeNodes(
        client,
        [{ id: SUBSCRIPTION_MANUAL_ID, name: tr("手工节点", "Manual Nodes"), nodes: manual }],
        reserved,
      );
    } else {
      const subs = toRaw(state.project.subscriptions) || [];
      const subIds = new Set(subs.map((sub) => sub.id));
      const manual = existingNodes.filter((node) => {
        const ids = nodeSubscriptionIds(node);
        return !ids.length || ids.includes(SUBSCRIPTION_MANUAL_ID) || ids.every((id) => !subIds.has(id));
      });
      const entries = [
        { id: SUBSCRIPTION_MANUAL_ID, name: tr("手工节点", "Manual Nodes"), nodes: manual },
        ...subs.map((rawSub) => {
          const sub = toRaw(rawSub);
          return {
            id: sub.id,
            name: sub.name,
            nodes:
              toRaw(subscriptionNodes(sub, client)) ??
              existingNodes.filter((node) => nodeSubscriptionIds(node).includes(sub.id)),
          };
        }),
      ];
      config.nodes = mergeNodes(client, entries, reserved);
    }
    return { config, remoteSubscriptions };
  }

  function compileLocal(client, rawConfig, { mode = "template", configText } = {}) {
    const { config, remoteSubscriptions } = prepareCompileInput(client, rawConfig, mode);
    const loc = currentLocale();
    const result = compile(config, client, { mode, remoteSubscriptions, locale: loc });
    if (configText !== undefined) {
      const checked = validateConfigText(client, String(configText), loc);
      result.errors = [...result.errors, ...checked.errors];
      result.errorDetails = [
        ...(result.errorDetails || []),
        ...checked.errors.map((message) => ({ message, section: "preview" })),
      ];
      if (!result.errors.length) {
        result.text = String(configText).trimEnd() + "\n";
      }
    }
    return result;
  }

  function resetCompileTimer() {
    compileSeq++;
    clearTimeout(compileTimer);
    compileTimer = null;
    state.compileBusy = false;
  }

  function scheduleCompile(explicitMode) {
    clearTimeout(compileTimer);
    compileTimer = null;
    const key = state.project.client;
    const nextMode =
      explicitMode ??
      (state.compileResult?.client === key
        ? state.compileResult.mode
        : defaultPreviewMode(key));
    state.compileResult = null;
    compileSeq++;
    if (
      state.appView === "config" &&
      state.page === "preview" &&
      !state.previewEdited
    ) {
      const nodeCount = state.project.clients[key]?.nodes?.length || 0;
      const delay =
        nodeCount > LARGE_NODE_THRESHOLD
          ? LARGE_COMPILE_DEBOUNCE_MS
          : COMPILE_DEBOUNCE_MS;
      compileTimer = setTimeout(() => {
        compileTimer = null;
        if (
          state.appView !== "config" ||
          state.page !== "preview" ||
          state.previewEdited
        ) {
          return;
        }
        void generatePreview(nextMode, false, { navigateToPreview: false });
      }, delay);
    }
  }

  async function generatePreview(mode, notify = true, { navigateToPreview = true } = {}) {
    clearTimeout(compileTimer);
    compileTimer = null;
    if (
      !navigateToPreview &&
      (state.appView !== "config" || state.page !== "preview")
    ) {
      return null;
    }
    const key = state.project.client;
    const resolvedMode = mode ?? defaultPreviewMode(key);
    const seq = ++compileSeq;
    state.compileBusy = true;
    if (navigateToPreview && (state.appView !== "config" || state.page !== "preview")) {
      state.appView = "config";
      state.page = "preview";
    }
    try {
      const needsNodes =
        resolvedMode === "full" &&
        embedsSubscriptionNodes(key, state.project.clients[key]) &&
        hasUncachedSubscriptionSources(key);
      let sourceErrors = [];
      if (needsNodes) {
        const fetched = await ensureSubscriptionNodes({ force: false });
        if (
          seq !== compileSeq ||
          key !== state.project.client ||
          (!navigateToPreview && (state.appView !== "config" || state.page !== "preview"))
        ) {
          return null;
        }
        sourceErrors = fetched.errors || [];
      }
      const result = compileLocal(key, state.project.clients[key], { mode: resolvedMode });
      if (sourceErrors.length && !result.errors.length) {
        result.warnings = [...(result.warnings || []), ...sourceErrors];
        result.warningDetails = [
          ...(result.warningDetails || []),
          ...sourceErrors.map((message) => ({ message, section: "subscriptions" })),
        ];
      }
      if (
        seq !== compileSeq ||
        key !== state.project.client ||
        (!navigateToPreview && (state.appView !== "config" || state.page !== "preview"))
      ) {
        return null;
      }
      state.compileResult = markRaw({ ...result, mode: resolvedMode, client: key, remote: needsNodes });
      state.previewDraft = result.text || "";
      state.previewEdited = false;
      state.previewVerified = "";
      if (notify && !result.errors?.length) toast(tr("配置已生成。", "Config generated."));
      return result;
    } catch (error) {
      if (seq !== compileSeq) return null;
      state.compileResult = markRaw({
        errors: [error.message],
        errorDetails: [{ message: error.message, section: "" }],
        warnings: [],
        text: "",
        mode: resolvedMode,
        client: key,
      });
      state.previewDraft = "";
      state.previewEdited = false;
      state.previewVerified = "";
      return state.compileResult;
    } finally {
      if (seq === compileSeq) state.compileBusy = false;
    }
  }

  async function previewFull() {
    const key = state.project.client;
    const currentConfig = state.project.clients[key];
    const needsNodes =
      embedsSubscriptionNodes(key, currentConfig) &&
      hasUncachedSubscriptionSources(key);
    let sourceErrors = [];
    if (needsNodes) {
      const fetched = await ensureSubscriptionNodes({ force: false });
      if (key !== state.project.client) return null;
      sourceErrors = fetched.errors || [];
      if (sourceErrors.length && !(state.project.clients[key]?.nodes?.length)) {
        throw Error(sourceErrors.join(tr("；", "; ")));
      }
    }
    const result = compileLocal(key, state.project.clients[key], { mode: "full" });
    if (sourceErrors.length && !result.errors.length) {
      result.warnings = [...(result.warnings || []), ...sourceErrors];
      result.warningDetails = [
        ...(result.warningDetails || []),
        ...sourceErrors.map((message) => ({ message, section: "subscriptions" })),
      ];
    }
    return result;
  }

  async function compilePublishArtifact(client = state.project.client) {
    const scope = state.project.publicationScope;
    const base = state.project.backend;
    const config = state.project.clients[client];
    const activeSubs = activeSubscriptionSources();
    const embedsSubs = embedsSubscriptionNodes(client, config);
    const needsNodes = embedsSubs && activeSubs.length > 0 && hasUncachedSubscriptionSources(client);
    if (needsNodes) {
      const fetched = await ensureSubscriptionNodes({
        client,
        force: false,
        silent: true,
        allClients: false,
      });
      if (state.project.publicationScope !== scope || state.project.backend !== base) {
        throw Error(tr("当前项目或后端已切换", "The active project or backend has changed"));
      }
      if (fetched.errors?.length && !state.project.clients[client]?.nodes?.length) {
        const structural = compileLocal(client, state.project.clients[client], { mode: "template" });
        if (structural.errors?.length) throw Error(structural.errors.join(tr("；", "; ")));
        return null;
      }
    }
    const compiled = compileLocal(client, state.project.clients[client], { mode: "full" });
    if (compiled.errors?.length || !compiled.text) {
      if (embedsSubs && activeSubs.length > 0 && !(state.project.clients[client]?.nodes?.length)) {
        const structural = compileLocal(client, state.project.clients[client], { mode: "template" });
        if (structural.errors?.length) throw Error(structural.errors.join(tr("；", "; ")));
        return null;
      }
      throw Error(compiled.errors?.join(tr("；", "; ")) || tr("配置生成失败", "Failed to generate config"));
    }
    const text =
      compiled.extension === "json"
        ? JSON.stringify(compiled.config, null, 2) + "\n"
        : compiled.text;
    const subs = state.project.subscriptions.filter((source) => source.url);
    const info = embedsSubs && subs.length === 1 ? subs[0].info || null : null;
    const sourceStats = subs
      .filter((source) => source.updatedAt || source.info)
      .map((source) => ({
        id: source.id,
        info: source.info || null,
        ...(source.updatedAt && { updatedAt: source.updatedAt }),
        ...(source.nodeCounts?.[client] !== undefined && {
          nodeCount: source.nodeCounts[client],
        }),
      }));
    return { text, info, sourceStats };
  }

  function validatePreviewExport(text) {
    return compileLocal(state.project.client, cfg.value, {
      mode: "full",
      configText: text,
    });
  }

  async function savePreviewEdit(
    nextText,
    { closeModal: shouldClose = true, initialPreview, baselineText } = {},
  ) {
    const key = state.project.client;
    const preview = initialPreview ?? state.compileResult;
    if (!preview?.text || (preview.client && preview.client !== key)) {
      throw Error(tr("请先生成配置预览", "Please generate a config preview first"));
    }
    const mode = preview.mode || "template";
    const text = nextText !== undefined ? String(nextText) : state.previewDraft;
    const { syncSectionToConfig } = await loadSectionSync();
    if (key !== state.project.client) return null;
    const { config: prepared, remoteSubscriptions } = prepareCompileInput(key, cfg.value, mode);
    const result = syncSectionToConfig(key, "preview", text, prepared, remoteSubscriptions, {
      baselineText: baselineText ?? preview.text,
      mode,
      locale: currentLocale(),
    });
    if (key !== state.project.client) return result;
    if (result.errors?.length) {
      return {
        ...preview,
        text: "",
        errors: result.errors,
        errorDetails: result.errors.map((message) => ({ message, section: "preview" })),
      };
    }
    const normalizedText = text.trimEnd() + "\n";
    if (result.config && typeof result.config === "object") {
      const preservedNodes = cfg.value.nodes;
      state.project.clients[key] = { ...result.config, nodes: preservedNodes };
    }
    state.compileBusy = false;
    state.previewEdited = false;
    save({ markCustom: true, immediatePersist: true });
    resetCompileTimer();
    const {
      config: _staleConfig,
      warnings: _staleWarnings,
      warningDetails: _staleWarningDetails,
      ...previewMeta
    } = preview;
    const savedPreview = markRaw({
      ...previewMeta,
      text: normalizedText,
      errors: [],
      errorDetails: [],
      warnings: Array.isArray(result.warnings) ? result.warnings : [],
      warningDetails: [],
      mode,
      client: key,
    });
    state.compileResult = savedPreview;
    state.previewDraft = normalizedText;
    state.previewVerified = normalizedText;
    if (shouldClose) closeModal();
    toast(
      result.exactMatch === false
        ? tr("配置修改已同步保存（已保留额外自定义字段）。", "Config edits synced and saved (extra custom fields preserved).")
        : tr("配置修改已同步到表单并保存。", "Config edits synced to form and saved."),
    );
    return savedPreview;
  }

  async function generateSectionPreview(section) {
    const client = state.project.client;
    const seq = ++sectionPreviewSeq;
    state.previewSection = section;
    state.sectionEditMode = false;
    state.sectionPreviewResult = markRaw({ errors: [], warnings: [], text: "" });
    state.sectionDraft = "";
    try {
      if (
        ["groups", "preview"].includes(section) &&
        embedsSubscriptionNodes(client, cfg.value) &&
        hasUncachedSubscriptionSources(client)
      ) {
        await ensureSubscriptionNodes({ force: false });
        if (
          seq !== sectionPreviewSeq ||
          client !== state.project.client ||
          state.previewSection !== section
        ) {
          return null;
        }
      }
      const mode = hasPreviewSources(client) ? "full" : "template";
      const { config: prepared, remoteSubscriptions } = prepareCompileInput(client, cfg.value, mode);
      const result = compileSection(prepared, client, section, { remoteSubscriptions, locale: currentLocale() });
      if (
        seq !== sectionPreviewSeq ||
        client !== state.project.client ||
        state.previewSection !== section
      ) {
        return null;
      }
      state.sectionPreviewResult = markRaw(result);
      state.sectionDraft = result.text ?? "";
      state.sectionBaseline = state.sectionDraft;
      return result;
    } catch (error) {
      if (seq !== sectionPreviewSeq) return null;
      state.sectionPreviewResult = markRaw({
        errors: [error.message],
        warnings: [],
        text: "",
      });
      state.sectionDraft = "";
      return state.sectionPreviewResult;
    }
  }

  async function applySectionEdit({ closeModal: shouldClose = true } = {}) {
    const client = state.project.client;
    const section = state.previewSection;
    const nextText = state.sectionDraft;
    const startedInModal = state.modal.open && state.modal.kind === "section-preview";
    const startedInEditMode = state.sectionEditMode;
    const { syncSectionToConfig } = await loadSectionSync();
    if (
      client !== state.project.client ||
      state.previewSection !== section ||
      (startedInModal && (!state.modal.open || state.modal.kind !== "section-preview")) ||
      (state.modal.open && state.modal.kind !== "section-preview") ||
      (startedInEditMode && !state.sectionEditMode)
    ) {
      return null;
    }
    const mode = hasPreviewSources(client) ? "full" : "template";
    const { config: prepared, remoteSubscriptions } = prepareCompileInput(client, cfg.value, mode);
    const sectionRemote = ["groups", "preview"].includes(section) ? remoteSubscriptions : [];
    const result = syncSectionToConfig(client, section, nextText, prepared, sectionRemote, { locale: currentLocale() });
    if (result.errors?.length) return result;
    state.sectionBaseline = nextText;
    if (result.config && typeof result.config === "object") {
      const preservedNodes = cfg.value.nodes;
      state.project.clients[client] = { ...result.config, nodes: preservedNodes };
    }
    const current = state.project.clients[client];
    if (result.exactMatch) {
      if (current.sectionOverrides) {
        delete current.sectionOverrides[section];
      }
    } else {
      (current.sectionOverrides ??= {})[section] = nextText;
    }
    if (shouldClose) {
      state.sectionEditMode = false;
    }
    state.previewEdited = false;
    state.compileResult = null;
    save({ markCustom: true });
    if (shouldClose) closeModal();
    toast(
      result.exactMatch
        ? tr("本部分配置已同步到表单并保存。", "Section edits synced to form and saved.")
        : tr("本部分配置已同步保存（已保留额外自定义字段）。", "Section edits synced and saved (extra custom fields preserved)."),
    );
    return result;
  }

  function downloadConfig() {
    if (
      !state.compileResult?.text ||
      state.compileResult.errors?.length ||
      (state.previewDraft !== state.compileResult.text &&
        state.previewVerified !== state.previewDraft)
    ) {
      throw Error(tr("请先生成有效配置", "Please generate a valid config first"));
    }
    download(
      state.project.client +
        "-" +
        state.compileResult.mode +
        "." +
        state.compileResult.extension,
      state.previewDraft || state.compileResult.text,
      state.compileResult.extension === "json"
        ? "application/json"
        : "text/plain",
    );
  }

  async function copyConfig() {
    if (
      !state.compileResult?.text ||
      state.compileResult.errors?.length ||
      (state.previewDraft !== state.compileResult.text &&
        state.previewVerified !== state.previewDraft)
    ) {
      throw Error(tr("请先生成有效配置", "Please generate a valid config first"));
    }
    await navigator.clipboard.writeText(
      state.previewDraft || state.compileResult.text,
    );
    toast(tr("配置已复制。", "Config copied."));
  }

  function dispose() {
    clearTimeout(compileTimer);
    compileTimer = null;
    compileSeq++;
    sectionPreviewSeq++;
  }

  return {
    resetCompileTimer,
    scheduleCompile,
    generatePreview,
    previewFull,
    compilePublishArtifact,
    validatePreviewExport,
    savePreviewEdit,
    generateSectionPreview,
    applySectionEdit,
    downloadConfig,
    copyConfig,
    dispose,
  };
}
