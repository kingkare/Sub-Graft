<script setup>
import { computed } from "vue";
import { useSubGraft } from "@/stores";
import { getConfigSubViewComponent } from "@/utils/preload.js";

const store = useSubGraft();
const activeGroups = computed(() =>
  getConfigSubViewComponent("groups", store.state.project.client),
);
</script>

<template>
  <component :is="activeGroups" v-if="activeGroups" />
</template>
