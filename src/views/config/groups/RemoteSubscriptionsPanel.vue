<script setup>
import { computed } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import { SUBSCRIPTION_ALL_ID, isEntryEnabled } from "@/shared/model.js";
import { clashNodeNameMode } from "@/shared/model/clash-node-names.js";
import {
  groupIncludedSubscriptions,
  iniRemoteSubscriptions,
  clashSubscriptions,
} from "@/shared/compiler.js";
import { withAddRow } from "@/utils/format-label.js";
import UiEntryList from "@/components/ui/UiEntryList.vue";
import UiEntryCard from "@/components/ui/UiEntryCard.vue";
import UiAddRow from "@/components/ui/UiAddRow.vue";
import UiSwitch from "@/components/ui/UiSwitch.vue";
import UiButton from "@/components/ui/UiButton.vue";
import UiIcon from "@/components/ui/UiIcon.vue";
import UiField from "@/components/ui/UiField.vue";
import UiSegmented from "@/components/ui/UiSegmented.vue";
import UiToggleRow from "@/components/ui/UiToggleRow.vue";
import UiDisclosure from "@/components/ui/UiDisclosure.vue";

const store = useSubGraft();
const { t, isEn } = useI18n();
const client = computed(() => store.state.project.client);
const c = computed(() => store.cfg.value);
const subscriptions = computed(() => store.state.project.subscriptions || []);
const isInlineMode = computed(() => Boolean(c.value?.inlineNodes));

const nodeNameOptions = computed(() => [
  ["all", t("开启", "On")],
  ["duplicates", t("重复节点", "Duplicates")],
  ["off", t("关闭", "Off")],
]);

const triStateOptions = computed(() => [
  ["", t("默认", "Default")],
  ["true", t("开启", "On")],
  ["false", t("关闭", "Off")],
]);

const overrideTriStateOptions = computed(() => [
  ["", t("不覆写", "No Override")],
  ["true", t("开启", "On")],
  ["false", t("关闭", "Off")],
]);

const clashProxyOptions = computed(() => [
  "DIRECT",
  ...store.policies({ excludeReject: true }).filter((p) => p !== "DIRECT"),
]);

const providerTagMap = computed(() => {
  const subs = subscriptions.value
    .filter((s) => Boolean(String(s?.url || "").trim()))
    .map((s) => ({
      id: s.id,
      name: s.name,
      url: String(s.url).replaceAll(",", "%2C"),
    }));
  if (client.value === "clash") {
    const built = clashSubscriptions(subs, c.value.groups || [], c.value.remoteProviders);
    return new Map(built.map((item) => [item.id, item.tag]));
  }
  const { remoteProxies } = iniRemoteSubscriptions(
    subs,
    client.value,
    c.value.groups || [],
    c.value.nodes || [],
    c.value.remoteProviders,
  );
  return new Map(remoteProxies.map((item) => [item.id, item.tag]));
});

function optOf(subId) {
  const map = c.value.remoteProviders;
  // Read the slot so Vue tracks adding an option for a previously unconfigured subscription.
  const option = map?.[subId];
  return option && typeof option === "object" && Object.hasOwn(map, subId) ? option : {};
}

function hasCustomOptions(subId) {
  return Object.keys(optOf(subId)).length > 0;
}

function referencingGroups(subId) {
  const out = [];
  for (const [idx, g] of (c.value.groups || []).entries()) {
    if (!isEntryEnabled(c.value, "groups", g, idx)) continue;
    const ids = groupIncludedSubscriptions(g);
    if (ids.includes(SUBSCRIPTION_ALL_ID) || ids.includes(subId)) {
      if (g.name) out.push(g.name);
    }
  }
  return out;
}

function providerSummary(sub, opt, groups) {
  const parts = [];
  if (!sub.url) {
    parts.push(t("未填写链接", "No URL"));
  }
  if (groups.length) {
    parts.push(
      t(
        `被 ${groups.length} 个策略组引用`,
        `Used by ${groups.length} ${groups.length === 1 ? "group" : "groups"}`,
      ),
    );
  } else {
    parts.push(t("未被策略组引用", "Unused by groups"));
  }
  if (client.value === "clash") {
    if (opt.interval) parts.push(t(`间隔 ${opt.interval}s`, `Interval ${opt.interval}s`));
    if (opt.proxy) parts.push(t(`代理 ${opt.proxy}`, `Proxy ${opt.proxy}`));
    if (opt.healthCheckEnable === false) parts.push(t("关闭测速", "Health check off"));
    else if (opt.healthCheckInterval) {
      parts.push(t(`测速 ${opt.healthCheckInterval}s`, `Check ${opt.healthCheckInterval}s`));
    }
    if (opt.filter || opt.excludeFilter || opt.excludeType) parts.push(t("含节点过滤", "Filtered"));
    if (
      clashNodeNameMode(opt) !== "off" ||
      opt.overrideUdp ||
      opt.overrideTfo ||
      opt.overrideMptcp ||
      opt.overrideSkipCertVerify ||
      opt.overrideUdpOverTcp ||
      opt.overrideDialerProxy ||
      opt.overrideInterfaceName ||
      opt.overrideRoutingMark !== undefined
    ) {
      parts.push(t("含覆写参数", "Overrides"));
    }
  } else if (client.value === "loon") {
    if (opt.udp) parts.push(t(`udp=${opt.udp}`, `UDP ${opt.udp === "true" ? "on" : "off"}`));
    if (opt.fastOpen) parts.push(t(`fast-open=${opt.fastOpen}`, `TFO ${opt.fastOpen === "true" ? "on" : "off"}`));
    if (opt.parserEnabled) parts.push(t(`parser=${opt.parserEnabled}`, `Parser ${opt.parserEnabled === "true" ? "on" : "off"}`));
    if (opt.imgUrl) parts.push(t("含图标", "Icon set"));
  } else if (client.value === "quantumultx") {
    if (opt.updateInterval) parts.push(t(`间隔 ${opt.updateInterval}s`, `Interval ${opt.updateInterval}s`));
    if (opt.optParser) parts.push(t(`opt-parser=${opt.optParser}`, `Parser ${opt.optParser === "true" ? "on" : "off"}`));
    if (opt.udpRelay) parts.push(t(`udp-relay=${opt.udpRelay}`, `UDP ${opt.udpRelay === "true" ? "on" : "off"}`));
    if (opt.viaInterface) parts.push(t(`接口 ${opt.viaInterface}`, `Interface ${opt.viaInterface}`));
    if (opt.serverTagRegex) parts.push(t("含节点过滤", "Filtered"));
  }
  return parts.join(" · ");
}

const providerCards = computed(() =>
  subscriptions.value.map((sub) => {
    const opt = optOf(sub.id);
    const groups = referencingGroups(sub.id);
    const hasUrl = Boolean(String(sub?.url || "").trim());
    const tag = hasUrl ? providerTagMap.value.get(sub.id) || "" : "";
    const typeBadge = !hasUrl
      ? t("待填链接", "URL Needed")
      : client.value === "clash"
        ? "proxy-provider"
        : client.value === "loon"
          ? "Remote Proxy"
          : "server_remote";
    return {
      sub,
      opt,
      nameMode: client.value === "clash" ? clashNodeNameMode(opt) : "off",
      hasUrl,
      tag,
      groups,
      enabled: opt.enabled !== false,
      customized: hasCustomOptions(sub.id),
      displayName: String(sub.name || "").trim() || t("未命名订阅", "Untitled Subscription"),
      typeBadge,
      preview: providerSummary(sub, opt, groups),
    };
  }),
);

const providerAddPos = computed(() =>
  store.addPosition("subscriptions", providerCards.value.length, 0),
);

const providerEntries = computed(() =>
  withAddRow(providerCards.value, providerAddPos.value, (entry) => entry.sub.id),
);

function setOpt(subId, field, value, { typing = false } = {}) {
  store.setRemoteProviderOption(subId, field, value, { typing });
}
</script>

<template>
  <div class="space-y-3">
    <!-- Notice when inlineNodes mode is currently enabled -->
    <div
      v-if="isInlineMode"
      class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/35 bg-warning-soft px-3.5 py-2.5 text-xs leading-relaxed text-ink"
    >
      <div v-if="client === 'clash'" class="min-w-0 flex-1">
        {{ t(
          '当前使用「内嵌节点」。可在「节点覆写」中设置节点名前后缀，其他远程代理参数将在切回远程订阅链接后生效。',
          'Inline Nodes is on. You can set name prefixes and suffixes under Node Overrides. Other provider options take effect when you switch back to remote links.',
        ) }}
      </div>
      <div v-else class="min-w-0 flex-1">
        {{
          t(
            '当前已开启「内嵌节点」模式，订阅节点会直接内嵌进配置，不会输出远程代理集；关闭后以下参数将自动生效。',
            '"Inline Nodes" mode is currently enabled, so subscription nodes are embedded directly instead of emitted as remote providers. Disable it for these settings to take effect.',
          )
        }}
      </div>
      <UiButton
        variant="default"
        size="xs"
        class="shrink-0"
        @click="store.setInlineNodes(false)"
      >
        {{ t('切换为远程订阅链接', 'Switch to Remote Links') }}
      </UiButton>
    </div>

    <!-- Bound subscription provider cards -->
    <UiEntryList :aria-label="t('远程代理列表', 'Remote providers')" class="flex flex-col gap-2">
      <template v-for="row in providerEntries" :key="row.key">
        <UiAddRow
          v-if="row.isAdd"
          sort-zone="subscriptions"
          :add-index="providerAddPos"
          :aria-label="t('在此添加远程代理', 'Add remote provider here')"
          @add="store.openModal('source', t('添加订阅', 'Add Subscription'), { insertAt: providerAddPos })"
        />

        <UiEntryCard
          v-else
          kind="remoteProviders"
          :item-id="row.item.sub.id"
          :name="row.item.displayName"
          :type-badge="row.item.typeBadge"
          :preview="row.item.preview"
          :disabled="!row.item.hasUrl || !row.item.enabled"
          sort-zone="subscriptions"
          :sort-index="row.idx"
        >
          <template #controls>
            <UiSwitch
              :model-value="row.item.enabled"
              :label="t('启用远程代理', 'Enable remote provider')"
              @update:model-value="setOpt(row.item.sub.id, 'enabled', $event)"
            />
            <UiButton
              variant="ghost"
              size="xs"
              icon-only
              :title="t('编辑订阅名称与链接', 'Edit subscription name and URL')"
              :aria-label="t(`编辑 ${row.item.displayName}`, `Edit ${row.item.displayName}`)"
              @click="store.openModal('source', t('编辑订阅链接', 'Edit Subscription'), { sourceId: row.item.sub.id })"
            >
              <UiIcon name="edit" :size="14" />
            </UiButton>
            <UiButton
              variant="danger"
              size="xs"
              icon-only
              :title="t('删除', 'Delete')"
              :aria-label="t(`删除 ${row.item.displayName}`, `Delete ${row.item.displayName}`)"
              @click="store.deleteSource(row.idx)"
            >
              <UiIcon name="trash" :size="14" />
            </UiButton>
          </template>

          <!-- Single-source-of-truth binding summary -->
          <div class="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line-subtle bg-canvas/70 px-3 py-2 text-xs">
            <div class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-muted">
              <span class="inline-flex items-center gap-1.5">
                <span>{{ t('导出标识', 'Export Tag') }}</span>
                <code
                  v-if="row.item.tag"
                  class="rounded bg-surface px-1.5 py-0.5 font-mono text-2xs text-ink-strong"
                >{{ row.item.tag }}</code>
                <span
                  v-else
                  class="rounded bg-surface px-1.5 py-0.5 text-2xs text-muted"
                >{{ t('未导出（未填链接）', 'Not exported (no URL)') }}</span>
              </span>
              <span class="inline-flex min-w-0 items-center gap-1">
                <span>{{ t('引用策略组：', 'Referenced by:') }}</span>
                <span class="truncate text-ink">
                  {{ row.item.groups.length ? row.item.groups.join(isEn ? ", " : "、") : t("暂无", "None") }}
                </span>
              </span>
            </div>
            <div class="flex flex-none items-center gap-1.5">
              <UiButton
                v-if="row.item.customized"
                variant="ghost"
                size="xs"
                @click="store.resetRemoteProvider(row.item.sub.id)"
              >
                {{ t('恢复默认', 'Reset Defaults') }}
              </UiButton>
              <UiButton
                variant="default"
                size="xs"
                @click="store.openModal('source', t('编辑订阅链接', 'Edit Subscription'), { sourceId: row.item.sub.id })"
              >
                <UiIcon name="link" :size="12" />
                <span>{{ row.item.sub.url ? t('编辑订阅', 'Edit Subscription') : t('填写链接', 'Add URL') }}</span>
              </UiButton>
            </div>
          </div>

          <!-- Clash proxy-providers visual parameters -->
          <template v-if="client === 'clash'">
            <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <UiField
                :label="t('更新间隔（秒）· interval', 'Update Interval (s)')"
                :model-value="row.item.opt.interval ?? ''"
                type="number"
                placeholder="3600"
                @update:model-value="setOpt(row.item.sub.id, 'interval', $event, { typing: true })"
                @commit="store.endEditGroup()"
              />
              <UiField
                :label="t('拉取代理 · proxy', 'Fetch Proxy')"
                :model-value="row.item.opt.proxy || ''"
                :options="clashProxyOptions"
                dropdown
                clearable
                :placeholder="t('默认直连', 'Direct by default')"
                @update:model-value="setOpt(row.item.sub.id, 'proxy', $event)"
              />
              <UiField
                :label="t('缓存路径 · path', 'Cache Path')"
                :model-value="row.item.opt.path || ''"
                :placeholder="t('./proxy_providers/sub.yaml（可选）', './proxy_providers/sub.yaml (optional)')"
                @update:model-value="setOpt(row.item.sub.id, 'path', $event, { typing: true })"
                @commit="store.endEditGroup()"
              />
              <UiField
                :label="t('文件大小上限（字节）· size-limit', 'Max File Size (bytes)')"
                :model-value="row.item.opt.sizeLimit ?? ''"
                type="number"
                :placeholder="t('不限制', 'Unlimited')"
                @update:model-value="setOpt(row.item.sub.id, 'sizeLimit', $event, { typing: true })"
                @commit="store.endEditGroup()"
              />
            </div>

            <div class="space-y-2 border-t border-line-subtle pt-2">
              <UiToggleRow
                :label="t('启用健康检查 · health-check.enable', 'Enable Health Check')"
                :model-value="row.item.opt.healthCheckEnable !== false"
                @update:model-value="setOpt(row.item.sub.id, 'healthCheckEnable', $event)"
              />
              <template v-if="row.item.opt.healthCheckEnable !== false">
                <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <UiField
                    :label="t('测速 URL · health-check.url', 'Health Check URL')"
                    :model-value="row.item.opt.healthCheckUrl || ''"
                    wide
                    placeholder="https://www.gstatic.com/generate_204"
                    @update:model-value="setOpt(row.item.sub.id, 'healthCheckUrl', $event, { typing: true })"
                    @commit="store.endEditGroup()"
                  />
                  <UiField
                    :label="t('测速间隔（秒）· health-check.interval', 'Health Check Interval (s)')"
                    :model-value="row.item.opt.healthCheckInterval ?? ''"
                    type="number"
                    placeholder="300"
                    @update:model-value="setOpt(row.item.sub.id, 'healthCheckInterval', $event, { typing: true })"
                    @commit="store.endEditGroup()"
                  />
                  <UiField
                    :label="t('测速超时（ms）· health-check.timeout', 'Health Check Timeout (ms)')"
                    :model-value="row.item.opt.healthCheckTimeout ?? ''"
                    type="number"
                    placeholder="5000"
                    @update:model-value="setOpt(row.item.sub.id, 'healthCheckTimeout', $event, { typing: true })"
                    @commit="store.endEditGroup()"
                  />
                  <UiField
                    :label="t('期望状态码 · health-check.expected-status', 'Expected Status Code')"
                    :model-value="row.item.opt.healthCheckExpectedStatus || ''"
                    placeholder="204"
                    @update:model-value="setOpt(row.item.sub.id, 'healthCheckExpectedStatus', $event, { typing: true })"
                    @commit="store.endEditGroup()"
                  />
                </div>
                <UiToggleRow
                  :label="t('惰性测速 · health-check.lazy', 'Lazy Health Check')"
                  :model-value="row.item.opt.healthCheckLazy !== false"
                  @update:model-value="setOpt(row.item.sub.id, 'healthCheckLazy', $event)"
                />
              </template>
            </div>

            <UiDisclosure
              :disclosure-key="`rp-adv-${row.item.sub.id}`"
              :title="t('节点过滤、请求头与覆写参数', 'Node Filters, Headers & Overrides')"
            >
              <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <UiField
                  :label="t('包含节点正则 · filter', 'Include Nodes Regex')"
                  :model-value="row.item.opt.filter || ''"
                  :placeholder="t('可选正则', 'Optional regex')"
                  @update:model-value="setOpt(row.item.sub.id, 'filter', $event, { typing: true })"
                  @commit="store.endEditGroup()"
                />
                <UiField
                  :label="t('排除节点正则 · exclude-filter', 'Exclude Nodes Regex')"
                  :model-value="row.item.opt.excludeFilter || ''"
                  :placeholder="t('可选正则', 'Optional regex')"
                  @update:model-value="setOpt(row.item.sub.id, 'excludeFilter', $event, { typing: true })"
                  @commit="store.endEditGroup()"
                />
                <UiField
                  :label="t('排除协议类型 · exclude-type', 'Exclude Protocols')"
                  :model-value="row.item.opt.excludeType || ''"
                  :placeholder="t('如 ss|http', 'e.g. ss|http')"
                  @update:model-value="setOpt(row.item.sub.id, 'excludeType', $event, { typing: true })"
                  @commit="store.endEditGroup()"
                />
                <UiField
                  :label="t('请求 User-Agent · header.User-Agent', 'Request User-Agent')"
                  :model-value="row.item.opt.userAgent || ''"
                  :placeholder="t('如 clash.meta（可选）', 'e.g. clash.meta (optional)')"
                  @update:model-value="setOpt(row.item.sub.id, 'userAgent', $event, { typing: true })"
                  @commit="store.endEditGroup()"
                />
                <UiField
                  :label="t('自定义请求头 · header（每行 Key: Value）', 'Custom Headers (Key: Value per line)')"
                  :model-value="row.item.opt.headers || ''"
                  area
                  auto-grow
                  mono
                  :rows="2"
                  wide
                  :placeholder="t('例如：Accept: */*', 'e.g. Accept: */*')"
                  @update:model-value="setOpt(row.item.sub.id, 'headers', $event, { typing: true })"
                  @commit="store.endEditGroup()"
                />
              </div>

              <div class="space-y-2.5 border-t border-line-subtle pt-2.5">
                <div class="text-xs font-semibold text-muted">{{ t('节点覆写 · override', 'Node Overrides') }}</div>
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <div class="min-w-0">
                    <div class="text-sm font-medium text-ink-strong">{{ t('节点名前后缀', 'Name Prefix & Suffix') }}</div>
                    <p v-if="!isInlineMode && row.item.nameMode === 'duplicates'" class="mt-1 text-xs text-warning">
                      {{ t('「重复节点」已暂停，切回「内嵌节点」后恢复。', 'Duplicates is paused until you switch back to Inline Nodes.') }}
                    </p>
                  </div>
                  <UiSegmented
                    :label="t('节点名前后缀', 'Name Prefix & Suffix')"
                    :model-value="row.item.nameMode"
                    :options="nodeNameOptions"
                    :disabled-values="isInlineMode ? [] : ['duplicates']"
                    compact
                    @update:model-value="setOpt(row.item.sub.id, 'nodeNameMode', $event)"
                  />
                </div>
                <div
                  v-if="row.item.nameMode === 'all' || (isInlineMode && row.item.nameMode === 'duplicates')"
                  class="grid grid-cols-1 gap-3 sm:grid-cols-2"
                >
                  <UiField
                    :label="t('节点名前缀 · additional-prefix', 'Node Name Prefix')"
                    :model-value="row.item.opt.overridePrefix || ''"
                    :placeholder="row.item.opt.nodeNamePrefixSource === 'none'
                      ? t('仅使用后缀', 'Suffix only')
                      : t('留空使用 [订阅名]', 'Leave blank for [subscription name]')"
                    @update:model-value="setOpt(row.item.sub.id, 'overridePrefix', $event, { typing: true })"
                    @commit="store.endEditGroup()"
                  />
                  <UiField
                    :label="t('节点名后缀 · additional-suffix', 'Node Name Suffix')"
                    :model-value="row.item.opt.overrideSuffix || ''"
                    :placeholder="t('可选后缀', 'Optional suffix')"
                    @update:model-value="setOpt(row.item.sub.id, 'overrideSuffix', $event, { typing: true })"
                    @commit="store.endEditGroup()"
                  />
                </div>
                <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <UiField
                    :label="t('前置代理 · dialer-proxy', 'Dialer Proxy')"
                    :model-value="row.item.opt.overrideDialerProxy || ''"
                    :placeholder="t('节点或策略组名', 'Node or group name')"
                    @update:model-value="setOpt(row.item.sub.id, 'overrideDialerProxy', $event, { typing: true })"
                    @commit="store.endEditGroup()"
                  />
                  <UiField
                    :label="t('出口网卡 · interface-name', 'Outbound Interface')"
                    :model-value="row.item.opt.overrideInterfaceName || ''"
                    :placeholder="t('如 eth0', 'e.g. eth0')"
                    @update:model-value="setOpt(row.item.sub.id, 'overrideInterfaceName', $event, { typing: true })"
                    @commit="store.endEditGroup()"
                  />
                  <UiField
                    :label="t('路由标记 · routing-mark', 'Routing Mark')"
                    :model-value="row.item.opt.overrideRoutingMark ?? ''"
                    type="number"
                    :placeholder="t('可选整数', 'Optional integer')"
                    @update:model-value="setOpt(row.item.sub.id, 'overrideRoutingMark', $event, { typing: true })"
                    @commit="store.endEditGroup()"
                  />
                </div>
                <div class="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <UiField
                    :label="t('UDP 转发 · udp', 'UDP Relay')"
                    :model-value="row.item.opt.overrideUdp || ''"
                    :options="overrideTriStateOptions"
                    compact
                    @update:model-value="setOpt(row.item.sub.id, 'overrideUdp', $event)"
                  />
                  <UiField
                    :label="t('TCP Fast Open · tfo', 'TCP Fast Open')"
                    :model-value="row.item.opt.overrideTfo || ''"
                    :options="overrideTriStateOptions"
                    compact
                    @update:model-value="setOpt(row.item.sub.id, 'overrideTfo', $event)"
                  />
                  <UiField
                    :label="t('多路径 TCP · mptcp', 'Multipath TCP')"
                    :model-value="row.item.opt.overrideMptcp || ''"
                    :options="overrideTriStateOptions"
                    compact
                    @update:model-value="setOpt(row.item.sub.id, 'overrideMptcp', $event)"
                  />
                  <UiField
                    :label="t('跳过证书验证 · skip-cert-verify', 'Skip Certificate Verification')"
                    :model-value="row.item.opt.overrideSkipCertVerify || ''"
                    :options="overrideTriStateOptions"
                    compact
                    @update:model-value="setOpt(row.item.sub.id, 'overrideSkipCertVerify', $event)"
                  />
                  <UiField
                    :label="t('UDP over TCP · udp-over-tcp', 'UDP over TCP')"
                    :model-value="row.item.opt.overrideUdpOverTcp || ''"
                    :options="overrideTriStateOptions"
                    compact
                    @update:model-value="setOpt(row.item.sub.id, 'overrideUdpOverTcp', $event)"
                  />
                </div>
              </div>
            </UiDisclosure>
          </template>

          <!-- Loon [Remote Proxy] visual parameters -->
          <template v-else-if="client === 'loon'">
            <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <UiField
                :label="t('图标地址 · img-url', 'Icon URL')"
                :model-value="row.item.opt.imgUrl || ''"
                wide
                :placeholder="t('https://...（可选）', 'https://... (optional)')"
                @update:model-value="setOpt(row.item.sub.id, 'imgUrl', $event, { typing: true })"
                @commit="store.endEditGroup()"
              />
              <UiField
                :label="t('UDP 转发 · udp', 'UDP Relay')"
                :model-value="row.item.opt.udp || ''"
                :options="triStateOptions"
                compact
                @update:model-value="setOpt(row.item.sub.id, 'udp', $event)"
              />
              <UiField
                :label="t('TCP Fast Open · fast-open', 'TCP Fast Open')"
                :model-value="row.item.opt.fastOpen || ''"
                :options="triStateOptions"
                compact
                @update:model-value="setOpt(row.item.sub.id, 'fastOpen', $event)"
              />
              <UiField
                :label="t('VMess AEAD · vmess-aead', 'VMess AEAD')"
                :model-value="row.item.opt.vmessAead || ''"
                :options="triStateOptions"
                compact
                @update:model-value="setOpt(row.item.sub.id, 'vmessAead', $event)"
              />
              <UiField
                :label="t('屏蔽 QUIC · block-quic', 'Block QUIC')"
                :model-value="row.item.opt.blockQuic || ''"
                :options="triStateOptions"
                compact
                @update:model-value="setOpt(row.item.sub.id, 'blockQuic', $event)"
              />
              <UiField
                :label="t('资源解析器 · parser-enabled', 'Resource Parser')"
                :model-value="row.item.opt.parserEnabled || ''"
                :options="triStateOptions"
                compact
                @update:model-value="setOpt(row.item.sub.id, 'parserEnabled', $event)"
              />
            </div>

            <UiDisclosure
              :disclosure-key="`rp-adv-${row.item.sub.id}`"
              :title="t('更多原生参数', 'More Native Parameters')"
            >
              <UiField
                :label="t('额外参数（每行 key=value）', 'Extra Parameters (key=value per line)')"
                :model-value="row.item.opt.extraParams || ''"
                area
                auto-grow
                mono
                :rows="2"
                wide
                :placeholder="t('例如：skip-cert-verify=true', 'e.g. skip-cert-verify=true')"
                @update:model-value="setOpt(row.item.sub.id, 'extraParams', $event, { typing: true })"
                @commit="store.endEditGroup()"
              />
            </UiDisclosure>
          </template>

          <!-- Quantumult X [server_remote] visual parameters -->
          <template v-else-if="client === 'quantumultx'">
            <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <UiField
                :label="t('更新间隔（秒）· update-interval', 'Update Interval (s)')"
                :model-value="row.item.opt.updateInterval ?? ''"
                type="number"
                :placeholder="t('默认（如 86400）', 'Default (e.g. 86400)')"
                @update:model-value="setOpt(row.item.sub.id, 'updateInterval', $event, { typing: true })"
                @commit="store.endEditGroup()"
              />
              <UiField
                :label="t('出口接口 / 策略 · via-interface', 'Exit Interface / Policy')"
                :model-value="row.item.opt.viaInterface || ''"
                :placeholder="t('如 %TUN%（可选）', 'e.g. %TUN% (optional)')"
                @update:model-value="setOpt(row.item.sub.id, 'viaInterface', $event, { typing: true })"
                @commit="store.endEditGroup()"
              />
              <UiField
                :label="t('图标地址 · img-url', 'Icon URL')"
                :model-value="row.item.opt.imgUrl || ''"
                wide
                :placeholder="t('https://...（可选）', 'https://... (optional)')"
                @update:model-value="setOpt(row.item.sub.id, 'imgUrl', $event, { typing: true })"
                @commit="store.endEditGroup()"
              />
              <UiField
                :label="t('节点名过滤正则 · server-tag-regex', 'Node Name Filter Regex')"
                :model-value="row.item.opt.serverTagRegex || ''"
                wide
                :placeholder="t('可选正则', 'Optional regex')"
                @update:model-value="setOpt(row.item.sub.id, 'serverTagRegex', $event, { typing: true })"
                @commit="store.endEditGroup()"
              />
              <UiField
                :label="t('资源解析器 · opt-parser', 'Resource Parser')"
                :model-value="row.item.opt.optParser || ''"
                :options="triStateOptions"
                compact
                @update:model-value="setOpt(row.item.sub.id, 'optParser', $event)"
              />
              <UiField
                :label="t('UDP 转发 · udp-relay', 'UDP Relay')"
                :model-value="row.item.opt.udpRelay || ''"
                :options="triStateOptions"
                compact
                @update:model-value="setOpt(row.item.sub.id, 'udpRelay', $event)"
              />
              <UiField
                :label="t('TCP Fast Open · fast-open', 'TCP Fast Open')"
                :model-value="row.item.opt.fastOpen || ''"
                :options="triStateOptions"
                compact
                @update:model-value="setOpt(row.item.sub.id, 'fastOpen', $event)"
              />
            </div>

            <UiDisclosure
              :disclosure-key="`rp-adv-${row.item.sub.id}`"
              :title="t('更多原生参数', 'More Native Parameters')"
            >
              <UiField
                :label="t('额外参数（每行 key=value）', 'Extra Parameters (key=value per line)')"
                :model-value="row.item.opt.extraParams || ''"
                area
                auto-grow
                mono
                :rows="2"
                wide
                :placeholder="t('例如：insert=false', 'e.g. insert=false')"
                @update:model-value="setOpt(row.item.sub.id, 'extraParams', $event, { typing: true })"
                @commit="store.endEditGroup()"
              />
            </UiDisclosure>
          </template>
        </UiEntryCard>
      </template>

      <!-- Empty hint -->
      <div v-if="!providerCards.length" key="empty" class="py-6 text-center text-sm text-muted">
        {{
          t(
            '尚未添加订阅链接。点击上方「在此添加」添加订阅，或前往订阅页管理，会自动同步到此处作为远程代理集。',
            'No subscriptions added yet. Click "Add here" or manage subscriptions on the Publish page to sync them here automatically.',
          )
        }}
      </div>
    </UiEntryList>
  </div>
</template>
