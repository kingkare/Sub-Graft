<script setup>
import { computed } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import { isSingboxClient } from "@/shared/model.js";
import { singboxDomainResolverTag } from "@/shared/compiler/shared.js";
import {
  networkStrategyOptions as getNetworkStrategyOptions,
  resolverOptions as getResolverOptions,
} from "@/utils/singbox-options.js";
import UiField from "@/components/ui/UiField.vue";
import UiToggleRow from "@/components/ui/UiToggleRow.vue";
import UiDisclosure from "@/components/ui/UiDisclosure.vue";

const store = useSubGraft();
const { t } = useI18n();
const client = computed(() => store.state.project.client);
const isSingbox = computed(() => isSingboxClient(client.value));
const c = computed(() => store.cfg.value);
const rt = computed(() => c.value.route || {});

function updateRoute(key, value) {
  (c.value.route ??= {})[key] = value;
}

const finalPolicyOptions = computed(() =>
  store.policies({ excludeReject: isSingbox.value }),
);

const ruleDownloadOptions = computed(() =>
  store.policies({ excludeReject: true }),
);

const defaultDomainResolverOptions = computed(() => getResolverOptions(c.value));
const defaultDomainResolverTag = computed(() =>
  singboxDomainResolverTag(rt.value.defaultDomainResolver),
);

function setDefaultDomainResolver(next) {
  const tag = String(next ?? "").trim();
  if (!tag) {
    updateRoute("defaultDomainResolver", "");
    return;
  }
  const current = rt.value.defaultDomainResolver;
  updateRoute(
    "defaultDomainResolver",
    current && typeof current === "object" && !Array.isArray(current)
      ? { ...current, server: tag }
      : tag,
  );
}

const networkStrategyOptions = computed(() => getNetworkStrategyOptions(t));
</script>

<template>
  <section class="subgraft-panel p-3.5">
    <div class="flex flex-wrap items-center gap-x-5 gap-y-2.5">
      <div class="min-w-[260px] flex-1 sm:max-w-xs">
        <UiField
          :label="client === 'xray' ? t('默认出站 · final', 'Default Outbound') : t('未命中以上规则', 'Fallback Policy')"
          :model-value="c.final"
          :options="finalPolicyOptions"
          dropdown
          inline
          @update:model-value="c.final = $event"
          @commit="store.save({ markCustom: true })"
        />
      </div>

      <div v-if="isSingbox" class="min-w-[260px] flex-1 sm:max-w-xs">
        <UiField
          :label="t('规则集下载', 'Ruleset Download Outbound')"
          :model-value="c.ruleDownload || 'PROXY'"
          :options="ruleDownloadOptions"
          dropdown
          inline
          @update:model-value="c.ruleDownload = $event"
          @commit="store.save({ markCustom: true })"
        />
      </div>

      <UiField
        v-if="client === 'xray'"
        :label="t('域名策略 · domainStrategy', 'Domain Strategy')"
        :model-value="c.routing?.domainStrategy || 'AsIs'"
        :options="['AsIs', 'IPIfNonMatch', 'IPOnDemand']"
        inline
        compact
        @update:model-value="(c.routing ??= {}).domainStrategy = $event"
        @commit="store.save({ markCustom: true })"
      />
    </div>

    <UiDisclosure
      v-if="isSingbox"
      disclosure-key="singbox-route-options"
      :title="t('路由全局选项 · route', 'Global Routing Options')"
    >
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <UiField
          :label="t('默认域名解析器 · default_domain_resolver', 'Default Domain Resolver')"
          :model-value="defaultDomainResolverTag"
          :options="defaultDomainResolverOptions"
          dropdown
          clearable
          :placeholder="t('自动选择首个非 FakeIP 服务器', 'Auto-select first non-FakeIP server')"
          @update:model-value="setDefaultDomainResolver($event)"
          @commit="store.save({ markCustom: true })"
        />
        <UiField
          :label="t('默认出站网卡 · default_interface', 'Default Outbound Interface')"
          :model-value="rt.defaultInterface"
          :placeholder="t('留空自动检测', 'Auto-detect if empty')"
          @update:model-value="updateRoute('defaultInterface', $event)"
          @typing="store.saveTyping('route.defaultInterface', { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('默认网络策略 · default_network_strategy', 'Default Network Strategy')"
          :model-value="rt.defaultNetworkStrategy || ''"
          :options="networkStrategyOptions"
          inline
          omit-value="default"
          @update:model-value="updateRoute('defaultNetworkStrategy', $event)"
          @commit="store.save({ markCustom: true })"
        />
      </div>
      <UiToggleRow
        :label="t('自动检测网卡 · auto_detect_interface', 'Auto-Detect Interface')"
        :model-value="rt.autoDetectInterface !== false"
        @update:model-value="updateRoute('autoDetectInterface', $event); store.save({ markCustom: true })"
      />
      <UiToggleRow
        :label="t('匹配进程 · find_process', 'Match Process')"
        :model-value="Boolean(rt.findProcess)"
        @update:model-value="updateRoute('findProcess', $event); store.save({ markCustom: true })"
      />
      <UiToggleRow
        :label="t('覆盖 Android VPN · override_android_vpn', 'Override Android VPN')"
        :model-value="Boolean(rt.overrideAndroidVpn)"
        @update:model-value="updateRoute('overrideAndroidVpn', $event); store.save({ markCustom: true })"
      />
    </UiDisclosure>
  </section>
</template>
