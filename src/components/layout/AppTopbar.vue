<script setup>
import { computed } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import { UI_CLIENTS, selectedTemplate, templateDisplayName, uiClientId } from "@/shared/model.js";
import { preloadAppRoute, resolveUiClientTarget } from "@/utils/preload.js";
import UiIcon from "@/components/ui/UiIcon.vue";
import UiSelect from "@/components/ui/UiSelect.vue";
import UiDropdown from "@/components/ui/UiDropdown.vue";
import TemplateMenu from "@/components/subgraft/TemplateMenu.vue";

const store = useSubGraft();
const { t, locale, isEn, toggleLocale } = useI18n();

const tabs = computed(() => [
  ["convert", "link", t("订阅发布", "Publish")],
  ["config", "layers", t("配置页面", "Configure")],
  ["settings", "settings", t("设置", "Settings")],
]);

const clientOptions = computed(() =>
  Object.entries(UI_CLIENTS).map(([id, c]) => [id, c.name]),
);

const activeUiClient = computed(() => uiClientId(store.state.project.client));

const currentTpl = computed(() => selectedTemplate(store.state.project, locale.value));

const activeTemplateLabel = computed(() =>
  currentTpl.value?.name ||
  templateDisplayName(store.cfg.value.templateId, store.cfg.value.templateName, locale.value),
);

const indicatorClass = computed(() => {
  if (store.state.appView === "config") return "translate-x-[calc(100%+2px)]";
  if (store.state.appView === "settings") return "translate-x-[calc(200%+4px)]";
  return "translate-x-0";
});

function prefetchTab(id) {
  if (id === "config") {
    void preloadAppRoute("config", store.state.page, store.state.project.client).catch(() => {});
  } else if (id === "settings") {
    void preloadAppRoute("settings").catch(() => {});
  }
}

function prefetchClientIntent(uiId) {
  const target = resolveUiClientTarget(uiId, store.state.lastSingboxVariant);
  if (!target || target === store.state.project.client) return;
  void preloadAppRoute("config", store.state.page, target).catch(() => {});
  void store.prefetchPreset(target, "simple", { onlyIfUnhydrated: true });
}
</script>

<template>
  <header
    class="relative z-20 flex h-11 flex-none items-center justify-center px-1 max-md:contents"
  >
    <!-- Mobile floating top-left pills (config view): Client switcher + Template switcher -->
    <Transition name="subgraft-fade">
      <div
        v-if="store.state.appView === 'config'"
        data-mobile-chrome="top"
        class="subgraft-mobile-top-left flex min-w-0 items-center gap-1.5 md:hidden"
      >
        <div
          class="subgraft-client-pill flex h-[42px] min-w-0 max-w-[144px] items-center rounded-full border border-glass-border bg-glass shadow-capsule backdrop-blur-xl"
        >
          <UiSelect
            :model-value="activeUiClient"
            :options="clientOptions"
            client-picker
            bare
            size="sm"
            :aria-label="t('切换客户端', 'Switch client')"
            @option-intent="prefetchClientIntent($event)"
            @update:model-value="store.switchUiClient($event)"
          />
        </div>

        <div class="min-w-0 flex-1">
          <UiDropdown align="left" :min-width="205">
            <template #trigger="{ toggle, open }">
              <button
                type="button"
                :aria-expanded="open"
                :aria-label="t(`当前模板：${activeTemplateLabel}`, `Current template: ${activeTemplateLabel}`)"
                :class="[
                  'flex h-[42px] max-w-full items-center gap-1 rounded-full border border-glass-border bg-glass px-3.5 text-xs font-medium shadow-capsule backdrop-blur-xl transition-colors duration-150 ease-subgraft',
                  open
                    ? 'border-accent text-accent'
                    : 'text-ink-strong hover:bg-hover/70',
                ]"
                @click="toggle"
              >
                <span class="min-w-0 truncate">{{ activeTemplateLabel }}</span>
                <UiIcon name="chevronsUpDown" :size="13" class="shrink-0 text-muted" />
              </button>
            </template>
            <template #menu="{ close }">
              <TemplateMenu :close="close" />
            </template>
          </UiDropdown>
        </div>
      </div>
    </Transition>

    <!-- Desktop centered capsule group / Mobile floating bottom dock + top-right pill -->
    <div class="relative flex items-center justify-center max-md:contents">
      <nav
        :aria-label="t('主导航', 'Main navigation')"
        data-mobile-chrome="bottom"
        class="subgraft-mobile-dock relative isolate grid w-[min(352px,100%)] max-w-full grid-cols-3 gap-0.5 rounded-full border border-glass-border bg-glass p-1 shadow-capsule backdrop-blur-xl"
      >
        <span
          aria-hidden="true"
          :class="[
            'pointer-events-none absolute top-1 bottom-1 left-1 -z-10 w-[calc((100%-12px)/3)] rounded-full bg-glass-pill shadow-segment-thumb ring-1 ring-slate-900/[0.06] transition-transform duration-300 ease-subgraft dark:ring-white/15',
            indicatorClass,
          ]"
        />

        <button
          v-for="[id, ico, label] in tabs"
          :key="id"
          type="button"
          :aria-pressed="store.state.appView === id"
          :class="[
            'subgraft-desktop-control relative inline-flex items-center justify-center gap-1.5 rounded-full border-0 bg-transparent px-3 text-center text-sm whitespace-nowrap transition-colors duration-150 ease-subgraft max-md:min-h-10 max-md:flex-col max-md:gap-0.5 max-md:px-1 max-md:py-1 max-md:text-2xs max-md:leading-none',
            store.state.appView === id
              ? 'font-semibold text-accent-ink'
              : 'font-medium text-ink/70 hover:text-ink-strong dark:text-muted dark:hover:text-white',
          ]"
          @pointerenter="prefetchTab(id)"
          @focusin="prefetchTab(id)"
          @pointerdown="prefetchTab(id)"
          @click="store.navigate(id)"
        >
          <UiIcon :name="ico" :size="15" />
          <span>{{ label }}</span>
        </button>
      </nav>

      <!-- Floating Language + GitHub pill adjacent to tab bar (top-right floating on mobile) -->
      <div
        role="group"
        :aria-label="t('语言与项目链接', 'Language and project links')"
        data-mobile-chrome="top"
        class="subgraft-mobile-top-right inline-flex items-center gap-0.5 rounded-full border border-glass-border bg-glass shadow-capsule backdrop-blur-xl md:absolute md:top-1/2 md:left-[calc(100%+10px)] md:-translate-y-1/2 md:p-1"
      >
        <button
          type="button"
          :title="isEn ? '切换为中文' : 'Switch to English'"
          :aria-label="isEn ? '切换为中文' : 'Switch to English'"
          class="subgraft-desktop-control inline-flex w-8 items-center justify-center rounded-full text-ink/75 transition-colors duration-150 ease-subgraft hover:bg-hover/80 hover:text-ink-strong active:scale-95 max-md:size-9"
          @click="toggleLocale()"
        >
          <UiIcon name="languages" :size="15" />
        </button>
        <a
          href="https://github.com/Fallensakura715/Sub-Graft"
          target="_blank"
          rel="noopener noreferrer"
          title="GitHub"
          aria-label="GitHub"
          class="subgraft-desktop-control inline-flex w-8 items-center justify-center rounded-full text-ink/75 transition-colors duration-150 ease-subgraft hover:bg-hover/80 hover:text-ink-strong active:scale-95 max-md:size-9"
        >
          <UiIcon name="github" :size="15" />
        </a>
      </div>
    </div>
  </header>
</template>
