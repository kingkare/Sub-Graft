<script setup>
import { computed, nextTick, ref, useId, watch } from "vue";
import { useI18n } from "@/composables/use-i18n.js";
import { usePopover } from "@/composables/use-popover.js";
import UiIcon from "./UiIcon.vue";
import UiScrollbar from "./UiScrollbar.vue";

const props = defineProps({
  modelValue: { type: Array, default: () => [] },
  options: { type: Array, required: true }, // Array<string | [value, label]>
  placeholder: { type: String, default: "" },
  ariaLabel: { type: String, default: "" },
  clearable: { type: Boolean, default: true },
  disabled: { type: Boolean, default: false },
});

const emit = defineEmits(["update:modelValue"]);
const { t, isEn } = useI18n();
const resolvedPlaceholder = computed(() => props.placeholder || t("留空使用默认", "Leave blank for default"));

const listboxId = useId();
const optionId = (idx) => `${listboxId}-opt-${idx}`;
const activeIndex = ref(0);
const triggerRef = ref(null);
const clearBtnRef = ref(null);
const scrollRef = ref(null);

const normalized = computed(() =>
  props.options.map((item) =>
    Array.isArray(item)
      ? [String(item[0]), String(item[1])]
      : [String(item), String(item)],
  ),
);

const labelMap = computed(() => new Map(normalized.value));

const selectedValues = computed(() =>
  Array.isArray(props.modelValue)
    ? props.modelValue.map((v) => String(v)).filter((v) => v !== "")
    : [],
);

const selectedSet = computed(() => new Set(selectedValues.value));

const selectedItems = computed(() =>
  selectedValues.value.map((val) => ({
    val,
    label: labelMap.value.get(val) ?? val,
  })),
);

const visibleBadges = computed(() => selectedItems.value.slice(0, 4));
const overflowCount = computed(() => Math.max(0, selectedItems.value.length - 4));

const summaryLabel = computed(() =>
  selectedItems.value.length
    ? selectedItems.value.map((item) => item.label).join(isEn.value ? ", " : "、")
    : resolvedPlaceholder.value,
);

const showClear = computed(
  () => props.clearable && !props.disabled && selectedValues.value.length > 0,
);

const {
  open,
  visible,
  placement,
  menuRef,
  menuStyle,
  position: positionMenu,
  toggle: toggleMenu,
  close: closeMenu,
} = usePopover({
  anchorRef: triggerRef,
  ignoreRefs: [clearBtnRef],
  minWidth: 200,
  restoreFocusOnEscape: true,
  disabled: () => props.disabled,
  onBeforeOpen: () => {
    const firstSelected = normalized.value.findIndex(([v]) =>
      selectedSet.value.has(v),
    );
    activeIndex.value = firstSelected >= 0 ? firstSelected : 0;
  },
});

function toggleOption(val) {
  if (props.disabled) return;
  const nextSet = new Set(selectedValues.value);
  if (nextSet.has(val)) nextSet.delete(val);
  else nextSet.add(val);
  const orderedKnown = normalized.value
    .map(([v]) => v)
    .filter((v) => nextSet.has(v));
  const extras = selectedValues.value.filter(
    (v) => nextSet.has(v) && !orderedKnown.includes(v),
  );
  const next = [...orderedKnown, ...extras];
  emit("update:modelValue", next);
  void nextTick(positionMenu);
}

function clearAll() {
  if (props.disabled) return;
  if (open.value) closeMenu();
  emit("update:modelValue", []);
  triggerRef.value?.focus({ preventScroll: true });
}

function scrollActiveOptionIntoView() {
  void nextTick(() => {
    scrollRef.value?.children?.[activeIndex.value]?.scrollIntoView?.({
      block: "nearest",
    });
  });
}

watch(visible, (isVisible) => {
  if (isVisible) scrollActiveOptionIntoView();
});

function handleTriggerKeydown(event) {
  if (!open.value || !visible.value) {
    if (["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) {
      event.preventDefault();
      void toggleMenu();
    }
    return;
  }
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    const len = normalized.value.length;
    if (!len) return;
    activeIndex.value =
      (activeIndex.value + (event.key === "ArrowDown" ? 1 : len - 1)) % len;
    scrollActiveOptionIntoView();
    return;
  }
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    const opt = normalized.value[activeIndex.value];
    if (opt) toggleOption(opt[0]);
  }
}
</script>

<template>
  <div class="relative w-full min-w-0">
    <button
      ref="triggerRef"
      type="button"
      role="combobox"
      :aria-expanded="open && visible"
      :aria-controls="open ? listboxId : undefined"
      :aria-activedescendant="open && visible && normalized[activeIndex] ? optionId(activeIndex) : undefined"
      :aria-label="ariaLabel ? (isEn ? `${ariaLabel}: ${summaryLabel}` : `${ariaLabel}：${summaryLabel}`) : undefined"
      :title="selectedItems.length ? summaryLabel : undefined"
      :disabled="disabled"
      :class="[
        'flex min-h-9 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-line-control/75 bg-input py-1.5 text-left text-sm leading-snug text-ink-strong transition-colors duration-150 ease-subgraft hover:border-line-control hover:bg-hover/35 disabled:opacity-45',
        showClear ? 'pr-8 pl-2.5' : 'px-3',
        open && visible ? 'border-accent bg-input' : '',
      ]"
      @click="toggleMenu"
      @keydown="handleTriggerKeydown"
    >
      <span
        v-if="selectedItems.length"
        class="flex min-w-0 flex-1 flex-wrap items-center gap-1"
      >
        <span
          v-for="item in visibleBadges"
          :key="item.val"
          class="subgraft-badge max-w-full font-medium"
        >
          <span class="truncate">{{ item.label }}</span>
        </span>
        <span
          v-if="overflowCount > 0"
          class="subgraft-badge bg-hover font-medium text-muted"
        >
          +{{ overflowCount }}
        </span>
      </span>
      <span v-else class="min-w-0 flex-1 truncate text-muted">
        {{ resolvedPlaceholder }}
      </span>

      <UiIcon
        v-if="!showClear"
        name="chevron"
        :size="14"
        :class="[
          'flex-none text-muted transition-transform duration-200 ease-subgraft',
          open && visible ? 'rotate-180' : '',
        ]"
      />
    </button>

    <button
      v-if="showClear"
      ref="clearBtnRef"
      type="button"
      :aria-label="t('清除全部选择', 'Clear all selections')"
      :title="t('清除（不填写）', 'Clear (omit)')"
      class="absolute top-1/2 right-1.5 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-sm text-muted transition-colors duration-150 ease-subgraft hover:bg-hover hover:text-ink-strong"
      @click.stop="clearAll"
    >
      <UiIcon name="close" :size="13" />
    </button>

    <div
      v-if="open"
      ref="menuRef"
      popover="manual"
      :data-open="visible ? 'true' : 'false'"
      :data-placement="placement"
      :style="menuStyle"
      class="subgraft-popover flex flex-col overflow-hidden rounded-xl border border-line bg-popover text-ink shadow-popover"
    >
      <div
        :id="listboxId"
        ref="scrollRef"
        role="listbox"
        aria-multiselectable="true"
        class="min-h-0 flex-auto max-h-[calc(var(--subgraft-popover-max-h,360px)-2px)] overflow-y-auto overscroll-contain p-1.5"
      >
        <button
        v-for="([val, label], idx) in normalized"
        :id="optionId(idx)"
        :key="val"
        type="button"
        role="option"
        :aria-selected="selectedSet.has(val)"
        :class="[
          'subgraft-menu-item',
          idx === activeIndex ? 'bg-hover text-ink-strong' : '',
        ]"
        @click="toggleOption(val)"
        @mouseenter="activeIndex = idx"
      >
        <span class="min-w-0 flex-1 truncate">{{ label }}</span>
        <UiIcon v-if="selectedSet.has(val)" name="check" :size="14" class="shrink-0 text-accent" />
        </button>
      </div>
      <UiScrollbar :target="scrollRef" :inset="4" :watch-key="normalized.length" />
    </div>
  </div>
</template>
