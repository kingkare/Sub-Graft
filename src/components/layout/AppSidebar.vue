<script setup>
import { computed, onMounted, ref, watch } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import { useSlidingIndicator } from "@/composables/use-sliding-indicator.js";
import {
  UI_CLIENTS,
  isSingboxClient,
  selectedTemplate,
  templateDisplayName,
  uiClientId,
} from "@/shared/model.js";
import { preloadAppRoute, preloadModal, resolveUiClientTarget } from "@/utils/preload.js";
import UiIcon from "@/components/ui/UiIcon.vue";
import UiSelect from "@/components/ui/UiSelect.vue";
import UiSegmented from "@/components/ui/UiSegmented.vue";
import UiDropdown from "@/components/ui/UiDropdown.vue";
import UiScrollbar from "@/components/ui/UiScrollbar.vue";
import TemplateMenu from "@/components/subgraft/TemplateMenu.vue";

const store = useSubGraft();
const { t, locale } = useI18n();
const sidebarScrollRef = ref(null);
const navRef = ref(null);
const itemRefs = new Map();

function setItemRef(id, el) {
  if (el) itemRefs.set(id, el);
  else itemRefs.delete(id);
}

const indicator = useSlidingIndicator(
  navRef,
  () => itemRefs.get(store.state.page) || null,
  () => [store.state.page, store.state.project.client, store.navList.value.length, locale.value],
);

const clientOptions = computed(() =>
  Object.entries(UI_CLIENTS).map(([id, c]) => [id, c.name]),
);

const activeUiClient = computed(() => uiClientId(store.state.project.client));
const isSingbox = computed(() => isSingboxClient(store.state.project.client));
const singboxVariantOptions = computed(() => [
  ["singbox", t("原版", "Core")],
  ["singbox-lx", "LX"],
]);

const groupCount = computed(() =>
  store.state.project.client === "xray"
    ? store.cfg.value.nodes?.length || 0
    : store.cfg.value.groups.length,
);

const currentTpl = computed(() => selectedTemplate(store.state.project, locale.value));

const activeTemplateLabel = computed(() =>
  currentTpl.value?.name ||
  templateDisplayName(store.cfg.value.templateId, store.cfg.value.templateName, locale.value),
);

function navCount(id) {
  if (id === "rules") return store.cfg.value.rules.length;
  if (id === "groups") return groupCount.value;
  return null;
}

function prefetchPage(id) {
  void preloadAppRoute("config", id, store.state.project.client).catch(() => {});
}

function prefetchClientIntent(uiId) {
  const target = resolveUiClientTarget(uiId, store.state.lastSingboxVariant);
  if (!target || target === store.state.project.client) return;
  void preloadAppRoute("config", store.state.page, target).catch(() => {});
  void store.prefetchPreset(target, "simple", { onlyIfUnhydrated: true });
}

function prefetchAltSingbox() {
  const alt = store.state.project.client === "singbox-lx" ? "singbox" : "singbox-lx";
  void preloadAppRoute("config", store.state.page, alt).catch(() => {});
  void store.prefetchPreset(alt, "simple", { onlyIfUnhydrated: true });
}

function prefetchTemplateModals() {
  void preloadModal("save-template").catch(() => {});
}

function ensureActiveVisible() {
  const nav = navRef.value;
  const el = itemRefs.get(store.state.page);
  if (!nav || !el || !matchMedia("(width < 48rem)").matches) return;
  const start = el.offsetLeft;
  const end = start + el.offsetWidth;
  if (start < nav.scrollLeft) nav.scrollLeft = start;
  else if (end > nav.scrollLeft + nav.clientWidth) nav.scrollLeft = end - nav.clientWidth;
}

watch(
  () => [store.state.page, store.state.project.client, store.navList.value.length, locale.value],
  ensureActiveVisible,
  { flush: "post" },
);

onMounted(ensureActiveVisible);
</script>

<template>
  <!-- Desktop: left vertical sidebar. Mobile: compact top section strip below floating pills. -->
  <aside
    data-mobile-chrome="top"
    class="subgraft-mobile-sidebar relative flex w-full shrink-0 flex-col border-b border-line/80 bg-sidebar md:z-10 md:w-50 md:overflow-hidden md:border-r md:border-b-0 md:shadow-sidebar max-[1050px]:md:w-46"
  >
    <div
      ref="sidebarScrollRef"
      class="flex min-h-0 flex-1 flex-row items-center gap-1 px-2.5 py-2 md:flex-col md:items-stretch md:overflow-y-auto md:overscroll-contain md:px-3 md:pt-4 md:pb-3"
    >
    <!-- Workspace client switcher (desktop) -->
    <div class="mb-2 hidden min-w-0 flex-col gap-1.5 pb-1 md:flex">
      <UiSelect
        :model-value="activeUiClient"
        :options="clientOptions"
        client-picker
        bare
        :aria-label="t('切换客户端', 'Switch client')"
        @option-intent="prefetchClientIntent($event)"
        @update:model-value="store.switchUiClient($event)"
      />
      <UiSegmented
        v-if="isSingbox"
        compact
        class="w-full [&>button]:flex-1"
        :model-value="store.state.project.client"
        :options="singboxVariantOptions"
        :label="t('sing-box 内核版本', 'sing-box variant')"
        @pointerenter="prefetchAltSingbox"
        @focusin="prefetchAltSingbox"
        @update:model-value="store.switchClient($event)"
      />
    </div>

    <div class="relative min-w-0 flex-1 md:flex-none">
      <nav
        ref="navRef"
        :aria-label="t('配置栏目', 'Configuration sections')"
        class="relative isolate flex min-w-0 gap-1 overflow-x-auto md:grid md:gap-0.5 md:overflow-visible"
      >
        <span
          aria-hidden="true"
          :style="indicator.style.value"
          :class="[
            'pointer-events-none absolute top-0 left-0 -z-10 hidden rounded-md bg-accent-soft md:block',
            indicator.visible.value ? 'opacity-100' : 'opacity-0',
            indicator.animate.value
              ? 'transition-[transform,width,height,opacity] duration-200 ease-subgraft'
              : '',
          ]"
        />

        <button
          v-for="[id, ico, label] in store.navList.value"
          :key="id"
          :ref="(el) => setItemRef(id, el)"
          type="button"
          :aria-current="store.state.page === id ? 'page' : undefined"
          :class="[
            'relative flex min-h-8 shrink-0 items-center justify-center gap-2 rounded-md border-0 bg-transparent px-2.5 py-1.5 text-sm whitespace-nowrap transition-colors duration-150 ease-subgraft max-md:px-2.5 max-md:text-center max-md:text-xs md:min-h-9 md:w-full md:justify-start',
            store.state.page === id
              ? 'font-semibold text-accent max-md:bg-accent-soft'
              : 'font-medium text-muted hover:bg-hover/70 hover:text-ink-strong max-md:text-ink',
          ]"
          @pointerenter="prefetchPage(id)"
          @focusin="prefetchPage(id)"
          @pointerdown="prefetchPage(id)"
          @click="store.navigate('config', id)"
        >
          <UiIcon :name="ico" :size="15" />
          <span class="max-md:shrink-0 md:truncate">{{ label }}</span>
          <span
            v-if="navCount(id) !== null"
            :class="[
              'ml-auto hidden text-xs tabular-nums md:inline',
              store.state.page === id ? 'text-accent' : 'text-muted',
            ]"
          >
            {{ navCount(id) }}
          </span>
        </button>
      </nav>
    </div>

    <!-- Bottom template switcher (desktop only; mobile uses AppTopbar header chip) -->
    <div class="mt-auto hidden flex-none border-t border-line-subtle pt-2.5 md:block">
      <UiDropdown direction="up" :min-width="205" class="w-full">
        <template #trigger="{ toggle, open }">
          <button
            type="button"
            :aria-expanded="open"
            :aria-label="t(`当前模板：${activeTemplateLabel}`, `Current template: ${activeTemplateLabel}`)"
            :title="t(`切换或管理模板：${activeTemplateLabel}`, `Switch or manage template: ${activeTemplateLabel}`)"
            :class="[
              'subgraft-desktop-control relative flex w-full items-center justify-between gap-2 rounded-md border-0 bg-transparent px-2.5 text-left text-sm transition-colors duration-150 ease-subgraft',
              open
                ? 'bg-accent-soft font-semibold text-accent'
                : 'font-medium text-muted hover:bg-hover/70 hover:text-ink-strong',
            ]"
            @pointerenter="prefetchTemplateModals"
            @focusin="prefetchTemplateModals"
            @click="toggle"
          >
            <span class="relative min-w-0 flex-1 overflow-hidden">
              <Transition name="subgraft-subtle-fade" mode="out-in">
                <span :key="activeTemplateLabel" class="block truncate">
                  {{ activeTemplateLabel }}
                </span>
              </Transition>
            </span>
            <UiIcon
              name="chevronsUpDown"
              :size="15"
              :class="[
                'flex-none transition-colors duration-150 ease-subgraft',
                open ? 'text-accent' : 'text-muted',
              ]"
            />
          </button>
        </template>

        <template #menu="{ close }">
          <TemplateMenu :close="close" />
        </template>
      </UiDropdown>
    </div>
    </div>
    <UiScrollbar :target="sidebarScrollRef" />
  </aside>
</template>
