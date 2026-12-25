/**
 * THE door → pod admin route map, for every `NEEDS_YOU_DOORS` key (needs-you
 * cards, and the cannot-run line through `cannotRunDoorHref`). Never a second
 * list; a new door is a build error here. Pure.
 */
import { consolePath } from "@synap-core/types/console";
import type { NeedsYouDoor } from "@synap-core/types/needs-you";
import { navHref } from "../../../lib/console-nav";
import { objectDoorExit } from "../../../lib/open-in";
import { AGENTS_ACCESS_HREF } from "../../(admin)/sources/_lib/github-account-model";
import { objectPage } from "../object/content/markdown-model";
import { inviteLinkPath } from "../object/share/person-share-model";

/** The anchor of the review settings' "agents may push to GitHub" card. */
export const GITHUB_PUSH_ANCHOR = "github-push";
/** On a session's page: open its Cancel confirm. */
export const SESSION_CANCEL_ANCHOR = "cancel";
/** On a session's page: its "Who runs it" panel, where it is handed over. */
export const sessionRunAnchor = (sessionId: string) => `run-${sessionId}`;

/** What a row knows that a door's route may need. */
export interface DoorContext {
  /** The row's signal id: Review focused on it when nothing narrower is known. */
  rowKey: string;
  /** The row's own `target`. */
  target?: { kind: string; id: string; view?: string } | null;
  /** The row's own `link`: a page of the pod, for a row about no object. */
  link?: string | null;
  sessionId?: string | null;
  /** `invite:accept`: the invite's token. */
  inviteToken?: string | null;
  /** `goals:convert`: the first entity the card lists. */
  entityId?: string | null;
  /** What this door opens when the target is not it (the act's `ref`). */
  ref?: string | null;
}

const reviewRow = (c: DoorContext) => navHref("review", { focus: c.rowKey });

function sessionPage(c: DoorContext, anchor?: string): string {
  const id = c.sessionId ?? (c.target?.kind === "session" ? c.target.id : null);
  const page = id ? objectPage("session", id) : null;
  if (!id || !page) return reviewRow(c);
  return anchor ? `${page}#${anchor}` : page;
}

const targetPage = (c: DoorContext) =>
  c.target ? objectDoorExit(c.target).href : reviewRow(c);

const DOOR_ROUTES: Record<NeedsYouDoor, (c: DoorContext) => string | null> = {
  "pod-admin:settings/review#github-push": () =>
    `${navHref("settings")}#${GITHUB_PUSH_ANCHOR}`,
  "pod-admin:code-host/connect": () => AGENTS_ACCESS_HREF,
  // Neither has a setting of its own here: the code-host card says where the
  // pod's GitHub connection stands, a missing Control Plane included.
  "pod-admin:settings/control-plane": () => AGENTS_ACCESS_HREF,
  "cp:mint-enabled": () => AGENTS_ACCESS_HREF,
  "pod-admin:settings/updates": () => navHref("updates"),
  "session:hand-off": (c) =>
    sessionPage(c, sessionRunAnchor(c.sessionId ?? c.target?.id ?? "")),
  "session:cancel": (c) => sessionPage(c, SESSION_CANCEL_ANCHOR),
  "session:open": (c) => sessionPage(c),
  "session:review": (c) => sessionPage(c),
  "proposal:review": (c) =>
    (c.target?.kind === "proposal" && objectPage("proposal", c.target.id)) ||
    reviewRow(c),
  "access-request:allow": (c) => {
    const id =
      c.ref ?? (c.target?.kind === "access-request" ? c.target.id : null);
    return id ? consolePath({ page: "accessRequest", id }) : reviewRow(c);
  },
  "invite:accept": (c) =>
    c.inviteToken ? inviteLinkPath(c.inviteToken) : reviewRow(c),
  // Pod admin converts nothing itself: the first of the listed entities.
  "goals:convert": (c) =>
    (c.entityId && objectPage("entity", c.entityId)) || navHref("entities"),
  "target:open": targetPage,
  // The pod sends only its own `/open/…` pages (`podLinkOf`).
  "link:open": (c) => c.link ?? reviewRow(c),
  // The decision's own page, where Accept is.
  "decision:accept": targetPage,
  "pod-admin:health": () => navHref("health"),
  "connections:open": () => navHref("sources"),
  "capabilities:updates": () => navHref("tools", { type: "capabilities" }),
};

/**
 * The pod admin page a door opens; null when its target cannot be resolved to
 * a page (no button is drawn then).
 */
export function needsYouDoorHref(
  door: NeedsYouDoor,
  c: DoorContext
): string | null {
  return DOOR_ROUTES[door](c);
}
