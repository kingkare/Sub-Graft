<script setup>
import { computed, ref, useId } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import {
  excludesSubscriptionNodes,
  isSingboxClient,
  lines,
  onlyManualNodes,
  usesRemoteSubscriptions,
  withoutRemoteNodes,
} from "@/shared/model.js";
import { isObjectConfig } from "@/shared/section-meta.js";
import UiButton from "@/components/ui/UiButton.vue";
import UiDropdown from "@/components/ui/UiDropdown.vue";
import UiIcon from "@/components/ui/UiIcon.vue";
import UiTagListEditor from "@/components/ui/UiTagListEditor.vue";

const props = defineProps({
  group: { type: Object, required: true },
  groupIndex: { type: Number, required: true },
  label: { type: String, default: "" },
});

const store = useSubGraft();
const { t, isEn } = useI18n();
const search = ref("");
const searchId = useId();

const client = computed(() => store.state.project.client);
const isSingbox = computed(() => isSingboxClient(client.value));
const groupKey = computed(() => String(props.group.id ?? props.groupIndex));
const sortZone = computed(() => `group-members:${groupKey.value}`);
const members = computed(() => props.group.members || []);
const memberItems = computed(() => {
  const seen = new Map();
  return members.value.map((name) => {
    const occ = seen.get(name) || 0;
    seen.set(name, occ + 1);
    const invalid = !validSet.value.has(name);
    return {
      label: name,
      key: `${name}:${occ}`,
      invalid,
      title: invalid ? t("未在当前策略组或节点中找到此名称", "Not found in current policy groups or nodes") : "",
    };
  });
});
const memberSet = computed(() => new Set(members.value));

const hasSingboxDirectGroup = computed(
  () =>
    isSingbox.value &&
    (store.cfg.value.groups || []).some(
      (g, idx) =>
        String(g.id ?? idx) !== groupKey.value &&
        (g.type === "direct" ||
          String(g.name || "").trim() === "DIRECT" ||
          String(g.name || "").trim() === "🟢 DIRECT"),
    ),
);

const builtinPolicies = computed(() => {
  if (isSingbox.value) {
    return hasSingboxDirectGroup.value ? [] : ["DIRECT"];
  }
  return !isObjectConfig(client.value) ? ["DIRECT", "REJECT", "PROXY"] : ["DIRECT", "REJECT"];
});

const otherGroups = computed(() =>
  (store.cfg.value.groups || [])
    .filter(
      (g, idx) =>
        String(g.id ?? idx) !== groupKey.value && String(g.name || "").trim(),
    )
    .map((g) => String(g.name).trim()),
);

const nodeNames = computed(() => {
  const seen = new Set();
  const out = [];
  const cfg = store.cfg.value;
  const available = excludesSubscriptionNodes(client.value, cfg)
    ? onlyManualNodes(cfg.nodes || [])
    : withoutRemoteNodes(
        cfg.nodes || [],
        usesRemoteSubscriptions(client.value, cfg)
          ? store.state.project.subscriptions.filter(({ url }) => url)
          : [],
      );
  for (const n of available) {
    const name = String(n?.name || n?.tag || "").trim();
    if (name && !seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
});

const validSet = computed(
  () =>
    new Set([
      ...builtinPolicies.value,
      ...(isSingbox.value ? ["DIRECT"] : []),
      ...otherGroups.value,
      ...nodeNames.value,
    ]),
);

const query = computed(() => search.value.trim().toLowerCase());

const filteredBuiltin = computed(() =>
  builtinPolicies.value.filter(
    (name) => !query.value || name.toLowerCase().includes(query.value),
  ),
);

const filteredGroups = computed(() =>
  otherGroups.value.filter(
    (name) => !query.value || name.toLowerCase().includes(query.value),
  ),
);

const filteredNodes = computed(() =>
  nodeNames.value
    .filter((name) => !query.value || name.toLowerCase().includes(query.value))
    .slice(0, 80),
);

const canAddCustomSearch = computed(() => {
  const raw = search.value.trim();
  return Boolean(raw) && !memberSet.value.has(raw) && !validSet.value.has(raw);
});

const emptyLabel = computed(() =>
  t(
    "暂无额外成员，可点击右侧「勾选成员」添加。",
    'No additional members yet. Click "Pick Members" to add.',
  ),
);

const placeholderText = computed(() =>
  isSingbox.value
    ? t(
        "每行一个成员（DIRECT、策略组或节点名称；sing-box 1.13+ 不支持 REJECT）",
        "One member per line (DIRECT, policy group, or node name; REJECT is not supported in sing-box 1.13+)",
      )
    : !isObjectConfig(client.value)
      ? t(
          "每行一个成员（DIRECT、REJECT、PROXY、策略组或节点名称）",
          "One member per line (DIRECT, REJECT, PROXY, policy group, or node name)",
        )
      : t(
          "每行一个成员（DIRECT、REJECT、策略组或节点名称）",
          "One member per line (DIRECT, REJECT, policy group, or node name)",
        ),
);

function toggleMember(name) {
  const next = [...members.value];
  const idx = next.indexOf(name);
  if (idx >= 0) next.splice(idx, 1);
  else next.push(name);
  props.group.members = next;
  store.save({ markCustom: true });
}

function addCustomMember() {
  const raw = search.value.trim();
  if (!raw || memberSet.value.has(raw)) return;
  props.group.members = [...members.value, raw];
  search.value = "";
  store.save({ markCustom: true });
}

function removeMember(index) {
  const next = [...members.value];
  next.splice(index, 1);
  props.group.members = next;
  store.save({ markCustom: true });
}

function editMembers(next) {
  if (next.length === members.value.length && next.every((name, i) => name === members.value[i])) return;
  props.group.members = next;
  store.saveTyping(`group-mem:${groupKey.value}`, { markCustom: true });
}
</script>

<template>
  <UiTagListEditor
    :label="label || t('额外成员', 'Additional Members')"
    :items="memberItems"
    :sort-zone="sortZone"
    :empty-label="emptyLabel"
    :text="members.join('\n')"
    :text-hint="placeholderText"
    :parse-text="lines"
    @edit="editMembers"
    @commit="store.endEditGroup()"
    @remove="removeMember"
  >
    <template #actions>

        <UiDropdown align="right" :min-width="270">
          <template #trigger="{ toggle, open }">
            <UiButton
              variant="soft-primary"
              size="xs"
              :aria-expanded="open"
              @click="toggle"
            >
              <UiIcon name="plus" :size="13" />
              <span>{{ t("勾选成员", "Pick Members") }}</span>
              <UiIcon
                name="chevron"
                :size="11"
                :class="[
                  'opacity-75 transition-transform duration-200 ease-subgraft',
                  open ? 'rotate-180' : '',
                ]"
              />
            </UiButton>
          </template>

          <template #menu>
            <div class="sticky -top-1.5 z-10 -mx-1.5 -mt-1.5 mb-1 border-b border-line-subtle bg-popover px-2 pt-2 pb-1.5">
              <input
                :id="searchId"
                :name="searchId"
                v-model="search"
                type="text"
                :placeholder="t('搜索策略组或节点…', 'Search groups or nodes...')"
                :aria-label="t('搜索成员', 'Search members')"
                class="subgraft-input min-h-8 text-xs"
                @keydown.enter.prevent="canAddCustomSearch && addCustomMember()"
              />
            </div>

            <div class="space-y-0.5">
              <!-- Built-in policies -->
              <template v-if="filteredBuiltin.length">
                <div class="subgraft-menu-heading">{{ t("内置策略", "Built-in Policies") }}</div>
                <button
                  v-for="name in filteredBuiltin"
                  :key="'bi:' + name"
                  type="button"
                  role="menuitemcheckbox"
                  :aria-checked="memberSet.has(name)"
                  class="subgraft-menu-item"
                  @click="toggleMember(name)"
                >
                  <span class="min-w-0 flex-1 truncate">{{ name }}</span>
                  <UiIcon v-if="memberSet.has(name)" name="check" :size="14" class="shrink-0 text-accent" />
                </button>
              </template>

              <!-- Other policy groups / outbounds -->
              <template v-if="filteredGroups.length">
                <div class="subgraft-menu-heading">
                  {{ isSingbox ? t("其他出站与策略组", "Other Outbounds & Groups") : t("其他策略组", "Other Policy Groups") }}
                </div>
                <button
                  v-for="name in filteredGroups"
                  :key="'grp:' + name"
                  type="button"
                  role="menuitemcheckbox"
                  :aria-checked="memberSet.has(name)"
                  class="subgraft-menu-item"
                  @click="toggleMember(name)"
                >
                  <span class="min-w-0 flex-1 truncate">{{ name }}</span>
                  <UiIcon v-if="memberSet.has(name)" name="check" :size="14" class="shrink-0 text-accent" />
                </button>
              </template>

              <!-- Individual nodes -->
              <template v-if="filteredNodes.length">
                <div class="subgraft-menu-heading">
                  {{ isEn ? `Available Nodes (${nodeNames.length})` : `可用节点（${nodeNames.length}）` }}
                </div>
                <button
                  v-for="name in filteredNodes"
                  :key="'nd:' + name"
                  type="button"
                  role="menuitemcheckbox"
                  :aria-checked="memberSet.has(name)"
                  class="subgraft-menu-item"
                  @click="toggleMember(name)"
                >
                  <span class="min-w-0 flex-1 truncate">{{ name }}</span>
                  <UiIcon v-if="memberSet.has(name)" name="check" :size="14" class="shrink-0 text-accent" />
                </button>
              </template>

              <!-- Quick add custom name -->
              <button
                v-if="canAddCustomSearch"
                type="button"
                class="subgraft-menu-item mt-1 justify-start text-accent"
                @click="addCustomMember"
              >
                <UiIcon name="plus" :size="14" />
                <span class="truncate">{{ isEn ? `Add custom "${search.trim()}"` : `添加自定义「${search.trim()}」` }}</span>
              </button>

              <p
                v-if="!filteredBuiltin.length && !filteredGroups.length && !filteredNodes.length && !canAddCustomSearch"
                class="px-2.5 py-3 text-center text-xs text-muted"
              >
                {{ t("没有匹配的策略组或节点", "No matching policy groups or nodes") }}
              </p>
            </div>
          </template>
        </UiDropdown>
    </template>
  </UiTagListEditor>
</template>
