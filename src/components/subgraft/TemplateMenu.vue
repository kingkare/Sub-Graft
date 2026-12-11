<script setup>
import { computed } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import { selectedTemplate } from "@/shared/model.js";
import { groupedTemplates } from "@/utils/presets.js";
import { preloadAppRoute, preloadModal } from "@/utils/preload.js";
import UiIcon from "@/components/ui/UiIcon.vue";

const props = defineProps({
  close: { type: Function, required: true },
});

const store = useSubGraft();
const { t, locale } = useI18n();

const currentTpl = computed(() => selectedTemplate(store.state.project, locale.value));

const builtInGroups = computed(() =>
  groupedTemplates(store.state.project.client, locale.value),
);

const customTemplates = computed(() =>
  store.state.project.customTemplates.filter(
    (t) => t.client === store.state.project.client,
  ),
);

function prefetchTemplate(id) {
  void store.prefetchPreset(store.state.project.client, id);
}

function prefetchModal(kind) {
  void preloadModal(kind).catch(() => {});
}

function prefetchSettings() {
  void preloadAppRoute("settings").catch(() => {});
}

async function onChooseTemplate(id) {
  props.close();
  try {
    await store.chooseTemplate(id);
  } catch (err) {
    store.toast(err.message);
  }
}
</script>

<template>
  <template v-for="(grp, gIdx) in builtInGroups" :key="grp.key">
    <div :class="['subgraft-menu-heading', gIdx > 0 ? 'mt-1' : '']">{{ grp.label }}</div>
    <button
      v-for="tpl in grp.items"
      :key="tpl.id"
      type="button"
      role="menuitemradio"
      :aria-checked="store.cfg.value.templateId === tpl.id"
      :class="[
        'subgraft-menu-item',
        store.cfg.value.templateId === tpl.id
          ? 'bg-hover font-semibold text-ink-strong'
          : '',
      ]"
      @pointerenter="prefetchTemplate(tpl.id)"
      @focusin="prefetchTemplate(tpl.id)"
      @click="onChooseTemplate(tpl.id)"
    >
      <span class="truncate">{{ tpl.name }}</span>
      <UiIcon
        v-if="store.cfg.value.templateId === tpl.id"
        name="check"
        :size="14"
        class="shrink-0 text-accent"
      />
    </button>
  </template>

  <template v-if="customTemplates.length">
    <div class="subgraft-menu-heading mt-1">{{ t("我的模板", "My Templates") }}</div>
    <button
      v-for="tpl in customTemplates"
      :key="tpl.id"
      type="button"
      role="menuitemradio"
      :aria-checked="store.cfg.value.templateId === tpl.id"
      :class="[
        'subgraft-menu-item',
        store.cfg.value.templateId === tpl.id
          ? 'bg-hover font-semibold text-ink-strong'
          : '',
      ]"
      @click="onChooseTemplate(tpl.id)"
    >
      <span class="truncate">{{ tpl.name }}</span>
      <UiIcon
        v-if="store.cfg.value.templateId === tpl.id"
        name="check"
        :size="14"
        class="shrink-0 text-accent"
      />
    </button>
  </template>

  <slot name="actions" :close="close" :current-tpl="currentTpl">
  <div class="mt-1.5 space-y-0.5 pt-1">
    <button
      type="button"
      role="menuitem"
      class="subgraft-menu-item justify-start"
      @pointerenter="prefetchModal('save-template')"
      @focusin="prefetchModal('save-template')"
      @click="close(); store.openModal('save-template', t('保存为自定义模板', 'Save as Custom Template'))"
    >
      <UiIcon name="save" :size="14" class="text-muted" />
      <span>{{ t("保存为新模板", "Save as New Template") }}</span>
    </button>
    <button
      v-if="currentTpl"
      type="button"
      role="menuitem"
      class="subgraft-menu-item justify-start"
      @pointerenter="prefetchModal('reset-template')"
      @focusin="prefetchModal('reset-template')"
      @click="close(); store.openModal('reset-template', t('恢复模板默认值', 'Reset Template to Defaults'))"
    >
      <UiIcon name="refresh" :size="14" class="text-muted" />
      <span>{{ t("恢复当前模板默认", "Reset Current Template") }}</span>
    </button>
    <button
      type="button"
      role="menuitem"
      class="subgraft-menu-item justify-start"
      @click="close(); store.newBlankTemplate()"
    >
      <UiIcon name="plus" :size="14" class="text-muted" />
      <span>{{ t("新建空白配置", "New Blank Config") }}</span>
    </button>
    <button
      type="button"
      role="menuitem"
      class="subgraft-menu-item justify-start"
      @pointerenter="prefetchSettings"
      @focusin="prefetchSettings"
      @click="close(); store.navigate('settings')"
    >
      <UiIcon name="settings" :size="14" class="text-muted" />
      <span>{{ t("管理全部模板", "Manage All Templates") }}</span>
    </button>
  </div>
  </slot>
</template>
