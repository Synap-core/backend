/**
 * Which object an address puts in front of the person, for "remember what I
 * open". Read from the ADDRESS, not from each page: one place for every object
 * page, whatever draws it.
 *
 * Only an address counts. A hover, a prefetch or a palette peek changes none.
 */

import { isUuid } from "../../../lib/format";
import { parseOpenParams } from "../../open/open-params";
import { parseBesideParam } from "../beside/beside-model";

const OPENED_KINDS = [
  "entity",
  "view",
  "document",
  "session",
  "track",
  "project",
  "workspace",
  "playbook",
] as const;
export type OpenedKind = (typeof OPENED_KINDS)[number];

export interface OpenedObject {
  resourceType: OpenedKind;
  resourceId: string;
}

/** The console's own object pages (`/open/<kind>/<id>` is the other frame). */
const CONSOLE_PAGES: ReadonlyArray<[RegExp, OpenedKind]> = [
  [/^\/projects\/([^/]+)$/, "project"],
  [/^\/workspaces\/([^/]+)$/, "workspace"],
  [/^\/projects\/[^/]+\/spaces\/([^/]+)$/, "workspace"],
  [/^\/processes\/([^/]+)$/, "playbook"],
];

function opened(kind: string, id: string): OpenedObject | null {
  return (OPENED_KINDS as readonly string[]).includes(kind) && isUuid(id)
    ? { resourceType: kind as OpenedKind, resourceId: id }
    : null;
}

/** The object whose page `pathname` is, or null. */
export function objectOfPath(pathname: string): OpenedObject | null {
  const path = pathname.replace(/\/$/, "");
  const link = /^\/open\/([^/]+)\/([^/]+)$/.exec(path);
  if (link) {
    const parsed = parseOpenParams(link[1]!, link[2]!);
    return parsed.status === "host" || parsed.status === "bounce"
      ? opened(parsed.type, parsed.id)
      : null;
  }
  for (const [pattern, kind] of CONSOLE_PAGES) {
    const match = pattern.exec(path);
    if (match) return opened(kind, match[1]!);
  }
  return null;
}

/** The object open beside the page (`?beside=`), or null. */
export function objectBeside(value: string | null): OpenedObject | null {
  const target = parseBesideParam(value);
  return target ? opened(target.kind, target.id) : null;
}

/** How long an object must stay in front of the person to count. */
export const OPEN_DWELL_MS = 1_000;

/**
 * Calls `send` once, after the object has stayed for `OPEN_DWELL_MS` in a tab
 * the person can see. A redirect, a pass-through or a tab restored in the
 * background sends nothing until then. A driven browser (an agent taking
 * screenshots) never sends. Returns the cancel.
 */
export function afterRealOpen(
  send: () => void,
  doc: Pick<
    Document,
    "visibilityState" | "addEventListener" | "removeEventListener"
  >,
  nav: Pick<Navigator, "webdriver">
): () => void {
  if (nav.webdriver) return () => undefined;
  const onShown = () => {
    if (doc.visibilityState !== "visible") return;
    stop();
    send();
  };
  const timer = setTimeout(() => {
    if (doc.visibilityState === "visible") send();
    else doc.addEventListener("visibilitychange", onShown);
  }, OPEN_DWELL_MS);
  const stop = () => {
    clearTimeout(timer);
    doc.removeEventListener("visibilitychange", onShown);
  };
  return stop;
}
