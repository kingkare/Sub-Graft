<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { subscriptionNodes, useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import { useSlidingIndicator } from "@/composables/use-sliding-indicator.js";
import {
  CLIENTS,
  excludesSubscriptionNodes,
  usesRemoteSubscriptions,
} from "@/shared/model.js";
import { readUpload } from "@/utils/backup.js";
import CodeEditorModal from "@/components/modals/CodeEditorModal.vue";
import UiButton from "@/components/ui/UiButton.vue";
import UiIcon from "@/components/ui/UiIcon.vue";
import UiSelect from "@/components/ui/UiSelect.vue";
import CodeEditor from "@/components/subgraft/CodeEditor.vue";

const props = defineProps({
  mode: { type: String, default: "import" }, // import | view
  index: { type: Number, default: undefined },
  initialClient: { type: String, default: "" },
});

const CLIENT_ENTRIES = Object.entries(CLIENTS);

const IMPORT_ACCEPT = {
  uri: ".txt,.yaml,.yml,.json,.conf",
  base64: ".txt",
  clash: ".yaml,.yml,.txt",
  singbox: ".json,.txt",
  "singbox-lx": ".json,.txt",
  xray: ".json,.txt",
  loon: ".conf,.txt",
  quantumultx: ".conf,.txt",
  shadowrocket: ".conf,.txt",
};

const store = useSubGraft();
const { t } = useI18n();

const importFormatOptions = computed(() => [
  ["uri", t("节点链接 (URL / URI)", "Node Links (URL / URI)")],
  ["base64", "Base64"],
  ...CLIENT_ENTRIES.map(([id, info]) => [id, `${info.name} (.${info.ext})`]),
]);

const importPlaceholders = computed(() => ({
  uri: t(
    "每行粘贴一条节点分享链接（支持 vless://、vmess://、ss://、trojan://、hysteria2://、tuic:// 等）",
    "Paste one node share link per line (supports vless://, vmess://, ss://, trojan://, hysteria2://, tuic://, etc.)",
  ),
  base64: t("粘贴 Base64 编码的节点订阅内容", "Paste Base64-encoded subscription content"),
  clash: t("粘贴 Clash 节点配置（包含 proxies: 或节点列表）", "Paste Clash proxy definitions or a node list"),
  singbox: t("粘贴 sing-box 出站配置（包含 outbounds 数组或单节点 JSON）", "Paste sing-box outbound JSON (list or single node)"),
  "singbox-lx": t("粘贴 sing-box-lx 出站配置（支持 XHTTP、AmneziaWG、MASQUE、TrustTunnel 等）", "Paste sing-box-lx outbound JSON (supports XHTTP, AmneziaWG, MASQUE, TrustTunnel, etc.)"),
  xray: t("粘贴 Xray 出站配置（包含 outbounds 数组或单节点 JSON）", "Paste Xray outbound JSON (list or single node)"),
  loon: t("粘贴 Loon [Proxy] 配置段或节点行", "Paste Loon proxy entries"),
  quantumultx: t("粘贴 Quantumult X [server_local] 配置段或节点行", "Paste Quantumult X proxy entries"),
  shadowrocket: t("粘贴 Shadowrocket [Proxy] 配置段或节点行", "Paste Shadowrocket proxy entries"),
}));
const modalRef = ref(null);
const editorRef = ref(null);
const baseline = ref("");
const text = ref("");
const busy = ref(false);
const hydrating = ref(false);
const inputFormat = ref(store.state.manualNodesInputFormat || "uri");
const baselineFormat = ref(inputFormat.value);
const viewClient = ref(
  props.initialClient && Object.hasOwn(CLIENTS, props.initialClient)
    ? props.initialClient
    : store.state.project.client,
);
const pendingSwitchClient = ref("");
const contentRef = ref(null);
const switchDialogRef = ref(null);
const tabListRef = ref(null);
const tabBtnRefs = new Map();
function setTabBtnRef(id, el) {
  if (el) tabBtnRefs.set(id, el);
  else tabBtnRefs.delete(id);
}
let switchPreviousFocusEl = null;
let focusTimer = null;
let hydrateSeq = 0;

const viewConfig = computed(() => store.state.project.clients[viewClient.value]);
const isRemoteMode = computed(
  () =>
    props.mode === "view" &&
    usesRemoteSubscriptions(viewClient.value, viewConfig.value),
);
const isManualOnlyMode = computed(
  () =>
    props.mode === "view" &&
    props.index === undefined &&
    excludesSubscriptionNodes(viewClient.value, viewConfig.value),
);
const isCombinedReadonly = computed(
  () =>
    props.mode === "view" &&
    props.index === undefined &&
    !isRemoteMode.value &&
    !isManualOnlyMode.value &&
    store.hasEmbeddedSubscriptionNodes(viewClient.value),
);
const isEditable = computed(
  () => props.mode === "import" || (!isRemoteMode.value && !isCombinedReadonly.value),
);

const editorFormat = computed(() => {
  if (props.mode === "import") {
    return Object.hasOwn(CLIENTS, inputFormat.value)
      ? CLIENTS[inputFormat.value].ext
      : "text";
  }
  return CLIENTS[viewClient.value].ext;
});

const editorPlaceholder = computed(() => {
  if (props.mode === "import") {
    return importPlaceholders.value[inputFormat.value] || importPlaceholders.value.uri;
  }
  if (isRemoteMode.value) return t("暂无远程订阅链接或手动导入节点", "No remote subscription links or manually imported nodes yet");
  if (isManualOnlyMode.value) return t("暂无手动导入节点（订阅节点在客户端配置）", "No manually imported nodes yet (configure subscriptions in the client)");
  return t("暂无节点，可先添加订阅或点击「导入节点」", "No nodes yet. Add a subscription or click Import Nodes.");
});

const dirty = computed(() => {
  if (!isEditable.value) return false;
  if (props.mode === "import") {
    return (
      text.value !== baseline.value ||
      (Boolean(text.value.trim()) && inputFormat.value !== baselineFormat.value)
    );
  }
  return text.value !== baseline.value;
});

const modalTitle = computed(() => {
  if (props.mode === "import") {
    return t("导入节点", "Import Nodes");
  }
  const sourceName =
    props.index === undefined
      ? t("全部", "All")
      : store.state.project.subscriptions[props.index]?.name || t("订阅", "Subscription");
  return t(`${sourceName} · 节点文件`, `${sourceName} · Node File`);
});

const nodeFile = computed(() => {
  if (props.mode !== "view") {
    return { mode: "inline", text: "", remoteCount: 0, localCount: 0 };
  }
  return store.nodeFileContent(viewClient.value, { index: props.index });
});

const manualSyncSummary = computed(() => {
  const synced = [];
  const unsupported = [];
  for (const [id, info] of CLIENT_ENTRIES) {
    if (store.manualNodes(id).length > 0) synced.push(info.name);
    else if (store.state.manualNodesErrorsByClient?.[id]) unsupported.push(info.name);
  }
  return { synced, unsupported };
});

const hasAnyManualNodes = computed(() => manualSyncSummary.value.synced.length > 0);

const viewManualError = computed(() =>
  props.mode === "view" && props.index === undefined
    ? store.state.manualNodesErrorsByClient?.[viewClient.value] || ""
    : "",
);

const viewManualWarnings = computed(() =>
  props.mode === "view" && props.index === undefined
    ? store.state.manualNodesWarningsByClient?.[viewClient.value] || []
    : [],
);

const clientTabs = computed(() =>
  CLIENT_ENTRIES.map(([id, info]) => {
    const config = store.state.project.clients[id];
    const remote = usesRemoteSubscriptions(id, config);
    const manualOnly = props.index === undefined && excludesSubscriptionNodes(id, config);
    const hasError =
      props.index === undefined && Boolean(store.state.manualNodesErrorsByClient?.[id]);
    let badge = "";
    if (remote) {
      const subCount =
        props.index === undefined
          ? store.state.project.subscriptions.filter((s) => s?.url).length
          : store.state.project.subscriptions[props.index]?.url
            ? 1
            : 0;
      badge = subCount ? t(`远程 · ${subCount}`, `Remote · ${subCount}`) : t("远程", "Remote");
    } else if (manualOnly) {
      const count = store.manualNodes(id).length;
      badge = count ? t(`仅手动 · ${count}`, `Manual · ${count}`) : t("仅手动", "Manual");
    } else {
      const count =
        props.index === undefined
          ? (config?.nodes || []).length
          : (subscriptionNodes(store.state.project.subscriptions[props.index], id) || []).length;
      badge = String(count);
    }
    return {
      id,
      name: info.name,
      remote,
      badge,
      hasError,
    };
  }),
);

const tabIndicator = useSlidingIndicator(
  tabListRef,
  () => tabBtnRefs.get(viewClient.value) || null,
  () => [props.mode, viewClient.value, clientTabs.value.map((t) => `${t.id}:${t.badge}`).join("|")],
);

const canCopy = computed(() => Boolean(text.value.trim()));
const canExport = computed(() => {
  if (props.mode !== "view") return false;
  return nodeFile.value.mode === "inline" || nodeFile.value.mode === "manual"
    ? nodeFile.value.localCount > 0
    : Boolean(nodeFile.value.text.trim());
});

async function uploadFile() {
  const accept = IMPORT_ACCEPT[inputFormat.value] || ".yaml,.yml,.json,.conf,.txt";
  const content = await readUpload(accept);
  if (content !== null) text.value = content;
}

function openNodeFilesModal() {
  if (busy.value) return;
  const preferred = store.manualNodes(store.state.project.client).length
    ? store.state.project.client
    : CLIENT_ENTRIES.find(([id]) => store.manualNodes(id).length > 0)?.[0] ||
      store.state.project.client;
  store.openModal("nodes", t("全部 · 节点文件", "All · Node File"), {
    mode: "view",
    initialClient: preferred,
  });
}

async function copyNodeFile() {
  if (!text.value.trim()) return;
  try {
    await navigator.clipboard.writeText(text.value);
    store.toast(t("节点文件已复制。", "Node file copied."));
  } catch (err) {
    store.toast(err.message || t("复制失败", "Copy failed"));
  }
}

async function doExport() {
  try {
    await store.exportNodes(props.index, viewClient.value);
  } catch (err) {
    store.toast(err.message);
  }
}

function selectViewClient(nextId) {
  if (busy.value || nextId === viewClient.value) return;
  if (dirty.value) {
    pendingSwitchClient.value = nextId;
    return;
  }
  viewClient.value = nextId;
}

function discardAndSwitchClient() {
  const target = pendingSwitchClient.value;
  pendingSwitchClient.value = "";
  if (!target) return;
  baseline.value = text.value;
  viewClient.value = target;
}

async function saveAndSwitchClient() {
  const target = pendingSwitchClient.value;
  if (!target) return;
  const ok = await save({ closeAfter: false });
  if (ok) {
    pendingSwitchClient.value = "";
    viewClient.value = target;
  }
}

async function save({ closeAfter = false } = {}) {
  if (busy.value || !isEditable.value) return false;
  if (!dirty.value) {
    if (closeAfter) store.closeModal();
    return true;
  }
  busy.value = true;
  try {
    await store.saveNodesFromEditor(text.value, props.index, {
      closeModal: closeAfter,
      mode: props.mode,
      ...(props.mode === "import"
        ? { inputFormat: inputFormat.value }
        : { client: viewClient.value }),
    });
    if (props.mode === "view") {
      const synced = nodeFile.value.text;
      text.value = synced;
      baseline.value = synced;
    } else {
      baseline.value = text.value;
      baselineFormat.value = inputFormat.value;
    }
    modalRef.value?.dismissConfirm();
    return true;
  } catch (err) {
    modalRef.value?.dismissConfirm();
    store.toast(err.message);
    return false;
  } finally {
    busy.value = false;
  }
}

// Keep import modal synchronized with stored manual import raw text
watch(
  () => {
    if (props.mode !== "import") return null;
    return {
      sharedText: store.state.manualNodesText || "",
      savedFormat: store.state.manualNodesInputFormat || "uri",
    };
  },
  async (payload, _prev, onCleanup) => {
    if (!payload || busy.value) return;
    let active = true;
    onCleanup(() => {
      active = false;
    });
    if (dirty.value) return;
    if (payload.sharedText) {
      text.value = payload.sharedText;
      baseline.value = payload.sharedText;
      inputFormat.value = payload.savedFormat;
      baselineFormat.value = payload.savedFormat;
      return;
    }
    const draft = await store.getManualImportDraft(store.state.project.client);
    if (!active || dirty.value || busy.value) return;
    const nextFormat =
      draft.sourceClient && Object.hasOwn(CLIENTS, draft.sourceClient)
        ? draft.sourceClient
        : payload.savedFormat;
    text.value = draft.text;
    baseline.value = draft.text;
    inputFormat.value = nextFormat;
    baselineFormat.value = nextFormat;
  },
  { immediate: true },
);

// Keep view modal editor synced with active viewClient node file
watch(
  () => (props.mode === "view" ? { client: viewClient.value, text: nodeFile.value.text } : null),
  (payload, previous) => {
    if (!payload || busy.value) return;
    const switchedClient = previous && payload.client !== previous.client;
    if (!switchedClient && dirty.value) return;
    text.value = payload.text;
    baseline.value = payload.text;
  },
  { immediate: true },
);

// Lazy hydrate uncached subscription nodes when viewing an inline client
watch(
  () =>
    props.mode === "view"
      ? {
          client: viewClient.value,
          remote: isRemoteMode.value,
          manualOnly: isManualOnlyMode.value,
          index: props.index,
        }
      : null,
  async (payload, _prev, onCleanup) => {
    if (!payload || payload.remote || payload.manualOnly) {
      hydrating.value = false;
      return;
    }
    const needsFetch =
      payload.index === undefined
        ? store.hasUncachedSubscriptionSources(payload.client)
        : Boolean(
            store.state.project.subscriptions[payload.index]?.url &&
              !Array.isArray(
                subscriptionNodes(
                  store.state.project.subscriptions[payload.index],
                  payload.client,
                ),
              ),
          );
    if (!needsFetch) {
      hydrating.value = false;
      return;
    }
    const seq = ++hydrateSeq;
    let active = true;
    onCleanup(() => {
      active = false;
    });
    hydrating.value = true;
    try {
      await store.ensureSubscriptionNodes({
        client: payload.client,
        force: false,
        silent: true,
      });
    } finally {
      if (active && seq === hydrateSeq) hydrating.value = false;
    }
  },
  { immediate: true },
);

function handleBeforeClose() {
  if (pendingSwitchClient.value) {
    if (!busy.value) pendingSwitchClient.value = "";
    return false;
  }
  return true;
}

watch(
  () => Boolean(pendingSwitchClient.value),
  (open) => {
    if (contentRef.value) contentRef.value.inert = open;
  },
  { flush: "sync" },
);

watch(
  () => Boolean(pendingSwitchClient.value),
  async (open) => {
    if (open) {
      switchPreviousFocusEl =
        typeof document !== "undefined" && document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      await nextTick();
      if (!pendingSwitchClient.value) return;
      const target =
        switchDialogRef.value?.querySelector("button:not([disabled])") ||
        switchDialogRef.value;
      target?.focus?.({ preventScroll: true });
    } else {
      const restore = switchPreviousFocusEl;
      switchPreviousFocusEl = null;
      await nextTick();
      if (pendingSwitchClient.value) return;
      const active = typeof document !== "undefined" ? document.activeElement : null;
      const focusLost =
        !active || active === document.body || active.tagName === "DIALOG";
      if (focusLost && restore && restore.isConnected && !restore.closest("[inert]")) {
        restore.focus?.({ preventScroll: true });
      }
    }
  },
);

function onSwitchConfirmKeydown(event) {
  if (event.key !== "Tab" || !switchDialogRef.value) return;
  const focusables = Array.from(
    switchDialogRef.value.querySelectorAll(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  );
  if (!focusables.length) {
    event.preventDefault();
    return;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement;
  if (event.shiftKey) {
    if (active === first || !switchDialogRef.value.contains(active)) {
      event.preventDefault();
      last.focus({ preventScroll: true });
    }
  } else if (active === last || !switchDialogRef.value.contains(active)) {
    event.preventDefault();
    first.focus({ preventScroll: true });
  }
}

function onWindowKeydown(event) {
  if (!pendingSwitchClient.value) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    if (!busy.value) pendingSwitchClient.value = "";
    return;
  }
  if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "s") {
    event.preventDefault();
    event.stopPropagation();
  }
}

onMounted(() => {
  window.addEventListener("keydown", onWindowKeydown, true);
  if (isEditable.value) {
    focusTimer = setTimeout(() => editorRef.value?.focus(), 0);
  }
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onWindowKeydown, true);
  clearTimeout(focusTimer);
});
</script>

<template>
  <CodeEditorModal
    ref="modalRef"
    :title="modalTitle"
    :editing="isEditable"
    :dirty="dirty"
    :busy="busy"
    track-dirty
    title-id="nodes-unsaved-title"
    :save-title="mode === 'import' ? t('解析并导入 (Ctrl+S)', 'Parse & Import (Ctrl+S)') : t('保存节点 (Ctrl+S)', 'Save Nodes (Ctrl+S)')"
    :save-aria-label="mode === 'import' ? t('解析并导入', 'Parse & Import') : t('保存节点', 'Save Nodes')"
    :unsaved-message="
      mode === 'import'
        ? t('是否在退出前解析并导入当前节点内容？', 'Parse and import the current nodes before closing?')
        : t('是否在退出前保存对节点文件的修改？', 'Save changes to the node file before closing?')
    "
    :save-and-exit-label="mode === 'import' ? t('解析并退出', 'Import & Close') : t('保存并退出', 'Save & Close')"
    :before-close="handleBeforeClose"
    :overlay-open="Boolean(pendingSwitchClient)"
    @save="save"
    @discard="store.closeModal()"
  >
    <template #header-before>
      <template v-if="mode === 'import'">
        <UiButton
          variant="ghost"
          size="sm"
          :title="t('从本地文件导入', 'Import from local file')"
          @click="uploadFile"
        >
          <UiIcon name="upload" :size="14" />
          <span>{{ t("选择文件", "Choose File") }}</span>
        </UiButton>
        <UiButton
          v-if="hasAnyManualNodes && !dirty"
          variant="ghost"
          size="sm"
          :title="t('在节点文件中查看各客户端源文件', 'View generated node files for each client')"
          @click="openNodeFilesModal"
        >
          <UiIcon name="code" :size="14" />
          <span>{{ t("节点文件", "Node Files") }}</span>
        </UiButton>
      </template>

      <template v-else>
        <UiButton
          variant="ghost"
          size="sm"
          icon-only
          :disabled="!canCopy"
          :title="t('复制节点文件', 'Copy node file')"
          :aria-label="t('复制节点文件', 'Copy node file')"
          @click="copyNodeFile"
        >
          <UiIcon name="copy" :size="14" />
        </UiButton>
        <UiButton
          variant="ghost"
          size="sm"
          :disabled="!canExport"
          :title="t('导出节点文件', 'Export node file')"
          @click="doExport"
        >
          <UiIcon name="download" :size="14" />
          <span>{{ t("导出", "Export") }}</span>
        </UiButton>
      </template>
    </template>

    <div ref="contentRef" :inert="Boolean(pendingSwitchClient)" class="flex min-h-0 flex-1 flex-col gap-1.5">
    <!-- Import mode: source format picker + sync summary -->
    <template v-if="mode === 'import'">
      <div class="flex flex-none flex-wrap items-center gap-2.5">
        <div class="flex items-center gap-2 text-xs font-medium text-muted">
          <span class="shrink-0">{{ t("来源格式", "Source Format") }}</span>
          <UiSelect
            v-model="inputFormat"
            :options="importFormatOptions"
            size="sm"
            :aria-label="t('导入节点来源格式', 'Node import source format')"
            class="w-48"
            :disabled="busy"
          />
        </div>
        <span class="text-xs text-muted">
          {{ t("解析后自动同步到各兼容客户端，可在左侧「节点文件」切换查看各端源文件。", "Parsed nodes automatically sync across compatible clients. Switch to Node Files to inspect per-client output.") }}
        </span>
      </div>

      <div
        v-if="!dirty && (manualSyncSummary.synced.length || manualSyncSummary.unsupported.length)"
        role="status"
        class="flex flex-none flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs leading-relaxed"
        :class="
          manualSyncSummary.unsupported.length
            ? 'border-warning/30 bg-warning-soft text-warning'
            : 'border-accent-border bg-accent-soft text-accent'
        "
      >
        <span>
          <template v-if="manualSyncSummary.synced.length === CLIENT_ENTRIES.length">
            {{ t(`已同步至全部 ${CLIENT_ENTRIES.length} 个客户端。`, `Synced to all ${CLIENT_ENTRIES.length} clients.`) }}
          </template>
          <template v-else>
            {{
              t(
                `已同步至 ${manualSyncSummary.synced.join("、") || "无"}${manualSyncSummary.unsupported.length ? `（${manualSyncSummary.unsupported.join("、")} 暂不支持）` : ""}。`,
                `Synced to ${manualSyncSummary.synced.join(", ") || "none"}${manualSyncSummary.unsupported.length ? ` (unsupported on ${manualSyncSummary.unsupported.join(", ")})` : ""}.`,
              )
            }}
          </template>
        </span>
        <UiButton
          variant="soft-primary"
          size="xs"
          class="shrink-0"
          @click="openNodeFilesModal"
        >
          {{ t("查看各端源文件", "View Client Files") }}
        </UiButton>
      </div>
    </template>

    <!-- View mode: client switcher + inline/remote status -->
    <template v-else>
      <div class="flex-none overflow-x-auto pb-0.5">
        <div
          ref="tabListRef"
          role="tablist"
          :aria-label="t('选择要查看的客户端源文件', 'Select client node file to view')"
          class="relative isolate inline-flex items-center gap-0.5 rounded-[9px] bg-segment-track/85 p-[3px]"
        >
          <span
            aria-hidden="true"
            :style="tabIndicator.style.value"
            :class="[
              'pointer-events-none absolute top-0 left-0 z-0 rounded-sm bg-segment-thumb shadow-segment-thumb',
              tabIndicator.visible.value ? 'opacity-100' : 'opacity-0',
              tabIndicator.animate.value
                ? 'transition-[transform,width,height,opacity] duration-200 ease-subgraft'
                : '',
            ]"
          />
          <button
            v-for="tab in clientTabs"
            :key="tab.id"
            :ref="(el) => setTabBtnRef(tab.id, el)"
            type="button"
            role="tab"
            :aria-selected="viewClient === tab.id"
            :class="[
              'relative z-10 inline-flex min-h-7 shrink-0 items-center gap-1.5 rounded-sm border-0 bg-transparent px-2.5 py-1 text-xs whitespace-nowrap transition-colors duration-150 ease-subgraft',
              viewClient === tab.id
                ? 'font-semibold text-segment-ink'
                : 'font-medium text-muted hover:text-ink-strong',
            ]"
            @click="selectViewClient(tab.id)"
          >
            <span>{{ tab.name }}</span>
            <span
              :class="[
                'rounded-sm px-1.5 py-0.5 text-2xs tabular-nums',
                viewClient === tab.id
                  ? 'bg-segment-track/70 text-ink-strong'
                  : 'bg-surface/65 text-muted',
              ]"
            >
              {{ tab.badge }}
            </span>
            <span
              v-if="tab.hasError"
              :aria-label="t('存在不支持的手动导入节点', 'Some manually imported nodes are unsupported')"
              :title="t('存在不支持的手动导入节点', 'Some manually imported nodes are unsupported')"
              class="size-1.5 rounded-full bg-warning"
            />
          </button>
        </div>
      </div>

      <div
        v-if="isRemoteMode"
        role="status"
        class="flex flex-none flex-wrap items-center gap-2 rounded-lg border border-line bg-canvas px-3 py-2 text-xs leading-relaxed text-muted"
      >
        <span class="rounded-sm bg-accent-soft px-1.5 py-0.5 font-medium text-accent">
          {{ t("远程订阅 · 只读", "Remote · Read-only") }}
        </span>
        <span class="min-w-0 flex-1">
          <template v-if="index !== undefined">
            {{ t(`${CLIENTS[viewClient].name} 当前处于「远程订阅链接」模式，显示该订阅的远程配置段。`, `${CLIENTS[viewClient].name} is in Remote Subscription mode. Showing the remote subscription entry.`) }}
          </template>
          <template v-else>
            {{
              t(
                `${CLIENTS[viewClient].name} 当前处于「远程订阅链接」模式，显示远程订阅配置段${nodeFile.localCount ? `（含 ${nodeFile.localCount} 个手动导入节点）` : ""}；切换到「内嵌节点」后可查看并编辑内联节点。`,
                `${CLIENTS[viewClient].name} is in Remote Subscription mode. Showing remote subscription entries${nodeFile.localCount ? ` (plus ${nodeFile.localCount} manual node(s))` : ""}. Switch to Inline Nodes to view and edit inline nodes.`,
              )
            }}
          </template>
        </span>
      </div>

      <div
        v-else-if="isManualOnlyMode"
        role="status"
        class="flex flex-none flex-wrap items-center gap-2 rounded-lg border border-line bg-canvas px-3 py-2 text-xs leading-relaxed text-muted"
      >
        <span class="rounded-sm bg-accent-soft px-1.5 py-0.5 font-medium text-accent">
          {{ t("仅含手动节点", "Manual Nodes Only") }}
        </span>
        <span class="min-w-0 flex-1">
          {{ t("Shadowrocket 当前处于「仅含手动节点」模式，配置仅嵌入手动导入的单节点；订阅节点请在 Shadowrocket 客户端自行添加，或切换到「包含订阅节点」。", "Shadowrocket is in Manual Nodes Only mode. Only manually imported nodes are embedded; add subscriptions in Shadowrocket or switch to Include Subscription Nodes.") }}
        </span>
      </div>

      <div
        v-else-if="hydrating"
        role="status"
        class="flex flex-none items-center gap-2 rounded-lg border border-accent-border bg-accent-soft px-3 py-2 text-xs text-accent"
      >
        <UiIcon name="refresh" :size="13" class="animate-spin" />
        <span>{{ t(`正在获取 ${CLIENTS[viewClient].name} 的订阅节点…`, `Fetching subscription nodes for ${CLIENTS[viewClient].name}…`) }}</span>
      </div>

      <div
        v-else-if="isCombinedReadonly"
        role="status"
        class="flex flex-none flex-wrap items-center gap-2 rounded-lg border border-line bg-canvas px-3 py-2 text-xs leading-relaxed text-muted"
      >
        <span class="rounded-sm bg-accent-soft px-1.5 py-0.5 font-medium text-accent">
          {{ t("汇总视图 · 只读", "Combined · Read-only") }}
        </span>
        <span class="min-w-0 flex-1">
          {{ t("汇总节点文件包含订阅来源节点，为避免混淆归属已设为只读；如需修改请编辑单个订阅或使用「导入节点」修改手动节点。", "This combined view includes subscription nodes and is read-only to preserve ownership. Edit an individual subscription or use Import Nodes to modify manual nodes.") }}
        </span>
      </div>

      <div
        v-if="!isRemoteMode && !hydrating && viewManualError"
        role="status"
        class="flex flex-none items-center justify-between gap-2 rounded-lg border border-warning/30 bg-warning-soft px-3 py-2 text-xs leading-relaxed text-warning"
      >
        <span>
          {{ t(`${CLIENTS[viewClient].name} 暂不支持当前手动导入节点：${viewManualError}`, `Manually imported nodes are not supported on ${CLIENTS[viewClient].name}: ${viewManualError}`) }}
        </span>
      </div>

      <div
        v-else-if="!isRemoteMode && !hydrating && viewManualWarnings.length"
        role="status"
        class="flex flex-none items-center justify-between gap-2 rounded-lg border border-warning/30 bg-warning-soft px-3 py-2 text-xs leading-relaxed text-warning"
      >
        <span>{{ viewManualWarnings.join(" ") }}</span>
      </div>
    </template>

    <CodeEditor
      ref="editorRef"
      v-model="text"
      :format="editorFormat"
      scope="node-import"
      :readonly="!isEditable"
      :rows="15"
      tall
      :placeholder="editorPlaceholder"
      @save="save({ closeAfter: false })"
    />
    </div>

    <!-- Unsaved changes prompt when switching clients inside view mode -->
    <div
      v-if="pendingSwitchClient"
      ref="switchDialogRef"
      role="alertdialog"
      aria-modal="true"
      tabindex="-1"
      aria-labelledby="nodes-switch-client-title"
      class="absolute inset-0 z-40 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px] focus:outline-none"
      @keydown="onSwitchConfirmKeydown"
    >
      <div class="w-full max-w-sm rounded-2xl border border-line bg-modal p-5 shadow-modal">
        <h3 id="nodes-switch-client-title" class="text-md font-semibold text-ink-strong">
          {{ t("切换客户端前有未保存修改", "Unsaved Changes Before Switching Client") }}
        </h3>
        <p class="mt-1.5 text-sm leading-relaxed text-muted">
          {{ t(`是否在切换到 ${CLIENTS[pendingSwitchClient]?.name} 前保存对 ${CLIENTS[viewClient].name} 节点文件的修改？`, `Save changes to the ${CLIENTS[viewClient].name} node file before switching to ${CLIENTS[pendingSwitchClient]?.name}?`) }}
        </p>
        <div class="mt-5 flex flex-wrap items-center justify-end gap-2">
          <UiButton
            variant="ghost"
            size="sm"
            :disabled="busy"
            @click="pendingSwitchClient = ''"
          >
            {{ t("继续编辑", "Keep Editing") }}
          </UiButton>
          <UiButton
            variant="danger-tint"
            size="sm"
            :disabled="busy"
            @click="discardAndSwitchClient"
          >
            {{ t("放弃并切换", "Discard & Switch") }}
          </UiButton>
          <UiButton
            variant="primary"
            size="sm"
            :disabled="busy"
            @click="saveAndSwitchClient"
          >
            {{ busy ? t("保存中…", "Saving…") : t("保存并切换", "Save & Switch") }}
          </UiButton>
        </div>
      </div>
    </div>
  </CodeEditorModal>
</template>
