<script setup>
import { computed } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import { isEntryEnabled, isSingboxLx, lines } from "@/shared/model.js";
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
import UiMultiSelect from "@/components/ui/UiMultiSelect.vue";
import FormattedLabel from "@/components/ui/FormattedLabel.vue";
import UiEntryCard from "@/components/ui/UiEntryCard.vue";
import UiEntryList from "@/components/ui/UiEntryList.vue";
import UiSwitch from "@/components/ui/UiSwitch.vue";
import UiAddRow from "@/components/ui/UiAddRow.vue";
import UiButton from "@/components/ui/UiButton.vue";
import UiIcon from "@/components/ui/UiIcon.vue";

const store = useSubGraft();
const { t } = useI18n();
const isLx = computed(() => isSingboxLx(store.state.project.client));
const c = computed(() => store.cfg.value);
const d = computed(() => c.value.dns);

const INTERFACE_DNS_TYPES = new Set(["dhcp", "mdns"]);

const dnsGroupModeOptions = computed(() => [
  ["stable", t("stable（稳定保持）", "Stable")],
  ["fastest", t("fastest（最快优先）", "Fastest")],
  ["parallel", t("parallel（并发查询）", "Parallel")],
]);

const serverTypeOptions = computed(() => [
  ["udp", "UDP"],
  ["tcp", "TCP"],
  ["https", "DoH · HTTPS"],
  ["tls", "DoT · TLS"],
  ["quic", "DoQ · QUIC"],
  ["h3", "DoH3"],
  ...(isLx.value ? [["group", t("Group · DNS 服务器组 (LX)", "DNS Server Group (LX)")]] : []),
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
  if (s.type === "group") {
    const members = Array.isArray(s.groupServers) ? s.groupServers : lines(s.groupServers);
    return (
      [s.groupMode || "stable", members.join(", ")].filter(Boolean).join(" · ") ||
      t("DNS 服务器组", "DNS Server Group")
    );
  }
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

function groupServerMemberOptionsFor(s) {
  return (d.value.servers || [])
    .filter((other) => other && other.id !== s.id && other.tag && other.type !== "fakeip")
    .map((other) => other.tag);
}

function hostsServerOptionsFor(s) {
  return (d.value.servers || [])
    .filter((other) => other && other.id !== s.id && other.tag && other.type === "hosts")
    .map((other) => other.tag);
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
      groupMemberOptions: s.type === "group" ? groupServerMemberOptionsFor(s) : [],
      groupHostOptions: s.type === "group" ? hostsServerOptionsFor(s) : [],
    };
  }),
);

function onServerTypeChange(server, nextType) {
  server.type = nextType;
  if (nextType !== "group") {
    delete server.groupServers;
    delete server.groupMode;
    delete server.errorTtl;
    delete server.winTtl;
    delete server.groupHosts;
  } else {
    server.groupServers ??= [];
    server.groupMode ??= "stable";
  }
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

            <template v-if="isLx && entry.item.type === 'group'">
              <div class="flex min-w-0 flex-col gap-1.5 sm:col-span-2">
                <div class="inline-flex flex-wrap items-baseline gap-x-1 text-sm leading-snug font-medium text-ink">
                  <FormattedLabel :text="t('成员服务器 · servers', 'Member Servers')" />
                </div>
                <UiMultiSelect
                  :model-value="Array.isArray(entry.item.groupServers) ? entry.item.groupServers : lines(entry.item.groupServers)"
                  :options="entry.groupMemberOptions"
                  :placeholder="t('选择至少 1 个 DNS 服务器', 'Select at least 1 DNS server')"
                  :aria-label="t('DNS 组成员服务器', 'DNS group member servers')"
                  @update:model-value="entry.item.groupServers = $event || []; store.save({ markCustom: true })"
                />
              </div>
              <UiField
                :label="t('选择模式 · mode', 'Selection Mode')"
                :model-value="entry.item.groupMode || 'stable'"
                :options="dnsGroupModeOptions"
                inline
                compact
                @update:model-value="entry.item.groupMode = $event"
                @commit="store.save({ markCustom: true })"
              />
              <UiField
                :label="t('失败冷却时间 · error_ttl', 'Error TTL')"
                :model-value="entry.item.errorTtl || ''"
                placeholder="2m"
                @update:model-value="entry.item.errorTtl = $event"
                @typing="store.saveTyping(`sbs-ettl:${entry.item.id}`, { markCustom: true })"
                @commit="store.endEditGroup()"
              />
              <UiField
                v-if="entry.item.groupMode === 'fastest'"
                :label="t('胜出记忆时间 · win_ttl', 'Win TTL (fastest)')"
                :model-value="entry.item.winTtl || ''"
                placeholder="5m"
                @update:model-value="entry.item.winTtl = $event"
                @typing="store.saveTyping(`sbs-wttl:${entry.item.id}`, { markCustom: true })"
                @commit="store.endEditGroup()"
              />
              <div v-if="entry.groupHostOptions.length" class="flex min-w-0 flex-col gap-1.5 sm:col-span-2">
                <div class="inline-flex flex-wrap items-baseline gap-x-1 text-sm leading-snug font-medium text-ink">
                  <FormattedLabel :text="t('优先本地 Hosts · hosts（可选）', 'Local Hosts Servers (Optional)')" />
                </div>
                <UiMultiSelect
                  :model-value="Array.isArray(entry.item.groupHosts) ? entry.item.groupHosts : lines(entry.item.groupHosts)"
                  :options="entry.groupHostOptions"
                  :placeholder="t('优先查询的 hosts 类型服务器', 'Hosts-type servers checked first')"
                  :aria-label="t('DNS 组 Hosts 服务器', 'DNS group hosts servers')"
                  @update:model-value="entry.item.groupHosts = $event || []; store.save({ markCustom: true })"
                />
              </div>
            </template>
            <template v-else-if="entry.item.type === 'fakeip'">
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
