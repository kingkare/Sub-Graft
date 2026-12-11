<script setup>
import { computed } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import { isSingboxLx } from "@/shared/model.js";
import { singboxDomainResolverTag } from "@/shared/compiler/shared.js";
import { networkStrategyOptions as getNetworkStrategyOptions } from "@/utils/singbox-options.js";
import { getSubComponent } from "@/utils/preload.js";
import UiField from "@/components/ui/UiField.vue";
import UiToggleRow from "@/components/ui/UiToggleRow.vue";
import UiDisclosure from "@/components/ui/UiDisclosure.vue";
import CodeEditor from "@/components/subgraft/CodeEditor.vue";

const props = defineProps({
  item: { type: Object, required: true },
  index: { type: Number, required: true },
  dnsServerOptions: { type: Array, default: () => [] },
});

const store = useSubGraft();
const { t } = useI18n();
const isLx = computed(() => isSingboxLx(store.state.project.client));
const SingboxLxOutboundFields = computed(() =>
  isLx.value ? getSubComponent("sub:groups:singbox-lx") : null,
);
const c = computed(() => store.cfg.value);

const networkStrategyOptions = computed(() => getNetworkStrategyOptions(t));

const networkOptions = computed(() => [
  ["tcp", t("tcp", "TCP")],
  ["udp", t("udp", "UDP")],
]);

const domainResolverTag = computed(() =>
  singboxDomainResolverTag(props.item.domainResolver),
);

function setDomainResolver(next) {
  const tag = String(next ?? "").trim();
  if (!tag) {
    props.item.domainResolver = "";
    return;
  }
  const current = props.item.domainResolver;
  props.item.domainResolver =
    current && typeof current === "object" && !Array.isArray(current)
      ? { ...current, server: tag }
      : tag;
}

const isCustom = computed(() => props.item.type === "custom");
const isDirect = computed(() => props.item.type === "direct");
const isChain = computed(() => isLx.value && props.item.type === "chain");
const isHysteria2 = computed(() => props.item.type === "hysteria2");
const hasLxOutboundPanel = computed(
  () =>
    isLx.value &&
    ["masque", "trusttunnel", "wireguard", "impair", "vless", "vmess", "trojan"].includes(
      props.item.type,
    ),
);

const obfsTypeOptions = computed(() => [
  ["none", t("禁用", "Off")],
  ["salamander", "Salamander"],
  ["gecko", "Gecko"],
]);

const bbrProfileOptions = computed(() => [
  ["default", t("默认", "Default")],
  ["standard", "standard"],
  ["conservative", "conservative"],
  ["aggressive", "aggressive"],
]);
const needsServer = computed(
  () => !["tor", "bridge", "tailcat", "impair", "chain"].includes(props.item.type),
);

const needsUserPass = computed(() =>
  ["socks", "http", "naive", "ssh", "trusttunnel"].includes(props.item.type),
);
const needsUuid = computed(() =>
  ["vmess", "vless", "tuic"].includes(props.item.type),
);
const needsMethod = computed(() => props.item.type === "shadowsocks");
const needsPasswordOnly = computed(() =>
  ["shadowsocks", "trojan", "hysteria2", "anytls", "shadowtls", "tuic"].includes(
    props.item.type,
  ),
);
const needsNetwork = computed(() =>
  [
    "socks",
    "shadowsocks",
    "vmess",
    "trojan",
    "vless",
    "hysteria",
    "hysteria2",
    "tuic",
    "trusttunnel",
  ].includes(props.item.type),
);

const detourOptions = computed(() => {
  const selfKey = String(props.item.id ?? props.index);
  const selfName = String(props.item.name || "").trim();
  const seen = new Set();
  const out = [];
  for (let i = 0; i < (c.value.groups || []).length; i++) {
    const group = c.value.groups[i];
    if (String(group.id ?? i) === selfKey) continue;
    const name = String(group.name || "").trim();
    if (name && name !== selfName && !seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  const current = String(props.item.detour || "").trim();
  if (current && !seen.has(current)) out.unshift(current);
  return out;
});
</script>

<template>
  <!-- sing-box custom JSON outbound -->
  <div v-if="isCustom" class="space-y-1.5">
    <span class="block text-sm font-medium text-ink">
      {{ t('自定义出站 JSON 对象', 'Custom Outbound JSON Object') }}
    </span>
    <CodeEditor
      :model-value="item.values || ''"
      format="json"
      scope="outbound"
      section="groups"
      :rows="6"
      @update:model-value="item.values = $event"
      @typing="store.saveTyping(`group-val:${item.id}`, { markCustom: true })"
    />
  </div>

  <!-- sing-box direct outbound with Dial Fields -->
  <template v-else-if="isDirect">
    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <UiField
        :label="t('出站 · detour', 'Outbound')"
        :model-value="item.detour || ''"
        :options="detourOptions"
        dropdown
        clearable
        :placeholder="t('不经代理直接拨号', 'Dial directly without proxy')"
        @update:model-value="item.detour = $event"
        @commit="store.save({ markCustom: true })"
      />
      <UiField
        :label="t('域名解析器 · domain_resolver', 'Domain Resolver')"
        :model-value="domainResolverTag"
        :options="dnsServerOptions"
        dropdown
        clearable
        :placeholder="t('跟随路由默认', 'Follow route default')"
        @update:model-value="setDomainResolver($event)"
        @commit="store.save({ markCustom: true })"
      />
      <UiField
        :label="t('网络策略 · network_strategy', 'Network Strategy')"
        :model-value="item.networkStrategy || ''"
        :options="networkStrategyOptions"
        dropdown
        clearable
        :placeholder="t('默认 (default)', 'Default')"
        @update:model-value="item.networkStrategy = $event"
        @commit="store.save({ markCustom: true })"
      />
      <UiField
        :label="t('绑定网卡 · bind_interface', 'Bind Interface')"
        :model-value="item.bindInterface"
        :placeholder="t('留空自动选择', 'Auto-select if empty')"
        @update:model-value="item.bindInterface = $event"
        @typing="store.saveTyping(`group-bif:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
    </div>

    <UiDisclosure
      :disclosure-key="`group-dial-${item.id}`"
      :title="t('更多拨号参数 · Dial Fields', 'More Dial Options')"
    >
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <UiField
          :label="t('IPv4 绑定地址 · inet4_bind_address', 'IPv4 Bind Address')"
          :model-value="item.inet4BindAddress"
          :placeholder="t('例如 192.168.1.2', 'e.g. 192.168.1.2')"
          @update:model-value="item.inet4BindAddress = $event"
          @typing="store.saveTyping(`group-i4b:${item.id}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('IPv6 绑定地址 · inet6_bind_address', 'IPv6 Bind Address')"
          :model-value="item.inet6BindAddress"
          :placeholder="t('例如 ::1', 'e.g. ::1')"
          @update:model-value="item.inet6BindAddress = $event"
          @typing="store.saveTyping(`group-i6b:${item.id}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('连接超时 · connect_timeout', 'Connect Timeout')"
          :model-value="item.connectTimeout"
          :placeholder="t('例如 5s', 'e.g. 5s')"
          @update:model-value="item.connectTimeout = $event"
          @typing="store.saveTyping(`group-ct:${item.id}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('路由标记 · routing_mark', 'Routing Mark')"
          :model-value="item.routingMark"
          :placeholder="t('Linux 可选', 'Optional (Linux)')"
          @update:model-value="item.routingMark = $event"
          @typing="store.saveTyping(`group-rm:${item.id}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('保护路径 · protect_path', 'Protect Path')"
          :model-value="item.protectPath"
          :placeholder="t('Android 可选', 'Optional (Android)')"
          @update:model-value="item.protectPath = $event"
          @typing="store.saveTyping(`group-pp:${item.id}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('网络命名空间 · netns', 'Network Namespace')"
          :model-value="item.netns"
          :placeholder="t('Linux 可选', 'Optional (Linux)')"
          @update:model-value="item.netns = $event"
          @typing="store.saveTyping(`group-ns:${item.id}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('TCP 保活初始间隔 · tcp_keep_alive', 'TCP Keep-Alive Idle')"
          :model-value="item.tcpKeepAlive"
          :placeholder="t('例如 5m', 'e.g. 5m')"
          @update:model-value="item.tcpKeepAlive = $event"
          @typing="store.saveTyping(`group-tka:${item.id}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('TCP 保活探测间隔 · tcp_keep_alive_interval', 'TCP Keep-Alive Interval')"
          :model-value="item.tcpKeepAliveInterval"
          :placeholder="t('例如 75s', 'e.g. 75s')"
          @update:model-value="item.tcpKeepAliveInterval = $event"
          @typing="store.saveTyping(`group-tkai:${item.id}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('首选网络类型 · network_type', 'Preferred Network Type')"
          :model-value="item.networkType"
          :placeholder="t('例如 wifi, cellular', 'e.g. wifi, cellular')"
          @update:model-value="item.networkType = $event"
          @typing="store.saveTyping(`group-nt:${item.id}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('回退网络类型 · fallback_network_type', 'Fallback Network Type')"
          :model-value="item.fallbackNetworkType"
          :placeholder="t('例如 ethernet, other', 'e.g. ethernet, other')"
          @update:model-value="item.fallbackNetworkType = $event"
          @typing="store.saveTyping(`group-fnt:${item.id}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('回退延迟 · fallback_delay', 'Fallback Delay')"
          :model-value="item.fallbackDelay"
          inline
          wide
          narrow
          :placeholder="t('例如 300ms', 'e.g. 300ms')"
          @update:model-value="item.fallbackDelay = $event"
          @typing="store.saveTyping(`group-fd:${item.id}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
      </div>
      <UiToggleRow
        :label="t('TCP Fast Open · tcp_fast_open', 'TCP Fast Open')"
        :model-value="Boolean(item.tcpFastOpen)"
        @update:model-value="item.tcpFastOpen = $event; store.save({ markCustom: true })"
      />
      <UiToggleRow
        :label="t('TCP MultiPath · tcp_multi_path', 'TCP MultiPath')"
        :model-value="Boolean(item.tcpMultiPath)"
        @update:model-value="item.tcpMultiPath = $event; store.save({ markCustom: true })"
      />
      <UiToggleRow
        :label="t('UDP 分片 · udp_fragment', 'UDP Fragmentation')"
        :model-value="Boolean(item.udpFragment)"
        @update:model-value="item.udpFragment = $event; store.save({ markCustom: true })"
      />
      <UiToggleRow
        :label="t('复用地址 · reuse_addr', 'Reuse Address')"
        :model-value="Boolean(item.reuseAddr)"
        @update:model-value="item.reuseAddr = $event; store.save({ markCustom: true })"
      />
      <UiToggleRow
        :label="t('无端口绑定 · bind_address_no_port', 'Bind Address Without Port')"
        :model-value="Boolean(item.bindAddressNoPort)"
        @update:model-value="item.bindAddressNoPort = $event; store.save({ markCustom: true })"
      />
      <UiToggleRow
        :label="t('禁用 TCP Keep-Alive · disable_tcp_keep_alive', 'Disable TCP Keep-Alive')"
        :model-value="Boolean(item.disableTcpKeepAlive)"
        @update:model-value="item.disableTcpKeepAlive = $event; store.save({ markCustom: true })"
      />
    </UiDisclosure>
  </template>

  <!-- sing-box-lx proxy chain -->
  <component :is="SingboxLxOutboundFields" v-else-if="isChain && SingboxLxOutboundFields" :item="item" :index="index" />

  <!-- sing-box protocol outbounds -->
  <template v-else>
    <div
      v-if="needsServer || needsMethod || needsUuid || needsUserPass || needsPasswordOnly || needsNetwork"
      class="grid grid-cols-1 gap-3 sm:grid-cols-2"
    >
      <template v-if="needsServer">
        <UiField
          :label="item.type === 'wireguard' ? t('对端地址 · peers[0].address', 'Peer Address') : t('服务器地址 · server', 'Server Address')"
          :model-value="item.server"
          :placeholder="t('例如 example.com', 'e.g. example.com')"
          @update:model-value="item.server = $event"
          @typing="store.saveTyping(`group-srv:${item.id}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="item.type === 'wireguard' ? t('对端端口 · peers[0].port', 'Peer Port') : t('端口 · server_port', 'Server Port')"
          :model-value="item.serverPort"
          type="number"
          :placeholder="item.type === 'wireguard' ? '51820' : '443'"
          @update:model-value="item.serverPort = $event"
          @typing="store.saveTyping(`group-sp:${item.id}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
      </template>
      <UiField
        v-if="needsMethod"
        :label="t('加密方式 · method', 'Encryption Method')"
        :model-value="item.method"
        :placeholder="t('例如 2022-blake3-aes-128-gcm', 'e.g. 2022-blake3-aes-128-gcm')"
        @update:model-value="item.method = $event"
        @typing="store.saveTyping(`group-mth:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <UiField
        v-if="needsUuid"
        :label="t('UUID · uuid', 'UUID')"
        :model-value="item.uuid"
        sensitive
        placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
        @update:model-value="item.uuid = $event"
        @typing="store.saveTyping(`group-uuid:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <template v-if="needsUserPass">
        <UiField
          :label="item.type === 'ssh' ? t('用户名 · user', 'Username') : t('用户名 · username', 'Username')"
          :model-value="item.username"
          sensitive
          :placeholder="t('可选', 'Optional')"
          @update:model-value="item.username = $event"
          @typing="store.saveTyping(`group-usr:${item.id}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('密码 · password', 'Password')"
          :model-value="item.password"
          type="password"
          sensitive
          :placeholder="t('可选', 'Optional')"
          @update:model-value="item.password = $event"
          @typing="store.saveTyping(`group-pw:${item.id}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
      </template>
      <UiField
        v-else-if="needsPasswordOnly"
        :label="t('密码 · password', 'Password')"
        :model-value="item.password"
        type="password"
        sensitive
        :placeholder="t('填写连接密码', 'Enter password')"
        @update:model-value="item.password = $event"
        @typing="store.saveTyping(`group-pw:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <UiField
        v-if="needsNetwork"
        :label="t('传输网络 · network', 'Network')"
        :model-value="item.network || ''"
        :options="networkOptions"
        dropdown
        clearable
        :placeholder="t('默认 (tcp & udp)', 'Default (TCP & UDP)')"
        @update:model-value="item.network = $event"
        @commit="store.save({ markCustom: true })"
      />
    </div>

    <!-- Hysteria2 dedicated fields (sing-box 1.15) -->
    <div v-if="isHysteria2" class="space-y-3 border-t border-line-subtle pt-3">
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <UiField
          :label="t('端口跳跃列表 · server_ports', 'Port Hopping Ranges')"
          :model-value="item.serverPorts || ''"
          area
          :rows="2"
          wide
          :placeholder="t('每行或逗号分隔，例如 50000:51000', 'One per line or comma-separated, e.g. 50000:51000')"
          @update:model-value="item.serverPorts = $event"
          @typing="store.saveTyping(`group-hy-ports:${item.id}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('跳跃间隔 · hop_interval', 'Hop Interval')"
          :model-value="item.hopInterval || ''"
          placeholder="30s"
          @update:model-value="item.hopInterval = $event"
          @typing="store.saveTyping(`group-hy-hi:${item.id}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('最大跳跃间隔 · hop_interval_max', 'Max Hop Interval')"
          :model-value="item.hopIntervalMax || ''"
          placeholder="60s"
          @update:model-value="item.hopIntervalMax = $event"
          @typing="store.saveTyping(`group-hy-him:${item.id}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('上行带宽 (Mbps) · up_mbps', 'Uplink (Mbps)')"
          :model-value="item.upMbps ?? ''"
          type="number"
          placeholder="50"
          @update:model-value="item.upMbps = $event"
          @typing="store.saveTyping(`group-hy-up:${item.id}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('下行带宽 (Mbps) · down_mbps', 'Downlink (Mbps)')"
          :model-value="item.downMbps ?? ''"
          type="number"
          placeholder="300"
          @update:model-value="item.downMbps = $event"
          @typing="store.saveTyping(`group-hy-dn:${item.id}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('混淆类型 · obfs.type', 'Obfuscation Type')"
          :model-value="item.obfsType || ''"
          :options="obfsTypeOptions"
          omit-value="none"
          inline
          compact
          @update:model-value="item.obfsType = $event"
          @commit="store.save({ markCustom: true })"
        />
        <UiField
          v-if="item.obfsType"
          :label="t('混淆密码 · obfs.password', 'Obfuscation Password')"
          :model-value="item.obfsPassword || ''"
          type="password"
          sensitive
          :placeholder="t('填写混淆密码', 'Enter obfs password')"
          @update:model-value="item.obfsPassword = $event"
          @typing="store.saveTyping(`group-hy-opw:${item.id}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('BBR 拥塞配置 · bbr_profile', 'BBR Profile')"
          :model-value="item.bbrProfile || ''"
          :options="bbrProfileOptions"
          omit-value="default"
          inline
          compact
          @update:model-value="item.bbrProfile = $event"
          @commit="store.save({ markCustom: true })"
        />
      </div>

      <div class="space-y-2 border-t border-line-subtle pt-2.5">
        <UiToggleRow
          :label="t('启用 TLS · tls.enabled', 'Enable TLS')"
          :model-value="Boolean(item.tlsEnabled)"
          @update:model-value="item.tlsEnabled = $event; store.save({ markCustom: true })"
        />
        <div v-if="item.tlsEnabled || item.tlsServerName || item.tlsInsecure || item.tlsAlpn" class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <UiField
            :label="t('SNI 域名 · tls.server_name', 'TLS Server Name (SNI)')"
            :model-value="item.tlsServerName || ''"
            placeholder="example.com"
            @update:model-value="item.tlsServerName = $event"
            @typing="store.saveTyping(`group-hy-sni:${item.id}`, { markCustom: true })"
            @commit="store.endEditGroup()"
          />
          <UiField
            :label="t('ALPN · tls.alpn（每行一个）', 'ALPN (one per line)')"
            :model-value="item.tlsAlpn || ''"
            area
            auto-grow
            :rows="2"
            placeholder="h3"
            @update:model-value="item.tlsAlpn = $event"
            @typing="store.saveTyping(`group-hy-alpn:${item.id}`, { markCustom: true })"
            @commit="store.endEditGroup()"
          />
        </div>
        <UiToggleRow
          v-if="item.tlsEnabled || item.tlsServerName || item.tlsInsecure || item.tlsAlpn"
          :label="t('跳过证书校验 · tls.insecure', 'Skip TLS Verification')"
          :model-value="Boolean(item.tlsInsecure)"
          @update:model-value="item.tlsInsecure = $event; store.save({ markCustom: true })"
        />
      </div>
    </div>

    <!-- sing-box-lx protocol & transport fields -->
    <component
      :is="SingboxLxOutboundFields"
      v-if="hasLxOutboundPanel && SingboxLxOutboundFields"
      :item="item"
      :index="index"
    />

    <UiDisclosure
      :disclosure-key="`group-proto-${item.id}`"
      :title="t('拨号与高级 JSON 参数', 'Dial & Advanced JSON Options')"
    >
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <UiField
          :label="t('出站 · detour', 'Outbound')"
          :model-value="item.detour || ''"
          :options="detourOptions"
          dropdown
          clearable
          :placeholder="t('不经代理直接拨号', 'Dial directly without proxy')"
          @update:model-value="item.detour = $event"
          @commit="store.save({ markCustom: true })"
        />
        <UiField
          :label="t('域名解析器 · domain_resolver', 'Domain Resolver')"
          :model-value="domainResolverTag"
          :options="dnsServerOptions"
          dropdown
          clearable
          :placeholder="t('跟随路由默认', 'Follow route default')"
          @update:model-value="setDomainResolver($event)"
          @commit="store.save({ markCustom: true })"
        />
        <UiField
          :label="t('网络策略 · network_strategy', 'Network Strategy')"
          :model-value="item.networkStrategy || ''"
          :options="networkStrategyOptions"
          dropdown
          clearable
          :placeholder="t('默认 (default)', 'Default')"
          @update:model-value="item.networkStrategy = $event"
          @commit="store.save({ markCustom: true })"
        />
        <UiField
          :label="t('连接超时 · connect_timeout', 'Connect Timeout')"
          :model-value="item.connectTimeout"
          :placeholder="t('例如 5s', 'e.g. 5s')"
          @update:model-value="item.connectTimeout = $event"
          @typing="store.saveTyping(`group-ct:${item.id}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
      </div>
      <UiToggleRow
        :label="t('TCP Fast Open · tcp_fast_open', 'TCP Fast Open')"
        :model-value="Boolean(item.tcpFastOpen)"
        @update:model-value="item.tcpFastOpen = $event; store.save({ markCustom: true })"
      />
      <UiToggleRow
        :label="t('UDP 分片 · udp_fragment', 'UDP Fragmentation')"
        :model-value="Boolean(item.udpFragment)"
        @update:model-value="item.udpFragment = $event; store.save({ markCustom: true })"
      />
      <div class="space-y-1.5 pt-1">
        <span class="block text-sm font-medium text-ink">
          {{ t('附加协议 JSON 字段（合并到当前出站对象）', 'Extra Protocol JSON Fields (merged into this outbound)') }}
        </span>
        <CodeEditor
          :model-value="item.values || ''"
          format="json"
          scope="outbound-extra"
          section="groups"
          :rows="4"
          @update:model-value="item.values = $event"
          @typing="store.saveTyping(`group-extra:${item.id}`, { markCustom: true })"
        />
      </div>
    </UiDisclosure>
  </template>
</template>
