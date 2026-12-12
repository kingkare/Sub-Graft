<script setup>
import { computed } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import {
  CLIENTS,
  isEntryEnabled,
  isSingboxClient,
  ruleTypeField,
  singboxRuleAction,
} from "@/shared/model.js";
import { customRuleMeta, ruleDisplayName, withAddRow } from "@/utils/format-label.js";
import { isRemoteFragment } from "@/utils/remote.js";
import { readUpload } from "@/utils/backup.js";
import { resolverOptions as getResolverOptions } from "@/utils/singbox-options.js";
import SectionHeader from "@/components/subgraft/SectionHeader.vue";
import UiTabs from "@/components/ui/UiTabs.vue";
import UiButton from "@/components/ui/UiButton.vue";
import UiIcon from "@/components/ui/UiIcon.vue";
import UiEntryList from "@/components/ui/UiEntryList.vue";
import UiAddRow from "@/components/ui/UiAddRow.vue";
import CustomFragmentCard from "@/components/subgraft/CustomFragmentCard.vue";
import NativeExtensionsPanel from "@/components/subgraft/NativeExtensionsPanel.vue";
import RulesOnlinePanel from "./rules/RulesOnlinePanel.vue";
import RuleGlobalsPanel from "./rules/RuleGlobalsPanel.vue";
import RuleEntryCard from "./rules/RuleEntryCard.vue";

const store = useSubGraft();
const { t, locale } = useI18n();
const client = computed(() => store.state.project.client);
const c = computed(() => store.cfg.value);
const hasOnline = computed(() => client.value !== "xray");

const activeTab = computed({
  get: () =>
    hasOnline.value ? store.currentTab("rules", "arrange") : "arrange",
  set: (v) => store.setTab("rules", v),
});

const ruleTabs = computed(() => [
  ["arrange", t("规则编排", "Rule Arrangement")],
  ["online", t("在线规则集", "Online Rulesets")],
]);

const isLocal = (item) => !isRemoteFragment(item, "rules");

const singboxOutboundOptions = computed(() =>
  store.policies({ excludeReject: true }),
);

const singboxDnsServerOptions = computed(() => getResolverOptions(c.value));

const ruleAddPos = computed(() =>
  store.addPosition("rules", c.value.rules.length, 0),
);

function ruleAction(rule) {
  return singboxRuleAction(rule);
}

function ruleActionValue(rule) {
  if (rule?.action) return String(rule.action);
  if (rule?.policy === "REJECT") return "reject";
  if (rule?.action !== "" && rule?.nativeRule?.action) {
    return String(rule.nativeRule.action);
  }
  return "";
}

function allRuleSummary(r) {
  const act = ruleAction(r);
  if (act === "sniff") {
    return [String(r.sniffer || "").replace(/\s+/g, ", "), r.actionTimeout]
      .filter(Boolean)
      .join(" · ");
  }
  if (act === "resolve") {
    return [r.resolveServer, r.resolveStrategy].filter(Boolean).join(" · ");
  }
  if (act === "reject") {
    return r.rejectMethod && r.rejectMethod !== "default" ? r.rejectMethod : "";
  }
  if (act === "route-options") {
    return [r.overrideAddress, r.overridePort, r.networkStrategy]
      .filter((x) => x !== "" && x !== undefined && x !== null)
      .join(" · ");
  }
  return "";
}

function ruleSummary(r, enabled, displayName) {
  let val =
    r.type === "ruleset"
      ? r.sources.map((f) => f.tag || f.name || f.path).join(", ")
      : r.type === "all"
        ? allRuleSummary(r)
        : r.values || JSON.stringify(r.nativeRule || {});
  val = String(val).replace(/\s+/g, " ").trim();
  const content = val === displayName ? "" : val;
  if (!enabled) {
    const disabledText = t("已停用", "Disabled");
    return content ? `${content} · ${disabledText}` : disabledText;
  }
  return content;
}

const ruleEntries = computed(() =>
  withAddRow(c.value.rules, ruleAddPos.value, (r) =>
    r.type === "custom" ? `custom:${r.id}` : r.id,
  ).map((entry) => {
    if (entry.isAdd) return entry;
    const r = entry.item;
    const enabled = isEntryEnabled(c.value, "rules", r, entry.idx);
    const displayName = ruleDisplayName(r, client.value, "rules", locale.value);
    const typeField = ruleTypeField(r.type, client.value);
    if (r.type === "custom") {
      const meta = customRuleMeta(r, client.value, "rules", locale.value);
      const content = meta.preview && meta.preview !== displayName ? meta.preview : "";
      const disabledText = t("已停用", "Disabled");
      const summary = !enabled
        ? content
          ? `${content} · ${disabledText}`
          : disabledText
        : content;
      return {
        ...entry,
        enabled,
        displayName,
        typeField,
        summary,
        targetBadge: meta.targetBadge,
      };
    }
    const isSb = isSingboxClient(client.value);
    const action = isSb ? ruleAction(r) : "";
    const actionValue = isSb ? ruleActionValue(r) : "";
    const targetBadge =
      isSb
        ? action === "route"
          ? r.policy || ""
          : action === "bypass"
            ? r.policy
              ? `bypass · ${r.policy}`
              : "bypass"
            : action
        : r.policy || "";
    const nameBadge =
      r.type === "ruleset" && r.sources.length > 1
        ? `+${r.sources.length - 1}`
        : "";
    return {
      ...entry,
      enabled,
      displayName,
      typeField,
      action,
      actionValue,
      targetBadge,
      nameBadge,
      summary: ruleSummary(r, enabled, displayName),
    };
  }),
);

async function importRuleFragment() {
  const ext = CLIENTS[client.value].ext;
  const text = await readUpload(
    ext === "yaml" ? ".yaml,.yml,.txt" : `.${ext},.txt`,
  );
  if (text !== null) {
    store.addRuleAt(ruleAddPos.value, "custom", text);
  }
}
</script>

<template>
  <div class="space-y-4">
    <SectionHeader :title="t('分流规则', 'Routing Rules')" />

    <UiTabs
      v-if="hasOnline"
      v-model="activeTab"
      :aria-label="t('规则配置', 'Rule configuration')"
      :tabs="ruleTabs"
    >
      <template v-if="activeTab === 'online'" #actions>
        <UiButton
          variant="soft-primary"
          size="sm"
          @click="store.openRulePicker(null)"
        >
          <UiIcon name="plus" :size="14" />
          <span>{{ t('从仓库添加', 'From Repo') }}</span>
        </UiButton>
      </template>
    </UiTabs>

    <Transition name="subgraft-tab" mode="out-in">
      <RulesOnlinePanel v-if="activeTab === 'online'" key="online" />

      <div v-else key="arrange" class="space-y-3">
        <RuleGlobalsPanel />

        <section class="flex flex-col gap-2">
          <UiEntryList class="flex flex-col gap-2">
            <template v-for="entry in ruleEntries" :key="entry.key">
              <UiAddRow
                v-if="entry.isAdd"
                sort-zone="rules"
                :add-index="ruleAddPos"
                :aria-label="t('在此添加规则', 'Add rule here')"
                show-fragment-menu
                @add="store.openModal('add-item', t('添加分流规则', 'Add Routing Rule'), { target: 'rule', index: ruleAddPos })"
                @add-custom="store.addRuleAt(ruleAddPos, 'custom', '')"
                @import-fragment="importRuleFragment"
              />

              <CustomFragmentCard
                v-else-if="entry.item.type === 'custom'"
                kind="rules"
                :item="entry.item"
                :index="entry.idx"
                :name="entry.displayName"
                :type-badge="entry.typeField"
                :preview="entry.summary"
                :target-badge="entry.targetBadge"
                :enabled="entry.enabled"
                sort-zone="rules"
                :format="CLIENTS[client].ext"
                scope="rule"
                section="rules"
                typing-prefix="rule"
                :switch-label="t('启用规则', 'Enable rule')"
                :delete-label="t('删除规则', 'Delete rule')"
                @toggle="store.toggleItemEnabled('rules', entry.item, entry.idx, $event)"
                @delete="store.deleteRule(entry.item.id)"
              />

              <RuleEntryCard
                v-else
                :entry="entry"
                :singbox-outbound-options="singboxOutboundOptions"
                :singbox-dns-server-options="singboxDnsServerOptions"
              />
            </template>
            <div
              v-if="!c.rules.length"
              key="empty"
              class="py-6 text-center text-sm text-muted"
            >
              {{
                hasOnline
                  ? t(
                      '没有分流规则。可通过“在此添加”创建规则，或从仓库选择规则集。',
                      'No routing rules yet. Click "Add here" to create a rule, or select a ruleset from repositories.',
                    )
                  : t(
                      '没有分流规则。可通过“在此添加”创建规则。',
                      'No routing rules yet. Click "Add here" to create a rule.',
                    )
              }}
            </div>
          </UiEntryList>

          <NativeExtensionsPanel
            section-key="rules"
            :title="t('分流规则', 'Routing Rules')"
            :filter-fn="isLocal"
            sort-zone="extensions-local:rules"
          />
        </section>
      </div>
    </Transition>
  </div>
</template>
