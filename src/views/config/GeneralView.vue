<script setup>
import { computed } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import { getConfigSubViewComponent } from "@/utils/preload.js";
import SectionHeader from "@/components/subgraft/SectionHeader.vue";
import NativeExtensionsPanel from "@/components/subgraft/NativeExtensionsPanel.vue";

const store = useSubGraft();
const { t } = useI18n();
const activeGeneral = computed(() =>
  getConfigSubViewComponent("general", store.state.project.client),
);
</script>

<template>
  <div class="space-y-4">
    <SectionHeader :title="t('常规设置', 'General')" />

    <component :is="activeGeneral" v-if="activeGeneral" />

    <NativeExtensionsPanel section-key="general" :title="t('常规设置', 'General')" />
  </div>
</template>
