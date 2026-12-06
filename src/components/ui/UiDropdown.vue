<script setup>
import { ref } from "vue";
import { usePopover } from "@/composables/use-popover.js";
import UiScrollbar from "./UiScrollbar.vue";

const props = defineProps({
  align: { type: String, default: "left" }, // left | right
  minWidth: { type: Number, default: 180 },
  direction: { type: String, default: "auto" }, // auto | up | down
});

const wrapRef = ref(null);
const scrollRef = ref(null);
const { open, visible, placement, menuRef, menuStyle, toggle, close } =
  usePopover({
    anchorRef: wrapRef,
    minWidth: () => props.minWidth,
    widthKey: "minWidth",
    align: () => props.align,
    direction: () => props.direction,
    flipThreshold: 220,
    minHeight: 140,
    restoreFocusOnEscape: true,
  });

defineExpose({ open: visible, toggle, close });
</script>

<template>
  <div ref="wrapRef" class="inline-flex max-w-full">
    <slot name="trigger" :open="open && visible" :toggle="toggle" :close="close" />
    <div
      v-if="open"
      ref="menuRef"
      popover="manual"
      :data-open="visible ? 'true' : 'false'"
      :data-placement="placement"
      :style="menuStyle"
      class="subgraft-popover flex max-w-[min(320px,calc(100vw-16px))] flex-col overflow-hidden rounded-xl border border-line bg-popover text-ink shadow-popover"
    >
      <div
        ref="scrollRef"
        role="menu"
        class="min-h-0 flex-auto max-h-[calc(var(--subgraft-popover-max-h,360px)-2px)] overflow-y-auto overscroll-contain p-1.5"
      >
        <slot name="menu" :close="close" />
      </div>
      <UiScrollbar :target="scrollRef" :inset="4" />
    </div>
  </div>
</template>
