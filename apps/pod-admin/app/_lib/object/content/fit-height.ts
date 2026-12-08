import { parseCellFrameMessage } from "@synap-core/types/cell-bridge";

/**
 * A frame that FITS: it takes its page's own height, capped. A record's card
 * (the `entity-card` slot, `CellByKey`) is a small thing: drawn in the page
 * frame's inline height (`min(80vh, 900px)`, at least 420 px) a 120 px company
 * card sat in a 626 px box (founder dogfood, 8 Dec 2026, company kind's Real
 * data). A page or a record's detail keeps the inline height.
 *
 * The frame is sandboxed with no same origin, so the host cannot read the
 * page's height: a small script in the frame measures it and posts it as the
 * frame protocol's own `synap:resize` (`parseCellFrameMessage`, the module
 * frame's message, the same bound). The host takes it only from its own
 * frame's window at the opaque origin, and caps it: a card taller than the
 * cap scrolls inside its frame.
 *
 * It does not widen the sandbox or the policy: one inline script, already
 * allowed, that reads its own document and posts a number to its parent.
 */

/** A fitting frame's height before its page says its own (and while it loads). */
export const FIT_FRAME_INITIAL_HEIGHT = 160;
/** The tallest a fitting frame grows. */
export const FIT_FRAME_MAX_HEIGHT = 480;

/** How a fitting frame starts and how tall it may grow. */
export interface FitSize {
  initial: number;
  max: number;
}

/** A record's card: a small thing (the sizes above). */
export const FIT_CARD: FitSize = {
  initial: FIT_FRAME_INITIAL_HEIGHT,
  max: FIT_FRAME_MAX_HEIGHT,
};

/**
 * A page a record opens on (its kind's attached page: a design with its
 * variants): it starts at the inline height's floor and grows to the whole
 * page, so nothing of the design is cut under a scroll of its own (founder
 * review e870b7f6: a design cut at ~735 px). A page taller than the cap
 * scrolls inside its frame.
 */
export const FIT_PAGE: FitSize = { initial: 420, max: 6000 };

/**
 * The in-frame half: measures the page (its root's box, or what its body
 * overflows to) on every change of size and posts it when it moved.
 */
export const FIT_HEIGHT_SCRIPT = `(function(){
  "use strict";
  var doc = document, last = 0;
  function measure() {
    var root = doc.documentElement, body = doc.body;
    var h = Math.max(root ? root.getBoundingClientRect().height : 0, body ? body.scrollHeight : 0);
    h = Math.ceil(h);
    if (h > 0 && Math.abs(h - last) > 1) {
      last = h;
      window.parent.postMessage({ type: "synap:resize", height: h }, "*");
    }
  }
  if (typeof ResizeObserver === "function") {
    var seen = new ResizeObserver(measure);
    seen.observe(doc.documentElement);
    doc.addEventListener("DOMContentLoaded", function () { if (doc.body) seen.observe(doc.body); measure(); });
  }
  window.addEventListener("load", measure);
})();`;

/** The page with the measuring script in front of it (after a leading doctype). */
export function withFitHeight(html: string): string {
  const block = `<script>${FIT_HEIGHT_SCRIPT}</script>`;
  const doctype = /^(\uFEFF?\s*<!doctype[^>]*>)/i.exec(html);
  if (!doctype) return block + html;
  const lead = doctype[1]!;
  return lead + block + html.slice(lead.length);
}

/**
 * The height a fitting frame takes from one message, or null when it is not
 * its own frame's `synap:resize` (another window, another origin, a malformed
 * height). Capped at `max` ({@link FIT_FRAME_MAX_HEIGHT}, a card's, by default).
 */
export function fitHeightFrom(
  event: { source: unknown; origin: string; data: unknown },
  frame: unknown,
  max: number = FIT_FRAME_MAX_HEIGHT
): number | null {
  if (!frame || event.source !== frame || event.origin !== "null") return null;
  const msg = parseCellFrameMessage(event.data);
  if (!msg || msg.type !== "synap:resize") return null;
  return Math.min(Math.ceil(msg.height), max);
}
