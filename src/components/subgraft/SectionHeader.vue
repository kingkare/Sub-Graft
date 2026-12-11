<script setup>
import { computed } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import { sectionName } from "@/utils/nav.js";
import { CLIENTS, isSingboxClient } from "@/shared/model.js";
import { preloadAppRoute, preloadHeavyEditorModules, preloadModal } from "@/utils/preload.js";
import UiButton from "@/components/ui/UiButton.vue";
import UiIcon from "@/components/ui/UiIcon.vue";
import UiSegmented from "@/components/ui/UiSegmented.vue";

const props = defineProps({
  title: { type: String, default: "" },
});

const store = useSubGraft();
const { t, locale } = useI18n();

const PREVIEW_SECTIONS = new Set([
  "rules",
  "dns",
  "groups",
  "inbounds",
  "panel",
  "mitm",
  "general",
]);

const showSectionPreview = computed(() =>
  PREVIEW_SECTIONS.has(store.state.page),
);

const headingTitle = computed(() =>
  showSectionPreview.value || store.state.page === "preview"
    ? sectionName(store.state.page, store.state.project.client, locale.value)
    : props.title,
);

const hasOverride = computed(() =>
  Boolean(store.cfg.value.sectionOverrides?.[store.state.page]),
);

const isSingbox = computed(() => isSingboxClient(store.state.project.client));
const singboxVariantOptions = computed(() => [
  ["singbox", t("原版", "Core")],
  ["singbox-lx", "LX"],
]);

function prefetchSectionPreview() {
  void preloadModal("section-preview").catch(() => {});
  void preloadHeavyEditorModules();
}

function prefetchAltSingbox() {
  const alt = store.state.project.client === "singbox-lx" ? "singbox" : "singbox-lx";
  void preloadAppRoute("config", store.state.page, alt).catch(() => {});
  void store.prefetchPreset(alt, "simple", { onlyIfUnhydrated: true });
}

async function openSectionPreview() {
  const sec = store.state.page;
  const result = await store.generateSectionPreview(sec);
  if (result) {
    const clientName = CLIENTS[store.state.project.client].name;
    store.openModal(
      "section-preview",
      `${clientName} · ${sectionName(sec, store.state.project.client, locale.value)}`,
    );
  }
}
</script>

<template>
  <header class="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
    <h1 class="text-xl font-semibold tracking-tight text-ink-strong">
      {{ headingTitle }}
    </h1>
    <div class="ml-auto flex flex-wrap items-center gap-2">
      <UiSegmented
        v-if="isSingbox"
        compact
        class="md:hidden"
        :model-value="store.state.project.client"
        :options="singboxVariantOptions"
        :label="t('sing-box 内核版本', 'sing-box variant')"
        @pointerenter="prefetchAltSingbox"
        @focusin="prefetchAltSingbox"
        @update:model-value="store.switchClient($event)"
      />
      <slot name="actions" />
      <UiButton
        v-if="showSectionPreview"
        variant="default"
        size="sm"
        @pointerenter="prefetchSectionPreview"
        @focusin="prefetchSectionPreview"
        @pointerdown="prefetchSectionPreview"
        @click="openSectionPreview"
      >
        <UiIcon name="fileCode" :size="14" class="text-muted" />
        <span>{{ t("查看本部分配置", "View Section Config") }}</span>
        <span
          v-if="hasOverride"
          :title="t('包含额外自定义字段', 'Contains custom fields')"
          class="size-1.5 flex-none rounded-full bg-accent"
        />
      </UiButton>
    </div>
  </header>
</template>
