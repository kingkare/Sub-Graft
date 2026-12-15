<script setup>
import { computed, ref } from "vue";
import { useSlidingIndicator } from "@/composables/use-sliding-indicator.js";
import { plainLabel } from "@/utils/format-label.js";

const props = defineProps({
  modelValue: { type: [String, Number, Boolean], default: "" },
  options: { type: Array, required: true }, // Array<string | [value, label]>
  omitValue: { type: String, default: undefined },
  label: { type: String, default: "" },
  compact: { type: Boolean, default: false },
  disabled: { type: Boolean, default: false },
  disabledValues: { type: Array, default: () => [] },
});

const emit = defineEmits(["update:modelValue"]);

const groupRef = ref(null);
const optRefs = new Map();

function setOptRef(val, el) {
  if (el) optRefs.set(val, el);
  else optRefs.delete(val);
}

const normalized = computed(() =>
  props.options.map((item) =>
    Array.isArray(item)
      ? [item[0], String(item[1])]
      : [item, String(item)],
  ),
);

const effective = computed(() => {
  const v = props.modelValue;
  if (
    props.omitValue !== undefined &&
    (v === "" || v === undefined || v === null)
  ) {
    return props.omitValue;
  }
  return v ?? "";
});

const indicator = useSlidingIndicator(
  groupRef,
  () => optRefs.get(effective.value) || null,
  () => [effective.value, normalized.value.map(([v, t]) => `${v}:${t}`).join("|")],
);

const available = computed(() =>
  normalized.value.filter(([v]) => !props.disabledValues.includes(v)),
);

const focusableValue = computed(() =>
  available.value.find(([v]) => v === effective.value)?.[0] ?? available.value[0]?.[0],
);

function pick(val) {
  if (props.disabled || props.disabledValues.includes(val)) return;
  const stored =
    props.omitValue !== undefined && val === props.omitValue ? "" : val;
  emit("update:modelValue", stored);
}

function handleKeydown(event, value) {
  if (props.disabled) return;
  const len = available.value.length;
  const idx = available.value.findIndex(([v]) => v === value);
  if (idx < 0) return;
  let nextIdx = -1;
  if (event.key === "ArrowRight" || event.key === "ArrowDown") {
    nextIdx = (idx + 1) % len;
  } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
    nextIdx = (idx + len - 1) % len;
  } else if (event.key === "Home") {
    nextIdx = 0;
  } else if (event.key === "End") {
    nextIdx = len - 1;
  }
  if (nextIdx < 0) return;
  event.preventDefault();
  const [val] = available.value[nextIdx];
  pick(val);
  optRefs.get(val)?.focus({ preventScroll: true });
}
</script>

<template>
  <div
    ref="groupRef"
    role="radiogroup"
    :aria-label="label ? plainLabel(label) : undefined"
    :aria-disabled="disabled || undefined"
    :class="[
      'relative isolate inline-flex w-fit max-w-full flex-wrap items-center gap-0.5 rounded-[9px] bg-segment-track p-[3px]',
      disabled ? 'opacity-55' : '',
    ]"
  >
    <span
      aria-hidden="true"
      :style="indicator.style.value"
      :class="[
        'pointer-events-none absolute top-0 left-0 z-0 rounded-sm bg-segment-thumb shadow-segment-thumb',
        indicator.visible.value ? 'opacity-100' : 'opacity-0',
        indicator.animate.value
          ? 'transition-[transform,width,height,opacity] duration-200 ease-subgraft'
          : '',
      ]"
    />

    <button
      v-for="[val, text] in normalized"
      :key="val"
      :ref="(el) => setOptRef(val, el)"
      type="button"
      role="radio"
      :disabled="disabled || disabledValues.includes(val)"
      :aria-checked="effective === val"
      :tabindex="!disabled && val === focusableValue ? 0 : -1"
      :class="[
        'relative z-10 inline-flex items-center justify-center rounded-sm border-0 bg-transparent text-center leading-none whitespace-nowrap transition-colors duration-150 ease-subgraft',
        compact
          ? 'min-h-7 px-2.5 text-xs'
          : 'min-h-7 px-3 text-sm',
        disabledValues.includes(val) ? 'cursor-not-allowed opacity-55' : '',
        effective === val
          ? 'font-semibold text-segment-ink'
          : 'font-medium text-muted enabled:hover:text-ink-strong',
      ]"
      @click="pick(val)"
      @keydown="handleKeydown($event, val)"
    >
      {{ text }}
    </button>
  </div>
</template>
