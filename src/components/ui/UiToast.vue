<script setup>
import { nextTick, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "@/composables/use-i18n.js";
import UiIcon from "./UiIcon.vue";

const props = defineProps({
  visible: { type: Boolean, default: false },
  message: { type: String, default: "" },
  actions: { type: Array, default: () => [] },
  chromeHidden: { type: Boolean, default: false },
});
const emit = defineEmits(["dismiss"]);
const { t } = useI18n();

const toastRef = ref(null);
const rendered = ref(false);
const active = ref(false);
let hideTimer = null;
let frameId = 0;

watch(
  () => [props.visible, props.message],
  async ([isVisible, msg]) => {
    clearTimeout(hideTimer);
    cancelAnimationFrame(frameId);

    if (isVisible && msg) {
      rendered.value = true;
      await nextTick();
      if (!props.visible || !props.message) return;
      const el = toastRef.value;
      if (!el) return;
      try {
        if (el.matches(":popover-open")) el.hidePopover();
        el.showPopover();
      } catch {
        // Fallback when Popover API is unavailable
      }
      frameId = requestAnimationFrame(() => {
        if (!props.visible || !props.message) return;
        active.value = true;
      });
    } else if (rendered.value) {
      active.value = false;
      hideTimer = setTimeout(() => {
        const el = toastRef.value;
        try {
          if (el?.matches?.(":popover-open")) el.hidePopover();
        } catch {
          // Ignore
        }
        rendered.value = false;
      }, 190);
    }
  },
);

onBeforeUnmount(() => {
  clearTimeout(hideTimer);
  cancelAnimationFrame(frameId);
});
</script>

<template>
  <div
    v-if="rendered"
    ref="toastRef"
    popover="manual"
    role="status"
    aria-live="polite"
    :class="[
      'fixed inset-auto bottom-6 left-1/2 z-[10000] m-0 flex max-w-[90vw] -translate-x-1/2 items-center gap-1 rounded-xl border border-line bg-popover py-2 pr-2 pl-3.5 text-sm/5 font-medium text-ink-strong shadow-elevated transition-[opacity,transform,bottom] duration-200 ease-subgraft',
      chromeHidden
        ? 'max-md:bottom-[calc(16px+env(safe-area-inset-bottom))]'
        : 'max-md:bottom-[calc(70px+env(safe-area-inset-bottom))]',
      active ? 'pointer-events-auto' : 'pointer-events-none',
      active ? 'translate-y-0 opacity-100' : 'translate-y-1.5 opacity-0',
    ]"
  >
    <span class="min-w-0 wrap-anywhere">{{ message }}</span>
    <span
      v-if="actions.length"
      class="flex flex-none items-center gap-0.5"
    >
      <button
        v-for="(act, idx) in actions"
        :key="idx"
        type="button"
        :tabindex="active ? 0 : -1"
        class="inline-flex min-h-8 items-center justify-center rounded-md px-1.5 text-xs/4 font-semibold text-accent-ink transition-colors duration-150 ease-subgraft hover:bg-accent-soft"
        @click="act.onClick?.()"
      >
        {{ act.label }}
      </button>
    </span>
    <button
      type="button"
      :aria-label="t('关闭提示', 'Dismiss notification')"
      :tabindex="active ? 0 : -1"
      class="inline-flex size-8 flex-none items-center justify-center rounded-md text-muted transition-colors hover:bg-hover hover:text-ink-strong"
      @click="emit('dismiss')"
    >
      <UiIcon name="close" :size="15" />
    </button>
  </div>
</template>
