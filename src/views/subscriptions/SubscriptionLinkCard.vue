<script setup>
import { computed, markRaw, onDeactivated, ref, useId, watch } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import {
  CLIENTS,
  isSingboxClient,
  supportsOptionalSubscriptionNodes,
  supportsRemoteSubscriptions,
} from "@/shared/model.js";
import { buildImportUrl } from "@/utils/subscriptions.js";
import { preloadHeavyEditorModules, preloadModal } from "@/utils/preload.js";
import UiButton from "@/components/ui/UiButton.vue";
import UiIcon from "@/components/ui/UiIcon.vue";
import UiSegmented from "@/components/ui/UiSegmented.vue";
import { TurnstileModal } from "@/components/modals/turnstile-component.js";

const store = useSubGraft();
const { t, isEn } = useI18n();
const previewBusy = ref(false);
const publishBusy = ref(false);
const challengeSiteKey = ref("");
const linkInputId = useId();

const client = computed(() => store.state.project.client);
const isSingbox = computed(() => isSingboxClient(client.value));
const singboxVariantOptions = computed(() => [
  ["singbox", t("原版 1.15", "Vanilla 1.15")],
  ["singbox-lx", "sing-box-lx"],
]);
const remoteModeOptions = computed(() => [
  ["remote", t("远程订阅链接", "Remote Subscription")],
  ["inline", t("内嵌节点", "Inline Nodes")],
]);
const optionalSubNodesOptions = computed(() => [
  ["manual", t("仅含手动节点", "Manual Nodes Only")],
  ["all", t("包含订阅节点", "Include Subscription Nodes")],
]);
const hasImportScheme = computed(() =>
  Boolean(buildImportUrl("https://example.invalid/s/token", client.value)),
);
const supportsRemote = computed(() => supportsRemoteSubscriptions(client.value));
const supportsOptionalSubNodes = computed(() =>
  supportsOptionalSubscriptionNodes(client.value),
);
const inlineNodes = computed(() => Boolean(store.cfg.value?.inlineNodes));
const includeSubscriptionNodes = computed(
  () => !store.cfg.value?.excludeSubscriptionNodes,
);
const linkReady = computed(() => Boolean(store.pullUrl.value));
const linkAction = computed(() => (linkReady.value ? t("更新配置", "Update Config") : t("生成链接", "Generate Link")));
const showBatchUpdate = computed(() => store.publishedClients.value.length > 1);
const updatableCount = computed(() => store.updatablePublishedClients.value.length);
const publishTarget = computed(() =>
  JSON.stringify([
    store.state.project.publicationScope,
    client.value,
    store.state.project.backend,
  ]),
);

watch(publishTarget, () => {
  challengeSiteKey.value = "";
});
onDeactivated(() => {
  challengeSiteKey.value = "";
});

async function publish(challenge) {
  if (publishBusy.value || store.batchPublishing.value || store.syncing.value) return;
  const target = publishTarget.value;
  publishBusy.value = true;
  try {
    if (
      (!store.record.value || store.record.value.stale) &&
      !store.workspaceToken.value &&
      !challenge
    ) {
      const info = await store.backendInfo();
      if (target !== publishTarget.value || store.state.appView !== "convert") return;
      challengeSiteKey.value = store.requiredSiteKey(info);
      if (challengeSiteKey.value) return;
    }
    challengeSiteKey.value = "";
    if (store.record.value && !store.record.value.stale) {
      if (store.hasUnpublishedChanges.value) await store.publishConfig();
      if (target === publishTarget.value && !store.pullUrl.value) {
        await store.manage("rotate");
      }
    } else {
      await store.publishConfig(store.publicationStorage(), challenge);
    }
  } catch (err) {
    store.toast(err.message);
  } finally {
    publishBusy.value = false;
  }
}

async function copyLink() {
  try {
    await store.copyPullLink();
  } catch (err) {
    store.toast(err.message);
  }
}

function openQr() {
  const url = store.pullUrl.value;
  if (!url) return store.toast(t("请先生成订阅链接", "Please generate a subscription link first"));
  store.openModal("qr", t("订阅二维码", "Subscription QR Code"), { url });
}

function prefetchQr() {
  void preloadModal("qr").catch(() => {});
}

function prefetchPreviewModal() {
  void preloadModal("preview-edit").catch(() => {});
  void preloadHeavyEditorModules();
}

function prefetchAltSingbox() {
  const alt = client.value === "singbox-lx" ? "singbox" : "singbox-lx";
  void store.prefetchPreset(alt, "simple", { onlyIfUnhydrated: true });
}

async function openPreview() {
  previewBusy.value = true;
  const requestedClient = client.value;
  try {
    const saved = store.state.compileResult;
    const d =
      store.state.previewEdited &&
      saved?.client === requestedClient &&
      saved.mode === "full"
        ? saved
        : await store.previewRemote();
    if (!d || client.value !== requestedClient || store.state.appView !== "convert") return;
    if (d.errors?.length) {
      store.state.compileResult = markRaw({ ...d, client: requestedClient });
      store.navigate("config", "general");
      return;
    }
    const { name, ext } = CLIENTS[requestedClient];
    store.openModal("preview-edit", isEn.value ? `${name}.${ext} · Preview` : `${name}.${ext} · 配置预览`, {
      initialPreview: {
        client: requestedClient,
        mode: "full",
        text: d.text,
        extension: ext,
        warnings: d.warnings,
        warningDetails: d.warningDetails,
      },
    });
  } catch (err) {
    store.toast(err.message);
  } finally {
    previewBusy.value = false;
  }
}

async function updateAllLinks() {
  if (publishBusy.value || store.batchPublishing.value || store.syncing.value) return;
  try {
    await store.publishAllPublished();
  } catch (err) {
    store.toast(err.message);
  }
}

async function doImport() {
  try {
    await store.importPullLink();
  } catch (err) {
    store.toast(err.message);
  }
}
</script>

<template>
  <section class="subgraft-generated mt-2 flex-none px-5 pt-4 pb-5 max-md:mt-1 max-md:px-3.5 max-md:pt-3.5 max-md:pb-4">
    <div class="mb-3 flex min-h-[calc(1.75rem+6px)] flex-wrap items-center justify-between gap-2 max-md:mb-2.5">
      <h2 class="flex items-center gap-1.5 text-base font-semibold text-ink-strong">
        <UiIcon name="link" :size="15" class="text-accent" />
        <span>{{ t("客户端配置订阅", "Client Config Subscription") }}</span>
      </h2>
      <div
        v-if="supportsRemote"
        key="mode-remote"
        class="flex items-center gap-2"
        :title="t('远程订阅链接：写入订阅地址并静态分发；内嵌节点：将全部节点写入配置并在拉取时更新订阅', 'Remote Subscription: embeds subscription URLs with static delivery. Inline Nodes: embeds all nodes and refreshes on pull.')"
      >
        <UiSegmented
          compact
          :model-value="inlineNodes ? 'inline' : 'remote'"
          :options="remoteModeOptions"
          :label="t('节点分发方式', 'Node delivery mode')"
          @update:model-value="store.setInlineNodes($event === 'inline')"
        />
      </div>
      <div
        v-else-if="supportsOptionalSubNodes"
        key="mode-optional-sub"
        class="flex items-center gap-2"
        :title="t('仅含手动节点：仅内嵌手动导入节点并静态分发，订阅节点在 Shadowrocket 客户端自行添加；包含订阅节点：将订阅与手动节点一并内嵌并在拉取时更新', 'Manual Nodes Only: embeds manual nodes with static delivery while subscriptions are added in Shadowrocket. Include Subscription Nodes: embeds all nodes and refreshes on pull.')"
      >
        <UiSegmented
          compact
          :model-value="includeSubscriptionNodes ? 'all' : 'manual'"
          :options="optionalSubNodesOptions"
          :label="t('订阅节点模式', 'Subscription node mode')"
          @update:model-value="store.setExcludeSubscriptionNodes($event === 'manual')"
        />
      </div>
      <div
        v-else-if="isSingbox"
        key="mode-singbox"
        class="flex items-center gap-2"
        :title="t('切换 sing-box 原版与 sing-box-lx，两者配置与订阅链接完全独立', 'Switch between vanilla sing-box and sing-box-lx; configs and links are completely separate')"
      >
        <UiSegmented
          compact
          :model-value="client"
          :options="singboxVariantOptions"
          :label="t('sing-box 内核版本', 'sing-box variant')"
          @pointerenter="prefetchAltSingbox"
          @focusin="prefetchAltSingbox"
          @update:model-value="store.switchClient($event)"
        />
      </div>
    </div>

    <div class="flex min-w-0 items-center gap-2 max-md:flex-col max-md:items-stretch">
      <input
        :id="linkInputId"
        :name="linkInputId"
        type="text"
        readonly
        :aria-label="t('客户端配置订阅', 'Client config subscription')"
        :value="store.pullUrl.value"
        :placeholder="store.syncing.value ? t('正在同步链接', 'Syncing link...') : t('生成后显示订阅链接', 'Subscription link will appear here')"
        class="subgraft-input h-11 min-h-11 flex-1 truncate font-mono text-sm"
      />
      <div class="flex flex-none items-center gap-1.5 max-md:flex-wrap">
        <UiButton size="lg" icon-only :title="t('复制链接', 'Copy link')" :aria-label="t('复制链接', 'Copy link')" :disabled="!linkReady" @click="copyLink">
          <UiIcon name="copy" :size="15" />
        </UiButton>
        <UiButton
          size="lg"
          icon-only
          :title="t('二维码', 'QR Code')"
          :aria-label="t('显示订阅二维码', 'Show subscription QR code')"
          :disabled="!linkReady"
          @pointerenter="prefetchQr"
          @focusin="prefetchQr"
          @pointerdown="prefetchQr"
          @click="openQr"
        >
          <UiIcon name="qr" :size="15" />
        </UiButton>
        <UiButton
          size="lg"
          icon-only
          :title="t('预览配置', 'Preview config')"
          :aria-label="t('预览配置', 'Preview config')"
          :disabled="previewBusy"
          @pointerenter="prefetchPreviewModal"
          @focusin="prefetchPreviewModal"
          @pointerdown="prefetchPreviewModal"
          @click="openPreview"
        >
          <UiIcon name="fileCode" :size="15" />
        </UiButton>
        <UiButton
          size="lg"
          :disabled="!linkReady"
          :title="!hasImportScheme && client !== 'xray' ? t('Quantumult X 不支持一键覆盖完整配置，请复制链接并在「设置 → 下载配置文件」中粘贴导入', 'Quantumult X does not support one-click full-profile import. Copy the link and paste it in Settings → Download Profile.') : undefined"
          class="max-md:ml-auto max-[420px]:flex-1"
          @click="doImport"
        >
          <Transition name="subgraft-subtle-fade" mode="out-in">
            <span
              :key="client === 'xray' ? 'download' : hasImportScheme ? 'import' : 'copy-guide'"
              class="inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <template v-if="client === 'xray'">
                <UiIcon name="download" :size="14" />
                <span>{{ t("下载 Xray 配置", "Download Xray Config") }}</span>
              </template>
              <template v-else-if="hasImportScheme">
                <span>{{ isEn ? `Import to ${CLIENTS[client].name}` : `导入 ${CLIENTS[client].name}` }}</span>
                <UiIcon name="external" :size="14" />
              </template>
              <template v-else>
                <UiIcon name="copy" :size="14" />
                <span>{{ t("复制配置链接", "Copy Config Link") }}</span>
              </template>
            </span>
          </Transition>
        </UiButton>
        <UiButton
          v-if="showBatchUpdate"
          variant="soft-primary"
          size="lg"
          :title="updatableCount ? (isEn ? `Update ${updatableCount} modified published ${updatableCount === 1 ? 'client' : 'clients'} in parallel` : `并行更新 ${updatableCount} 个有变更的已发布客户端配置`) : t('所有已发布客户端的配置均已是最新', 'All published client configs are up to date')"
          :disabled="store.batchPublishing.value || publishBusy || !!challengeSiteKey || store.syncing.value || !updatableCount"
          @click="updateAllLinks()"
        >
          {{ store.batchPublishing.value ? t("正在更新全部", "Updating All...") : updatableCount ? (isEn ? `Update All (${updatableCount})` : `更新全部配置 (${updatableCount})`) : t("更新全部配置", "Update All") }}
        </UiButton>
        <UiButton
          variant="primary"
          size="lg"
          class="max-[420px]:ml-auto"
          :disabled="publishBusy || store.batchPublishing.value || !!challengeSiteKey || store.syncing.value || (linkReady && !store.hasUnpublishedChanges.value)"
          @click="publish()"
        >
          {{ publishBusy ? t("正在发布", "Publishing...") : linkAction }}
        </UiButton>
      </div>
    </div>
    <div v-if="challengeSiteKey" class="mt-2 flex flex-wrap items-center gap-2">
      <TurnstileModal v-if="TurnstileModal" inline :site-key="challengeSiteKey" :complete="(proof) => proof && publish(proof)" />
      <UiButton size="sm" @click="challengeSiteKey = ''">{{ t("取消验证", "Cancel Verification") }}</UiButton>
    </div>
  </section>
</template>
