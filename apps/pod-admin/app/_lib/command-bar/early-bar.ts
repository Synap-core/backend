/**
 * ⌘K before the command bar is mounted (finding b3ca1335). The bar listens
 * only once React has hydrated the page, seconds into a slow load: until
 * then the chord did nothing. `earlyBarScript` runs with the page's HTML
 * (`app/layout.tsx`, signed-in pages only): it draws the field at once,
 * where the bar will be, and keeps what is typed. The bar takes over as it
 * mounts (`takeEarlyBar`) and opens on those words.
 *
 * No "use client": the server layout writes the script.
 */

import { FRAME_HOTKEY_COMMAND_BAR } from "@synap-core/types/cell-bridge";
import {
  COMMAND_BAR_BOX_CLASS,
  COMMAND_BAR_FIELD_BOX_STYLE,
  COMMAND_BAR_FIELD_CLASS,
  COMMAND_BAR_FIELD_NOTE_STYLE,
  COMMAND_BAR_FIELD_STYLE,
  COMMAND_BAR_OVERLAY_CLASS,
} from "./command-bar-place";

export interface EarlyBarWords {
  label: string;
  placeholder: string;
  starting: string;
}

type EarlyBarWindow = Window & {
  /** Ends the early field: its words when it was open, else null. Once. */
  __synapEarlyBar?: () => string | null;
};

/** JSON that cannot end the script element it is written in. */
const inline = (value: unknown) =>
  JSON.stringify(value).replace(/</g, "\\u003c");

/**
 * The script, plain ES5. The field hangs off `<html>`, after `<body>`: React
 * hydrates the body, and a node of ours in it could be taken for one of its
 * own.
 */
export function earlyBarScript(words: EarlyBarWords): string {
  return `(function () {
  var w = window, d = document, el = null, field = null, back = null;
  if (w.__synapEarlyBar) return;
  function make(tag, attrs, style, parent) {
    var node = d.createElement(tag), k;
    for (k in attrs) node.setAttribute(k, attrs[k]);
    for (k in style) node.style[k] = style[k];
    parent.appendChild(node);
    return node;
  }
  function open() {
    back = d.activeElement;
    el = make("div", { "data-command-bar-early": "", "class": ${inline(COMMAND_BAR_OVERLAY_CLASS)} }, {}, d.documentElement);
    var box = make("div", { role: "dialog", "aria-modal": "true", "aria-busy": "true", "aria-label": ${inline(words.label)}, "class": ${inline(COMMAND_BAR_BOX_CLASS)} }, ${inline(COMMAND_BAR_FIELD_BOX_STYLE)}, el);
    field = make("input", { type: "text", autocomplete: "off", spellcheck: "false", placeholder: ${inline(words.placeholder)}, "aria-label": ${inline(words.placeholder)}, "class": ${inline(COMMAND_BAR_FIELD_CLASS)} }, ${inline(COMMAND_BAR_FIELD_STYLE)}, box);
    make("p", { role: "status" }, ${inline(COMMAND_BAR_FIELD_NOTE_STYLE)}, box).textContent = ${inline(words.starting)};
    el.addEventListener("mousedown", function (e) { if (e.target === el) close(); });
    field.focus();
  }
  function close() {
    if (!el) return null;
    var typed = field.value;
    el.parentNode.removeChild(el);
    el = field = null;
    if (back && back.isConnected && back.focus) back.focus({ preventScroll: true });
    return typed;
  }
  function onKey(e) {
    if ((e.metaKey || e.ctrlKey) && typeof e.key === "string" && e.key.toLowerCase() === ${inline(FRAME_HOTKEY_COMMAND_BAR.key)}) {
      e.preventDefault();
      if (!e.repeat) { if (el) close(); else open(); }
    } else if (el && e.key === "Escape") { e.preventDefault(); close(); }
    else if (el && e.key === "Tab") e.preventDefault();
  }
  w.addEventListener("keydown", onKey);
  w.__synapEarlyBar = function () {
    w.removeEventListener("keydown", onKey);
    w.__synapEarlyBar = function () { return null; };
    return close();
  };
})();`;
}

/**
 * The words of the early field when it was open (empty: nothing typed), else
 * null. Ends it, its listener included.
 */
export function takeEarlyBar(): string | null {
  return (window as EarlyBarWindow).__synapEarlyBar?.() ?? null;
}
