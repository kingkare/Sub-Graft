<script setup>
import { computed, nextTick, ref, watch } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import { revealExpanded } from "@/utils/scroll.js";
import UiIcon from "./UiIcon.vue";

const props = defineProps({
  kind: { type: String, required: true },
  itemId: { type: [String, Number], required: true },
  name: { type: String, required: true },
  nameBadge: { type: String, default: "" },
  typeBadge: { type: String, default: "" },
  preview: { type: String, default: "" },
  targetBadge: { type: String, default: "" },
  sourceUrl: { type: String, default: "" },
  disabled: { type: Boolean, default: false },
  sortZone: { type: String, default: "" },
  sortIndex: { type: Number, default: undefined },
});

const store = useSubGraft();
const { t } = useI18n();
const cardRef = ref(null);
const stateKey = computed(() => store.entryKey(props.kind, props.itemId));
const open = computed(() => store.isExpanded(stateKey.value));
const sourceHref = computed(() => {
  const url = String(props.sourceUrl || "").trim();
  return /^https?:\/\//i.test(url) ? url : "";
});

const bodyRef = ref(null);
const renderBody = ref(open.value);
let userExpanding = false;

function toggle() {
  const nextOpen = !open.value;
  userExpanding = nextOpen;
  store.setExpanded(stateKey.value, nextOpen);
}

watch(open, async (expanded, _, onCleanup) => {
  const shouldReveal = expanded && userExpanding;
  userExpanding = false;
  if (expanded) renderBody.value = true;

  let cancelled = false;
  onCleanup(() => { cancelled = true; });
  await nextTick();
  if (cancelled) return;
  const transition = bodyRef.value?.getAnimations().find(
    (animation) => animation.transitionProperty === "grid-template-rows",
  );
  await transition?.finished.catch(() => {});
  if (cancelled) return;
  if (shouldReveal) revealExpanded(cardRef.value);
  if (!expanded) renderBody.value = false;
});
</script>

<template>
  <article
    ref="cardRef"
    data-entry-card=""
    :data-sort-zone="sortZone || undefined"
    :data-sort-index="sortIndex !== undefined ? sortIndex : undefined"
    class="relative overflow-hidden rounded-lg border border-line/70 bg-surface shadow-card transition-[border-color,box-shadow] duration-150 ease-subgraft hover:border-line-control/75"
  >
    <div class="relative flex min-h-10 items-center transition-colors duration-150 ease-subgraft hover:bg-hover/55">
      <button
        type="button"
        :data-drag-handle="sortZone ? '' : undefined"
        :aria-expanded="open"
        :class="[
          'flex min-h-10 min-w-0 flex-1 items-center gap-2 py-1.5 pl-2.5 text-left text-sm leading-5 select-none',
          sourceHref ? 'pr-1' : 'pr-2',
          sortZone ? 'cursor-grab touch-pan-y active:cursor-grabbing' : '',
        ]"
        @click="toggle"
      >
        <!-- Segment 1: Expand Chevron -->
        <span
          class="inline-flex min-h-6 w-4 flex-none items-center justify-center text-muted"
          aria-hidden="true"
        >
          <UiIcon
            name="arrow"
            :size="13"
            :class="[
              'transition-transform duration-200 ease-subgraft',
              open ? 'rotate-90' : '',
            ]"
          />
        </span>

        <!-- Segment 2: Name + Subtle Metadata + Summary -->
        <span class="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
          <span
            :class="[
              'min-w-0 shrink truncate text-sm leading-5 font-semibold text-ink-strong transition-opacity duration-150',
              disabled ? 'opacity-50' : '',
            ]"
          >
            {{ name }}
          </span>
          <span
            v-if="nameBadge"
            class="subgraft-badge"
          >
            {{ nameBadge }}
          </span>
          <span
            v-if="typeBadge"
            :class="[
              'hidden flex-none text-xs leading-5 font-normal text-muted/75 sm:inline',
              disabled ? 'opacity-50' : '',
            ]"
          >
            {{ typeBadge }}
          </span>
          <span
            v-if="typeBadge && preview"
            aria-hidden="true"
            class="hidden flex-none text-xs text-muted/45 sm:inline"
          >
            ·
          </span>
          <span
            v-if="preview"
            :class="[
              'min-w-0 flex-1 truncate text-xs leading-5 font-normal text-muted transition-opacity duration-150',
              disabled ? 'opacity-50' : '',
            ]"
          >
            {{ preview }}
          </span>
        </span>

        <!-- Target policy stays visible while the summary truncates. -->
        <span
          v-if="targetBadge && !sourceHref"
          :class="[
            'ml-1 inline-grid flex-none auto-rows-[1lh] place-items-center rounded-md bg-badge-bg px-2 py-0.5 text-center text-xs leading-snug font-medium whitespace-nowrap text-badge-ink transition-opacity duration-150',
            disabled ? 'opacity-50' : '',
          ]"
        >
          <span class="subgraft-badge-label">{{ targetBadge }}</span>
        </span>
      </button>

      <!-- Remote source link + trailing target badge (kept left of controls) -->
      <a
        v-if="sourceHref"
        :href="sourceHref"
        target="_blank"
        rel="noopener noreferrer"
        data-no-drag
        :title="sourceHref"
        :aria-label="t('打开源文件', 'Open source file')"
        :class="[
          'inline-flex flex-none items-center gap-0.5 rounded-md px-1.5 py-0.5 text-xs leading-snug font-medium whitespace-nowrap text-muted transition-[color,background-color,opacity] duration-150 ease-subgraft hover:bg-accent-soft hover:text-accent focus-visible:bg-accent-soft focus-visible:text-accent',
          targetBadge ? 'mr-1.5' : 'mr-2',
          disabled ? 'opacity-50 hover:opacity-100 focus-visible:opacity-100' : '',
        ]"
      >
        <span>{{ t("源文件", "Source") }}</span>
        <UiIcon name="external" :size="12" />
      </a>

      <span
        v-if="targetBadge && sourceHref"
        :class="[
          'mr-2 inline-grid flex-none cursor-pointer auto-rows-[1lh] place-items-center rounded-md bg-badge-bg px-2 py-0.5 text-center text-xs leading-snug font-medium whitespace-nowrap text-badge-ink select-none transition-opacity duration-150',
          disabled ? 'opacity-50' : '',
        ]"
        @click="toggle"
      >
        <span class="subgraft-badge-label">{{ targetBadge }}</span>
      </span>

      <!-- Segment 4: Controls (Switch + Delete) -->
      <div
        class="flex shrink-0 items-center gap-1 pr-1.5"
        data-no-drag
      >
        <slot name="controls" />
      </div>
    </div>

    <div ref="bodyRef" class="subgraft-collapse" :data-open="open ? 'true' : 'false'">
      <div class="subgraft-collapse-inner" :inert="!open">
        <div v-if="renderBody" class="space-y-2.5 border-t border-line-subtle bg-surface px-3.5 py-3 text-sm">
          <slot />
        </div>
      </div>
    </div>
  </article>
</template>
