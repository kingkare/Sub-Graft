export const MOBILE_CHROME_DEFAULTS = Object.freeze({
  topShowZone: 32,
  topHideOffset: 56,
  hideThreshold: 44,
  showThreshold: 22,
  minScrollableRange: 120,
  minDelta: 1,
  cooldownMs: 180,
  idleResetMs: 500,
  scrolledThreshold: 8,
  bottomBounceBuffer: 2,
});

export function createMobileChromeController(options = {}) {
  const cfg = { ...MOBILE_CHROME_DEFAULTS, ...options };

  let hidden = false;
  let scrolled = false;
  let lastY = 0;
  let lastRawY = 0;
  let accDelta = 0;
  let direction = 0;
  let lastToggleAt = -Infinity;
  let lastScrollAt = -Infinity;

  const snapshot = () => ({ hidden, scrolled });

  function reset() {
    hidden = false;
    scrolled = false;
    lastY = 0;
    lastRawY = 0;
    accDelta = 0;
    direction = 0;
    lastToggleAt = -Infinity;
    lastScrollAt = -Infinity;
    return snapshot();
  }

  function show(now = Date.now()) {
    hidden = false;
    accDelta = 0;
    direction = 0;
    lastToggleAt = now;
    return snapshot();
  }

  function syncMetrics({ scrollTop = 0, scrollHeight = 0, clientHeight = 0 } = {}) {
    const maxScroll = Math.max(0, scrollHeight - clientHeight);
    const clampedY = Math.max(0, Math.min(scrollTop, maxScroll));
    scrolled = clampedY > cfg.scrolledThreshold;
    lastY = clampedY;
    lastRawY = scrollTop;
    if (maxScroll < cfg.minScrollableRange || clampedY <= cfg.topShowZone) {
      hidden = false;
      accDelta = 0;
      direction = 0;
    }
    return snapshot();
  }

  function update({
    scrollTop = 0,
    scrollHeight = 0,
    clientHeight = 0,
    now = Date.now(),
    locked = false,
  } = {}) {
    const maxScroll = Math.max(0, scrollHeight - clientHeight);
    const clampedY = Math.max(0, Math.min(scrollTop, maxScroll));
    scrolled = clampedY > cfg.scrolledThreshold;

    if (maxScroll < cfg.minScrollableRange) {
      hidden = false;
      accDelta = 0;
      direction = 0;
      lastY = clampedY;
      lastRawY = scrollTop;
      lastScrollAt = now;
      return snapshot();
    }

    if (clampedY <= cfg.topShowZone) {
      if (hidden) {
        hidden = false;
        lastToggleAt = now;
      }
      accDelta = 0;
      direction = 0;
      lastY = clampedY;
      lastRawY = scrollTop;
      lastScrollAt = now;
      return snapshot();
    }

    if (locked) {
      accDelta = 0;
      direction = 0;
      lastY = clampedY;
      lastRawY = scrollTop;
      lastScrollAt = now;
      return snapshot();
    }

    const delta = clampedY - lastY;
    const wasBottomOverscroll = lastRawY > maxScroll;
    const nearBottomEdge = scrollTop >= maxScroll - cfg.bottomBounceBuffer;
    lastY = clampedY;
    lastRawY = scrollTop;

    if (Math.abs(delta) < cfg.minDelta) {
      return snapshot();
    }

    // Guard against iOS/Android bottom rubber-band bounce falsely revealing chrome
    if (delta < 0 && (wasBottomOverscroll || nearBottomEdge)) {
      accDelta = 0;
      direction = 0;
      lastScrollAt = now;
      return snapshot();
    }

    if (now - lastScrollAt > cfg.idleResetMs) {
      accDelta = 0;
      direction = 0;
    }
    lastScrollAt = now;

    const nextDir = delta > 0 ? 1 : -1;
    if (nextDir !== direction) {
      direction = nextDir;
      accDelta = Math.abs(delta);
    } else {
      accDelta += Math.abs(delta);
    }

    const inCooldown = now - lastToggleAt < cfg.cooldownMs;

    if (direction === 1 && !hidden) {
      const strongHide = accDelta >= cfg.hideThreshold * 2;
      if ((!inCooldown || strongHide) && clampedY >= cfg.topHideOffset && accDelta >= cfg.hideThreshold) {
        hidden = true;
        accDelta = 0;
        lastToggleAt = now;
      }
    } else if (direction === -1 && hidden) {
      const strongShow = accDelta >= cfg.showThreshold * 2;
      if ((!inCooldown || strongShow) && accDelta >= cfg.showThreshold) {
        hidden = false;
        accDelta = 0;
        lastToggleAt = now;
      }
    }

    return snapshot();
  }

  return {
    reset,
    show,
    syncMetrics,
    update,
    snapshot,
  };
}
