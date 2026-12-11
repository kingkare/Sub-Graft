<script setup>
import { computed } from "vue";
import { useSubGraft } from "@/stores";
import { getConfigSubViewComponent } from "@/utils/preload.js";
import SectionHeader from "@/components/subgraft/SectionHeader.vue";
import NativeExtensionsPanel from "@/components/subgraft/NativeExtensionsPanel.vue";

const store = useSubGraft();
const activeDns = computed(() =>
  getConfigSubViewComponent("dns", store.state.project.client),
);
</script>

<template>
  <div class="space-y-4">
    <SectionHeader title="DNS" />

    <component :is="activeDns" v-if="activeDns" />

    <NativeExtensionsPanel section-key="dns" title="DNS" />
  </div>
</template>
