<script setup>
import { computed } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import UiField from "@/components/ui/UiField.vue";
import UiToggleRow from "@/components/ui/UiToggleRow.vue";
import UiDisclosure from "@/components/ui/UiDisclosure.vue";
import CodeEditor from "@/components/subgraft/CodeEditor.vue";
import PolicyMembersEditor from "@/components/subgraft/PolicyMembersEditor.vue";

const props = defineProps({
  item: { type: Object, required: true },
  index: { type: Number, required: true },
});

const store = useSubGraft();
const { t } = useI18n();

const masqueProfileOptions = computed(() => [
  ["cloudflare", "Cloudflare WARP"],
  ["standard", t("标准 RFC 9484", "Standard RFC 9484")],
]);

const masqueVhttpOptions = computed(() => [
  ["auto", t("auto（H3 优先回退 H2）", "auto (H3 → H2)")],
  ["h3", "HTTP/3 (h3)"],
  ["h2", "HTTP/2 (h2)"],
]);

const quicCcOptions = computed(() => [
  ["bbr", "BBR"],
  ["cubic", "CUBIC"],
  ["reno", "Reno"],
]);

const utlsFpOptions = [
  "chrome",
  "chrome_155",
  "firefox",
  "safari",
  "edge",
  "ios",
  "android",
  "random",
  "randomized",
];

const xhttpModeOptions = computed(() => [
  ["auto", t("auto（自动）", "auto")],
  ["packet-up", "packet-up"],
  ["stream-up", "stream-up"],
  ["stream-one", "stream-one"],
]);

const awgIpOptions = computed(() => [
  ["quic", "QUIC"],
  ["dns", "DNS"],
  ["stun", "STUN"],
  ["sip", "SIP"],
]);

const awgIbOptions = [
  ["chrome", "Chrome"],
  ["firefox", "Firefox"],
  ["curl", "curl"],
];

const impairProfileOptions = [
  ["dsl", "dsl"],
  ["lte-walk", "lte-walk"],
  ["wifi-lossy", "wifi-lossy"],
];

const impairStartOptions = computed(() => [
  ["process", t("进程启动 · process", "Process Start")],
  ["first_use", t("首次流量 · first_use", "First Use")],
]);

const transportTypeOptions = computed(() => [
  ["", t("默认 / 额外 JSON", "Default / Extra JSON")],
  ["xhttp", "XHTTP (sing-box-lx)"],
]);
</script>

<template>
  <!-- Proxy Chain (type: chain) -->
  <template v-if="item.type === 'chain'">
    <p class="text-xs text-muted">
      {{
        t(
          "按从客户端到落地出口的顺序排列多跳出站或策略组（至少 2 跳）；每跳可为策略组，链路会动态跟随策略组选中项。",
          "Order hops from entry to exit (at least 2 outbounds or groups). Groups resolve dynamically.",
        )
      }}
    </p>
    <PolicyMembersEditor
      :group="item"
      :group-index="index"
      :label="t('代理链跳点顺序 · outbounds', 'Chain Hop Order')"
    />
    <UiToggleRow
      :label="t('切换时断开已有连接 · interrupt_exist_connections', 'Interrupt Existing Connections on Switch')"
      :model-value="Boolean(item.interruptExistConnections)"
      @update:model-value="item.interruptExistConnections = $event; store.save({ markCustom: true })"
    />
    <UiDisclosure
      :disclosure-key="`group-chain-rw-${item.id}`"
      :title="t('后续跳点字段改写 · rewrite（可选）', 'Hop Rewrite Patch (Optional)')"
    >
      <CodeEditor
        :model-value="item.rewrite || ''"
        format="json"
        scope="outbound-extra"
        section="groups"
        :rows="4"
        @update:model-value="item.rewrite = $event"
        @typing="store.saveTyping(`group-rw:${item.id}`, { markCustom: true })"
      />
    </UiDisclosure>
  </template>

  <!-- MASQUE / Cloudflare WARP Outbound -->
  <div v-else-if="item.type === 'masque'" class="space-y-3 border-t border-line-subtle pt-3">
    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <UiField
        :label="t('配置模式 · profile', 'Profile')"
        :model-value="item.profile || 'cloudflare'"
        :options="masqueProfileOptions"
        inline
        compact
        @update:model-value="item.profile = $event"
        @commit="store.save({ markCustom: true })"
      />
      <UiField
        :label="t('HTTP 协议 · vhttp', 'HTTP Version')"
        :model-value="item.vhttp || 'auto'"
        :options="masqueVhttpOptions"
        dropdown
        @update:model-value="item.vhttp = $event"
        @commit="store.save({ markCustom: true })"
      />
      <UiField
        v-if="item.profile === 'standard' || item.uri"
        :label="t('CONNECT-IP 地址 · uri', 'CONNECT-IP URI')"
        :model-value="item.uri || ''"
        wide
        placeholder="https://example.com/.well-known/masque/ip/*/*"
        @update:model-value="item.uri = $event"
        @typing="store.saveTyping(`group-m-uri:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <UiField
        :label="t('客户端私钥 · private_key', 'Private Key (Base64 DER)')"
        :model-value="item.privateKey || ''"
        type="password"
        sensitive
        @update:model-value="item.privateKey = $event"
        @typing="store.saveTyping(`group-m-priv:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <UiField
        :label="t('服务端公钥 · public_key', 'Public Key (Base64 DER)')"
        :model-value="item.publicKey || ''"
        @update:model-value="item.publicKey = $event"
        @typing="store.saveTyping(`group-m-pub:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <UiField
        :label="t('隧道 IPv4 · ip', 'Tunnel IPv4')"
        :model-value="item.ip || ''"
        placeholder="172.16.0.2/32"
        @update:model-value="item.ip = $event"
        @typing="store.saveTyping(`group-m-ip:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <UiField
        :label="t('隧道 IPv6 · ipv6', 'Tunnel IPv6')"
        :model-value="item.ipv6 || ''"
        placeholder="2606:4700:110:...::/128"
        @update:model-value="item.ipv6 = $event"
        @typing="store.saveTyping(`group-m-ip6:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <UiField
        :label="t('MTU · mtu', 'MTU')"
        :model-value="item.mtu ?? ''"
        type="number"
        placeholder="1280"
        @update:model-value="item.mtu = $event"
        @typing="store.saveTyping(`group-m-mtu:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <UiField
        :label="t('空闲超时 · idle_timeout', 'Idle Timeout')"
        :model-value="item.idleTimeout || ''"
        :placeholder="t('留空跟随 lx.masque', 'Follow lx.masque if empty')"
        @update:model-value="item.idleTimeout = $event"
        @typing="store.saveTyping(`group-m-idle:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <UiField
        :label="t('QUIC 保活 · keep_alive_period', 'QUIC Keepalive')"
        :model-value="item.keepAlivePeriod || ''"
        placeholder="30s"
        @update:model-value="item.keepAlivePeriod = $event"
        @typing="store.saveTyping(`group-m-ka:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <UiField
        :label="t('隧道网络 · network_list', 'Network List')"
        :model-value="item.networkList || ''"
        placeholder="tcp, udp"
        @update:model-value="item.networkList = $event"
        @typing="store.saveTyping(`group-m-nl:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
    </div>

    <UiDisclosure
      :disclosure-key="`group-m-tls-${item.id}`"
      :title="t('MASQUE TLS 参数 · tls', 'MASQUE TLS Options')"
    >
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <UiField
          :label="t('SNI 域名 · server_name', 'TLS Server Name (SNI)')"
          :model-value="item.tlsServerName || ''"
          placeholder="www.cloudflare.com"
          @update:model-value="item.tlsServerName = $event"
          @typing="store.saveTyping(`group-m-sni:${item.id}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('分片回退延迟 · fragment_fallback_delay', 'Fragment Fallback Delay')"
          :model-value="item.tlsFragmentFallbackDelay || ''"
          placeholder="500ms"
          @update:model-value="item.tlsFragmentFallbackDelay = $event"
          @typing="store.saveTyping(`group-m-ffd:${item.id}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
      </div>
      <UiToggleRow
        :label="t('禁用 SNI · disable_sni', 'Disable SNI')"
        :model-value="Boolean(item.tlsDisableSni)"
        @update:model-value="item.tlsDisableSni = $event; store.save({ markCustom: true })"
      />
      <UiToggleRow
        :label="t('跳过证书校验 · insecure', 'Skip Verification')"
        :model-value="Boolean(item.tlsInsecure)"
        @update:model-value="item.tlsInsecure = $event; store.save({ markCustom: true })"
      />
      <UiToggleRow
        :label="t('TLS 分片 · fragment', 'TLS Fragment')"
        :model-value="Boolean(item.tlsFragment)"
        @update:model-value="item.tlsFragment = $event; store.save({ markCustom: true })"
      />
      <UiToggleRow
        :label="t('TLS 记录分片 · record_fragment', 'TLS Record Fragment')"
        :model-value="Boolean(item.tlsRecordFragment)"
        @update:model-value="item.tlsRecordFragment = $event; store.save({ markCustom: true })"
      />
    </UiDisclosure>
  </div>

  <!-- TrustTunnel Outbound -->
  <div v-else-if="item.type === 'trusttunnel'" class="space-y-3 border-t border-line-subtle pt-3">
    <UiToggleRow
      :label="t('使用 HTTP/3 (QUIC) · quic', 'Use HTTP/3 (QUIC)')"
      :model-value="Boolean(item.quic)"
      @update:model-value="item.quic = $event; if ($event) item.tlsUtlsFingerprint = ''; store.save({ markCustom: true })"
    />
    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <UiField
        v-if="item.quic"
        :label="t('QUIC 拥塞控制 · quic_congestion_control', 'QUIC Congestion Control')"
        :model-value="item.quicCongestionControl || ''"
        :options="quicCcOptions"
        omit-value="bbr"
        inline
        compact
        @update:model-value="item.quicCongestionControl = $event"
        @commit="store.save({ markCustom: true })"
      />
      <UiField
        :label="t('空闲超时 · idle_timeout', 'Idle Timeout')"
        :model-value="item.idleTimeout || ''"
        placeholder="5m"
        @update:model-value="item.idleTimeout = $event"
        @typing="store.saveTyping(`group-tt-idle:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <UiField
        :label="t('SNI 域名 · tls.server_name', 'TLS Server Name (SNI)')"
        :model-value="item.tlsServerName || ''"
        placeholder="vpn.example.com"
        @update:model-value="item.tlsServerName = $event"
        @typing="store.saveTyping(`group-tt-sni:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <UiField
        v-if="!item.quic"
        :label="t('uTLS 指纹 · tls.utls.fingerprint', 'uTLS Fingerprint (H2 only)')"
        :model-value="item.tlsUtlsFingerprint || ''"
        :options="utlsFpOptions"
        dropdown
        clearable
        placeholder="chrome"
        @update:model-value="item.tlsUtlsFingerprint = $event"
        @commit="store.save({ markCustom: true })"
      />
      <UiField
        :label="t('ALPN · tls.alpn（每行一个）', 'ALPN (one per line)')"
        :model-value="item.tlsAlpn || ''"
        area
        auto-grow
        :rows="2"
        :placeholder="item.quic ? 'h3' : 'h2'"
        @update:model-value="item.tlsAlpn = $event"
        @typing="store.saveTyping(`group-tt-alpn:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
    </div>
    <UiToggleRow
      :label="t('事件健康检查 · health_check', 'Event Health Check')"
      :model-value="Boolean(item.healthCheck)"
      @update:model-value="item.healthCheck = $event; store.save({ markCustom: true })"
    />
    <UiToggleRow
      :label="t('跳过证书校验 · tls.insecure', 'Skip TLS Verification')"
      :model-value="Boolean(item.tlsInsecure)"
      @update:model-value="item.tlsInsecure = $event; store.save({ markCustom: true })"
    />
    <UiToggleRow
      :label="t('TLS 分片 · tls.fragment', 'TLS Fragment')"
      :model-value="Boolean(item.tlsFragment)"
      @update:model-value="item.tlsFragment = $event; store.save({ markCustom: true })"
    />
    <UiToggleRow
      :label="t('TLS 记录分片 · tls.record_fragment', 'TLS Record Fragment')"
      :model-value="Boolean(item.tlsRecordFragment)"
      @update:model-value="item.tlsRecordFragment = $event; store.save({ markCustom: true })"
    />
  </div>

  <!-- WireGuard / AmneziaWG 2.0 & 3.x Endpoint -->
  <div v-else-if="item.type === 'wireguard'" class="space-y-3 border-t border-line-subtle pt-3">
    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <UiField
        :label="t('本地接口地址 · address（每行一个）', 'Interface Addresses (one per line)')"
        :model-value="item.address || ''"
        area
        auto-grow
        :rows="2"
        placeholder="10.0.0.2/32"
        @update:model-value="item.address = $event"
        @typing="store.saveTyping(`group-wg-addr:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <UiField
        :label="t('客户端私钥 · private_key', 'Private Key')"
        :model-value="item.privateKey || ''"
        type="password"
        sensitive
        @update:model-value="item.privateKey = $event"
        @typing="store.saveTyping(`group-wg-priv:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <UiField
        :label="t('对端公钥 · peers[0].public_key', 'Peer Public Key')"
        :model-value="item.publicKey || ''"
        @update:model-value="item.publicKey = $event"
        @typing="store.saveTyping(`group-wg-pub:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <UiField
        :label="t('预共享密钥 · pre_shared_key（可选）', 'Pre-Shared Key (Optional)')"
        :model-value="item.preSharedKey || ''"
        type="password"
        sensitive
        @update:model-value="item.preSharedKey = $event"
        @typing="store.saveTyping(`group-wg-psk:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <UiField
        :label="t('允许网段 · allowed_ips', 'Allowed IPs')"
        :model-value="item.allowedIps || ''"
        placeholder="0.0.0.0/0, ::/0"
        @update:model-value="item.allowedIps = $event"
        @typing="store.saveTyping(`group-wg-aip:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <UiField
        :label="t('MTU · mtu', 'MTU')"
        :model-value="item.mtu ?? ''"
        type="number"
        placeholder="1280"
        @update:model-value="item.mtu = $event"
        @typing="store.saveTyping(`group-wg-mtu:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <UiField
        :label="t('保活间隔 · persistent_keepalive_interval', 'Keepalive Interval (s or min-max)')"
        :model-value="item.persistentKeepalive || ''"
        placeholder="25"
        @update:model-value="item.persistentKeepalive = $event"
        @typing="store.saveTyping(`group-wg-ka:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
    </div>
    <UiToggleRow
      :label="t('使用系统内核网卡 · system', 'Use System Interface')"
      :model-value="Boolean(item.wgSystem)"
      @update:model-value="item.wgSystem = $event; store.save({ markCustom: true })"
    />

    <UiDisclosure
      :disclosure-key="`group-awg2-${item.id}`"
      :title="t('AmneziaWG 2.0 混淆与伪装参数', 'AmneziaWG 2.0 Obfuscation & Masquerade')"
    >
      <div class="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <UiField label="jc" :model-value="item.jc ?? ''" type="number" placeholder="0" @update:model-value="item.jc = $event" @typing="store.saveTyping(`group-wg-jc:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField label="jmin" :model-value="item.jmin ?? ''" type="number" placeholder="0" @update:model-value="item.jmin = $event" @typing="store.saveTyping(`group-wg-jmin:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField label="jmax" :model-value="item.jmax ?? ''" type="number" placeholder="0" @update:model-value="item.jmax = $event" @typing="store.saveTyping(`group-wg-jmax:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField label="s1" :model-value="item.s1 ?? ''" type="number" placeholder="0" @update:model-value="item.s1 = $event" @typing="store.saveTyping(`group-wg-s1:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField label="s2" :model-value="item.s2 ?? ''" type="number" placeholder="0" @update:model-value="item.s2 = $event" @typing="store.saveTyping(`group-wg-s2:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField label="s3" :model-value="item.s3 ?? ''" type="number" placeholder="0" @update:model-value="item.s3 = $event" @typing="store.saveTyping(`group-wg-s3:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField label="s4" :model-value="item.s4 ?? ''" type="number" placeholder="0" @update:model-value="item.s4 = $event" @typing="store.saveTyping(`group-wg-s4:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField label="h1" :model-value="item.h1 ?? ''" placeholder="uint32 / min-max" @update:model-value="item.h1 = $event" @typing="store.saveTyping(`group-wg-h1:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField label="h2" :model-value="item.h2 ?? ''" placeholder="uint32 / min-max" @update:model-value="item.h2 = $event" @typing="store.saveTyping(`group-wg-h2:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField label="h3" :model-value="item.h3 ?? ''" placeholder="uint32 / min-max" @update:model-value="item.h3 = $event" @typing="store.saveTyping(`group-wg-h3:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField label="h4" :model-value="item.h4 ?? ''" placeholder="uint32 / min-max" @update:model-value="item.h4 = $event" @typing="store.saveTyping(`group-wg-h4:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
      </div>
      <div class="grid grid-cols-1 gap-3 border-t border-line-subtle pt-3 sm:grid-cols-3">
        <UiField :label="t('伪装协议 · ip', 'Masquerade Protocol')" :model-value="item.awgIp || ''" :options="awgIpOptions" dropdown clearable :placeholder="t('不启用', 'Disabled')" @update:model-value="item.awgIp = $event" @commit="store.save({ markCustom: true })" />
        <UiField :label="t('伪装域名 · id', 'Masquerade Domain')" :model-value="item.awgId || ''" placeholder="www.google.com" @update:model-value="item.awgId = $event" @typing="store.saveTyping(`group-wg-id:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField :label="t('伪装浏览器 · ib', 'Masquerade Browser')" :model-value="item.awgIb || ''" :options="awgIbOptions" dropdown clearable placeholder="chrome" @update:model-value="item.awgIb = $event" @commit="store.save({ markCustom: true })" />
      </div>
      <div class="grid grid-cols-1 gap-3 border-t border-line-subtle pt-3 sm:grid-cols-2">
        <UiField :label="t('CPS 诱饵包 · i1（与 id/ip/ib 互斥）', 'CPS Packet i1 (mutually exclusive with id/ip/ib)')" :model-value="item.i1 || ''" wide mono @update:model-value="item.i1 = $event" @typing="store.saveTyping(`group-wg-i1:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField label="i2" :model-value="item.i2 || ''" mono @update:model-value="item.i2 = $event" @typing="store.saveTyping(`group-wg-i2:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField label="i3" :model-value="item.i3 || ''" mono @update:model-value="item.i3 = $event" @typing="store.saveTyping(`group-wg-i3:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField label="i4" :model-value="item.i4 || ''" mono @update:model-value="item.i4 = $event" @typing="store.saveTyping(`group-wg-i4:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField label="i5" :model-value="item.i5 || ''" mono @update:model-value="item.i5 = $event" @typing="store.saveTyping(`group-wg-i5:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
      </div>
    </UiDisclosure>

    <UiDisclosure
      :disclosure-key="`group-awg3-${item.id}`"
      :title="t('AmneziaWG 3.x 高级抗探测参数', 'AmneziaWG 3.x Advanced Parameters')"
    >
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <UiField :label="t('头部保护密钥 · header_protection_key', 'Header Protection Key')" :model-value="item.headerProtectionKey || ''" type="password" sensitive wide @update:model-value="item.headerProtectionKey = $event" @typing="store.saveTyping(`group-wg-hpk:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField :label="t('数据包附加填充 · content_padding_addition', 'Content Padding Addition')" :model-value="item.contentPaddingAddition || ''" placeholder="10-100" @update:model-value="item.contentPaddingAddition = $event" @typing="store.saveTyping(`group-wg-cpa:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField label="rekey_after_time" :model-value="item.rekeyAfterTime || ''" placeholder="100-120" @update:model-value="item.rekeyAfterTime = $event" @typing="store.saveTyping(`group-wg-rat:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField label="rekey_timeout" :model-value="item.rekeyTimeout || ''" placeholder="3-7" @update:model-value="item.rekeyTimeout = $event" @typing="store.saveTyping(`group-wg-rto:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField label="reject_after_time" :model-value="item.rejectAfterTime || ''" placeholder="150-180" @update:model-value="item.rejectAfterTime = $event" @typing="store.saveTyping(`group-wg-rej:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField label="keepalive_timeout" :model-value="item.keepaliveTimeout || ''" placeholder="5-15" @update:model-value="item.keepaliveTimeout = $event" @typing="store.saveTyping(`group-wg-kto:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        <UiField label="max_handshake_attempts" :model-value="item.maxHandshakeAttempts || ''" placeholder="15-20" @update:model-value="item.maxHandshakeAttempts = $event" @typing="store.saveTyping(`group-wg-mha:${item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
      </div>
      <UiToggleRow
        :label="t('随机尾部填充 · random_trailers', 'Random Trailers')"
        :model-value="Boolean(item.randomTrailers)"
        @update:model-value="item.randomTrailers = $event; store.save({ markCustom: true })"
      />
      <UiToggleRow
        :label="t('禁用 Cookie · disable_cookies', 'Disable Cookies')"
        :model-value="Boolean(item.disableCookies)"
        @update:model-value="item.disableCookies = $event; store.save({ markCustom: true })"
      />
    </UiDisclosure>
  </div>

  <!-- Impair Outbound (testing degraded links) -->
  <div v-else-if="item.type === 'impair'" class="space-y-3 border-t border-line-subtle pt-3">
    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <UiField
        :label="t('预设模板 · link_params.profile', 'Preset Profile')"
        :model-value="item.impairProfile || ''"
        :options="impairProfileOptions"
        dropdown
        clearable
        :placeholder="t('可选（如 dsl / lte-walk / wifi-lossy）', 'Optional (dsl / lte-walk / wifi-lossy)')"
        @update:model-value="item.impairProfile = $event"
        @commit="store.save({ markCustom: true })"
      />
      <UiField
        :label="t('带宽限速 · link_params.rate', 'Bottleneck Rate')"
        :model-value="item.impairRate || ''"
        placeholder="10mbit"
        @update:model-value="item.impairRate = $event"
        @typing="store.saveTyping(`group-imp-rate:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <UiField
        :label="t('队列大小 · link_params.queue', 'Queue Size')"
        :model-value="item.impairQueue || ''"
        placeholder="50ms"
        @update:model-value="item.impairQueue = $event"
        @typing="store.saveTyping(`group-imp-q:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <UiField
        :label="t('单向延迟 · link_params.delay', 'One-Way Delay')"
        :model-value="item.impairDelay || ''"
        placeholder="20ms"
        @update:model-value="item.impairDelay = $event"
        @typing="store.saveTyping(`group-imp-d:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <UiField
        :label="t('抖动 · link_params.jitter', 'Jitter')"
        :model-value="item.impairJitter || ''"
        placeholder="5ms"
        @update:model-value="item.impairJitter = $event"
        @typing="store.saveTyping(`group-imp-j:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <UiField
        :label="t('丢包率 · link_params.loss', 'Packet Loss')"
        :model-value="item.impairLoss ?? ''"
        placeholder="0.5%"
        @update:model-value="item.impairLoss = $event"
        @typing="store.saveTyping(`group-imp-loss:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <UiField
        :label="t('连续丢包均值 · link_params.loss_burst', 'Loss Burst Mean')"
        :model-value="item.impairLossBurst ?? ''"
        type="number"
        placeholder="1"
        @update:model-value="item.impairLossBurst = $event"
        @typing="store.saveTyping(`group-imp-lb:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <UiField
        :label="t('随机种子 · seed', 'Random Seed')"
        :model-value="item.impairSeed ?? ''"
        type="number"
        placeholder="1"
        @update:model-value="item.impairSeed = $event"
        @typing="store.saveTyping(`group-imp-seed:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <UiField
        :label="t('计时起点 · start', 'Schedule Start')"
        :model-value="item.impairStart || 'process'"
        :options="impairStartOptions"
        omit-value="process"
        inline
        compact
        @update:model-value="item.impairStart = $event"
        @commit="store.save({ markCustom: true })"
      />
    </div>
  </div>

  <!-- VLESS PQ encryption + XHTTP transport on vless / vmess / trojan -->
  <div
    v-else-if="['vless', 'vmess', 'trojan'].includes(item.type)"
    class="space-y-3 border-t border-line-subtle pt-3"
  >
    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <UiField
        v-if="item.type === 'vless'"
        :label="t('后量子加密 · encryption (LX)', 'Post-Quantum Encryption (LX)')"
        :model-value="item.encryption || ''"
        wide
        mono
        placeholder="mlkem768x25519plus.native.0rtt.<key>"
        @update:model-value="item.encryption = $event"
        @typing="store.saveTyping(`group-vless-enc:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <UiField
        :label="t('传输层快捷配置 · transport', 'Transport Quick Config')"
        :model-value="item.transportType || ''"
        :options="transportTypeOptions"
        inline
        compact
        @update:model-value="item.transportType = $event"
        @commit="store.save({ markCustom: true })"
      />
    </div>

    <div v-if="item.transportType === 'xhttp'" class="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <UiField
        :label="t('XHTTP 模式 · mode', 'XHTTP Mode')"
        :model-value="item.xhttpMode || 'auto'"
        :options="xhttpModeOptions"
        dropdown
        @update:model-value="item.xhttpMode = $event"
        @commit="store.save({ markCustom: true })"
      />
      <UiField
        :label="t('主机名 · host', 'Host')"
        :model-value="item.xhttpHost || ''"
        placeholder="example.com"
        @update:model-value="item.xhttpHost = $event"
        @typing="store.saveTyping(`group-xh-host:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <UiField
        :label="t('路径 · path', 'Path')"
        :model-value="item.xhttpPath || ''"
        placeholder="/xhttp"
        @update:model-value="item.xhttpPath = $event"
        @typing="store.saveTyping(`group-xh-path:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <UiField
        :label="t('随机填充长度 · x_padding_bytes', 'Padding Bytes')"
        :model-value="item.xhttpPaddingBytes || ''"
        placeholder="100-1000"
        @update:model-value="item.xhttpPaddingBytes = $event"
        @typing="store.saveTyping(`group-xh-pad:${item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <div class="sm:col-span-2">
        <UiToggleRow
          :label="t('省略 gRPC Content-Type · no_grpc_header', 'Omit gRPC Content-Type Header')"
          :model-value="Boolean(item.xhttpNoGrpcHeader)"
          @update:model-value="item.xhttpNoGrpcHeader = $event; store.save({ markCustom: true })"
        />
      </div>
    </div>
  </div>
</template>
