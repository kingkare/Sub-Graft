<script setup>
import { computed, ref } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import {
  CLIENTS,
  supportsOptionalSubscriptionNodes,
  supportsRemoteSubscriptions,
} from "@/shared/model.js";
import { preloadHeavyEditorModules, preloadModal } from "@/utils/preload.js";
import SectionHeader from "@/components/subgraft/SectionHeader.vue";
import UiSegmented from "@/components/ui/UiSegmented.vue";
import UiButton from "@/components/ui/UiButton.vue";
import UiIcon from "@/components/ui/UiIcon.vue";
import CodeEditor from "@/components/subgraft/CodeEditor.vue";
import UiScrollbar from "@/components/ui/UiScrollbar.vue";

const store = useSubGraft();
const { t } = useI18n();
const diagListRef = ref(null);

const clientMeta = computed(() => CLIENTS[store.state.project.client]);
const supportsRemote = computed(() => supportsRemoteSubscriptions(store.state.project.client));
const supportsOptionalSubNodes = computed(() =>
  supportsOptionalSubscriptionNodes(store.state.project.client),
);
const inlineNodes = computed(() => Boolean(store.cfg.value?.inlineNodes));
const includeSubscriptionNodes = computed(() => !store.cfg.value?.excludeSubscriptionNodes);

const remoteModeOptions = computed(() => [
  ["remote", t("远程订阅链接", "Remote Subscription")],
  ["inline", t("内嵌节点", "Inline Nodes")],
]);

const optionalSubNodesOptions = computed(() => [
  ["manual", t("仅含手动节点", "Manual Nodes Only")],
  ["all", t("包含订阅节点", "Include Subscription Nodes")],
]);

const previewModeOptions = computed(() => [
  ["template", t("模板预览", "Template Preview")],
  ["full", t("完整配置", "Full Config")],
]);

const editorPlaceholder = computed(() =>
  t(
    "点击上方“模板预览”或“完整配置”。",
    'Select "Template Preview" or "Full Config" above.',
  ),
);

function toggleInlineNodes(value) {
  if (Boolean(store.cfg.value?.inlineNodes) === Boolean(value)) return;
  const wasFull = previewMode.value === "full";
  const hasSubs = store.state.project.subscriptions.some((s) => s.url);
  if (hasSubs && !wasFull) {
    store.state.compileResult = null;
  }
  store.setInlineNodes(value);
  if (hasSubs && !wasFull) {
    void store.generatePreview("full", false);
  }
}

function toggleIncludeSubscriptionNodes(include) {
  const nextExclude = !include;
  if (Boolean(store.cfg.value?.excludeSubscriptionNodes) === nextExclude) return;
  const wasFull = previewMode.value === "full";
  const hasSubs = store.state.project.subscriptions.some((s) => s.url);
  if (hasSubs && !wasFull) {
    store.state.compileResult = null;
  }
  store.setExcludeSubscriptionNodes(nextExclude);
  if (hasSubs && !wasFull) {
    void store.generatePreview("full", false);
  }
}
const errors = computed(() => store.state.compileResult?.errors || []);
const errorIssues = computed(() =>
  store.validationIssues.value.length
    ? store.validationIssues.value
    : errors.value.map((message) => ({ message, section: "" })),
);
const warnings = computed(() => store.state.compileResult?.warnings || []);
const previewMode = computed(() => store.state.compileResult?.mode || "template");
const canEdit = computed(
  () =>
    !store.state.compileBusy &&
    Boolean(store.state.compileResult?.text) &&
    !errors.value.length,
);

function switchPreviewMode(mode) {
  if (store.state.compileBusy) return;
  void store.generatePreview(mode);
}

function openEditModal() {
  if (!canEdit.value) return;
  store.openModal(
    "preview-edit",
    t(
      `${clientMeta.value.name}.${clientMeta.value.ext} · 编辑配置`,
      `${clientMeta.value.name}.${clientMeta.value.ext} · Edit Config`,
    ),
  );
}

function prefetchEditModal() {
  void preloadModal("preview-edit").catch(() => {});
  void preloadHeavyEditorModules();
}

function prefetchExportModal() {
  void preloadModal("export").catch(() => {});
}

async function onCopy() {
  if (!canEdit.value) return;
  try {
    await store.copyConfig();
  } catch (err) {
    store.toast(err.message);
  }
}

function onDownload() {
  if (!canEdit.value) return;
  try {
    store.downloadConfig();
  } catch (err) {
    store.toast(err.message);
  }
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <!-- Top Header: Mode segmented control separated from primary export action -->
    <SectionHeader :title="t('完整配置', 'Full Config')" class="!mb-2.5 flex-none">
      <template #actions>
        <UiSegmented
          :model-value="previewMode"
          :options="previewModeOptions"
          :label="t('预览模式', 'Preview Mode')"
          :disabled="store.state.compileBusy"
          @update:model-value="switchPreviewMode"
        />

        <span
          aria-hidden="true"
          class="mx-0.5 hidden h-5 w-px bg-line sm:inline-block"
        />

        <UiButton
          variant="primary"
          size="sm"
          @pointerenter="prefetchExportModal"
          @focusin="prefetchExportModal"
          @pointerdown="prefetchExportModal"
          @click="store.openModal('export', t('导出配置', 'Export Config'))"
        >
          {{ t('导出配置', 'Export Config') }}
        </UiButton>
      </template>
    </SectionHeader>

    <section
      :aria-label="t('配置文件', 'Configuration file')"
      class="subgraft-panel flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      <!-- File Bar with uniform borderless action buttons -->
      <div
        class="flex flex-none flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-1.5"
      >
        <h2 class="flex min-w-0 items-center gap-1.5 text-sm font-semibold text-ink-strong">
          <UiIcon name="fileCode" :size="15" class="flex-none text-muted" />
          <span class="flex min-w-0 items-baseline whitespace-nowrap">
            <span class="min-w-0 truncate">{{ clientMeta.name }}</span>
            <span class="flex-none font-sans text-xs font-normal text-muted">.{{ clientMeta.ext }}</span>
          </span>
          <span
            v-if="store.state.previewEdited"
            class="subgraft-badge ml-1 rounded-sm bg-badge-bg px-1.5 text-xs font-medium text-badge-ink"
          >
            {{ t('已手动修改', 'Edited') }}
          </span>
        </h2>

        <div class="flex min-h-[calc(1.75rem+6px)] flex-none flex-wrap items-center gap-1.5">
          <div
            v-if="supportsRemote"
            key="preview-remote"
            class="mr-1 flex items-center"
            :title="t('远程订阅链接：写入订阅地址；内嵌节点：将全部订阅节点写入配置', 'Remote Subscription: embeds subscription links. Inline Nodes: embeds all subscription nodes inline.')"
          >
            <UiSegmented
              compact
              :model-value="inlineNodes ? 'inline' : 'remote'"
              :options="remoteModeOptions"
              :label="t('节点分发方式', 'Node delivery mode')"
              @update:model-value="toggleInlineNodes($event === 'inline')"
            />
          </div>
          <div
            v-else-if="supportsOptionalSubNodes"
            key="preview-optional-sub"
            class="mr-1 flex items-center"
            :title="t('仅含手动节点：仅内嵌手动导入节点；包含订阅节点：同时内嵌订阅与手动节点', 'Manual Nodes Only: embeds manual nodes only. Include Subscription Nodes: embeds subscription and manual nodes.')"
          >
            <UiSegmented
              compact
              :model-value="includeSubscriptionNodes ? 'all' : 'manual'"
              :options="optionalSubNodesOptions"
              :label="t('订阅节点模式', 'Subscription node mode')"
              @update:model-value="toggleIncludeSubscriptionNodes($event === 'all')"
            />
          </div>
          <UiButton
            variant="ghost"
            size="xs"
            :disabled="!canEdit"
            @pointerenter="prefetchEditModal"
            @focusin="prefetchEditModal"
            @pointerdown="prefetchEditModal"
            @click="openEditModal"
          >
            <UiIcon name="edit" :size="13" />
            <span>{{ t('编辑', 'Edit') }}</span>
          </UiButton>

          <UiButton
            variant="ghost"
            size="xs"
            :disabled="!canEdit"
            @click="onCopy"
          >
            <UiIcon name="copy" :size="13" />
            <span>{{ t('复制', 'Copy') }}</span>
          </UiButton>
          <UiButton
            variant="ghost"
            size="xs"
            :disabled="!canEdit"
            @click="onDownload"
          >
            <UiIcon name="download" :size="13" />
            <span>{{ t('下载', 'Download') }}</span>
          </UiButton>
        </div>
      </div>

      <!-- Compile Errors & Warnings -->
      <Transition name="subgraft-fade">
        <div
          v-if="errorIssues.length || warnings.length"
          class="relative flex-none border-b border-line"
        >
          <ul
            ref="diagListRef"
            :aria-label="t('配置提示', 'Configuration notices')"
            class="m-0 grid max-h-28 list-none gap-px overflow-auto overscroll-contain bg-line-subtle p-0"
          >
          <li
            v-for="(issue, i) in errorIssues"
            :key="'e' + i"
            class="flex items-center gap-2 border-l-2 border-danger bg-danger-soft px-3 py-1.5 text-xs leading-snug break-words text-danger"
          >
            <strong class="subgraft-badge flex-none rounded-sm bg-danger/15 px-1.5 text-xs font-semibold text-danger">
              {{ t('错误', 'Error') }}
            </strong>
            <span class="min-w-0 flex-1">{{ issue.message }}</span>
            <UiButton
              v-if="issue.section && issue.section !== 'preview'"
              variant="ghost"
              size="xs"
              class="flex-none text-danger hover:bg-danger/10 hover:text-danger"
              @click="store.jumpToValidationSection(issue.section)"
            >
              <span>{{ t('定位', 'Locate') }}</span>
              <UiIcon name="arrow" :size="12" />
            </UiButton>
          </li>
          <li
            v-for="(msg, i) in warnings"
            :key="'w' + i"
            class="flex items-center gap-2 border-l-2 border-accent bg-accent-soft/65 px-3 py-1.5 text-xs leading-snug break-words text-ink"
          >
            <strong class="subgraft-badge flex-none rounded-sm bg-accent-soft px-1.5 text-xs font-semibold text-accent">
              {{ t('提示', 'Note') }}
            </strong>
            <span class="min-w-0 flex-1">{{ msg }}</span>
          </li>
          </ul>
          <UiScrollbar :target="diagListRef" :watch-key="errorIssues.length + warnings.length" />
        </div>
      </Transition>

      <CodeEditor
        :model-value="store.state.compileBusy ? t('正在生成配置…', 'Generating configuration...') : store.state.previewDraft"
        :format="clientMeta.ext"
        scope="preview"
        readonly
        :rows="24"
        tall
        class="!rounded-none !border-0"
        :placeholder="editorPlaceholder"
      />
    </section>
  </div>
</template>
