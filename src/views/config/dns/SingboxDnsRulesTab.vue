<script setup>
import { computed, reactive, watch } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import { isEntryEnabled, singboxDnsActions } from "@/shared/model.js";
import { customRuleMeta, ruleDisplayName, withAddRow } from "@/utils/format-label.js";
import { readUpload } from "@/utils/backup.js";
import { rejectMethodOptions as getRejectMethodOptions } from "@/utils/singbox-options.js";
import UiToggleRow from "@/components/ui/UiToggleRow.vue";
import UiField from "@/components/ui/UiField.vue";
import UiDisclosure from "@/components/ui/UiDisclosure.vue";
import UiEntryCard from "@/components/ui/UiEntryCard.vue";
import UiEntryList from "@/components/ui/UiEntryList.vue";
import UiSwitch from "@/components/ui/UiSwitch.vue";
import UiAddRow from "@/components/ui/UiAddRow.vue";
import UiButton from "@/components/ui/UiButton.vue";
import UiIcon from "@/components/ui/UiIcon.vue";
import CustomFragmentCard from "@/components/subgraft/CustomFragmentCard.vue";
import CodeEditor from "@/components/subgraft/CodeEditor.vue";

const DNS_RULE_OPTION_ACTIONS = new Set(["", "route", "evaluate", "route-options"]);
const NATIVE_DNS_ACTION_KEYS = new Set([
  "action",
  "server",
  "method",
  "no_drop",
  "rcode",
  "answer",
  "disable_cache",
  "disable_optimistic_cache",
  "rewrite_ttl",
  "client_subnet",
  "type",
  "mode",
  "rules",
]);

defineProps({
  serverTags: { type: Array, default: () => [] },
});

const store = useSubGraft();
const { t, locale } = useI18n();
const c = computed(() => store.cfg.value);
const d = computed(() => c.value.dns);

const baseDnsRuleTypes = computed(() => [
  ["domain_suffix", t("domain_suffix（域名后缀）", "Domain Suffix")],
  ["domain", t("domain（完整域名）", "Exact Domain")],
  ["domain_keyword", t("domain_keyword（域名关键词）", "Domain Keyword")],
  ["domain_regex", t("domain_regex（域名正则）", "Domain Regex")],
  ["query_type", t("query_type（查询类型 A / AAAA）", "Query Type (A / AAAA)")],
  ["rule_set", t("rule_set（规则集标签）", "Ruleset Tag")],
  ["clash_mode", t("clash_mode（客户端模式）", "Client Mode")],
  ["ip_cidr", t("ip_cidr（IP CIDR）", "IP CIDR")],
  ["process_name", t("process_name（进程名称）", "Process Name")],
  ["port", t("port（端口）", "Port")],
  ["network", t("network（网络类型）", "Network")],
  ["protocol", t("protocol（协议）", "Protocol")],
]);

const dnsActionOptions = computed(() => singboxDnsActions(locale.value));

function dnsActionOptionsFor(r) {
  const act = String(r?.action || "").trim();
  if (!act || dnsActionOptions.value.some(([v]) => v === act)) {
    return dnsActionOptions.value;
  }
  return [...dnsActionOptions.value, [act, act]];
}

const rejectMethodOptions = computed(() => getRejectMethodOptions(t));

const ruleAddPos = computed(() =>
  store.addPosition("dns.rules", d.value.rules.length, 0),
);
function dnsRuleTypeOptions(r) {
  return r.type === "native"
    ? [...baseDnsRuleTypes.value, ["native", t("native（客户端原生规则）", "Native Rule")]]
    : baseDnsRuleTypes.value;
}

function dnsRuleTargetBadge(r) {
  const act = r.action || "route";
  if (act === "route") return r.server || "";
  if (act === "evaluate") return r.server ? `evaluate -> ${r.server}` : "evaluate";
  return act;
}

function supportsDnsRuleOptions(r) {
  return DNS_RULE_OPTION_ACTIONS.has(String(r?.action || "").trim());
}

function summarizeNativeDnsRule(nr) {
  if (!nr || typeof nr !== "object" || Array.isArray(nr)) return "";
  if (nr.type === "logical" && Array.isArray(nr.rules)) {
    const joiner = String(nr.mode || "and").toLowerCase() === "or" ? " | " : " & ";
    const inner = nr.rules
      .map((sub) => summarizeNativeDnsRule(sub))
      .filter(Boolean)
      .join(joiner);
    if (inner) {
      return `logical (${String(nr.mode || "and").toUpperCase()}): ${inner}`;
    }
  }
  const parts = [];
  for (const [k, v] of Object.entries(nr)) {
    if (v === undefined || NATIVE_DNS_ACTION_KEYS.has(k)) continue;
    if (typeof v === "boolean") {
      parts.push(v ? k : `${k}: false`);
    } else if (Array.isArray(v)) {
      parts.push(`${k}: ${v.map((x) => String(x)).join(", ")}`);
    } else if (v && typeof v === "object") {
      parts.push(k);
    } else {
      parts.push(`${k}: ${String(v ?? "")}`);
    }
  }
  if (parts.length) return parts.join(", ");
  const raw = JSON.stringify(nr);
  return raw || "{}";
}

function serializeNativeRule(nr) {
  return JSON.stringify(nr && typeof nr === "object" ? nr : {}, null, 2);
}

function canonicalNativeRule(nr) {
  return JSON.stringify(nr && typeof nr === "object" ? nr : {});
}

const nativeRuleDrafts = reactive({});
const syncedNativeJson = new Map();
let lastDnsRef = null;

watch(
  () => [
    d.value,
    (d.value?.rules || [])
      .filter((r) => r?.type === "native")
      .map((r) => [r.id, canonicalNativeRule(r.nativeRule)]),
  ],
  ([dnsRef, entries]) => {
    const dnsReplaced = lastDnsRef !== null && lastDnsRef !== dnsRef;
    lastDnsRef = dnsRef;
    if (dnsReplaced) {
      for (const id of Object.keys(nativeRuleDrafts)) {
        delete nativeRuleDrafts[id];
      }
      syncedNativeJson.clear();
    }
    const activeIds = new Set();
    for (const [id, canonical] of entries) {
      activeIds.add(id);
      const prevCanonical = syncedNativeJson.get(id);
      const changedExternally =
        prevCanonical !== undefined && prevCanonical !== canonical;
      syncedNativeJson.set(id, canonical);
      if (!Object.hasOwn(nativeRuleDrafts, id) || !changedExternally) continue;
      let matchesDraft = false;
      try {
        const parsed = JSON.parse(String(nativeRuleDrafts[id] || ""));
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          matchesDraft = JSON.stringify(parsed) === canonical;
        }
      } catch {
        matchesDraft = false;
      }
      if (!matchesDraft) {
        delete nativeRuleDrafts[id];
      }
    }
    for (const id of Object.keys(nativeRuleDrafts)) {
      if (!activeIds.has(id)) {
        delete nativeRuleDrafts[id];
      }
    }
    for (const id of [...syncedNativeJson.keys()]) {
      if (!activeIds.has(id)) {
        syncedNativeJson.delete(id);
      }
    }
  },
  { immediate: true },
);

function nativeRuleJsonFor(r) {
  if (Object.hasOwn(nativeRuleDrafts, r.id)) return nativeRuleDrafts[r.id];
  return serializeNativeRule(r.nativeRule);
}

function updateNativeDnsRule(r, text) {
  nativeRuleDrafts[r.id] = text;
  try {
    const parsed = JSON.parse(String(text || ""));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      r.nativeRule = parsed;
      syncedNativeJson.set(r.id, JSON.stringify(parsed));
      store.saveTyping(`sbdr-nat:${r.id}`, { markCustom: true });
    }
  } catch {
    // Keep user draft while editing JSON.
  }
}

function customDnsMeta(r) {
  const displayName = ruleDisplayName(r, "singbox", "dns.rules", locale.value);
  const meta = customRuleMeta(r, "singbox", "dns.rules", locale.value);
  return {
    name: displayName,
    preview: meta.preview && meta.preview !== displayName ? meta.preview : "",
    targetBadge: meta.targetBadge,
  };
}

const ruleEntries = computed(() =>
  withAddRow(d.value.rules, ruleAddPos.value, (r) =>
    r.type === "custom" ? `custom:${r.id}` : r.id,
  ).map((entry) => {
    if (entry.isAdd) return entry;
    const r = entry.item;
    const enabled = isEntryEnabled(c.value, "dns.rules", r, entry.idx);
    if (r.type === "custom") {
      const meta = customDnsMeta(r);
      return {
        ...entry,
        enabled,
        name: meta.name,
        preview: meta.preview,
        targetBadge: meta.targetBadge,
      };
    }
    const name = ruleDisplayName(r, "singbox", "dns.rules", locale.value);
    const preview =
      r.type === "native"
        ? summarizeNativeDnsRule(r.nativeRule)
        : String(r.values || "").replace(/\s+/g, " ");
    return {
      ...entry,
      enabled,
      name,
      preview: preview === name && r.type === "native" ? "" : preview,
      targetBadge: dnsRuleTargetBadge(r),
      typeOptions: dnsRuleTypeOptions(r),
      actionOptions: dnsActionOptionsFor(r),
      supportsOptions: supportsDnsRuleOptions(r),
    };
  }),
);

async function importDnsRuleFragment() {
  const text = await readUpload(".json,.txt");
  if (text !== null) store.addDnsRule(ruleAddPos.value, text);
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <UiEntryList class="flex flex-col gap-2">
      <template v-for="entry in ruleEntries" :key="entry.key">
        <UiAddRow
          v-if="entry.isAdd"
          sort-zone="dns.rules"
          :add-index="ruleAddPos"
          :aria-label="t('在此添加 DNS 规则', 'Add DNS rule here')"
          show-fragment-menu
          @add="store.addDnsRule(ruleAddPos)"
          @add-custom="store.addDnsRule(ruleAddPos, '')"
          @import-fragment="importDnsRuleFragment"
        />

        <CustomFragmentCard
          v-else-if="entry.item.type === 'custom'"
          kind="dns.rules"
          :item="entry.item"
          :index="entry.idx"
          :name="entry.name"
          type-badge="JSON"
          :preview="entry.preview"
          :target-badge="entry.targetBadge"
          :enabled="entry.enabled"
          sort-zone="dns.rules"
          format="json"
          scope="dns-rule"
          section="dns"
          typing-prefix="sbdr"
          :switch-label="t('启用条目', 'Enable entry')"
          :delete-label="t('删除 DNS 规则', 'Delete DNS rule')"
          @toggle="store.toggleEntryEnabled('dns.rules', entry.item, entry.idx, $event)"
          @delete="store.deleteDnsRule(entry.idx)"
        />

        <UiEntryCard
          v-else
          kind="dns.rules"
          :item-id="entry.item.id"
          :name="entry.name"
          :type-badge="entry.item.type"
          :preview="entry.preview"
          :target-badge="entry.targetBadge"
          :disabled="!entry.enabled"
          sort-zone="dns.rules"
          :sort-index="entry.idx"
        >
          <template #controls>
            <UiSwitch
              :model-value="entry.enabled"
              :label="t('启用条目', 'Enable entry')"
              @update:model-value="store.toggleEntryEnabled('dns.rules', entry.item, entry.idx, $event)"
            />
            <UiButton
              variant="danger"
              size="xs"
              icon-only
              :title="t('删除', 'Delete')"
              :aria-label="t('删除 DNS 规则', 'Delete DNS rule')"
              @click="store.deleteDnsRule(entry.idx)"
            >
              <UiIcon name="trash" :size="14" />
            </UiButton>
          </template>

          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <UiField
              :label="t('匹配字段', 'Match Field')"
              :model-value="entry.item.type"
              :options="entry.typeOptions"
              dropdown
              @update:model-value="entry.item.type = $event"
              @commit="store.save({ markCustom: true })"
            />
            <UiField
              :label="t('动作 · action', 'Action')"
              :model-value="entry.item.action || ''"
              :options="entry.actionOptions"
              dropdown
              clearable
              :placeholder="t('不填（默认转发）', 'Default (Forward)')"
              @update:model-value="entry.item.action = $event"
              @commit="store.save({ markCustom: true })"
            />
            <UiField
              v-if="['route', 'evaluate'].includes(entry.item.action || 'route')"
              :label="t('目标 DNS 服务器 · server', 'Target DNS Server')"
              :model-value="entry.item.server || ''"
              :options="serverTags"
              dropdown
              inline
              wide
              :placeholder="t('选择 DNS 服务器', 'Select DNS server')"
              @update:model-value="entry.item.server = $event"
              @commit="store.save({ markCustom: true })"
            />
            <UiField
              v-else-if="entry.item.action === 'reject'"
              :label="t('拒绝方式 · method', 'Reject Method')"
              :model-value="entry.item.rejectMethod || ''"
              :options="rejectMethodOptions"
              omit-value="default"
              inline
              compact
              @update:model-value="entry.item.rejectMethod = $event"
              @commit="store.save({ markCustom: true })"
            />
            <template v-else-if="entry.item.action === 'predefined'">
              <UiField
                :label="t('响应码 · rcode', 'Response Code')"
                :model-value="entry.item.rcode || ''"
                :options="['NOERROR', 'FORMERR', 'SERVFAIL', 'NXDOMAIN', 'NOTIMP', 'REFUSED']"
                dropdown
                clearable
                :placeholder="t('默认 (NOERROR)', 'Default (NOERROR)')"
                @update:model-value="entry.item.rcode = $event"
                @commit="store.save({ markCustom: true })"
              />
              <UiField
                :label="t('静态记录 · answer（每行一条）', 'Static Records (one per line)')"
                :model-value="entry.item.answer"
                area
                auto-grow
                mono
                wide
                :placeholder="t('例如 example.com. IN A 127.0.0.1', 'e.g. example.com. IN A 127.0.0.1')"
                @update:model-value="entry.item.answer = $event"
                @typing="store.saveTyping(`sbdr-ans:${entry.item.id}`, { markCustom: true })"
                @commit="store.endEditGroup()"
              />
            </template>
            <UiField
              v-if="entry.item.type === 'rule_set'"
              :label="t('客户端模式 · clash_mode', 'Client Mode')"
              :model-value="entry.item.nativeRule?.clash_mode || ''"
              :placeholder="t('留空匹配所有模式', 'Match all modes if empty')"
              @update:model-value="(entry.item.nativeRule ??= {}).clash_mode = $event; store.saveTyping(`sbdr-mode:${entry.item.id}`, { markCustom: true })"
              @commit="store.endEditGroup()"
            />
            <div v-if="entry.item.type === 'native'" class="space-y-1.5 sm:col-span-2">
              <span class="block text-sm font-medium text-ink">{{ t('原生规则条件（JSON）', 'Native Rule Criteria (JSON)') }}</span>
              <CodeEditor
                :model-value="nativeRuleJsonFor(entry.item)"
                format="json"
                scope="dns-rule"
                section="dns"
                :rows="4"
                @update:model-value="updateNativeDnsRule(entry.item, $event)"
              />
            </div>
            <UiField
              v-else
              :label="entry.item.type === 'clash_mode' ? t('客户端模式 · clash_mode', 'Client Mode') : t('匹配内容 · 每行一个', 'Match Values (one per line)')"
              :model-value="entry.item.values"
              :area="entry.item.type !== 'clash_mode'"
              auto-grow
              mono
              wide
              @update:model-value="entry.item.values = $event"
              @typing="store.saveTyping(`sbdr-v:${entry.item.id}`, { markCustom: true })"
              @commit="store.endEditGroup()"
            />
          </div>

          <UiToggleRow
            v-if="entry.item.action === 'reject'"
            :label="t('禁用自动丢弃 · no_drop', 'Disable Auto Drop')"
            :model-value="Boolean(entry.item.noDrop)"
            @update:model-value="entry.item.noDrop = $event; store.save({ markCustom: true })"
          />
          <template v-if="entry.supportsOptions">
            <UiToggleRow
              :label="t('此规则不缓存 · disable_cache', 'Bypass DNS Cache')"
              :model-value="Boolean(entry.item.disableCache)"
              @update:model-value="entry.item.disableCache = $event; store.save({ markCustom: true })"
            />
            <UiToggleRow
              :label="t('禁用乐观缓存 · disable_optimistic_cache', 'Disable Optimistic Caching')"
              :model-value="Boolean(entry.item.disableOptimisticCache)"
              @update:model-value="entry.item.disableOptimisticCache = $event; store.save({ markCustom: true })"
            />

            <UiDisclosure :disclosure-key="`dns-rule-more-${entry.item.id}`" :title="t('更多规则参数', 'More Rule Options')">
              <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <UiField
                  :label="t('重写 TTL（秒）· rewrite_ttl', 'Rewrite TTL (s)')"
                  :model-value="entry.item.rewriteTtl"
                  type="number"
                  :placeholder="t('留空不重写', 'Keep original if empty')"
                  @update:model-value="entry.item.rewriteTtl = $event"
                  @typing="store.saveTyping(`sbdr-ttl:${entry.item.id}`, { markCustom: true })"
                  @commit="store.endEditGroup()"
                />
                <UiField
                  :label="t('客户端子网 · client_subnet', 'Client Subnet')"
                  :model-value="entry.item.clientSubnet"
                  :placeholder="t('例如 1.0.1.0/24（可选）', 'e.g. 1.0.1.0/24 (optional)')"
                  @update:model-value="entry.item.clientSubnet = $event"
                  @typing="store.saveTyping(`sbdr-cs:${entry.item.id}`, { markCustom: true })"
                  @commit="store.endEditGroup()"
                />
              </div>
            </UiDisclosure>
          </template>
        </UiEntryCard>
      </template>
    </UiEntryList>

    <p class="px-1 pt-0.5 text-xs leading-relaxed text-muted">
      {{
        t(
          'DNS 规则与流量分流分别管理。规则集 tag 可以在生成配置的 rule_set 中查看。',
          'DNS rules are managed separately from traffic routing. Ruleset tags can be inspected in the generated configuration.',
        )
      }}
    </p>
  </div>
</template>
