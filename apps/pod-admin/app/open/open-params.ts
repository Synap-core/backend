/**
 * `/open/:type/:id` param parser — keeps the page dumb.
 *
 * Host types are the kinds this surface renders itself: `entity`, `view`,
 * `document` (its body, read-only) and `channel` (its recent messages,
 * read-only), and the operational kinds a link must land on from any device —
 * `automation` (pause), `session` (cancel / run again), `playbook` (archive),
 * `run` (cancel / run again), `capability` (turn its verbs on), `agent`
 * (disconnect) and `track` (a goal: its judge accepts, sends back, declares
 * done) and `skill` (one skill: its instructions, on or off, turned on
 * there when it is an instruction) and `tool` (an integration: the page of
 * the capability it belongs to, or its own), and `cell` (one cell, keyed by
 * its type KEY, not a uuid: a module cell or a page runs there, anything else
 * is named on a card), and `project` (its Home: what the one resolution
 * draws for it, else the invitation to start one; lane G2, decision
 * 544dfb81). Authoring is not on this page. Bounce kinds match the Hono
 * `/open/:type/:id` ALLOWED set minus host types: we never render them here,
 * the card names the object (`bounce-view.tsx`).
 *
 * HOST_TYPES ∪ BOUNCE_TYPES MUST equal TYPED_OPEN_KINDS, and HOST_TYPES MUST
 * equal WEB_HOSTED_OPEN_KINDS, in apps/api/src/open-dispatch.ts (enforced by
 * open-kinds.lock.tripwire.test.ts).
 */

import {
  OPENABLE_ANCHOR_KINDS,
  type OpenableAnchorKind,
} from "@synap-core/types/surfaces";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import { isUuid } from "../../lib/format";
import { agentHref, navHref } from "../../lib/console-nav";
import {
  SUBJECT_PARAM,
  handedObject,
  handedValue,
} from "../_lib/object/views/handed-object";
import { versionHref } from "../_lib/object/views/versions-address";

export const HOST_TYPES = [
  "entity",
  "view",
  "automation",
  "session",
  "playbook",
  "run",
  "capability",
  "agent",
  "document",
  "channel",
  "track",
  "skill",
  "tool",
  "cell",
  "project",
] as const;
export type HostType = (typeof HOST_TYPES)[number];

/** Known bounce kinds that are not hosted on this page. */
export const BOUNCE_TYPES = ["proposal", "workspace", "settings"] as const;
export type BounceType = (typeof BOUNCE_TYPES)[number];

export type KnownOpenType = HostType | BounceType;

export type ParsedOpen =
  | { status: "host"; type: HostType; id: string }
  | { status: "bounce"; type: KnownOpenType; id: string }
  | { status: "invalid-id"; type: KnownOpenType; id: string }
  | { status: "not-found"; type: string; id: string };

/** Same allowlist Hono uses for `/open/:type/:id` interpolation. */
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function isSafeOpenId(value: string): boolean {
  return SAFE_ID_RE.test(value);
}

/**
 * A cell is addressed by its type KEY, not a row id (`generated:<slug>`,
 * `cell:<pkg>:<name>`): the colon is load-bearing. Same charset and length as
 * Hono's `OPEN_ID_RE` (`apps/api/src/open-dispatch.ts`). A key may arrive
 * percent-encoded (`objectPage` encodes it) or not.
 */
const CELL_KEY_RE = /^[A-Za-z0-9_.:-]{1,128}$/;

function decodedKey(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function isHostType(type: string): type is HostType {
  return (HOST_TYPES as readonly string[]).includes(type);
}

function isBounceType(type: string): type is BounceType {
  return (BOUNCE_TYPES as readonly string[]).includes(type);
}

/**
 * The `?surface=` of an object link (
 * `/open/<kind>/<id>?surface=<surfaceId>`, built by the pod's `openLink` and
 * hub-rest-client's `openUrl`): the id of ONE surface attached to the object,
 * which the page opens on. Anything but a uuid is dropped (null), never
 * fetched.
 */
export function parseOpenSurfaceParam(value: unknown): string | null {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== "string") return null;
  const id = raw.trim();
  return isUuid(id) ? id : null;
}

/**
 * The `?print=1` of a document link (Share's print view): only the
 * literal `1` opens it; anything else is the document's own page.
 */
export function parseOpenPrintParam(value: unknown): boolean {
  const raw = Array.isArray(value) ? value[0] : value;
  return raw === "1";
}

/**
 * The kinds whose page can open on an attached surface here: every anchor
 * kind the typed open route serves (`OPENABLE_ANCHOR_KINDS`, the one list).
 * A space is one of them though its bare link is not drawn here: the link the
 * pod hands back for its Home names a surface.
 */
export type SurfaceAnchorHostType = OpenableAnchorKind;
export const SURFACE_ANCHOR_HOST_TYPES: readonly SurfaceAnchorHostType[] =
  OPENABLE_ANCHOR_KINDS;

/**
 * The object a `?surface=` link opens on one of its surfaces, or null: an
 * object this page draws, or a space (whose bare link draws its map).
 */
export function surfaceAnchorOf(
  parsed: ParsedOpen
): { kind: SurfaceAnchorHostType; id: string } | null {
  const kind = SURFACE_ANCHOR_HOST_TYPES.find((k) => k === parsed.type);
  if (!kind || !isUuid(parsed.id)) return null;
  return parsed.status === "host" || parsed.status === "bounce"
    ? { kind, id: parsed.id }
    : null;
}

export function parseOpenParams(type: string, id: string): ParsedOpen {
  const kind = type.trim().toLowerCase();
  const rawId = id.trim();

  if (kind === "cell") {
    const key = decodedKey(rawId);
    return CELL_KEY_RE.test(key)
      ? { status: "host", type: kind, id: key }
      : { status: "invalid-id", type: kind, id: rawId };
  }

  if (isHostType(kind)) {
    if (!isUuid(rawId)) return { status: "invalid-id", type: kind, id: rawId };
    return { status: "host", type: kind, id: rawId };
  }

  if (isBounceType(kind)) {
    if (!isSafeOpenId(rawId)) {
      return { status: "invalid-id", type: kind, id: rawId };
    }
    return { status: "bounce", type: kind, id: rawId };
  }

  return { status: "not-found", type: kind || type, id: rawId };
}

/**
 * Where `/open/:type/:id` goes instead of drawing a card, or `null` to draw
 * it. A proposal has its review page; a space, a project, an agent, an
 * automation and a process (playbook) have their console page, which only a pod admin may open (a member stays on
 * `/open`: a space's Home drawn there, decision 0aff1d8a, `opensOnMap`; a
 * project's Home, `ProjectView`; the agent's receiver page). The link's
 * `?layer=` map focus goes along to a space's and a project's page (plan
 * d6587451; `layer`, already checked by `parseMapLayer`), and a project's
 * `?tab=` (`home` or `map`) to its page. A project link that opens on one of
 * its surfaces (`?surface=`, the link an agent hands back), or a space's, is
 * never redirected: the console page has no surface view, so `/open` draws it
 * (`AttachedSurfaceView`) for an admin too.
 */
export function openRedirect(
  parsed: ParsedOpen,
  viewerIsPodAdmin: boolean,
  layer: string | null = null,
  link: {
    surface?: string | null;
    tab?: string | null;
    /** The link opens the object's normal version (`opensNormal`). */
    normal?: boolean;
    /** The object it is opened for (`?subject=`), as the address has it. */
    subject?: unknown;
  } = {}
): string | null {
  const focus = layer ? `?layer=${encodeURIComponent(layer)}` : "";
  if (parsed.status === "host") {
    if (!viewerIsPodAdmin) return null;
    if (parsed.type === "agent") return agentHref(parsed.id);
    // An automation and a process (a playbook) have a full console page
    // (with the sidebar) that draws no attached surface: a `?surface=` link
    // stays on `/open`. A link into the normal version opens it there too.
    if (parsed.type === "automation" || parsed.type === "playbook") {
      if (link.surface) return null;
      const base = navHref(
        parsed.type === "automation" ? "automations" : "processes"
      );
      const about = handedObject(link.subject);
      return versionHref(
        `${base}/${encodeURIComponent(parsed.id)}`,
        about && new URLSearchParams({ [SUBJECT_PARAM]: handedValue(about) }),
        link.normal ? "normal" : "page"
      );
    }
    if (parsed.type === "project") {
      if (link.surface) return null;
      const query = new URLSearchParams();
      if (layer) query.set("layer", layer);
      if (link.tab === "home" || link.tab === "map") query.set("tab", link.tab);
      if (link.normal && query.size === 0)
        return versionHref(
          `/projects/${encodeURIComponent(parsed.id)}`,
          null,
          "normal"
        );
      const qs = query.toString();
      return `/projects/${encodeURIComponent(parsed.id)}${qs ? `?${qs}` : ""}`;
    }
    return null;
  }
  if (parsed.status !== "bounce") return null;
  if (parsed.type === "proposal") return `/proposal/${parsed.id}`;
  if (parsed.type === "workspace" && viewerIsPodAdmin) {
    // As a project's: the space's console page has no surface view.
    if (link.surface) return null;
    return `/workspaces/${encodeURIComponent(parsed.id)}${focus}`;
  }
  return null;
}

export function openDocumentTitle(parsed: ParsedOpen): string {
  switch (parsed.status) {
    case "host":
    case "bounce":
      return labelForOpenType(parsed.type);
    case "invalid-id":
      return "Invalid link";
    case "not-found":
      return "Not found";
  }
}

export function labelForOpenType(type: string): string {
  if (!type) return "Object";
  // These ARE object kinds, so the noun comes from the registry rather than
  // upper-casing the token. `resolveObjectNoun` falls back to `humanizeToken`,
  // so a kind added to TYPED_OPEN_KINDS still reads as words.
  return resolveObjectNoun(type);
}

/* `openInAppHref` lived here until 2026-09-06. It was a SECOND synap:// minter
   — the exact thing `lib/open-in.ts` was created to be the one door for — and
   it emitted a bare deep link with no download fallback. Nothing replaced it:
   no pod admin screen points at the desktop app (founder, 9 Dec 2026). */
