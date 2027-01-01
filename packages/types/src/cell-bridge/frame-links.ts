/**
 * The link door: how a framed page hands a clicked link to its host.
 *
 * Why it exists. A stored page runs in `<iframe sandbox="allow-scripts"
 * srcdoc>` (`CELL_FRAME_SANDBOX`). A plain `<a href>` in it (no `target`)
 * navigates the FRAME, not the reader's tab: pod admin's own login then loads
 * inside the sandbox, an opaque-origin frame that carries no session, and the
 * report that was meant to open an object shows a login page. The sandbox
 * cannot be loosened (`allow-top-navigation*` and `allow-popups` would let the
 * page take the tab), so the frame hands the click UP and the host decides.
 *
 *   frame → host   `synap:navigate`  { href, newTab }   (a click, nothing else)
 *   host           `resolveFrameLink` → here | new tab | ignore
 *
 * OPT-IN. The door is injected only when a host asks (the `links` option of
 * `wrapHtmlForFrame`): a host that does not handle `synap:navigate` (the
 * desktop, relay) keeps today's frame byte for byte, so its links never die
 * silently.
 *
 * What it does NOT cover (so nobody reads more into it): a page that sets
 * `location` from its own script, or submits a form (`form-action 'none'`
 * already refuses that), is not a click on a link and is not intercepted.
 */

import { isUuid } from "../property-render/structured-value.js";
import { isCellKey } from "../renderables/cell-key.js";

export const FRAME_NAVIGATE_TYPE = "synap:navigate" as const;

/** Frame → host: the reader clicked a link in the page. */
export interface FrameNavigateMessage {
  type: typeof FRAME_NAVIGATE_TYPE;
  /** Absolute, http(s), no credentials, normalised. */
  href: string;
  /** The click asked for a new tab (middle button, a modifier, `target`). */
  newTab: boolean;
}

const MAX_HREF_LENGTH = 2048;

/**
 * A link message, validated, or null. A frame is stored code the host does not
 * trust: anything but an absolute http(s) address without credentials is
 * dropped, whatever it claims to be.
 */
export function parseFrameNavigate(data: unknown): FrameNavigateMessage | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const msg = data as Record<string, unknown>;
  if (msg.type !== FRAME_NAVIGATE_TYPE) return null;
  const { href } = msg;
  if (
    typeof href !== "string" ||
    href.length === 0 ||
    href.length > MAX_HREF_LENGTH
  ) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  // `https://pod.example@evil.example/` reads as the pod and goes elsewhere.
  if (url.username || url.password) return null;
  return {
    type: FRAME_NAVIGATE_TYPE,
    href: url.href,
    newTab: msg.newTab === true,
  };
}

/** What the host does with a clicked link. */
export type FrameLinkAction =
  /** The reader's own tab: the console draws this. */
  | { action: "here"; href: string }
  /** A new tab on the console's own origin, opened with `noopener`. */
  | { action: "newTab"; href: string }
  /**
   * Another site: the host ASKS the reader first, naming `host`, and only on
   * a yes opens `href` (its origin and path, `frameExternalLink`) in a new tab.
   */
  | { action: "external"; href: string; host: string }
  /**
   * `declined`: the reader said no to the host's question. `review`: the page
   * is not approved yet (`review-mode.ts`), so no link of it is followed.
   */
  | { action: "ignore"; reason: "not-activated" | "declined" | "review" };

/** An address outside the console, as a host may open it. */
export interface FrameExternalLink {
  /** Origin and path only: the query and the fragment are cut. */
  href: string;
  /** What the reader is asked about (`url.host`: punycode, port included). */
  host: string;
}

/**
 * An http(s) address a frame asked to open, as the host may open it: its
 * origin and path only. A page reads the viewer's pod data over the bridge;
 * the query string and the fragment are where it would put that data on the
 * way out (security review H2, 27 Nov 2026: `connect-src 'none'` closes the
 * network, a link the reader follows must not reopen it). Null for anything
 * that is not an absolute http(s) address without credentials.
 *
 * What it cannot cut: a page can still spell data into the PATH. That is why
 * the reader is asked first, with the destination host in front of them.
 */
export function frameExternalLink(href: string): FrameExternalLink | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  return { href: `${url.origin}${url.pathname}`, host: url.host };
}

/**
 * Where a link goes. Pure: the host supplies what it knows.
 *
 *   - `ownOrigins`: the origins the console itself serves (its own, the pod's).
 *     Compared by EXACT origin: `pod.example.evil.example`, another port and
 *     `http:` for `https:` are all someone else.
 *   - `activated`: whether the reader acted a moment ago
 *     (`navigator.userActivation.isActive`); `null` when the browser cannot
 *     say. A page's script can post this message with no click at all, so
 *     without an activation nothing opens, except that an unknown activation
 *     still lets the reader's own tab follow a console link (a page can send a
 *     reader only to the console, never away from it).
 *
 * The reader's own tab only ever goes to an object door on the console
 * (`/open/…`), with no question asked. Anything else on the console's own
 * origins is a new tab. Another site is never opened on the frame's word
 * alone: `external`, cut to its origin and path, which the host opens only
 * after the reader said yes to its host.
 */
export function resolveFrameLink(
  nav: FrameNavigateMessage,
  env: {
    ownOrigins: readonly string[];
    activated: boolean | null;
    /** The page is in review (`review-mode.ts`): every link is ignored. */
    review?: boolean;
  }
): FrameLinkAction {
  if (env.review) return { action: "ignore", reason: "review" };
  if (env.activated === false)
    return { action: "ignore", reason: "not-activated" };
  const url = new URL(nav.href);
  const own = env.ownOrigins.includes(url.origin);
  const consoleDoor =
    own && (url.pathname === "/open" || url.pathname.startsWith("/open/"));
  if (consoleDoor && !nav.newTab) return { action: "here", href: url.href };
  if (env.activated === null)
    return { action: "ignore", reason: "not-activated" };
  if (own) return { action: "newTab", href: url.href };
  // `parseFrameNavigate` already holds it to http(s) with no credentials.
  return { action: "external", ...frameExternalLink(url.href)! };
}

/**
 * THE "open this" intent: a page asks its host to open ONE object by its id
 * (`window.synap.open(kind, id)`, `sdk.ts`). A page knows no address (no pod
 * URL crosses into the frame), so a door in a page could only print an id.
 *
 *   frame → host   `synap:surface:open`  { surface: { kind: "object",
 *                                           objectKind, objectId } }
 *   host           its own route table for objects decides where it opens
 *
 * The message is the module cell's own (synap-app `cell-runtime/
 * iframe-protocol.ts`, `kind: "object"`), so the desktop answers it with the
 * door it already has (`objectNavTarget`), and pod admin with `objectPage`.
 * The page names WHAT, never WHERE: no URL, no space. One thing more, from
 * frame contract 64: `placement: "side"`, the person's own "Open beside". It
 * is a wish, not an address: the host still decides, and opens the page where
 * nothing opens beside.
 */
export const FRAME_SURFACE_OPEN_TYPE = "synap:surface:open" as const;

/**
 * The objects a page may ask to open: what the page reads names (an entity, a
 * session, a document, a saved view, a playbook, a goal, a proposal). Each is
 * a kind of the pod's typed `/open` route (`TYPED_OPEN_KINDS`, pinned by a
 * test there). A `view` is how a frame that draws several views (a dashboard)
 * gives a tile it cannot draw its door: the host opens the view on its own
 * page (pod admin `/open/view/<id>`). A `workspace` is how a space map
 * (frame contract 8) opens one of the spaces it draws: pod admin sends a pod
 * admin to the space's page and draws the map for a member
 * (`/open/workspace/<id>`).
 */
export const FRAME_OPEN_KINDS = [
  "entity",
  "session",
  "document",
  "view",
  "playbook",
  "track",
  "proposal",
  "workspace",
  // The machinery's own pages (frame contract 24): a command bar opens the
  // capability, tool or skill behind an action, or an automation.
  "capability",
  "tool",
  "skill",
  "automation",
  // The palette brain (frame contract 39): a command bar opens a channel or
  // a direct message it found (`search.records` `channels`), and a project.
  "channel",
  "project",
  // The room (frame contract 50): a message's run summary opens the run, an
  // agent's name opens its page (keyed by the agent's user id).
  "run",
  "agent",
  // One cell's own page, by its KEY (`isCellKey`), not an id: a cell has no
  // uuid a page could know (frame contract 77).
  "cell",
] as const;
export type FrameOpenKind = (typeof FRAME_OPEN_KINDS)[number];

/**
 * The pages a frame may ask to open by their SLUG, not an id (frame contract
 * 39): a `kind`'s own page ("Deals" opens the Deals page), which pod admin
 * routes by its slug (`/kinds/<slug>`) and the desktop by its own object
 * door (`objectNavTarget("kind", slug)`). A kind is a page of the console,
 * not an object of the pod's typed `/open` route, so it is not one of
 * `FRAME_OPEN_KINDS`. The slug is a kind's (`FRAME_OPEN_SLUG`), nothing else.
 */
export const FRAME_OPEN_SLUG_KINDS = ["kind"] as const;
export type FrameOpenSlugKind = (typeof FRAME_OPEN_SLUG_KINDS)[number];

/** A slug a frame may name (`FRAME_OPEN_SLUG_KINDS`): a kind's slug. */
export const FRAME_OPEN_SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

/** Frame → host: open this object (or this page, by its slug). */
export interface FrameOpenMessage {
  type: typeof FRAME_SURFACE_OPEN_TYPE;
  surface: {
    kind: "object";
    objectKind: FrameOpenKind | FrameOpenSlugKind;
    objectId: string;
    /** The person asked for it beside the page (frame contract 64). */
    placement?: "side";
  };
}

/**
 * An open message, validated, or null: a kind of `FRAME_OPEN_KINDS` and a
 * uuid (a `cell`: its key), or a kind of `FRAME_OPEN_SLUG_KINDS` and a slug, nothing else.
 * Whatever else the frame put on the surface (a `url`, any placement but
 * `side`, a space) is dropped, never forwarded.
 */
export function parseFrameOpen(data: unknown): FrameOpenMessage | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const msg = data as Record<string, unknown>;
  if (msg.type !== FRAME_SURFACE_OPEN_TYPE) return null;
  const surface = msg.surface as Record<string, unknown> | null | undefined;
  if (!surface || typeof surface !== "object" || surface.kind !== "object") {
    return null;
  }
  const { objectKind, objectId } = surface;
  if (typeof objectKind !== "string") return null;
  if ((FRAME_OPEN_SLUG_KINDS as readonly string[]).includes(objectKind)) {
    if (typeof objectId !== "string" || !FRAME_OPEN_SLUG.test(objectId)) {
      return null;
    }
    return {
      type: FRAME_SURFACE_OPEN_TYPE,
      surface: {
        kind: "object",
        objectKind: objectKind as FrameOpenSlugKind,
        objectId,
      },
    };
  }
  if (!(FRAME_OPEN_KINDS as readonly string[]).includes(objectKind)) {
    return null;
  }
  const isCell = objectKind === "cell";
  if (typeof objectId !== "string") return null;
  if (!(isCell ? isCellKey(objectId) : isUuid(objectId))) return null;
  return {
    type: FRAME_SURFACE_OPEN_TYPE,
    surface: {
      kind: "object",
      objectKind: objectKind as FrameOpenKind,
      objectId: isCell ? objectId : objectId.toLowerCase(),
      ...(surface.placement === "side" ? { placement: "side" as const } : {}),
    },
  };
}

/**
 * "Connect a source" (frame contract 62): the one open target that is not an
 * object. A page that reads a live source the person has not connected
 * (`source.live` answered `not_connected`) asks its host for the way to
 * connect one:
 *
 *   frame → host   `synap:surface:open`  { surface: { kind: "connect-source",
 *                                           sourceKind, provider? } }
 *
 * `sourceKind` and `provider` are the read's own `kind` and `provider`. The
 * host opens its own page for it and brings the person back to where they
 * were; the page names no address and is told none.
 */
export const FRAME_CONNECT_SOURCE_KIND = "connect-source" as const;

/** A source kind or a service, as a frame may name it: never a path. */
const SOURCE_NAME = /^[a-z0-9][a-z0-9._-]{0,99}$/i;

export interface FrameConnectSource {
  sourceKind: string;
  provider?: string;
}

/**
 * A "connect a source" message, validated, or null. A name that is not one
 * drops the whole message; anything else on the surface is never forwarded.
 */
export function parseFrameConnectSource(
  data: unknown
): FrameConnectSource | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const msg = data as Record<string, unknown>;
  if (msg.type !== FRAME_SURFACE_OPEN_TYPE) return null;
  const surface = msg.surface as Record<string, unknown> | null | undefined;
  if (
    !surface ||
    typeof surface !== "object" ||
    surface.kind !== FRAME_CONNECT_SOURCE_KIND
  ) {
    return null;
  }
  const { sourceKind, provider } = surface;
  if (typeof sourceKind !== "string" || !SOURCE_NAME.test(sourceKind)) {
    return null;
  }
  if (provider === undefined) return { sourceKind };
  if (typeof provider !== "string" || !SOURCE_NAME.test(provider)) return null;
  return { sourceKind, provider };
}

/**
 * The in-frame half, as a script string injected after the SDK. It catches a
 * click (and a middle click) on a link, lets an in-page `#anchor` jump stay in
 * the page, and for an http(s) link cancels the frame's own navigation and
 * posts `synap:navigate` to the parent. Anything that is not http(s)
 * (`javascript:`, `mailto:`, `data:`) is left exactly as it was.
 *
 * Plain ES2015 in a string, like the SDK. It never contains a closing script
 * tag (a test pins that).
 */
const linkDoorScript = (readsTarget: boolean) => `(function () {
  "use strict";
  if (window.__synapLinkDoor) return;
  window.__synapLinkDoor = true;
  var parentWindow = window.parent;
  function onLink(event) {
    if (event.defaultPrevented) return;
    var node = event.target;
    var anchor = node && node.closest ? node.closest("a[href]") : null;
    if (!anchor) return;
    var raw = anchor.getAttribute("href") || "";
    if (raw.charAt(0) === "#") return;
    var href = anchor.href;
    if (href && typeof href === "object" && "baseVal" in href) {
      try {
        href = new URL(href.baseVal, document.baseURI).href;
      } catch (err) {
        return;
      }
    }
    if (typeof href !== "string" || !/^https?:/i.test(href)) return;
    event.preventDefault();
    var newTab =
      event.type === "auxclick" ||
      event.button === 1 ||
      !!(event.ctrlKey || event.metaKey || event.shiftKey)${
        readsTarget
          ? ` ||
      anchor.getAttribute("target") === "_blank"`
          : ""
      };
    try {
      parentWindow.postMessage(
        { type: "${FRAME_NAVIGATE_TYPE}", href: href, newTab: newTab },
        "*"
      );
    } catch (err) {}
  }
  document.addEventListener("click", onLink, true);
  document.addEventListener("auxclick", onLink, true);
})();`;

/** The door a stored page gets. */
export const CELL_FRAME_LINK_DOOR = linkDoorScript(true);

/**
 * The door a module cell gets. `target="_blank"` does not count as asking for
 * a new tab: the document editor writes it on every link it draws. The
 * renderer bundle's own door says the same, and stays quiet behind this one
 * (this one hears the click first and cancels it).
 */
export const CELL_MODULE_FRAME_LINK_DOOR = linkDoorScript(false);
