import { parseCellFrameMessage } from "@synap-core/types/cell-bridge";

import { insertAfterDoctype } from "./widget-compat";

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
 * The in-frame half: measures the page's CONTENT and posts it when it moved,
 * on every change of size or content.
 *
 * Content, not the viewport: a page styled `html,body{height:100%}` or with
 * a `100vh` wrapper has a root and body exactly as tall as the frame, so their
 * boxes would report the frame's own height back (a card stuck at whatever the
 * frame started at). It measures where the body's content ends: the bottom of
 * each child box and text run, and, for a child exactly as tall as the
 * viewport (sized by it), where ITS content ends (a few levels down), plus the
 * body's own padding and margin.
 */
export const FIT_HEIGHT_SCRIPT = `(function(){
  "use strict";
  var doc = document, last = 0, DEPTH = 3;
  function px(v) { var n = parseFloat(v); return isFinite(n) ? n : 0; }
  function contentBottom(el, depth) {
    var vh = window.innerHeight || 0, bottom = 0, nodes = el.childNodes;
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i], b = 0;
      if (node.nodeType === 3) {
        if (!/\\S/.test(node.nodeValue || "")) continue;
        var range = doc.createRange();
        range.selectNode(node);
        b = range.getBoundingClientRect().bottom;
      } else if (node.nodeType === 1) {
        if (node.tagName === "SCRIPT" || node.tagName === "STYLE") continue;
        var r = node.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) continue;
        var cs = window.getComputedStyle(node);
        b = depth < DEPTH && vh > 0 && Math.abs(r.height - vh) <= 1 && node.childNodes.length > 0
          ? contentBottom(node, depth + 1) + px(cs.paddingBottom) + px(cs.borderBottomWidth)
          : r.bottom + px(cs.marginBottom);
      }
      if (b > bottom) bottom = b;
    }
    return bottom;
  }
  function measure() {
    var body = doc.body;
    if (!body) return;
    var style = window.getComputedStyle(body);
    var h = Math.ceil(contentBottom(body, 0) + (window.scrollY || 0) + px(style.paddingBottom) + px(style.marginBottom));
    if (h > 0 && Math.abs(h - last) > 1) {
      last = h;
      window.parent.postMessage({ type: "synap:resize", height: h }, "*");
    }
  }
  function watch() {
    if (!doc.body) return;
    if (typeof ResizeObserver === "function") {
      var sized = new ResizeObserver(measure);
      sized.observe(doc.body);
      for (var i = 0; i < doc.body.children.length; i++) sized.observe(doc.body.children[i]);
    }
    if (typeof MutationObserver === "function") {
      new MutationObserver(measure).observe(doc.body, { childList: true, subtree: true, characterData: true, attributes: true });
    }
    measure();
  }
  if (doc.body) watch(); else doc.addEventListener("DOMContentLoaded", watch);
  // An image or font inside loads later: a load anywhere in the page, captured.
  doc.addEventListener("load", measure, true);
  window.addEventListener("load", measure);
  window.addEventListener("resize", measure);
})();`;

/** The page with the measuring script in front of it (after a leading doctype). */
export function withFitHeight(html: string): string {
  return insertAfterDoctype(html, `<script>${FIT_HEIGHT_SCRIPT}</script>`);
}

/**
 * The last height each fitting frame took, by what it draws (`cell:<key>`):
 * the next frame drawing the same card starts at it, so a list of records
 * does not jump from the initial height to the card's own as each one loads.
 * Per tab, forgotten on reload.
 */
const lastFitHeight = new Map<string, number>();

/**
 * The height a fitting frame drawing `key` starts at: its last, or `initial`
 * (a card's by default; a page's, `FIT_PAGE`, when the frame fits a page).
 */
export function fitHeightStart(
  key: string | null,
  initial: number = FIT_FRAME_INITIAL_HEIGHT
): number {
  return (key ? lastFitHeight.get(key) : undefined) ?? initial;
}

/** Keep the height a fitting frame drawing `key` took, for the next one. */
export function rememberFitHeight(key: string | null, height: number): void {
  if (key) lastFitHeight.set(key, height);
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
