<script setup>
import { computed } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import {
  SINGBOX_GROUP_TYPES,
  SUBSCRIPTION_ALL_ID,
  SUBSCRIPTION_MANUAL_ID,
  groupIncludedSubscriptions,
  isEntryEnabled,
  isSingboxClient,
  isSingboxLx,
  singboxOutboundTypes,
  supportsRemoteSubscriptions,
} from "@/shared/model.js";
import { singboxDomainResolverTag } from "@/shared/compiler/shared.js";
import { withAddRow } from "@/utils/format-label.js";
import { resolverOptions as getResolverOptions } from "@/utils/singbox-options.js";
import SectionHeader from "@/components/subgraft/SectionHeader.vue";
import UiTabs from "@/components/ui/UiTabs.vue";
import UiButton from "@/components/ui/UiButton.vue";
import UiIcon from "@/components/ui/UiIcon.vue";
import UiEntryCard from "@/components/ui/UiEntryCard.vue";
import UiEntryList from "@/components/ui/UiEntryList.vue";
import UiSwitch from "@/components/ui/UiSwitch.vue";
import UiField from "@/components/ui/UiField.vue";
import UiAddRow from "@/components/ui/UiAddRow.vue";
import NativeExtensionsPanel from "@/components/subgraft/NativeExtensionsPanel.vue";
import SingboxOutboundFields from "./SingboxOutboundFields.vue";
import PolicyGroupFields from "./PolicyGroupFields.vue";
import RemoteSubscriptionsPanel from "./RemoteSubscriptionsPanel.vue";

const store = useSubGraft();
const { t, locale } = useI18n();
const client = computed(() => store.state.project.client);
const isSingbox = computed(() => isSingboxClient(client.value));
const isLx = computed(() => isSingboxLx(client.value));
const c = computed(() => store.cfg.value);
const supportsRemote = computed(() => supportsRemoteSubscriptions(client.value));

const activeTab = computed({
  get: () => (supportsRemote.value ? store.currentTab("groups", "local") : "local"),
  set: (v) => {
    if (supportsRemote.value) store.setTab("groups", v);
  },
});

const groupTabs = computed(() => [
  ["local", t("策略组", "Policy Groups")],
  ["remote", t("远程代理", "Remote Proxies")],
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

const dnsServerOptions = computed(() => getResolverOptions(c.value));

const groupTypeOptions = computed(() => {
  if (isSingbox.value) {
    return singboxOutboundTypes(locale.value, client.value);
  }
  if (client.value === "quantumultx") {
    return [
      ["select", t("static", "Static")],
      ["url-test", t("url-latency-benchmark", "URL Latency")],
      ["fallback", t("available", "Fallback")],
      ["load-balance", t("round-robin", "Round Robin")],
    ];
  }
  return [
    ["select", t("select", "Select")],
    ["url-test", t("url-test", "URL Test")],
    ["fallback", t("fallback", "Fallback")],
    ["load-balance", t("load-balance", "Load Balance")],
  ];
});

const isSingboxGroup = (g) =>
  !isSingbox.value || SINGBOX_GROUP_TYPES.has(g.type);
const isSingboxDirect = (g) => isSingbox.value && g.type === "direct";
const isSingboxCustom = (g) => isSingbox.value && g.type === "custom";
const isSingboxProtocol = (g) =>
  isSingbox.value &&
  !SINGBOX_GROUP_TYPES.has(g.type) &&
  g.type !== "direct" &&
  g.type !== "custom";

const QX_GROUP_TYPE_BADGES = {
  select: "static",
  "url-test": "url-latency-benchmark",
  fallback: "available",
  "load-balance": "round-robin",
};

function groupTypeBadge(g) {
  if (isSingbox.value) {
    if (g.type === "select") return "selector";
    if (g.type === "url-test") {
      if (isLx.value && g.urltestMode && g.urltestMode !== "fastest") {
        return `urltest · ${g.urltestMode}`;
      }
      return "urltest";
    }
    if (g.type === "custom") return "JSON";
  }
  if (client.value === "quantumultx" && Object.hasOwn(QX_GROUP_TYPE_BADGES, g.type)) {
    return QX_GROUP_TYPE_BADGES[g.type];
  }
  return g.type;
}

const customPreviewCache = new WeakMap();

function customOutboundPreview(g) {
  const raw = String(g.values || "").trim();
  const currentLocale = locale.value;
  const cached = customPreviewCache.get(g);
  if (cached && cached.raw === raw && cached.locale === currentLocale) return cached.preview;
  const fallback = t("自定义 JSON 出站", "Custom JSON Outbound");
  let preview = fallback;
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        preview =
          [
            parsed.type,
            parsed.server
              ? `${parsed.server}${parsed.server_port ? `:${parsed.server_port}` : ""}`
              : "",
          ]
            .filter(Boolean)
            .join(" · ") || fallback;
      }
    } catch {
      // Ignore parse error in preview text
    }
  }
  customPreviewCache.set(g, { raw, locale: currentLocale, preview });
  return preview;
}

function groupPreview(g) {
  if (isSingboxCustom(g)) return customOutboundPreview(g);
  if (isSingboxDirect(g)) {
    const resolverTag = singboxDomainResolverTag(g.domainResolver);
    return (
      [
        g.detour ? `${t("detour", "Outbound")}: ${g.detour}` : "",
        resolverTag ? `${t("dns", "DNS")}: ${resolverTag}` : "",
        g.bindInterface ? `${t("iface", "Interface")}: ${g.bindInterface}` : "",
        g.networkStrategy || "",
      ]
        .filter(Boolean)
        .join(" · ") || t("直连出站", "Direct Outbound")
    );
  }
  if (isSingboxProtocol(g)) {
    if (g.type === "chain") {
      return (g.members || []).join(" → ") || t("代理链", "Proxy Chain");
    }
    if (g.type === "impair") {
      return (
        [g.impairProfile, g.impairRate, g.impairDelay, g.impairLoss]
          .filter(Boolean)
          .join(" · ") || t("网络损伤测试", "Network Impair")
      );
    }
    return (
      [
        g.server ? `${g.server}${g.serverPort ? `:${g.serverPort}` : ""}` : "",
        g.type === "masque" ? g.profile || "cloudflare" : "",
        g.type === "trusttunnel" ? (g.quic ? "HTTP/3" : "HTTP/2") : "",
        g.detour ? `${t("detour", "Outbound")}: ${g.detour}` : "",
        g.network || "",
      ]
        .filter(Boolean)
        .join(" · ") || t(`${g.type} 出站`, `${g.type} Outbound`)
    );
  }
  const selectedSubs = groupIncludedSubscriptions(g);
  let subLabel = "";
  if (selectedSubs.includes(SUBSCRIPTION_ALL_ID)) {
    subLabel = t("全部节点", "All Nodes");
  } else if (selectedSubs.length) {
    subLabel = selectedSubs
      .map((id) =>
        id === SUBSCRIPTION_MANUAL_ID
          ? t("手动导入节点", "Manual Nodes")
          : subNameMap.value.get(id) || t("已删除订阅", "Removed Subscription"),
      )
      .join(", ");
  }
  const regexBits = [
    g.filter ? `/${g.filter}/` : "",
    g.excludeFilter ? t(`排除 /${g.excludeFilter}/`, `Exclude /${g.excludeFilter}/`) : "",
  ].filter(Boolean);
  if (subLabel && regexBits.length) {
    subLabel = `${subLabel} (${regexBits.join(" · ")})`;
  } else if (!subLabel && regexBits.length) {
    subLabel = regexBits.join(" · ");
  }
  return [subLabel, (g.members || []).join(", ")].filter(Boolean).join(" + ");
}

const groupAddPos = computed(() =>
  store.addPosition("groups", c.value.groups.length, 0),
);
const groupEntries = computed(() =>
  withAddRow(c.value.groups, groupAddPos.value, (g, idx) => g.id ?? idx).map(
    (entry) => {
      if (entry.isAdd) return entry;
      const typeBadge = groupTypeBadge(entry.item);
      return {
        ...entry,
        enabled: isEntryEnabled(c.value, "groups", entry.item, entry.idx),
        typeBadge,
        displayName: String(entry.item.name || "").trim() || typeBadge,
        preview: groupPreview(entry.item),
      };
    },
  ),
);

const SINGBOX_USER_PASS_TYPES = new Set(["socks", "http", "naive", "ssh", "trusttunnel"]);
const SINGBOX_PASSWORD_TYPES = new Set([
  "socks", "http", "naive", "ssh", "trusttunnel",
  "shadowsocks", "trojan", "hysteria2", "anytls", "shadowtls", "tuic",
]);
const SINGBOX_UUID_TYPES = new Set(["vmess", "vless", "tuic"]);
const SINGBOX_NETWORK_TYPES = new Set([
  "socks", "shadowsocks", "vmess", "trojan", "vless", "hysteria", "hysteria2", "tuic", "trusttunnel",
]);
const SINGBOX_SERVERLESS_TYPES = new Set(["tor", "bridge", "tailcat", "impair", "chain"]);
const SINGBOX_HYSTERIA2_FIELDS = [
  "serverPorts", "hopInterval", "hopIntervalMax",
  "upMbps", "downMbps", "obfsType", "obfsPassword", "bbrProfile",
  "tlsEnabled", "tlsServerName", "tlsInsecure", "tlsAlpn",
];
const SINGBOX_LX_MASQUE_FIELDS = [
  "profile", "vhttp", "uri", "privateKey", "publicKey", "ip", "ipv6", "mtu",
  "idleTimeout", "keepAlivePeriod", "networkList",
  "tlsServerName", "tlsDisableSni", "tlsInsecure", "tlsFragment", "tlsRecordFragment", "tlsFragmentFallbackDelay",
];
const SINGBOX_LX_TRUSTTUNNEL_FIELDS = [
  "quic", "quicCongestionControl", "healthCheck", "idleTimeout",
  "tlsEnabled", "tlsServerName", "tlsInsecure", "tlsAlpn", "tlsUtlsFingerprint", "tlsFragment", "tlsRecordFragment",
];
const SINGBOX_LX_IMPAIR_FIELDS = [
  "impairProfile", "impairRate", "impairQueue", "impairDelay", "impairJitter",
  "impairLoss", "impairLossBurst", "impairSeed", "impairStart",
];
const SINGBOX_LX_WIREGUARD_FIELDS = [
  "wgSystem", "mtu", "address", "privateKey", "publicKey", "preSharedKey", "allowedIps", "persistentKeepalive",
  "jc", "jmin", "jmax", "s1", "s2", "s3", "s4", "h1", "h2", "h3", "h4",
  "i1", "i2", "i3", "i4", "i5", "awgId", "awgIp", "awgIb",
  "headerProtectionKey", "contentPaddingAddition", "rekeyAfterTime", "rekeyTimeout",
  "rejectAfterTime", "keepaliveTimeout", "maxHandshakeAttempts", "randomTrailers", "disableCookies",
];
const SINGBOX_LX_XHTTP_FIELDS = [
  "transportType", "xhttpMode", "xhttpHost", "xhttpPath", "xhttpPaddingBytes", "xhttpNoGrpcHeader",
];
const SINGBOX_DIRECT_EXTRA_DIALER_FIELDS = [
  "bindInterface", "inet4BindAddress", "inet6BindAddress", "bindAddressNoPort",
  "protectPath", "routingMark", "reuseAddr", "netns", "tcpMultiPath",
  "disableTcpKeepAlive", "tcpKeepAlive", "tcpKeepAliveInterval",
  "networkType", "fallbackNetworkType", "fallbackDelay",
];
const SINGBOX_BASIC_DIALER_FIELDS = [
  "detour", "domainResolver", "networkStrategy",
  "connectTimeout", "tcpFastOpen", "udpFragment",
];

function clearFields(obj, keys) {
  for (const key of keys) {
    if (key in obj) delete obj[key];
  }
}

function onGroupTypeChange(g, nextType) {
  const prevType = g.type;
  g.type = nextType;
  if (isSingbox.value && prevType !== nextType) {
    const isGroup = SINGBOX_GROUP_TYPES.has(nextType);
    const isDirect = nextType === "direct";
    const isCustom = nextType === "custom";
    const isProto = !isGroup && !isDirect && !isCustom;

    if (!isProto || SINGBOX_SERVERLESS_TYPES.has(nextType)) {
      clearFields(g, ["server", "serverPort", "server_port", "port"]);
    }
    if (!SINGBOX_USER_PASS_TYPES.has(nextType)) delete g.username;
    if (!SINGBOX_PASSWORD_TYPES.has(nextType)) delete g.password;
    if (!SINGBOX_UUID_TYPES.has(nextType)) delete g.uuid;
    if (nextType !== "shadowsocks") delete g.method;
    if (!SINGBOX_NETWORK_TYPES.has(nextType)) delete g.network;
    if (nextType !== "vless") delete g.encryption;
    if (!["vless", "vmess", "trojan"].includes(nextType)) clearFields(g, SINGBOX_LX_XHTTP_FIELDS);
    if (nextType !== "chain") delete g.rewrite;
    if (nextType !== "hysteria2" && nextType !== "masque" && nextType !== "trusttunnel") {
      clearFields(g, SINGBOX_HYSTERIA2_FIELDS);
    }
    if (nextType === "hysteria2" && !g.tlsEnabled) g.tlsEnabled = true;
    if (prevType === "masque") clearFields(g, SINGBOX_LX_MASQUE_FIELDS);
    if (prevType === "trusttunnel") clearFields(g, SINGBOX_LX_TRUSTTUNNEL_FIELDS);
    if (prevType === "impair") clearFields(g, SINGBOX_LX_IMPAIR_FIELDS);
    if (prevType === "wireguard") clearFields(g, SINGBOX_LX_WIREGUARD_FIELDS);
    if (nextType === "masque") {
      g.profile ??= "cloudflare";
      g.vhttp ??= "auto";
      g.serverPort ??= 443;
      g.mtu ??= 1280;
    } else if (nextType === "trusttunnel") {
      g.serverPort ??= 443;
      g.tlsEnabled = true;
      g.tlsUtlsFingerprint ??= "chrome";
    } else if (nextType === "wireguard") {
      g.mtu ??= 1280;
      g.allowedIps ??= "0.0.0.0/0\n::/0";
    }
    if (!isDirect) {
      clearFields(g, SINGBOX_DIRECT_EXTRA_DIALER_FIELDS);
    }
    if (isGroup || isCustom || nextType === "chain") {
      clearFields(g, SINGBOX_BASIC_DIALER_FIELDS);
    }
    if (nextType !== "select") {
      delete g.defaultMember;
    }
    if (isCustom) {
      if (!String(g.values || "").trim() && g.nativeObject) {
        g.values = JSON.stringify(g.nativeObject, null, 2);
      }
    } else {
      delete g.values;
    }
  }
  store.save({ markCustom: true });
}
</script>

<template>
  <div class="space-y-4">
    <SectionHeader :title="isSingbox ? t('策略组与出站', 'Groups & Outbounds') : t('策略组', 'Policy Groups')" />

    <UiTabs
      v-if="supportsRemote"
      v-model="activeTab"
      :aria-label="t('策略组配置', 'Policy group configuration')"
      :tabs="groupTabs"
    >
      <template v-if="activeTab === 'remote'" #actions>
        <UiButton
          variant="soft-primary"
          size="sm"
          @click="store.openModal('source', t('添加订阅', 'Add Subscription'))"
        >
          <UiIcon name="plus" :size="14" />
          <span>{{ t('添加订阅', 'Add Subscription') }}</span>
        </UiButton>
      </template>
    </UiTabs>

    <Transition name="subgraft-tab" mode="out-in">
      <div v-if="supportsRemote && activeTab === 'remote'" key="remote">
        <RemoteSubscriptionsPanel />
      </div>

      <div v-else key="local" class="flex flex-col gap-2">
        <UiEntryList class="flex flex-col gap-2">
          <template v-for="entry in groupEntries" :key="entry.key">
            <UiAddRow
              v-if="entry.isAdd"
              sort-zone="groups"
              :add-index="groupAddPos"
              :aria-label="t('添加策略组', 'Add policy group')"
              @add="store.addGroup(groupAddPos)"
            />

            <UiEntryCard
              v-else
              kind="groups"
              :item-id="entry.item.id ?? entry.idx"
              :name="entry.displayName"
              :type-badge="entry.typeBadge"
              :preview="entry.preview"
              :disabled="!entry.enabled"
              sort-zone="groups"
              :sort-index="entry.idx"
            >
              <template #controls>
                <UiSwitch
                  :model-value="entry.enabled"
                  :label="t('启用条目', 'Enable entry')"
                  @update:model-value="store.toggleEntryEnabled('groups', entry.item, entry.idx, $event)"
                />
                <UiButton
                  variant="danger"
                  size="xs"
                  icon-only
                  :title="t('删除', 'Delete')"
                  :aria-label="t('删除策略组', 'Delete policy group')"
                  @click="store.deleteGroup(entry.idx)"
                >
                  <UiIcon name="trash" :size="14" />
                </UiButton>
              </template>

              <!-- 50/50 split between name/tag and group/outbound type -->
              <div class="grid grid-cols-1 items-end gap-x-3 gap-y-2.5 sm:grid-cols-2">
                <UiField
                  :label="isSingbox ? t('出站标签 · tag', 'Outbound Tag') : t('策略组名称', 'Group Name')"
                  :model-value="entry.item.name"
                  @update:model-value="entry.item.name = $event"
                  @typing="store.saveTyping(`group-name:${entry.item.id}`, { markCustom: true })"
                  @commit="store.endEditGroup()"
                />
                <UiField
                  :label="isSingbox ? t('出站类型 · type', 'Outbound Type') : t('组类型', 'Group Type')"
                  :model-value="entry.item.type"
                  :options="groupTypeOptions"
                  :dropdown="isSingbox"
                  compact
                  @update:model-value="onGroupTypeChange(entry.item, $event)"
                />
              </div>

              <SingboxOutboundFields
                v-if="!isSingboxGroup(entry.item)"
                :item="entry.item"
                :index="entry.idx"
                :dns-server-options="dnsServerOptions"
              />
              <PolicyGroupFields
                v-else
                :item="entry.item"
                :index="entry.idx"
              />
            </UiEntryCard>
          </template>
        </UiEntryList>

        <NativeExtensionsPanel
          section-key="groups"
          :title="isSingbox ? t('策略组与出站', 'Groups & Outbounds') : t('策略组', 'Policy Groups')"
        />
      </div>
    </Transition>
  </div>
</template>
