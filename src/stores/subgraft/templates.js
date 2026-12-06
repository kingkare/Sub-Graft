import { resolveLocale, tx } from "../../shared/i18n.js";
import {
  BUILTIN_TEMPLATE_NAMES,
  CLIENTS,
  applyTemplate,
  clone,
  publicTemplate,
  supportsOptionalSubscriptionNodes,
  supportsRemoteSubscriptions,
  templateDisplayName,
  uid,
} from "../../shared/model.js";
import { fetchBuiltinPreset } from "../../utils/presets.js";
import { saveUnhydratedClients } from "./state.js";

export function createTemplateController({
  state,
  cfg,
  locale,
  t,
  save,
  toast,
  navigate,
  closeModal,
  unhydratedClients,
  replaceBaseline,
  rememberHydratedPreset,
  scheduleCompile,
}) {
  const currentLocale = () => locale?.value ?? resolveLocale(state?.project?.preferences?.locale);
  const tr = (zh, en) => (t ? t(zh, en) : tx(zh, en, currentLocale()));
  const presetCache = new Map();
  const pendingHydrations = new Map();
  const installSeqByClient = new Map();

  function markClientHydrated(client) {
    if (!client) return;
    if (unhydratedClients.delete(client)) {
      saveUnhydratedClients(unhydratedClients);
    }
  }

  function markAllHydrated() {
    if (unhydratedClients.size) {
      unhydratedClients.clear();
      saveUnhydratedClients(unhydratedClients);
    }
  }

  function clearPreviewState(client) {
    if (state.pendingDnsServer?.client === client) state.pendingDnsServer = null;
    if (state.project.client !== client) return;
    state.pendingMitmHost = false;
    state.pendingMitmHostIndex = null;
    state.compileResult = null;
    state.previewDraft = "";
    state.previewVerified = "";
    state.previewEdited = false;
    state.sectionPreviewResult = null;
    state.sectionDraft = "";
    state.sectionBaseline = "";
    state.sectionEditMode = false;
  }

  async function installTemplate(id) {
    const project = state.project;
    const client = project.client;
    const seq = (installSeqByClient.get(client) || 0) + 1;
    installSeqByClient.set(client, seq);
    markClientHydrated(client);
    const custom = project.customTemplates.some(
      (tpl) => tpl.id === id && tpl.client === client,
    );
    if (custom) {
      return applyTemplate(project, id);
    }
    const config = await fetchBuiltinPreset(client, id, { cache: presetCache });
    if (installSeqByClient.get(client) !== seq || state.project !== project) {
      return null;
    }
    const latest = state.project.clients[client];
    config.nodes = latest?.nodes || [];
    config.nodeWarnings = latest?.nodeWarnings || [];
    if (supportsRemoteSubscriptions(client)) {
      if (latest?.inlineNodes === true) config.inlineNodes = true;
      if (latest?.remoteProviders && Object.keys(latest.remoteProviders).length) {
        config.remoteProviders = clone(latest.remoteProviders);
      }
    }
    if (supportsOptionalSubscriptionNodes(client) && typeof latest?.excludeSubscriptionNodes === "boolean") {
      config.excludeSubscriptionNodes = latest.excludeSubscriptionNodes;
    }
    if (Object.hasOwn(BUILTIN_TEMPLATE_NAMES, id)) {
      config.templateName = BUILTIN_TEMPLATE_NAMES[id];
    }
    state.project.clients[client] = config;
    state.configRevision++;
    return config;
  }

  async function hydrateInitialPreset(client = state.project.client) {
    if (!Object.hasOwn(CLIENTS, client) || !unhydratedClients.has(client)) return false;
    if (pendingHydrations.has(client)) return pendingHydrations.get(client);
    const project = state.project;
    const task = (async () => {
      try {
        const config = await fetchBuiltinPreset(client, "simple", { cache: presetCache });
        if (!unhydratedClients.has(client) || state.project !== project) return false;
        rememberHydratedPreset?.(client, config);
        const previous = state.project.clients[client];
        config.nodes = previous?.nodes || [];
        config.nodeWarnings = previous?.nodeWarnings || [];
        if (supportsRemoteSubscriptions(client)) {
          if (previous?.inlineNodes === true) config.inlineNodes = true;
          if (previous?.remoteProviders && Object.keys(previous.remoteProviders).length) {
            config.remoteProviders = clone(previous.remoteProviders);
          }
        }
        if (supportsOptionalSubscriptionNodes(client) && typeof previous?.excludeSubscriptionNodes === "boolean") {
          config.excludeSubscriptionNodes = previous.excludeSubscriptionNodes;
        }
        state.project.clients[client] = config;
        state.configRevision++;
        markClientHydrated(client);
        if (!state.canUndo && !state.canRedo) {
          replaceBaseline?.();
        }
        if (state.project.client === client && !state.previewEdited) {
          scheduleCompile?.();
        }
        return true;
      } catch {
        return false;
      } finally {
        pendingHydrations.delete(client);
      }
    })();
    pendingHydrations.set(client, task);
    return task;
  }

  async function chooseTemplate(id) {
    const project = state.project;
    const client = project.client;
    const installed = await installTemplate(id);
    if (!installed || state.project !== project) return;
    clearPreviewState(client);
    const stillActive = state.project.client === client;
    save({ immediatePersist: true, editedClient: client });
    if (stillActive && state.appView === "config" && installed?.templateName) {
      const displayName = templateDisplayName(installed.templateId, installed.templateName, currentLocale());
      toast(tr("已切换模板「" + displayName + "」。", `Switched to template "${displayName}".`));
    }
  }

  async function resetTemplate(id) {
    const project = state.project;
    const client = project.client;
    const installed = await installTemplate(id);
    if (!installed || state.project !== project) return;
    clearPreviewState(client);
    save({ immediatePersist: true, editedClient: client });
  }

  function saveCustomTemplate(name) {
    const trimmed = String(name || "").trim();
    if (!trimmed) throw Error(tr("请填写模板名称", "Please enter a template name"));
    const id = uid();
    state.project.customTemplates.push({
      id,
      client: state.project.client,
      name: trimmed,
      config: publicTemplate(cfg.value),
    });
    cfg.value.templateId = id;
    cfg.value.templateName = trimmed;
    save({ immediatePersist: true });
    toast(tr("已保存并切换至模板「" + trimmed + "」。", `Saved and switched to template "${trimmed}".`));
  }

  function newBlankTemplate() {
    const client = state.project.client;
    installSeqByClient.set(client, (installSeqByClient.get(client) || 0) + 1);
    markClientHydrated(client);
    applyTemplate(state.project, "custom");
    clearPreviewState(client);
    save({ immediatePersist: true });
    navigate("config", "general");
  }

  async function createFromTemplate(id) {
    const project = state.project;
    const client = project.client;
    const startedModalKind = state.modal.open ? state.modal.kind : "";
    const installed = await installTemplate(id);
    if (!installed || state.project !== project) return;
    const displayName = templateDisplayName(installed.templateId, installed.templateName, currentLocale());
    installed.templateName = displayName + tr(" · 副本", " · Copy");
    installed.templateId = "custom";
    clearPreviewState(client);
    const stillActive = state.project.client === client;
    save({ immediatePersist: true, editedClient: client });
    if (stillActive) {
      if (!startedModalKind || state.modal.kind === startedModalKind) {
        closeModal();
      }
      navigate("config", "general");
    }
  }

  return {
    installTemplate,
    hydrateInitialPreset,
    markClientHydrated,
    markAllHydrated,
    chooseTemplate,
    resetTemplate,
    saveCustomTemplate,
    newBlankTemplate,
    createFromTemplate,
  };
}
