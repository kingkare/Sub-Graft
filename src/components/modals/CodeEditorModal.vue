<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import { DEFAULT_EDITOR_THEME, editorThemes } from "@/shared/editor-themes.js";
import UiModal from "@/components/ui/UiModal.vue";
import UiButton from "@/components/ui/UiButton.vue";
import UiDropdown from "@/components/ui/UiDropdown.vue";
import UiIcon from "@/components/ui/UiIcon.vue";

const props = defineProps({
  title: { type: String, required: true },
  editing: { type: Boolean, default: true },
  dirty: { type: Boolean, default: false },
  busy: { type: Boolean, default: false },
  trackDirty: { type: Boolean, default: false },
  saveTitle: { type: String, default: "" },
  saveAriaLabel: { type: String, default: "" },
  unsavedMessage: { type: String, default: "" },
  saveAndExitLabel: { type: String, default: "" },
  titleId: { type: String, default: "editor-unsaved-title" },
  beforeClose: { type: Function, default: null },
  overlayOpen: { type: Boolean, default: false },
});

const emit = defineEmits(["save", "discard"]);

const store = useSubGraft();
const { t, locale } = useI18n();
const confirmExit = ref(false);
const headerActionsRef = ref(null);
const contentRef = ref(null);
const confirmDialogRef = ref(null);
let previousFocusEl = null;

const themeList = computed(() => editorThemes(locale.value));
const resolvedSaveTitle = computed(() => props.saveTitle || t("保存 (Ctrl+S)", "Save (Ctrl+S)"));
const resolvedSaveAriaLabel = computed(() => props.saveAriaLabel || t("保存", "Save"));
const resolvedUnsavedMessage = computed(
  () => props.unsavedMessage || t("是否在退出前保存对当前配置的修改？", "Save changes to the current config before closing?"),
);
const resolvedSaveAndExitLabel = computed(() => props.saveAndExitLabel || t("保存并退出", "Save & Close"));

const currentEditorTheme = computed(
  () => store.prefs.value.editorTheme || DEFAULT_EDITOR_THEME,
);

if (props.trackDirty) {
  watch(
    () => props.dirty,
    (value) => {
      store.state.editorDirty = value;
    },
    { flush: "sync" },
  );
}

function selectTheme(id, close) {
  store.prefs.value.editorTheme = id;
  store.savePrefs();
  close();
}

function requestClose() {
  if (props.busy) return;
  if (props.beforeClose?.() === false) return;
  if (confirmExit.value) {
    confirmExit.value = false;
    return;
  }
  if (props.editing && props.dirty) {
    confirmExit.value = true;
    return;
  }
  emit("discard");
}

function discardAndClose() {
  confirmExit.value = false;
  emit("discard");
}

function dismissConfirm() {
  confirmExit.value = false;
}

watch(
  () => [confirmExit.value, props.overlayOpen],
  ([exitOpen, childOverlay]) => {
    if (headerActionsRef.value) headerActionsRef.value.inert = exitOpen || childOverlay;
    if (contentRef.value) contentRef.value.inert = exitOpen;
  },
  { flush: "sync" },
);

watch(confirmExit, async (open) => {
  if (open) {
    previousFocusEl =
      typeof document !== "undefined" && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    await nextTick();
    if (!confirmExit.value) return;
    const target =
      confirmDialogRef.value?.querySelector("button:not([disabled])") ||
      confirmDialogRef.value;
    target?.focus?.({ preventScroll: true });
  } else {
    const restore = previousFocusEl;
    previousFocusEl = null;
    await nextTick();
    if (confirmExit.value) return;
    const active = typeof document !== "undefined" ? document.activeElement : null;
    const focusLost =
      !active || active === document.body || active.tagName === "DIALOG";
    if (focusLost && restore && restore.isConnected && !restore.closest("[inert]")) {
      restore.focus?.({ preventScroll: true });
    }
  }
});

function onConfirmKeydown(event) {
  if (event.key !== "Tab" || !confirmDialogRef.value) return;
  const focusables = Array.from(
    confirmDialogRef.value.querySelectorAll(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  );
  if (!focusables.length) {
    event.preventDefault();
    return;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement;
  if (event.shiftKey) {
    if (active === first || !confirmDialogRef.value.contains(active)) {
      event.preventDefault();
      last.focus({ preventScroll: true });
    }
  } else if (active === last || !confirmDialogRef.value.contains(active)) {
    event.preventDefault();
    first.focus({ preventScroll: true });
  }
}

function onWindowKeydown(event) {
  if (
    !props.editing ||
    !store.state.modal.open ||
    event.defaultPrevented ||
    event.isComposing ||
    confirmExit.value ||
    props.overlayOpen ||
    !(event.ctrlKey || event.metaKey) ||
    event.altKey ||
    event.key.toLowerCase() !== "s"
  ) {
    return;
  }
  event.preventDefault();
  emit("save", { closeAfter: false });
}

onMounted(() => {
  window.addEventListener("keydown", onWindowKeydown);
});

onBeforeUnmount(() => {
  if (props.trackDirty) store.state.editorDirty = false;
  window.removeEventListener("keydown", onWindowKeydown);
});

defineExpose({ dismissConfirm });
</script>

<template>
  <UiModal open editor :title="title" @close="requestClose">
    <template #header-actions>
      <div ref="headerActionsRef" :inert="confirmExit || overlayOpen" class="flex items-center gap-1">
      <slot name="header-before" />

      <UiDropdown align="right" :min-width="210">
        <template #trigger="{ toggle }">
          <UiButton
            variant="ghost"
            size="sm"
            icon-only
            :title="t('编辑器主题', 'Editor Theme')"
            :aria-label="t('编辑器主题', 'Editor Theme')"
            @click="toggle"
          >
            <UiIcon name="palette" :size="15" />
          </UiButton>
        </template>
        <template #menu="{ close }">
          <div class="subgraft-menu-heading">{{ t("编辑器主题", "Editor Theme") }}</div>
          <button
            v-for="[id, label, desc] in themeList"
            :key="id"
            type="button"
            role="menuitemradio"
            :aria-checked="currentEditorTheme === id"
            :class="[
              'subgraft-menu-item',
              currentEditorTheme === id ? 'bg-hover font-semibold text-ink-strong' : '',
            ]"
            @click="selectTheme(id, close)"
          >
            <span class="flex min-w-0 flex-1 items-center gap-2">
              <span
                aria-hidden="true"
                class="subgraft-editor-swatch size-3.5 shrink-0 rounded-full border border-line-control/80"
                :data-editor-theme="id"
              />
              <span class="min-w-0 flex-1 truncate">
                <span class="block truncate leading-tight">{{ label }}</span>
                <small class="block truncate text-2xs font-normal text-muted">{{ desc }}</small>
              </span>
            </span>
            <UiIcon
              v-if="currentEditorTheme === id"
              name="check"
              :size="14"
              class="shrink-0 text-accent"
            />
          </button>
        </template>
      </UiDropdown>

      <UiButton
        v-if="editing"
        :variant="dirty ? 'soft-primary' : 'ghost'"
        size="sm"
        icon-only
        class="relative"
        :disabled="busy || !dirty"
        :title="resolvedSaveTitle"
        :aria-label="resolvedSaveAriaLabel"
        @click="emit('save', { closeAfter: false })"
      >
        <UiIcon name="save" :size="16" />
        <span
          v-if="dirty"
          aria-hidden="true"
          class="absolute top-1 right-1 size-1.5 rounded-full bg-accent"
        />
      </UiButton>
      <slot v-else name="header-readonly-action" />
      </div>
    </template>

    <div ref="contentRef" :inert="confirmExit" class="flex min-h-0 flex-1 flex-col gap-1.5">
      <slot />
    </div>

    <div
      v-if="confirmExit"
      ref="confirmDialogRef"
      role="alertdialog"
      aria-modal="true"
      tabindex="-1"
      :aria-labelledby="titleId"
      class="absolute inset-0 z-40 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px] focus:outline-none"
      @keydown="onConfirmKeydown"
    >
      <div class="w-full max-w-sm rounded-2xl border border-line bg-modal p-5 shadow-modal">
        <h3 :id="titleId" class="text-md font-semibold text-ink-strong">
          {{ t("有未保存的修改", "Unsaved Changes") }}
        </h3>
        <p class="mt-1.5 text-sm leading-relaxed text-muted">
          {{ resolvedUnsavedMessage }}
        </p>
        <div class="mt-5 flex flex-wrap items-center justify-end gap-2">
          <UiButton
            variant="ghost"
            size="sm"
            :disabled="busy"
            @click="confirmExit = false"
          >
            {{ t("继续编辑", "Keep Editing") }}
          </UiButton>
          <UiButton
            variant="danger-tint"
            size="sm"
            :disabled="busy"
            @click="discardAndClose"
          >
            {{ t("不保存退出", "Discard & Close") }}
          </UiButton>
          <UiButton
            variant="primary"
            size="sm"
            :disabled="busy"
            @click="emit('save', { closeAfter: true })"
          >
            {{ busy ? t("保存中…", "Saving…") : resolvedSaveAndExitLabel }}
          </UiButton>
        </div>
      </div>
    </div>
  </UiModal>
</template>
