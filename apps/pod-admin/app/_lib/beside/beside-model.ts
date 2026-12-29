/**
 * The beside panel's model (decision f742f9cc, slice one c3e3e60b): which
 * object is open beside the page, read from and written to the page's own
 * address (`?beside=<kind>:<uuid>`), and whether this person lets objects
 * open beside at all.
 *
 * Pure of React and of `window`: the host (`beside-host.tsx`) passes it the
 * address and the storage it has, tests pass fakes.
 *
 * ONE slot: a second open REPLACES the first, never stacks (`withBeside`).
 */

import { parseOpenParams } from "../../open/open-params";

/**
 * The kinds that open beside: each has an object view that takes a frame
 * (`entity-view`, `session-body`, `goal-object`, `process-object`, and
 * `channel-view`: a room, so a session's room reads beside its session,
 * founder 5 Dec 2026). A document and a view (`document-view`, `view-view`)
 * open beside only when asked (`PAGE_FIRST_KINDS`). Any other kind (a
 * proposal, a space) opens as a page, as before.
 *
 * `time` is not an object kind: it is a document's own time (its requests,
 * versions and comments, the time panel), opened by the version chip of
 * the document page. Its id is the DOCUMENT's uuid (`besideObject`).
 */
export const BESIDE_KINDS = [
  "entity",
  "session",
  "track",
  "playbook",
  "channel",
  "document",
  "view",
  "time",
] as const;
export type BesideKind = (typeof BESIDE_KINDS)[number];

/**
 * The kinds that open beside only when the person ASKED for it ("Open
 * beside"): big content, whose every ordinary link opens its page, as
 * before. `opensBeside` holds it for every door, so no door has to know.
 */
export const PAGE_FIRST_KINDS: readonly BesideKind[] = ["document", "view"];

export interface BesideTarget {
  kind: BesideKind;
  id: string;
}

/**
 * The kinds that are a conversation (a room): every door that opens one
 * opens it beside the page first, whatever drew the door (a console link, a
 * chip in prose, a frame's link or open, the command bar), founder 19 Dec
 * 2026: "I asked to be opened as side panel at first!". Full screen stays
 * one step away (the panel's "Open as a page", a modifier click, a copied
 * link). The room-door guard (`room-doors.tripwire.test.ts`) holds it.
 */
export const ROOM_KINDS = ["channel"] as const;

export function isRoomKind(kind: string): boolean {
  return (ROOM_KINDS as readonly string[]).includes(kind.trim().toLowerCase());
}

/**
 * The room a console address opens (`/open/channel/<uuid>`, a path or an
 * absolute address), or null for any other address. Read by the doors that
 * only hold an address (a frame's link, `html-frame-links.ts`).
 */
export function roomOfPath(href: string): BesideTarget | null {
  let path: string;
  try {
    path = new URL(href, "http://console.invalid").pathname;
  } catch {
    return null;
  }
  const m = /^\/open\/([^/]+)\/([^/]+)\/?$/.exec(path);
  if (!m) return null;
  let kind: string;
  let id: string;
  try {
    kind = decodeURIComponent(m[1]!);
    id = decodeURIComponent(m[2]!);
  } catch {
    return null;
  }
  if (!isRoomKind(kind)) return null;
  return besideTarget(kind, id);
}

/** The address parameter the open object lives in. */
export const BESIDE_PARAM = "beside";
/** The open object's own tab: never the page's `?tab=`, which it sits beside. */
export const BESIDE_TAB_PARAM = "besideTab";

export function isBesideKind(kind: string): kind is BesideKind {
  return (BESIDE_KINDS as readonly string[]).includes(kind);
}

/**
 * An object named by a frame or a link → the target, or null when it does
 * not open beside: a kind not in `BESIDE_KINDS`, or an id the console's own
 * parser refuses (`parseOpenParams`: a hosted kind needs a uuid).
 */
export function besideTarget(kind: string, id: string): BesideTarget | null {
  if (kind.trim().toLowerCase() === "time") {
    // The time of a document: the id is checked as the document's.
    const doc = parseOpenParams("document", id);
    return doc.status === "host" ? { kind: "time", id: doc.id } : null;
  }
  const parsed = parseOpenParams(kind, id);
  if (parsed.status !== "host") return null;
  if (!isBesideKind(parsed.type)) return null;
  return { kind: parsed.type, id: parsed.id };
}

/**
 * The object a target is about: the one its "Open as a page" door opens. A
 * panel of a document's time is about that document.
 */
export function besideObject(target: BesideTarget): {
  kind: string;
  id: string;
} {
  return target.kind === "time"
    ? { kind: "document", id: target.id }
    : { kind: target.kind, id: target.id };
}

/** `?beside=` → the target, or null for an absent or malformed value. */
export function parseBesideParam(
  value: string | null | undefined
): BesideTarget | null {
  if (!value) return null;
  const at = value.indexOf(":");
  if (at <= 0) return null;
  return besideTarget(value.slice(0, at), value.slice(at + 1));
}

/** The target as its `?beside=` value. */
export function besideParamValue(target: BesideTarget): string {
  return `${target.kind}:${target.id}`;
}

/**
 * The page's address with `target` open beside it, or with nothing beside
 * it (`null`). The slot holds one object: whatever was there is replaced.
 * Every other parameter, the path and the fragment are kept as they were.
 * `href` is a path (`/sessions?x=1`) or an absolute address; the answer is
 * the same form, path-relative when it was given a path.
 */
export function withBeside(href: string, target: BesideTarget | null): string {
  const absolute = /^[a-z][a-z0-9+.-]*:/i.test(href);
  const url = new URL(href, "http://console.invalid");
  if (target) url.searchParams.set(BESIDE_PARAM, besideParamValue(target));
  else url.searchParams.delete(BESIDE_PARAM);
  // The tab was the replaced object's: another one opens on its own default.
  url.searchParams.delete(BESIDE_TAB_PARAM);
  if (absolute) return url.toString();
  return `${url.pathname}${url.search}${url.hash}`;
}

/** The slice of a click the decision reads (a DOM or React event is one). */
export interface DoorClick {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  defaultPrevented: boolean;
}

/**
 * Whether a click on a door may open its object beside instead of following
 * the link: a plain primary click nobody handled yet. Pure.
 */
export function opensBesideOnClick(click: DoorClick): boolean {
  return (
    click.button === 0 &&
    !click.metaKey &&
    !click.ctrlKey &&
    !click.shiftKey &&
    !click.altKey &&
    !click.defaultPrevented
  );
}

// ─── The off switch ─────────────────────────────────────────────────

const KEY_PREFIX = "pod-console.open-beside";

/**
 * Where this browser remembers one person's choice: per person (the key
 * carries the signed-in email). No pod
 * preference door holds a console setting today.
 */
export function besideKey(email: string | undefined): string {
  return `${KEY_PREFIX}:${email ?? "anonymous"}`;
}

/** The part of `Storage` the switch uses; a test passes a fake. */
export interface BesideStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * Whether objects open beside for this person. ON unless they turned it off:
 * absent storage, a storage that throws, or no choice yet all read as on.
 */
export function readBesideOn(
  storage: BesideStorage | null | undefined,
  email: string | undefined
): boolean {
  if (!storage) return true;
  try {
    return storage.getItem(besideKey(email)) !== "0";
  } catch {
    return true;
  }
}

/** Remember the choice; false when it could not be remembered this time. */
export function writeBesideOn(
  storage: BesideStorage | null | undefined,
  email: string | undefined,
  on: boolean
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(besideKey(email), on ? "1" : "0");
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether an open asked for by a page goes beside: the person lets it, the
 * window fits a panel (`wide`: at least 640 px; under 1024 px the panel lies
 * over the page, founder 18 Dec 2026: side panel by default, always),
 * and the kind opens beside: by itself, or because the person `asked` for it
 * beside (`PAGE_FIRST_KINDS`). Otherwise the caller opens the page, as before.
 */
export function opensBeside(
  target: BesideTarget | null,
  on: boolean,
  wide: boolean,
  asked = false
): target is BesideTarget {
  if (target === null || !on || !wide) return false;
  return asked || !PAGE_FIRST_KINDS.includes(target.kind);
}

/** What the panel's More menu offers. */
export type BesideMenuItem = "copy-link" | "switch-off" | "switch-on";

/**
 * The More menu: Copy link always; the switch only where it can be undone.
 * Turning it OFF is offered only where the person can turn it back on
 * (`canSwitchOff`: the console, or an `/open` reader who has the console);
 * turning it back ON is always offered (a panel shown by a `?beside=` link
 * while the switch is off).
 */
export function besideMenu(
  on: boolean,
  canSwitchOff: boolean
): BesideMenuItem[] {
  if (!on) return ["copy-link", "switch-on"];
  return canSwitchOff ? ["copy-link", "switch-off"] : ["copy-link"];
}
