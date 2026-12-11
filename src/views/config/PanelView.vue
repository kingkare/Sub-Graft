<script setup>
import { computed, ref, useId } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import { CLIENTS, isSingboxClient } from "@/shared/model.js";
import { detourOptions as getDetourOptions } from "@/utils/singbox-options.js";
import SectionHeader from "@/components/subgraft/SectionHeader.vue";
import UiPanel from "@/components/ui/UiPanel.vue";
import UiSwitch from "@/components/ui/UiSwitch.vue";
import UiToggleRow from "@/components/ui/UiToggleRow.vue";
import UiField from "@/components/ui/UiField.vue";
import UiDisclosure from "@/components/ui/UiDisclosure.vue";
import UiButton from "@/components/ui/UiButton.vue";
import UiIcon from "@/components/ui/UiIcon.vue";
import FormattedLabel from "@/components/ui/FormattedLabel.vue";
import NativeExtensionsPanel from "@/components/subgraft/NativeExtensionsPanel.vue";

const store = useSubGraft();
const { t } = useI18n();
const showSecret = ref(false);
const secretId = useId();
const client = computed(() => store.state.project.client);
const p = computed(() => store.cfg.value.panel || {});
const isSingbox = computed(() => isSingboxClient(client.value));

function setPanel(key, value) {
  (store.cfg.value.panel ??= {})[key] = value;
}

function handleGenerateToken() {
  store.cfg.value.panel ??= {};
  store.generatePanelToken();
}

const detourOptions = computed(() => getDetourOptions(store));

const defaultModeOptions = computed(() => [
  ["rule", t("rule", "Rule")],
  ["global", t("global", "Global")],
  ["direct", t("direct", "Direct")],
]);
</script>

<template>
  <div class="space-y-4">
    <SectionHeader :title="t('面板与 API', 'Panel & API')" />

    <!-- Xray -->
    <template v-if="client === 'xray'">
      <UiPanel
        :title="t('控制 API · api', 'Control API')"
        collapsible
        :open="Boolean(p.enabled)"
        :note="t('提供 gRPC 管理接口供客户端界面或脚本查询状态与流量。', 'Exposes a gRPC management interface for client apps or scripts to query status and traffic.')"
      >
        <template #action>
          <UiSwitch
            :model-value="Boolean(p.enabled)"
            :label="t('启用 Xray 控制 API', 'Enable Xray Control API')"
            @update:model-value="
              setPanel('enabled', $event);
              store.save({ markCustom: true });
            "
          />
        </template>
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <UiField
            :label="t('API 标签 · tag', 'API Tag')"
            :model-value="p.apiTag ?? ''"
            placeholder="api"
            @update:model-value="setPanel('apiTag', $event)"
            @typing="store.saveTyping('panel.apiTag', { markCustom: true })"
            @commit="store.endEditGroup()"
          />
          <UiField
            :label="t('监听地址 · listen', 'Listen Address')"
            :model-value="p.listen"
            placeholder="127.0.0.1:10085"
            @update:model-value="setPanel('listen', $event)"
            @typing="store.saveTyping('panel.listen', { markCustom: true })"
            @commit="store.endEditGroup()"
          />
          <UiField
            :label="t('启用服务 · services（每行一个）', 'Enabled Services (one per line)')"
            :model-value="p.services"
            area
            auto-grow
            :rows="3"
            wide
            placeholder="HandlerService&#10;LoggerService&#10;StatsService&#10;RoutingService"
            @update:model-value="setPanel('services', $event)"
            @typing="store.saveTyping('panel.services', { markCustom: true })"
            @commit="store.endEditGroup()"
          />
        </div>
      </UiPanel>

      <UiPanel :title="t('流量统计 · stats & policy.system', 'Traffic Statistics')">
        <UiToggleRow
          :label="t('启用流量统计模块 · stats', 'Enable Traffic Statistics')"
          :model-value="Boolean(p.statsEnabled)"
          @update:model-value="setPanel('statsEnabled', $event); store.save({ markCustom: true })"
        />
        <UiToggleRow
          :label="t('统计入站上行 · statsInboundUplink', 'Track Inbound Uplink')"
          :model-value="Boolean(p.statsInboundUplink)"
          @update:model-value="setPanel('statsInboundUplink', $event); store.save({ markCustom: true })"
        />
        <UiToggleRow
          :label="t('统计入站下行 · statsInboundDownlink', 'Track Inbound Downlink')"
          :model-value="Boolean(p.statsInboundDownlink)"
          @update:model-value="setPanel('statsInboundDownlink', $event); store.save({ markCustom: true })"
        />
        <UiToggleRow
          :label="t('统计出站上行 · statsOutboundUplink', 'Track Outbound Uplink')"
          :model-value="Boolean(p.statsOutboundUplink)"
          @update:model-value="setPanel('statsOutboundUplink', $event); store.save({ markCustom: true })"
        />
        <UiToggleRow
          :label="t('统计出站下行 · statsOutboundDownlink', 'Track Outbound Downlink')"
          :model-value="Boolean(p.statsOutboundDownlink)"
          @update:model-value="setPanel('statsOutboundDownlink', $event); store.save({ markCustom: true })"
        />
      </UiPanel>

      <UiPanel
        :title="t('Prometheus 指标 · metrics', 'Prometheus Metrics')"
        collapsible
        :open="Boolean(p.metricsEnabled)"
      >
        <template #action>
          <UiSwitch
            :model-value="Boolean(p.metricsEnabled)"
            :label="t('启用指标导出 · metrics', 'Enable Metrics Export')"
            @update:model-value="setPanel('metricsEnabled', $event); store.save({ markCustom: true })"
          />
        </template>
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <UiField
            :label="t('指标标签 · tag', 'Metrics Tag')"
            :model-value="p.metricsTag ?? ''"
            placeholder="metrics"
            @update:model-value="setPanel('metricsTag', $event)"
            @typing="store.saveTyping('panel.metricsTag', { markCustom: true })"
            @commit="store.endEditGroup()"
          />
          <UiField
            :label="t('监听地址 · listen', 'Listen Address')"
            :model-value="p.metricsListen"
            placeholder="127.0.0.1:11111"
            @update:model-value="setPanel('metricsListen', $event)"
            @typing="store.saveTyping('panel.metricsListen', { markCustom: true })"
            @commit="store.endEditGroup()"
          />
        </div>
      </UiPanel>
    </template>

    <!-- Clash & sing-box -->
    <template v-else-if="client === 'clash' || isSingbox">
      <UiPanel
        :title="isSingbox ? t('Clash API 兼容面板', 'Clash-Compatible Panel API') : t('外部控制器与面板', 'External Controller & Panel')"
        collapsible
        :open="Boolean(p.enabled)"
      >
        <template #action>
          <UiSwitch
            :model-value="Boolean(p.enabled)"
            :label="t('启用面板 API', 'Enable Panel API')"
            @update:model-value="setPanel('enabled', $event); store.save({ markCustom: true })"
          />
        </template>

        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <UiField
            :label="t('监听地址', 'Listen Address')"
            :model-value="p.listen"
            placeholder="127.0.0.1:9090"
            @update:model-value="setPanel('listen', $event)"
            @typing="store.saveTyping('panel.listen', { markCustom: true })"
            @commit="store.endEditGroup()"
          />

          <div class="flex min-w-0 flex-col gap-1.5">
            <label :for="secretId" class="text-sm font-medium text-ink">
              <FormattedLabel :text="t('访问令牌 · secret', 'Access Token')" />
            </label>
            <form class="flex items-center gap-2" @submit.prevent>
              <input
                type="text"
                name="username"
                autocomplete="username"
                tabindex="-1"
                aria-hidden="true"
                class="hidden"
              />
              <div class="relative flex min-w-0 flex-1 items-center">
                <input
                  :id="secretId"
                  :name="secretId"
                  :type="showSecret ? 'text' : 'password'"
                  :value="p.secret || ''"
                  :placeholder="t('仅当前会话保留，完整配置会包含', 'Kept for current session only; included in full config')"
                  autocomplete="new-password"
                  :aria-label="t('面板 Token', 'Panel Token')"
                  class="subgraft-input pr-9"
                  @input="
                    setPanel('secret', $event.target.value);
                    store.saveTyping('panel.secret', { markCustom: true });
                  "
                  @blur="store.endEditGroup()"
                />
                <button
                  type="button"
                  :aria-label="showSecret ? t('隐藏 Token', 'Hide Token') : t('显示 Token', 'Show Token')"
                  :title="showSecret ? t('隐藏 Token', 'Hide Token') : t('显示 Token', 'Show Token')"
                  class="absolute right-1 inline-flex size-7 items-center justify-center rounded-sm text-muted transition-colors duration-150 ease-subgraft hover:bg-hover hover:text-ink-strong"
                  @click="showSecret = !showSecret"
                >
                  <UiIcon :name="showSecret ? 'eyeOff' : 'eye'" :size="15" />
                </button>
              </div>
              <UiButton variant="soft-primary" @click="handleGenerateToken">
                {{ t('生成', 'Generate') }}
              </UiButton>
            </form>
          </div>

          <UiField
            :label="t('面板目录 · external-ui', 'Panel Directory')"
            :model-value="p.ui"
            placeholder="ui"
            @update:model-value="setPanel('ui', $event)"
            @typing="store.saveTyping('panel.ui', { markCustom: true })"
            @commit="store.endEditGroup()"
          />
          <UiField
            :label="t('面板下载地址（可选）', 'Panel Download URL (Optional)')"
            :model-value="p.url"
            :placeholder="t('填写你信任的面板压缩包地址', 'URL to a trusted panel archive')"
            @update:model-value="setPanel('url', $event)"
            @typing="store.saveTyping('panel.url', { markCustom: true })"
            @commit="store.endEditGroup()"
          />

          <template v-if="isSingbox">
            <UiField
              :label="t('面板下载出站 · external_ui_download_detour', 'Panel Download Outbound')"
              :model-value="p.downloadDetour === 'DIRECT' ? '' : p.downloadDetour || ''"
              :options="detourOptions"
              dropdown
              clearable
              inline
              wide
              placeholder="DIRECT"
              @update:model-value="setPanel('downloadDetour', $event)"
              @commit="store.save({ markCustom: true })"
            />
            <UiField
              :label="t('默认模式 · default_mode', 'Default Mode')"
              :model-value="p.defaultMode || ''"
              :options="defaultModeOptions"
              inline
              omit-value="rule"
              @update:model-value="setPanel('defaultMode', $event)"
              @commit="store.save({ markCustom: true })"
            />
          </template>
          <UiField
            v-else
            :label="t('面板子目录名 · external-ui-name', 'Panel Subdirectory Name')"
            :model-value="p.uiName"
            inline
            wide
            :placeholder="t('例如 xd', 'e.g. xd')"
            @update:model-value="setPanel('uiName', $event)"
            @typing="store.saveTyping('panel.uiName', { markCustom: true })"
            @commit="store.endEditGroup()"
          />
        </div>

        <UiDisclosure
          :disclosure-key="`panel-more-${client}`"
          :title="t('CORS 与扩展监听', 'CORS & Extra Listeners')"
        >
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <template v-if="!isSingbox">
              <UiField
                :label="t('TLS 监听地址 · external-controller-tls', 'TLS Listen Address')"
                :model-value="p.tlsListen"
                placeholder="127.0.0.1:9443"
                @update:model-value="setPanel('tlsListen', $event)"
                @typing="store.saveTyping('panel.tlsListen', { markCustom: true })"
                @commit="store.endEditGroup()"
              />
              <UiField
                :label="t('Unix Socket · external-controller-unix', 'Unix Socket')"
                :model-value="p.unix"
                placeholder="clash.sock"
                @update:model-value="setPanel('unix', $event)"
                @typing="store.saveTyping('panel.unix', { markCustom: true })"
                @commit="store.endEditGroup()"
              />
              <UiField
                :label="t('外部 DoH · external-doh-server', 'External DoH Server')"
                :model-value="p.dohServer"
                placeholder="/dns-query"
                @update:model-value="setPanel('dohServer', $event)"
                @typing="store.saveTyping('panel.dohServer', { markCustom: true })"
                @commit="store.endEditGroup()"
              />
            </template>
            <UiField
              :label="t('CORS 允许来源（每行一个）', 'Allowed CORS Origins (one per line)')"
              :model-value="p.corsOrigins"
              area
              auto-grow
              :rows="2"
              wide
              placeholder="*"
              @update:model-value="setPanel('corsOrigins', $event)"
              @typing="store.saveTyping('panel.corsOrigins', { markCustom: true })"
              @commit="store.endEditGroup()"
            />
          </div>
          <UiToggleRow
            :label="t('允许私网 CORS 访问', 'Allow Private Network CORS Access')"
            :model-value="Boolean(p.corsPrivateNetwork)"
            @update:model-value="setPanel('corsPrivateNetwork', $event); store.save({ markCustom: true })"
          />
        </UiDisclosure>
      </UiPanel>

      <UiPanel
        v-if="isSingbox"
        :title="t('V2Ray 统计 API · v2ray_api', 'V2Ray Statistics API')"
        collapsible
        :open="Boolean(p.v2rayApiEnabled)"
      >
        <template #action>
          <UiSwitch
            :model-value="Boolean(p.v2rayApiEnabled)"
            :label="t('启用 V2Ray API', 'Enable V2Ray API')"
            @update:model-value="setPanel('v2rayApiEnabled', $event); store.save({ markCustom: true })"
          />
        </template>
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <UiField
            :label="t('监听地址 · listen', 'Listen Address')"
            :model-value="p.v2rayListen ?? ''"
            inline
            wide
            placeholder="127.0.0.1:10085"
            @update:model-value="setPanel('v2rayListen', $event)"
            @typing="store.saveTyping('panel.v2rayListen', { markCustom: true })"
            @commit="store.endEditGroup()"
          />
        </div>
        <UiToggleRow
          :label="t('启用流量统计 · stats.enabled', 'Enable Traffic Statistics')"
          :model-value="p.v2rayStatsEnabled !== false"
          @update:model-value="setPanel('v2rayStatsEnabled', $event); store.save({ markCustom: true })"
        />
      </UiPanel>
    </template>

    <!-- iOS Clients -->
    <UiPanel v-else :title="t('客户端内置面板', 'Built-in Client Panel')">
      <p class="text-sm text-muted">
        {{
          t(
            `${CLIENTS[client].name} 不使用 Clash external-controller / secret。本版本不为它生成面板 API 字段。`,
            `${CLIENTS[client].name} uses its own built-in interface and does not need an external controller API.`,
          )
        }}
      </p>
    </UiPanel>

    <NativeExtensionsPanel
      section-key="panel"
      :title="t('面板', 'Panel')"
    />
  </div>
</template>
