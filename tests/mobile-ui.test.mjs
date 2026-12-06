import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  createMobileChromeController,
  MOBILE_CHROME_DEFAULTS,
} from "../src/utils/mobile-chrome.js";

test("mobile chrome stays visible on short or non-scrollable pages", () => {
  const ctrl = createMobileChromeController();
  for (let y = 0; y <= 100; y += 20) {
    const state = ctrl.update({
      scrollTop: y,
      scrollHeight: 900,
      clientHeight: 800, // maxScroll = 100 < 120
      now: y * 10,
    });
    assert.equal(state.hidden, false);
  }
});

test("mobile chrome uses asymmetric hide/show thresholds and respects top hide offset", () => {
  const ctrl = createMobileChromeController();
  const h = 2000;
  const ch = 800;

  // Scrolling inside topHideOffset (56px) does not hide
  let s = ctrl.update({ scrollTop: 50, scrollHeight: h, clientHeight: ch, now: 100 });
  assert.equal(s.hidden, false);
  assert.equal(s.scrolled, true);

  // Past topHideOffset and accumulated >= 44px downward -> hides
  s = ctrl.update({ scrollTop: 76, scrollHeight: h, clientHeight: ch, now: 150 });
  assert.equal(s.hidden, true);

  // Small accidental upward wobble (< 22px) keeps chrome hidden
  s = ctrl.update({ scrollTop: 64, scrollHeight: h, clientHeight: ch, now: 400 });
  assert.equal(s.hidden, true);

  // Direction reversal back down resets upward accumulator
  s = ctrl.update({ scrollTop: 120, scrollHeight: h, clientHeight: ch, now: 450 });
  assert.equal(s.hidden, true);

  // Deliberate upward scroll (>= 22px) reveals chrome
  s = ctrl.update({ scrollTop: 95, scrollHeight: h, clientHeight: ch, now: 700 });
  assert.equal(s.hidden, false);
});

test("mobile chrome ignores iOS top and bottom rubber-band overscroll bounce", () => {
  const ctrl = createMobileChromeController();
  const h = 1400;
  const ch = 800; // maxScroll = 600

  // Top rubber-band pull negative then spring back to 0 -> must never hide
  ctrl.update({ scrollTop: -30, scrollHeight: h, clientHeight: ch, now: 100 });
  ctrl.update({ scrollTop: -12, scrollHeight: h, clientHeight: ch, now: 130 });
  let s = ctrl.update({ scrollTop: 0, scrollHeight: h, clientHeight: ch, now: 160 });
  assert.equal(s.hidden, false);

  // Scroll down past threshold to hide
  ctrl.update({ scrollTop: 80, scrollHeight: h, clientHeight: ch, now: 300 });
  s = ctrl.update({ scrollTop: 140, scrollHeight: h, clientHeight: ch, now: 350 });
  assert.equal(s.hidden, true);

  // Reach bottom and rubber-band overscroll past maxScroll (600 -> 640 -> 612 -> 600 -> 598)
  ctrl.update({ scrollTop: 600, scrollHeight: h, clientHeight: ch, now: 700 });
  ctrl.update({ scrollTop: 640, scrollHeight: h, clientHeight: ch, now: 730 });
  ctrl.update({ scrollTop: 612, scrollHeight: h, clientHeight: ch, now: 760 });
  s = ctrl.update({ scrollTop: 600, scrollHeight: h, clientHeight: ch, now: 790 });
  assert.equal(s.hidden, true);
  s = ctrl.update({ scrollTop: 598, scrollHeight: h, clientHeight: ch, now: 820 });
  assert.equal(s.hidden, true);

  // Deliberate upward scroll from bottom (598 -> 568) reveals chrome
  s = ctrl.update({ scrollTop: 568, scrollHeight: h, clientHeight: ch, now: 1050 });
  assert.equal(s.hidden, false);
});

test("mobile chrome enforces cooldown against jitter while allowing top-zone return and strong reversal", () => {
  const ctrl = createMobileChromeController();
  const h = 2000;
  const ch = 800;

  ctrl.update({ scrollTop: 50, scrollHeight: h, clientHeight: ch, now: 100 });
  let s = ctrl.update({ scrollTop: 120, scrollHeight: h, clientHeight: ch, now: 140 });
  assert.equal(s.hidden, true);

  // Moderate upward scroll inside 180ms cooldown does not immediately flap
  s = ctrl.update({ scrollTop: 95, scrollHeight: h, clientHeight: ch, now: 200 });
  assert.equal(s.hidden, true);

  // Strong deliberate upward swipe (>= 2x showThreshold) overrides cooldown immediately
  s = ctrl.update({ scrollTop: 65, scrollHeight: h, clientHeight: ch, now: 220 });
  assert.equal(s.hidden, false);

  // Hide again, then snap into topShowZone inside cooldown -> always reveals immediately
  ctrl.update({ scrollTop: 180, scrollHeight: h, clientHeight: ch, now: 500 });
  s = ctrl.update({ scrollTop: 240, scrollHeight: h, clientHeight: ch, now: 530 });
  assert.equal(s.hidden, true);
  s = ctrl.update({
    scrollTop: MOBILE_CHROME_DEFAULTS.topShowZone,
    scrollHeight: h,
    clientHeight: ch,
    now: 560,
  });
  assert.equal(s.hidden, false);
});

test("mobile chrome decays stale partial deltas after idle pause and respects interaction lock", () => {
  const ctrl = createMobileChromeController();
  const h = 2000;
  const ch = 800;

  // Partial 30px downward scroll from y=60, then long idle pause (> 500ms), then 25px -> resets accumulator
  ctrl.syncMetrics({ scrollTop: 60, scrollHeight: h, clientHeight: ch });
  let s = ctrl.update({ scrollTop: 90, scrollHeight: h, clientHeight: ch, now: 150 });
  assert.equal(s.hidden, false);
  s = ctrl.update({ scrollTop: 115, scrollHeight: h, clientHeight: ch, now: 900 });
  assert.equal(s.hidden, false);

  // Locked (e.g. open popover) prevents hiding even on large scroll and avoids jump on unlock
  s = ctrl.update({ scrollTop: 320, scrollHeight: h, clientHeight: ch, now: 1000, locked: true });
  assert.equal(s.hidden, false);
  s = ctrl.update({ scrollTop: 330, scrollHeight: h, clientHeight: ch, now: 1050, locked: false });
  assert.equal(s.hidden, false);

  // Dynamic content shrink below minScrollableRange restores hidden chrome
  ctrl.update({ scrollTop: 420, scrollHeight: h, clientHeight: ch, now: 1300 });
  assert.equal(ctrl.snapshot().hidden, true);
  s = ctrl.syncMetrics({ scrollTop: 40, scrollHeight: 860, clientHeight: ch });
  assert.equal(s.hidden, false);

  // Reset clears hidden and scrolled flags
  ctrl.update({ scrollTop: 200, scrollHeight: h, clientHeight: ch, now: 2000 });
  ctrl.update({ scrollTop: 300, scrollHeight: h, clientHeight: ch, now: 2050 });
  assert.equal(ctrl.snapshot().hidden, true);
  s = ctrl.reset();
  assert.deepEqual(s, { hidden: false, scrolled: false });
});

test("popover dropdown components avoid flex-1 collapse inside native [popover] and preserve safe-area edge-to-edge mobile layout", () => {
  for (const rel of [
    "../src/components/ui/UiSelect.vue",
    "../src/components/ui/UiMultiSelect.vue",
    "../src/components/ui/UiDropdown.vue",
  ]) {
    const sfc = readFileSync(new URL(rel, import.meta.url), "utf8");
    assert.match(sfc, /flex-auto\s+max-h-\[calc\(var\(--subgraft-popover-max-h,360px\)-2px\)\]/, rel);
    assert.doesNotMatch(sfc, /min-h-0 flex-1 overflow-y-auto/, rel);
  }

  const codeEditor = readFileSync(new URL("../src/components/subgraft/CodeEditor.vue", import.meta.url), "utf8");
  assert.match(codeEditor, /--subgraft-popover-max-h/);
  assert.match(codeEditor, /flex min-h-0 flex-auto max-h-\[calc\(var\(--subgraft-popover-max-h,220px\)-2px\)\]/);

  const motionCss = readFileSync(new URL("../src/styles/motion.css", import.meta.url), "utf8");
  assert.match(motionCss, /\.subgraft-popover\s*\{[^}]*padding:\s*0;[^}]*height:\s*auto;/s);

  const usePopover = readFileSync(new URL("../src/composables/use-popover.js", import.meta.url), "utf8");
  assert.match(usePopover, /--subgraft-popover-max-h/);
  assert.match(usePopover, /visualViewport/);

  const baseCss = readFileSync(new URL("../src/styles/base.css", import.meta.url), "utf8");
  assert.match(baseCss, /--subgraft-safe-top:\s*env\(safe-area-inset-top/);
  assert.match(baseCss, /--subgraft-safe-bottom:\s*env\(safe-area-inset-bottom/);
  assert.match(baseCss, /\.subgraft-shell\s*\{[^}]*padding:\s*0;/s);
  assert.match(baseCss, /data-mobile-chrome-hidden="true"/);

  const useMobileChrome = readFileSync(new URL("../src/composables/use-mobile-chrome.js", import.meta.url), "utf8");
  assert.match(useMobileChrome, /:focus-visible/);
  assert.doesNotMatch(useMobileChrome, /querySelector\("\[popover\]:popover-open"\)/);
});
