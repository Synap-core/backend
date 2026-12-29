/**
 * Share › Person: the pure half (founder, 21 Dec 2026). What the section
 * shows, from what was read and what was sent; no React, no reads. Its
 * twin is `person-section.tsx`.
 *
 * ONE person, ONE view: `shares.share` with audience `guest` and an
 * `inviteEmail`, anchored on the view's OWN project (`views.projectId`).
 * A view with no project has no anchor, and the section says so: it never
 * picks a project for the person. A failed read is a failure with Try
 * again, never an empty list.
 */

import type { InviteMailIssue } from "./page-people-model";

export const PERSON_LIST_CAP = 3;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** An address worth sending: the door's own shape check, trimmed. */
export function validEmail(raw: string): boolean {
  const email = raw.trim();
  return email.length <= 320 && EMAIL_SHAPE.test(email);
}

export type PersonViewRead =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "failed" }
  | { state: "read"; projectId: string | null };

export interface PersonRow {
  key: string;
  name: string;
  status: "joined" | "invited";
}

export type PersonListRead =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "failed" }
  | { state: "read"; people: PersonRow[]; truncated: boolean };

export type PersonRefusal =
  "pinned" | "notAllowed" | "policy" | "email" | "other";

export type PersonOutcome =
  | { kind: "sent"; email: string }
  /** `why`: the pod's own detail, only for an email that did not go. */
  | {
      kind: "copyLink";
      email: string;
      token: string | null;
      issue: InviteMailIssue;
      why: string;
    }
  | { kind: "alreadyInvited"; email: string }
  | { kind: "alreadyMember"; email: string }
  | { kind: "proposed"; email: string };

export type PersonSend =
  | { state: "idle" }
  | { state: "invalid" }
  | { state: "sending" }
  | { state: "done"; outcome: PersonOutcome }
  | { state: "refused"; reason: PersonRefusal }
  | { state: "failed" };

export type PersonSectionView =
  | { kind: "checking" }
  | { kind: "unread" }
  | { kind: "noProject" }
  | {
      kind: "form";
      send: PersonSend;
      list: PersonListRead;
      shown: PersonRow[];
      more: number;
    };

export function personSectionView(input: {
  opened: boolean;
  view: PersonViewRead;
  list: PersonListRead;
  send: PersonSend;
}): PersonSectionView {
  const { opened, view, list, send } = input;
  if (!opened || view.state === "idle" || view.state === "loading")
    return { kind: "checking" };
  if (view.state === "failed") return { kind: "unread" };
  if (!view.projectId) return { kind: "noProject" };
  const people = list.state === "read" ? list.people : [];
  return {
    kind: "form",
    send,
    list,
    shown: people.slice(0, PERSON_LIST_CAP),
    more: Math.max(0, people.length - PERSON_LIST_CAP),
  };
}

/** Why the door refused, from a tRPC error (its code and the core's words). */
export function refusalOf(error: unknown): PersonRefusal {
  const e = error as
    { message?: string; data?: { code?: string } } | null | undefined;
  const message = (e?.message ?? "").toLowerCase();
  if (message.includes("pinned to another project")) return "pinned";
  if (message.includes("exposure policy")) return "policy";
  if (message.includes("not an email")) return "email";
  if (e?.data?.code === "FORBIDDEN") return "notAllowed";
  return "other";
}

/** What `shares.share` did about the person (the core's `ShareResult`). */
export function outcomeOf(
  result: unknown,
  email: string
): PersonOutcome | null {
  const r = result as {
    status?: string;
    invite?: {
      status?: string;
      emailSent?: boolean;
      emailError?: string | null;
      emailIssue?: InviteMailIssue | null;
      token?: string;
    };
  } | null;
  if (!r) return null;
  if (r.status === "proposed") return { kind: "proposed", email };
  const invite = r.invite;
  if (!invite) return null;
  if (invite.status === "already_member")
    return { kind: "alreadyMember", email };
  if (invite.status === "already_invited")
    return { kind: "alreadyInvited", email };
  if (invite.emailSent) return { kind: "sent", email };
  const issue = invite.emailIssue ?? "not_sent";
  return {
    kind: "copyLink",
    email,
    token: invite.token ?? null,
    issue,
    why: issue === "not_sent" ? (invite.emailError ?? "") : "",
  };
}

/** The person invite page's path for a token (shown ONCE, never stored). */
export function inviteLinkPath(token: string): string {
  return `/invite/${encodeURIComponent(token)}`;
}
