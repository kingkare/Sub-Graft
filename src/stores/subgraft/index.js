import { inject, provide } from "vue";
import { apiRequest } from "../../utils/api.js";
import { createSubGraftState, loadProject } from "./state.js";
import { createPersistenceController } from "./persistence.js";
import { createNavigationController } from "./navigation.js";
import { createPreviewController } from "./preview.js";
import { createTemplateController } from "./templates.js";
import { createSubscriptionController } from "./subscriptions.js";
import { createRepositoryController } from "./repository.js";
import { createConfigMutations } from "./config-mutations.js";
import { createPublicationController } from "./publication.js";
import { createBackupController } from "./backup.js";

export { loadProject };

export const SUBGRAFT_KEY = Symbol("SubGraft");

export function createSubGraftStore() {
  const {
    state,
    cfg,
    prefs,
    locale,
    isEn,
    t,
    navList,
    validationIssues,
    unhydratedClients,
  } = createSubGraftState();

  let toastTimer = null;

  function dismissToast() {
    clearTimeout(toastTimer);
    state.toast.visible = false;
  }

  function toast(message, { actions = [], duration } = {}) {
    state.toast.message = String(message || "").replaceAll("。", " ").replace(/\.(?=\s*$)/, "").trim();
    state.toast.actions = Array.isArray(actions) ? actions : [];
    state.toast.visible = true;
    clearTimeout(toastTimer);
    const delay =
      duration ?? (state.toast.actions.length ? 4800 : 3600);
    toastTimer = setTimeout(dismissToast, delay);
  }

  const localizedApi = (path, data, opts = {}) =>
    apiRequest(path, data, { locale: locale.value, ...opts });

  // Late-bound controller references break mutual dependencies cleanly
  let preview;
  let repository;
  let mutations;
  let persistence;
  let templates;
  let subscriptions;

  const navigation = createNavigationController({
    state,
    locale,
    t,
    getHandlers: () => ({
      clearRulePicker: () => repository.clearRulePicker(),
      resetRepo: () => repository.resetRepo(),
      generatePreview: (mode, notify) => preview.generatePreview(mode, notify),
      resetCompileTimer: () => preview.resetCompileTimer(),
      save: (opts) => persistence.save(opts),
      hydrateInitialPreset: (id) => templates.hydrateInitialPreset(id),
    }),
  });

  persistence = createPersistenceController({
    state,
    cfg,
    prefs,
    locale,
    t,
    toast,
    scheduleCompile: () => preview.scheduleCompile(),
    unhydratedClients,
    onClientEdited: (client) => templates?.markClientHydrated(client),
    onRepoReset: () => repository?.resetRepo(),
  });

  preview = createPreviewController({
    state,
    cfg,
    locale,
    t,
    ensureSubscriptionNodes: (opts) => subscriptions.ensureSubscriptionNodes(opts),
    hasUncachedSubscriptionSources: (client) => subscriptions.hasUncachedSubscriptionSources(client),
    toast,
    save: persistence.save,
    closeModal: navigation.closeModal,
  });

  templates = createTemplateController({
    state,
    cfg,
    locale,
    t,
    save: persistence.save,
    toast,
    navigate: navigation.navigate,
    closeModal: navigation.closeModal,
    unhydratedClients,
    replaceBaseline: persistence.replaceBaseline,
    rememberHydratedPreset: persistence.rememberHydratedPreset,
    scheduleCompile: () => preview.scheduleCompile(),
  });

  const publication = createPublicationController({
    state,
    cfg,
    prefs,
    locale,
    t,
    toast,
    api: localizedApi,
    save: persistence.save,
    markClientHydrated: templates.markClientHydrated,
    isClientUnhydrated: (client) => unhydratedClients.has(client),
    compilePublishArtifact: (client) => preview.compilePublishArtifact(client),
    ensureSubscriptionNodes: (opts) => subscriptions.ensureSubscriptionNodes(opts),
    hasUncachedSubscriptionSources: (client) => subscriptions.hasUncachedSubscriptionSources(client),
    replaceBaseline: persistence.replaceBaseline,
    scheduleCompile: () => preview.scheduleCompile(),
    ...navigation,
  });

  subscriptions = createSubscriptionController({
    state,
    cfg,
    locale,
    t,
    api: localizedApi,
    save: persistence.save,
    rememberSubCache: persistence.rememberSubCache,
    toast,
    closeModal: navigation.closeModal,
    backendApi: publication.backendApi,
    backendInfo: publication.backendInfo,
    requiredSiteKey: publication.requiredSiteKey,
    getChallenge: publication.getChallenge,
  });

  repository = createRepositoryController({
    state,
    cfg,
    locale,
    t,
    api: localizedApi,
    backendApi: publication.backendApi,
    save: persistence.save,
    toast,
    openModal: navigation.openModal,
    closeModal: navigation.closeModal,
    addRuleSourcesFromPicker: (files) => mutations.addRuleSourcesFromPicker(files),
    ensureRuleSourcesInclude: (files) => mutations.ensureRuleSourcesInclude(files),
  });

  mutations = createConfigMutations({
    state,
    cfg,
    locale,
    t,
    save: persistence.save,
    saveTyping: persistence.saveTyping,
    toast,
    openRulePicker: repository.openRulePicker,
    syncSubscriptionNodes: subscriptions.syncSubscriptionNodes,
    clearClientManualText: subscriptions.clearClientManualText,
    rememberSubCache: persistence.rememberSubCache,
  });

  const backup = createBackupController({
    state,
    locale,
    t,
    save: persistence.save,
    toast,
    markAllHydrated: templates.markAllHydrated,
    applyTheme: persistence.applyTheme,
    applyLocale: persistence.applyLocale,
    resetRepo: () => repository.resetRepo(),
    clearRulePicker: () => repository.clearRulePicker(),
    resetCompileTimer: () => preview.resetCompileTimer(),
  });

  function dispose() {
    persistence.dispose();
    preview.dispose();
    mutations.dispose();
    publication.dispose();
    repository.dispose();
    clearTimeout(toastTimer);
  }

  // Record initial state baseline for undo/redo
  persistence.checkpoint();

  return {
    state,
    cfg,
    prefs,
    locale,
    isEn,
    t,
    navList,
    validationIssues,
    toast,
    dismissToast,
    ...persistence,
    ...publication,
    ...navigation,
    ...mutations,
    generatePreview: preview.generatePreview,
    previewRemote: preview.previewFull,
    validatePreviewExport: preview.validatePreviewExport,
    savePreviewEdit: preview.savePreviewEdit,
    generateSectionPreview: preview.generateSectionPreview,
    applySectionEdit: preview.applySectionEdit,
    downloadConfig: preview.downloadConfig,
    copyConfig: preview.copyConfig,
    ...templates,
    ensureSubscriptionNodes: subscriptions.ensureSubscriptionNodes,
    hasUncachedSubscriptionSources: subscriptions.hasUncachedSubscriptionSources,
    hasEmbeddedSubscriptionNodes: subscriptions.hasEmbeddedSubscriptionNodes,
    manualNodes: subscriptions.manualNodes,
    getManualImportDraft: subscriptions.getManualImportDraft,
    clearClientManualText: subscriptions.clearClientManualText,
    nodeFileContent: subscriptions.nodeFileContent,
    refreshSources: subscriptions.refreshSources,
    saveSource: subscriptions.saveSource,
    deleteSource: subscriptions.deleteSource,
    saveNodesFromEditor: subscriptions.saveNodesFromEditor,
    exportNodes: subscriptions.exportNodes,
    ...repository,
    ...backup,
    dispose,
  };
}

export function provideSubGraft() {
  const store = createSubGraftStore();
  provide(SUBGRAFT_KEY, store);
  return store;
}

export function useSubGraft() {
  const store = inject(SUBGRAFT_KEY);
  if (!store) throw new Error("useSubGraft() must be used inside provideSubGraft()");
  return store;
}
