<script setup>
import { computed } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import { isSingboxLx } from "@/shared/model.js";
import { singboxDomainResolverTag } from "@/shared/compiler/shared.js";
import {
  detourOptions as getDetourOptions,
  resolverOptions as getResolverOptions,
} from "@/utils/singbox-options.js";
import { getSubComponent } from "@/utils/preload.js";
import UiPanel from "@/components/ui/UiPanel.vue";
import UiSwitch from "@/components/ui/UiSwitch.vue";
import UiToggleRow from "@/components/ui/UiToggleRow.vue";
import UiField from "@/components/ui/UiField.vue";
import UiSegmented from "@/components/ui/UiSegmented.vue";
import UiDisclosure from "@/components/ui/UiDisclosure.vue";

const store = useSubGraft();
const { t } = useI18n();
const isLx = computed(() => isSingboxLx(store.state.project.client));
const SingboxLxGeneral = computed(() =>
  isLx.value ? getSubComponent("sub:general:singbox-lx") : null,
);
const c = computed(() => store.cfg.value);
const g = computed(() => c.value.general || {});

function setGen(key, value) {
  (c.value.general ??= {})[key] = value;
}

const detourOptions = computed(() => getDetourOptions(store));

const resolverOptions = computed(() => getResolverOptions(c.value));
const ntpDomainResolverTag = computed(() =>
  singboxDomainResolverTag(g.value.ntpDomainResolver),
);

function setNtpDomainResolver(next) {
  const tag = String(next ?? "").trim();
  if (!tag) {
    setGen("ntpDomainResolver", "");
    return;
  }
  const current = g.value.ntpDomainResolver;
  setGen(
    "ntpDomainResolver",
    current && typeof current === "object" && !Array.isArray(current)
      ? { ...current, server: tag }
      : tag,
  );
}

const logLevelOptions = computed(() => [
  ["trace", t("trace", "Trace")],
  ["debug", t("debug", "Debug")],
  ["info", t("info", "Info")],
  ["warn", t("warn", "Warn")],
  ["error", t("error", "Error")],
  ["fatal", t("fatal", "Fatal")],
  ["panic", t("panic", "Panic")],
]);

const certStoreOptions = computed(() => [
  ["system", t("system", "System")],
  ["mozilla", t("mozilla", "Mozilla")],
  ["chrome", t("chrome", "Chrome")],
  ["none", t("none", "None")],
]);
</script>

<template>
  <div class="space-y-4">
    <UiPanel :title="t('日志 · log', 'Logging')">
      <UiToggleRow
        :label="t('禁用日志 · disabled', 'Disable Logging')"
        :model-value="Boolean(g.logDisabled)"
        @update:model-value="setGen('logDisabled', $event); store.save({ markCustom: true })"
      />
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <UiField
          :label="t('日志级别 · level', 'Log Level')"
          :model-value="c.logLevel || 'info'"
          :options="logLevelOptions"
          dropdown
          @update:model-value="c.logLevel = $event"
          @commit="store.save({ markCustom: true })"
        />
        <UiField
          :label="t('日志输出文件 · output', 'Log Output File')"
          :model-value="g.logOutput"
          :placeholder="t('留空输出到控制台', 'Output to console if empty')"
          @update:model-value="setGen('logOutput', $event)"
          @typing="store.saveTyping('g.logOut', { markCustom: true })"
          @commit="store.endEditGroup()"
        />
      </div>
      <UiToggleRow
        :label="t('日志时间戳 · timestamp', 'Include Timestamps')"
        :model-value="g.logTimestamp !== false"
        @update:model-value="setGen('logTimestamp', $event); store.save({ markCustom: true })"
      />
    </UiPanel>

    <UiPanel
      :title="t('缓存文件 · experimental.cache_file', 'Cache File')"
      collapsible
      :open="g.cacheEnabled !== false"
      :closed-note="t('已禁用持久化缓存文件（cache.db）；内存 DNS 缓存仍可在「DNS」页面单独控制。', 'Persistent cache file is disabled. In-memory DNS caching can still be configured on the DNS page.')"
    >
      <template #action>
        <UiSwitch
          :model-value="g.cacheEnabled !== false"
          :label="t('启用缓存文件', 'Enable Cache File')"
          @update:model-value="setGen('cacheEnabled', $event); store.save({ markCustom: true })"
        />
      </template>

      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <UiField
          :label="t('缓存文件路径 · path', 'Cache File Path')"
          :model-value="g.cachePath"
          placeholder="cache.db"
          @update:model-value="setGen('cachePath', $event)"
          @typing="store.saveTyping('g.cPath', { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('缓存 ID · cache_id', 'Cache ID')"
          :model-value="g.cacheId"
          :placeholder="t('多实例隔离标识（可选）', 'Instance isolation ID (optional)')"
          @update:model-value="setGen('cacheId', $event)"
          @typing="store.saveTyping('g.cId', { markCustom: true })"
          @commit="store.endEditGroup()"
        />
      </div>
      <UiToggleRow
        :label="t('持久化 DNS 缓存 · store_dns', 'Persist DNS Cache')"
        :model-value="Boolean(g.storeDns)"
        @update:model-value="setGen('storeDns', $event); store.save({ markCustom: true })"
      />
      <UiToggleRow
        :label="t('持久化 FakeIP 缓存 · store_fakeip', 'Persist FakeIP Cache')"
        :model-value="Boolean(g.storeFakeIp)"
        @update:model-value="setGen('storeFakeIp', $event); store.save({ markCustom: true })"
      />
      <UiDisclosure
        disclosure-key="singbox-cache-more"
        :title="t('更多缓存文件参数', 'More Cache File Options')"
      >
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <UiField
            :label="t('缓冲区大小 · buffer_size', 'Buffer Size')"
            :model-value="g.cacheBufferSize"
            :placeholder="t('例如 64k（可选）', 'e.g. 64k (optional)')"
            @update:model-value="setGen('cacheBufferSize', $event)"
            @typing="store.saveTyping('g.cBuf', { markCustom: true })"
            @commit="store.endEditGroup()"
          />
          <UiField
            :label="t('刷盘间隔 · flush_interval', 'Flush Interval')"
            :model-value="g.cacheFlushInterval"
            :placeholder="t('例如 1m（可选）', 'e.g. 1m (optional)')"
            @update:model-value="setGen('cacheFlushInterval', $event)"
            @typing="store.saveTyping('g.cFlush', { markCustom: true })"
            @commit="store.endEditGroup()"
          />
        </div>
      </UiDisclosure>
    </UiPanel>

    <UiPanel :title="t('根证书存储 · certificate.store', 'Root Certificate Store')" header-only>
      <template #action>
        <UiSegmented
          :model-value="g.certStore || ''"
          :options="certStoreOptions"
          omit-value="system"
          :label="t('证书来源 · store', 'Certificate Store')"
          @update:model-value="setGen('certStore', $event); store.save({ markCustom: true })"
        />
      </template>
    </UiPanel>

    <UiPanel
      :title="t('NTP 时间同步 · ntp', 'NTP Time Sync')"
      collapsible
      :open="Boolean(g.ntpEnabled)"
    >
      <template #action>
        <UiSwitch
          :model-value="Boolean(g.ntpEnabled)"
          :label="t('启用 NTP 同步', 'Enable NTP Sync')"
          @update:model-value="setGen('ntpEnabled', $event); store.save({ markCustom: true })"
        />
      </template>

      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <UiField
          :label="t('服务器地址 · server', 'Server Address')"
          :model-value="g.ntpServer"
          placeholder="time.apple.com"
          @update:model-value="setGen('ntpServer', $event)"
          @typing="store.saveTyping('g.sbNtpSrv', { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('端口 · server_port', 'Port')"
          :model-value="g.ntpPort ?? 123"
          type="number"
          placeholder="123"
          @update:model-value="setGen('ntpPort', $event)"
          @typing="store.saveTyping('g.sbNtpPort', { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('同步间隔 · interval', 'Sync Interval')"
          :model-value="g.ntpInterval"
          placeholder="30m"
          @update:model-value="setGen('ntpInterval', $event)"
          @typing="store.saveTyping('g.sbNtpInt', { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('出站 · detour', 'Outbound')"
          :model-value="g.ntpDetour === 'DIRECT' ? '' : g.ntpDetour || ''"
          :options="detourOptions"
          dropdown
          clearable
          placeholder="DIRECT"
          @update:model-value="setGen('ntpDetour', $event)"
          @commit="store.save({ markCustom: true })"
        />
        <UiField
          :label="t('域名解析器 · domain_resolver', 'Domain Resolver')"
          :model-value="ntpDomainResolverTag"
          :options="resolverOptions"
          dropdown
          clearable
          inline
          wide
          :placeholder="t('跟随路由默认', 'Follow route default')"
          @update:model-value="setNtpDomainResolver($event)"
          @commit="store.save({ markCustom: true })"
        />
      </div>
      <UiToggleRow
        :label="t('同步写入系统时间 · write_to_system', 'Write to System Clock')"
        :model-value="Boolean(g.ntpWriteToSystem)"
        @update:model-value="setGen('ntpWriteToSystem', $event); store.save({ markCustom: true })"
      />
    </UiPanel>

    <component :is="SingboxLxGeneral" v-if="SingboxLxGeneral" />
  </div>
</template>
