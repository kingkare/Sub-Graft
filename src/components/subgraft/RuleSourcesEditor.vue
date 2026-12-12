<script setup>
import { computed } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import { CLIENTS, buildRuleSourceFromUrl, compatible, configuredRuleSources, fileTag } from "@/shared/model.js";
import { validateRuleSourceUrl } from "@/shared/compiler.js";
import UiButton from "@/components/ui/UiButton.vue";
import UiIcon from "@/components/ui/UiIcon.vue";
import UiTagListEditor from "@/components/ui/UiTagListEditor.vue";

const props = defineProps({
  rule: { type: Object, required: true },
});
const store = useSubGraft();
const { t, isEn, locale } = useI18n();
const client = computed(() => store.state.project.client);
const canRename = computed(() => CLIENTS[client.value].ruleSetNames);
const files = computed(() => props.rule.sources);
let textFiles = new Map();
const configured = computed(() => new Map(configuredRuleSources(store.cfg.value)
  .filter((file) => /^https?:\/\//i.test(file.url) && compatible(file, client.value))
  .map((file) => [file.url, file])));
const text = computed(() => files.value.map((file) =>
  canRename.value && file.tag ? `${file.url} ${file.tag}` : file.url,
).join("\n"));

const items = computed(() => {
  const occurrences = new Map();
  return files.value.map((file) => {
    const occurrence = occurrences.get(file.url) || 0;
    occurrences.set(file.url, occurrence + 1);
    return {
      key: `${file.url}:${occurrence}`,
      label: sourceLabel(file),
      title: file.path || file.url,
    };
  });
});

function sourceLabel(file) {
  return (canRename.value ? file.tag : "") || file.name || file.path || fileTag(file);
}

function filesByUrl(sources) {
  const byUrl = new Map();
  for (const file of sources) {
    if (!byUrl.has(file.url)) byUrl.set(file.url, []);
    byUrl.get(file.url).push(file);
  }
  return byUrl;
}

function rememberTextFiles() {
  textFiles = filesByUrl(files.value);
}

function parseText(value) {
  const byUrl = filesByUrl(files.value);
  const counts = new Map();
  const next = [];
  for (const [index, raw] of value.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line) continue;
    const [, url, rawTag] = line.match(/^(\S+)(?:\s+(.*))?$/s);
    const tag = rawTag?.trim() || "";
    const originals = textFiles.get(url) || [];
    const count = counts.get(url) || 0;
    if (count >= Math.max(originals.length, 1)) {
      throw Error(
        isEn.value
          ? `Duplicate ruleset URL on line ${index + 1}.`
          : `第 ${index + 1} 行的规则集地址重复。`,
      );
    }
    counts.set(url, count + 1);
    const current = byUrl.get(url);
    const match = current?.findIndex((file) =>
      canRename.value ? (file.tag || "") === tag : true,
    ) ?? -1;
    let file = match >= 0
      ? current.splice(match, 1)[0]
      : current?.shift() || originals[count] || configured.value.get(url);
    if (!file) {
      let normalizedUrl;
      try {
        normalizedUrl = validateRuleSourceUrl(url, locale.value);
      } catch (err) {
        throw Error(
          isEn.value
            ? `Line ${index + 1}: ${err.message}`
            : `第 ${index + 1} 行：${err.message}`,
        );
      }
      const built = buildRuleSourceFromUrl(
        normalizedUrl,
        client.value,
        canRename.value && tag ? { tag, name: tag } : {},
      );
      if (!compatible(built, client.value)) {
        throw Error(
          isEn.value
            ? `Line ${index + 1}: ${built.path || built.name} is not compatible with ${CLIENTS[client.value].name}.`
            : `第 ${index + 1} 行：${built.path || built.name} 不适用于 ${CLIENTS[client.value].name}。`,
        );
      }
      file = built;
    }
    if (!canRename.value && tag) {
      throw Error(
        isEn.value
          ? `Line ${index + 1} must contain only the ruleset URL.`
          : `第 ${index + 1} 行只填写规则集地址。`,
      );
    }
    if (!canRename.value) {
      next.push(file);
    } else if (!tag) {
      if (Object.hasOwn(file, "tag") && file.tag !== undefined) {
        const { tag: _removed, ...rest } = file;
        next.push(rest);
      } else {
        next.push(file);
      }
    } else if (tag !== (file.tag || "")) {
      next.push({ ...file, tag });
    } else {
      next.push(file);
    }
  }
  return next;
}

function editFiles(next) {
  if (next.length === files.value.length && next.every((file, index) => file === files.value[index])) return;
  props.rule.sources = next;
  store.ensureRuleSourcesInclude(next);
  store.saveTyping(`rule-sources:${props.rule.id}`, { markCustom: true });
}

function removeFile(index) {
  files.value.splice(index, 1);
  store.save({ markCustom: true });
}
</script>

<template>
  <UiTagListEditor
    :label="t('已选规则集', 'Selected Rulesets')"
    :items="items"
    :sort-zone="`rule-sources:${rule.id}`"
    :empty-label="t('尚未选择规则集。', 'No rulesets selected yet.')"
    :text="text"
    :text-hint="canRename ? t('每行一个规则集地址（支持自定义 URL），地址后可用空格分隔可选标签。', 'One ruleset URL per line (custom URLs supported), followed by a space and optional tag.') : t('每行一个规则集地址（支持自定义 URL）。', 'One ruleset URL per line (custom URLs supported).')"
    :parse-text="parseText"
    @text-open="rememberTextFiles"
    @edit="editFiles"
    @commit="store.endEditGroup()"
    @remove="removeFile"
  >
    <template #actions>
      <UiButton
        variant="soft-primary"
        size="xs"
        @click="store.openRulePicker(rule.id)"
      >
        <UiIcon name="plus" :size="13" />
        <span>{{ t("选择规则集", "Select Rulesets") }}</span>
      </UiButton>
    </template>
  </UiTagListEditor>
</template>
