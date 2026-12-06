<script setup>
import { computed } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import { isEntryEnabled } from "@/shared/model.js";
import { withAddRow } from "@/utils/format-label.js";
import UiTabs from "@/components/ui/UiTabs.vue";
import UiPanel from "@/components/ui/UiPanel.vue";
import UiSwitch from "@/components/ui/UiSwitch.vue";
import UiToggleRow from "@/components/ui/UiToggleRow.vue";
import UiField from "@/components/ui/UiField.vue";
import UiDisclosure from "@/components/ui/UiDisclosure.vue";
import UiEntryCard from "@/components/ui/UiEntryCard.vue";
import UiEntryList from "@/components/ui/UiEntryList.vue";
import UiAddRow from "@/components/ui/UiAddRow.vue";
import UiButton from "@/components/ui/UiButton.vue";
import UiIcon from "@/components/ui/UiIcon.vue";

const store = useSubGraft();
const { t } = useI18n();
const c = computed(() => store.cfg.value);
const d = computed(() => c.value.dns);

const activeTab = computed({
  get: () => store.currentTab("xray-dns", "general"),
  set: (v) => store.setTab("xray-dns", v),
});

const dnsTabs = computed(() => [
  ["general", t("常规与 FakeDNS", "General & FakeDNS")],
  ["servers", t("DNS 服务器", "DNS Servers")],
  ["hosts", t("Hosts 映射", "Hosts Mapping")],
]);

const serverAddPos = computed(() =>
  store.addPosition("dns.servers", (d.value.servers || []).length, 0),
);
function serverExpectIPs(server) {
  return server?.expectedIPs || server?.expectIPs || "";
}

function setServerExpectIPs(server, value) {
  server.expectIPs = value;
  if ("expectedIPs" in server) {
    delete server.expectedIPs;
  }
}

const serverEntries = computed(() =>
  withAddRow(d.value.servers || [], serverAddPos.value, (s, idx) => s.id ?? idx).map(
    (entry) => {
      if (entry.isAdd) return entry;
      const s = entry.item;
      return {
        ...entry,
        enabled: isEntryEnabled(c.value, "dns.servers", s, entry.idx),
        name: String(s.address || "").trim() || t("DNS 服务器", "DNS Server"),
        preview: `${s.port ? `:${s.port} · ` : ""}${s.domains ? s.domains.replace(/\s+/g, ", ") : s.queryStrategy || t("默认策略", "Default strategy")}`,
        expectIPs: serverExpectIPs(s),
      };
    },
  ),
);
</script>

<template>
  <div class="space-y-4">
    <UiTabs
      v-model="activeTab"
      :aria-label="t('Xray DNS 配置', 'Xray DNS settings')"
      :tabs="dnsTabs"
    />

    <Transition name="subgraft-tab" mode="out-in">
      <!-- Servers tab -->
      <div v-if="activeTab === 'servers'" key="servers" class="flex flex-col gap-2">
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
            :preview="entry.preview"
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
          <UiField :label="t('服务器地址 · address', 'Server Address')" :model-value="entry.item.address" placeholder="1.1.1.1 / https+local://... / localhost" @update:model-value="entry.item.address = $event" @typing="store.saveTyping(`xds-a:${entry.item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
          <UiField :label="t('端口（可选）', 'Port (Optional)')" :model-value="entry.item.port" type="number" placeholder="53" @update:model-value="entry.item.port = $event" @typing="store.saveTyping(`xds-p:${entry.item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
          <UiField
            :label="t('独立查询策略 · queryStrategy', 'Per-Server Query Strategy')"
            :model-value="entry.item.queryStrategy || ''"
            :options="['default', 'UseIP', 'UseIPv4', 'UseIPv6']"
            omit-value="default"
            inline
            compact
            @update:model-value="entry.item.queryStrategy = $event"
            @commit="store.save({ markCustom: true })"
          />
          <UiField :label="t('优先匹配域名 · domains（每行一个）', 'Matched Domains (one per line)')" :model-value="entry.item.domains" area :rows="2" placeholder="geosite:cn" @update:model-value="entry.item.domains = $event" @typing="store.saveTyping(`xds-d:${entry.item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
          <UiField :label="t('期望 IP · expectedIPs（每行一个）', 'Expected IPs (one per line)')" :model-value="entry.expectIPs" area :rows="2" placeholder="geoip:cn" @update:model-value="setServerExpectIPs(entry.item, $event)" @typing="store.saveTyping(`xds-e:${entry.item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
          <UiField :label="t('排除返回 IP · unexpectedIPs（每行一个）', 'Unexpected IPs (one per line)')" :model-value="entry.item.unexpectedIPs" area :rows="2" placeholder="geoip:private" @update:model-value="entry.item.unexpectedIPs = $event" @typing="store.saveTyping(`xds-u:${entry.item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
          <UiField :label="t('查询超时（毫秒）· timeoutMs', 'Query Timeout (ms)')" :model-value="entry.item.timeoutMs" type="number" placeholder="4000" @update:model-value="entry.item.timeoutMs = $event" @typing="store.saveTyping(`xds-t:${entry.item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
        </div>
        <UiToggleRow :label="t('跳过回退 · skipFallback', 'Skip Fallback')" :model-value="Boolean(entry.item.skipFallback)" @update:model-value="entry.item.skipFallback = $event; store.save({ markCustom: true })" />
        <UiToggleRow :label="t('最终查询 · finalQuery', 'Final Query')" :model-value="Boolean(entry.item.finalQuery)" @update:model-value="entry.item.finalQuery = $event; store.save({ markCustom: true })" />
        <UiDisclosure :disclosure-key="`xray-dns-srv-more-${entry.item.id ?? entry.idx}`" :title="t('高级选项 · tag / cache', 'Advanced Server Options')">
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <UiField :label="t('流量标签 · tag', 'Traffic Tag')" :model-value="entry.item.tag" :placeholder="t('可选独立出站标签', 'Optional per-server tag')" @update:model-value="entry.item.tag = $event" @typing="store.saveTyping(`xds-tag:${entry.item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
            <UiField :label="t('客户端子网 · clientIp', 'Client Subnet IP')" :model-value="entry.item.clientIp" :placeholder="t('EDNS IP（可选）', 'EDNS IP (optional)')" @update:model-value="entry.item.clientIp = $event" @typing="store.saveTyping(`xds-cip:${entry.item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
          </div>
          <UiToggleRow :label="t('禁用缓存 · disableCache', 'Disable Cache')" :model-value="Boolean(entry.item.disableCache)" @update:model-value="entry.item.disableCache = $event; store.save({ markCustom: true })" />
          <UiToggleRow :label="t('允许过期缓存兜底 · serveStale', 'Serve Stale Cache')" :model-value="Boolean(entry.item.serveStale)" @update:model-value="entry.item.serveStale = $event; store.save({ markCustom: true })" />
          <div class="subgraft-collapse" :data-open="entry.item.serveStale ? 'true' : 'false'">
            <div class="subgraft-collapse-inner" :inert="!entry.item.serveStale">
              <div class="px-0.5 pt-1 pb-1">
                <UiField :label="t('过期保留时长（秒）· serveExpiredTTL', 'Expired Cache TTL (s)')" :model-value="entry.item.serveExpiredTTL" type="number" inline wide narrow placeholder="86400" @update:model-value="entry.item.serveExpiredTTL = $event" @typing="store.saveTyping(`xds-sttl:${entry.item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
              </div>
            </div>
          </div>
        </UiDisclosure>
          </UiEntryCard>
        </template>
      </UiEntryList>
    </div>

      <!-- Hosts tab -->
      <UiPanel v-else-if="activeTab === 'hosts'" key="hosts" :title="t('静态 Hosts 映射 · dns.hosts', 'Static Hosts Mapping')">
        <UiField
          :label="t('域名映射（每行一条）', 'Domain Mappings (one per line)')"
          :model-value="d.hosts"
          area
          :rows="5"
          wide
          :placeholder="t('dns.google = 8.8.8.8（支持 domain:、full:、geosite:，多个地址用逗号分隔）', 'dns.google = 8.8.8.8 (supports domain:, full:, geosite:; separate multiple addresses with commas)')"
          @update:model-value="d.hosts = $event"
          @typing="store.saveTyping('xd.hosts', { markCustom: true })"
          @commit="store.endEditGroup()"
        />
      </UiPanel>

      <!-- General tab -->
      <div v-else key="general" class="space-y-3.5">
        <UiPanel :title="t('DNS 全局设置', 'Global DNS Settings')">
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <UiField
              :label="t('查询策略 · queryStrategy', 'Query Strategy')"
              :model-value="d.queryStrategy || 'UseIP'"
              :options="['UseIP', 'UseIPv4', 'UseIPv6']"
              inline
              @update:model-value="d.queryStrategy = $event"
              @commit="store.save({ markCustom: true })"
            />
            <UiField :label="t('DNS 流量标签 · tag', 'DNS Traffic Tag')" :model-value="d.tag" :placeholder="t('例如 dns-query（可选）', 'e.g. dns-query (optional)')" @update:model-value="d.tag = $event" @typing="store.saveTyping('xd.tag', { markCustom: true })" @commit="store.endEditGroup()" />
            <UiField :label="t('客户端子网 · clientIp', 'Client Subnet IP')" :model-value="d.clientIp" :placeholder="t('EDNS IP（可选）', 'EDNS IP (optional)')" @update:model-value="d.clientIp = $event" @typing="store.saveTyping('xd.cip', { markCustom: true })" @commit="store.endEditGroup()" />
          </div>
          <UiToggleRow :label="t('使用系统 Hosts · useSystemHosts', 'Use System Hosts')" :model-value="Boolean(d.useSystemHosts)" @update:model-value="d.useSystemHosts = $event; store.save({ markCustom: true })" />
          <UiToggleRow :label="t('禁用 DNS 缓存 · disableCache', 'Disable DNS Cache')" :model-value="Boolean(d.disableCache)" @update:model-value="d.disableCache = $event; store.save({ markCustom: true })" />

          <UiDisclosure disclosure-key="xray-dns-more" :title="t('回退与并发选项', 'Fallback & Concurrency')">
            <UiToggleRow :label="t('禁用回退查询 · disableFallback', 'Disable Fallback')" :model-value="Boolean(d.disableFallback)" @update:model-value="d.disableFallback = $event; store.save({ markCustom: true })" />
            <UiToggleRow :label="t('匹配域名时禁用回退 · disableFallbackIfMatch', 'Disable Fallback on Domain Match')" :model-value="Boolean(d.disableFallbackIfMatch)" @update:model-value="d.disableFallbackIfMatch = $event; store.save({ markCustom: true })" />
            <UiToggleRow :label="t('并发查询 · enableParallelQuery', 'Enable Parallel Queries')" :model-value="Boolean(d.enableParallelQuery)" @update:model-value="d.enableParallelQuery = $event; store.save({ markCustom: true })" />
            <UiToggleRow :label="t('允许过期缓存兜底 · serveStale', 'Serve Stale Cache')" :model-value="Boolean(d.serveStale)" @update:model-value="d.serveStale = $event; store.save({ markCustom: true })" />
            <div class="subgraft-collapse" :data-open="d.serveStale ? 'true' : 'false'">
              <div class="subgraft-collapse-inner" :inert="!d.serveStale">
                <div class="px-0.5 pt-1 pb-1">
                  <UiField :label="t('过期保留时长（秒）· serveExpiredTTL', 'Expired Cache TTL (s)')" :model-value="d.serveExpiredTTL" type="number" inline wide narrow placeholder="86400" @update:model-value="d.serveExpiredTTL = $event" @typing="store.saveTyping('xd.sttl', { markCustom: true })" @commit="store.endEditGroup()" />
                </div>
              </div>
            </div>
          </UiDisclosure>
        </UiPanel>

        <UiPanel
          :title="t('FakeDNS 虚拟 IP 池 · fakedns', 'FakeDNS IP Pool')"
          collapsible
          :open="Boolean(d.fakeDnsEnabled)"
          :note="t('自动将 fakedns 置于 DNS 服务器首位，配合入站流量嗅探还原真实域名。', 'Automatically prioritizes FakeDNS first and pairs with inbound traffic sniffing to restore real domains.')"
        >
          <template #action>
            <UiSwitch
              :model-value="Boolean(d.fakeDnsEnabled)"
              :label="t('启用 FakeDNS', 'Enable FakeDNS')"
              @update:model-value="d.fakeDnsEnabled = $event; store.save({ markCustom: true })"
            />
          </template>
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <UiField :label="t('IPv4 虚拟池 · ipPool', 'IPv4 Pool')" :model-value="d.fakeDnsPool4" placeholder="198.18.0.0/15" @update:model-value="d.fakeDnsPool4 = $event" @typing="store.saveTyping('xd.fp4', { markCustom: true })" @commit="store.endEditGroup()" />
            <UiField :label="t('IPv4 池大小 · poolSize', 'IPv4 Pool Size')" :model-value="d.fakeDnsSize4 ?? 65535" type="number" placeholder="65535" @update:model-value="d.fakeDnsSize4 = $event" @typing="store.saveTyping('xd.fs4', { markCustom: true })" @commit="store.endEditGroup()" />
            <UiField :label="t('IPv6 虚拟池（可选）', 'IPv6 Pool (Optional)')" :model-value="d.fakeDnsPool6" placeholder="fc00::/18" @update:model-value="d.fakeDnsPool6 = $event" @typing="store.saveTyping('xd.fp6', { markCustom: true })" @commit="store.endEditGroup()" />
            <UiField :label="t('IPv6 池大小', 'IPv6 Pool Size')" :model-value="d.fakeDnsSize6 ?? 65535" type="number" placeholder="65535" @update:model-value="d.fakeDnsSize6 = $event" @typing="store.saveTyping('xd.fs6', { markCustom: true })" @commit="store.endEditGroup()" />
          </div>
        </UiPanel>
      </div>
    </Transition>
  </div>
</template>
