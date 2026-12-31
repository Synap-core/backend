/**
 * A stored HTML card is written for the widget host (`window.SynapWidget`:
 * `onInit`, `query`, `navigate`, the host's `--synap-*` tokens). Pod admin's
 * frame only ever gave a page `window.synap` (the read bridge), so a card's
 * first line threw `SynapWidget is not defined` and it sat on "Loading…"
 * forever (Person card, 13 Nov 2026).
 *
 * `withWidgetCompat` puts a small compat block in front of such a page, INSIDE
 * the frame, after the frame's own policy and SDK (it relies on `window.synap`
 * being there):
 *
 *   - `SynapWidget.onInit(fn)` calls `fn` once, with the init the card reads
 *     (`{ context }`, and the context as the second argument).
 *   - `SynapWidget.query` / `mutate` forward to `window.synap`, so a card's
 *     reads still go through the host bridge and its floor, never anywhere new.
 *     One answer is reshaped: `entities.get`. The frame read door answers it
 *     as the procedure does (`{ entity, profile, facets, … }`), and every
 *     live card written for the widget host reads the entity itself
 *     (`res.title`, `res.properties`: company, person, task, decision and
 *     finding cards, the two bar simulators, read on the live pod 8 Dec
 *     2026), so a card drew "Unnamed company" for Morrow. `SynapWidget.query`
 *     hands such a card the `entity` the answer carries; `window.synap.query`
 *     is untouched. The other ops those cards ask (`entities.list`,
 *     `lifecycle.board`) are read as the door answers them already
 *     (`res.entities || res.items`, `board.columns`).
 *   - `open`, and the older `navigate` and `openPanel`, ask the console to
 *     open the object (`FRAME_OPEN_CALLS`, the module SDK's own words).
 *   - `error` is the frame protocol's `synap:error`: the console shows the
 *     page as stopped (`html-frame`).
 *   - `toast`, `onUpdate` and `updateContext` have no answer here: the frame's
 *     console says so once.
 *   - `resize` does nothing by design: the console measures the page itself
 *     (`fit-height`), and a second height would fight that one.
 *   - `subscribe` is accepted; the console sends a page no change yet.
 *   - The tokens the cards draw with. A frame is its own document, so two
 *     cases:
 *       - `themed` (the host handed the console's own tokens in, and the card
 *         reads them): the card wears the reader's theme, so the block writes
 *         NO light colour. It names only `--synap-primary-foreground`, the one
 *         name the widget host gave cards that the token layer does not
 *         declare, as the token that means it (`--synap-primary-button-text`,
 *         the text on a primary fill). Until 7 Dec 2026 the light palette was
 *         written here after the console's tokens, so a card in the dark
 *         console drew its pale text on the white the block forced.
 *       - otherwise (no host tokens: a server render, a test): the five names
 *         in the light palette (values from `app/synap-tokens.css`'s light
 *         block), as before.
 *
 * With `sample`, the entity a card asks for (`entities.get`) is answered from
 * a sample person INSIDE the frame, and the card is given its id: a preview of
 * a card nobody approved yet draws something real-looking while the host
 * answers no pod read at all.
 *
 * Without it, `context` is what the page is about: a record's card or detail
 * (`CellByKey` drawing a kind's HTML card) hands the RECORD's id and its
 * space, so `onInit`'s `context.entityId` is the record the card asks the
 * bridge for, as the widget host gave it (founder dogfood, 7 Dec 2026: every
 * HTML card on a record drew the default look). A page about no record gets
 * no entity.
 *
 * It does not widen the sandbox or the policy: it is one inline script and one
 * inline style, both already allowed, and adds no origin.
 */

import { FRAME_OPEN_CALLS } from "@synap-core/types/cell-bridge";

/** What a preview shows in place of the viewer's own data. Never a pod record. */
export const PREVIEW_SAMPLE_ENTITY = {
  id: "00000000-0000-4000-8000-000000000000",
  title: "Léa Martin",
  facetSlugs: ["client"],
  status: "active",
  properties: {
    jobTitle: "Head of Operations",
    email: "lea.martin@example.com",
    phone: "+33 6 12 34 56 78",
    linkedinUrl: "https://www.linkedin.com/in/lea-martin",
    industry: "Logistics",
    website: "https://example.com",
    source: "Referral",
    decisionStatus: "decided",
    summary: "Move the nightly release to 18:30 UTC.",
    rationale: "Every main commit is green by then.",
    severity: "medium",
    area: "ci",
    evidence: "Preflight run 43233011901",
    priority: "high",
    dueDate: "2026-11-20",
  },
} as const;

const LIGHT_TOKENS = `:root{--synap-foreground:#26211c;--synap-background:#ffffff;--synap-border:rgba(50,38,22,.16);--synap-primary:#a86e2e;--synap-primary-foreground:#ffffff}`;

/** With the host's tokens: no colour of its own, the one undeclared name pointed at its token. */
const THEMED_TOKENS = `:root{--synap-primary-foreground:var(--synap-primary-button-text)}`;

/** The widget API names a card calls: the cue that a page is written for it. */
const WIDGET_HOST_API = /\bSynapWidget\b/;

/** Whether a page is written for the widget host. */
export function usesWidgetHost(html: string): boolean {
  return WIDGET_HOST_API.test(html);
}

/** `<` in JSON must never be able to close the script that carries it. */
function inlineJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

/** What a running page is about, as the widget host's context names it. */
export interface WidgetContext {
  /** The record the page draws (its card or detail). */
  entityId?: string | null;
  /** The space it reads in. */
  workspaceId?: string | null;
}

/** The compat block, as markup: one style, one script, no closing-tag text inside. */
export function widgetCompatBlock({
  sample,
  themed = false,
  context,
}: {
  sample: boolean;
  /** The host hands its own tokens in and the card reads them: no light palette. */
  themed?: boolean;
  /** Not with `sample` (the sample is the entity then). */
  context?: WidgetContext | null;
}): string {
  const entityId = sample ? null : (context?.entityId ?? null);
  const workspaceId = sample ? null : (context?.workspaceId ?? null);
  const script = `(function(){
  "use strict";
  if (window.SynapWidget) return;
  var SAMPLE = ${sample ? inlineJson(PREVIEW_SAMPLE_ENTITY) : "null"};
  var ENTITY = ${inlineJson(entityId)};
  var ctx = { workspaceId: ${inlineJson(workspaceId ?? "")}, entityId: SAMPLE ? SAMPLE.id : (ENTITY || undefined), sdkVersion: "2", theme: "light" };
  var none = function () {};
  var post = function (msg) { window.parent.postMessage(msg, "*"); };
  var calls = (${FRAME_OPEN_CALLS})(post);
  var unanswered = function (call) { return function () { calls.unanswered(call); }; };
  window.SynapWidget = {
    onInit: function (fn) {
      Promise.resolve().then(function () { fn({ context: ctx }, ctx); });
    },
    onUpdate: unanswered("onUpdate"), toast: unanswered("toast"), updateContext: unanswered("updateContext"),
    resize: none,
    error: function (message, reason) {
      var msg = { type: "synap:error", message: String(message) };
      if (typeof reason === "string") msg.reason = reason;
      post(msg);
    },
    opens: calls.opens, open: calls.open, navigate: calls.navigate, openPanel: calls.openPanel,
    subscribe: function () { return none; },
    query: function (operation, params) {
      if (SAMPLE && operation === "entities.get") return Promise.resolve(SAMPLE);
      var asked = window.synap.query(operation, params);
      if (operation !== "entities.get") return asked;
      return asked.then(function (answer) {
        return answer && typeof answer === "object" && answer.entity && typeof answer.entity === "object" ? answer.entity : answer;
      });
    },
    mutate: function (operation, payload) { return window.synap.mutate(operation, payload); }
  };
})();`;
  return `<style>${themed ? THEMED_TOKENS : LIGHT_TOKENS}</style><script>${script}</script>`;
}

const LEADING_DOCTYPE = /^(\uFEFF?\s*<!doctype[^>]*>)/i;

/**
 * The page with `block` in front of it: after a leading doctype, so the page
 * keeps its rendering mode (a block before the doctype puts it in quirks mode).
 * The one place a host inserts markup ahead of a page (`withWidgetCompat`,
 * `withFitHeight`).
 */
export function insertAfterDoctype(html: string, block: string): string {
  const doctype = LEADING_DOCTYPE.exec(html);
  if (!doctype) return block + html;
  const lead = doctype[1]!;
  return lead + block + html.slice(lead.length);
}

/**
 * The page with the compat block in front of it (after a leading doctype, so
 * the page keeps its rendering mode), or the page untouched when it does not
 * use the widget host. Hand the result to `wrapHtmlForFrame`: the policy and
 * the SDK go in ahead of this block.
 */
export function withWidgetCompat(
  html: string,
  {
    sample,
    themed = false,
    context,
  }: { sample: boolean; themed?: boolean; context?: WidgetContext | null }
): string {
  if (!usesWidgetHost(html)) return html;
  return insertAfterDoctype(
    html,
    widgetCompatBlock({ sample, themed, context })
  );
}
