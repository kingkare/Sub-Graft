<script setup>
import { computed } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import { CLIENTS, isEntryEnabled } from "@/shared/model.js";
import { fragmentDisplayName } from "@/utils/format-label.js";
import { getCodeEditorComponent } from "@/utils/preload.js";
import UiEntryCard from "@/components/ui/UiEntryCard.vue";
import UiEntryList from "@/components/ui/UiEntryList.vue";
import UiSwitch from "@/components/ui/UiSwitch.vue";
import UiButton from "@/components/ui/UiButton.vue";
import UiIcon from "@/components/ui/UiIcon.vue";
import UiField from "@/components/ui/UiField.vue";

const CodeEditor = getCodeEditorComponent();

const props = defineProps({
  sectionKey: { type: String, required: true },
  title: { type: String, required: true },
  filterFn: { type: Function, default: () => true },
});

const store = useSubGraft();
const { t, locale, isEn } = useI18n();

const format = computed(() => CLIENTS[store.state.project.client].ext);

const entries = computed(() => {
  const all = store.cfg.value.nativeExtensionEntries?.[props.sectionKey] || [];
  return all
    .map((item, originalIndex) => ({ item, originalIndex }))
    .filter(({ item }) => props.filterFn(item));
});
</script>

<template>
  <UiEntryList
    :aria-label="isEn ? `${title} custom config` : `${title} 自定义配置`"
    class="space-y-2"
  >
    <UiEntryCard
      v-for="{ item, originalIndex } in entries"
      :key="item.id"
      :kind="`extensions:${sectionKey}`"
      :item-id="item.id"
      :name="fragmentDisplayName(item, locale)"
      :disabled="!isEntryEnabled(store.cfg.value, `extensions:${sectionKey}`, item, originalIndex)"
      :sort-zone="`extensions:${sectionKey}`"
      :sort-index="originalIndex"
    >
      <template #controls>
        <UiSwitch
          :model-value="isEntryEnabled(store.cfg.value, `extensions:${sectionKey}`, item, originalIndex)"
          :label="t('启用条目', 'Enable entry')"
          @update:model-value="
            store.toggleEntryEnabled(`extensions:${sectionKey}`, item, originalIndex, $event)
          "
        />
        <UiButton
          variant="danger"
          size="xs"
          icon-only
          :title="t('删除', 'Delete')"
          :aria-label="t('删除自定义片段', 'Delete custom snippet')"
          @click="store.deleteNativeExtension(sectionKey, item.id)"
        >
          <UiIcon name="trash" :size="14" />
        </UiButton>
      </template>

      <UiField
        :label="t('条目名称（选填）', 'Name (optional)')"
        :model-value="item.name"
        @update:model-value="item.name = $event"
        @typing="store.saveTyping(`ext-name:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <div class="space-y-1.5">
        <span class="block text-sm font-medium text-ink">{{ t("配置片段", "Config Snippet") }}</span>
        <CodeEditor
          :model-value="item.values"
          :format="format"
          scope="fragment"
          :section="sectionKey"
          :rows="4"
          @update:model-value="item.values = $event"
          @typing="store.saveTyping(`ext-val:${item.id}`, { markCustom: true })"
        />
      </div>
    </UiEntryCard>
  </UiEntryList>
</template>
