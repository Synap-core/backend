/**
 * What the invite page says, derived from what the pod answered — pure, so the
 * mapping is tested without a browser (`invite-outcome.test.ts`).
 *
 * Two doors accept an invite: `workspaces.acceptInvite` (tRPC, an existing
 * account) and `POST /api/hub/setup/accept-invite` (REST, a new account).
 * They refuse the same things with different shapes; both land on the SAME
 * page states here, so a dead or spent invite reads as "no longer valid", not
 * as a red banner holding a server sentence.
 */
import {
  humanizeToken,
  nounInSentence,
  resolveObjectNoun,
} from "@synap-core/types/vocabulary";
import { readableError } from "../../../lib/format";

export interface InviteSubject {
  type: "workspace" | "pod" | "project" | "page";
  inviterName: string;
  role: string;
  workspaceName?: string;
  /** A pod invite: the spaces accepting gets them into, by name. */
  spaceNames?: string[] | null;
  /** A record shared by email (`project`): its title, when it has one. */
  resourceTitle?: string | null;
  /** A record shared by email: where it opens once accepted. */
  resource?: SharedRecord | null;
  /** One page shared by name (`page`): the share it opens. */
  shareId?: string;
}

/** The record a person invite names (`previewInvite` of type `project`). */
export interface SharedRecord {
  type: "entity" | "document" | "view";
  id: string;
}

/**
 * Where a guest lands after accepting a person invite: the signed-in object
 * page (`/open/<type>/<id>`), which re-checks access as them.
 */
export function sharedRecordHref(record: SharedRecord): string {
  return `/open/${record.type}/${encodeURIComponent(record.id)}`;
}

/**
 * Where accepting takes a person who was sent something to READ: the record,
 * or the page shared with them by name. Null for an invite to join.
 */
export function readerLanding(
  subject: Pick<InviteSubject, "type" | "resource" | "shareId">
): string | null {
  if (subject.type === "page" && subject.shareId) {
    return `/shared/${encodeURIComponent(subject.shareId)}`;
  }
  return subject.type === "project" && subject.resource
    ? sharedRecordHref(subject.resource)
    : null;
}

/** Something sent to read, never a place to join. */
function isToRead(subject: Pick<InviteSubject, "type">): boolean {
  return subject.type === "project" || subject.type === "page";
}

/** The record in running text: its title in quotes, else "something". */
function sharedRecordName(
  subject: Pick<InviteSubject, "resourceTitle">
): string {
  return subject.resourceTitle ? `“${subject.resourceTitle}”` : "something";
}

/**
 * Where an attempt to accept ended when it did not succeed. `retry` keeps the
 * form and shows `message` (what failed, in words) beside the same action.
 */
export type AcceptRefusal =
  | { kind: "not-found" }
  | { kind: "expired" }
  | { kind: "wrong-account" }
  | { kind: "account-exists" }
  | { kind: "retry"; message: string };

/** The role in running text: "editor", never the raw token. */
export function roleInSentence(role: string): string {
  return nounInSentence(humanizeToken(role));
}

/**
 * An ownership invite ("Change the owner"): the pod's ONE rule
 * (`isOwnershipInvite`, `@synap-core/types/console`), read by the accept door
 * too, applied to the two fields the preview answers.
 */
export { isOwnershipInvite as isOwnershipSubject } from "@synap-core/types/console";

/** "Join "Studio"" / "Join this pod": what the person is being asked to join. */
export function inviteTitle(subject: InviteSubject): string {
  if (isToRead(subject)) {
    return subject.resourceTitle
      ? `Open ${subject.resourceTitle}`
      : "Open what was shared with you";
  }
  return subject.type === "workspace" && subject.workspaceName
    ? `Join ${subject.workspaceName}`
    : "Join this pod";
}

/** "Alice invited you to the space Studio as editor." */
export function inviteLine(subject: InviteSubject): string {
  if (isToRead(subject)) {
    return `${subject.inviterName} shared ${sharedRecordName(subject)} with you. You can read it; you can’t change it.`;
  }
  const space = nounInSentence(resolveObjectNoun("workspace"));
  const what =
    subject.type === "workspace" && subject.workspaceName
      ? `the ${space} ${subject.workspaceName}`
      : "this pod";
  return `${subject.inviterName} invited you to ${what} as ${roleInSentence(subject.role)}.`;
}

/**
 * A pod invite: the spaces the person gets into, or that there is none yet.
 * Null for any other invite, and when the pod did not say.
 */
export function inviteSpacesLine(
  subject: Pick<InviteSubject, "type" | "spaceNames">
): string | null {
  if (subject.type !== "pod" || !subject.spaceNames) return null;
  return subject.spaceNames.length > 0
    ? `You get into: ${subject.spaceNames.join(", ")}.`
    : "You join the pod first; its people then invite you to their spaces.";
}

/** The Done headline: what was joined, and where. */
export function joinedHeadline(
  subject: Pick<InviteSubject, "type" | "workspaceName" | "resourceTitle">,
  podHost: string | undefined
): string {
  if (isToRead(subject)) {
    return `You can now read ${sharedRecordName(subject)}`;
  }
  const where = podHost ?? "this pod";
  return subject.type === "workspace" && subject.workspaceName
    ? `You joined ${subject.workspaceName} on ${where}`
    : `You joined ${where}`;
}

/** The confirm step's one button: accepting is a click (a POST), never the page load. */
export function acceptLabel(subject: Pick<InviteSubject, "type">): string {
  return isToRead(subject) ? "Accept and open" : "Accept and join";
}

const RETRY_GENERIC =
  "We could not accept the invitation just now. Try again in a moment.";
const RETRY_UNREACHABLE =
  "We could not reach this pod. Check your connection and try again.";

/** A refusal from `workspaces.acceptInvite` (a tRPC client error). */
export function acceptInviteRefusal(err: unknown): AcceptRefusal {
  const e = err as { data?: { code?: string } | null; message?: string };
  const code = e?.data?.code;
  if (code === "NOT_FOUND") return { kind: "not-found" };
  if (code === "BAD_REQUEST" && /expired/i.test(e.message ?? "")) {
    return { kind: "expired" };
  }
  if (code === "FORBIDDEN") return { kind: "wrong-account" };
  // No answer at all: the request never reached the pod.
  if (!code) return { kind: "retry", message: RETRY_UNREACHABLE };
  return { kind: "retry", message: RETRY_GENERIC };
}

/**
 * A refusal from `POST /setup/accept-invite`. `status` null = the request
 * never got an answer (network). `body` is the parsed JSON, when there was one.
 */
export function createAccountRefusal(
  status: number | null,
  body: { error?: string; code?: string } | null
): AcceptRefusal {
  if (status === null) return { kind: "retry", message: RETRY_UNREACHABLE };
  if (status === 409 && body?.code === "ACCOUNT_EXISTS") {
    return { kind: "account-exists" };
  }
  if (status === 404) return { kind: "not-found" };
  if (status === 410) return { kind: "expired" };
  if (status === 403) return { kind: "wrong-account" };
  // A 400 names the field the person can fix (e.g. the password rule).
  const said = readableError(body?.error);
  if (status === 400 && said) {
    return { kind: "retry", message: said };
  }
  return {
    kind: "retry",
    message:
      "We could not create your account just now. Try again in a moment.",
  };
}
