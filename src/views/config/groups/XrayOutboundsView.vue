<script setup>
import GroupSubscriptionsEditor from "@/components/subgraft/GroupSubscriptionsEditor.vue";
import { computed } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import { SUBSCRIPTION_ALL_ID, SUBSCRIPTION_MANUAL_ID, isEntryEnabled, newXrayFinalRule } from "@/shared/model.js";
import { withAddRow } from "@/utils/format-label.js";
import SectionHeader from "@/components/subgraft/SectionHeader.vue";
import UiTabs from "@/components/ui/UiTabs.vue";
import UiPanel from "@/components/ui/UiPanel.vue";
import UiButton from "@/components/ui/UiButton.vue";
import UiIcon from "@/components/ui/UiIcon.vue";
import UiField from "@/components/ui/UiField.vue";
import UiSwitch from "@/components/ui/UiSwitch.vue";
import UiToggleRow from "@/components/ui/UiToggleRow.vue";
import UiSegmented from "@/components/ui/UiSegmented.vue";
import UiDisclosure from "@/components/ui/UiDisclosure.vue";
import UiEntryCard from "@/components/ui/UiEntryCard.vue";
import UiEntryList from "@/components/ui/UiEntryList.vue";
import UiAddRow from "@/components/ui/UiAddRow.vue";
import NativeExtensionsPanel from "@/components/subgraft/NativeExtensionsPanel.vue";

const store = useSubGraft();
const { t } = useI18n();
const c = computed(() => store.cfg.value);
const o = computed(() => c.value.outbound || {});
const nodes = computed(() => c.value.nodes || []);

function updateOutbound(key, value) {
  (c.value.outbound ??= {})[key] = value;
}

const nodeKeys = new WeakMap();
let nextNodeKey = 1;
function nodeKey(node) {
  if (!node || typeof node !== "object") return String(node);
  let id = nodeKeys.get(node);
  if (!id) {
    id = `xnode-${nextNodeKey++}`;
    nodeKeys.set(node, id);
  }
  return id;
}

const activeTab = computed({
  get: () => store.currentTab("xray-outbounds", "outbounds"),
  set: (v) => store.setTab("xray-outbounds", v),
});

const outboundTabs = computed(() => [
  ["outbounds", t("出站与基础策略", "Outbounds & Policies")],
  ["balancers", t("负载均衡 · Balancers", "Load Balancers")],
]);

const subNameMap = computed(
  () =>
    new Map(
      (store.state.project.subscriptions || []).map((s) => [
        s.id,
        String(s.name || "").trim() || t("未命名订阅", "Untitled Subscription"),
      ]),
    ),
);

function balancerPreview(b) {
  const selectedSubs = Array.isArray(b.includeSubscriptions)
    ? b.includeSubscriptions
    : b.includeNodes
      ? [SUBSCRIPTION_ALL_ID]
      : [];
  const subLabel = selectedSubs.includes(SUBSCRIPTION_ALL_ID)
    ? t("全部节点", "All Nodes")
    : selectedSubs
        .map((id) =>
          id === SUBSCRIPTION_MANUAL_ID
            ? t("手动导入节点", "Manually Imported Nodes")
            : subNameMap.value.get(id) || t("已删除订阅", "Deleted Subscription"),
        )
        .join(", ");
  const selectorText = String(b.selector || "").trim().replace(/\s+/g, ", ");
  return [b.strategy || "random", subLabel, selectorText].filter(Boolean).join(" · ");
}

const balancerAddPos = computed(() =>
  store.addPosition("balancers", (c.value.balancers || []).length, 0),
);
const balancerEntries = computed(() =>
  withAddRow(c.value.balancers || [], balancerAddPos.value, (b, idx) => b.id ?? idx).map(
    (entry) => {
      if (entry.isAdd) return entry;
      const b = entry.item;
      return {
        ...entry,
        enabled: isEntryEnabled(c.value, "balancers", b, entry.idx),
        displayName: String(b.tag || "").trim() || t("负载均衡器", "Load Balancer"),
        preview: balancerPreview(b),
      };
    },
  ),
);

function formatHostPort(address, port) {
  const host = String(address || "").trim();
  if (!host) return "";
  if (!port) return host;
  return host.includes(":") && !host.startsWith("[") ? `[${host}]:${port}` : `${host}:${port}`;
}

function nodeEndpoint(node) {
  const s = node?.settings;
  if (!s || typeof s !== "object") return "";
  if (node.protocol === "wireguard" || s.peers?.[0]?.endpoint) {
    return String(s.peers?.[0]?.endpoint || "").trim();
  }
  if (typeof s.address === "string" && s.address.trim()) {
    return formatHostPort(s.address, s.port);
  }
  const target = s.vnext?.[0] || s.servers?.[0];
  if (target?.address) {
    return formatHostPort(target.address, target.port);
  }
  return "";
}

function nodeSummary(node) {
  const addr = nodeEndpoint(node);
  const net = node.streamSettings?.network;
  const sec = node.streamSettings?.security;
  return [node.protocol, addr, net, sec && sec !== "none" ? sec : ""]
    .filter(Boolean)
    .join(" · ");
}

const finalRules = computed(() => o.value.finalRules || []);

const proxyProtocolOptions = computed(() => [
  ["0", t("禁用", "Off")],
  ["1", "v1"],
  ["2", "v2"],
]);

const finalRuleActionOptions = computed(() => [
  ["block", t("拦截 · block", "Block")],
  ["allow", t("放行 · allow", "Allow")],
]);

const finalRuleNetworkOptions = computed(() => [
  ["any", t("全部", "Any")],
  ["tcp", "tcp"],
  ["udp", "udp"],
  ["tcp,udp", "tcp,udp"],
]);

function addFinalRule() {
  const list = ((c.value.outbound ??= {}).finalRules ??= []);
  list.push(newXrayFinalRule());
  store.save({ markCustom: true });
}

function deleteFinalRule(idx) {
  c.value.outbound?.finalRules?.splice(idx, 1);
  store.save({ markCustom: true });
}

function deleteXrayNode(index) {
  c.value.nodes?.splice(index, 1);
  store.clearClientManualText("xray");
  store.save({ markCustom: true });
}
</script>

<template>
  <div class="space-y-4">
    <SectionHeader :title="t('代理出站', 'Outbounds')">
      <template #actions>
        <UiButton
          variant="soft-primary"
          size="sm"
          @click="store.openModal('nodes', t('导入节点', 'Import Nodes'), { mode: 'import' })"
        >
          <UiIcon name="plus" :size="14" />
          <span>{{ t('导入出站', 'Import Outbounds') }}</span>
        </UiButton>
      </template>
    </SectionHeader>

    <UiTabs
      v-model="activeTab"
      :aria-label="t('Xray 出站配置', 'Xray outbound settings')"
      :tabs="outboundTabs"
    />

    <Transition name="subgraft-tab" mode="out-in">
      <!-- Balancers tab -->
      <div v-if="activeTab === 'balancers'" key="balancers" class="flex flex-col gap-2">
        <UiEntryList class="flex flex-col gap-2">
          <template v-for="entry in balancerEntries" :key="entry.key">
            <UiAddRow
              v-if="entry.isAdd"
              sort-zone="balancers"
              :add-index="balancerAddPos"
              :aria-label="t('添加负载均衡器', 'Add load balancer')"
              @add="store.addBalancer(balancerAddPos)"
            />

            <UiEntryCard
              v-else
              kind="balancers"
              :item-id="entry.item.id ?? entry.idx"
              :name="entry.displayName"
              :preview="entry.preview"
              :disabled="!entry.enabled"
              sort-zone="balancers"
              :sort-index="entry.idx"
            >
              <template #controls>
                <UiSwitch
                  :model-value="entry.enabled"
                  :label="t('启用条目', 'Enable entry')"
                  @update:model-value="store.toggleEntryEnabled('balancers', entry.item, entry.idx, $event)"
                />
                <UiButton
                  variant="danger"
                  size="xs"
                  icon-only
                  :title="t('删除', 'Delete')"
                  :aria-label="t('删除负载均衡器', 'Delete load balancer')"
                  @click="store.deleteBalancer(entry.idx)"
                >
                  <UiIcon name="trash" :size="14" />
                </UiButton>
              </template>

              <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <UiField
                  :label="t('标签 · tag', 'Tag')"
                  :model-value="entry.item.tag"
                  :placeholder="t('例如 balancer-proxy', 'e.g. balancer-proxy')"
                  @update:model-value="entry.item.tag = $event"
                  @typing="store.saveTyping(`bal-tag:${entry.item.id}`, { markCustom: true })"
                  @commit="store.endEditGroup()"
                />
                <UiField
                  :label="t('回退标签 · fallbackTag（可选）', 'Fallback Tag (Optional)')"
                  :model-value="entry.item.fallbackTag"
                  :placeholder="t('全部不可用时的出站标签', 'Outbound tag when all targets are unavailable')"
                  @update:model-value="entry.item.fallbackTag = $event"
                  @typing="store.saveTyping(`bal-fb:${entry.item.id}`, { markCustom: true })"
                  @commit="store.endEditGroup()"
                />
                <UiField
                  :label="t('调度策略 · strategy', 'Balancing Strategy')"
                  :model-value="entry.item.strategy || 'random'"
                  :options="['random', 'roundRobin', 'leastPing', 'leastLoad']"
                  inline
                  compact
                  @update:model-value="entry.item.strategy = $event"
                  @commit="store.save({ markCustom: true })"
                />
                <UiField
                  :label="t('匹配出站前缀 · selector（每行一个）', 'Matched Outbound Prefixes (one per line)')"
                  :model-value="entry.item.selector"
                  area
                  :rows="2"
                  wide
                  :placeholder="t('可直接添加指定前缀的出站', 'Match outbounds with these tag prefixes')"
                  @update:model-value="entry.item.selector = $event"
                  @typing="store.saveTyping(`bal-sel:${entry.item.id}`, { markCustom: true })"
                  @commit="store.endEditGroup()"
                />
              </div>
              <GroupSubscriptionsEditor :group="entry.item" :group-index="entry.idx" />
            </UiEntryCard>
          </template>
        </UiEntryList>

        <Transition name="subgraft-fade">
          <div
            v-if="!(c.balancers || []).length"
            class="subgraft-empty"
          >
            {{ t('还没有负载均衡器。使用 leastPing / leastLoad 时，请在「常规设置」中启用节点连接观测。', 'No load balancers yet. When using leastPing or leastLoad, enable Connection Observatory in General.') }}
          </div>
        </Transition>
      </div>

      <!-- Outbounds tab -->
      <div v-else key="outbounds" class="space-y-3.5">
        <UiPanel :title="t(`代理出站节点 · ${nodes.length}`, `Proxy Outbounds · ${nodes.length}`)" raw-title>
          <div>
            <UiEntryList
              tag="ul"
              :class="[
                'm-0 list-none p-0',
                nodes.length ? 'subgraft-subcard rounded-lg' : '',
              ]"
            >
              <li
                v-for="(node, idx) in nodes"
                :key="nodeKey(node)"
                :class="[
                  'flex items-center gap-3 px-3 py-2',
                  idx > 0 ? 'border-t border-line-subtle' : '',
                ]"
              >
                <UiIcon name="network" :size="15" class="text-accent" />
                <div class="min-w-0 flex-1">
                  <strong class="block truncate text-sm font-medium text-ink-strong">
                    {{ node.tag || t("未命名出站", "Unnamed Outbound") }}
                  </strong>
                  <small class="block truncate font-mono text-xs text-muted">
                    {{ nodeSummary(node) }}
                  </small>
                </div>
                <UiButton
                  variant="danger"
                  size="xs"
                  icon-only
                  :title="t('删除出站', 'Delete outbound')"
                  :aria-label="t('删除出站', 'Delete outbound')"
                  @click="deleteXrayNode(idx)"
                >
                  <UiIcon name="trash" :size="14" />
                </UiButton>
              </li>
            </UiEntryList>
            <Transition name="subgraft-fade" mode="out-in">
              <p v-if="nodes.length" key="hint" class="mt-2.5 text-xs text-muted">
                {{ t('首个代理出站将作为 Xray 默认出站（PROXY）。可在「订阅发布」刷新订阅，或点击右上角导入原生 JSON 出站。', 'The first proxy outbound is used as Xray\'s default outbound (PROXY). Refresh subscriptions in Publish, or click Import Outbounds in the top-right corner to paste native JSON.') }}
              </p>
              <div
                v-else
                key="empty"
                class="subgraft-subcard rounded-lg border-dashed py-8 text-center text-xs text-muted"
              >
                {{ t('尚无代理出站节点。可在「订阅发布」添加订阅自动转换，或点击右上角「导入出站」粘贴原生 Xray JSON。', 'No proxy outbound nodes yet. Add a subscription in Publish for automatic conversion, or click "Import Outbounds" in the top-right corner to paste native Xray JSON.') }}
              </div>
            </Transition>
          </div>
        </UiPanel>

        <UiPanel :title="t('直连出站 · DIRECT (freedom)', 'Direct Outbound')">
          <UiField
            :label="t('目标地址解析策略 · domainStrategy', 'Domain Resolution Strategy')"
            :model-value="o.directDomainStrategy || 'AsIs'"
            :options="[
              ['AsIs', 'AsIs'],
              ['UseIP', 'UseIP'],
              ['UseIPv4', 'UseIPv4'],
              ['UseIPv6', 'UseIPv6'],
            ]"
            inline
            @update:model-value="updateOutbound('directDomainStrategy', $event)"
            @commit="store.save({ markCustom: true })"
          />
          <UiField
            :label="t('PROXY Protocol · proxyProtocol', 'PROXY Protocol')"
            :model-value="String(o.directProxyProtocol ?? 0)"
            :options="proxyProtocolOptions"
            inline
            @update:model-value="updateOutbound('directProxyProtocol', Number($event))"
            @commit="store.save({ markCustom: true })"
          />

          <UiDisclosure disclosure-key="xray-direct-fragment" :title="t('TCP / TLS 分片抗干扰 · finalmask.tcp', 'TCP / TLS Fragmentation · finalmask.tcp')">
            <p class="text-xs text-muted">
              {{ t('通过 streamSettings.finalmask.tcp 对直连 TCP / TLS 握手包进行分片。', 'Fragments direct TCP/TLS handshake packets via streamSettings.finalmask.tcp.') }}
            </p>
            <UiToggleRow
              :label="t('启用直连分片', 'Enable Direct Fragmentation')"
              :model-value="Boolean(o.fragmentEnabled)"
              @update:model-value="updateOutbound('fragmentEnabled', $event); store.save({ markCustom: true })"
            />
            <div class="subgraft-collapse" :data-open="o.fragmentEnabled ? 'true' : 'false'">
              <div class="subgraft-collapse-inner" :inert="!o.fragmentEnabled">
                <div class="grid grid-cols-1 gap-x-4 gap-y-2.5 px-0.5 pt-2 pb-1 sm:grid-cols-2">
                  <UiField
                    :label="t('分片包范围 · packets', 'Packet Range')"
                    :model-value="o.fragmentPackets || 'tlshello'"
                    :options="['tlshello', '1-3', '1-5']"
                    inline
                    @update:model-value="updateOutbound('fragmentPackets', $event)"
                    @commit="store.save({ markCustom: true })"
                  />
                  <UiField
                    :label="t('分片长度（字节）· length', 'Fragment Length (bytes)')"
                    :model-value="o.fragmentLength ?? '100-200'"
                    placeholder="100-200"
                    @update:model-value="updateOutbound('fragmentLength', $event)"
                    @typing="store.saveTyping('out.fragLen', { markCustom: true })"
                    @commit="store.endEditGroup()"
                  />
                  <UiField
                    :label="t('分片间隔（毫秒）· interval', 'Fragment Interval (ms)')"
                    :model-value="o.fragmentInterval ?? '10-20'"
                    placeholder="10-20"
                    @update:model-value="updateOutbound('fragmentInterval', $event)"
                    @typing="store.saveTyping('out.fragInt', { markCustom: true })"
                    @commit="store.endEditGroup()"
                  />
                </div>
              </div>
            </div>
          </UiDisclosure>

          <UiDisclosure disclosure-key="xray-direct-final-rules" :title="t('出站防火墙规则 · finalRules', 'Outbound Firewall Rules · finalRules')">
            <div class="flex items-center justify-between gap-2">
              <p class="text-xs text-muted">
                {{ t('在直连拨号前按协议、目标端口与 IP 进行放行或拦截（例如服务端封禁 SMTP 端口）。', 'Allow or block direct connections by network, port, and IP before dialing (e.g. blocking SMTP ports on servers).') }}
              </p>
              <UiButton variant="soft-primary" size="xs" @click="addFinalRule">
                <UiIcon name="plus" :size="13" />
                <span>{{ t('添加规则', 'Add Rule') }}</span>
              </UiButton>
            </div>

            <div v-if="!finalRules.length" class="subgraft-subcard rounded-lg border-dashed py-4 text-center text-xs text-muted">
              {{ t('暂无出站防火墙规则。', 'No outbound firewall rules yet.') }}
            </div>

            <div v-else class="space-y-2">
              <div
                v-for="(r, idx) in finalRules"
                :key="r.id ?? idx"
                class="subgraft-subcard space-y-2.5 rounded-lg p-3"
              >
                <div class="flex items-center justify-between gap-2">
                  <span class="truncate text-xs font-medium text-muted">
                    {{ t(`规则 #${idx + 1}`, `Rule #${idx + 1}`) }}
                  </span>
                  <UiButton
                    variant="danger"
                    size="xs"
                    icon-only
                    :title="t('删除规则', 'Delete rule')"
                    :aria-label="t('删除规则', 'Delete rule')"
                    @click="deleteFinalRule(idx)"
                  >
                    <UiIcon name="trash" :size="13" />
                  </UiButton>
                </div>

                <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <UiField
                    :label="t('动作 · action', 'Action')"
                    :model-value="r.action || 'block'"
                    :options="finalRuleActionOptions"
                    inline
                    compact
                    @update:model-value="r.action = $event"
                    @commit="store.save({ markCustom: true })"
                  />
                  <UiField
                    :label="t('协议 · network', 'Network')"
                    :model-value="r.network || ''"
                    :options="finalRuleNetworkOptions"
                    omit-value="any"
                    inline
                    compact
                    @update:model-value="r.network = $event"
                    @commit="store.save({ markCustom: true })"
                  />
                  <UiField
                    :label="t('端口 · port', 'Port')"
                    :model-value="r.port"
                    placeholder="25,465,587"
                    @update:model-value="r.port = $event"
                    @typing="store.saveTyping(`out.frPort:${r.id ?? idx}`, { markCustom: true })"
                    @commit="store.endEditGroup()"
                  />
                  <UiField
                    v-if="r.action !== 'allow'"
                    :label="t('拦截延迟 · blockDelay（可选）', 'Block Delay (Optional)')"
                    :model-value="r.blockDelay"
                    placeholder="500ms"
                    @update:model-value="r.blockDelay = $event"
                    @typing="store.saveTyping(`out.frDelay:${r.id ?? idx}`, { markCustom: true })"
                    @commit="store.endEditGroup()"
                  />
                  <UiField
                    :label="t('目标 IP / CIDR · ip（每行一个）', 'Target IP / CIDR (one per line)')"
                    :model-value="r.ip"
                    area
                    :rows="2"
                    wide
                    placeholder="geoip:private"
                    @update:model-value="r.ip = $event"
                    @typing="store.saveTyping(`out.frIp:${r.id ?? idx}`, { markCustom: true })"
                    @commit="store.endEditGroup()"
                  />
                </div>
              </div>
            </div>
          </UiDisclosure>
        </UiPanel>

        <UiPanel :title="t('拦截出站 · REJECT (blackhole)', 'Reject Outbound')" header-only>
          <template #action>
            <UiSegmented
              :model-value="o.rejectResponse || 'none'"
              :options="['none', 'http']"
              :label="t('拦截响应类型 · response.type', 'Reject Response Type')"
              @update:model-value="updateOutbound('rejectResponse', $event); store.save({ markCustom: true })"
            />
          </template>
        </UiPanel>

        <UiPanel
          :title="t('Mux 多路复用 · mux', 'Mux Multiplexing')"
          collapsible
          :open="Boolean(o.muxEnabled)"
          :note="t('为未单独配置 mux 的代理节点统一附加多路复用参数（Vision/Reality 节点通常无需开启）。', 'Applies multiplexing settings to proxy nodes without custom mux config (typically unnecessary for Vision/Reality).')"
        >
          <template #action>
            <UiSwitch
              :model-value="Boolean(o.muxEnabled)"
              :label="t('为代理出站启用 Mux', 'Enable Mux for proxy outbounds')"
              @update:model-value="updateOutbound('muxEnabled', $event); store.save({ markCustom: true })"
            />
          </template>
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <UiField
              :label="t('最大并发数 · concurrency', 'Max Concurrency')"
              :model-value="o.muxConcurrency ?? 8"
              type="number"
              @update:model-value="updateOutbound('muxConcurrency', $event)"
              @typing="store.saveTyping('out.muxC', { markCustom: true })"
              @commit="store.endEditGroup()"
            />
            <UiField
              :label="t('XUDP 并发数 · xudpConcurrency', 'XUDP Concurrency')"
              :model-value="o.xudpConcurrency ?? 16"
              type="number"
              @update:model-value="updateOutbound('xudpConcurrency', $event)"
              @typing="store.saveTyping('out.xudpC', { markCustom: true })"
              @commit="store.endEditGroup()"
            />
            <UiField
              :label="t('UDP 443 流量处理 · xudpProxyUDP443', 'UDP 443 Handling')"
              :model-value="o.xudpProxyUDP443 || 'reject'"
              :options="['reject', 'allow', 'skip']"
              inline
              @update:model-value="updateOutbound('xudpProxyUDP443', $event)"
              @commit="store.save({ markCustom: true })"
            />
          </div>
        </UiPanel>

        <NativeExtensionsPanel section-key="groups" :title="t('代理出站', 'Outbounds')" />
      </div>
    </Transition>
  </div>
</template>
