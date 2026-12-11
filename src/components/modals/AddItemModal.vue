<script setup>
import { computed, ref } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import {
  CLIENTS,
  clashListenerTypes,
  isSingboxClient,
  ruleTypeLabel,
  ruleTypesFor,
  singboxInboundTypes,
  xrayExtraInboundTypes,
} from "@/shared/model.js";
import { readUpload } from "@/utils/backup.js";
import UiModal from "@/components/ui/UiModal.vue";
import UiSelect from "@/components/ui/UiSelect.vue";
import UiButton from "@/components/ui/UiButton.vue";

const props = defineProps({
  target: { type: String, required: true }, // rule | singbox-inbound | clash-listener | xray-inbound
  index: { type: Number, default: 0 },
});

const store = useSubGraft();
const { t, locale } = useI18n();

const meta = computed(() => {
  const loc = locale.value;
  if (props.target === "rule") {
    const client = store.state.project.client;
    const ruleOptions =
      isSingboxClient(client)
        ? [...ruleTypesFor(client, loc), ["all", ruleTypeLabel("all", client, loc)]]
        : ruleTypesFor(client, loc);
    return {
      title: t("添加分流规则", "Add Routing Rule"),
      fieldLabel: t("规则类型", "Rule Type"),
      submitLabel: t("添加规则", "Add Rule"),
      defaultVal: "domain_suffix",
      options: [
        ...ruleOptions,
        ["custom", t("自定义配置片段", "Custom Config Snippet")],
        ["import", t("导入片段…", "Import Snippet…")],
      ],
    };
  }
  if (props.target === "singbox-inbound") {
    const client = store.state.project.client;
    return {
      title: t("添加 sing-box 入站", "Add sing-box Inbound"),
      fieldLabel: t("入站类型", "Inbound Type"),
      submitLabel: t("添加入站", "Add Inbound"),
      defaultVal: "mixed",
      options: [
        ...singboxInboundTypes(loc, client),
        ["custom", t("自定义 JSON 入站", "Custom JSON Inbound")],
        ["import", t("导入片段…", "Import Snippet…")],
      ],
    };
  }
  if (props.target === "clash-listener") {
    return {
      title: t("添加 Clash 监听入站", "Add Clash Listener"),
      fieldLabel: t("监听类型", "Listener Type"),
      submitLabel: t("添加监听", "Add Listener"),
      defaultVal: "mixed",
      options: [
        ...clashListenerTypes(loc),
        ["custom", t("自定义 YAML 监听", "Custom YAML Listener")],
        ["import", t("导入片段…", "Import Snippet…")],
      ],
    };
  }
  return {
    title: t("添加 Xray 入站", "Add Xray Inbound"),
    fieldLabel: t("入站类型", "Inbound Type"),
    submitLabel: t("添加入站", "Add Inbound"),
    defaultVal: "vless",
    options: [
      ...xrayExtraInboundTypes(loc),
      ["custom", t("自定义 JSON 入站", "Custom JSON Inbound")],
      ["import", t("导入片段…", "Import Snippet…")],
    ],
  };
});

const selected = ref(meta.value.defaultVal);

async function submit() {
  const val = selected.value;
  if (props.target === "rule") {
    if (val === "import") {
      const ext = CLIENTS[store.state.project.client].ext;
      const text = await readUpload(ext === "yaml" ? ".yaml,.yml,.txt" : `.${ext},.txt`);
      if (text === null) return;
      store.closeModal();
      store.addRuleAt(props.index, "custom", text);
      return;
    }
    store.closeModal();
    store.addRuleAt(props.index, val);
    return;
  }

  const listKey =
    props.target === "singbox-inbound"
      ? "inbounds"
      : props.target === "clash-listener"
        ? "listeners"
        : "extraInbounds";

  if (val === "import") {
    const accept = props.target === "clash-listener" ? ".yaml,.yml,.txt" : ".json,.txt";
    const text = await readUpload(accept);
    if (text === null) return;
    store.closeModal();
    store.addInboundItem(listKey, "custom", props.index, text);
    return;
  }
  store.closeModal();
  store.addInboundItem(listKey, val, props.index);
}
</script>

<template>
  <UiModal open :title="meta.title" @close="store.closeModal()" @submit="submit">
    <div class="flex flex-col gap-1.5">
      <span class="text-xs font-medium text-muted">{{ meta.fieldLabel }}</span>
      <UiSelect v-model="selected" :options="meta.options" :aria-label="meta.fieldLabel" />
    </div>

    <template #footer>
      <UiButton @click="store.closeModal()">{{ t("取消", "Cancel") }}</UiButton>
      <UiButton variant="primary" @click="submit">{{ meta.submitLabel }}</UiButton>
    </template>
  </UiModal>
</template>
