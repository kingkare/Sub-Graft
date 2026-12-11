<script setup>
import { computed, nextTick, ref, useId, watch } from "vue";
import { CLIENTS } from "@/shared/model.js";
import { useI18n } from "@/composables/use-i18n.js";
import { usePopover } from "@/composables/use-popover.js";
import UiIcon from "./UiIcon.vue";
import UiScrollbar from "./UiScrollbar.vue";

const props = defineProps({
  modelValue: { type: [String, Number], default: "" },
  options: { type: Array, required: true }, // Array<string | [value, label]>
  omitValue: { type: String, default: undefined },
  ariaLabel: { type: String, default: "" },
  clientPicker: { type: Boolean, default: false },
  bare: { type: Boolean, default: false },
  disabled: { type: Boolean, default: false },
  clearable: { type: Boolean, default: false },
  placeholder: { type: String, default: "" },
  size: { type: String, default: "md" }, // sm | md
});

const emit = defineEmits(["update:modelValue", "change", "option-intent"]);
const { t, isEn } = useI18n();
const resolvedPlaceholder = computed(() => props.placeholder || t("请选择", "Select"));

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

const effective = computed(() => {
  const v = props.modelValue;
  if (
    !props.clearable &&
    props.omitValue !== undefined &&
    (v === "" || v === undefined || v === null)
  ) {
    return props.omitValue;
  }
  return String(v ?? "");
});

const hasValue = computed(() =>
  props.clearable ? String(props.modelValue ?? "") !== "" : effective.value !== "",
);

const showClear = computed(
  () => props.clearable && !props.disabled && hasValue.value,
);

const isPlaceholder = computed(() => props.clearable && !hasValue.value);

const currentLabel = computed(() => {
  if (props.clearable && !hasValue.value) {
    const emptyOpt = normalized.value.find(([v]) => v === "");
    return emptyOpt ? emptyOpt[1] : resolvedPlaceholder.value;
  }
  const found = normalized.value.find(([v]) => v === effective.value);
  return found ? found[1] : effective.value || resolvedPlaceholder.value;
});

const {
  open,
  visible,
  placement,
  menuRef,
  menuStyle,
  toggle: toggleMenu,
  close: closeMenu,
} = usePopover({
  anchorRef: triggerRef,
  ignoreRefs: [clearBtnRef],
  minWidth: 190,
  restoreFocusOnEscape: true,
  disabled: () => props.disabled,
  onBeforeOpen: () => {
    activeIndex.value = Math.max(
      0,
      normalized.value.findIndex(([v]) => v === effective.value),
    );
  },
});

function selectValue(val) {
  closeMenu();
  const stored =
    !props.clearable && props.omitValue !== undefined && val === props.omitValue
      ? ""
      : val;
  emit("update:modelValue", stored);
  emit("change", stored);
  triggerRef.value?.focus({ preventScroll: true });
}

function clearValue() {
  if (props.disabled) return;
  if (open.value) closeMenu();
  emit("update:modelValue", "");
  emit("change", "");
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

function handleKeydown(event) {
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
    const nextOpt = normalized.value[activeIndex.value];
    if (nextOpt) emit("option-intent", nextOpt[0]);
    scrollActiveOptionIntoView();
    return;
  }
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    const opt = normalized.value[activeIndex.value];
    if (opt) selectValue(opt[0]);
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
      :aria-label="ariaLabel ? (isEn ? `${ariaLabel}: ${currentLabel}` : `${ariaLabel}：${currentLabel}`) : undefined"
      :disabled="disabled"
      :class="[
        'flex w-full min-w-0 items-center justify-between gap-2 text-left whitespace-nowrap transition-colors duration-150 ease-subgraft disabled:opacity-45',
        bare
          ? [
              'rounded-lg border border-transparent bg-transparent font-bold tracking-tight text-black hover:bg-hover dark:text-white',
              showClear ? 'pr-8 pl-2.5' : 'px-2.5',
              size === 'sm' ? 'min-h-8 py-1.5 text-base' : 'subgraft-desktop-control text-lg',
              open && visible ? 'bg-hover' : '',
            ]
          : [
              'rounded-md border border-line-control/75 bg-input leading-snug text-ink-strong hover:border-line-control hover:bg-hover/35',
              size === 'sm'
                ? ['min-h-8 py-1 text-sm', showClear ? 'pr-8 pl-2.5' : 'px-2.5']
                : ['min-h-9 py-1.5 text-sm', showClear ? 'pr-8 pl-3' : 'px-3'],
              open && visible ? 'border-accent bg-input' : '',
            ],
      ]"
      @click="toggleMenu"
      @keydown="handleKeydown"
    >
      <span
        :class="[
          'min-w-0 flex-1 truncate',
          isPlaceholder ? 'font-normal text-muted' : '',
        ]"
      >
        {{ currentLabel }}
      </span>
      <UiIcon
        v-if="!showClear"
        :name="bare ? 'chevronsUpDown' : 'chevron'"
        :size="bare ? 15 : 14"
        :class="[
          'flex-none transition-transform duration-200 ease-subgraft',
          bare
            ? open && visible
              ? 'text-ink-strong'
              : 'text-muted'
            : ['text-muted', open && visible ? 'rotate-180' : ''],
        ]"
      />
    </button>

    <button
      v-if="showClear"
      ref="clearBtnRef"
      type="button"
      :aria-label="t('清除选择', 'Clear selection')"
      :title="t('清除（不填写）', 'Clear (omit)')"
      class="absolute top-1/2 right-1.5 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-sm text-muted transition-colors duration-150 ease-subgraft hover:bg-hover hover:text-ink-strong"
      @click.stop="clearValue"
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
        class="min-h-0 flex-auto max-h-[calc(var(--subgraft-popover-max-h,360px)-2px)] overflow-y-auto overscroll-contain p-1.5"
      >
        <button
        v-for="([val, label], idx) in normalized"
        :id="optionId(idx)"
        :key="val"
        type="button"
        role="option"
        :aria-selected="effective === val"
        :class="[
          'subgraft-menu-item',
          clientPicker ? 'min-h-9 text-sm' : '',
          idx === activeIndex ? 'bg-hover text-ink-strong' : '',
        ]"
        @click="selectValue(val)"
        @mouseenter="activeIndex = idx; emit('option-intent', val)"
        @pointerdown="emit('option-intent', val)"
      >
        <span class="flex min-w-0 flex-1 items-center gap-2">
          <span class="min-w-0 truncate leading-5">{{ label }}</span>
          <span
            v-if="clientPicker && CLIENTS[val]?.ext"
            class="subgraft-ext-tag normal-case"
          >
            .{{ CLIENTS[val].ext }}
          </span>
        </span>
        <UiIcon
          v-if="effective === val"
          name="check"
          :size="14"
          class="shrink-0 text-accent"
        />
        </button>
      </div>
      <UiScrollbar :target="scrollRef" :inset="4" :watch-key="normalized.length" />
    </div>
  </div>
</template>
