<script setup>
import { computed, markRaw, ref, watch } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import { REPOS, compatible, configuredRuleSources } from "@/shared/model.js";
import UiModal from "@/components/ui/UiModal.vue";
import UiSelect from "@/components/ui/UiSelect.vue";
import UiButton from "@/components/ui/UiButton.vue";

const store = useSubGraft();
const { t } = useI18n();
const pickingRule = Boolean(store.state.activeRuleId);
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
  return configuredRuleSources(store.cfg.value)
    .filter((file) => /^https?:\/\//i.test(file.url))
    .map((file) => ({ file, isCompatible: compatible(file, client) }));
});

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
        {{ t("选择多个文件后，创建一条包含多个规则集的规则。", "Select multiple files to create a single rule referencing all selected rulesets.") }}
      </p>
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
        {{ pickingRule ? t("确认选择", "Confirm Selection") : t("添加到规则", "Add to Rules") }}
      </UiButton>
    </template>
  </UiModal>
</template>
