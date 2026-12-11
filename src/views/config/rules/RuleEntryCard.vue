<script setup>
import { computed, ref, watch } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import {
  networkStrategyOptions as getNetworkStrategyOptions,
  rejectMethodOptions as getRejectMethodOptions,
} from "@/utils/singbox-options.js";
import {
  isSingboxClient,
  lines,
  ruleTypeLabel,
  ruleTypesFor,
  singboxRouteActions,
  singboxSniffProtocols,
} from "@/shared/model.js";
import UiEntryCard from "@/components/ui/UiEntryCard.vue";
import UiSwitch from "@/components/ui/UiSwitch.vue";
import UiButton from "@/components/ui/UiButton.vue";
import UiIcon from "@/components/ui/UiIcon.vue";
import UiField from "@/components/ui/UiField.vue";
import UiMultiSelect from "@/components/ui/UiMultiSelect.vue";
import UiToggleRow from "@/components/ui/UiToggleRow.vue";
import FormattedLabel from "@/components/ui/FormattedLabel.vue";
import RuleSourcesEditor from "@/components/subgraft/RuleSourcesEditor.vue";
import CodeEditor from "@/components/subgraft/CodeEditor.vue";

const props = defineProps({
  entry: { type: Object, required: true },
  singboxOutboundOptions: { type: Array, default: () => [] },
  singboxDnsServerOptions: { type: Array, default: () => [] },
});

const store = useSubGraft();
const { t, locale } = useI18n();
const client = computed(() => store.state.project.client);
const isSingbox = computed(() => isSingboxClient(client.value));
const sniffProtocols = computed(() => singboxSniffProtocols(client.value));
const c = computed(() => store.cfg.value);
const types = computed(() => ruleTypesFor(client.value, locale.value));
const routeActionOptions = computed(() => singboxRouteActions(locale.value));

const rejectMethodOptions = computed(() => getRejectMethodOptions(t));

const resolveStrategyOptions = computed(() => [
  ["as_is", t("as_is", "As Is")],
  ["prefer_ipv4", t("prefer_ipv4", "Prefer IPv4")],
  ["prefer_ipv6", t("prefer_ipv6", "Prefer IPv6")],
  ["ipv4_only", t("ipv4_only", "IPv4 Only")],
  ["ipv6_only", t("ipv6_only", "IPv6 Only")],
]);

const networkStrategyOptions = computed(() => getNetworkStrategyOptions(t));

const typeOptions = computed(() => {
  const rule = props.entry.item;
  const base =
    isSingbox.value
      ? [...types.value, ["all", ruleTypeLabel("all", client.value, locale.value)]]
      : types.value;
  return base.some(([type]) => type === rule.type)
    ? base
    : [[rule.type, ruleTypeLabel(rule.type, client.value, locale.value)], ...base];
});

function setRuleAction(rule, nextAction) {
  rule.action = nextAction || "";
  if (rule.nativeRule && "action" in rule.nativeRule) {
    delete rule.nativeRule.action;
  }
  if (!rule.action || rule.action === "route") {
    const allowed = props.singboxOutboundOptions;
    if (!rule.policy || rule.policy === "REJECT" || !allowed.includes(rule.policy)) {
      rule.policy = c.value.final || allowed[0] || "DIRECT";
    }
  } else if (rule.action !== "reject" && rule.policy === "REJECT") {
    rule.policy = "";
  }
  store.save({ markCustom: true });
}

function setRuleClashMode(rule, value) {
  (rule.nativeRule ??= {}).clash_mode = value;
  store.saveTyping(`rule-mode:${rule.id}`, { markCustom: true });
}

const nativeJsonDraft = ref("");
const serializeNativeRule = (nr) => JSON.stringify(nr && typeof nr === "object" ? nr : {}, null, 2);
watch(
  () => [props.entry.item.id, props.entry.item.type, props.entry.item.nativeRule],
  ([, type, nr]) => {
    if (type !== "native" || typeof nr?.raw === "string") return;
    const nextText = serializeNativeRule(nr);
    try {
      if (nativeJsonDraft.value && JSON.stringify(JSON.parse(nativeJsonDraft.value)) === JSON.stringify(nr || {})) {
        return;
      }
    } catch {
      // Overwrite draft when underlying nativeRule changes externally.
    }
    nativeJsonDraft.value = nextText;
  },
  { immediate: true, deep: true },
);

function updateNativeRuleJson(rule, text) {
  nativeJsonDraft.value = text;
  try {
    const parsed = JSON.parse(String(text || ""));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      rule.nativeRule = parsed;
      store.saveTyping(`rule-native:${rule.id}`, { markCustom: true });
    }
  } catch {
    // Keep user draft while editing JSON.
  }
}
</script>

<template>
  <UiEntryCard
    kind="rules"
    :item-id="entry.item.id"
    :name="entry.displayName"
    :name-badge="entry.nameBadge"
    :type-badge="entry.typeField"
    :preview="entry.summary"
    :target-badge="entry.targetBadge"
    :disabled="!entry.enabled"
    sort-zone="rules"
    :sort-index="entry.idx"
  >
    <template #controls>
      <UiSwitch
        :model-value="entry.enabled"
        :label="t('启用规则', 'Enable rule')"
        @update:model-value="store.toggleItemEnabled('rules', entry.item, entry.idx, $event)"
      />
      <UiButton
        variant="danger"
        size="xs"
        icon-only
        :title="t('删除', 'Delete')"
        :aria-label="t('删除规则', 'Delete rule')"
        @click="store.deleteRule(entry.item.id)"
      >
        <UiIcon name="trash" :size="14" />
      </UiButton>
    </template>

    <!-- sing-box: type + action + action-specific controls -->
    <template v-if="isSingbox">
      <div class="grid grid-cols-1 items-end gap-3 sm:grid-cols-2">
        <UiField
          :label="t('匹配类型', 'Match Type')"
          :model-value="entry.item.type"
          :options="typeOptions"
          dropdown
          @update:model-value="entry.item.type = $event"
          @commit="store.save({ markCustom: true })"
        />
        <UiField
          :label="t('动作 · action', 'Action')"
          :model-value="entry.actionValue"
          :options="routeActionOptions"
          dropdown
          clearable
          :placeholder="t('不填（默认路由）', 'Default (Route)')"
          @update:model-value="setRuleAction(entry.item, $event)"
        />

        <UiField
          v-if="entry.action === 'route' || entry.action === 'bypass'"
          :label="entry.action === 'bypass' ? t('绕过出站 · outbound', 'Bypass Outbound') : t('目标策略 · outbound', 'Target Outbound')"
          :model-value="entry.item.policy === 'REJECT' ? '' : entry.item.policy || ''"
          :options="singboxOutboundOptions"
          dropdown
          inline
          wide
          :clearable="entry.action === 'bypass'"
          :placeholder="entry.action === 'bypass' ? t('不指定（默认）', 'Unspecified (Default)') : t('选择目标策略', 'Select target outbound')"
          @update:model-value="entry.item.policy = $event"
          @commit="store.save({ markCustom: true })"
        />

        <UiField
          v-else-if="entry.action === 'reject'"
          :label="t('拒绝方式 · method', 'Reject Method')"
          :model-value="entry.item.rejectMethod || ''"
          :options="rejectMethodOptions"
          omit-value="default"
          inline
          compact
          @update:model-value="entry.item.rejectMethod = $event"
          @commit="store.save({ markCustom: true })"
        />

        <template v-else-if="entry.action === 'sniff'">
          <div class="flex min-w-0 flex-col gap-1.5">
            <div class="inline-flex flex-wrap items-baseline gap-x-1 text-sm leading-snug font-medium text-ink">
              <FormattedLabel :text="t('嗅探协议 · sniffer', 'Sniff Protocols')" />
            </div>
            <UiMultiSelect
              :model-value="lines(entry.item.sniffer)"
              :options="sniffProtocols"
              :placeholder="t('留空嗅探全部协议', 'Sniff all protocols if empty')"
              :aria-label="t('嗅探协议', 'Sniff protocols')"
              @update:model-value="entry.item.sniffer = ($event || []).join('\n'); store.save({ markCustom: true })"
            />
          </div>
          <UiField
            :label="t('嗅探超时 · timeout', 'Sniff Timeout')"
            :model-value="entry.item.actionTimeout"
            :placeholder="t('例如 300ms（可选）', 'e.g. 300ms (optional)')"
            @update:model-value="entry.item.actionTimeout = $event"
            @typing="store.saveTyping(`rule-to:${entry.item.id}`, { markCustom: true })"
            @commit="store.endEditGroup()"
          />
        </template>

        <template v-else-if="entry.action === 'resolve'">
          <UiField
            :label="t('DNS 服务器 · server', 'DNS Server')"
            :model-value="entry.item.resolveServer || ''"
            :options="singboxDnsServerOptions"
            dropdown
            clearable
            :placeholder="t('使用默认解析器', 'Use default resolver')"
            @update:model-value="entry.item.resolveServer = $event"
            @commit="store.save({ markCustom: true })"
          />
          <UiField
            :label="t('解析策略 · strategy', 'Resolution Strategy')"
            :model-value="entry.item.resolveStrategy || ''"
            :options="resolveStrategyOptions"
            dropdown
            clearable
            :placeholder="t('默认 (as_is)', 'Default (As Is)')"
            @update:model-value="entry.item.resolveStrategy = $event"
            @commit="store.save({ markCustom: true })"
          />
        </template>

        <template v-else-if="entry.action === 'route-options'">
          <UiField
            :label="t('目标覆盖地址 · override_address', 'Override Address')"
            :model-value="entry.item.overrideAddress"
            :placeholder="t('例如 1.1.1.1（可选）', 'e.g. 1.1.1.1 (optional)')"
            @update:model-value="entry.item.overrideAddress = $event"
            @typing="store.saveTyping(`rule-oa:${entry.item.id}`, { markCustom: true })"
            @commit="store.endEditGroup()"
          />
          <UiField
            :label="t('目标覆盖端口 · override_port', 'Override Port')"
            :model-value="entry.item.overridePort"
            type="number"
            :placeholder="t('例如 53（可选）', 'e.g. 53 (optional)')"
            @update:model-value="entry.item.overridePort = $event"
            @typing="store.saveTyping(`rule-op:${entry.item.id}`, { markCustom: true })"
            @commit="store.endEditGroup()"
          />
          <UiField
            :label="t('网络策略 · network_strategy', 'Network Strategy')"
            :model-value="entry.item.networkStrategy || ''"
            :options="networkStrategyOptions"
            dropdown
            clearable
            :placeholder="t('默认 (default)', 'Default')"
            @update:model-value="entry.item.networkStrategy = $event"
            @commit="store.save({ markCustom: true })"
          />
          <UiField
            :label="t('回退延迟 · fallback_delay', 'Fallback Delay')"
            :model-value="entry.item.fallbackDelay"
            :placeholder="t('例如 300ms（可选）', 'e.g. 300ms (optional)')"
            @update:model-value="entry.item.fallbackDelay = $event"
            @typing="store.saveTyping(`rule-fd:${entry.item.id}`, { markCustom: true })"
            @commit="store.endEditGroup()"
          />
          <UiField
            :label="t('UDP 超时 · udp_timeout', 'UDP Timeout')"
            :model-value="entry.item.udpTimeout"
            :placeholder="t('例如 5m（可选）', 'e.g. 5m (optional)')"
            @update:model-value="entry.item.udpTimeout = $event"
            @typing="store.saveTyping(`rule-ut:${entry.item.id}`, { markCustom: true })"
            @commit="store.endEditGroup()"
          />
        </template>
      </div>

      <UiField
        v-if="entry.item.type === 'ruleset'"
        :label="t('客户端模式 · clash_mode', 'Client Mode')"
        :model-value="entry.item.nativeRule?.clash_mode || ''"
        :placeholder="t('留空匹配所有模式', 'Match all modes if empty')"
        @update:model-value="setRuleClashMode(entry.item, $event)"
        @commit="store.endEditGroup()"
      />

      <UiToggleRow
        v-if="entry.action === 'reject'"
        :label="t('禁用自动丢弃 · no_drop', 'Disable Auto Drop')"
        :model-value="Boolean(entry.item.noDrop)"
        @update:model-value="entry.item.noDrop = $event; store.save({ markCustom: true })"
      />
    </template>

    <!-- Other clients: type + policy -->
    <div v-else class="grid grid-cols-1 items-end gap-3 sm:grid-cols-2">
      <UiField
        :label="t('匹配类型', 'Match Type')"
        :model-value="entry.item.type"
        :options="typeOptions"
        dropdown
        @update:model-value="entry.item.type = $event"
        @commit="store.save({ markCustom: true })"
      />
      <UiField
        :label="t('目标策略', 'Target Policy')"
        :model-value="entry.item.policy"
        :options="store.policies()"
        dropdown
        @update:model-value="entry.item.policy = $event"
        @commit="store.save({ markCustom: true })"
      />
    </div>

    <template v-if="entry.item.type === 'ruleset'">
      <RuleSourcesEditor :rule="entry.item" />
      <UiToggleRow
        v-if="['clash', 'shadowrocket'].includes(client)"
        :label="t('不解析 IP · no-resolve', 'Skip DNS Resolution')"
        :model-value="Boolean(entry.item.noResolve)"
        @update:model-value="entry.item.noResolve = $event; store.save({ markCustom: true })"
      />
    </template>

    <p v-else-if="entry.item.type === 'all'" class="text-xs text-muted">
      {{
        t(
          '不限定匹配条件，对所有经过此位置的流量执行选定动作（常用于 sniff / resolve）。',
          'Matches all traffic reaching this position without conditions (commonly used for protocol sniffing or domain resolution).',
        )
      }}
    </p>

    <template v-else-if="entry.item.type === 'native'">
      <UiField
        v-if="typeof entry.item.nativeRule?.raw === 'string'"
        :label="t('原生规则内容', 'Native Rule Content')"
        :model-value="entry.item.nativeRule.raw"
        mono
        wide
        @update:model-value="entry.item.nativeRule.raw = $event"
        @typing="store.saveTyping(`rule-native:${entry.item.id}`, { markCustom: true })"
        @commit="store.endEditGroup()"
      />
      <div v-else class="space-y-1.5">
        <span class="block text-sm font-medium text-ink">{{ t('原生规则条件（JSON）', 'Native Rule Criteria (JSON)') }}</span>
        <CodeEditor
          :model-value="nativeJsonDraft"
          format="json"
          scope="rule"
          section="rules"
          :rows="4"
          @update:model-value="updateNativeRuleJson(entry.item, $event)"
        />
      </div>
    </template>

    <UiField
      v-else
      :label="isSingbox && entry.item.type === 'clash_mode' ? t('客户端模式 · clash_mode', 'Client Mode') : t('匹配值（每行一个）', 'Match Values (one per line)')"
      :model-value="entry.item.values"
      :area="!isSingbox || entry.item.type !== 'clash_mode'"
      auto-grow
      mono
      :rows="2"
      wide
      @update:model-value="entry.item.values = $event"
      @typing="store.saveTyping(`rule-val:${entry.item.id}`, { markCustom: true })"
      @commit="store.endEditGroup()"
    />
  </UiEntryCard>
</template>
