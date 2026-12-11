<script setup>
import { computed } from "vue";
import { useSubGraft } from "@/stores";
import { UI_CLIENTS, backendDisplayName, uiClientId } from "@/shared/model.js";
import { useI18n } from "@/composables/use-i18n.js";
import { readUpload } from "@/utils/backup.js";
import { preloadModal } from "@/utils/preload.js";
import UiButton from "@/components/ui/UiButton.vue";
import UiIcon from "@/components/ui/UiIcon.vue";
import UiSelect from "@/components/ui/UiSelect.vue";
import SettingsSyncSection from "./settings/SettingsSyncSection.vue";
import SettingsBackendsSection from "./settings/SettingsBackendsSection.vue";
import SettingsAppearanceSection from "./settings/SettingsAppearanceSection.vue";
import SettingsTemplatesSection from "./settings/SettingsTemplatesSection.vue";
import SettingsAboutSection from "./settings/SettingsAboutSection.vue";

const clientOptions = Object.entries(UI_CLIENTS).map(([id, c]) => [id, c.name]);

const store = useSubGraft();
const { t, locale } = useI18n();

const backendOptions = computed(() =>
  store.prefs.value.backends.map((b) => [b.url, backendDisplayName(b, locale.value)]),
);

function setPreference(key, val) {
  if (
    key === "defaultBackend" &&
    store.state.project.backend === store.prefs.value.defaultBackend
  ) {
    store.state.project.backend = val;
  }
  if (
    key === "defaultClient" &&
    uiClientId(store.state.project.client) === store.prefs.value.defaultClient
  ) {
    store.switchUiClient(val, { deferSave: true });
  }
  store.prefs.value[key] = val;
  store.savePrefs();
}

async function importBackup() {
  try {
    const raw = await readUpload(".json,.txt,.b64");
    if (raw === null) return;
    store.importBackupText(raw);
  } catch (err) {
    store.toast(err.message);
  }
}

function prefetchModalKind(kind) {
  void preloadModal(kind).catch(() => {});
}
</script>

<template>
  <div class="mx-auto grid max-w-[820px] gap-4">
    <SettingsSyncSection :backend-options="backendOptions" />

    <!-- Default preferences -->
    <section class="subgraft-panel p-5">
      <div class="mb-4 flex items-center gap-2">
        <UiIcon name="settings" :size="16" class="text-muted" />
        <h2 class="text-md font-semibold text-ink-strong">{{ t("默认选项", "Defaults") }}</h2>
      </div>
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div class="flex flex-col gap-1.5">
          <span class="text-sm font-medium text-ink">{{ t("默认客户端", "Default Client") }}</span>
          <UiSelect
            :model-value="store.prefs.value.defaultClient"
            :options="clientOptions"
            client-picker
            :aria-label="t('默认客户端', 'Default client')"
            @update:model-value="setPreference('defaultClient', $event)"
          />
        </div>
        <div class="flex flex-col gap-1.5">
          <span class="text-sm font-medium text-ink">{{ t("默认后端", "Default Backend") }}</span>
          <UiSelect
            v-if="backendOptions.length"
            :model-value="store.prefs.value.defaultBackend"
            :options="backendOptions"
            :aria-label="t('默认后端', 'Default backend')"
            @update:model-value="setPreference('defaultBackend', $event)"
          />
          <div
            v-else
            class="flex min-h-9 items-center justify-between gap-2 rounded-md border border-line-control/75 bg-input px-3 py-1 text-sm text-muted"
          >
            <span class="truncate">{{ t("未配置后端", "No Backend Configured") }}</span>
            <UiButton
              variant="soft-primary"
              size="sm"
              @pointerenter="prefetchModalKind('backend')"
              @focusin="prefetchModalKind('backend')"
              @click="store.openModal('backend', t('添加自定义后端', 'Add Custom Backend'), { index: -1 })"
            >
              {{ t("添加后端", "Add Backend") }}
            </UiButton>
          </div>
        </div>
      </div>
      <p class="mt-2.5 text-xs leading-relaxed text-muted">
        {{ t("可在工作区切换当前客户端和后端", "You can switch the active client and backend anytime in the workspace.") }}
      </p>
    </section>

    <SettingsBackendsSection />

    <SettingsAppearanceSection />

    <!-- Data backup -->
    <section class="subgraft-panel p-5">
      <div class="mb-4 flex items-center gap-2">
        <UiIcon name="shield" :size="16" class="text-muted" />
        <h2 class="text-md font-semibold text-ink-strong">{{ t("数据备份", "Data Backup") }}</h2>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <UiButton @click="store.exportOrdinaryBackup()">
          <UiIcon name="download" :size="15" />
          <span>{{ t("普通备份", "Standard Backup") }}</span>
        </UiButton>
        <UiButton
          variant="soft-primary"
          @pointerenter="prefetchModalKind('backup')"
          @focusin="prefetchModalKind('backup')"
          @click="store.openModal('backup', t('Base64 完整备份', 'Full Base64 Backup'), { initialTab: 'export' })"
        >
          <UiIcon name="copy" :size="15" />
          <span>{{ t("Base64 完整备份", "Full Base64 Backup") }}</span>
        </UiButton>
        <UiButton @click="importBackup">
          <UiIcon name="upload" :size="15" />
          <span>{{ t("导入文件", "Import File") }}</span>
        </UiButton>
      </div>
      <p class="mt-2.5 text-xs leading-relaxed text-muted">
        {{ t("普通备份排除订阅链接与凭据；Base64 完整备份为纯 JSON 编码，保留完整订阅链接、手动节点与客户端凭据（不含管理令牌）", "Standard backup excludes subscription URLs and credentials. Full Base64 backup encodes plain JSON including subscription URLs, manual nodes, and client credentials (excluding management tokens).") }}
      </p>
    </section>

    <SettingsTemplatesSection />

    <SettingsAboutSection />
  </div>
</template>
