import { computed, ref, watch } from "vue";
import { entryStateKey } from "../shared/model.js";
import { withAddRow } from "../utils/format-label.js";

function sameArray(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

export function useTextEntryList({
  store,
  kind,
  idPrefix,
  getValues,
  setValues,
  getPendingIndex,
  setPending,
  clearPending,
  resetSource,
  onReset,
}) {
  const draftValues = ref({});
  const savedRowIds = ref([]);
  const pendingRowId = ref(null);
  let nextLocalId = 0;
  let prevValues = [];

  function allocRowId() {
    return `${idPrefix}-${++nextLocalId}`;
  }

  const kindRef = computed(() => (typeof kind === "function" ? kind() : kind));
  const savedValues = computed(() => getValues());

  const pendingIndex = computed(() => {
    const raw = getPendingIndex();
    if (raw === null || raw === undefined) return null;
    return Math.max(0, Math.min(savedValues.value.length, raw));
  });

  watch(
    resetSource,
    (next, prev) => {
      draftValues.value = {};
      pendingRowId.value = null;
      onReset?.(next, prev);
      const current = savedValues.value;
      savedRowIds.value = current.map(() => allocRowId());
      prevValues = [...current];
    },
    { immediate: true, flush: "sync" },
  );

  watch(
    savedValues,
    (next) => {
      if (sameArray(next, prevValues) && savedRowIds.value.length === next.length) {
        return;
      }
      const oldIds = savedRowIds.value;
      const buckets = new Map();
      for (let i = 0; i < prevValues.length; i++) {
        const val = prevValues[i];
        const id = oldIds[i];
        if (!id) continue;
        let q = buckets.get(val);
        if (!q) {
          q = [];
          buckets.set(val, q);
        }
        q.push(id);
      }

      if (next.length === prevValues.length) {
        const clonedBuckets = new Map(
          [...buckets.entries()].map(([k, q]) => [k, [...q]]),
        );
        const reordered = [];
        let isPermutation = true;
        for (const val of next) {
          const q = clonedBuckets.get(val);
          if (q && q.length) {
            reordered.push(q.shift());
          } else {
            isPermutation = false;
            break;
          }
        }
        savedRowIds.value = isPermutation
          ? reordered
          : next.map((_, i) => oldIds[i] || allocRowId());
      } else {
        savedRowIds.value = next.map((val) => {
          const q = buckets.get(val);
          return q && q.length ? q.shift() : allocRowId();
        });
      }
      prevValues = [...next];
    },
    { flush: "sync" },
  );

  watch(
    pendingIndex,
    (idx) => {
      if (idx === null) {
        pendingRowId.value = null;
      } else if (!pendingRowId.value) {
        pendingRowId.value = allocRowId();
      }
    },
    { immediate: true, flush: "sync" },
  );

  const rows = computed(() => {
    const list = savedValues.value.map((value, rawIdx) => {
      const rowId = savedRowIds.value[rawIdx] || `saved-fallback:${rawIdx}`;
      return {
        value,
        rawIdx,
        isPending: false,
        rowId,
        key: rowId,
      };
    });
    if (pendingIndex.value !== null) {
      const rowId = pendingRowId.value || `pending-fallback:${pendingIndex.value}`;
      list.splice(pendingIndex.value, 0, {
        value: "",
        rawIdx: pendingIndex.value,
        isPending: true,
        rowId,
        key: rowId,
      });
    }
    return list;
  });

  const addPos = computed(() =>
    store.addPosition(kindRef.value, savedValues.value.length, 0),
  );
  const entries = computed(() =>
    withAddRow(rows.value, addPos.value, (row) => row.key),
  );

  function addPending() {
    if (pendingIndex.value !== null) {
      const existingId = pendingRowId.value || allocRowId();
      pendingRowId.value = existingId;
      return;
    }
    const pos = addPos.value;
    const rowId = allocRowId();
    pendingRowId.value = rowId;
    setPending(pos);
    store.checkpoint();
  }

  function commitRow(row, rawText) {
    const resolvedKind = kindRef.value;
    const value = String(rawText || "").trim();
    const values = [...savedValues.value];
    if (value) {
      const oldVal = row.isPending ? "" : values[row.rawIdx];
      if (row.isPending) {
        values.splice(row.rawIdx, 0, value);
        const nextIds = [...savedRowIds.value];
        nextIds.splice(row.rawIdx, 0, row.rowId);
        savedRowIds.value = nextIds;
        prevValues = [...values];
        pendingRowId.value = null;
        clearPending();
      } else {
        values[row.rawIdx] = value;
        prevValues = [...values];
      }
      if (oldVal && oldVal !== value) {
        const oldStateKey = entryStateKey(resolvedKind, oldVal, row.rawIdx);
        const nextStateKey = entryStateKey(resolvedKind, value, row.rawIdx);
        const map = store.cfg.value.entryEnabled;
        if (map && Object.hasOwn(map, oldStateKey)) {
          map[nextStateKey] = map[oldStateKey];
          if (!values.includes(oldVal)) {
            delete map[oldStateKey];
          }
        }
      }
      delete draftValues.value[row.rowId];
      setValues(values);
      store.save({ markCustom: true });
    } else if (!row.isPending) {
      delete draftValues.value[row.rowId];
    }
  }

  function deleteRow(row) {
    const resolvedKind = kindRef.value;
    delete draftValues.value[row.rowId];
    store.setExpanded(store.entryKey(resolvedKind, row.rowId), false);
    if (row.isPending) {
      pendingRowId.value = null;
      clearPending();
      store.checkpoint();
      return;
    }
    const values = [...savedValues.value];
    const [removedVal] = values.splice(row.rawIdx, 1);
    const nextIds = [...savedRowIds.value];
    nextIds.splice(row.rawIdx, 1);
    savedRowIds.value = nextIds;
    prevValues = [...values];

    if (
      removedVal !== undefined &&
      (!removedVal || !values.includes(removedVal))
    ) {
      const stateKey = entryStateKey(resolvedKind, removedVal, row.rawIdx);
      const map = store.cfg.value.entryEnabled;
      if (map && Object.hasOwn(map, stateKey)) {
        delete map[stateKey];
      }
    }

    if (pendingIndex.value !== null && pendingIndex.value > row.rawIdx) {
      setPending(pendingIndex.value - 1);
    }

    if (typeof store.shiftAddPositionAfterDelete === "function") {
      store.shiftAddPositionAfterDelete(resolvedKind, row.rawIdx);
    } else {
      const mapKey = store.state.project.client + ":" + resolvedKind;
      const stored = store.state.addRowPositions?.get(mapKey);
      if (stored !== undefined && stored > row.rawIdx) {
        store.setAddPosition(resolvedKind, stored - 1);
      }
    }

    setValues(values);
    store.save({ markCustom: true });
  }

  return {
    kind: kindRef,
    draftValues,
    savedValues,
    pendingIndex,
    rows,
    addPos,
    entries,
    addPending,
    commitRow,
    deleteRow,
  };
}
