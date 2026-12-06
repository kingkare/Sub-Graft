<script setup>
import { computed } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import { entryStateKey, isEntryEnabled } from "@/shared/model.js";
import UiPanel from "@/components/ui/UiPanel.vue";
import UiEntryCard from "@/components/ui/UiEntryCard.vue";
import UiEntryList from "@/components/ui/UiEntryList.vue";
import UiSwitch from "@/components/ui/UiSwitch.vue";
import UiToggleRow from "@/components/ui/UiToggleRow.vue";
import UiField from "@/components/ui/UiField.vue";

const store = useSubGraft();
const { t } = useI18n();
const c = computed(() => store.cfg.value);
const i = computed(() => c.value.inbound);
const order = computed(
  () => store.state.project.uiOrder.xray?.inboundEntries || ["socks", "http", "tun", "dns"],
);

function isBuiltinEnabled(entryName, field) {
  return Boolean(i.value?.[field]) && isEntryEnabled(c.value, "inbound.entries", entryName);
}

const builtinEnabled = computed(() => ({
  socks: isBuiltinEnabled("socks", "socks"),
  http: isBuiltinEnabled("http", "http"),
  tun: isBuiltinEnabled("tun", "tun"),
  dns: isBuiltinEnabled("dns", "dnsInbound"),
}));

function setBuiltinToggle(field, entryName, checked) {
  const next = Boolean(checked);
  i.value[field] = next;
  const key = entryStateKey("inbound.entries", entryName);
  if (c.value.entryEnabled && Object.hasOwn(c.value.entryEnabled, key)) {
    delete c.value.entryEnabled[key];
  }
  store.save({ markCustom: true });
}
</script>

<template>
  <UiPanel
    :title="t('内置入站 · inbounds', 'Built-in Inbounds')"
    :note="t('拖动条目可调整入站顺序。', 'Drag entries to reorder inbounds.')"
    list
  >
    <UiEntryList class="flex flex-col gap-2">
      <template v-for="(entry, idx) in order">
        <!-- SOCKS5 -->
        <UiEntryCard
          v-if="entry === 'socks'"
          key="socks"
          kind="inbound.entries"
          item-id="socks"
          :name="t('SOCKS5 入站', 'SOCKS5 Inbound')"
          type-badge="socks"
          :preview="`${i.socksTag || 'socks-in'} · ${i.socksListen}:${i.socksPort}${builtinEnabled.socks ? '' : t(' · 未启用', ' · Disabled')}`"
          :disabled="!builtinEnabled.socks"
          sort-zone="inbound.entries"
          :sort-index="idx"
        >
          <template #controls>
            <UiSwitch :model-value="builtinEnabled.socks" :label="t('启用 SOCKS5 入站', 'Enable SOCKS5 inbound')" @update:model-value="setBuiltinToggle('socks', 'socks', $event)" />
          </template>
          <p class="text-xs text-muted">{{ t('本机 SOCKS5 代理端口，支持 TCP 与 UDP 转发。', 'Local SOCKS5 proxy port supporting TCP and UDP relay.') }}</p>
          <div class="subgraft-collapse" :data-open="builtinEnabled.socks ? 'true' : 'false'">
            <div class="subgraft-collapse-inner" :inert="!builtinEnabled.socks">
              <div class="space-y-2.5 px-0.5 pb-1">
                <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <UiField :label="t('标签 · tag', 'Tag')" :model-value="i.socksTag ?? 'socks-in'" placeholder="socks-in" @update:model-value="i.socksTag = $event" @typing="store.saveTyping('xi.st', { markCustom: true })" @commit="store.endEditGroup()" />
                  <UiField :label="t('监听地址 · listen', 'Listen Address')" :model-value="i.socksListen" placeholder="127.0.0.1" @update:model-value="i.socksListen = $event" @typing="store.saveTyping('xi.sl', { markCustom: true })" @commit="store.endEditGroup()" />
                  <UiField :label="t('端口 · port', 'Port')" :model-value="i.socksPort" type="number" placeholder="10808" @update:model-value="i.socksPort = $event" @typing="store.saveTyping('xi.sp', { markCustom: true })" @commit="store.endEditGroup()" />
                  <UiField :label="t('认证方式 · auth', 'Authentication')" :model-value="i.socksAuth || 'noauth'" :options="['noauth', 'password']" inline compact @update:model-value="i.socksAuth = $event" @commit="store.save({ markCustom: true })" />
                </div>
                <div class="subgraft-collapse" :data-open="i.socksAuth === 'password' ? 'true' : 'false'">
                  <div class="subgraft-collapse-inner" :inert="i.socksAuth !== 'password'">
                    <div class="grid grid-cols-1 gap-3 px-0.5 pb-1 sm:grid-cols-2">
                      <UiField :label="t('用户名', 'Username')" :model-value="i.socksUsername" sensitive @update:model-value="i.socksUsername = $event" @typing="store.saveTyping('xi.su', { markCustom: true })" @commit="store.endEditGroup()" />
                      <UiField :label="t('密码', 'Password')" :model-value="i.socksPassword" type="password" sensitive @update:model-value="i.socksPassword = $event" @typing="store.saveTyping('xi.spw', { markCustom: true })" @commit="store.endEditGroup()" />
                    </div>
                  </div>
                </div>
                <UiToggleRow :label="t('允许 UDP 转发 · udp', 'Allow UDP Relay')" :model-value="i.socksUdp !== false" @update:model-value="i.socksUdp = $event; store.save({ markCustom: true })" />
              </div>
            </div>
          </div>
        </UiEntryCard>

        <!-- HTTP -->
        <UiEntryCard
          v-else-if="entry === 'http'"
          key="http"
          kind="inbound.entries"
          item-id="http"
          :name="t('HTTP 入站', 'HTTP Inbound')"
          type-badge="http"
          :preview="`${i.httpTag || 'http-in'} · ${i.httpListen}:${i.httpPort}${builtinEnabled.http ? '' : t(' · 未启用', ' · Disabled')}`"
          :disabled="!builtinEnabled.http"
          sort-zone="inbound.entries"
          :sort-index="idx"
        >
          <template #controls>
            <UiSwitch :model-value="builtinEnabled.http" :label="t('启用 HTTP 入站', 'Enable HTTP inbound')" @update:model-value="setBuiltinToggle('http', 'http', $event)" />
          </template>
          <p class="text-xs text-muted">{{ t('本机 HTTP / HTTPS 代理端口。', 'Local HTTP / HTTPS proxy port.') }}</p>
          <div class="subgraft-collapse" :data-open="builtinEnabled.http ? 'true' : 'false'">
            <div class="subgraft-collapse-inner" :inert="!builtinEnabled.http">
              <div class="space-y-2.5 px-0.5 pb-1">
                <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <UiField :label="t('标签 · tag', 'Tag')" :model-value="i.httpTag ?? 'http-in'" placeholder="http-in" @update:model-value="i.httpTag = $event" @typing="store.saveTyping('xi.ht', { markCustom: true })" @commit="store.endEditGroup()" />
                  <UiField :label="t('监听地址 · listen', 'Listen Address')" :model-value="i.httpListen" placeholder="127.0.0.1" @update:model-value="i.httpListen = $event" @typing="store.saveTyping('xi.hl', { markCustom: true })" @commit="store.endEditGroup()" />
                  <UiField :label="t('端口 · port', 'Port')" :model-value="i.httpPort" type="number" placeholder="10809" @update:model-value="i.httpPort = $event" @typing="store.saveTyping('xi.hp', { markCustom: true })" @commit="store.endEditGroup()" />
                  <UiField :label="t('认证用户名（可选）', 'Username (Optional)')" :model-value="i.httpUsername" sensitive @update:model-value="i.httpUsername = $event" @typing="store.saveTyping('xi.hu', { markCustom: true })" @commit="store.endEditGroup()" />
                  <UiField :label="t('认证密码', 'Password')" :model-value="i.httpPassword" type="password" sensitive @update:model-value="i.httpPassword = $event" @typing="store.saveTyping('xi.hpw', { markCustom: true })" @commit="store.endEditGroup()" />
                </div>
                <UiToggleRow :label="t('允许透明代理 · allowTransparent', 'Allow Transparent Proxy')" :model-value="Boolean(i.httpAllowTransparent)" @update:model-value="i.httpAllowTransparent = $event; store.save({ markCustom: true })" />
              </div>
            </div>
          </div>
        </UiEntryCard>

        <!-- TUN -->
        <UiEntryCard
          v-else-if="entry === 'tun'"
          key="tun"
          kind="inbound.entries"
          item-id="tun"
          :name="t('TUN 虚拟网卡', 'TUN Interface')"
          type-badge="tun"
          :preview="`${i.tunTag || 'tun-in'} · ${i.tunName || 'xray0'}${builtinEnabled.tun ? '' : t(' · 未启用', ' · Disabled')}`"
          :disabled="!builtinEnabled.tun"
          sort-zone="inbound.entries"
          :sort-index="idx"
        >
          <template #controls>
            <UiSwitch :model-value="builtinEnabled.tun" :label="t('启用 TUN 入站', 'Enable TUN inbound')" @update:model-value="setBuiltinToggle('tun', 'tun', $event)" />
          </template>
          <p class="text-xs text-muted">{{ t('运行 Xray 客户端时需要管理员 / root 网络权限。', 'Requires administrator or root network privileges when running Xray.') }}</p>
          <div class="subgraft-collapse" :data-open="builtinEnabled.tun ? 'true' : 'false'">
            <div class="subgraft-collapse-inner" :inert="!builtinEnabled.tun">
              <div class="space-y-2.5 px-0.5 pb-1">
                <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <UiField :label="t('标签 · tag', 'Tag')" :model-value="i.tunTag ?? 'tun-in'" placeholder="tun-in" @update:model-value="i.tunTag = $event" @typing="store.saveTyping('xi.tt', { markCustom: true })" @commit="store.endEditGroup()" />
                  <UiField :label="t('网卡名称 · name', 'Interface Name')" :model-value="i.tunName" placeholder="xray0" @update:model-value="i.tunName = $event" @typing="store.saveTyping('xi.tn', { markCustom: true })" @commit="store.endEditGroup()" />
                  <UiField label="MTU" :model-value="i.tunMtu ?? 1500" type="number" placeholder="1500" @update:model-value="i.tunMtu = $event" @typing="store.saveTyping('xi.tm', { markCustom: true })" @commit="store.endEditGroup()" />
                  <UiField :label="t('描述 · desc', 'Description')" :model-value="i.tunDesc" :placeholder="t('可选网卡描述', 'Optional interface description')" @update:model-value="i.tunDesc = $event" @typing="store.saveTyping('xi.tdesc', { markCustom: true })" @commit="store.endEditGroup()" />
                  <UiField :label="t('网关地址 · gateway（每行一个）', 'Gateway Addresses (one per line)')" :model-value="i.tunGateway" area :rows="2" placeholder="172.19.0.1/30" @update:model-value="i.tunGateway = $event" @typing="store.saveTyping('xi.tg', { markCustom: true })" @commit="store.endEditGroup()" />
                  <UiField :label="t('网卡 DNS · dns（每行一个）', 'Interface DNS (one per line)')" :model-value="i.tunDns" area :rows="2" placeholder="172.19.0.2" @update:model-value="i.tunDns = $event" @typing="store.saveTyping('xi.td', { markCustom: true })" @commit="store.endEditGroup()" />
                  <UiField :label="t('自动系统路由表 · autoSystemRoutingTable', 'Auto System Routing Table')" :model-value="i.tunAutoSystemRoutingTable" area :rows="2" :placeholder="'0.0.0.0/0\n::/0'" @update:model-value="i.tunAutoSystemRoutingTable = $event" @typing="store.saveTyping('xi.tart', { markCustom: true })" @commit="store.endEditGroup()" />
                  <UiField :label="t('Windows 防泄露 · autoSystemWfpBlockLeak', 'Windows WFP Leak Block')" :model-value="i.tunAutoSystemWfpBlockLeak" area :rows="2" placeholder="dns" @update:model-value="i.tunAutoSystemWfpBlockLeak = $event" @typing="store.saveTyping('xi.twfp', { markCustom: true })" @commit="store.endEditGroup()" />
                  <UiField :label="t('自动出站网卡 · autoOutboundsInterface', 'Auto Outbound Interface')" :model-value="i.tunAutoOutboundsInterface" wide :placeholder="t('留空自动选择', 'Leave empty for auto-detect')" @update:model-value="i.tunAutoOutboundsInterface = $event" @typing="store.saveTyping('xi.taoi', { markCustom: true })" @commit="store.endEditGroup()" />
                </div>
                <UiToggleRow :label="t('自动接管系统 DNS · autoSystemDnsToGateway', 'Route System DNS to Gateway')" :model-value="Boolean(i.tunAutoSystemDns)" @update:model-value="i.tunAutoSystemDns = $event; store.save({ markCustom: true })" />
              </div>
            </div>
          </div>
        </UiEntryCard>

        <!-- DNS inbound -->
        <UiEntryCard
          v-else
          key="dns"
          kind="inbound.entries"
          item-id="dns"
          :name="t('本地 DNS 入站', 'Local DNS Inbound')"
          type-badge="tunnel"
          :preview="`${i.dnsTag || 'dns-in'} · ${i.dnsListen}:${i.dnsPort}${builtinEnabled.dns ? '' : t(' · 未启用', ' · Disabled')}`"
          :disabled="!builtinEnabled.dns"
          sort-zone="inbound.entries"
          :sort-index="idx"
        >
          <template #controls>
            <UiSwitch :model-value="builtinEnabled.dns" :label="t('启用本地 DNS 隧道入站', 'Enable local DNS inbound')" @update:model-value="setBuiltinToggle('dnsInbound', 'dns', $event)" />
          </template>
          <p class="text-xs text-muted">{{ t('将发往本机 DNS 端口的查询转发到 Xray 内置 dns-out（FakeDNS 常用）。', 'Forwards queries sent to the local DNS port into Xray\'s built-in DNS outbound (commonly used with FakeDNS).') }}</p>
          <div class="subgraft-collapse" :data-open="builtinEnabled.dns ? 'true' : 'false'">
            <div class="subgraft-collapse-inner" :inert="!builtinEnabled.dns">
              <div class="grid grid-cols-1 gap-3 px-0.5 pb-1 sm:grid-cols-2">
                <UiField :label="t('标签 · tag', 'Tag')" :model-value="i.dnsTag ?? 'dns-in'" placeholder="dns-in" @update:model-value="i.dnsTag = $event" @typing="store.saveTyping('xi.dt', { markCustom: true })" @commit="store.endEditGroup()" />
                <UiField :label="t('监听地址 · listen', 'Listen Address')" :model-value="i.dnsListen" placeholder="127.0.0.1" @update:model-value="i.dnsListen = $event" @typing="store.saveTyping('xi.dl', { markCustom: true })" @commit="store.endEditGroup()" />
                <UiField :label="t('监听端口 · port', 'Listen Port')" :model-value="i.dnsPort ?? 1053" type="number" placeholder="1053" @update:model-value="i.dnsPort = $event" @typing="store.saveTyping('xi.dp', { markCustom: true })" @commit="store.endEditGroup()" />
                <UiField :label="t('目标 DNS · address', 'Target DNS Address')" :model-value="i.dnsAddress" placeholder="1.1.1.1" @update:model-value="i.dnsAddress = $event" @typing="store.saveTyping('xi.da', { markCustom: true })" @commit="store.endEditGroup()" />
                <UiField :label="t('目标端口', 'Target Port')" :model-value="i.dnsTargetPort ?? 53" type="number" placeholder="53" @update:model-value="i.dnsTargetPort = $event" @typing="store.saveTyping('xi.dtp', { markCustom: true })" @commit="store.endEditGroup()" />
                <UiField :label="t('传输协议 · network', 'Transport Protocol')" :model-value="i.dnsNetwork || 'tcp,udp'" :options="['tcp,udp', 'udp', 'tcp']" inline compact @update:model-value="i.dnsNetwork = $event" @commit="store.save({ markCustom: true })" />
              </div>
            </div>
          </div>
        </UiEntryCard>
      </template>
    </UiEntryList>
  </UiPanel>
</template>
