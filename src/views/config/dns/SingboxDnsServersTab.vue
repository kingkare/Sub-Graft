<script setup>
import { computed } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import { isEntryEnabled } from "@/shared/model.js";
import {
  SINGBOX_SERVERLESS_DNS_TYPES,
  singboxDnsSupportsDialer,
  singboxDomainResolverTag,
} from "@/shared/compiler/shared.js";
import { withAddRow } from "@/utils/format-label.js";
import {
  detourOptions as getDetourOptions,
  resolverOptions as getResolverOptions,
} from "@/utils/singbox-options.js";
import UiField from "@/components/ui/UiField.vue";
import UiEntryCard from "@/components/ui/UiEntryCard.vue";
import UiEntryList from "@/components/ui/UiEntryList.vue";
import UiSwitch from "@/components/ui/UiSwitch.vue";
import UiAddRow from "@/components/ui/UiAddRow.vue";
import UiButton from "@/components/ui/UiButton.vue";
import UiIcon from "@/components/ui/UiIcon.vue";

const store = useSubGraft();
const { t } = useI18n();
const c = computed(() => store.cfg.value);
const d = computed(() => c.value.dns);

const INTERFACE_DNS_TYPES = new Set(["dhcp", "mdns"]);

const serverTypeOptions = computed(() => [
  ["udp", "UDP"],
  ["tcp", "TCP"],
  ["https", "DoH · HTTPS"],
  ["tls", "DoT · TLS"],
  ["quic", "DoQ · QUIC"],
  ["h3", "DoH3"],
  ["local", t("系统解析", "System Resolver")],
  ["hosts", t("Hosts · 静态映射", "Hosts (Static)")],
  ["dhcp", t("DHCP · 自动发现", "DHCP (Auto)")],
  ["mdns", t("mDNS · 局域网发现", "mDNS (Local)")],
  ["resolved", "systemd-resolved"],
  ["tailscale", "Tailscale"],
  ["openconnect", "OpenConnect"],
  ["openvpn", "OpenVPN"],
  ["fakeip", "FakeIP"],
]);

const detourOptions = computed(() => getDetourOptions(store));

const serverAddPos = computed(() =>
  store.addPosition("dns.servers", d.value.servers.length, 0),
);
function isServerlessDnsType(type) {
  return SINGBOX_SERVERLESS_DNS_TYPES.has(type);
}

function serverPreview(s) {
  if (s.type === "fakeip") return s.inet4 || s.inet6 || "FakeIP";
  if (s.type === "local") return t("系统解析", "System Resolver");
  if (s.type === "hosts") {
    return s.hostsPath || (s.predefined ? t("静态 Hosts", "Static Hosts") : "Hosts");
  }
  if (s.type === "dhcp" || s.type === "mdns") {
    return s.interfaceName || t("自动网卡", "Auto Interface");
  }
  if (s.type === "resolved") return "systemd-resolved";
  if (s.type === "tailscale") return "Tailscale";
  if (s.type === "openconnect") return "OpenConnect";
  if (s.type === "openvpn") return "OpenVPN";
  return s.server || t("未填写地址", "No address");
}

function resolverOptionsFor(s) {
  return getResolverOptions(c.value, { excludeId: s.id });
}

function setServerResolver(server, next) {
  const tag = String(next ?? "").trim();
  if (!tag) {
    server.resolver = "";
    return;
  }
  const current = server.resolver;
  server.resolver =
    current && typeof current === "object" && !Array.isArray(current)
      ? { ...current, server: tag }
      : tag;
}

const serverEntries = computed(() =>
  withAddRow(d.value.servers, serverAddPos.value, (s, idx) => s.id ?? idx).map((entry) => {
    if (entry.isAdd) return entry;
    const s = entry.item;
    const supportsDialer = singboxDnsSupportsDialer(s.type);
    return {
      ...entry,
      enabled: isEntryEnabled(c.value, "dns.servers", s, entry.idx),
      name:
        String(s.tag || "").trim() ||
        s.type ||
        s.server ||
        t("DNS 服务器", "DNS Server"),
      preview: serverPreview(s),
      isServerless: isServerlessDnsType(s.type),
      supportsDialer,
      resolverTag: supportsDialer ? singboxDomainResolverTag(s.resolver) : "",
      resolverOptions: supportsDialer ? resolverOptionsFor(s) : [],
    };
  }),
);

function onServerTypeChange(server, nextType) {
  server.type = nextType;
  if (nextType !== "fakeip") {
    delete server.inet4;
    delete server.inet6;
  }
  if (nextType !== "hosts") {
    delete server.predefined;
    delete server.hostsPath;
  }
  if (!INTERFACE_DNS_TYPES.has(nextType)) {
    delete server.interfaceName;
  }
  if (isServerlessDnsType(nextType)) {
    delete server.server;
    delete server.port;
    delete server.path;
  } else if (!["https", "h3"].includes(nextType)) {
    delete server.path;
  }
  if (!singboxDnsSupportsDialer(nextType)) {
    delete server.detour;
    delete server.resolver;
  }
  store.save({ markCustom: true });
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <UiEntryList class="flex flex-col gap-2">
      <template v-for="entry in serverEntries" :key="entry.key">
        <UiAddRow
          v-if="entry.isAdd"
          sort-zone="dns.servers"
          :add-index="serverAddPos"
          :aria-label="t('添加 DNS 服务器', 'Add DNS server')"
          @add="store.addDnsServer(serverAddPos)"
        />

        <UiEntryCard
          v-else
          kind="dns.servers"
          :item-id="entry.item.id ?? entry.idx"
          :name="entry.name"
          :type-badge="entry.item.type"
          :preview="entry.preview"
          :target-badge="entry.item.detour || ''"
          :disabled="!entry.enabled"
          sort-zone="dns.servers"
          :sort-index="entry.idx"
        >
          <template #controls>
            <UiSwitch
              :model-value="entry.enabled"
              :label="t('启用条目', 'Enable entry')"
              @update:model-value="store.toggleEntryEnabled('dns.servers', entry.item, entry.idx, $event)"
            />
            <UiButton
              variant="danger"
              size="xs"
              icon-only
              :title="t('删除', 'Delete')"
              :aria-label="t('删除 DNS 服务器', 'Delete DNS server')"
              @click="store.deleteDnsServer(entry.idx)"
            >
              <UiIcon name="trash" :size="14" />
            </UiButton>
          </template>

          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <UiField
              :label="t('标签 · tag', 'Tag')"
              :model-value="entry.item.tag"
              @update:model-value="entry.item.tag = $event"
              @typing="store.saveTyping(`sbs-tag:${entry.item.id}`, { markCustom: true })"
              @commit="store.endEditGroup()"
            />
            <UiField
              :label="t('服务器类型', 'Server Type')"
              :model-value="entry.item.type"
              :options="serverTypeOptions"
              dropdown
              @update:model-value="onServerTypeChange(entry.item, $event)"
            />

            <template v-if="entry.item.type === 'fakeip'">
              <UiField :label="t('IPv4 地址段', 'IPv4 Range')" :model-value="entry.item.inet4" placeholder="198.18.0.0/15" @update:model-value="entry.item.inet4 = $event" @typing="store.saveTyping(`sbs-i4:${entry.item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
              <UiField :label="t('IPv6 地址段', 'IPv6 Range')" :model-value="entry.item.inet6" placeholder="fc00::/18" @update:model-value="entry.item.inet6 = $event" @typing="store.saveTyping(`sbs-i6:${entry.item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
            </template>
            <template v-else-if="entry.item.type === 'hosts'">
              <UiField :label="t('静态映射 · predefined（每行一条）', 'Static Mappings (one per line)')" :model-value="entry.item.predefined" area auto-grow :rows="3" wide placeholder="dns.google = 8.8.8.8, 8.8.4.4" @update:model-value="entry.item.predefined = $event" @typing="store.saveTyping(`sbs-pre:${entry.item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
              <UiField :label="t('Hosts 文件路径 · path（可选）', 'Hosts File Path (Optional)')" :model-value="entry.item.hostsPath" wide :placeholder="t('例如 /etc/hosts', 'e.g. /etc/hosts')" @update:model-value="entry.item.hostsPath = $event" @typing="store.saveTyping(`sbs-hp:${entry.item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
            </template>
            <template v-else-if="entry.item.type === 'dhcp' || entry.item.type === 'mdns'">
              <UiField :label="t('监听网卡 · interface（可选）', 'Interface (Optional)')" :model-value="entry.item.interfaceName" :placeholder="t('留空自动检测', 'Auto-detect if empty')" @update:model-value="entry.item.interfaceName = $event" @typing="store.saveTyping(`sbs-if:${entry.item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
            </template>
            <template v-else-if="!entry.isServerless">
              <UiField :label="t('服务器地址 · IP 或域名', 'Server Address (IP or Domain)')" :model-value="entry.item.server" @update:model-value="entry.item.server = $event" @typing="store.saveTyping(`sbs-srv:${entry.item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
              <UiField :label="t('端口', 'Port')" :model-value="entry.item.port" type="number" @update:model-value="entry.item.port = $event" @typing="store.saveTyping(`sbs-port:${entry.item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
              <UiField v-if="['https', 'h3'].includes(entry.item.type)" :label="t('请求路径', 'Request Path')" :model-value="entry.item.path" placeholder="/dns-query" @update:model-value="entry.item.path = $event" @typing="store.saveTyping(`sbs-path:${entry.item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
            </template>
            <template v-if="entry.supportsDialer">
              <UiField :label="t('出站 · detour', 'Outbound')" :model-value="entry.item.detour === 'DIRECT' ? '' : entry.item.detour || ''" :options="detourOptions" dropdown clearable placeholder="DIRECT" @update:model-value="entry.item.detour = $event" @commit="store.save({ markCustom: true })" />
              <UiField :label="t('域名解析器 · domain_resolver', 'Domain Resolver')" :model-value="entry.resolverTag" :options="entry.resolverOptions" dropdown clearable :placeholder="t('跟随路由默认', 'Follow route default')" @update:model-value="setServerResolver(entry.item, $event)" @commit="store.save({ markCustom: true })" />
            </template>
          </div>
        </UiEntryCard>
      </template>
    </UiEntryList>
  </div>
</template>
