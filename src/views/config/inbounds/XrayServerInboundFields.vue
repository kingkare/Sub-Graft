<script setup>
import { computed, toRaw, useId } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import {
  newXrayFallback,
  newXrayInboundUser,
  newXrayWireguardPeer,
} from "@/shared/model.js";
import UiField from "@/components/ui/UiField.vue";
import UiToggleRow from "@/components/ui/UiToggleRow.vue";
import UiDisclosure from "@/components/ui/UiDisclosure.vue";
import UiButton from "@/components/ui/UiButton.vue";
import UiIcon from "@/components/ui/UiIcon.vue";
import FormattedLabel from "@/components/ui/FormattedLabel.vue";

const SS_METHODS = [
  "2022-blake3-aes-128-gcm",
  "2022-blake3-aes-256-gcm",
  "2022-blake3-chacha20-poly1305",
  "aes-256-gcm",
  "aes-128-gcm",
  "chacha20-ietf-poly1305",
  "xchacha20-ietf-poly1305",
];

const props = defineProps({
  item: { type: Object, required: true },
});

const store = useSubGraft();
const { t } = useI18n();

const instanceId = useId();
const fallbackKeys = new WeakMap();
let fallbackSeq = 0;

function stableFallbackKey(item) {
  const raw = toRaw(item);
  if (!raw || typeof raw !== "object") return instanceId;
  let key = fallbackKeys.get(raw);
  if (!key) {
    key = `${instanceId}-${++fallbackSeq}`;
    fallbackKeys.set(raw, key);
  }
  return key;
}

const itemKey = computed(() => props.item.id ?? stableFallbackKey(props.item));
const isWireguard = computed(() => props.item.type === "wireguard");
const isHysteria = computed(() => props.item.type === "hysteria");
const isShadowsocks = computed(() => props.item.type === "shadowsocks");
const hasPrimaryUsers = computed(() =>
  ["vless", "vmess", "trojan", "hysteria"].includes(props.item.type),
);
const supportsFallbacks = computed(
  () => props.item.type === "vless" || props.item.type === "trojan",
);

const portPlaceholder = computed(() => {
  if (isWireguard.value) return "51820";
  if (isShadowsocks.value) return "8388";
  return "443 / 443,8443";
});

const effectiveTransport = computed(() =>
  isHysteria.value ? "hysteria" : props.item.transport || "raw",
);

const supportsReality = computed(
  () =>
    !isHysteria.value &&
    effectiveTransport.value !== "ws" &&
    effectiveTransport.value !== "httpupgrade",
);

const effectiveSecurity = computed(
  () => props.item.security || (isHysteria.value ? "tls" : "none"),
);

const flowOptions = computed(() => [
  ["none", t("无", "None")],
  ["xtls-rprx-vision", "xtls-rprx-vision"],
]);

const xverOptions = computed(() => [
  ["0", t("禁用", "Off")],
  ["1", "v1"],
  ["2", "v2"],
]);

const masqueradeOptions = computed(() => [
  ["none", t("禁用", "Off")],
  ["proxy", t("反代 · proxy", "Proxy")],
  ["file", t("目录 · file", "File")],
  ["string", t("文本 · string", "String")],
]);

const quicCongestionOptions = computed(() => [
  ["default", t("默认", "Default")],
  ["bbr", "BBR"],
  ["reno", "Reno"],
  ["brutal", "Brutal"],
]);

const tlsMinVersionOptions = computed(() => [
  ["default", t("默认", "Default")],
  ["1.2", "1.2"],
  ["1.3", "1.3"],
]);

const securityOptions = computed(() => {
  const base = isHysteria.value
    ? [["tls", "TLS"]]
    : supportsReality.value
      ? [
          ["none", t("无 · none", "None")],
          ["tls", "TLS"],
          ["reality", "REALITY"],
        ]
      : [
          ["none", t("无 · none", "None")],
          ["tls", "TLS"],
        ];
  const current = effectiveSecurity.value;
  if (!base.some(([v]) => v === current)) {
    const label =
      current === "reality"
        ? "REALITY"
        : current === "none"
          ? t("无 · none", "None")
          : current;
    return [...base, [current, label]];
  }
  return base;
});

const securityHelp = computed(() => {
  if (effectiveSecurity.value === "reality" && !supportsReality.value) {
    return t(
      "REALITY 仅支持 raw / xhttp / grpc 传输方式，请切换传输方式或改用 TLS。",
      "REALITY only supports raw, xhttp, or grpc transport. Switch transport or change security to TLS.",
    );
  }
  return "";
});

function generateUuid() {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

function generateUserUuid(user) {
  user.uuid = generateUuid();
  store.save({ markCustom: true });
}

function addUser() {
  (props.item.users ??= []).push(newXrayInboundUser(props.item.type));
  store.save({ markCustom: true });
}

function removeUser(idx) {
  props.item.users?.splice(idx, 1);
  store.save({ markCustom: true });
}

function addFallback() {
  (props.item.fallbacks ??= []).push(newXrayFallback());
  store.save({ markCustom: true });
}

function removeFallback(idx) {
  props.item.fallbacks?.splice(idx, 1);
  store.save({ markCustom: true });
}

function addPeer() {
  (props.item.peers ??= []).push(newXrayWireguardPeer());
  store.save({ markCustom: true });
}

function removePeer(idx) {
  props.item.peers?.splice(idx, 1);
  store.save({ markCustom: true });
}

function onTransportChange(val) {
  props.item.transport = val;
  if ((val === "ws" || val === "httpupgrade") && props.item.security === "reality") {
    props.item.security = "tls";
  }
  store.save({ markCustom: true });
}
</script>

<template>
  <div class="space-y-3.5">
    <!-- Common server inbound header -->
    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <UiField
        :label="t('标签 · tag', 'Tag')"
        :model-value="item.tag"
        :placeholder="`${item.type}-in`"
        @update:model-value="item.tag = $event"
        @typing="store.saveTyping(`xsrv-tag:${itemKey}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <UiField
        :label="t('监听地址 · listen', 'Listen Address')"
        :model-value="item.listen"
        placeholder="0.0.0.0"
        @update:model-value="item.listen = $event"
        @typing="store.saveTyping(`xsrv-lis:${itemKey}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <UiField
        :label="t('端口 · port', 'Port')"
        :model-value="item.port"
        :placeholder="portPlaceholder"
        @update:model-value="item.port = $event"
        @typing="store.saveTyping(`xsrv-port:${itemKey}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <UiField
        v-if="item.type === 'vless'"
        :label="t('解密参数 · decryption', 'Decryption')"
        :model-value="item.decryption ?? 'none'"
        sensitive
        placeholder="none"
        :help="t('默认 none；启用 VLESS 加密时填入 xray vlessenc 生成的解密字符串。', 'Default is none; paste the decryption string from xray vlessenc when using VLESS encryption.')"
        @update:model-value="item.decryption = $event"
        @typing="store.saveTyping(`xsrv-dec:${itemKey}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <UiField
        v-if="item.type === 'vless'"
        :label="t('入站默认流控 · flow', 'Default Flow')"
        :model-value="item.flow || ''"
        :options="flowOptions"
        omit-value="none"
        inline
        compact
        @update:model-value="item.flow = $event"
        @commit="store.save({ markCustom: true })"
      />
    </div>

    <!-- Primary users list (VLESS / VMess / Trojan / Hysteria2) -->
    <div v-if="hasPrimaryUsers" class="space-y-2 border-t border-line-subtle pt-3">
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-1.5 text-xs font-semibold text-muted">
          <FormattedLabel :text="t('用户列表 · users', 'Users')" />
          <span v-if="(item.users || []).length" class="subgraft-badge">
            {{ item.users.length }}
          </span>
        </div>
        <UiButton variant="soft-primary" size="xs" @click="addUser">
          <UiIcon name="plus" :size="13" />
          <span>{{ t('添加用户', 'Add User') }}</span>
        </UiButton>
      </div>

      <div v-if="!(item.users || []).length" class="subgraft-subcard rounded-lg border-dashed py-4 text-center text-xs text-muted">
        {{ t('尚未添加用户，点击右上角「添加用户」创建凭据。', 'No users yet. Click "Add User" above to create credentials.') }}
      </div>

      <div v-else class="space-y-2">
        <div
          v-for="(u, idx) in item.users"
          :key="u.id ?? idx"
          class="subgraft-subcard space-y-2.5 rounded-lg p-3"
        >
          <div class="flex items-center justify-between gap-2">
            <span class="truncate text-xs font-medium text-muted">
              {{ String(u.email || '').trim() || t(`用户 #${idx + 1}`, `User #${idx + 1}`) }}
            </span>
            <UiButton
              variant="danger"
              size="xs"
              icon-only
              :title="t('删除用户', 'Delete user')"
              :aria-label="t('删除用户', 'Delete user')"
              @click="removeUser(idx)"
            >
              <UiIcon name="trash" :size="13" />
            </UiButton>
          </div>

          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <!-- UUID + Generate button for VLESS / VMess -->
            <div v-if="item.type === 'vless' || item.type === 'vmess'" class="flex items-end gap-2 sm:col-span-2">
              <UiField
                class="min-w-0 flex-1"
                :label="t('用户 UUID · id', 'User UUID')"
                :model-value="u.uuid"
                sensitive
                placeholder="xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx"
                @update:model-value="u.uuid = $event"
                @typing="store.saveTyping(`xsrv-u-id:${itemKey}:${u.id ?? idx}`, { markCustom: true })"
                @commit="store.endEditGroup()"
              />
              <UiButton
                size="md"
                :title="t('随机生成 UUID', 'Generate Random UUID')"
                :aria-label="t('随机生成 UUID', 'Generate Random UUID')"
                @click="generateUserUuid(u)"
              >
                <UiIcon name="refresh" :size="14" />
                <span>{{ t('生成 UUID', 'UUID') }}</span>
              </UiButton>
            </div>

            <!-- Password for Trojan -->
            <UiField
              v-else-if="item.type === 'trojan'"
              :label="t('密码 · password', 'Password')"
              :model-value="u.password"
              type="password"
              sensitive
              wide
              :placeholder="t('填写连接密码', 'Enter password')"
              @update:model-value="u.password = $event"
              @typing="store.saveTyping(`xsrv-u-pw:${itemKey}:${u.id ?? idx}`, { markCustom: true })"
              @commit="store.endEditGroup()"
            />

            <!-- Auth secret for Hysteria2 -->
            <UiField
              v-else-if="item.type === 'hysteria'"
              :label="t('认证密钥 · auth', 'Auth Secret')"
              :model-value="u.auth"
              type="password"
              sensitive
              wide
              :placeholder="t('填写 Hysteria2 认证密钥', 'Enter Hysteria2 auth secret')"
              @update:model-value="u.auth = $event"
              @typing="store.saveTyping(`xsrv-u-auth:${itemKey}:${u.id ?? idx}`, { markCustom: true })"
              @commit="store.endEditGroup()"
            />

            <!-- Flow per-user for VLESS -->
            <UiField
              v-if="item.type === 'vless'"
              :label="t('流控 · flow', 'Flow')"
              :model-value="u.flow || ''"
              :options="flowOptions"
              omit-value="none"
              inline
              compact
              @update:model-value="u.flow = $event"
              @commit="store.save({ markCustom: true })"
            />

            <UiField
              :label="t('用户标识 · email（可选）', 'Email / Identifier (Optional)')"
              :model-value="u.email"
              placeholder="user@example.com"
              @update:model-value="u.email = $event"
              @typing="store.saveTyping(`xsrv-u-em:${itemKey}:${u.id ?? idx}`, { markCustom: true })"
              @commit="store.endEditGroup()"
            />
            <UiField
              :label="t('策略等级 · level', 'Policy Level')"
              :model-value="u.level ?? 0"
              type="number"
              placeholder="0"
              @update:model-value="u.level = $event"
              @typing="store.saveTyping(`xsrv-u-lv:${itemKey}:${u.id ?? idx}`, { markCustom: true })"
              @commit="store.endEditGroup()"
            />
          </div>
        </div>
      </div>
    </div>

    <!-- Shadowsocks settings -->
    <div v-if="isShadowsocks" class="space-y-3 border-t border-line-subtle pt-3">
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <UiField
          :label="t('加密方式 · method', 'Cipher Method')"
          :model-value="item.method || '2022-blake3-aes-128-gcm'"
          :options="SS_METHODS"
          dropdown
          @update:model-value="item.method = $event"
          @commit="store.save({ markCustom: true })"
        />
        <UiField
          :label="t('密码 · password', 'Password')"
          :model-value="item.password"
          type="password"
          sensitive
          :placeholder="t('SS-2022 需填写 Base64 PSK', 'Base64 PSK required for SS-2022')"
          @update:model-value="item.password = $event"
          @typing="store.saveTyping(`xsrv-ss-pw:${itemKey}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('传输协议 · network', 'Network')"
          :model-value="item.network || 'tcp,udp'"
          :options="['tcp,udp', 'tcp', 'udp']"
          inline
          compact
          @update:model-value="item.network = $event"
          @commit="store.save({ markCustom: true })"
        />
        <UiField
          :label="t('用户标识 · email（可选）', 'Email / Identifier (Optional)')"
          :model-value="item.email"
          placeholder="user@example.com"
          @update:model-value="item.email = $event"
          @typing="store.saveTyping(`xsrv-ss-em:${itemKey}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
      </div>

      <UiDisclosure
        :disclosure-key="`xray-srv-ssu-${itemKey}`"
        :title="t('多用户列表 · users（可选）', 'Multi-User List (Optional)')"
      >
        <div class="flex items-center justify-between gap-2">
          <p class="text-xs text-muted">
            {{ t('SS-2022 或 AEAD 多用户模式可在此追加额外凭据。', 'Add extra user credentials for multi-user SS-2022 or AEAD mode.') }}
          </p>
          <UiButton variant="soft-primary" size="xs" @click="addUser">
            <UiIcon name="plus" :size="13" />
            <span>{{ t('添加用户', 'Add User') }}</span>
          </UiButton>
        </div>

        <div v-if="(item.users || []).length" class="space-y-2">
          <div
            v-for="(u, idx) in item.users"
            :key="u.id ?? idx"
            class="subgraft-subcard space-y-2.5 rounded-lg p-3"
          >
            <div class="flex items-center justify-between gap-2">
              <span class="truncate text-xs font-medium text-muted">
                {{ String(u.email || '').trim() || t(`用户 #${idx + 1}`, `User #${idx + 1}`) }}
              </span>
              <UiButton
                variant="danger"
                size="xs"
                icon-only
                :title="t('删除用户', 'Delete user')"
                :aria-label="t('删除用户', 'Delete user')"
                @click="removeUser(idx)"
              >
                <UiIcon name="trash" :size="13" />
              </UiButton>
            </div>
            <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <UiField
                :label="t('密码 · password', 'Password')"
                :model-value="u.password"
                type="password"
                sensitive
                @update:model-value="u.password = $event"
                @typing="store.saveTyping(`xsrv-ssu-pw:${itemKey}:${u.id ?? idx}`, { markCustom: true })"
                @commit="store.endEditGroup()"
              />
              <UiField
                :label="t('加密方式 · method（可选）', 'Cipher Method (Optional)')"
                :model-value="u.method || ''"
                :options="SS_METHODS"
                dropdown
                clearable
                :placeholder="t('跟随入站默认', 'Inherit inbound default')"
                @update:model-value="u.method = $event"
                @commit="store.save({ markCustom: true })"
              />
              <UiField
                :label="t('用户标识 · email（可选）', 'Email / Identifier (Optional)')"
                :model-value="u.email"
                placeholder="user@example.com"
                @update:model-value="u.email = $event"
                @typing="store.saveTyping(`xsrv-ssu-em:${itemKey}:${u.id ?? idx}`, { markCustom: true })"
                @commit="store.endEditGroup()"
              />
              <UiField
                :label="t('策略等级 · level', 'Policy Level')"
                :model-value="u.level ?? 0"
                type="number"
                placeholder="0"
                @update:model-value="u.level = $event"
                @typing="store.saveTyping(`xsrv-ssu-lv:${itemKey}:${u.id ?? idx}`, { markCustom: true })"
                @commit="store.endEditGroup()"
              />
            </div>
          </div>
        </div>
      </UiDisclosure>
    </div>

    <!-- Hysteria2 QUIC & HTTP/3 masquerade settings -->
    <div v-if="isHysteria" class="space-y-2.5 border-t border-line-subtle pt-3">
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <UiField
          :label="t('UDP 空闲超时（秒）· udpIdleTimeout', 'UDP Idle Timeout (s)')"
          :model-value="item.udpIdleTimeout ?? 60"
          type="number"
          placeholder="60"
          @update:model-value="item.udpIdleTimeout = $event"
          @typing="store.saveTyping(`xsrv-hy-idle:${itemKey}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('HTTP/3 伪装模式 · masquerade.type', 'HTTP/3 Masquerade Mode')"
          :model-value="item.masqueradeType || ''"
          :options="masqueradeOptions"
          omit-value="none"
          inline
          compact
          @update:model-value="item.masqueradeType = $event"
          @commit="store.save({ markCustom: true })"
        />
      </div>

      <div v-if="item.masqueradeType === 'proxy'" class="space-y-2">
        <UiField
          :label="t('反代目标地址 · url', 'Proxy Target URL')"
          :model-value="item.masqueradeUrl"
          type="url"
          placeholder="https://www.bing.com"
          @update:model-value="item.masqueradeUrl = $event"
          @typing="store.saveTyping(`xsrv-hy-url:${itemKey}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiToggleRow
          :label="t('重写 Host 请求头 · rewriteHost', 'Rewrite Host Header')"
          :model-value="Boolean(item.masqueradeRewriteHost)"
          @update:model-value="item.masqueradeRewriteHost = $event; store.save({ markCustom: true })"
        />
        <UiToggleRow
          :label="t('跳过上游证书校验 · insecure', 'Skip Upstream TLS Verification')"
          :model-value="Boolean(item.masqueradeInsecure)"
          @update:model-value="item.masqueradeInsecure = $event; store.save({ markCustom: true })"
        />
      </div>

      <UiField
        v-else-if="item.masqueradeType === 'file'"
        :label="t('静态文件目录 · dir', 'Static Directory')"
        :model-value="item.masqueradeDir"
        placeholder="/var/www/html"
        @update:model-value="item.masqueradeDir = $event"
        @typing="store.saveTyping(`xsrv-hy-dir:${itemKey}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />

      <div v-else-if="item.masqueradeType === 'string'" class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <UiField
          :label="t('响应正文 · content', 'Response Content')"
          :model-value="item.masqueradeContent"
          area
          :rows="2"
          wide
          placeholder="Service Unavailable"
          @update:model-value="item.masqueradeContent = $event"
          @typing="store.saveTyping(`xsrv-hy-str:${itemKey}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('HTTP 状态码 · statusCode', 'HTTP Status Code')"
          :model-value="item.masqueradeStatusCode"
          type="number"
          placeholder="503"
          @update:model-value="item.masqueradeStatusCode = $event"
          @typing="store.saveTyping(`xsrv-hy-code:${itemKey}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
      </div>

      <UiField
        v-if="item.masqueradeType"
        :label="t('自定义伪装响应头 · masquerade.headers（每行 Key: Value）', 'Custom Masquerade Headers (Key: Value per line)')"
        :model-value="item.masqueradeHeaders"
        area
        :rows="2"
        placeholder="Server: nginx"
        @update:model-value="item.masqueradeHeaders = $event"
        @typing="store.saveTyping(`xsrv-hy-hdr:${itemKey}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />

      <div class="grid grid-cols-1 gap-3 border-t border-line-subtle pt-2.5 sm:grid-cols-2">
        <UiField
          :label="t('Salamander 混淆密码 · finalmask.udp', 'Salamander Obfs Password')"
          :model-value="item.salamanderPassword"
          type="password"
          sensitive
          :placeholder="t('留空不启用 Salamander 混淆', 'Leave empty to disable Salamander obfs')"
          @update:model-value="item.salamanderPassword = $event"
          @typing="store.saveTyping(`xsrv-hy-sal:${itemKey}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('QUIC 拥塞控制 · finalmask.quicParams.congestion', 'QUIC Congestion Control')"
          :model-value="item.quicCongestion || ''"
          :options="quicCongestionOptions"
          omit-value="default"
          inline
          compact
          @update:model-value="item.quicCongestion = $event"
          @commit="store.save({ markCustom: true })"
        />
        <UiField
          v-if="item.quicCongestion === 'brutal' || item.quicBrutalUp"
          :label="t('Brutal 上行带宽 · brutalUp', 'Brutal Uplink')"
          :model-value="item.quicBrutalUp"
          placeholder="100 mbps"
          @update:model-value="item.quicBrutalUp = $event"
          @typing="store.saveTyping(`xsrv-hy-up:${itemKey}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          v-if="item.quicCongestion === 'brutal' || item.quicBrutalDown"
          :label="t('Brutal 下行带宽 · brutalDown', 'Brutal Downlink')"
          :model-value="item.quicBrutalDown"
          placeholder="100 mbps"
          @update:model-value="item.quicBrutalDown = $event"
          @typing="store.saveTyping(`xsrv-hy-dn:${itemKey}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
      </div>
    </div>

    <!-- WireGuard settings & peers -->
    <div v-if="isWireguard" class="space-y-3 border-t border-line-subtle pt-3">
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <UiField
          :label="t('服务端私钥 · secretKey', 'Server Private Key')"
          :model-value="item.secretKey"
          type="password"
          sensitive
          :placeholder="t('Base64 私钥', 'Base64 private key')"
          @update:model-value="item.secretKey = $event"
          @typing="store.saveTyping(`xsrv-wg-sk:${itemKey}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          label="MTU"
          :model-value="item.mtu ?? 1420"
          type="number"
          placeholder="1420"
          @update:model-value="item.mtu = $event"
          @typing="store.saveTyping(`xsrv-wg-mtu:${itemKey}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
      </div>

      <div class="space-y-2">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-1.5 text-xs font-semibold text-muted">
            <FormattedLabel :text="t('对端列表 · peers', 'Peers')" />
            <span v-if="(item.peers || []).length" class="subgraft-badge">
              {{ item.peers.length }}
            </span>
          </div>
          <UiButton variant="soft-primary" size="xs" @click="addPeer">
            <UiIcon name="plus" :size="13" />
            <span>{{ t('添加对端', 'Add Peer') }}</span>
          </UiButton>
        </div>

        <div v-if="!(item.peers || []).length" class="subgraft-subcard rounded-lg border-dashed py-4 text-center text-xs text-muted">
          {{ t('尚未添加 WireGuard 对端，点击右上角「添加对端」。', 'No WireGuard peers yet. Click "Add Peer" above.') }}
        </div>

        <div v-else class="space-y-2">
          <div
            v-for="(peer, idx) in item.peers"
            :key="peer.id ?? idx"
            class="subgraft-subcard space-y-2.5 rounded-lg p-3"
          >
            <div class="flex items-center justify-between gap-2">
              <span class="truncate text-xs font-medium text-muted">
                {{ String(peer.email || '').trim() || t(`对端 #${idx + 1}`, `Peer #${idx + 1}`) }}
              </span>
              <UiButton
                variant="danger"
                size="xs"
                icon-only
                :title="t('删除对端', 'Delete peer')"
                :aria-label="t('删除对端', 'Delete peer')"
                @click="removePeer(idx)"
              >
                <UiIcon name="trash" :size="13" />
              </UiButton>
            </div>

            <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <UiField
                :label="t('客户端公钥 · publicKey', 'Peer Public Key')"
                :model-value="peer.publicKey"
                :placeholder="t('Base64 公钥', 'Base64 public key')"
                @update:model-value="peer.publicKey = $event"
                @typing="store.saveTyping(`xsrv-wgp-pk:${itemKey}:${peer.id ?? idx}`, { markCustom: true })"
                @commit="store.endEditGroup()"
              />
              <UiField
                :label="t('预共享密钥 · preSharedKey（可选）', 'Pre-Shared Key (Optional)')"
                :model-value="peer.preSharedKey"
                type="password"
                sensitive
                @update:model-value="peer.preSharedKey = $event"
                @typing="store.saveTyping(`xsrv-wgp-psk:${itemKey}:${peer.id ?? idx}`, { markCustom: true })"
                @commit="store.endEditGroup()"
              />
              <UiField
                :label="t('允许网段 · allowedIPs（每行一个）', 'Allowed IPs (one per line)')"
                :model-value="peer.allowedIPs"
                area
                :rows="2"
                wide
                placeholder="10.0.0.2/32"
                @update:model-value="peer.allowedIPs = $event"
                @typing="store.saveTyping(`xsrv-wgp-ips:${itemKey}:${peer.id ?? idx}`, { markCustom: true })"
                @commit="store.endEditGroup()"
              />
              <UiField
                :label="t('保活间隔（秒）· keepAlive', 'Keepalive (s)')"
                :model-value="peer.keepAlive ?? 0"
                type="number"
                placeholder="0"
                @update:model-value="peer.keepAlive = $event"
                @typing="store.saveTyping(`xsrv-wgp-ka:${itemKey}:${peer.id ?? idx}`, { markCustom: true })"
                @commit="store.endEditGroup()"
              />
              <UiField
                :label="t('对端标识 · email（可选）', 'Email / Identifier (Optional)')"
                :model-value="peer.email"
                placeholder="peer@example.com"
                @update:model-value="peer.email = $event"
                @typing="store.saveTyping(`xsrv-wgp-em:${itemKey}:${peer.id ?? idx}`, { markCustom: true })"
                @commit="store.endEditGroup()"
              />
              <UiField
                :label="t('策略等级 · level', 'Policy Level')"
                :model-value="peer.level ?? 0"
                type="number"
                placeholder="0"
                @update:model-value="peer.level = $event"
                @typing="store.saveTyping(`xsrv-wgp-lv:${itemKey}:${peer.id ?? idx}`, { markCustom: true })"
                @commit="store.endEditGroup()"
              />
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Fallbacks (VLESS / Trojan) -->
    <UiDisclosure
      v-if="supportsFallbacks"
      :disclosure-key="`xray-srv-fb-${itemKey}`"
      :title="t('回落分流 · fallbacks', 'Fallbacks')"
    >
      <div class="flex items-center justify-between gap-2">
        <p class="text-xs text-muted">
          {{ t('非代理流量按 SNI、ALPN 或路径转发至本地 Web 服务或端口。', 'Routes non-proxy traffic to a local web server or port by SNI, ALPN, or path.') }}
        </p>
        <UiButton variant="soft-primary" size="xs" @click="addFallback">
          <UiIcon name="plus" :size="13" />
          <span>{{ t('添加回落', 'Add Fallback') }}</span>
        </UiButton>
      </div>

      <div v-if="(item.fallbacks || []).length" class="space-y-2">
        <div
          v-for="(fb, idx) in item.fallbacks"
          :key="fb.id ?? idx"
          class="subgraft-subcard space-y-2.5 rounded-lg p-3"
        >
          <div class="flex items-center justify-between gap-2">
            <span class="truncate text-xs font-medium text-muted">
              {{ String(fb.dest || '').trim() || t(`回落 #${idx + 1}`, `Fallback #${idx + 1}`) }}
            </span>
            <UiButton
              variant="danger"
              size="xs"
              icon-only
              :title="t('删除回落', 'Delete fallback')"
              :aria-label="t('删除回落', 'Delete fallback')"
              @click="removeFallback(idx)"
            >
              <UiIcon name="trash" :size="13" />
            </UiButton>
          </div>
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <UiField
              :label="t('目标地址 · dest', 'Destination')"
              :model-value="fb.dest"
              placeholder="80 / 127.0.0.1:8080"
              @update:model-value="fb.dest = $event"
              @typing="store.saveTyping(`xsrv-fb-d:${itemKey}:${fb.id ?? idx}`, { markCustom: true })"
              @commit="store.endEditGroup()"
            />
            <UiField
              :label="t('SNI 域名 · name（可选）', 'SNI Hostname (Optional)')"
              :model-value="fb.name"
              placeholder="example.com"
              @update:model-value="fb.name = $event"
              @typing="store.saveTyping(`xsrv-fb-n:${itemKey}:${fb.id ?? idx}`, { markCustom: true })"
              @commit="store.endEditGroup()"
            />
            <UiField
              :label="t('ALPN · alpn（可选）', 'ALPN (Optional)')"
              :model-value="fb.alpn"
              placeholder="h2"
              @update:model-value="fb.alpn = $event"
              @typing="store.saveTyping(`xsrv-fb-a:${itemKey}:${fb.id ?? idx}`, { markCustom: true })"
              @commit="store.endEditGroup()"
            />
            <UiField
              :label="t('路径 · path（可选）', 'Path (Optional)')"
              :model-value="fb.path"
              placeholder="/ws"
              @update:model-value="fb.path = $event"
              @typing="store.saveTyping(`xsrv-fb-p:${itemKey}:${fb.id ?? idx}`, { markCustom: true })"
              @commit="store.endEditGroup()"
            />
            <UiField
              :label="t('PROXY Protocol · xver', 'PROXY Protocol Version')"
              :model-value="String(fb.xver ?? 0)"
              :options="xverOptions"
              inline
              compact
              @update:model-value="fb.xver = Number($event)"
              @commit="store.save({ markCustom: true })"
            />
          </div>
        </div>
      </div>
    </UiDisclosure>

    <!-- Transport & Security (non-WireGuard server protocols) -->
    <div v-if="!isWireguard" class="space-y-3 border-t border-line-subtle pt-3">
      <div class="text-xs font-semibold text-muted">
        <FormattedLabel :text="t('传输与加密 · streamSettings', 'Transport & Security')" />
      </div>

      <!-- Transport selector (non-Hysteria2) -->
      <div v-if="!isHysteria" class="space-y-2.5">
        <UiField
          :label="t('传输方式 · network', 'Transport')"
          :model-value="effectiveTransport"
          :options="['raw', 'xhttp', 'ws', 'grpc', 'httpupgrade']"
          inline
          compact
          @update:model-value="onTransportChange($event)"
        />

        <!-- XHTTP transport -->
        <div v-if="effectiveTransport === 'xhttp'" class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <UiField
            :label="t('路径 · path', 'Path')"
            :model-value="item.xhttpPath"
            placeholder="/xhttp"
            @update:model-value="item.xhttpPath = $event"
            @typing="store.saveTyping(`xsrv-xh-p:${itemKey}`, { markCustom: true })"
            @commit="store.endEditGroup()"
          />
          <UiField
            :label="t('主机域名 · host（可选）', 'Host (Optional)')"
            :model-value="item.xhttpHost"
            placeholder="example.com"
            @update:model-value="item.xhttpHost = $event"
            @typing="store.saveTyping(`xsrv-xh-h:${itemKey}`, { markCustom: true })"
            @commit="store.endEditGroup()"
          />
          <UiField
            :label="t('传输模式 · mode', 'XHTTP Mode')"
            :model-value="item.xhttpMode || 'auto'"
            :options="['auto', 'packet-up', 'stream-up', 'stream-one']"
            inline
            compact
            @update:model-value="item.xhttpMode = $event"
            @commit="store.save({ markCustom: true })"
          />
        </div>

        <!-- WebSocket / HTTPUpgrade transport -->
        <div
          v-else-if="effectiveTransport === 'ws' || effectiveTransport === 'httpupgrade'"
          class="grid grid-cols-1 gap-3 sm:grid-cols-2"
        >
          <UiField
            :label="t('路径 · path', 'Path')"
            :model-value="item.wsPath"
            placeholder="/ws"
            @update:model-value="item.wsPath = $event"
            @typing="store.saveTyping(`xsrv-ws-p:${itemKey}`, { markCustom: true })"
            @commit="store.endEditGroup()"
          />
          <UiField
            :label="t('主机域名 · host（可选）', 'Host (Optional)')"
            :model-value="item.wsHost"
            placeholder="example.com"
            @update:model-value="item.wsHost = $event"
            @typing="store.saveTyping(`xsrv-ws-h:${itemKey}`, { markCustom: true })"
            @commit="store.endEditGroup()"
          />
        </div>

        <!-- gRPC transport -->
        <div v-else-if="effectiveTransport === 'grpc'" class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <UiField
            :label="t('服务名 · serviceName', 'Service Name')"
            :model-value="item.grpcServiceName"
            placeholder="grpc"
            @update:model-value="item.grpcServiceName = $event"
            @typing="store.saveTyping(`xsrv-gr-s:${itemKey}`, { markCustom: true })"
            @commit="store.endEditGroup()"
          />
          <UiField
            :label="t('Authority · authority（可选）', 'Authority (Optional)')"
            :model-value="item.grpcAuthority"
            placeholder="example.com"
            @update:model-value="item.grpcAuthority = $event"
            @typing="store.saveTyping(`xsrv-gr-a:${itemKey}`, { markCustom: true })"
            @commit="store.endEditGroup()"
          />
        </div>

        <UiToggleRow
          v-if="['raw', 'ws', 'httpupgrade'].includes(effectiveTransport)"
          :label="t('接收 PROXY Protocol · acceptProxyProtocol', 'Accept PROXY Protocol')"
          :model-value="Boolean(item.acceptProxyProtocol)"
          @update:model-value="item.acceptProxyProtocol = $event; store.save({ markCustom: true })"
        />
      </div>

      <!-- Security selector -->
      <UiField
        :label="t('传输层安全 · security', 'Security')"
        :model-value="effectiveSecurity"
        :options="securityOptions"
        :help="securityHelp"
        inline
        compact
        @update:model-value="item.security = $event"
        @commit="store.save({ markCustom: true })"
      />

      <!-- TLS settings -->
      <div v-if="effectiveSecurity === 'tls'" class="space-y-2.5">
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <UiField
            :label="t('证书路径 · certificateFile', 'Certificate File')"
            :model-value="item.tlsCertFile"
            placeholder="/etc/xray/cert.pem"
            @update:model-value="item.tlsCertFile = $event"
            @typing="store.saveTyping(`xsrv-tls-c:${itemKey}`, { markCustom: true })"
            @commit="store.endEditGroup()"
          />
          <UiField
            :label="t('私钥路径 · keyFile', 'Key File')"
            :model-value="item.tlsKeyFile"
            placeholder="/etc/xray/key.pem"
            @update:model-value="item.tlsKeyFile = $event"
            @typing="store.saveTyping(`xsrv-tls-k:${itemKey}`, { markCustom: true })"
            @commit="store.endEditGroup()"
          />
          <UiField
            :label="t('ALPN · alpn（逗号或换行分隔）', 'ALPN (comma or line separated)')"
            :model-value="item.tlsAlpn"
            :placeholder="isHysteria ? 'h3' : 'h2, http/1.1'"
            @update:model-value="item.tlsAlpn = $event"
            @typing="store.saveTyping(`xsrv-tls-alpn:${itemKey}`, { markCustom: true })"
            @commit="store.endEditGroup()"
          />
          <UiField
            :label="t('最低版本 · minVersion', 'Min TLS Version')"
            :model-value="item.tlsMinVersion || ''"
            :options="tlsMinVersionOptions"
            omit-value="default"
            inline
            compact
            @update:model-value="item.tlsMinVersion = $event"
            @commit="store.save({ markCustom: true })"
          />
          <UiField
            :label="t('ECH 服务端密钥 · echServerKeys（可选）', 'ECH Server Keys (Optional)')"
            :model-value="item.tlsEchServerKeys"
            type="password"
            sensitive
            wide
            :placeholder="t('留空禁用；填入 xray tls ech 生成的服务端密钥', 'Leave empty to disable; paste keys from xray tls ech')"
            @update:model-value="item.tlsEchServerKeys = $event"
            @typing="store.saveTyping(`xsrv-tls-ech:${itemKey}`, { markCustom: true })"
            @commit="store.endEditGroup()"
          />
        </div>
        <UiToggleRow
          :label="t('拒绝未知 SNI · rejectUnknownSni', 'Reject Unknown SNI')"
          :model-value="Boolean(item.tlsRejectUnknownSni)"
          @update:model-value="item.tlsRejectUnknownSni = $event; store.save({ markCustom: true })"
        />
      </div>

      <!-- REALITY settings -->
      <div v-else-if="effectiveSecurity === 'reality'" class="space-y-2.5">
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <UiField
            :label="t('回落目标 · target', 'Target Destination')"
            :model-value="item.realityTarget"
            placeholder="www.microsoft.com:443"
            @update:model-value="item.realityTarget = $event"
            @typing="store.saveTyping(`xsrv-r-tgt:${itemKey}`, { markCustom: true })"
            @commit="store.endEditGroup()"
          />
          <UiField
            :label="t('服务端私钥 · privateKey', 'Server Private Key')"
            :model-value="item.realityPrivateKey"
            type="password"
            sensitive
            :placeholder="t('通过 xray x25519 生成', 'Generate via xray x25519')"
            @update:model-value="item.realityPrivateKey = $event"
            @typing="store.saveTyping(`xsrv-r-pk:${itemKey}`, { markCustom: true })"
            @commit="store.endEditGroup()"
          />
          <UiField
            :label="t('伪装域名 · serverNames（每行一个）', 'Server Names (one per line)')"
            :model-value="item.realityServerNames"
            area
            :rows="2"
            placeholder="www.microsoft.com"
            @update:model-value="item.realityServerNames = $event"
            @typing="store.saveTyping(`xsrv-r-sni:${itemKey}`, { markCustom: true })"
            @commit="store.endEditGroup()"
          />
          <UiField
            :label="t('Short ID · shortIds（每行一个）', 'Short IDs (one per line)')"
            :model-value="item.realityShortIds"
            area
            :rows="2"
            placeholder="0123456789abcdef"
            @update:model-value="item.realityShortIds = $event"
            @typing="store.saveTyping(`xsrv-r-sid:${itemKey}`, { markCustom: true })"
            @commit="store.endEditGroup()"
          />
        </div>

        <UiDisclosure
          :disclosure-key="`xray-srv-reality-${itemKey}`"
          :title="t('REALITY 高级参数', 'Advanced REALITY Options')"
        >
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <UiField
              :label="t('PROXY Protocol · xver', 'PROXY Protocol Version')"
              :model-value="String(item.realityXver ?? 0)"
              :options="xverOptions"
              inline
              compact
              @update:model-value="item.realityXver = Number($event)"
              @commit="store.save({ markCustom: true })"
            />
            <UiField
              :label="t('最低客户端版本 · minClientVer', 'Min Client Version')"
              :model-value="item.realityMinClientVer"
              placeholder="1.8.0"
              @update:model-value="item.realityMinClientVer = $event"
              @typing="store.saveTyping(`xsrv-r-minv:${itemKey}`, { markCustom: true })"
              @commit="store.endEditGroup()"
            />
            <UiField
              :label="t('最高客户端版本 · maxClientVer', 'Max Client Version')"
              :model-value="item.realityMaxClientVer"
              :placeholder="t('可选', 'Optional')"
              @update:model-value="item.realityMaxClientVer = $event"
              @typing="store.saveTyping(`xsrv-r-maxv:${itemKey}`, { markCustom: true })"
              @commit="store.endEditGroup()"
            />
            <UiField
              :label="t('最大时钟偏差（毫秒）· maxTimeDiff', 'Max Time Diff (ms)')"
              :model-value="item.realityMaxTimeDiff"
              type="number"
              placeholder="60000"
              @update:model-value="item.realityMaxTimeDiff = $event"
              @typing="store.saveTyping(`xsrv-r-diff:${itemKey}`, { markCustom: true })"
              @commit="store.endEditGroup()"
            />
            <UiField
              :label="t('抗量子签名种子 · mldsa65Seed（可选）', 'ML-DSA-65 Seed (Optional)')"
              :model-value="item.realityMldsa65Seed"
              type="password"
              sensitive
              wide
              :placeholder="t('留空禁用；填入 xray mldsa65 生成的种子', 'Leave empty to disable; paste seed from xray mldsa65')"
              @update:model-value="item.realityMldsa65Seed = $event"
              @typing="store.saveTyping(`xsrv-r-mldsa:${itemKey}`, { markCustom: true })"
              @commit="store.endEditGroup()"
            />
          </div>
          <UiToggleRow
            :label="t('输出调试信息 · show', 'Show Debug Output')"
            :model-value="Boolean(item.realityShow)"
            @update:model-value="item.realityShow = $event; store.save({ markCustom: true })"
          />
        </UiDisclosure>
      </div>
    </div>

    <!-- Access control & sniffing (non-WireGuard) -->
    <UiDisclosure
      v-if="!isWireguard"
      :disclosure-key="`xray-srv-acl-${itemKey}`"
      :title="t('访问控制与嗅探 · finalmask / sniffing', 'Access Control & Sniffing')"
    >
      <UiToggleRow
        :label="t('启用入站流量嗅探 · sniffing', 'Enable Inbound Sniffing')"
        :model-value="item.sniffing !== false"
        @update:model-value="item.sniffing = $event; store.save({ markCustom: true })"
      />
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <UiField
          :label="t('允许来源 IP · allowedSourceIPs（每行一个）', 'Allowed Source IPs (one per line)')"
          :model-value="item.allowedSourceIPs"
          area
          :rows="2"
          placeholder="192.168.1.0/24"
          @update:model-value="item.allowedSourceIPs = $event"
          @typing="store.saveTyping(`xsrv-allow:${itemKey}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('屏蔽来源 IP · blockedSourceIPs（每行一个）', 'Blocked Source IPs (one per line)')"
          :model-value="item.blockedSourceIPs"
          area
          :rows="2"
          placeholder="10.0.0.0/8"
          @update:model-value="item.blockedSourceIPs = $event"
          @typing="store.saveTyping(`xsrv-block:${itemKey}`, { markCustom: true })"
          @commit="store.endEditGroup()"
        />
      </div>
    </UiDisclosure>
  </div>
</template>
