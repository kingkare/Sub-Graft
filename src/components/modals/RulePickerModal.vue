<script setup>
import { computed, markRaw, ref, watch } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import { CLIENTS, REPOS, compatible, configuredRuleSources } from "@/shared/model.js";
import UiModal from "@/components/ui/UiModal.vue";
import UiSelect from "@/components/ui/UiSelect.vue";
import UiButton from "@/components/ui/UiButton.vue";

const store = useSubGraft();
const { t } = useI18n();
const pickingRule = Boolean(store.state.activeRuleId);
const canRename = computed(() => Boolean(CLIENTS[store.state.project.client]?.ruleSetNames));
const customUrl = ref("");
const customTag = ref("");
const selectedUrls = ref(new Set(store.state.selectedFiles));
watch(() => new Set(store.state.selectedFiles), (urls) => {
  if (store.state.modal.open) selectedUrls.value = urls;
});

const repoOptions = REPOS.map((r) => [r.id, r.label]);
const extOptions = computed(() => [
  ["compatible", t("当前客户端兼容", "Compatible with Client")],
  ["all", t("全部格式", "All Formats")],
  ["mrs", ".mrs"],
  ["srs", ".srs"],
  ["list", ".list"],
  ["json", ".json"],
  ["yaml", ".yaml"],
]);

const currentRepo = computed(
  () => REPOS.find((r) => r.id === store.state.repoId) || REPOS[0],
);

const githubUrl = computed(() => {
  const repo = currentRepo.value;
  const folder =
    store.state.repoFolder === "__root__"
      ? ""
      : store.state.repoFolder ||
        (store.state.repoLoaded === store.state.repoId
          ? ""
          : ["meta", "sing"].includes(store.state.repoId)
            ? "geo/geosite"
            : repo.prefix.replace(/\/$/, ""));
  const tail = folder
    ? "/" + folder.split("/").map(encodeURIComponent).join("/")
    : "";
  return `https://github.com/${repo.owner}/${repo.repo}/tree/${encodeURIComponent(repo.branch)}${tail}`;
});

const configuredFiles = computed(() => {
  const client = store.state.project.client;
  const byUrl = new Map();
  for (const file of [
    ...configuredRuleSources(store.cfg.value),
    ...store.state.selectionFiles.values(),
  ]) {
    if (file?.url && /^https?:\/\//i.test(file.url) && !byUrl.has(file.url)) {
      byUrl.set(file.url, file);
    }
  }
  return [...byUrl.values()].map((file) => ({
    file,
    isCompatible: compatible(file, client),
  }));
});

const customSelectedFiles = computed(() => {
  if (pickingRule) return [];
  const repoUrls = new Set(store.state.repoFiles.map((f) => f.url));
  const out = [];
  for (const url of selectedUrls.value) {
    if (repoUrls.has(url)) continue;
    const file = store.state.selectionFiles.get(url);
    if (file) out.push(file);
  }
  return out;
});

function addCustomUrl() {
  try {
    store.addCustomRuleSourceToSelection(customUrl.value, customTag.value);
    customUrl.value = "";
    customTag.value = "";
    store.toast(t("已加入待选列表", "Added to selection"));
  } catch (err) {
    store.toast(err.message);
  }
}

const filteredFiles = computed(() => {
  const q = store.state.repoSearch.toLowerCase();
  const client = store.state.project.client;
  const ext = store.state.repoExt;
  const out = [];
  for (const file of store.state.repoFiles) {
    if (q && !file.path.toLowerCase().includes(q)) continue;
    const isCompatible = compatible(file, client);
    const extOk =
      ext === "all"
        ? true
        : ext === "compatible"
          ? isCompatible
          : file.ext === ext;
    if (extOk) out.push({ file, isCompatible });
  }
  return out;
});

const visibleFiles = computed(() => filteredFiles.value.slice(0, 250));

const quickFolders = computed(() =>
  ["meta", "sing"].includes(store.state.repoId)
    ? ["geo/geosite", "geo/geoip", "geo-lite/geosite", "geo-lite/geoip", "asn"]
    : [],
);

const parentFolder = computed(() => {
  const root = currentRepo.value.prefix.replace(/\/$/, "");
  if (store.state.repoFolder === root) return null;
  return store.state.repoFolder.split("/").slice(0, -1).join("/") || "/";
});

function onRepoChange(id) {
  store.state.repoId = id;
  store.state.repoFiles = markRaw([]);
  store.state.repoFolders = markRaw([]);
  store.state.repoFolder = "";
  store.state.repoLoaded = "";
  store.state.repoError = "";
  void store.loadRepo();
}

function openFolder(folder) {
  store.state.repoFolder = folder === "/" ? "__root__" : folder;
  void store.loadRepo();
}

function toggleFile(file) {
  if (store.state.selectedFiles.delete(file.url)) return;
  if (!store.state.selectionFiles.has(file.url)) {
    store.state.selectionFiles.set(file.url, file);
  }
  store.state.selectedFiles.add(file.url);
}

function confirm() {
  try {
    store.confirmRuleSources();
  } catch (err) {
    store.toast(err.message);
  }
}
</script>

<template>
  <UiModal
    open
    wide
    tall
    :title="pickingRule ? t('选择规则集', 'Select Rulesets') : t('在线规则仓库', 'Online Ruleset Repositories')"
    @close="store.closeModal()"
  >
    <!-- Custom URL quick add (available in both modes) -->
    <section class="rounded-lg border border-line bg-canvas/60 p-3">
      <div class="mb-2 flex items-center justify-between gap-2">
        <h3 class="text-xs font-semibold text-ink-strong">
          {{ t("添加自定义远程地址", "Add Custom Remote URL") }}
        </h3>
        <span class="text-2xs text-muted">
          {{ t("支持任意 HTTP/HTTPS 规则集链接", "Supports any HTTP/HTTPS ruleset URL") }}
        </span>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <input
          id="rule-picker-custom-url"
          name="rule-picker-custom-url"
          v-model="customUrl"
          data-no-enter-submit
          type="url"
          autocomplete="off"
          placeholder="https://example.com/rules.list"
          :aria-label="t('自定义规则集 URL', 'Custom ruleset URL')"
          class="subgraft-input min-h-8 min-w-48 flex-1 text-xs"
          @keydown.enter.prevent="addCustomUrl"
        />
        <input
          v-if="canRename"
          id="rule-picker-custom-tag"
          name="rule-picker-custom-tag"
          v-model="customTag"
          data-no-enter-submit
          type="text"
          :placeholder="t('可选标签', 'Optional tag')"
          :aria-label="t('自定义规则集标签', 'Custom ruleset tag')"
          class="subgraft-input min-h-8 w-36 text-xs"
          @keydown.enter.prevent="addCustomUrl"
        />
        <UiButton
          variant="soft-primary"
          size="sm"
          :disabled="!customUrl.trim()"
          @click="addCustomUrl"
        >
          {{ t("加入待选", "Add URL") }}
        </UiButton>
      </div>
    </section>

    <section v-if="pickingRule" class="rounded-lg border border-line bg-surface">
      <div class="flex min-h-10 items-center justify-between border-b border-line-subtle px-3 py-2">
        <h3 class="text-xs font-semibold text-ink-strong">{{ t("已添加的规则集", "Configured Rulesets") }}</h3>
        <span class="subgraft-badge">
          {{ t(`${configuredFiles.length} 个`, String(configuredFiles.length)) }}
        </span>
      </div>
      <div
        v-if="configuredFiles.length"
        class="divide-y divide-line-subtle"
      >
        <div
          v-for="{ file, isCompatible } in configuredFiles"
          :key="file.url"
          class="flex min-h-10 items-center gap-2.5 px-3 text-xs/5 hover:bg-hover/35"
        >
          <label class="flex min-h-10 min-w-0 flex-1 cursor-pointer items-center gap-2.5 has-disabled:cursor-default has-disabled:opacity-55">
            <input
              type="checkbox"
              :checked="selectedUrls.has(file.url)"
              :disabled="!isCompatible && !selectedUrls.has(file.url)"
              :aria-label="file.name || file.path"
              class="size-3.5 shrink-0 accent-accent"
              @change="toggleFile(file)"
            />
            <span class="min-w-0 flex-1 truncate" :title="file.path || file.url">
              <span class="font-medium text-ink-strong">{{ file.name || file.path }}</span>
              <span class="ml-1.5 text-muted">{{ file.path }}</span>
            </span>
            <span class="subgraft-ext-tag">{{ file.ext }}</span>
            <span v-if="!isCompatible && !selectedUrls.has(file.url)" class="shrink-0 text-muted">{{ t("不兼容", "Incompatible") }}</span>
          </label>
          <a
            :href="file.url"
            target="_blank"
            rel="noopener noreferrer"
            class="shrink-0 text-accent hover:underline"
          >
            {{ t("原文件 ↗", "Raw File ↗") }}
          </a>
        </div>
      </div>
      <p v-else class="px-3 py-3 text-xs/5 text-muted">
        {{ t("尚未添加远程规则集。请在「在线规则集」中添加文件。", "No remote rulesets configured yet. Add files from Online Rulesets first.") }}
      </p>
    </section>

    <template v-else>
    <div class="space-y-2.5">
      <div class="flex flex-wrap items-center gap-2">
        <div class="w-56">
          <UiSelect
            :model-value="store.state.repoId"
            :options="repoOptions"
            size="sm"
            :aria-label="t('选择规则仓库', 'Select ruleset repository')"
            @update:model-value="onRepoChange"
          />
        </div>
        <UiButton
          size="sm"
          :variant="store.state.repoLoaded ? 'default' : 'soft-primary'"
          :disabled="store.state.repoBusy"
          @click="store.loadRepo({ force: true })"
        >
          {{ store.state.repoBusy ? t("读取中…", "Loading…") : t("读取仓库", "Load Repository") }}
        </UiButton>
        <a
          :href="githubUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="ml-auto text-xs text-accent hover:underline"
        >
          {{ t("在 GitHub 打开原目录 ↗", "Open Directory on GitHub ↗") }}
        </a>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <input
          id="rule-picker-search"
          name="rule-picker-search"
          v-model="store.state.repoSearch"
          data-no-enter-submit
          type="text"
          :placeholder="t('搜索文件名或目录…', 'Search file or directory…')"
          :aria-label="t('搜索规则集', 'Search rulesets')"
          class="subgraft-input min-h-8 flex-1 text-xs"
        />
        <div class="w-40">
          <UiSelect
            v-model="store.state.repoExt"
            :options="extOptions"
            size="sm"
            :aria-label="t('文件类型', 'File format')"
          />
        </div>
      </div>

      <p class="rounded-md bg-canvas px-3 py-1.5 text-xs text-muted">
        {{ t("勾选仓库文件或上方添加自定义 URL，确认后将加入「在线规则集」列表。", "Select repository files or add custom URLs above to add them to Online Rulesets.") }}
      </p>

      <section
        v-if="customSelectedFiles.length"
        class="rounded-lg border border-line bg-surface"
      >
        <div class="flex min-h-9 items-center justify-between border-b border-line-subtle px-3 py-1.5">
          <h4 class="text-xs font-semibold text-ink-strong">
            {{ t("已添加的自定义地址", "Custom URLs Selected") }}
          </h4>
          <span class="subgraft-badge">{{ customSelectedFiles.length }}</span>
        </div>
        <div class="divide-y divide-line-subtle">
          <div
            v-for="f in customSelectedFiles"
            :key="f.url"
            class="flex min-h-9 items-center gap-2.5 px-3 text-xs/5 hover:bg-hover/35"
          >
            <label class="flex min-h-9 min-w-0 flex-1 cursor-pointer items-center gap-2.5">
              <input
                type="checkbox"
                :checked="selectedUrls.has(f.url)"
                :aria-label="f.tag || f.name || f.url"
                class="size-3.5 shrink-0 accent-accent"
                @change="toggleFile(f)"
              />
              <span class="min-w-0 flex-1 truncate" :title="f.url">
                <span class="font-medium text-ink-strong">{{ f.tag || f.name }}</span>
                <span class="ml-1.5 text-muted">{{ f.url }}</span>
              </span>
              <span v-if="f.ext" class="subgraft-ext-tag">{{ f.ext }}</span>
            </label>
          </div>
        </div>
      </section>
    </div>

    <!-- Results -->
    <div v-if="store.state.repoBusy" class="py-8 text-center text-sm text-muted">
      {{ t("正在读取 GitHub 仓库文件树…", "Loading GitHub repository file tree…") }}
    </div>
    <div
      v-else-if="store.state.repoError"
      class="rounded-lg border border-danger/30 bg-danger-soft p-3 text-xs text-danger"
    >
      <p>{{ store.state.repoError }}</p>
      <a
        :href="githubUrl"
        target="_blank"
        rel="noopener noreferrer"
        class="mt-1 inline-block underline"
      >
        {{ t("在 GitHub 打开原目录 ↗", "Open Directory on GitHub ↗") }}
      </a>
    </div>
    <div
      v-else-if="!store.state.repoLoaded"
      class="py-8 text-center text-sm text-muted"
    >
      {{ t("点击“读取仓库”获取文件列表。不会自动下载全部规则文件。", 'Click "Load Repository" to fetch the file list. Rule files are not downloaded automatically.') }}
    </div>
    <div v-else class="space-y-2">
      <div class="text-xs text-muted">
        {{ currentRepo.label }} / {{ store.state.repoFolder }} ·
        {{ t(`${filteredFiles.length} 个匹配文件`, `${filteredFiles.length} matching file(s)`) }}
        <span v-if="filteredFiles.length > 250">{{ t("· 当前显示前 250 个，请搜索缩小范围", "· Showing first 250 — search to narrow results") }}</span>
      </div>

      <div class="flex flex-wrap gap-1.5">
        <UiButton
          v-if="parentFolder !== null"
          size="sm"
          @click="openFolder(parentFolder)"
        >
          {{ t("↑ 上级目录", "↑ Parent Folder") }}
        </UiButton>
        <UiButton
          v-for="qf in quickFolders"
          :key="qf"
          size="sm"
          @click="openFolder(qf)"
        >
          {{ qf }}
        </UiButton>
        <UiButton
          v-for="folder in store.state.repoFolders"
          :key="folder.path"
          size="sm"
          @click="openFolder(folder.path)"
        >
          ▸ {{ folder.name }}
        </UiButton>
      </div>

      <div
        v-if="filteredFiles.length"
        class="divide-y divide-line-subtle rounded-lg border border-line bg-surface"
      >
        <div
          v-for="{ file: f, isCompatible } in visibleFiles"
          :key="f.url"
          class="flex min-h-10 items-center gap-2.5 px-3 text-xs/5 hover:bg-hover/35"
        >
          <label class="flex min-h-10 min-w-0 flex-1 cursor-pointer items-center gap-2.5 has-disabled:cursor-default has-disabled:opacity-55">
            <input
              type="checkbox"
              :checked="selectedUrls.has(f.url)"
              :disabled="!isCompatible"
              :aria-label="f.name || f.path"
              class="size-3.5 shrink-0 accent-accent"
              @change="toggleFile(f)"
            />
            <span class="min-w-0 flex-1 truncate" :title="f.path">
              <span class="font-medium text-ink-strong">{{ f.name }}</span>
              <span class="ml-1.5 text-muted">{{ f.path }}</span>
            </span>
            <span class="subgraft-ext-tag">{{ f.ext }}</span>
            <span v-if="!isCompatible" class="shrink-0 text-muted">{{ t("不兼容", "Incompatible") }}</span>
          </label>
          <a
            :href="f.url"
            target="_blank"
            rel="noopener noreferrer"
            class="shrink-0 text-accent hover:underline"
          >
            {{ t("原文件 ↗", "Raw File ↗") }}
          </a>
        </div>
      </div>
      <div v-else class="py-6 text-center text-xs text-muted">
        {{ t("没有符合筛选条件的文件。", "No files match your filter.") }}
      </div>
    </div>
    </template>

    <template #footer>
      <span class="mr-auto text-xs font-medium text-muted">
        {{ t(`已选 ${selectedUrls.size} 个文件`, `${selectedUrls.size} selected`) }}
      </span>
      <UiButton @click="store.closeModal()">{{ t("取消", "Cancel") }}</UiButton>
      <UiButton variant="primary" @click="confirm">
        {{ pickingRule ? t("确认选择", "Confirm Selection") : t("添加到在线规则集", "Add to Online Rulesets") }}
      </UiButton>
    </template>
  </UiModal>
</template>
