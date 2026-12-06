import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { createMobileChromeController } from "../utils/mobile-chrome.js";

function resolveElement(raw) {
  if (!raw) return null;
  if (typeof Element !== "undefined" && raw instanceof Element) return raw;
  if (raw.$el && typeof Element !== "undefined" && raw.$el instanceof Element) {
    return raw.$el;
  }
  return null;
}

function isInteractionLocked() {
  if (typeof document === "undefined") return false;
  if (document.body?.classList?.contains("is-drag-grabbing")) return true;
  if (document.querySelector('.subgraft-popover[data-open="true"]')) {
    return true;
  }
  try {
    if (document.querySelector(".subgraft-popover:popover-open, [data-subgraft-popover]:popover-open")) {
      return true;
    }
  } catch {
    // Ignore environments without :popover-open selector support
  }
  if (document.querySelector("dialog[open]")) return true;
  return false;
}

export function useMobileChrome({
  scrollTarget,
  disabled = () => false,
  options = {},
} = {}) {
  const controller = createMobileChromeController(options);
  const hidden = ref(false);
  const scrolled = ref(false);
  const isMobile = ref(
    typeof matchMedia === "function" ? matchMedia("(width < 48rem)").matches : false,
  );

  let currentEl = null;
  let mediaQuery = null;
  let resizeObserver = null;
  let mutationObserver = null;
  let observedChildren = new Set();
  let rafId = 0;

  const isDisabled = () =>
    !isMobile.value || (typeof disabled === "function" ? Boolean(disabled()) : Boolean(disabled));

  function applySnapshot(next) {
    hidden.value = isDisabled() ? false : next.hidden;
    scrolled.value = isMobile.value ? next.scrolled : false;
  }

  function reset() {
    applySnapshot(controller.reset());
  }

  function show() {
    applySnapshot(controller.show(performance.now()));
  }

  function syncMetrics() {
    if (!currentEl || isDisabled()) {
      applySnapshot(controller.reset());
      return;
    }
    applySnapshot(
      controller.syncMetrics({
        scrollTop: currentEl.scrollTop,
        scrollHeight: currentEl.scrollHeight,
        clientHeight: currentEl.clientHeight,
      }),
    );
  }

  function scheduleSync() {
    if (rafId || !currentEl) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      syncMetrics();
    });
  }

  function onScroll() {
    if (!currentEl) return;
    if (isDisabled()) {
      applySnapshot(controller.reset());
      return;
    }
    applySnapshot(
      controller.update({
        scrollTop: currentEl.scrollTop,
        scrollHeight: currentEl.scrollHeight,
        clientHeight: currentEl.clientHeight,
        now: performance.now(),
        locked: isInteractionLocked(),
      }),
    );
  }

  function onMediaChange(event) {
    isMobile.value = event.matches;
    if (!isMobile.value) {
      applySnapshot(controller.reset());
    } else {
      syncMetrics();
    }
  }

  function onFocusIn(event) {
    if (!isMobile.value || !hidden.value) return;
    const target = event.target;
    if (
      target instanceof Element &&
      target.closest("[data-mobile-chrome]") &&
      target.matches(":focus-visible")
    ) {
      show();
    }
  }

  function syncObservedChildren() {
    if (!resizeObserver || !currentEl) return;
    const nextChildren = new Set(currentEl.children);
    for (const child of observedChildren) {
      if (!nextChildren.has(child)) resizeObserver.unobserve(child);
    }
    for (const child of nextChildren) {
      if (!observedChildren.has(child)) resizeObserver.observe(child);
    }
    observedChildren = nextChildren;
  }

  function detach() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
    if (mutationObserver) {
      mutationObserver.disconnect();
      mutationObserver = null;
    }
    observedChildren.clear();
    if (currentEl) {
      currentEl.removeEventListener("scroll", onScroll);
      currentEl = null;
    }
  }

  function attach(el) {
    detach();
    if (!el) return;
    currentEl = el;
    el.addEventListener("scroll", onScroll, { passive: true });
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(scheduleSync);
      resizeObserver.observe(el);
      syncObservedChildren();
    }
    if (typeof MutationObserver !== "undefined") {
      mutationObserver = new MutationObserver(() => {
        syncObservedChildren();
        scheduleSync();
      });
      mutationObserver.observe(el, { childList: true });
    }
    syncMetrics();
  }

  watch(
    () => resolveElement(typeof scrollTarget === "function" ? scrollTarget() : scrollTarget?.value),
    (el) => attach(el),
    { immediate: true, flush: "post" },
  );

  onMounted(() => {
    if (typeof matchMedia === "function") {
      mediaQuery = matchMedia("(width < 48rem)");
      isMobile.value = mediaQuery.matches;
      mediaQuery.addEventListener("change", onMediaChange);
    }
    window.addEventListener("focusin", onFocusIn, true);
    syncMetrics();
  });

  onBeforeUnmount(() => {
    detach();
    mediaQuery?.removeEventListener("change", onMediaChange);
    mediaQuery = null;
    window.removeEventListener("focusin", onFocusIn, true);
  });

  return {
    hidden,
    scrolled,
    isMobile,
    reset,
    show,
    syncMetrics,
  };
}
