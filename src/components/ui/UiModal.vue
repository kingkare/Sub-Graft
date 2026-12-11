<script setup>
import { computed, inject, nextTick, onBeforeUnmount, ref, useId, watch } from "vue";
import UiButton from "./UiButton.vue";
import UiIcon from "./UiIcon.vue";
import { useI18n } from "@/composables/use-i18n.js";
import UiScrollbar from "./UiScrollbar.vue";

const props = defineProps({
  open: { type: Boolean, default: false },
  title: { type: String, default: "" },
  wide: { type: Boolean, default: false },
  tall: { type: Boolean, default: false },
  editor: { type: Boolean, default: false },
});

const emit = defineEmits(["close", "submit"]);
const { t } = useI18n();

const hostOpen = inject("subgraft-modal-open", null);
const effectiveOpen = computed(() => {
  const hostVisible =
    hostOpen && typeof hostOpen === "object" && "value" in hostOpen
      ? Boolean(hostOpen.value)
      : hostOpen === null
        ? true
        : Boolean(hostOpen);
  return props.open && hostVisible;
});

const MODAL_CLOSE_DURATION_MS = 210;

const dialogRef = ref(null);
const bodyRef = ref(null);
const titleId = useId();
const shown = ref(false);
let openFrameId = 0;
let closeTimer = null;

function cancelTimers() {
  if (openFrameId && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(openFrameId);
    openFrameId = 0;
  }
  clearTimeout(closeTimer);
  closeTimer = null;
}

watch(
  effectiveOpen,
  async (isOpen) => {
    cancelTimers();
    if (!isOpen) {
      shown.value = false;
      const el = dialogRef.value;
      if (el?.open) {
        closeTimer = setTimeout(() => {
          closeTimer = null;
          if (!effectiveOpen.value && dialogRef.value?.open) {
            dialogRef.value.close();
          }
        }, MODAL_CLOSE_DURATION_MS);
      }
      return;
    }

    await nextTick();
    const el = dialogRef.value;
    if (!el || !el.isConnected || !effectiveOpen.value) return;
    const wasOpen = el.open;
    if (!wasOpen) {
      shown.value = false;
      el.showModal();
      // Commit the closed starting style before toggling data-open so the very
      // first open transition never gets skipped by browsers.
      void el.offsetWidth;
    }
    const candidates = bodyRef.value?.querySelectorAll(
      'input:not([type="hidden"]):not([readonly]):not([disabled]):not([aria-hidden="true"]):not([tabindex="-1"]):not(.hidden), textarea:not([readonly]):not([disabled]):not([aria-hidden="true"]):not([tabindex="-1"]):not(.hidden)',
    );
    const firstInput = candidates
      ? Array.from(candidates).find((node) => node.offsetParent !== null)
      : null;
    (firstInput || el).focus({ preventScroll: true });

    if (wasOpen) {
      shown.value = true;
    } else if (typeof requestAnimationFrame === "function") {
      openFrameId = requestAnimationFrame(() => {
        openFrameId = 0;
        if (effectiveOpen.value && dialogRef.value?.open) {
          shown.value = true;
        }
      });
    } else {
      shown.value = true;
    }
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  cancelTimers();
  if (dialogRef.value?.open) {
    dialogRef.value.close();
  }
});

function onCancel(event) {
  event.preventDefault();
  emit("close");
}

function onKeydown(event) {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.key !== "Enter" ||
    event.shiftKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey
  )
    return;
  const target = event.target;
  if (
    !(target instanceof HTMLInputElement) ||
    ["checkbox", "radio", "button", "submit"].includes(target.type) ||
    target.dataset.noEnterSubmit !== undefined
  )
    return;
  event.preventDefault();
  emit("submit");
}
</script>

<template>
  <dialog
    ref="dialogRef"
    tabindex="-1"
    :data-open="shown ? 'true' : 'false'"
    :aria-labelledby="title ? titleId : undefined"
    :class="[
      'subgraft-modal m-auto flex-col overflow-hidden border border-frame-border bg-modal p-0 text-ink shadow-modal focus:outline-none open:flex',
      editor
        ? 'h-[min(780px,calc(100dvh-24px))] max-h-[calc(100dvh-24px)] w-[calc(100%-24px)] max-w-[1080px] rounded-xl max-md:h-[calc(100dvh-16px)] max-md:max-h-[calc(100dvh-16px)] max-md:w-[calc(100%-16px)] max-md:max-w-[calc(100vw-16px)]'
        : wide
          ? 'w-[calc(100%-40px)] max-w-[min(920px,calc(100vw-40px))] rounded-2xl max-md:w-[calc(100%-20px)] max-md:max-w-[calc(100vw-20px)] max-md:rounded-xl'
          : 'w-[calc(100%-40px)] max-w-[540px] rounded-2xl max-md:w-[calc(100%-20px)] max-md:max-w-[calc(100vw-20px)] max-md:rounded-xl',
      !editor && (tall ? 'md:min-h-[min(560px,88dvh)] md:max-h-[min(680px,88dvh)]' : 'md:max-h-[88dvh]'),
    ]"
    @cancel="onCancel"
    @keydown="onKeydown"
  >
    <header
      :class="[
        'flex flex-none items-center justify-between gap-3 border-b border-line',
        editor ? 'py-2 pr-2.5 pl-3.5' : 'px-5 py-3 max-md:px-4 max-md:py-2 md:min-h-13',
      ]"
    >
      <h2 :id="titleId" class="min-w-0 truncate text-md font-semibold text-ink-strong">{{ title }}</h2>
      <div class="flex shrink-0 items-center gap-1">
        <slot name="header-actions" />
        <UiButton
          variant="ghost"
          size="sm"
          icon-only
          :aria-label="t('关闭', 'Close')"
          :title="t('关闭', 'Close')"
          @click="emit('close')"
        >
          <UiIcon name="close" :size="16" />
        </UiButton>
      </div>
    </header>

    <div
      v-if="editor"
      ref="bodyRef"
      data-drag-scroll
      class="flex min-h-0 flex-1 flex-col gap-1.5 overflow-hidden overscroll-contain p-2"
    >
      <slot />
    </div>
    <div
      v-else
      class="relative flex min-h-0 flex-auto flex-col overflow-hidden"
    >
      <div
        ref="bodyRef"
        data-drag-scroll
        class="min-h-0 flex-auto space-y-3.5 overflow-y-auto overscroll-contain p-5 max-md:p-4"
      >
        <slot />
      </div>
      <UiScrollbar :target="bodyRef" />
    </div>

    <footer
      v-if="$slots.footer"
      :class="[
        'flex flex-none flex-wrap items-center justify-end gap-2',
        editor ? 'gap-1.5 p-2' : 'border-t border-line px-5 py-3.5 max-md:gap-1.5 max-md:px-4 max-md:py-2',
      ]"
    >
      <slot name="footer" />
    </footer>
  </dialog>
</template>
