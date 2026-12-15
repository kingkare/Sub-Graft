<script setup>
import { computed } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import { isEntryEnabled } from "@/shared/model.js";
import { ruleDisplayName, withAddRow } from "@/utils/format-label.js";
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
import DnsTextServerList from "@/components/subgraft/DnsTextServerList.vue";

const store = useSubGraft();
const { t, locale, isEn } = useI18n();
const c = computed(() => store.cfg.value);
const d = computed(() => c.value.dns);

const activeTab = computed({
  get: () => store.currentTab("clash-dns", "general"),
  set: (v) => store.setTab("clash-dns", v),
});

const dnsTabs = computed(() => [
  ["general", t("常规", "General")],
  ["resolvers", t("解析器", "Resolvers")],
  ["policies", t("域名策略", "Domain Policies")],
]);

const enhancedModeOptions = computed(() => [
  ["redir-host", t("redir-host", "Redir-Host")],
  ["fake-ip", t("fake-ip", "FakeIP")],
]);

const cacheAlgoOptions = computed(() => [
  ["lru", t("lru", "LRU")],
  ["arc", t("arc", "ARC")],
]);

const fakeFilterModeOptions = computed(() => [
  ["blacklist", t("blacklist", "Blacklist")],
  ["whitelist", t("whitelist", "Whitelist")],
  ["rule", t("rule", "Rule")],
]);

const policyField = computed(() =>
  activeTab.value === "resolvers" ? "proxyPolicies" : "policies",
);
const policyKind = computed(() => `dns.${policyField.value}`);
const policies = computed(() => d.value[policyField.value] || []);
const policyAddPos = computed(() =>
  store.addPosition(policyKind.value, policies.value.length, 0),
);
const policyEntries = computed(() =>
  withAddRow(policies.value, policyAddPos.value, (r) => r.id).map((entry) => {
    if (entry.isAdd) return entry;
    const item = entry.item;
    return {
      ...entry,
      displayName: ruleDisplayName(item, "clash", policyKind.value, locale.value),
      targetBadge: item.servers ? item.servers.split(/\r?\n/)[0] : "",
      enabled: isEntryEnabled(c.value, policyKind.value, item, entry.idx),
    };
  }),
);

const resolverGroups = computed(() => [
  ["nameservers", t("上游解析器", "Upstream Resolvers"), "nameserver", t("常规域名", "General domains")],
  ["defaultNameservers", t("引导解析器", "Bootstrap Resolvers"), "default-nameserver", t("解析 DNS 域名", "Resolve DNS hosts")],
  ["proxyNameservers", t("节点解析器", "Proxy Server Resolvers"), "proxy-server-nameserver", t("节点域名", "Node domains")],
  ["directNameservers", t("直连解析器", "Direct Resolvers"), "direct-nameserver", t("直连域名", "Direct domains")],
  ["fallback", t("备用解析器", "Fallback Resolvers"), "fallback", t("备用查询", "Fallback queries")],
]);

const resolverCounts = computed(() =>
  Object.fromEntries(
    resolverGroups.value.map(([key]) => [
      key,
      store.dnsTextServerValues(`dns.${key}`).length,
    ]),
  ),
);
</script>

<template>
  <div>
    <UiTabs
      v-model="activeTab"
      :aria-label="t('Clash DNS 配置', 'Clash DNS configuration')"
      :tabs="dnsTabs"
    />

    <Transition name="subgraft-tab" mode="out-in">
      <div :key="activeTab" class="space-y-3.5">
        <div
          v-if="activeTab !== 'general'"
          class="subgraft-collapse"
          :data-open="!d.enabled ? 'true' : 'false'"
        >
          <div class="subgraft-collapse-inner" :inert="Boolean(d.enabled)">
            <div class="rounded-lg bg-accent-soft/75 px-3 py-2 text-xs leading-relaxed text-ink">
              {{ t('当前 Clash 内置 DNS 未启用，可在「常规 → 基础设置」中开启。', 'Built-in Clash DNS is currently disabled. Enable it under General → Basic Settings.') }}
            </div>
          </div>
        </div>

        <!-- Resolvers tab -->
        <div
          v-if="activeTab === 'resolvers'"
          class="grid grid-cols-1 gap-3 min-[590px]:grid-cols-2"
        >
          <section
            v-for="[key, title, fieldKey, purpose] in resolverGroups"
            :key="key"
            class="subgraft-resolver-group min-w-0"
          >
            <header class="mb-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 px-0.5">
              <h2 class="text-sm font-semibold text-ink-strong">
                {{ title }}
                <span v-if="!isEn" class="ml-1 text-xs font-normal text-muted">
                  {{ fieldKey }}
                </span>
              </h2>
              <span class="subgraft-badge">
                {{ resolverCounts[key] }}
              </span>
              <small class="ml-auto text-xs text-muted">{{ purpose }}</small>
            </header>
            <DnsTextServerList :path="`dns.${key}`" :label="title" />
          </section>
        </div>

      <UiPanel
        v-if="activeTab === 'resolvers' || activeTab === 'policies'"
        :title="activeTab === 'resolvers'
          ? t('节点解析策略 · proxy-server-nameserver-policy', 'Proxy Server Resolver Policies')
          : t('按域名指定解析器', 'Per-Domain Resolvers')"
        list
      >
        <div class="flex flex-col gap-2">
          <UiEntryList class="flex flex-col gap-2">
            <template v-for="entry in policyEntries" :key="entry.key">
              <UiAddRow
                v-if="entry.isAdd"
                :sort-zone="policyKind"
                :add-index="policyAddPos"
                :aria-label="activeTab === 'resolvers'
                  ? t('添加节点解析策略', 'Add proxy server resolver policy')
                  : t('添加域名解析策略', 'Add domain resolver policy')"
                @add="store.addDnsPolicy(policyAddPos, policyField)"
              />

              <UiEntryCard
                v-else
                :kind="policyKind"
                :item-id="entry.item.id"
                :name="entry.displayName"
                :preview="entry.item.domains"
                :target-badge="entry.targetBadge"
                :disabled="!entry.enabled"
                :sort-zone="policyKind"
                :sort-index="entry.idx"
              >
                <template #controls>
                  <UiSwitch
                    :model-value="entry.enabled"
                    :label="t('启用条目', 'Enable entry')"
                    @update:model-value="store.toggleEntryEnabled(policyKind, entry.item, entry.idx, $event)"
                  />
                  <UiButton
                    variant="danger"
                    size="xs"
                    icon-only
                    :title="t('删除', 'Delete')"
                    :aria-label="activeTab === 'resolvers'
                      ? t('删除节点解析策略', 'Delete proxy server resolver policy')
                      : t('删除域名策略', 'Delete domain policy')"
                    @click="store.deleteDnsPolicy(entry.idx, policyField)"
                  >
                    <UiIcon name="trash" :size="14" />
                  </UiButton>
                </template>
                <div class="grid grid-cols-1 gap-x-3 gap-y-2.5 sm:grid-cols-2">
                  <UiField
                    :label="t('域名匹配 · 每行一个', 'Domain Match (one per line)')"
                    :model-value="entry.item.domains"
                    area
                    auto-grow
                    @update:model-value="entry.item.domains = $event"
                    @typing="store.saveTyping(`${policyKind}:domains:${entry.item.id}`, { markCustom: true })"
                    @commit="store.endEditGroup()"
                  />
                  <UiField
                    :label="t('DNS 服务器 · 每行一个', 'DNS Servers (one per line)')"
                    :model-value="entry.item.servers"
                    area
                    auto-grow
                    @update:model-value="entry.item.servers = $event"
                    @typing="store.saveTyping(`${policyKind}:servers:${entry.item.id}`, { markCustom: true })"
                    @commit="store.endEditGroup()"
                  />
                </div>
              </UiEntryCard>
            </template>
          </UiEntryList>
        </div>
      </UiPanel>

      <!-- General tab -->
      <template v-else>
        <UiPanel
          :title="t('基础设置', 'Basic Settings')"
          collapsible
          :open="Boolean(d.enabled)"
          :closed-note="t('已关闭 Clash 内置 DNS（dns.enable: false）；开启后可配置监听地址、FakeIP 与解析规则。', 'Built-in Clash DNS is disabled. Enable it to configure the listen address, FakeIP, and resolution rules.')"
        >
          <template #action>
            <UiSwitch
              :model-value="Boolean(d.enabled)"
              :label="t('启用 DNS', 'Enable DNS')"
              @update:model-value="d.enabled = $event; store.save({ markCustom: true })"
            />
          </template>

          <div class="grid grid-cols-1 gap-x-4 gap-y-2.5 sm:grid-cols-2">
            <UiField
              :label="t('监听地址 · listen', 'Listen Address')"
              :model-value="d.listen"
              inline
              wide
              placeholder="0.0.0.0:1053"
              @update:model-value="d.listen = $event"
              @typing="store.saveTyping('dns.listen', { markCustom: true })"
              @commit="store.endEditGroup()"
            />
            <UiField
              :label="t('解析模式 · enhanced-mode', 'Enhanced Mode')"
              :model-value="d.mode"
              :options="enhancedModeOptions"
              inline
              @update:model-value="d.mode = $event"
              @commit="store.save({ markCustom: true })"
            />
            <UiField
              :label="t('缓存算法 · cache-algorithm', 'Cache Algorithm')"
              :model-value="d.cacheAlgorithm || 'lru'"
              :options="cacheAlgoOptions"
              inline
              @update:model-value="d.cacheAlgorithm = $event"
              @commit="store.save({ markCustom: true })"
            />
          </div>

          <UiToggleRow
            :label="t('DNS 解析 IPv6 · dns.ipv6', 'Resolve IPv6 Addresses')"
            :model-value="d.ipv6 ?? c.ipv6"
            @update:model-value="d.ipv6 = $event; store.save({ markCustom: true })"
          />
          <UiToggleRow
            :label="t('DNS 遵循路由规则 · respect-rules', 'Follow Routing Rules')"
            :model-value="Boolean(d.respectRules)"
            @update:model-value="d.respectRules = $event; store.save({ markCustom: true })"
          />

          <UiDisclosure disclosure-key="clash-dns-more" :title="t('更多解析选项', 'More Resolution Options')">
            <UiToggleRow
              :label="t('优先使用 HTTP/3 · prefer-h3', 'Prefer HTTP/3')"
              :model-value="Boolean(d.preferH3)"
              @update:model-value="d.preferH3 = $event; store.save({ markCustom: true })"
            />
            <UiToggleRow
              :label="t('启用自定义 Hosts · use-hosts', 'Use Custom Hosts')"
              :model-value="d.useHosts !== false"
              @update:model-value="d.useHosts = $event; store.save({ markCustom: true })"
            />
            <UiToggleRow
              :label="t('读取系统 Hosts · use-system-hosts', 'Use System Hosts')"
              :model-value="d.useSystemHosts !== false"
              @update:model-value="d.useSystemHosts = $event; store.save({ markCustom: true })"
            />
            <UiToggleRow
              :label="t('直连解析遵循策略 · direct-nameserver-follow-policy', 'Direct Resolvers Follow Policy')"
              :model-value="Boolean(d.directNameserverFollowPolicy)"
              @update:model-value="d.directNameserverFollowPolicy = $event; store.save({ markCustom: true })"
            />
          </UiDisclosure>
        </UiPanel>

        <div
          class="subgraft-collapse -mx-0.5"
          :data-open="d.enabled && d.mode === 'fake-ip' ? 'true' : 'false'"
        >
          <div
            class="subgraft-collapse-inner"
            :inert="!(d.enabled && d.mode === 'fake-ip')"
          >
            <div class="p-0.5">
              <UiPanel :title="t('FakeIP 地址与过滤', 'FakeIP Range & Filtering')">
                <div class="grid grid-cols-1 gap-x-4 gap-y-2.5 sm:grid-cols-2">
                  <UiField
                    :label="t('IPv4 地址段 · fake-ip-range', 'IPv4 Range')"
                    :model-value="d.fakeip"
                    placeholder="198.18.0.1/16"
                    @update:model-value="d.fakeip = $event"
                    @typing="store.saveTyping('dns.fakeip', { markCustom: true })"
                    @commit="store.endEditGroup()"
                  />
                  <UiField
                    :label="t('IPv6 地址段（可选）', 'IPv6 Range (Optional)')"
                    :model-value="d.fakeip6"
                    placeholder="fc00::/18"
                    @update:model-value="d.fakeip6 = $event"
                    @typing="store.saveTyping('dns.fakeip6', { markCustom: true })"
                    @commit="store.endEditGroup()"
                  />
                  <UiField
                    :label="t('FakeIP TTL（秒）', 'FakeIP TTL (s)')"
                    :model-value="d.fakeIpTtl"
                    type="number"
                    inline
                    wide
                    narrow
                    :placeholder="t('默认 1', 'Default: 1')"
                    @update:model-value="d.fakeIpTtl = $event"
                    @typing="store.saveTyping('dns.fakeTtl', { markCustom: true })"
                    @commit="store.endEditGroup()"
                  />
                  <UiField
                    :label="t('过滤模式 · fake-ip-filter-mode', 'Filter Mode')"
                    :model-value="d.fakeFilterMode || 'blacklist'"
                    :options="fakeFilterModeOptions"
                    inline
                    @update:model-value="d.fakeFilterMode = $event"
                    @commit="store.save({ markCustom: true })"
                  />
                  <UiField
                    :label="t('FakeIP 过滤列表 · fake-ip-filter', 'FakeIP Filter List')"
                    :model-value="d.fakeFilter"
                    area
                    auto-grow
                    wide
                    @update:model-value="d.fakeFilter = $event"
                    @typing="store.saveTyping('dns.fakeFilter', { markCustom: true })"
                    @commit="store.endEditGroup()"
                  />
                </div>
              </UiPanel>
            </div>
          </div>
        </div>

        <UiPanel :title="d.enabled ? t('自定义 Hosts 与备用过滤', 'Custom Hosts & Fallback Filter') : t('自定义 Hosts', 'Custom Hosts')">
          <UiField
            :label="t('自定义 Hosts 映射 · hosts', 'Custom Hosts Mappings')"
            :model-value="d.hosts"
            area
            :rows="2"
            wide
            :placeholder="t('每行一条，格式为 域名 = IP 或 域名: IP，例如 dns.google = 8.8.8.8', 'One per line: domain = IP or domain: IP, e.g. dns.google = 8.8.8.8')"
            @update:model-value="d.hosts = $event"
            @typing="store.saveTyping('dns.hosts', { markCustom: true })"
            @commit="store.endEditGroup()"
          />

          <div
            class="subgraft-collapse -mx-1.5"
            :data-open="d.enabled ? 'true' : 'false'"
          >
            <div class="subgraft-collapse-inner" :inert="!d.enabled">
              <div class="px-1.5">
                <div class="border-t border-line-subtle pt-2">
                  <UiDisclosure
                    disclosure-key="clash-fallback-filter"
                    :title="t('Fallback 过滤规则 · fallback-filter', 'Fallback Filter Rules')"
                  >
                    <p v-if="!String(d.fallback || '').trim()" class="text-xs leading-relaxed text-muted">
                      {{ t('需先在「解析器」标签页填写备用解析器（fallback），以下过滤规则才会输出并生效。', 'Add fallback resolvers in the Resolvers tab before these filter rules take effect.') }}
                    </p>
                    <UiToggleRow
                      :label="t('按 GeoIP 判定是否走备用解析 · geoip', 'Use Fallback by GeoIP')"
                      :model-value="d.fallbackGeoip !== false"
                      @update:model-value="d.fallbackGeoip = $event; store.save({ markCustom: true })"
                    />
                    <div class="grid grid-cols-1 gap-x-4 gap-y-2.5 sm:grid-cols-2">
                      <UiField
                        :label="t('GeoIP 国家代码 · geoip-code', 'GeoIP Country Code')"
                        :model-value="d.fallbackGeoipCode ?? ''"
                        inline
                        wide
                        narrow
                        placeholder="CN"
                        @update:model-value="d.fallbackGeoipCode = $event"
                        @typing="store.saveTyping('dns.fbCode', { markCustom: true })"
                        @commit="store.endEditGroup()"
                      />
                      <UiField
                        :label="t('GeoSite 分类（每行一个）', 'GeoSite Categories (one per line)')"
                        :model-value="d.fallbackGeosite"
                        area
                        :rows="2"
                        placeholder="gfw"
                        @update:model-value="d.fallbackGeosite = $event"
                        @typing="store.saveTyping('dns.fbGs', { markCustom: true })"
                        @commit="store.endEditGroup()"
                      />
                      <UiField
                        :label="t('IP CIDR（每行一个）', 'IP CIDRs (one per line)')"
                        :model-value="d.fallbackIpcidr"
                        area
                        :rows="2"
                        placeholder="240.0.0.0/4"
                        @update:model-value="d.fallbackIpcidr = $event"
                        @typing="store.saveTyping('dns.fbIp', { markCustom: true })"
                        @commit="store.endEditGroup()"
                      />
                      <UiField
                        :label="t('强制走备用域名（每行一个）', 'Force Fallback Domains (one per line)')"
                        :model-value="d.fallbackDomain"
                        area
                        :rows="2"
                        placeholder="+.google.com"
                        @update:model-value="d.fallbackDomain = $event"
                        @typing="store.saveTyping('dns.fbDom', { markCustom: true })"
                        @commit="store.endEditGroup()"
                      />
                    </div>
                  </UiDisclosure>
                </div>
              </div>
            </div>
          </div>
        </UiPanel>
      </template>
      </div>
    </Transition>
  </div>
</template>
