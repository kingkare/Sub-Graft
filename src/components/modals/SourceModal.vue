<script setup>
import { computed, onBeforeUnmount, ref, useId, watch } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import UiModal from "@/components/ui/UiModal.vue";
import UiButton from "@/components/ui/UiButton.vue";

const props = defineProps({
  sourceId: String,
  insertAt: Number,
});

const store = useSubGraft();
const { t } = useI18n();
const sourceIndex = computed(() => store.state.project.subscriptions.findIndex(({ id }) => id === props.sourceId));
const existing = computed(() => store.state.project.subscriptions[sourceIndex.value]);
const saved = computed(() => ({
  name: existing.value?.name || "",
  url: existing.value?.url || "",
}));

function editableField(key) {
  const draft = ref();
  return computed({
    get: () => draft.value ?? saved.value[key],
    set: (value) => { draft.value = value === saved.value[key] ? undefined : value; },
  });
}

const name = editableField("name");
const url = editableField("url");
const nameId = useId();
const urlId = useId();
watch(
  () => name.value !== saved.value.name || url.value !== saved.value.url,
  (dirty) => { store.state.editorDirty = dirty; },
  { flush: "sync" },
);
onBeforeUnmount(() => { store.state.editorDirty = false; });

function submit() {
  try {
    if (props.sourceId && sourceIndex.value < 0) throw Error(t("此订阅已删除", "This subscription has been deleted"));
    const prevUrl = existing.value?.url || "";
    const nextUrl = String(url.value || "").trim();
    store.saveSource(sourceIndex.value, {
      name: name.value,
      url: nextUrl,
      insertAt: props.insertAt,
    });
    store.state.editorDirty = false;
    if (nextUrl && nextUrl !== prevUrl) {
      void store.ensureSubscriptionNodes({ force: false, silent: true });
    }
  } catch (err) {
    store.toast(err.message);
  }
}
</script>

<template>
  <UiModal
    open
    :title="sourceId ? t('编辑订阅链接', 'Edit Subscription') : t('添加订阅', 'Add Subscription')"
    @close="store.closeModal()"
    @submit="submit"
  >
    <label :for="nameId" class="flex flex-col gap-1.5">
      <span class="text-sm font-medium text-ink">{{ t("订阅名称", "Subscription Name") }}</span>
      <input
        :id="nameId"
        :name="nameId"
        v-model="name"
        type="text"
        maxlength="80"
        :placeholder="t('例如：我的日常订阅', 'e.g. Daily Subscription')"
        class="subgraft-input"
      />
    </label>
    <label :for="urlId" class="flex flex-col gap-1.5">
      <span class="text-sm font-medium text-ink">{{ t("订阅链接", "Subscription URL") }}</span>
      <input
        :id="urlId"
        :name="urlId"
        v-model="url"
        type="url"
        autocomplete="off"
        placeholder="https://example.com/subscribe?token=…"
        class="subgraft-input"
      />
      <span v-if="sourceId && !url && store.syncing.value" role="status" class="text-xs text-muted">
        {{ t("正在同步已保存的订阅链接", "Syncing saved subscription link…") }}
      </span>
    </label>
    <template #footer>
      <UiButton @click="store.closeModal()">{{ t("取消", "Cancel") }}</UiButton>
      <UiButton variant="primary" @click="submit">
        {{ sourceId ? t("保存修改", "Save Changes") : t("添加订阅", "Add Subscription") }}
      </UiButton>
    </template>
  </UiModal>
</template>
