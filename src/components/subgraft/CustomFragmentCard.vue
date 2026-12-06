<script setup>
import { computed } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import UiEntryCard from "@/components/ui/UiEntryCard.vue";
import UiSwitch from "@/components/ui/UiSwitch.vue";
import UiButton from "@/components/ui/UiButton.vue";
import UiIcon from "@/components/ui/UiIcon.vue";
import UiField from "@/components/ui/UiField.vue";
import CodeEditor from "@/components/subgraft/CodeEditor.vue";

const props = defineProps({
  kind: { type: String, required: true },
  item: { type: Object, required: true },
  index: { type: Number, required: true },
  name: { type: String, required: true },
  typeBadge: { type: String, required: true },
  preview: { type: String, default: "" },
  targetBadge: { type: String, default: "" },
  enabled: { type: Boolean, default: true },
  sortZone: { type: String, required: true },
  format: { type: String, required: true },
  scope: { type: String, default: "fragment" },
  section: { type: String, required: true },
  typingPrefix: { type: String, required: true },
  switchLabel: { type: String, default: "" },
  deleteLabel: { type: String, default: "" },
  showCodeLabel: { type: Boolean, default: true },
});

const emit = defineEmits(["toggle", "delete"]);

const store = useSubGraft();
const { t } = useI18n();
const resolvedSwitchLabel = computed(() => props.switchLabel || t("启用条目", "Enable entry"));
const resolvedDeleteLabel = computed(() => props.deleteLabel || t("删除条目", "Delete entry"));
</script>

<template>
  <UiEntryCard
    :kind="kind"
    :item-id="item.id ?? index"
    :name="name"
    :type-badge="typeBadge"
    :preview="preview"
    :target-badge="targetBadge"
    :disabled="!enabled"
    :sort-zone="sortZone"
    :sort-index="index"
  >
    <template #controls>
      <UiSwitch
        :model-value="enabled"
        :label="resolvedSwitchLabel"
        @update:model-value="emit('toggle', $event)"
      />
      <UiButton
        variant="danger"
        size="xs"
        icon-only
        :title="t('删除', 'Delete')"
        :aria-label="resolvedDeleteLabel"
        @click="emit('delete')"
      >
        <UiIcon name="trash" :size="14" />
      </UiButton>
    </template>

    <UiField
      :label="t('条目名称（选填）', 'Name (optional)')"
      :model-value="item.name"
      @update:model-value="item.name = $event"
      @typing="store.saveTyping(`${typingPrefix}-n:${item.id}`, { markCustom: true })"
      @commit="store.endEditGroup()"
    />
    <div class="space-y-1.5">
      <span v-if="showCodeLabel" class="block text-sm font-medium text-ink">{{ t("配置片段", "Config Snippet") }}</span>
      <CodeEditor
        :model-value="item.values"
        :format="format"
        :scope="scope"
        :section="section"
        :rows="4"
        @update:model-value="item.values = $event"
        @typing="store.saveTyping(`${typingPrefix}-v:${item.id}`, { markCustom: true })"
      />
    </div>
  </UiEntryCard>
</template>
