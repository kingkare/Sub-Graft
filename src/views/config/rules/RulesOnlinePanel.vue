<script setup>
import { computed } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import {
  CLIENTS,
  configuredRuleSources,
  extractUrlExtension,
  fileTag,
  inferBehavior,
  isEntryEnabled,
  isSingboxClient,
} from "@/shared/model.js";
import { isObjectConfig } from "@/shared/section-meta.js";
import { withAddRow } from "@/utils/format-label.js";
import { isRemoteFragment } from "@/utils/remote.js";
import UiEntryList from "@/components/ui/UiEntryList.vue";
import UiEntryCard from "@/components/ui/UiEntryCard.vue";
import UiAddRow from "@/components/ui/UiAddRow.vue";
import UiSwitch from "@/components/ui/UiSwitch.vue";
import UiButton from "@/components/ui/UiButton.vue";
import UiIcon from "@/components/ui/UiIcon.vue";
import UiField from "@/components/ui/UiField.vue";
import UiToggleRow from "@/components/ui/UiToggleRow.vue";
import NativeExtensionsPanel from "@/components/subgraft/NativeExtensionsPanel.vue";

const store = useSubGraft();
const { t } = useI18n();
const client = computed(() => store.state.project.client);
const c = computed(() => store.cfg.value);
const isObj = computed(() => isObjectConfig(client.value));
const isSb = computed(() => isSingboxClient(client.value));

const isRemote = (item) => isRemoteFragment(item, "rules");
const hasRemoteFragments = computed(() =>
  (c.value.nativeExtensionEntries?.rules || []).some(isRemote),
);

const listZone = computed(() => (isObj.value ? "ruleSources" : "online-rules"));

function buildPreview(urlText, enabled) {
  const disabledText = t("已停用", "Disabled");
  if (!enabled) {
    return urlText ? `${urlText} · ${disabledText}` : disabledText;
  }
  return urlText || t("点击展开填写规则集 URL", "Expand to enter ruleset URL");
}

const normalizedItems = computed(() => {
  if (isObj.value) {
    const rawList = Array.isArray(c.value.ruleSources)
      ? c.value.ruleSources
      : configuredRuleSources(c.value);
    return rawList.map((raw, idx) => {
      const id = String(raw.id || raw.tag || raw.url || "");
      const item = { ...raw, id };
      const enabled = isEntryEnabled(c.value, "ruleSources", item, idx);
      const urlText = String(item.url || "").trim();
      const ext = String(item.ext || "").trim().toLowerCase();
      return {
        itemId: id,
        data: item,
        enabled,
        rawUrl: urlText,
        displayName:
          String(item.tag || item.name || "").trim() ||
          t("新在线规则集", "New Online Ruleset"),
        typeBadge: item.format || ext || (client.value === "clash" ? "http" : "remote"),
        preview: buildPreview(urlText, enabled),
        targetBadge:
          client.value === "clash"
            ? item.behavior || inferBehavior(item.path || "")
            : item.downloadDetour || "",
      };
    });
  }

  const list = [];
  for (const [ruleIdx, rule] of (c.value.rules || []).entries()) {
    if (rule.type !== "ruleset") continue;
    const ruleEnabled = isEntryEnabled(c.value, "rules", rule, ruleIdx);
    const srcs = rule.sources || [];
    for (const [sourceIdx, source] of srcs.entries()) {
      const enabled = ruleEnabled && source?.enabled !== false;
      const cardId = `${rule.id}:${sourceIdx}`;
      const urlText = String(source.url || "").trim();
      const ext = String(source.ext || "").trim().toLowerCase();
      list.push({
        itemId: cardId,
        data: { cardId, rule, ruleIdx, source, sourceIdx, singleSource: srcs.length <= 1 },
        enabled,
        rawUrl: urlText,
        displayName:
          String(
            (CLIENTS[client.value]?.ruleSetNames ? source.tag : "") ||
              source.name ||
              rule.name ||
              source.tag ||
              "",
          ).trim() || t("新在线规则", "New Online Rule"),
        typeBadge:
          ext ||
          (client.value === "quantumultx"
            ? "filter_remote"
            : client.value === "loon"
              ? "Remote Rule"
              : "RULE-SET"),
        preview: buildPreview(urlText, enabled),
        targetBadge: rule.policy || "",
      });
    }
  }
  return list;
});

const addPos = computed(() =>
  store.addPosition(listZone.value, normalizedItems.value.length, 0),
);

const entries = computed(() =>
  withAddRow(normalizedItems.value, addPos.value, (row) => row.itemId),
);

const clashBehaviorOptions = computed(() => [
  ["", t("自动推断", "Auto")],
  ["domain", "domain"],
  ["ipcidr", "ipcidr"],
  ["classical", "classical"],
]);

const clashFormatOptions = computed(() => [
  ["", t("自动推断", "Auto")],
  ["mrs", "mrs"],
  ["yaml", "yaml"],
  ["text", "text"],
]);

const singboxFormatOptions = computed(() => [
  ["", t("自动推断", "Auto")],
  ["binary", "binary"],
  ["source", "source"],
]);

const clashProxyOptions = computed(() => [
  "DIRECT",
  ...store.policies({ excludeReject: true }).filter((p) => p !== "DIRECT"),
]);

const singboxOutboundOptions = computed(() =>
  store.policies({ excludeReject: true }),
);

const policyOptions = computed(() => store.policies());

const triStateOptions = computed(() => [
  ["", t("默认", "Default")],
  ["true", t("开启", "On")],
  ["false", t("关闭", "Off")],
]);

function addItem() {
  if (isObj.value) store.addRuleSource(addPos.value);
  else store.addOnlineRule(addPos.value);
}

function toggleItem(row, checked) {
  if (isObj.value) {
    store.toggleRuleSource(row.data.id, checked);
    return;
  }
  const { rule, ruleIdx, source, singleSource } = row.data;
  const next = Boolean(checked);
  if (singleSource) {
    if (next && source.enabled === false) delete source.enabled;
    store.toggleItemEnabled("rules", rule, ruleIdx, next);
    return;
  }
  if (next) {
    delete source.enabled;
    if (!isEntryEnabled(c.value, "rules", rule, ruleIdx)) {
      store.toggleItemEnabled("rules", rule, ruleIdx, true);
      return;
    }
  } else {
    source.enabled = false;
  }
  store.save({ markCustom: true });
}

function deleteItem(row, idx) {
  if (isObj.value) store.deleteRuleSource(row.data.id);
  else store.deleteOnlineRuleSource(row.data.rule.id, row.data.sourceIdx, idx);
}

function updateIosSourceUrl(item, rawUrl) {
  const url = String(rawUrl || "").trim();
  item.source.url = url;
  item.source.ext = extractUrlExtension(url);
  try {
    const pathname = new URL(url).pathname.replace(/^\/+/, "");
    if (pathname) item.source.path = pathname;
  } catch {
    if (url) item.source.path = url;
  }
  store.saveTyping(`online-rule-url:${item.cardId}`, { markCustom: true });
}

function updateIosSourceTag(item, rawTag) {
  const tag = String(rawTag || "").trim();
  if (CLIENTS[client.value]?.ruleSetNames) {
    item.source.tag = tag;
    item.source.name = tag;
    if (item.singleSource) item.rule.name = tag;
  } else {
    item.rule.name = tag;
    item.source.name = tag;
  }
  store.saveTyping(`online-rule-tag:${item.cardId}`, { markCustom: true });
}

function updateIosSourceField(item, field, value, { typing = false } = {}) {
  const clean = typeof value === "string" ? value.trim() : value;
  if (clean === "" || clean === undefined || clean === null) {
    delete item.source[field];
  } else {
    item.source[field] = clean;
  }
  if (typing) {
    store.saveTyping(`online-rule-${field}:${item.cardId}`, { markCustom: true });
  } else {
    store.save({ markCustom: true });
  }
}

function updateIosOptParser(item, value) {
  if (value === "true") item.source.optParser = true;
  else if (value === "false") item.source.optParser = false;
  else delete item.source.optParser;
  store.save({ markCustom: true });
}

function updateIosSourceMeta(item, value) {
  const parts = String(value || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (parts.length) item.source.sourceMeta = parts;
  else delete item.source.sourceMeta;
  store.saveTyping(`online-rule-meta:${item.cardId}`, { markCustom: true });
}

function updateIosRulePolicy(item, policy) {
  item.rule.policy = policy;
  store.save({ markCustom: true });
}

function updateIosRuleNoResolve(item, checked) {
  if (checked) item.rule.noResolve = true;
  else delete item.rule.noResolve;
  store.save({ markCustom: true });
}
</script>

<template>
  <div class="space-y-3">
    <section class="flex flex-col gap-2">
      <UiEntryList
        :aria-label="isObj ? t('在线规则集列表', 'Online rulesets') : t('在线规则列表', 'Online rules')"
        class="flex flex-col gap-2"
      >
        <template v-for="entry in entries" :key="entry.key">
          <UiAddRow
            v-if="entry.isAdd"
            :sort-zone="listZone"
            :add-index="addPos"
            :aria-label="isObj ? t('在此添加在线规则集', 'Add online ruleset here') : t('在此添加在线规则', 'Add online rule here')"
            @add="addItem"
          />

          <UiEntryCard
            v-else
            :kind="listZone"
            :item-id="entry.item.itemId"
            :name="entry.item.displayName"
            :type-badge="entry.item.typeBadge"
            :preview="entry.item.preview"
            :target-badge="entry.item.targetBadge"
            :source-url="entry.item.rawUrl"
            :disabled="!entry.item.enabled"
            :sort-zone="listZone"
            :sort-index="entry.idx"
          >
            <template #controls>
              <UiSwitch
                :model-value="entry.item.enabled"
                :label="isObj ? t('启用规则集', 'Enable ruleset') : t('启用在线规则', 'Enable online rule')"
                @update:model-value="toggleItem(entry.item, $event)"
              />
              <UiButton
                variant="danger"
                size="xs"
                icon-only
                :title="t('删除', 'Delete')"
                :aria-label="isObj ? t('删除规则集', 'Delete ruleset') : t('删除在线规则', 'Delete online rule')"
                @click="deleteItem(entry.item, entry.idx)"
              >
                <UiIcon name="trash" :size="14" />
              </UiButton>
            </template>

            <!-- Clash / sing-box / sing-box-lx -->
            <div v-if="isObj" class="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <UiField
                :label="t('规则集名称 · tag', 'Ruleset Tag')"
                :model-value="entry.item.data.tag || ''"
                :placeholder="t('例如：Custom-Rules', 'e.g. Custom-Rules')"
                @update:model-value="
                  store.updateRuleSource(
                    entry.item.data.id,
                    { tag: $event },
                    { typingGroup: `rs-tag:${entry.item.data.id}` },
                  )
                "
                @commit="store.endEditGroup()"
              />
              <UiField
                v-if="client === 'clash'"
                :label="t('缓存路径 · path', 'Cache Path')"
                :model-value="entry.item.data.cachePath || ''"
                :placeholder="`./rules/${entry.item.data.tag || fileTag(entry.item.data)}.${entry.item.data.ext || 'list'}`"
                @update:model-value="
                  store.updateRuleSource(
                    entry.item.data.id,
                    { cachePath: $event },
                    { typingGroup: `rs-path:${entry.item.data.id}` },
                  )
                "
                @commit="store.endEditGroup()"
              />
              <UiField
                v-else-if="isSb"
                :label="t('文件格式 · format', 'Format')"
                :model-value="entry.item.data.format || ''"
                :options="singboxFormatOptions"
                compact
                @update:model-value="
                  store.updateRuleSource(entry.item.data.id, { format: $event })
                "
              />
              <UiField
                :label="t('规则集地址 · url', 'Ruleset URL')"
                :model-value="entry.item.data.url || ''"
                wide
                :placeholder="
                  client === 'clash'
                    ? 'https://example.com/rules.mrs'
                    : 'https://example.com/rules.srs'
                "
                @update:model-value="
                  store.updateRuleSource(
                    entry.item.data.id,
                    { url: $event },
                    { typingGroup: `rs-url:${entry.item.data.id}` },
                  )
                "
                @commit="store.endEditGroup()"
              />

              <!-- Clash rule-provider options -->
              <template v-if="client === 'clash'">
                <UiField
                  :label="t('规则类型 · behavior', 'Behavior')"
                  :model-value="entry.item.data.behavior || ''"
                  :options="clashBehaviorOptions"
                  compact
                  @update:model-value="
                    store.updateRuleSource(entry.item.data.id, { behavior: $event })
                  "
                />
                <UiField
                  :label="t('文件格式 · format', 'Format')"
                  :model-value="entry.item.data.format || ''"
                  :options="clashFormatOptions"
                  compact
                  @update:model-value="
                    store.updateRuleSource(entry.item.data.id, { format: $event })
                  "
                />
                <UiField
                  :label="t('更新间隔（秒）· interval', 'Update Interval (s)')"
                  :model-value="entry.item.data.interval ?? ''"
                  type="number"
                  placeholder="86400"
                  @update:model-value="
                    store.updateRuleSource(
                      entry.item.data.id,
                      { interval: $event },
                      { typingGroup: `rs-int:${entry.item.data.id}` },
                    )
                  "
                  @commit="store.endEditGroup()"
                />
                <UiField
                  :label="t('拉取代理 · proxy', 'Fetch Proxy')"
                  :model-value="entry.item.data.proxy || ''"
                  :options="clashProxyOptions"
                  dropdown
                  clearable
                  :placeholder="t('默认直连', 'Direct by default')"
                  @update:model-value="
                    store.updateRuleSource(entry.item.data.id, { proxy: $event })
                  "
                />
              </template>

              <!-- sing-box / sing-box-lx route.rule_set options -->
              <template v-else-if="isSb">
                <UiField
                  :label="t('更新间隔 · update_interval', 'Update Interval')"
                  :model-value="entry.item.data.updateInterval || ''"
                  placeholder="1d"
                  @update:model-value="
                    store.updateRuleSource(
                      entry.item.data.id,
                      { updateInterval: $event },
                      { typingGroup: `rs-upd:${entry.item.data.id}` },
                    )
                  "
                  @commit="store.endEditGroup()"
                />
                <UiField
                  :label="t('下载出站 · http_client.detour', 'Download Detour')"
                  :model-value="entry.item.data.downloadDetour || ''"
                  :options="singboxOutboundOptions"
                  dropdown
                  clearable
                  :placeholder="t('跟随全局规则下载策略', 'Follow global download policy')"
                  @update:model-value="
                    store.updateRuleSource(entry.item.data.id, { downloadDetour: $event })
                  "
                />
              </template>
            </div>

            <!-- Loon / Quantumult X / Shadowrocket -->
            <div v-else class="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <UiField
                :label="
                  CLIENTS[client]?.ruleSetNames
                    ? t('规则标签 · tag', 'Rule Tag')
                    : t('规则名称', 'Rule Name')
                "
                :model-value="
                  CLIENTS[client]?.ruleSetNames
                    ? entry.item.data.source.tag || entry.item.data.source.name || ''
                    : entry.item.data.rule.name || ''
                "
                :placeholder="t('例如：自定义分流', 'e.g. Custom Rule')"
                @update:model-value="updateIosSourceTag(entry.item.data, $event)"
                @commit="store.endEditGroup()"
              />
              <UiField
                :label="
                  client === 'quantumultx'
                    ? t('命中策略 · force-policy', 'Force Policy')
                    : t('命中策略 · policy', 'Policy')
                "
                :model-value="entry.item.data.rule.policy || ''"
                :options="policyOptions"
                dropdown
                @update:model-value="updateIosRulePolicy(entry.item.data, $event)"
              />
              <UiField
                :label="t('规则集地址 · url', 'Ruleset URL')"
                :model-value="entry.item.data.source.url || ''"
                wide
                placeholder="https://example.com/rules.list"
                @update:model-value="updateIosSourceUrl(entry.item.data, $event)"
                @commit="store.endEditGroup()"
              />

              <!-- Loon [Remote Rule] options -->
              <template v-if="client === 'loon'">
                <UiField
                  :label="t('更新间隔（秒）· update-interval', 'Update Interval (s)')"
                  :model-value="entry.item.data.source.updateInterval ?? ''"
                  type="number"
                  placeholder="86400"
                  @update:model-value="
                    updateIosSourceField(entry.item.data, 'updateInterval', $event, { typing: true })
                  "
                  @commit="store.endEditGroup()"
                />
                <UiField
                  :label="t('图标地址 · img-url', 'Icon URL')"
                  :model-value="entry.item.data.source.imgUrl || ''"
                  :placeholder="t('https://...（可选）', 'https://... (optional)')"
                  @update:model-value="
                    updateIosSourceField(entry.item.data, 'imgUrl', $event, { typing: true })
                  "
                  @commit="store.endEditGroup()"
                />
                <UiField
                  :label="t('额外参数（每行 key=value）', 'Extra Parameters (key=value per line)')"
                  :model-value="(entry.item.data.source.sourceMeta || []).join('\n')"
                  area
                  auto-grow
                  mono
                  :rows="2"
                  wide
                  :placeholder="t('可选原生参数', 'Optional native parameters')"
                  @update:model-value="updateIosSourceMeta(entry.item.data, $event)"
                  @commit="store.endEditGroup()"
                />
              </template>

              <!-- Quantumult X [filter_remote] options -->
              <template v-else-if="client === 'quantumultx'">
                <UiField
                  :label="t('更新间隔（秒）· update-interval', 'Update Interval (s)')"
                  :model-value="entry.item.data.source.updateInterval ?? ''"
                  type="number"
                  placeholder="86400"
                  @update:model-value="
                    updateIosSourceField(entry.item.data, 'updateInterval', $event, { typing: true })
                  "
                  @commit="store.endEditGroup()"
                />
                <UiField
                  :label="t('资源解析器 · opt-parser', 'Resource Parser')"
                  :model-value="
                    entry.item.data.source.optParser === true
                      ? 'true'
                      : entry.item.data.source.optParser === false
                        ? 'false'
                        : ''
                  "
                  :options="triStateOptions"
                  compact
                  @update:model-value="updateIosOptParser(entry.item.data, $event)"
                />
                <UiField
                  :label="t('图标地址 · img-url', 'Icon URL')"
                  :model-value="entry.item.data.source.imgUrl || ''"
                  wide
                  :placeholder="t('https://...（可选）', 'https://... (optional)')"
                  @update:model-value="
                    updateIosSourceField(entry.item.data, 'imgUrl', $event, { typing: true })
                  "
                  @commit="store.endEditGroup()"
                />
                <UiField
                  :label="t('额外参数（每行 key=value）', 'Extra Parameters (key=value per line)')"
                  :model-value="(entry.item.data.source.sourceMeta || []).join('\n')"
                  area
                  auto-grow
                  mono
                  :rows="2"
                  wide
                  :placeholder="t('例如：update-interval=86400', 'Optional native parameters')"
                  @update:model-value="updateIosSourceMeta(entry.item.data, $event)"
                  @commit="store.endEditGroup()"
                />
              </template>

              <!-- Shadowrocket RULE-SET options -->
              <template v-else-if="client === 'shadowrocket'">
                <div class="sm:col-span-2">
                  <UiToggleRow
                    :label="t('跳过 DNS 解析 · no-resolve', 'Skip DNS Resolution (no-resolve)')"
                    :model-value="Boolean(entry.item.data.rule.noResolve)"
                    @update:model-value="updateIosRuleNoResolve(entry.item.data, $event)"
                  />
                </div>
              </template>
            </div>
          </UiEntryCard>
        </template>

        <div
          v-if="!normalizedItems.length && !hasRemoteFragments"
          key="empty"
          class="py-6 text-center text-sm text-muted"
        >
          {{
            isObj
              ? t(
                  '还没有在线规则集。点击上方「在此添加」填入任意自定义 URL，或点击右上角「从仓库添加」。',
                  'No online rulesets yet. Click "Add here" to enter any custom URL, or click "From Repo" above.',
                )
              : t(
                  '还没有在线规则。点击上方「在此添加」填入任意自定义 URL，或点击右上角「从仓库添加」。',
                  'No online rules yet. Click "Add here" to enter any custom URL, or click "From Repo" above.',
                )
          }}
        </div>
      </UiEntryList>
    </section>

    <NativeExtensionsPanel
      section-key="rules"
      :title="t('远程规则片段', 'Remote Rule Snippets')"
      :filter-fn="isRemote"
      sort-zone="extensions-remote:rules"
    />
  </div>
</template>
