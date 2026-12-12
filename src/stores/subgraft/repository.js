import { markRaw } from "vue";
import { resolveLocale, tx } from "../../shared/i18n.js";
import {
  CLIENTS,
  buildRuleSourceFromUrl,
  clone,
  compatible,
  configuredRuleSources,
  fileTag,
  newRule,
} from "../../shared/model.js";
import { validateRuleSourceUrl } from "../../shared/compiler/shared.js";

const REPO_CACHE_TTL_MS = 5 * 60 * 1000;

export function createRepositoryController({
  state,
  cfg,
  locale,
  t,
  api,
  backendApi,
  save,
  toast,
  openModal,
  closeModal,
  addRuleSourcesFromPicker,
  ensureRuleSourcesInclude,
}) {
  const currentLocale = () => locale?.value ?? resolveLocale(state?.project?.preferences?.locale);
  const tr = (zh, en) => (t ? t(zh, en) : tx(zh, en, currentLocale()));
  let repoSeq = 0;
  const repoCache = new Map();
  const repoInFlight = new Map();

  function clearRulePicker() {
    state.activeRuleId = null;
    state.selectedFiles.clear();
    state.selectionFiles.clear();
  }

  function resetRepo() {
    repoSeq++;
    state.repoBusy = false;
    state.repoFiles = markRaw([]);
    state.repoFolders = markRaw([]);
    state.repoFolder = "";
    state.repoLoaded = "";
    state.repoError = "";
  }

  function dispose() {
    repoSeq++;
    repoCache.clear();
    repoInFlight.clear();
  }

  function applyRepoData(id, data, { notify = true } = {}) {
    state.repoFiles = markRaw(Array.isArray(data.files) ? data.files : []);
    state.repoFolders = markRaw(Array.isArray(data.folders) ? data.folders : []);
    state.repoFolder = data.folder;
    state.repoLoaded = id;
    state.repoError = "";
    if (state.modal.kind === "rule-picker" && !state.activeRuleId) {
      for (const file of state.repoFiles) state.selectionFiles.set(file.url, file);
    }
    if (notify) toast(tr("已读取 " + state.repoFiles.length + " 个仓库文件", `Loaded ${state.repoFiles.length} repository file(s)`));
  }

  async function loadRepo({ force = false } = {}) {
    const seq = ++repoSeq;
    const id = state.repoId;
    const folder = state.repoFolder;
    const base = state.project.backend;
    const useDefault = !folder && state.repoLoaded !== id;
    const normalizedFolder = folder === "__root__" ? "" : folder;
    const cacheKey = JSON.stringify([
      base || "",
      id,
      useDefault ? "__default__" : normalizedFolder,
    ]);
    const cached = !force ? repoCache.get(cacheKey) : undefined;
    if (cached && Date.now() < cached.expiresAt) {
      state.repoBusy = false;
      applyRepoData(id, cached.data, { notify: false });
      return;
    }

    state.repoBusy = true;
    state.repoError = "";
    try {
      let pending = !force ? repoInFlight.get(cacheKey) : undefined;
      if (!pending) {
        const url =
          "/api/rules?repo=" +
          encodeURIComponent(id) +
          (useDefault
            ? ""
            : "&folder=" + encodeURIComponent(normalizedFolder));
        const request = backendApi
          ? backendApi(url, undefined, undefined, base)
          : api(url, undefined, { base, locale: currentLocale() });
        pending = request
          .then((data) => {
            const entry = { data, expiresAt: Date.now() + REPO_CACHE_TTL_MS };
            repoCache.set(cacheKey, entry);
            if (useDefault && typeof data?.folder === "string") {
              repoCache.set(JSON.stringify([base || "", id, data.folder]), entry);
            }
            return data;
          })
          .finally(() => {
            if (repoInFlight.get(cacheKey) === pending) {
              repoInFlight.delete(cacheKey);
            }
          });
        repoInFlight.set(cacheKey, pending);
      }
      const data = await pending;
      if (seq !== repoSeq || id !== state.repoId || base !== state.project.backend) return;
      applyRepoData(id, data, { notify: true });
    } catch (error) {
      if (seq !== repoSeq) return;
      state.repoError = error.message;
    } finally {
      if (seq === repoSeq) state.repoBusy = false;
    }
  }

  function openRulePicker(ruleId = null) {
    const rule = ruleId ? cfg.value.rules.find((r) => r.id === ruleId) : null;
    if (ruleId && !rule) return;
    state.activeRuleId = ruleId || null;
    state.selectedFiles = new Set((rule?.sources || []).map((f) => f.url));
    state.selectionFiles = new Map(
      [
        ...(rule ? configuredRuleSources(cfg.value) : state.repoFiles),
        ...(rule?.sources || []),
      ].map((f) => [f.url, f]),
    );
    openModal("rule-picker", ruleId ? tr("选择规则集", "Select Rulesets") : tr("在线规则仓库", "Online Ruleset Repositories"));
    if (!rule && !state.repoLoaded && !state.repoBusy) void loadRepo();
  }

  function addCustomRuleSourceToSelection(rawUrl, rawTag = "") {
    const url = String(rawUrl || "").trim();
    const loc = currentLocale();
    if (!url) throw Error(tr("请输入规则集地址", "Please enter a ruleset URL"));
    const normalized = validateRuleSourceUrl(url, loc);
    const client = state.project.client;
    const tag = String(rawTag || "").trim();
    const file = buildRuleSourceFromUrl(
      normalized,
      client,
      tag ? { tag, name: tag } : {},
    );
    if (!compatible(file, client)) {
      throw Error(
        tr(
          `${file.path || file.name} 不适用于 ${CLIENTS[client].name}`,
          `${file.path || file.name} is not compatible with ${CLIENTS[client].name}`,
        ),
      );
    }
    state.selectionFiles.set(file.url, file);
    state.selectedFiles.add(file.url);
    return file;
  }

  function confirmRuleSources() {
    if (state.activeRuleId) {
      const rule = cfg.value.rules.find((r) => r.id === state.activeRuleId);
      if (!rule) throw Error(tr("规则已被删除", "Rule has been deleted"));
      const nextSources = [...state.selectedFiles]
        .map((url) => state.selectionFiles.get(url))
        .filter(Boolean)
        .map((file) => ({
          ...clone(file),
          ...(CLIENTS[state.project.client].ruleSetNames
            ? { tag: file.tag || file.name || fileTag(file) }
            : {}),
        }));
      rule.sources = nextSources;
      ensureRuleSourcesInclude?.(nextSources);
      closeModal();
      save({ markCustom: true });
      toast(tr("规则集已更新。", "Rulesets updated."));
    } else {
      const files = [
        ...new Map(
          [
            ...state.selectionFiles.values(),
            ...configuredRuleSources(cfg.value),
            ...state.repoFiles,
          ].map((file) => [file.url, file]),
        ).values(),
      ].filter(
        (f) =>
          state.selectedFiles.has(f.url) &&
          compatible(f, state.project.client),
      );
      if (!files.length) throw Error(tr("请先选择兼容的规则文件", "Please select at least one compatible ruleset file"));
      if (addRuleSourcesFromPicker) {
        const added = addRuleSourcesFromPicker(files);
        closeModal();
        toast(
          added
            ? tr("已添加 " + added + " 个规则集。", `Added ${added} ruleset(s).`)
            : tr("所选规则集已存在。", "Selected rulesets already exist."),
        );
      } else {
        const r = {
          ...newRule(),
          type: "ruleset",
          sources: files.map((file) => ({
            ...clone(file),
            ...(CLIENTS[state.project.client].ruleSetNames
              ? { tag: file.tag || file.name || fileTag(file) }
              : {}),
          })),
        };
        cfg.value.rules.push(r);
        closeModal();
        save({ markCustom: true });
        toast(tr("已添加 " + files.length + " 个规则集。", `Added ${files.length} ruleset(s).`));
      }
    }
  }

  return {
    clearRulePicker,
    resetRepo,
    loadRepo,
    openRulePicker,
    addCustomRuleSourceToSelection,
    confirmRuleSources,
    dispose,
  };
}
