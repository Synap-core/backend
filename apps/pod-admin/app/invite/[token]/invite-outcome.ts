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
import { ambientCatalogLocale } from "@synap-core/types/i18n";
import {
  nounInSentence,
  nounParams,
  resolveMemberRoleLabel,
  resolveNoun,
} from "@synap-core/types/vocabulary";
import {
  formatRelative,
  formatTimestamp,
  readableError,
} from "../../../lib/format";
import { inviteT } from "./copy";

export interface InviteSubject {
  type: "workspace" | "pod" | "project" | "page";
  inviterName: string;
  role: string;
  workspaceName?: string;
  /** A pod invite: the spaces accepting gets them into, by name. */
  spaceNames?: string[] | null;
  /** The same spaces, each with what the person may do there. */
  spaces?: GivenSpace[] | null;
  /** A record shared by email (`project`): its title, when it has one. */
  resourceTitle?: string | null;
  /** A record shared by email: where it opens once accepted. */
  resource?: SharedRecord | null;
  /** One page shared by name (`page`): the share it opens. */
  shareId?: string;
}

export interface GivenSpace {
  name: string;
  role: string;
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
  const t = inviteT();
  return subject.resourceTitle
    ? t("invite.quoted", { title: subject.resourceTitle })
    : t("invite.something");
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

/**
 * The role in running text: "editor" / "éditeur", never the raw token. A role
 * the vocabulary has no word for (a custom one) keeps its humanized name.
 */
export function roleInSentence(role: string): string {
  return nounInSentence(resolveMemberRoleLabel(role));
}

/**
 * An ownership invite ("Change the owner"): the pod's ONE rule
 * (`isOwnershipInvite`, `@synap-core/types/console`), read by the accept door
 * too, applied to the two fields the preview answers.
 */
export { isOwnershipInvite as isOwnershipSubject } from "@synap-core/types/console";

/** "Join "Studio"" / "Join this pod": what the person is being asked to join. */
export function inviteTitle(subject: InviteSubject): string {
  const t = inviteT();
  if (isToRead(subject)) {
    return subject.resourceTitle
      ? t("invite.open.title", { title: subject.resourceTitle })
      : t("invite.open.untitled");
  }
  return subject.type === "workspace" && subject.workspaceName
    ? t("invite.join.title", { name: subject.workspaceName })
    : t("invite.join.thisPod");
}

/** "Alice invited you to the space Studio as editor." */
export function inviteLine(subject: InviteSubject): string {
  const t = inviteT();
  const inviter = subject.inviterName;
  if (isToRead(subject)) {
    return t("invite.open.line", { inviter, what: sharedRecordName(subject) });
  }
  const role = roleInSentence(subject.role);
  return subject.type === "workspace" && subject.workspaceName
    ? t("invite.join.spaceLine", {
        ...nounParams(resolveNoun("workspace")),
        inviter,
        name: subject.workspaceName,
        role,
      })
    : hasMixedRights(subject)
      ? t("invite.join.podLineOnly", { inviter })
      : t("invite.join.podLine", { inviter, role });
}

const isViewOnly = (space: GivenSpace) => space.role === "viewer";

/** Some spaces to change, others only to read: no one role says it. */
function hasMixedRights(subject: Pick<InviteSubject, "spaces">): boolean {
  const spaces = subject.spaces ?? [];
  return spaces.some(isViewOnly) && !spaces.every(isViewOnly);
}

/**
 * A pod invite's spaces in running text, the ones only to read marked when the
 * others are not. Null when the pod did not say.
 */
function spacesInWords(
  subject: Pick<InviteSubject, "spaceNames" | "spaces">
): string | null {
  const t = inviteT();
  if (!hasMixedRights(subject)) {
    const names = subject.spaces?.map((s) => s.name) ?? subject.spaceNames;
    return names ? names.join(", ") : null;
  }
  return (subject.spaces ?? [])
    .map((space) =>
      isViewOnly(space)
        ? t("invite.spaces.viewOnly", { name: space.name })
        : space.name
    )
    .join(", ");
}

/**
 * A pod invite: the spaces the person gets into, or that there is none yet.
 * Null for any other invite, and when the pod did not say.
 */
export function inviteSpacesLine(
  subject: Pick<InviteSubject, "type" | "spaceNames" | "spaces">
): string | null {
  const names = subject.type === "pod" ? spacesInWords(subject) : null;
  if (names === null) return null;
  const t = inviteT();
  return names ? t("invite.spaces.some", { names }) : t("invite.spaces.none");
}

/** The Done screen: the spaces the person is now in, or that there is none. */
export function givenSpacesLine(
  subject: Pick<InviteSubject, "type" | "spaceNames" | "spaces" | "inviterName">
): string | null {
  const names = subject.type === "pod" ? spacesInWords(subject) : null;
  if (names === null) return null;
  const t = inviteT();
  if (!names) {
    return subject.inviterName
      ? t("done.gaveNone", { inviter: subject.inviterName })
      : t("done.gaveNoneYet");
  }
  return subject.spaces?.some(isViewOnly)
    ? t("done.gaveOpen", { names })
    : t("done.gave", { names });
}

/** The Done headline: what was joined, and where. */
export function joinedHeadline(
  subject: Pick<InviteSubject, "type" | "workspaceName" | "resourceTitle">,
  podHost: string | undefined
): string {
  const t = inviteT();
  if (isToRead(subject)) {
    return t("invite.joined.read", { what: sharedRecordName(subject) });
  }
  const where = podHost ?? t("owner.thisPod");
  return subject.type === "workspace" && subject.workspaceName
    ? t("invite.joined.space", { name: subject.workspaceName, where })
    : t("invite.joined.pod", { where });
}

/** The confirm step's one button: accepting is a click (a POST), never the page load. */
export function acceptLabel(subject: Pick<InviteSubject, "type">): string {
  const t = inviteT();
  return isToRead(subject) ? t("invite.accept.open") : t("invite.accept.join");
}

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
  if (!code)
    return { kind: "retry", message: inviteT()("refusal.unreachable") };
  return { kind: "retry", message: inviteT()("refusal.generic") };
}

/**
 * A refusal from `POST /setup/accept-invite`. `status` null = the request
 * never got an answer (network). `body` is the parsed JSON, when there was one.
 */
export function createAccountRefusal(
  status: number | null,
  body: { error?: string; code?: string } | null
): AcceptRefusal {
  if (status === null)
    return { kind: "retry", message: inviteT()("refusal.unreachable") };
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
    message: inviteT()("refusal.createFailed"),
  };
}

/** Stands for the relative part while the line is built (never shown). */
const MARK = "\u0001";

/**
 * The expiry line under the invite's title, in the reader's language: "Expires
 * in 2d · 27 Dec, 14:00" / « Expire dans 2 j · 27 déc., 14:00 ». Split around
 * the relative part so the page can wrap it in `<time>`. Past tense once the
 * deadline has crossed on a page left open, never "in 0m". Null for a date
 * that does not parse.
 */
export function inviteExpiryParts(
  expiresAt: Date | string,
  now: number = Date.now()
): {
  expired: boolean;
  iso: string;
  before: string;
  when: string;
  after: string;
} | null {
  const at = new Date(expiresAt);
  if (Number.isNaN(at.getTime())) return null;
  const t = inviteT();
  const locale = ambientCatalogLocale();
  const msLeft = at.getTime() - now;
  const expired = msLeft <= 0;
  const when =
    msLeft > 0 && msLeft < 60_000
      ? t("invite.underAMinute")
      : formatRelative(at);
  const date = formatTimestamp(at, locale === "en" ? undefined : locale);
  const line = t(expired ? "invite.expired" : "invite.expires", {
    when: MARK,
    date,
  });
  const [before = "", after = ""] = line.split(MARK);
  return { expired, iso: at.toISOString(), before, when, after };
}
