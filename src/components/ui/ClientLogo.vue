<script setup>
import { computed } from "vue";
import { uiClientId } from "@/shared/model.js";

const props = defineProps({
  client: { type: String, required: true },
  size: { type: String, default: "md" }, // sm (24px) | md (28px) | lg (32px)
});

const iconClient = computed(() => uiClientId(props.client));

const src = computed(
  () => `${import.meta.env.BASE_URL}client-icons/${iconClient.value}.webp`,
);

const sizeClass = computed(
  () =>
    ({
      sm: "size-6 rounded-sm",
      md: "size-7 rounded-sm",
      lg: "size-8 rounded-md",
    })[props.size] || "size-7 rounded-sm",
);

const imgSize = computed(() => {
  if (iconClient.value === "xray") return props.size === "sm" ? 20 : 22;
  return ({ sm: 24, md: 28, lg: 32 })[props.size] || 28;
});
</script>

<template>
  <span
    :class="[
      'inline-flex flex-none items-center justify-center overflow-hidden',
      sizeClass,
      iconClient === 'quantumultx' ? '' : 'dark:bg-white dark:p-0.5',
    ]"
    aria-hidden="true"
  >
    <img
      :src="src"
      alt=""
      :width="imgSize"
      :height="imgSize"
      decoding="async"
      :class="[
        'block max-h-full max-w-full object-contain',
        iconClient === 'xray' ? (size === 'sm' ? 'size-5' : 'size-5.5') : 'size-full',
      ]"
    />
  </span>
</template>
