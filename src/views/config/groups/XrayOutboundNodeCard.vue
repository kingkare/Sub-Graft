<script setup>
import { computed, ref, watch } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import { parseJsonc } from "@/shared/compiler/shared.js";
import {
  XRAY_FINGERPRINTS,
  XRAY_OUTBOUND_PROTOCOLS,
  XRAY_SECURITIES,
  XRAY_SS_METHODS,
  XRAY_STRUCTURED_PROTOCOLS,
  XRAY_TRANSPORTS,
  XRAY_VLESS_FLOWS,
  XRAY_VMESS_SECURITIES,
  XRAY_XHTTP_MODES,
  changeXrayNodeProtocol,
  parseEditedXrayNode,
  patchXrayNode,
  readXrayNodeFields,
  serializeXrayNode,
  xrayNodePreview,
  xrayNodeTypeBadge,
} from "@/utils/xray-node.js";
import { getCodeEditorComponent } from "@/utils/preload.js";
import UiEntryCard from "@/components/ui/UiEntryCard.vue";
import UiSwitch from "@/components/ui/UiSwitch.vue";
import UiButton from "@/components/ui/UiButton.vue";
import UiIcon from "@/components/ui/UiIcon.vue";
import UiField from "@/components/ui/UiField.vue";
import UiDisclosure from "@/components/ui/UiDisclosure.vue";

const CodeEditor = getCodeEditorComponent();

const props = defineProps({
  node: { type: Object, required: true },
  index: { type: Number, required: true },
  itemId: { type: String, required: true },
  enabled: { type: Boolean, default: true },
  isDefaultProxy: { type: Boolean, default: false },
  sourceNames: { type: Array, default: () => [] },
  allNodeTags: { type: Array, default: () => [] },
});

const store = useSubGraft();
const { t, locale } = useI18n();

const fields = computed(() => readXrayNodeFields(props.node));
const displayName = computed(
  () => String(props.node?.tag || "").trim() || t("未命名出站", "Unnamed Outbound"),
);
const typeBadge = computed(() => xrayNodeTypeBadge(props.node));
const preview = computed(() => xrayNodePreview(props.node));

const protocol = computed(() => fields.value.protocol);
const isStructured = computed(() => XRAY_STRUCTURED_PROTOCOLS.has(protocol.value));
const isWireguard = computed(() => protocol.value === "wireguard");
const isHysteria = computed(() => protocol.value === "hysteria");
const hasServerEndpoint = computed(
  () => isStructured.value && !isWireguard.value,
);
const hasStream = computed(() => isStructured.value && !isWireguard.value);

function withCurrentOption(base, current) {
  const val = String(current || "").trim();
  if (!val || base.some((item) => (Array.isArray(item) ? item[0] : item) === val)) {
    return base;
  }
  return [val, ...base];
}

const protocolOptions = computed(() =>
  withCurrentOption(XRAY_OUTBOUND_PROTOCOLS, protocol.value),
);
const ssMethodOptions = computed(() =>
  withCurrentOption(XRAY_SS_METHODS, fields.value.method),
);
const vmessSecurityOptions = computed(() =>
  withCurrentOption(XRAY_VMESS_SECURITIES, fields.value.vmessSecurity),
);
const flowOptions = computed(() =>
  withCurrentOption(XRAY_VLESS_FLOWS, fields.value.flow),
);
const transportOptions = computed(() =>
  withCurrentOption(XRAY_TRANSPORTS, fields.value.network),
);
const securityOptions = computed(() =>
  withCurrentOption(XRAY_SECURITIES, fields.value.security),
);
const fingerprintOptions = computed(() =>
  withCurrentOption(XRAY_FINGERPRINTS, fields.value.security === "reality" ? fields.value.realityFingerprint : fields.value.tlsFingerprint),
);
const xhttpModeOptions = computed(() =>
  withCurrentOption(XRAY_XHTTP_MODES, fields.value.xhttpMode),
);
const dialerProxyOptions = computed(() => {
  const selfTag = String(props.node?.tag || "").trim();
  const base = props.allNodeTags.filter((tag) => tag && tag !== selfTag);
  return withCurrentOption(base, fields.value.dialerProxy);
});

const portPlaceholder = computed(() => {
  if (protocol.value === "shadowsocks") return "8388";
  if (protocol.value === "socks") return "1080";
  if (protocol.value === "http") return "8080";
  return "443";
});

function updateTyping(field, value) {
  const next = patchXrayNode(props.node, field, value);
  store.updateXrayNode(props.index, next, {
    typingGroup: `xnode-${field}:${props.itemId}`,
    markCustom: true,
  });
}

function updateCommit(field, value) {
  const next = patchXrayNode(props.node, field, value);
  store.updateXrayNode(props.index, next, { markCustom: true });
}

function onProtocolChange(nextProtocol) {
  if (!nextProtocol || nextProtocol === protocol.value) return;
  const next = changeXrayNodeProtocol(props.node, nextProtocol);
  store.updateXrayNode(props.index, next, { markCustom: true });
}

const jsonDraft = ref("");
const jsonError = ref("");
let lastEditedFromJson = false;
let lastSyncedSerialized = "";

watch(
  () => props.node,
  (node) => {
    const serialized = serializeXrayNode(node);
    if (lastEditedFromJson && lastSyncedSerialized === serialized) {
      lastEditedFromJson = false;
      return;
    }
    lastEditedFromJson = false;
    if (jsonDraft.value) {
      const parsed = parseEditedXrayNode(jsonDraft.value, locale.value);
      if (parsed.node && serializeXrayNode(parsed.node) === serialized) {
        lastSyncedSerialized = serialized;
        jsonError.value = "";
        return;
      }
    }
    jsonDraft.value = serialized;
    lastSyncedSerialized = serialized;
    jsonError.value = "";
  },
  { immediate: true },
);

function hasValidJsonSyntax(text) {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) return false;
  try {
    const val = parseJsonc(trimmed, locale.value);
    return Boolean(val && typeof val === "object" && !Array.isArray(val));
  } catch {
    return false;
  }
}

function onJsonInput(text) {
  jsonDraft.value = text;
  const res = parseEditedXrayNode(text, locale.value);
  if (res.error) {
    jsonError.value = hasValidJsonSyntax(text) ? res.error : "";
    return;
  }
  jsonError.value = "";
  lastEditedFromJson = true;
  lastSyncedSerialized = serializeXrayNode(res.node);
  store.updateXrayNode(props.index, res.node, {
    typingGroup: `xnode-json:${props.itemId}`,
    markCustom: true,
  });
}
</script>

<template>
  <UiEntryCard
    kind="nodes"
    :item-id="itemId"
    :name="displayName"
    :type-badge="typeBadge"
    :preview="preview"
    :target-badge="isDefaultProxy ? 'PROXY' : ''"
    :disabled="!enabled"
    sort-zone="nodes"
    :sort-index="index"
  >
    <template #controls>
      <UiSwitch
        :model-value="enabled"
        :label="t('启用出站', 'Enable outbound')"
        @update:model-value="store.toggleEntryEnabled('nodes', node, index, $event)"
      />
      <UiButton
        variant="danger"
        size="xs"
        icon-only
        :title="t('删除出站', 'Delete outbound')"
        :aria-label="t('删除出站', 'Delete outbound')"
        @click="store.deleteXrayNode(index)"
      >
        <UiIcon name="trash" :size="14" />
      </UiButton>
    </template>

    <p v-if="sourceNames.length" class="text-xs text-muted">
      {{
        t(
          `来源订阅：${sourceNames.join('、')}（刷新订阅后会按上游更新）。`,
          `From subscription: ${sourceNames.join(', ')} (refreshing the subscription will restore upstream values).`,
        )
      }}
    </p>

    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <UiField
        :label="t('标签 · tag', 'Tag')"
        :model-value="fields.tag"
        placeholder="proxy-1"
        @update:model-value="updateTyping('tag', $event)"
        @commit="store.endEditGroup()"
      />
      <UiField
        :label="t('协议 · protocol', 'Protocol')"
        :model-value="fields.protocol"
        :options="protocolOptions"
        dropdown
        @update:model-value="onProtocolChange($event)"
      />

      <template v-if="hasServerEndpoint">
        <UiField
          :label="t('服务器地址 · address', 'Server Address')"
          :model-value="fields.address"
          placeholder="example.com"
          @update:model-value="updateTyping('address', $event)"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('端口 · port', 'Port')"
          :model-value="fields.port"
          type="number"
          :placeholder="portPlaceholder"
          @update:model-value="updateTyping('port', $event)"
          @commit="store.endEditGroup()"
        />
      </template>

      <!-- VLESS -->
      <template v-if="protocol === 'vless'">
        <UiField
          :label="t('用户 ID · id', 'UUID')"
          :model-value="fields.uuid"
          sensitive
          placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
          @update:model-value="updateTyping('uuid', $event)"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('流控 · flow', 'Flow')"
          :model-value="fields.flow"
          :options="flowOptions"
          dropdown
          clearable
          :placeholder="t('无', 'None')"
          @update:model-value="updateCommit('flow', $event)"
        />
        <UiField
          :label="t('加密 · encryption', 'Encryption')"
          :model-value="fields.encryption"
          placeholder="none"
          @update:model-value="updateTyping('encryption', $event)"
          @commit="store.endEditGroup()"
        />
      </template>

      <!-- VMess -->
      <template v-else-if="protocol === 'vmess'">
        <UiField
          :label="t('用户 ID · id', 'UUID')"
          :model-value="fields.uuid"
          sensitive
          placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
          @update:model-value="updateTyping('uuid', $event)"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('加密方式 · security', 'Cipher')"
          :model-value="fields.vmessSecurity"
          :options="vmessSecurityOptions"
          dropdown
          @update:model-value="updateCommit('vmessSecurity', $event)"
        />
      </template>

      <!-- Trojan -->
      <UiField
        v-else-if="protocol === 'trojan'"
        :label="t('密码 · password', 'Password')"
        :model-value="fields.password"
        type="password"
        sensitive
        :placeholder="t('填写连接密码', 'Enter password')"
        @update:model-value="updateTyping('password', $event)"
        @commit="store.endEditGroup()"
      />

      <!-- Shadowsocks -->
      <template v-else-if="protocol === 'shadowsocks'">
        <UiField
          :label="t('加密方式 · method', 'Cipher Method')"
          :model-value="fields.method"
          :options="ssMethodOptions"
          dropdown
          @update:model-value="updateCommit('method', $event)"
        />
        <UiField
          :label="t('密码 · password', 'Password')"
          :model-value="fields.password"
          type="password"
          sensitive
          :placeholder="t('填写密码 / PSK', 'Enter password / PSK')"
          @update:model-value="updateTyping('password', $event)"
          @commit="store.endEditGroup()"
        />
      </template>

      <!-- Hysteria2 -->
      <template v-else-if="protocol === 'hysteria'">
        <UiField
          :label="t('认证密钥 · auth', 'Auth Password')"
          :model-value="fields.hysteriaAuth"
          type="password"
          sensitive
          :placeholder="t('填写 Hysteria2 认证密钥', 'Enter Hysteria2 auth password')"
          @update:model-value="updateTyping('hysteriaAuth', $event)"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('Salamander 混淆密码（可选）', 'Salamander Obfs Password (Optional)')"
          :model-value="fields.salamanderPassword"
          type="password"
          sensitive
          :placeholder="t('留空不启用', 'Leave empty to disable')"
          @update:model-value="updateTyping('salamanderPassword', $event)"
          @commit="store.endEditGroup()"
        />
      </template>

      <!-- SOCKS / HTTP -->
      <template v-else-if="protocol === 'socks' || protocol === 'http'">
        <UiField
          :label="t('用户名 · user（可选）', 'Username (Optional)')"
          :model-value="fields.user"
          sensitive
          :placeholder="t('可选', 'Optional')"
          @update:model-value="updateTyping('user', $event)"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('密码 · pass（可选）', 'Password (Optional)')"
          :model-value="fields.pass"
          type="password"
          sensitive
          :placeholder="t('可选', 'Optional')"
          @update:model-value="updateTyping('pass', $event)"
          @commit="store.endEditGroup()"
        />
      </template>

      <!-- WireGuard -->
      <template v-else-if="isWireguard">
        <UiField
          :label="t('对端地址 · endpoint', 'Peer Endpoint')"
          :model-value="fields.wgEndpoint"
          placeholder="example.com:51820"
          @update:model-value="updateTyping('wgEndpoint', $event)"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('对端公钥 · publicKey', 'Peer Public Key')"
          :model-value="fields.wgPublicKey"
          :placeholder="t('填写服务端公钥', 'Enter peer public key')"
          @update:model-value="updateTyping('wgPublicKey', $event)"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('本端私钥 · secretKey', 'Private Key')"
          :model-value="fields.wgSecretKey"
          type="password"
          sensitive
          @update:model-value="updateTyping('wgSecretKey', $event)"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('预共享密钥 · preSharedKey（可选）', 'Pre-Shared Key (Optional)')"
          :model-value="fields.wgPreSharedKey"
          type="password"
          sensitive
          @update:model-value="updateTyping('wgPreSharedKey', $event)"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('本地接口地址 · address', 'Local Interface Address')"
          :model-value="fields.wgAddress"
          placeholder="10.0.0.2/32, fd00::2/128"
          @update:model-value="updateTyping('wgAddress', $event)"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('MTU · mtu', 'MTU')"
          :model-value="fields.wgMtu"
          type="number"
          placeholder="1420"
          @update:model-value="updateTyping('wgMtu', $event)"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('保留字段 · reserved（可选）', 'Reserved Bytes (Optional)')"
          :model-value="fields.wgReserved"
          placeholder="0,0,0"
          @update:model-value="updateTyping('wgReserved', $event)"
          @commit="store.endEditGroup()"
        />
      </template>
    </div>

    <!-- Transport, Security & Dialer Proxy -->
    <div v-if="hasStream" class="space-y-3 border-t border-line-subtle pt-3">
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <template v-if="!isHysteria">
          <UiField
            :label="t('传输方式 · network', 'Transport')"
            :model-value="fields.network"
            :options="transportOptions"
            dropdown
            @update:model-value="updateCommit('network', $event)"
          />
          <UiField
            :label="t('传输安全 · security', 'Security')"
            :model-value="fields.security"
            :options="securityOptions"
            dropdown
            @update:model-value="updateCommit('security', $event)"
          />
        </template>

        <template v-if="fields.network === 'ws' || fields.network === 'httpupgrade'">
          <UiField
            :label="t('路径 · path', 'Path')"
            :model-value="fields.wsPath"
            placeholder="/ws"
            @update:model-value="updateTyping('wsPath', $event)"
            @commit="store.endEditGroup()"
          />
          <UiField
            :label="t('主机域名 · host（可选）', 'Host (Optional)')"
            :model-value="fields.wsHost"
            placeholder="example.com"
            @update:model-value="updateTyping('wsHost', $event)"
            @commit="store.endEditGroup()"
          />
        </template>

        <template v-else-if="fields.network === 'xhttp'">
          <UiField
            :label="t('路径 · path', 'Path')"
            :model-value="fields.xhttpPath"
            placeholder="/xhttp"
            @update:model-value="updateTyping('xhttpPath', $event)"
            @commit="store.endEditGroup()"
          />
          <UiField
            :label="t('主机域名 · host（可选）', 'Host (Optional)')"
            :model-value="fields.xhttpHost"
            placeholder="example.com"
            @update:model-value="updateTyping('xhttpHost', $event)"
            @commit="store.endEditGroup()"
          />
          <UiField
            :label="t('传输模式 · mode', 'XHTTP Mode')"
            :model-value="fields.xhttpMode"
            :options="xhttpModeOptions"
            dropdown
            @update:model-value="updateCommit('xhttpMode', $event)"
          />
        </template>

        <template v-else-if="fields.network === 'grpc'">
          <UiField
            :label="t('服务名 · serviceName', 'Service Name')"
            :model-value="fields.grpcServiceName"
            placeholder="grpc"
            @update:model-value="updateTyping('grpcServiceName', $event)"
            @commit="store.endEditGroup()"
          />
          <UiField
            :label="t('Authority · authority（可选）', 'Authority (Optional)')"
            :model-value="fields.grpcAuthority"
            placeholder="example.com"
            @update:model-value="updateTyping('grpcAuthority', $event)"
            @commit="store.endEditGroup()"
          />
        </template>

        <template v-if="isHysteria || fields.security === 'tls'">
          <UiField
            :label="t('SNI 域名 · serverName', 'TLS Server Name (SNI)')"
            :model-value="fields.tlsServerName"
            placeholder="example.com"
            @update:model-value="updateTyping('tlsServerName', $event)"
            @commit="store.endEditGroup()"
          />
          <UiField
            :label="t('指纹 · fingerprint（可选）', 'Fingerprint (Optional)')"
            :model-value="fields.tlsFingerprint"
            :options="fingerprintOptions"
            dropdown
            clearable
            :placeholder="t('默认', 'Default')"
            @update:model-value="updateCommit('tlsFingerprint', $event)"
          />
          <UiField
            :label="t('ALPN · alpn（逗号分隔）', 'ALPN (comma-separated)')"
            :model-value="fields.tlsAlpn"
            :placeholder="isHysteria ? 'h3' : 'h2, http/1.1'"
            @update:model-value="updateTyping('tlsAlpn', $event)"
            @commit="store.endEditGroup()"
          />
        </template>

        <template v-else-if="fields.security === 'reality'">
          <UiField
            :label="t('SNI 域名 · serverName', 'Server Name (SNI)')"
            :model-value="fields.realityServerName"
            placeholder="www.microsoft.com"
            @update:model-value="updateTyping('realityServerName', $event)"
            @commit="store.endEditGroup()"
          />
          <UiField
            :label="t('公钥 · password', 'Public Key')"
            :model-value="fields.realityPublicKey"
            sensitive
            :placeholder="t('填写服务端公钥', 'Enter server public key')"
            @update:model-value="updateTyping('realityPublicKey', $event)"
            @commit="store.endEditGroup()"
          />
          <UiField
            :label="t('Short ID · shortId', 'Short ID')"
            :model-value="fields.realityShortId"
            placeholder="0123456789abcdef"
            @update:model-value="updateTyping('realityShortId', $event)"
            @commit="store.endEditGroup()"
          />
          <UiField
            :label="t('指纹 · fingerprint', 'Fingerprint')"
            :model-value="fields.realityFingerprint"
            :options="fingerprintOptions"
            dropdown
            clearable
            placeholder="chrome"
            @update:model-value="updateCommit('realityFingerprint', $event)"
          />
          <UiField
            :label="t('SpiderX · spiderX（可选）', 'SpiderX (Optional)')"
            :model-value="fields.realitySpiderX"
            placeholder="/"
            @update:model-value="updateTyping('realitySpiderX', $event)"
            @commit="store.endEditGroup()"
          />
        </template>

        <UiField
          :label="t('前置代理 · dialerProxy（可选）', 'Dialer Proxy (Optional)')"
          :model-value="fields.dialerProxy"
          :options="dialerProxyOptions"
          dropdown
          clearable
          :placeholder="t('直接连接', 'Direct')"
          @update:model-value="updateCommit('dialerProxy', $event)"
        />
      </div>
    </div>

    <!-- Raw Outbound JSON (collapsible for structured protocols, inline for custom/other protocols) -->
    <UiDisclosure
      v-if="isStructured"
      :disclosure-key="`xnode-json-${itemId}`"
      :title="t('原生 JSON 配置 · Outbound JSON', 'Raw Outbound JSON')"
    >
      <CodeEditor
        :model-value="jsonDraft"
        format="json"
        scope="outbound"
        section="groups"
        :rows="8"
        @update:model-value="onJsonInput"
      />
      <p v-if="jsonError" role="alert" class="text-xs text-danger">
        {{ jsonError }}
      </p>
    </UiDisclosure>

    <div v-else class="space-y-1.5">
      <span class="block text-sm font-medium text-ink">
        {{ t("原生 JSON 配置 · Outbound JSON", "Raw Outbound JSON") }}
      </span>
      <CodeEditor
        :model-value="jsonDraft"
        format="json"
        scope="outbound"
        section="groups"
        :rows="8"
        @update:model-value="onJsonInput"
      />
      <p v-if="jsonError" role="alert" class="text-xs text-danger">
        {{ jsonError }}
      </p>
    </div>
  </UiEntryCard>
</template>

