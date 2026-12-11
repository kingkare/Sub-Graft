import { toRaw } from "vue";
import { resolveLocale, tx } from "../../shared/i18n.js";
import {
  CLIENTS,
  SUBSCRIPTION_MANUAL_ID,
  clone,
  isSingboxClient,
  stripSecrets,
  validateProject,
} from "../../shared/model.js";
import {
  download,
  encodeBase64Json,
  parseBackupText,
} from "../../utils/backup.js";
import { defaultPreferences, saveNavState } from "./state.js";
import { filterManualNodes, tagNodesWithSub } from "./subscriptions.js";

const UNSAFE_KEYS = new Set(["__proto__", "prototype", "constructor"]);
const MAX_IMPORTED_NODES = 4000;

function sanitizeNodeValue(value) {
  if (Array.isArray(value)) return value.map(sanitizeNodeValue);
  if (!value || typeof value !== "object") return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (UNSAFE_KEYS.has(k)) continue;
    out[k] = sanitizeNodeValue(v);
  }
  return out;
}

function stripNodeMeta(node) {
  const raw = toRaw(node);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const { _subId, _subIds, ...rest } = raw;
  return sanitizeNodeValue(rest);
}

export function createBackupController({
  state,
  locale,
  t,
  save,
  toast,
  markAllHydrated,
  applyTheme,
  applyLocale,
  resetRepo,
  clearRulePicker,
  resetCompileTimer,
}) {
  const currentLocale = () => locale?.value ?? resolveLocale(state?.project?.preferences?.locale);
  const tr = (zh, en) => (t ? t(zh, en) : tx(zh, en, currentLocale()));
  function exportOrdinaryBackup() {
    download(
      "subgraft-project.json",
      JSON.stringify(stripSecrets(state.project), null, 2),
      "application/json",
    );
    toast(tr("普通项目备份已导出，敏感信息已排除。", "Standard project backup exported (sensitive data excluded)."));
  }

  function buildFullBackupProject() {
    const rawProject = toRaw(state.project);
    const rawSubs = (toRaw(rawProject.subscriptions) || []).map((s) => toRaw(s));
    const subscriptions = rawSubs
      .filter((s) => s && typeof s === "object")
      .map((s) => {
        const {
          nodes: _nodes,
          nodesByClient: _nodesByClient,
          liveNodesByClient: _liveNodesByClient,
          nodeCounts: _nodeCounts,
          warnings: _warnings,
          ...meta
        } = s;
        return clone(meta);
      });
    const rawClients = toRaw(rawProject.clients) || {};
    const clients = {};
    for (const id of Object.keys(CLIENTS)) {
      const rawClient = toRaw(rawClients[id]);
      if (!rawClient || typeof rawClient !== "object") continue;
      const { nodes: rawNodes, nodeWarnings: _warnings, ...rest } = rawClient;
      const manual = filterManualNodes(rawNodes || [], rawSubs)
        .map(stripNodeMeta)
        .filter(Boolean);
      clients[id] = {
        ...clone(rest),
        nodes: manual,
        nodeWarnings: [],
      };
    }
    const {
      subscriptions: _ignoredSubs,
      clients: _ignoredClients,
      ...projectRest
    } = rawProject;
    return {
      ...clone(projectRest),
      subscriptions,
      clients,
    };
  }

  function createBase64Backup() {
    return encodeBase64Json(buildFullBackupProject());
  }

  function exportBase64Backup() {
    download("subgraft-backup-full.txt", createBase64Backup(), "text/plain");
    toast(tr("完整 Base64 备份已导出（含明文凭据，请妥善保管）。", "Full Base64 backup exported (contains plaintext credentials; keep it safe)."));
  }

  async function copyBase64Backup() {
    const encoded = createBase64Backup();
    await navigator.clipboard.writeText(encoded);
    toast(tr("完整 Base64 备份已复制（含明文凭据，请妥善保管）。", "Full Base64 backup copied (contains plaintext credentials; keep it safe)."));
    return encoded;
  }

  function importParsedBackup(imported, { full = false } = {}) {
    const validated = validateProject(imported);
    validated.preferences ??= defaultPreferences();
    if (full && imported?.clients && typeof imported.clients === "object") {
      for (const id of Object.keys(CLIENTS)) {
        const rawClient = imported.clients[id];
        if (!rawClient || typeof rawClient !== "object") continue;
        const rawNodes = rawClient.nodes;
        if (Array.isArray(rawNodes) && rawNodes.length) {
          const cleanNodes = rawNodes
            .slice(0, MAX_IMPORTED_NODES)
            .map(stripNodeMeta)
            .filter(Boolean);
          if (cleanNodes.length) {
            validated.clients[id].nodes = tagNodesWithSub(
              cleanNodes,
              SUBSCRIPTION_MANUAL_ID,
            );
          }
        }
        if (id === "xray" && Array.isArray(rawClient.nodeOrder)) {
          const cleanOrder = rawClient.nodeOrder
            .map((tag) => String(tag ?? "").trim())
            .filter(Boolean)
            .slice(0, MAX_IMPORTED_NODES);
          if (cleanOrder.length) validated.clients[id].nodeOrder = cleanOrder;
        }
        if (rawClient.entryEnabled && typeof rawClient.entryEnabled === "object" && !Array.isArray(rawClient.entryEnabled)) {
          for (const [k, v] of Object.entries(rawClient.entryEnabled)) {
            if (!UNSAFE_KEYS.has(k) && k.startsWith("nodes:") && typeof v === "boolean") {
              validated.clients[id].entryEnabled[k] = v;
            }
          }
        }
      }
    }
    const nextRepoId = isSingboxClient(validated.client) ? "sing" : "meta";
    const changedBackend = state.project.backend !== validated.backend;
    const changedRepo = state.repoId !== nextRepoId;
    markAllHydrated?.();
    state.project = validated;
    if (isSingboxClient(validated.client)) state.lastSingboxVariant = validated.client;
    state.editedSources.clear();
    state.expandedEntries.clear();
    state.pendingDnsServer = null;
    state.pendingMitmHost = false;
    state.pendingMitmHostIndex = null;
    state.manualNodesText = "";
    state.manualNodesTextByClient = {};
    state.manualNodesErrorsByClient = {};
    state.manualNodesWarningsByClient = {};
    state.compileResult = null;
    state.previewDraft = "";
    state.previewVerified = "";
    state.previewEdited = false;
    state.sectionPreviewResult = null;
    state.sectionDraft = "";
    state.sectionBaseline = "";
    state.sectionEditMode = false;
    state.editorDirty = false;
    resetCompileTimer?.();
    if (changedRepo || changedBackend) {
      state.repoId = nextRepoId;
      resetRepo?.();
    }
    clearRulePicker?.();
    state.appView = "convert";
    state.page = "general";
    state.configRevision++;
    applyTheme?.();
    applyLocale?.();
    saveNavState(state);
    save({ immediatePersist: true });
    toast(
      full
        ? tr(
            "完整 Base64 备份已导入，订阅链接、手动节点和客户端凭据已恢复。",
            "Full Base64 backup imported. Subscription links, manual nodes, and client credentials restored.",
          )
        : tr(
            "普通备份已导入。订阅和客户端凭据仍需重新填入。",
            "Standard backup imported. Subscription links and client credentials must be re-entered.",
          ),
    );
  }

  function importBackupText(rawText) {
    const { data, format } = parseBackupText(rawText, currentLocale());
    importParsedBackup(data, { full: format === "base64" });
    return { format };
  }

  return {
    exportOrdinaryBackup,
    buildFullBackupProject,
    createBase64Backup,
    exportBase64Backup,
    copyBase64Backup,
    importParsedBackup,
    importBackupText,
  };
}
