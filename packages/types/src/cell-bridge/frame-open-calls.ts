/**
 * The ONE way a frame asks its host to open something, and the only place the
 * older ways are read: `window.synap.open(kind, id)`, posted as
 * `synap:surface:open` (`frame-links.ts`), in a module cell and in an HTML page
 * alike.
 *
 * Until 31 Dec 2026 a frame had five ways to say "open this" and pod admin
 * acted on one: `navigate` and `openPanel` were accepted and opened nothing, in
 * 15 of the 56 cells of one pod. They are translated here, so a cell written
 * with them works unchanged. They are taught nowhere.
 *
 *   navigate({ entityId })                       a record
 *   navigate({ type, id })                       a kind the host opens
 *   navigate({ type: "url", url })               the host's own link question
 *   openPanel("entity" | "entity-detail", id)    the same, by the panel's name
 *   openPanel("entity-detail", { entityId })
 *
 * A call the host does not answer is SAID in the frame's console, once per
 * call, with the form that works: never dropped in silence. A person does not
 * read a console: the define-time check tells the author.
 *
 * Each constant is the source of one ES5 function, `(post) => calls`.
 * `FRAME_OPEN_CALL` holds `open` alone: the SDK of every framed page
 * (`sdk.ts`), which never had the older names and says nothing about links to
 * a host that did not ask for them. `FRAME_OPEN_CALLS` adds the older names:
 * the two module SDKs (`frame-sdks.ts`) and pod admin's block for older pages
 * (`widget-compat.ts`). Neither contains a closing script tag (a test pins it).
 */

import { UUID_RE } from "../property-render/structured-value.js";
import { CELL_KEY_RE } from "../renderables/cell-key.js";
import {
  FRAME_NAVIGATE_TYPE,
  FRAME_OPEN_KINDS,
  FRAME_OPEN_SLUG,
  FRAME_OPEN_SLUG_KINDS,
  FRAME_SURFACE_OPEN_TYPE,
} from "./frame-links.js";

/** Host → frame: this host does nothing with the call the frame just made. */
export const FRAME_UNANSWERED_TYPE = "synap:unanswered" as const;

const openCalls = (olderNames: boolean) => `function (post) {
    var OPENS = ${JSON.stringify([...FRAME_OPEN_KINDS, ...FRAME_OPEN_SLUG_KINDS])};
    var SLUG_KINDS = ${JSON.stringify(FRAME_OPEN_SLUG_KINDS)};
    var SLUG = ${String(FRAME_OPEN_SLUG)};
    var ID = ${String(UUID_RE)};
    var KEY = ${String(CELL_KEY_RE)};
    var FORM = 'To open something, call window.synap.open(kind, id) from a click, for example window.synap.open("entity", id). window.synap.opens lists the kinds.';
    var said = {};
    function say(call, why) {
      if (said[call]) return;
      said[call] = true;
      if (typeof console !== 'undefined' && console.warn) console.warn('[synap] ' + call + ': ' + why);
    }
    function open(kind, id, from) {
      var call = typeof from === 'string' ? from : 'open';
      kind = String(kind);
      id = String(id);
      if (OPENS.indexOf(kind) === -1) { say(call, 'nothing opens for the kind "' + kind + '". ' + FORM); return; }
      if (!(kind === 'cell' ? KEY : SLUG_KINDS.indexOf(kind) === -1 ? ID : SLUG).test(id)) { say(call, '"' + id + '" is not an id. ' + FORM); return; }
      post({ type: '${FRAME_SURFACE_OPEN_TYPE}', surface: { kind: 'object', objectKind: kind, objectId: id } });
    }
${olderNames ? OLDER_NAMES : "    return { opens: OPENS, open: function (kind, id) { open(kind, id); } };"}
  }`;

/** What `openCalls` adds for a cell written with the older names. */
const OLDER_NAMES = `    // { entityId }, { viewId }, … names its kind; null when it names none.
    function named(target) {
      if (!target || typeof target !== 'object') return null;
      for (var i = 0; i < OPENS.length; i++) {
        var id = target[OPENS[i] + 'Id'];
        if (typeof id === 'string' && id) return { kind: OPENS[i], id: id };
      }
      return null;
    }
    return {
      opens: OPENS,
      open: function (kind, id) { open(kind, id); },
      navigate: function (target) {
        var t = target && typeof target === 'object' ? target : {};
        if (t.type === 'url' && typeof t.url === 'string') {
          // href: pod admin's link door. target: the shared frame host's.
          post({ type: '${FRAME_NAVIGATE_TYPE}', href: t.url, newTab: true, target: { type: 'url', url: t.url } });
          return;
        }
        var it = typeof t.type === 'string' && t.id ? { kind: t.type, id: t.id } : named(t);
        if (it) open(it.kind, it.id, 'navigate');
        else say('navigate', 'it names nothing to open. ' + FORM);
      },
      openPanel: function (panel, resource) {
        var kind = String(panel).replace(/-detail$/, '');
        var it = typeof resource === 'string' ? { kind: kind, id: resource }
          : named(resource) || (resource && resource.id ? { kind: kind, id: resource.id } : null);
        if (it) open(it.kind, it.id, 'openPanel');
        else say('openPanel', 'it names nothing to open. ' + FORM);
      },
      unanswered: function (call) { say(call, 'this host does nothing with it. Show it in the cell instead.'); }
    };`;

/** `open` alone. */
export const FRAME_OPEN_CALL = openCalls(false);
/** `open`, and the older names read as it. */
export const FRAME_OPEN_CALLS = openCalls(true);
