<script setup>
import {
  computed,
  onBeforeUnmount,
  provide,
  ref,
  shallowRef,
  watch,
} from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import {
  getModalComponent,
  isModalLoaded,
  preloadHeavyEditorModules,
  preloadModal,
} from "@/utils/preload.js";
import { TurnstileModal } from "./turnstile-component.js";

const MODAL_CLOSE_DELAY_MS = 220;
const HEAVY_EDITOR_MODAL_KINDS = new Set(["section-preview", "preview-edit", "nodes"]);

const store = useSubGraft();
const { t } = useI18n();
const modalOpen = computed(() => store.state.modal.open);
const renderedKind = ref("");
const renderedProps = ref({});
const renderedComponent = shallowRef(null);
const renderSeq = ref(0);
let unmountTimer = null;
let loadSeq = 0;

provide("subgraft-modal-open", modalOpen);

function normalizeModalProps(kind, p = {}) {
  switch (kind) {
    case "source":
      return { sourceId: p.sourceId, insertAt: p.insertAt };
    case "backend":
      return { index: p.index ?? -1 };
    case "backend-welcome":
      return { prefillUrl: p.prefillUrl };
    case "nodes":
      return {
        mode: p.mode || "view",
        index: p.index,
        initialClient: p.initialClient,
      };
    case "turnstile":
      return { ...p };
    case "export":
      return { manage: p.manage };
    case "add-item":
      return { target: p.target, index: p.index ?? 0 };
    case "qr":
      return { url: p.url || "" };
    case "preview-edit":
      return { initialPreview: p.initialPreview };
    case "backup":
      return { initialTab: p.initialTab || "export" };
    default:
      return {};
  }
}

function mountModal(kind, modalProps) {
  const comp = kind === "turnstile" ? TurnstileModal : getModalComponent(kind);
  if (!comp) return;
  renderedKind.value = kind;
  renderedProps.value = normalizeModalProps(kind, modalProps);
  renderedComponent.value = comp;
  renderSeq.value += 1;
}

watch(
  [
    () => store.state.modal.open,
    () => store.state.modal.kind,
    () => store.state.modal.props,
  ],
  ([isOpen, kind, modalProps]) => {
    clearTimeout(unmountTimer);
    unmountTimer = null;
    const seq = ++loadSeq;

    if (isOpen && kind) {
      if (HEAVY_EDITOR_MODAL_KINDS.has(kind)) {
        void preloadHeavyEditorModules();
      }
      if (isModalLoaded(kind)) {
        mountModal(kind, modalProps);
        return;
      }
      // Wait for cold modal chunk before mounting so the dialog open animation
      // plays smoothly on frame 1 instead of stalling or popping in un-animated.
      void preloadModal(kind)
        .then(() => {
          if (
            seq !== loadSeq ||
            !store.state.modal.open ||
            store.state.modal.kind !== kind
          ) {
            return;
          }
          mountModal(kind, store.state.modal.props);
        })
        .catch((err) => {
          if (seq !== loadSeq || !store.state.modal.open) return;
          store.closeModal();
          store.toast(err?.message || t("弹窗加载失败，请重试", "Failed to load dialog. Please retry."));
        });
    } else if (renderedKind.value) {
      unmountTimer = setTimeout(() => {
        unmountTimer = null;
        if (!store.state.modal.open) {
          renderedKind.value = "";
          renderedProps.value = {};
          renderedComponent.value = null;
        }
      }, MODAL_CLOSE_DELAY_MS);
    }
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  loadSeq += 1;
  clearTimeout(unmountTimer);
  unmountTimer = null;
});
</script>

<template>
  <component
    :is="renderedComponent"
    v-if="renderedKind && renderedComponent"
    :key="renderSeq"
    v-bind="renderedProps"
  />
</template>
