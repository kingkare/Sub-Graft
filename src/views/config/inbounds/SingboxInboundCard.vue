<script setup>
import { computed } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import { isEntryEnabled } from "@/shared/model.js";
import UiEntryCard from "@/components/ui/UiEntryCard.vue";
import UiSwitch from "@/components/ui/UiSwitch.vue";
import UiButton from "@/components/ui/UiButton.vue";
import UiIcon from "@/components/ui/UiIcon.vue";
import UiField from "@/components/ui/UiField.vue";
import UiToggleRow from "@/components/ui/UiToggleRow.vue";
import UiDisclosure from "@/components/ui/UiDisclosure.vue";

const LISTEN_INBOUND_TYPES = new Set([
  "mixed",
  "socks",
  "http",
  "direct",
  "redirect",
  "tproxy",
  "trusttunnel",
]);

const props = defineProps({
  item: { type: Object, required: true },
  index: { type: Number, required: true },
});

const emit = defineEmits(["set-field", "toggle", "delete"]);

const store = useSubGraft();
const { t } = useI18n();
const c = computed(() => store.cfg.value);

const labels = computed(() => ({
  mixed: t("Mixed 入站", "Mixed Inbound"),
  tun: t("TUN 虚拟网卡", "TUN Virtual Interface"),
  socks: t("SOCKS5 入站", "SOCKS5 Inbound"),
  http: t("HTTP 入站", "HTTP Inbound"),
  direct: t("Direct 端口转发", "Direct Port Forward"),
  redirect: t("Redirect 透明代理", "Redirect Transparent Proxy"),
  tproxy: t("TProxy 透明代理", "TProxy Transparent Proxy"),
  trusttunnel: t("TrustTunnel 服务端入站", "TrustTunnel Server Inbound"),
}));

const quicCcOptions = computed(() => [
  ["bbr", "BBR"],
  ["cubic", "CUBIC"],
  ["reno", "Reno"],
]);

const dnsModeOptions = computed(() => [
  ["hijack", t("hijack", "Hijack")],
  ["native", t("native", "Native")],
  ["disabled", t("disabled", "Disabled")],
]);

const networkOptions = computed(() => [
  ["tcp,udp", t("tcp,udp", "TCP & UDP")],
  ["tcp", t("tcp", "TCP")],
  ["udp", t("udp", "UDP")],
]);

const enabled = computed(() =>
  isEntryEnabled(c.value, "inbounds", props.item, props.index),
);

const preview = computed(() => {
  const endpoint =
    props.item.type === "tun"
      ? props.item.device || t("自动设备", "Auto Device")
      : `${props.item.listen || "127.0.0.1"}:${props.item.port ?? ""}`;
  return `${endpoint}${enabled.value ? "" : ` · ${t("未启用", "Disabled")}`}`;
});

function setField(key, value) {
  emit("set-field", key, value);
}
</script>

<template>
  <UiEntryCard
    kind="inbounds"
    :item-id="item.id ?? index"
    :name="String(item.tag || '').trim() || labels[item.type] || item.type"
    :type-badge="item.type"
    :preview="preview"
    :disabled="!enabled"
    sort-zone="inbounds"
    :sort-index="index"
  >
    <template #controls>
      <UiSwitch
        :model-value="enabled"
        :label="t('启用入站', 'Enable inbound')"
        @update:model-value="emit('toggle', $event)"
      />
      <UiButton
        variant="danger"
        size="xs"
        icon-only
        :title="t('删除', 'Delete')"
        :aria-label="t('删除入站', 'Delete inbound')"
        @click="emit('delete')"
      >
        <UiIcon name="trash" :size="14" />
      </UiButton>
    </template>

    <!-- TUN -->
    <template v-if="item.type === 'tun'">
      <p class="text-xs text-muted">
        {{ t('运行客户端时需要相应的系统网络权限。', 'Requires elevated system network permissions when running the client.') }}
      </p>
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <UiField :label="t('标签 · tag', 'Tag')" :model-value="item.tag" placeholder="tun-in" @update:model-value="setField('tag', $event)" @typing="store.saveTyping(`sbi-tag:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField :label="t('设备名称 · interface_name', 'Interface Name')" :model-value="item.device" :placeholder="t('留空自动选择', 'Auto-select if empty')" @update:model-value="setField('device', $event)" @typing="store.saveTyping(`sbi-dev:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField label="MTU" :model-value="item.mtu ?? 1500" type="number" placeholder="1500" @update:model-value="setField('mtu', $event)" @typing="store.saveTyping(`sbi-mtu:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField :label="t('DNS 地址 · dns_address（可选）', 'DNS Address (Optional)')" :model-value="item.dnsAddress" :placeholder="t('留空自动推断', 'Auto-infer if empty')" @update:model-value="setField('dnsAddress', $event)" @typing="store.saveTyping(`sbi-da:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField :label="t('网卡地址 · address（每行一个）', 'Interface Addresses (one per line)')" :model-value="item.address" area auto-grow wide placeholder="172.19.0.1/30" @update:model-value="setField('address', $event)" @typing="store.saveTyping(`sbi-addr:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField
          :label="t('DNS 模式 · dns_mode', 'DNS Mode')"
          :model-value="item.dnsMode || 'hijack'"
          :options="dnsModeOptions"
          inline
          compact
          @update:model-value="setField('dnsMode', $event)"
          @commit="store.save({ markCustom: true })"
        />
      </div>
      <UiToggleRow :label="t('自动路由 · auto_route', 'Auto Route')" :model-value="item.autoRoute !== false" @update:model-value="setField('autoRoute', $event); store.save({ markCustom: true })" />
      <UiToggleRow :label="t('严格路由 · strict_route', 'Strict Route')" :model-value="Boolean(item.strictRoute)" @update:model-value="setField('strictRoute', $event); store.save({ markCustom: true })" />
      <UiDisclosure :disclosure-key="`singbox-tun-more-${item.id ?? index}`" :title="t('更多 TUN 路由与性能参数', 'More TUN Routing & Performance Options')">
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <UiField :label="t('排除路由网段 · route_exclude_address', 'Excluded Route Subnets')" :model-value="item.routeExclude" area :rows="2" placeholder="192.168.0.0/16" @update:model-value="setField('routeExclude', $event)" @typing="store.saveTyping(`sbi-re:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
          <UiField :label="t('仅代理路由网段 · route_address', 'Included Route Subnets')" :model-value="item.routeAddress" area :rows="2" :placeholder="t('留空代理全部', 'Route all traffic if empty')" @update:model-value="setField('routeAddress', $event)" @typing="store.saveTyping(`sbi-ra:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
          <UiField :label="t('UDP 超时 · udp_timeout', 'UDP Timeout')" :model-value="item.udpTimeout" inline wide narrow placeholder="5m" @update:model-value="setField('udpTimeout', $event)" @typing="store.saveTyping(`sbi-ut:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        </div>
        <UiToggleRow :label="t('自动重定向 · auto_redirect', 'Auto Redirect')" :model-value="Boolean(item.autoRedirect)" @update:model-value="setField('autoRedirect', $event); store.save({ markCustom: true })" />
        <UiToggleRow :label="t('UDP 映射 · udp_mapping', 'UDP Mapping')" :model-value="Boolean(item.udpMapping)" @update:model-value="setField('udpMapping', $event); store.save({ markCustom: true })" />
      </UiDisclosure>
      <p class="rounded-md bg-canvas px-3 py-1.5 text-xs text-muted">
        {{
          t(
            'sing-box 1.15 不使用 TUN stack 字段；网卡地址通过 address 配置。',
            'sing-box 1.15 does not use a TUN stack setting; configure interface addresses directly.',
          )
        }}
      </p>
    </template>

    <!-- Mixed / SOCKS / HTTP -->
    <template v-else-if="['mixed', 'socks', 'http'].includes(item.type)">
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <UiField :label="t('标签 · tag', 'Tag')" :model-value="item.tag" placeholder="mixed-in" @update:model-value="setField('tag', $event)" @typing="store.saveTyping(`sbi-tag:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField :label="t('监听地址 · listen', 'Listen Address')" :model-value="item.listen" placeholder="127.0.0.1" @update:model-value="setField('listen', $event)" @typing="store.saveTyping(`sbi-lis:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField :label="t('端口 · listen_port', 'Listen Port')" :model-value="item.port" type="number" placeholder="7890" @update:model-value="setField('port', $event)" @typing="store.saveTyping(`sbi-port:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField :label="t('认证用户名（可选）', 'Auth Username (Optional)')" :model-value="item.username" sensitive @update:model-value="setField('username', $event)" @typing="store.saveTyping(`sbi-u:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField :label="t('认证密码', 'Auth Password')" :model-value="item.password" type="password" sensitive @update:model-value="setField('password', $event)" @typing="store.saveTyping(`sbi-pw:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
      </div>
    </template>

    <!-- Direct -->
    <template v-else-if="item.type === 'direct'">
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <UiField :label="t('标签 · tag', 'Tag')" :model-value="item.tag" placeholder="direct-in" @update:model-value="setField('tag', $event)" @typing="store.saveTyping(`sbi-tag:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField :label="t('监听地址 · listen', 'Listen Address')" :model-value="item.listen" placeholder="127.0.0.1" @update:model-value="setField('listen', $event)" @typing="store.saveTyping(`sbi-lis:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField :label="t('端口 · listen_port', 'Listen Port')" :model-value="item.port" type="number" @update:model-value="setField('port', $event)" @typing="store.saveTyping(`sbi-port:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField :label="t('传输网络 · network', 'Network')" :model-value="item.network || ''" :options="networkOptions" omit-value="tcp,udp" inline compact @update:model-value="setField('network', $event)" @commit="store.save({ markCustom: true })" />
        <UiField :label="t('目标覆盖地址 · override_address', 'Override Address')" :model-value="item.overrideAddress" :placeholder="t('例如 1.1.1.1（可选）', 'e.g. 1.1.1.1 (optional)')" @update:model-value="setField('overrideAddress', $event)" @typing="store.saveTyping(`sbi-oa:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField :label="t('目标覆盖端口 · override_port', 'Override Port')" :model-value="item.overridePort" type="number" :placeholder="t('例如 53（可选）', 'e.g. 53 (optional)')" @update:model-value="setField('overridePort', $event)" @typing="store.saveTyping(`sbi-op:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
      </div>
    </template>

    <!-- TProxy -->
    <template v-else-if="item.type === 'tproxy'">
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <UiField :label="t('标签 · tag', 'Tag')" :model-value="item.tag" placeholder="tproxy-in" @update:model-value="setField('tag', $event)" @typing="store.saveTyping(`sbi-tag:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField :label="t('监听地址 · listen', 'Listen Address')" :model-value="item.listen" placeholder="::" @update:model-value="setField('listen', $event)" @typing="store.saveTyping(`sbi-lis:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField :label="t('端口 · listen_port', 'Listen Port')" :model-value="item.port" type="number" @update:model-value="setField('port', $event)" @typing="store.saveTyping(`sbi-port:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField :label="t('传输网络 · network', 'Network')" :model-value="item.network || ''" :options="networkOptions" omit-value="tcp,udp" inline compact @update:model-value="setField('network', $event)" @commit="store.save({ markCustom: true })" />
      </div>
      <UiToggleRow :label="t('UDP 映射 · udp_mapping', 'UDP Mapping')" :model-value="Boolean(item.udpMapping)" @update:model-value="setField('udpMapping', $event); store.save({ markCustom: true })" />
    </template>

    <!-- TrustTunnel (sing-box-lx) -->
    <template v-else-if="item.type === 'trusttunnel'">
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <UiField :label="t('标签 · tag', 'Tag')" :model-value="item.tag" placeholder="trusttunnel-in" @update:model-value="setField('tag', $event)" @typing="store.saveTyping(`sbi-tag:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField :label="t('监听地址 · listen', 'Listen Address')" :model-value="item.listen" placeholder="::" @update:model-value="setField('listen', $event)" @typing="store.saveTyping(`sbi-lis:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField :label="t('端口 · listen_port', 'Listen Port')" :model-value="item.port" type="number" placeholder="443" @update:model-value="setField('port', $event)" @typing="store.saveTyping(`sbi-port:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField :label="t('监听协议 · network', 'Listener Network')" :model-value="item.network || ''" :options="networkOptions" omit-value="tcp,udp" inline compact @update:model-value="setField('network', $event)" @commit="store.save({ markCustom: true })" />
        <UiField :label="t('认证用户名 · users[0].username', 'Username')" :model-value="item.username" sensitive @update:model-value="setField('username', $event)" @typing="store.saveTyping(`sbi-u:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField :label="t('认证密码 · users[0].password', 'Password')" :model-value="item.password" type="password" sensitive @update:model-value="setField('password', $event)" @typing="store.saveTyping(`sbi-pw:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField :label="t('QUIC 拥塞控制 · quic_congestion_control', 'QUIC Congestion Control')" :model-value="item.quicCongestionControl || 'bbr'" :options="quicCcOptions" omit-value="bbr" inline compact @update:model-value="setField('quicCongestionControl', $event)" @commit="store.save({ markCustom: true })" />
        <UiField :label="t('SNI 域名 · tls.server_name', 'TLS Server Name')" :model-value="item.tlsServerName || ''" placeholder="vpn.example.com" @update:model-value="setField('tlsServerName', $event)" @typing="store.saveTyping(`sbi-sni:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField :label="t('TLS 证书路径 · tls.certificate_path', 'TLS Certificate Path')" :model-value="item.tlsCertPath || ''" placeholder="/etc/sing-box/fullchain.pem" @update:model-value="setField('tlsCertPath', $event)" @typing="store.saveTyping(`sbi-cert:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField :label="t('TLS 私钥路径 · tls.key_path', 'TLS Key Path')" :model-value="item.tlsKeyPath || ''" placeholder="/etc/sing-box/key.pem" @update:model-value="setField('tlsKeyPath', $event)" @typing="store.saveTyping(`sbi-key:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
      </div>
    </template>

    <!-- Redirect / Other -->
    <div v-else class="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <UiField :label="t('标签 · tag', 'Tag')" :model-value="item.tag" placeholder="redirect-in" @update:model-value="setField('tag', $event)" @typing="store.saveTyping(`sbi-tag:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
      <UiField :label="t('监听地址 · listen', 'Listen Address')" :model-value="item.listen" placeholder="127.0.0.1" @update:model-value="setField('listen', $event)" @typing="store.saveTyping(`sbi-lis:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
      <UiField :label="t('端口 · listen_port', 'Listen Port')" :model-value="item.port" type="number" @update:model-value="setField('port', $event)" @typing="store.saveTyping(`sbi-port:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
    </div>

    <UiDisclosure
      v-if="LISTEN_INBOUND_TYPES.has(item.type)"
      :disclosure-key="`singbox-inb-more-${item.id ?? index}`"
      :title="t(`更多 ${labels[item.type] || item.type} 参数`, `More ${labels[item.type] || item.type} Options`)"
    >
      <UiToggleRow
        v-if="['mixed', 'http'].includes(item.type)"
        :label="t('自动设置系统代理 · set_system_proxy', 'Set System Proxy Automatically')"
        :model-value="Boolean(item.setSystemProxy)"
        @update:model-value="setField('setSystemProxy', $event); store.save({ markCustom: true })"
      />
      <UiToggleRow
        :label="t('TCP Fast Open · tcp_fast_open', 'TCP Fast Open')"
        :model-value="Boolean(item.tcpFastOpen)"
        @update:model-value="setField('tcpFastOpen', $event); store.save({ markCustom: true })"
      />
      <UiToggleRow
        :label="t('TCP MultiPath · tcp_multi_path', 'TCP MultiPath')"
        :model-value="Boolean(item.tcpMultiPath)"
        @update:model-value="setField('tcpMultiPath', $event); store.save({ markCustom: true })"
      />
      <UiToggleRow
        :label="t('UDP 分片 · udp_fragment', 'UDP Fragmentation')"
        :model-value="Boolean(item.udpFragment)"
        @update:model-value="setField('udpFragment', $event); store.save({ markCustom: true })"
      />
    </UiDisclosure>
  </UiEntryCard>
</template>
