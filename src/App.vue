<script setup>
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { provideSubGraft, shouldShowBackendPrompt } from "@/stores";
import { builtinBackendAddress, hasBuiltinBackend, parseBackendQueryParam } from "@/utils/api.js";
import { APP_NAME, APP_VERSION_TAG } from "@/utils/app-info.js";
import { useDragSort } from "@/composables/use-drag-sort.js";
import { useMobileChrome } from "@/composables/use-mobile-chrome.js";
import UiScrollbar from "@/components/ui/UiScrollbar.vue";
import AppTopbar from "@/components/layout/AppTopbar.vue";
import AppSidebar from "@/components/layout/AppSidebar.vue";
import SubscriptionsView from "@/views/SubscriptionsView.vue";
import ValidationBanner from "@/components/subgraft/ValidationBanner.vue";
import ModalHost from "@/components/modals/ModalHost.vue";
import UiToast from "@/components/ui/UiToast.vue";

const SettingsView = defineAsyncComponent(() => import("@/views/SettingsView.vue"));
const GeneralView = defineAsyncComponent(() => import("@/views/config/GeneralView.vue"));
const GroupsView = defineAsyncComponent(() => import("@/views/config/GroupsView.vue"));
const RulesView = defineAsyncComponent(() => import("@/views/config/RulesView.vue"));
const DnsView = defineAsyncComponent(() => import("@/views/config/DnsView.vue"));
const InboundsView = defineAsyncComponent(() => import("@/views/config/InboundsView.vue"));
const PanelView = defineAsyncComponent(() => import("@/views/config/PanelView.vue"));
const MitmView = defineAsyncComponent(() => import("@/views/config/MitmView.vue"));
const PreviewView = defineAsyncComponent(() => import("@/views/config/PreviewView.vue"));

const store = provideSubGraft();
const mainRef = ref(null);

useDragSort((zone, from, to, meta) => {
  if (meta?.type === "add-row") {
    store.setAddPosition(zone, to);
    return;
  }
  if (meta?.nextAddPos !== undefined) {
    store.setAddPosition(zone, meta.nextAddPos);
  }
  if (from !== to) {
    store.reorderZone(zone, from, to, { commit: true });
  }
});

const configComponents = {
  general: GeneralView,
  groups: GroupsView,
  rules: RulesView,
  dns: DnsView,
  inbounds: InboundsView,
  panel: PanelView,
  mitm: MitmView,
  preview: PreviewView,
};

const activeConfigView = computed(
  () => configComponents[store.state.page] || GeneralView,
);

const isPreviewPage = computed(
  () => store.state.appView === "config" && store.state.page === "preview",
);

const configRouteKey = computed(
  () => `${store.state.page}:${store.state.project.client}`,
);

const mobileChrome = useMobileChrome({
  scrollTarget: mainRef,
  disabled: () => isPreviewPage.value,
});

function resetMainScroll() {
  if (mainRef.value) mainRef.value.scrollTop = 0;
  mobileChrome.reset();
}

watch(
  () => [store.state.appView, configRouteKey.value, store.state.tabVersion],
  () => {
    resetMainScroll();
  },
);

let stopWorkspaceSync = null;

const systemTheme =
  typeof matchMedia === "function"
    ? matchMedia("(prefers-color-scheme: dark)")
    : null;
const syncTheme = () => store.applyTheme();
const flushBeforeUnload = () => store.flushPersist();
const confirmBeforeUnload = (event) => {
  store.flushPersist();
  if (store.hasUnsavedDraft() || store.hasVolatileDraft()) {
    event.preventDefault();
    event.returnValue = "";
  }
};

onMounted(() => {
  store.applyTheme();
  store.applyLocale();
  void store.hydrateInitialPreset(store.state.project.client);
  const queryBackend = parseBackendQueryParam();
  const activeBackendOrigin =
    store.state.project.backend || (hasBuiltinBackend ? builtinBackendAddress : "");
  const welcomeTitle = hasBuiltinBackend ? store.t("选择后端", "Choose Backend") : store.t("连接发布后端", "Connect Publishing Backend");
  if (queryBackend && queryBackend !== activeBackendOrigin) {
    store.openModal("backend-welcome", welcomeTitle, { prefillUrl: queryBackend });
  } else if (!queryBackend && shouldShowBackendPrompt(store.state.project)) {
    store.openModal("backend-welcome", welcomeTitle);
  }
  stopWorkspaceSync = watch(
    () => [store.state.project.publicationScope, store.state.project.backend],
    () => {
      void store
        .syncWorkspace({
          auto: true,
          force: true,
        })
        .catch((err) => {
          if (err.code !== "PUBLICATION_NOT_FOUND") store.toast(err.message);
        });
    },
    { immediate: true },
  );
  if (
    store.state.appView === "config" &&
    store.state.page === "preview" &&
    !store.state.compileResult
  ) {
    void store.generatePreview(undefined, false);
  }
  systemTheme?.addEventListener("change", syncTheme);
  window.addEventListener("keydown", store.handleHistoryKeydown);
  window.addEventListener("focusout", store.endEditGroup);
  window.addEventListener("pagehide", flushBeforeUnload);
  window.addEventListener("beforeunload", confirmBeforeUnload);
});

onBeforeUnmount(() => {
  stopWorkspaceSync?.();
  stopWorkspaceSync = null;
  systemTheme?.removeEventListener("change", syncTheme);
  window.removeEventListener("keydown", store.handleHistoryKeydown);
  window.removeEventListener("focusout", store.endEditGroup);
  window.removeEventListener("pagehide", flushBeforeUnload);
  window.removeEventListener("beforeunload", confirmBeforeUnload);
  store.dispose();
});
</script>

<template>
  <div
    class="subgraft-shell mx-auto flex h-dvh min-h-0 w-[min(960px,calc(100vw-56px))] flex-col justify-center gap-2.5 max-[1050px]:w-[calc(100vw-32px)]"
    :data-app-view="store.state.appView"
    :data-mobile-chrome-hidden="mobileChrome.hidden.value ? 'true' : 'false'"
    :data-mobile-scrolled="mobileChrome.scrolled.value ? 'true' : 'false'"
  >
    <AppTopbar />

    <div
      class="flex min-h-0 w-full flex-col overflow-hidden rounded-[var(--radius-frame)] border border-frame-border bg-window shadow-frame max-md:h-full max-md:flex-1 max-md:rounded-none max-md:border-0 max-md:shadow-none md:isolate md:h-[min(660px,calc(100dvh-132px))]"
    >
      <div class="flex h-0 min-h-0 flex-1 flex-col overflow-hidden bg-window md:flex-row">
        <AppSidebar v-if="store.state.appView === 'config'" />

        <div class="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <main
            ref="mainRef"
            id="main-content"
            :data-view="store.state.appView"
            :data-preview="isPreviewPage ? 'true' : undefined"
            :class="[
              'subgraft-main min-h-0 min-w-0 flex-1 overscroll-contain [overflow-anchor:none]',
              isPreviewPage
                ? 'flex flex-col overflow-hidden px-6 pt-5 pb-3'
                : store.state.appView === 'convert'
                  ? 'flex flex-col overflow-y-auto md:overflow-hidden'
                  : store.state.appView === 'settings'
                    ? 'overflow-y-auto px-8 pt-6 pb-14 max-[1050px]:px-6'
                    : 'overflow-y-auto px-6 pt-5 pb-14',
            ]"
          >
          <KeepAlive>
            <SubscriptionsView
              v-if="store.state.appView === 'convert'"
              class="animate-subgraft-view flex min-h-0 flex-1 flex-col"
            />
          </KeepAlive>

          <div
            v-if="store.state.appView === 'settings'"
            class="animate-subgraft-view"
          >
            <SettingsView />
          </div>

          <div
            v-else-if="store.state.appView === 'config'"
            :key="configRouteKey"
            :class="[
              'animate-subgraft-view',
              isPreviewPage ? 'flex min-h-0 flex-1 flex-col' : '',
            ]"
          >
            <ValidationBanner />
            <component :is="activeConfigView" />
          </div>
          </main>
          <UiScrollbar
            :target="mainRef"
            :watch-key="`${store.state.appView}:${configRouteKey}:${store.state.tabVersion}`"
          />
        </div>
      </div>
    </div>

    <footer
      class="hidden flex-none pt-0.5 text-center text-xs leading-none tracking-wide text-muted select-none md:block"
    >
      Made with <span class="text-danger" role="img" aria-label="love">♥</span> © {{ APP_NAME }} <span class="tabular-nums">{{ APP_VERSION_TAG }}</span>
    </footer>

    <ModalHost />
    <UiToast
      :visible="store.state.toast.visible"
      :message="store.state.toast.message"
      :actions="store.state.toast.actions"
      :chrome-hidden="mobileChrome.hidden.value"
      @dismiss="store.dismissToast()"
    />
  </div>
</template>
