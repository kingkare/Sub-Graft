import { nextTick, onBeforeUnmount, onMounted } from "vue";
import { prefersReducedMotion } from "../utils/scroll.js";

const SMOOTH_EASE = "cubic-bezier(0.2, 0.9, 0.2, 1)";
const SIBLING_DURATION = 200;
const SIBLING_TRANSITION = `transform ${SIBLING_DURATION}ms ${SMOOTH_EASE}`;
const TOUCH_HOLD_MS = 350;
const TOUCH_SLOP = 8;

/**
 * Shared flag so <UiEntryList> skips TransitionGroup FLIP moves while
 * drag-and-drop commits a reorder (siblings have already glided into place).
 */
export const dragSortState = {
  isCommitting: false,
};

function createFloatingCopy(card, rect) {
  const clone = card.cloneNode(true);
  const { backgroundColor, borderColor } = getComputedStyle(card);
  const srcFields = card.querySelectorAll("input, textarea, select");
  const dstFields = clone.querySelectorAll("input, textarea, select");
  srcFields.forEach((src, idx) => {
    const dst = dstFields[idx];
    if (!dst) return;
    if (
      src instanceof HTMLInputElement &&
      (src.type === "checkbox" || src.type === "radio")
    ) {
      dst.checked = src.checked;
    } else if ("value" in dst) {
      dst.value = src.value;
    }
  });
  clone.querySelectorAll("[id], [popover]").forEach((node) => {
    node.removeAttribute("id");
    if (node.hasAttribute("popover")) node.remove();
  });
  clone.removeAttribute("id");
  clone.removeAttribute("data-sort-zone");
  clone.removeAttribute("data-sort-index");
  clone.removeAttribute("data-sort-add");
  clone.removeAttribute("data-drag-grid");
  clone.removeAttribute("data-drag-grid-motion");
  clone.setAttribute("aria-hidden", "true");
  clone.inert = true;
  Object.assign(clone.style, {
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    backgroundColor,
    borderColor,
    transform: "translate3d(0, 0, 0)",
  });
  clone.classList.add("is-dragging-floating");
  const host = card.closest("dialog[open]") || document.body;
  host.appendChild(clone);
  return clone;
}

/**
 * Viewport-free pointer drag-and-drop reordering for Vue lists, grids, and tag lists
 * marked with `[data-sort-zone][data-sort-index]`.
 *
 * - Lifts a fixed floating copy above the list, inside the dialog when modal.
 * - Tracks the pointer 1:1 with zero damping or rubber-band clamping.
 * - Previews the new order in the list, commits on drop, and settles into the
 *   resting slot.
 */
export function useDragSort(onCommit) {
  let drag = null;
  let settling = null;
  let dragEndedAt = 0;
  let commitRafId = 0;
  let moveListenersBound = false;
  let gridAnimations = [];
  let gridMotionClipped = false;
  let unmounted = false;

  function cancelGridAnimations() {
    const pending = gridAnimations;
    gridAnimations = [];
    for (const animation of pending) animation.cancel();
  }

  function bindActivePointerListeners() {
    if (moveListenersBound) return;
    moveListenersBound = true;
    window.addEventListener("pointermove", handlePointerMove, {
      passive: false,
    });
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerCancel);
    window.addEventListener("touchmove", handleTouchMove, { passive: false });
    window.addEventListener("touchend", handleTouchEnd, { passive: false });
    window.addEventListener("touchcancel", handleTouchEnd);
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("blur", handleBlur);
    window.addEventListener("resize", refreshScrollBounds);
  }

  function unbindActivePointerListeners() {
    if (!moveListenersBound) return;
    moveListenersBound = false;
    window.removeEventListener("pointermove", handlePointerMove);
    window.removeEventListener("pointerup", handlePointerUp);
    window.removeEventListener("pointercancel", handlePointerCancel);
    window.removeEventListener("touchmove", handleTouchMove);
    window.removeEventListener("touchend", handleTouchEnd);
    window.removeEventListener("touchcancel", handleTouchEnd);
    window.removeEventListener("keydown", handleKeyDown, true);
    window.removeEventListener("blur", handleBlur);
    window.removeEventListener("resize", refreshScrollBounds);
  }

  function refreshScrollBounds() {
    if (drag?.active && drag.scrollEl) {
      drag.scrollBounds = drag.scrollEl.getBoundingClientRect();
    }
  }

  function zonePeers(zone) {
    return [
      ...document.querySelectorAll(
        `[data-sort-zone="${CSS.escape(zone)}"][data-sort-index]`,
      ),
    ].filter((peer) => !peer.closest("[inert], dialog:not([open])"));
  }

  function canStartDrag(target, card, touch) {
    const blocked = target.closest(
      'input, textarea, select, a, [contenteditable], [role="switch"], [data-no-drag], [popover]',
    );
    if (blocked && card.contains(blocked)) return false;

    const handle = card.querySelector("[data-drag-handle]");
    if (handle && !touch && !handle.contains(target)) return false;
    const interactive = target.closest('button, label, summary, [role="button"]');
    return !interactive || interactive === handle || interactive === card;
  }

  function listRestingTop(activeDrag, pos) {
    const { slots, fromPos, gap } = activeDrag;
    let top = slots[0].top;
    let idx = 0;
    for (let slot = 0; slot < pos; slot++) {
      if (idx === fromPos) idx++;
      top += slots[idx].height + gap;
      idx++;
    }
    return top;
  }

  function previewGridOrder(activeDrag, restore = false) {
    const { peers, card, fromPos, targetPos, gridOrders, fullGridTranslation } = activeDrag;
    const siblings = peers.filter((peer) => peer !== card);
    const animate = !prefersReducedMotion();
    const before = animate ? siblings.map((peer) => peer.getBoundingClientRect()) : [];
    const interruptedWrap = gridMotionClipped &&
      gridAnimations.some((animation) => animation.playState === "running");
    cancelGridAnimations();

    // Let the browser lay out the real widths and heights before measuring the move.
    const ordered = [...peers];
    if (!restore) {
      ordered.splice(fromPos, 1);
      ordered.splice(targetPos, 0, card);
    }
    ordered.forEach((peer, position) => {
      peer.style.order = restore ? gridOrders[position] : position;
    });
    if (!animate) return;

    const moves = siblings.map((peer, index) => {
      const previous = before[index];
      const next = peer.getBoundingClientRect();
      return {
        peer,
        dx: previous.left - next.left,
        dy: previous.top - next.top,
        resized: previous.width !== next.width || previous.height !== next.height,
      };
    });
    // Wrapping tag lists clip crossing or resizing moves. Subscription cards
    // glide the full distance, including across rows.
    const parallel = moves.every(({ dx }) => Math.abs(dx) < 0.5) ||
      moves.every(({ dy }) => Math.abs(dy) < 0.5);
    gridMotionClipped = !fullGridTranslation &&
      (interruptedWrap || !parallel || moves.some(({ resized }) => resized));
    const limit = (value) => Math.max(-12, Math.min(12, value));

    for (const { peer, dx, dy } of moves) {
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      const x = gridMotionClipped ? limit(dx) : dx;
      const y = gridMotionClipped ? limit(dy) : dy;
      const start = { transform: `translate3d(${x}px, ${y}px, 0)` };
      const end = { transform: "translate3d(0, 0, 0)" };
      if (gridMotionClipped) {
        start.clipPath = `inset(${Math.max(0, -y)}px ${Math.max(0, x)}px ${Math.max(0, y)}px ${Math.max(0, -x)}px)`;
        end.clipPath = "inset(0px)";
      }
      const animation = peer.animate([start, end], {
        duration: SIBLING_DURATION,
        easing: SMOOTH_EASE,
      });
      const cleanup = () => {
        const idx = gridAnimations.indexOf(animation);
        if (idx !== -1) gridAnimations.splice(idx, 1);
      };
      animation.onfinish = cleanup;
      animation.oncancel = cleanup;
      gridAnimations.push(animation);
    }
  }

  function previewReorder(activeDrag) {
    const { peers, slots, fromPos, targetPos, isGrid, gap } = activeDrag;
    if (isGrid) {
      previewGridOrder(activeDrag);
      return;
    }

    const transition = prefersReducedMotion() ? "none" : SIBLING_TRANSITION;
    const dragStride = slots[fromPos].height + gap;
    for (const [i, peer] of peers.entries()) {
      if (i === fromPos) continue;

      let dy = 0;
      if (targetPos > fromPos && i > fromPos && i <= targetPos) {
        dy = -dragStride;
      } else if (targetPos < fromPos && i >= targetPos && i < fromPos) {
        dy = dragStride;
      }
      peer.style.transition = transition;
      peer.style.transform = dy ? `translate3d(0, ${dy}px, 0)` : "";
    }
  }

  function evaluateListTarget(activeDrag, desiredTop) {
    const { slots, fromPos, gap } = activeDrag;
    const count = slots.length;
    let pos = activeDrag.targetPos;

    const siblingAt = (visualIdx) => {
      if (visualIdx < pos) {
        return visualIdx < fromPos ? slots[visualIdx] : slots[visualIdx + 1];
      }
      return visualIdx <= fromPos ? slots[visualIdx - 1] : slots[visualIdx];
    };

    let guard = 0;
    while (guard++ < count) {
      const restTop = listRestingTop(activeDrag, pos);
      if (pos > 0) {
        const prevSlot = siblingAt(pos - 1);
        const stride = prevSlot.height + gap;
        if (desiredTop < restTop - stride * 0.5) {
          pos--;
          continue;
        }
      }
      if (pos < count - 1) {
        const nextSlot = siblingAt(pos + 1);
        const stride = nextSlot.height + gap;
        if (desiredTop > restTop + stride * 0.5) {
          pos++;
          continue;
        }
      }
      break;
    }

    if (pos !== activeDrag.targetPos) {
      activeDrag.targetPos = pos;
      previewReorder(activeDrag);
    }
  }

  function evaluateGridTarget(activeDrag, pointerContentX, pointerContentY) {
    const { slots } = activeDrag;
    let nextPos = -1;

    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      if (
        pointerContentX >= s.left &&
        pointerContentX <= s.right &&
        pointerContentY >= s.top &&
        pointerContentY <= s.bottom
      ) {
        nextPos = i;
        break;
      }
    }

    if (nextPos < 0) {
      let bestDist = Infinity;
      for (let i = 0; i < slots.length; i++) {
        const s = slots[i];
        const cx = (s.left + s.right) / 2;
        const cy = (s.top + s.bottom) / 2;
        const dist = Math.hypot(pointerContentX - cx, pointerContentY - cy);
        if (dist < bestDist) {
          bestDist = dist;
          nextPos = i;
        }
      }
    }

    if (nextPos >= 0 && nextPos !== activeDrag.targetPos) {
      activeDrag.targetPos = nextPos;
      previewReorder(activeDrag);
    }
  }

  function updateDrag(activeDrag) {
    if (!activeDrag?.active || !activeDrag.floatingEl?.isConnected) return;

    const dx = activeDrag.lastX - activeDrag.originX;
    const dy = activeDrag.lastY - activeDrag.originY;

    // 1:1 direct cursor following — zero damping, zero clamping
    activeDrag.currentDx = dx;
    activeDrag.currentDy = dy;
    activeDrag.floatingEl.style.transform = `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0)`;

    const scrollTop = activeDrag.scrollEl
      ? activeDrag.scrollEl.scrollTop
      : window.scrollY;
    const scrollLeft = activeDrag.scrollEl
      ? activeDrag.scrollEl.scrollLeft
      : window.scrollX;

    const scrollDeltaY = scrollTop - activeDrag.startScrollTop;
    const scrollDeltaX = scrollLeft - activeDrag.startScrollLeft;

    if (activeDrag.isGrid) {
      const pointerContentX = dx + activeDrag.pointerStartContentX + scrollDeltaX;
      const pointerContentY = dy + activeDrag.pointerStartContentY + scrollDeltaY;
      evaluateGridTarget(activeDrag, pointerContentX, pointerContentY);
    } else {
      const startSlot = activeDrag.slots[activeDrag.fromPos];
      const desiredTop = startSlot.top + dy + scrollDeltaY;
      evaluateListTarget(activeDrag, desiredTop);
    }
  }

  function tick() {
    if (!drag?.active) return;
    const scrollArea = drag.scrollEl;
    const edge = 56;
    let speed = 0;

    if (scrollArea) {
      const bounds = drag.scrollBounds || scrollArea.getBoundingClientRect();
      const distBottom = bounds.bottom - drag.lastY;
      const distTop = drag.lastY - bounds.top;
      if (distBottom < edge && scrollArea.scrollTop + scrollArea.clientHeight < scrollArea.scrollHeight) {
        const ratio = Math.min(1, Math.max(0, 1 - Math.max(0, distBottom) / edge));
        speed = Math.pow(ratio, 1.4) * 14;
      } else if (distTop < edge && scrollArea.scrollTop > 0) {
        const ratio = Math.min(1, Math.max(0, 1 - Math.max(0, distTop) / edge));
        speed = -Math.pow(ratio, 1.4) * 14;
      }
      if (speed) {
        scrollArea.scrollBy(0, speed);
        updateDrag(drag);
      }
    }

    drag.rafId = requestAnimationFrame(tick);
  }

  function activateDrag(activeDrag) {
    const peers = zonePeers(activeDrag.zone);
    const fromPos = peers.indexOf(activeDrag.card);
    if (peers.length < 2 || fromPos < 0) {
      drag = null;
      return false;
    }

    let scrollEl = activeDrag.card.closest("[data-drag-scroll], #main-content");
    while (scrollEl && !["auto", "scroll"].includes(getComputedStyle(scrollEl).overflowY)) {
      scrollEl = scrollEl.parentElement?.closest("[data-drag-scroll], #main-content");
    }
    const startScrollTop = scrollEl ? scrollEl.scrollTop : window.scrollY;
    const startScrollLeft = scrollEl ? scrollEl.scrollLeft : window.scrollX;

    const slots = peers.map((peer) => {
      const r = peer.getBoundingClientRect();
      return {
        left: r.left + startScrollLeft,
        top: r.top + startScrollTop,
        right: r.right + startScrollLeft,
        bottom: r.bottom + startScrollTop,
        width: r.width,
        height: r.height,
        sortIndex: Number(peer.dataset.sortIndex),
      };
    });

    let gap = 8;
    if (slots.length >= 2 && !activeDrag.isGrid) {
      const measuredGap = slots[1].top - slots[0].bottom;
      if (Number.isFinite(measuredGap) && measuredGap >= 0 && measuredGap < 48) {
        gap = measuredGap;
      }
    }

    const fromSlotRect = slots[fromPos];
    const startRect = {
      left: fromSlotRect.left - startScrollLeft,
      top: fromSlotRect.top - startScrollTop,
      width: fromSlotRect.width,
      height: fromSlotRect.height,
    };
    const floatingEl = createFloatingCopy(activeDrag.card, startRect);

    activeDrag.active = true;
    activeDrag.peers = peers;
    activeDrag.slots = slots;
    activeDrag.gridOrders = activeDrag.isGrid ? peers.map((peer) => peer.style.order) : null;
    activeDrag.fromPos = fromPos;
    activeDrag.targetPos = fromPos;
    activeDrag.gap = gap;
    activeDrag.scrollEl = scrollEl;
    activeDrag.scrollBounds = scrollEl ? scrollEl.getBoundingClientRect() : null;
    activeDrag.startScrollTop = startScrollTop;
    activeDrag.startScrollLeft = startScrollLeft;
    activeDrag.startRect = startRect;
    activeDrag.floatingEl = floatingEl;
    activeDrag.pointerStartContentX = activeDrag.originX + startScrollLeft;
    activeDrag.pointerStartContentY = activeDrag.originY + startScrollTop;

    document.body.classList.add("is-drag-grabbing");
    activeDrag.card.classList.add("is-drag-source");

    if (!activeDrag.touch) {
      const captureHost = activeDrag.card.closest("dialog[open]") || document.getElementById("app");
      activeDrag.captureHost = captureHost;
      try {
        captureHost?.setPointerCapture(activeDrag.pointerId);
      } catch {
        // Synthetic events do not own an active pointer.
      }
    }

    activeDrag.rafId = requestAnimationFrame(tick);
    return true;
  }

  function handleDragStart(event) {
    if (
      event.target instanceof Element &&
      event.target.closest("[data-sort-zone]")
    ) {
      event.preventDefault();
    }
  }

  function handleClickCapture(event) {
    if (event.detail > 0 && Date.now() - dragEndedAt < 320) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }

  function handleContextMenu(event) {
    if (drag?.touch && drag.card.contains(event.target)) event.preventDefault();
  }

  function beginDrag(target, point, pointerId, touch = false) {
    if (drag) return;
    dragEndedAt = 0;
    if (settling) settling.flush();

    const card =
      target instanceof Element ? target.closest("[data-sort-zone][data-sort-index]") : null;
    if (!card || !canStartDrag(target, card, touch)) return;

    const zone = card.dataset.sortZone;
    const fromIndex = Number(card.dataset.sortIndex);
    if (!zone || !Number.isInteger(fromIndex)) return;
    if (zonePeers(zone).length < 2) return;

    cancelGridAnimations();
    drag = {
      zone,
      card,
      isGrid: card.dataset.dragGrid === "true",
      fullGridTranslation: card.dataset.dragGridMotion === "translate",
      pointerId,
      touch,
      holdTimer: 0,
      originX: point.clientX,
      originY: point.clientY,
      lastX: point.clientX,
      lastY: point.clientY,
      active: false,
      peers: [],
      slots: [],
      fromPos: -1,
      targetPos: -1,
      gap: 8,
      scrollEl: null,
      scrollBounds: null,
      startScrollTop: 0,
      startScrollLeft: 0,
      startRect: null,
      floatingEl: null,
      pointerStartContentX: 0,
      pointerStartContentY: 0,
      currentDx: 0,
      currentDy: 0,
      captureHost: null,
      rafId: 0,
    };
    bindActivePointerListeners();
    if (touch) {
      drag.holdTimer = setTimeout(() => {
        if (!activateDrag(drag)) unbindActivePointerListeners();
      }, TOUCH_HOLD_MS);
    }
  }

  function handlePointerDown(event) {
    if (event.button === 0 && event.pointerType !== "touch") beginDrag(event.target, event, event.pointerId);
  }

  function handleTouchStart(event) {
    if (event.touches.length !== 1) {
      if (drag?.touch) finishDrag(true);
      return;
    }
    const touch = event.changedTouches[0];
    beginDrag(touch.target, touch, touch.identifier, true);
  }

  function handleTouchMove(event) {
    if (!drag?.touch) return;
    const touch = Array.from(event.changedTouches).find(({ identifier }) => identifier === drag.pointerId);
    if (!touch) return;
    if (!drag.active) {
      if (Math.hypot(touch.clientX - drag.originX, touch.clientY - drag.originY) > TOUCH_SLOP) finishDrag(true);
      return;
    }
    if (!event.cancelable) {
      finishDrag(true);
      return;
    }
    event.preventDefault();
    drag.lastX = touch.clientX;
    drag.lastY = touch.clientY;
    updateDrag(drag);
  }

  function handleTouchEnd(event) {
    if (!drag?.touch || !Array.from(event.changedTouches).some(({ identifier }) => identifier === drag.pointerId)) return;
    if (drag.active && event.cancelable) event.preventDefault();
    finishDrag(event.type === "touchcancel");
  }

  function handlePointerMove(event) {
    if (!drag || drag.touch || event.pointerId !== drag.pointerId) return;
    const dx = event.clientX - drag.originX;
    const dy = event.clientY - drag.originY;

    if (!drag.active) {
      if (Math.hypot(dx, dy) < 4) return;
      if (!activateDrag(drag)) {
        unbindActivePointerListeners();
        return;
      }
    }

    event.preventDefault();
    drag.lastX = event.clientX;
    drag.lastY = event.clientY;
    updateDrag(drag);
  }

  function finishDrag(cancelled = false, immediate = false) {
    unbindActivePointerListeners();
    if (!drag) return;
    const activeDrag = drag;
    drag = null;
    clearTimeout(activeDrag.holdTimer);

    if (!activeDrag.active) return;
    activeDrag.active = false;
    cancelAnimationFrame(activeDrag.rafId);
    document.body.classList.remove("is-drag-grabbing");
    dragEndedAt = Date.now();

    if (activeDrag.captureHost?.hasPointerCapture?.(activeDrag.pointerId)) {
      try {
        activeDrag.captureHost.releasePointerCapture(activeDrag.pointerId);
      } catch {
        // Ignore
      }
    }

    const fromSlot = activeDrag.slots[activeDrag.fromPos];
    const targetSlot = activeDrag.slots[activeDrag.targetPos];
    const isAddRow = activeDrag.card.dataset.sortAdd === "true";
    const addPeerIdx = activeDrag.peers.findIndex(
      (el) => el.dataset.sortAdd === "true",
    );
    const hasAddRow = addPeerIdx >= 0;

    let changed = false;
    let commitFrom = fromSlot?.sortIndex;
    let commitTo = targetSlot?.sortIndex;
    let commitMeta = undefined;

    if (!cancelled && activeDrag.fromPos !== activeDrag.targetPos) {
      if (isAddRow) {
        changed = true;
        commitFrom = activeDrag.fromPos;
        commitTo = activeDrag.targetPos;
        commitMeta = { type: "add-row" };
      } else if (hasAddRow) {
        const nextPeers = [...activeDrag.peers];
        const [moved] = nextPeers.splice(activeDrag.fromPos, 1);
        nextPeers.splice(activeDrag.targetPos, 0, moved);
        const nextAddPos = nextPeers.findIndex(
          (el) => el.dataset.sortAdd === "true",
        );
        const nextItemIndex = nextPeers
          .slice(0, activeDrag.targetPos)
          .filter((el) => el.dataset.sortAdd !== "true").length;
        commitFrom = fromSlot.sortIndex;
        commitTo = nextItemIndex;
        commitMeta = {
          type: "item",
          ...(nextAddPos !== addPeerIdx ? { nextAddPos } : {}),
        };
        changed = commitFrom !== commitTo || nextAddPos !== addPeerIdx;
      } else if (
        Number.isInteger(fromSlot?.sortIndex) &&
        Number.isInteger(targetSlot?.sortIndex)
      ) {
        changed = true;
      }
    }

    const card = activeDrag.card;
    const floatingEl = activeDrag.floatingEl;
    const startRect = activeDrag.startRect;
    const dropDx = activeDrag.currentDx;
    const dropDy = activeDrag.currentDy;

    // A committed grid keeps gliding as Vue adopts the preview order.
    if (activeDrag.isGrid && (!changed || !onCommit)) {
      if (activeDrag.fullGridTranslation && !immediate) {
        previewGridOrder(activeDrag, true);
      } else {
        cancelGridAnimations();
      }
    }

    // Keep the source hidden briefly while the lifted copy settles.
    const shouldAnimate =
      !immediate &&
      !prefersReducedMotion() &&
      Boolean(floatingEl?.isConnected) &&
      Boolean(card?.isConnected);

    for (const [i, peer] of activeDrag.peers.entries()) {
      if (activeDrag.gridOrders) {
        peer.style.order = activeDrag.gridOrders[i];
      } else {
        peer.style.transform = "";
        peer.style.transition = "";
      }
      if (!shouldAnimate || peer !== card) {
        peer.classList.remove("is-drag-source");
      }
    }

    const releaseCommitFlag = () => {
      dragSortState.isCommitting = false;
      document.body.classList.remove("is-drag-committing");
    };

    if (changed && onCommit) {
      dragSortState.isCommitting = true;
      document.body.classList.add("is-drag-committing");
      let committed = false;
      try {
        onCommit(activeDrag.zone, commitFrom, commitTo, commitMeta);
        committed = true;
      } finally {
        if (!committed) {
          if (activeDrag.isGrid) cancelGridAnimations();
          floatingEl?.remove();
          card?.classList.remove("is-drag-source");
          releaseCommitFlag();
        }
      }
    }

    if (!shouldAnimate) {
      floatingEl?.remove();
      card?.classList.remove("is-drag-source");
      if (changed) void nextTick(releaseCommitFlag);
      return;
    }

    // Settle the floating copy cleanly onto the resting slot without container clipping
    let settleCancelled = false;
    let settleFinalized = false;
    let settleAnim = null;
    const done = () => {
      if (settleFinalized) return;
      settleFinalized = true;
      floatingEl.remove();
      card.classList.remove("is-drag-source");
      if (settling === settleHandle) settling = null;
    };
    const settleHandle = {
      flush: () => {
        settleCancelled = true;
        settleAnim?.cancel();
        done();
      },
    };
    settling = settleHandle;

    void nextTick(() => {
      if (changed && !unmounted) {
        cancelAnimationFrame(commitRafId);
        commitRafId = requestAnimationFrame(() => {
          commitRafId = 0;
          releaseCommitFlag();
        });
      } else if (changed) {
        releaseCommitFlag();
      }

      if (settleCancelled || !card.isConnected || !floatingEl.isConnected) {
        done();
        return;
      }

      const toRect = card.getBoundingClientRect();
      const targetDx = toRect.left - startRect.left;
      const targetDy = toRect.top - startRect.top;

      if (
        Math.abs(dropDx - targetDx) < 0.5 &&
        Math.abs(dropDy - targetDy) < 0.5
      ) {
        done();
        return;
      }

      const fromShadow = getComputedStyle(floatingEl).boxShadow;
      settleAnim = floatingEl.animate(
        [
          {
            transform: `translate3d(${dropDx.toFixed(2)}px, ${dropDy.toFixed(2)}px, 0)`,
            boxShadow: fromShadow,
          },
          {
            transform: `translate3d(${targetDx.toFixed(2)}px, ${targetDy.toFixed(2)}px, 0)`,
            boxShadow: "0 0 0 transparent",
          },
        ],
        { duration: 160, easing: SMOOTH_EASE },
      );

      settleAnim.finished.then(done, done);
    });
  }

  function handlePointerUp(event) {
    if (drag && !drag.touch && event.pointerId === drag.pointerId) finishDrag(false);
  }

  function handlePointerCancel(event) {
    if (
      drag &&
      !drag.touch &&
      (event.pointerId === undefined || event.pointerId === drag.pointerId)
    ) {
      finishDrag(true);
    }
  }

  function handleKeyDown(event) {
    if (event.key === "Escape" && drag?.active) {
      event.preventDefault();
      event.stopPropagation();
      finishDrag(true);
    }
  }

  function handleBlur() {
    if (drag) finishDrag(true);
  }

  onMounted(() => {
    window.addEventListener("dragstart", handleDragStart);
    window.addEventListener("click", handleClickCapture, true);
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("touchstart", handleTouchStart, { passive: true });
    window.addEventListener("contextmenu", handleContextMenu);
  });

  onBeforeUnmount(() => {
    unmounted = true;
    cancelAnimationFrame(commitRafId);
    cancelGridAnimations();
    commitRafId = 0;
    dragSortState.isCommitting = false;
    document.body.classList.remove("is-drag-committing");
    settling?.flush();
    finishDrag(true, true);
    window.removeEventListener("dragstart", handleDragStart);
    window.removeEventListener("click", handleClickCapture, true);
    window.removeEventListener("pointerdown", handlePointerDown);
    window.removeEventListener("touchstart", handleTouchStart);
    window.removeEventListener("contextmenu", handleContextMenu);
  });
}
