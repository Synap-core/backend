/**
 * Who a web page is shared with BY NAME, as state: pure (no React, no
 * reads). What it reads is `shares.listPageShares`; what a share did is
 * `shares.sharePage` (`services/sharing/page-share.ts` on the pod).
 *
 * The person gets ONE version of the page, frozen, and nothing else: never the
 * page's document, nor the document it was made from.
 */

import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@synap-core/api-types";
import { isShownChanged } from "./page-sending-model";

type Out = inferRouterOutputs<AppRouter>["shares"];
export type PageShareListing = Out["listPageShares"];
export type PagePerson = PageShareListing["people"][number];

/** People shown before "Show all": the panel's fullest state keeps to 15 controls. */
export const PEOPLE_SHOWN = 2;

export type PeopleRead =
  /** Not asked yet, or not a web page. */
  | { state: "idle" }
  | { state: "loading" }
  | { state: "failed" }
  /** The pod said who may: this person may not, or the page is in no space. */
  | { state: "refused"; why: "notAllowed" | "noSpace" }
  | { state: "read"; data: PageShareListing };

/** A refused read is an answer, never a failure to try again. */
export function peopleReadOf(input: {
  asked: boolean;
  data: PageShareListing | undefined;
  error: { data?: { code?: string } | null } | null;
}): PeopleRead {
  if (!input.asked) return { state: "idle" };
  const code = input.error?.data?.code;
  if (code === "FORBIDDEN") return { state: "refused", why: "notAllowed" };
  // Asked for a page only: what it lacks is a space.
  if (code === "BAD_REQUEST") return { state: "refused", why: "noSpace" };
  if (input.error) return { state: "failed" };
  return input.data
    ? { state: "read", data: input.data }
    : { state: "loading" };
}

/**
 * The end date typed in the form (`YYYY-MM-DD`): that whole day still counts,
 * in the sharer's own time. `past` is refused here, in words, before the pod
 * would (it refuses it too, and checks the date on every open).
 */
export function endDateOf(
  day: string,
  now: number
): { ok: true; at: Date | null } | { ok: false } {
  if (day === "") return { ok: true, at: null };
  const [, y, m, d] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day) ?? [];
  if (!y) return { ok: false };
  const at = new Date(Number(y), Number(m) - 1, Number(d), 23, 59, 59, 999);
  return at.getTime() > now ? { ok: true, at } : { ok: false };
}

/** The end date the person at this address has now, when it is still ahead. */
export function heldEndOf(
  email: string,
  people: readonly PagePerson[],
  now: number
): Date | null {
  const held = personAt(email, people)?.expiresAt;
  const at = held ? new Date(held) : null;
  return at && at.getTime() > now ? at : null;
}

/** The person already on the list under this address, as the pod keeps it. */
export function personAt(
  email: string,
  people: readonly PagePerson[]
): PagePerson | null {
  const address = email.trim().toLowerCase();
  return people.find((p) => p.email === address) ?? null;
}

/**
 * The end date an invitation carries. None typed for somebody who already has
 * one: theirs is kept, since the pod reads "none" as "no end any more", unless
 * no end was asked for.
 */
export function endDateToSend(input: {
  typed: Date | null;
  held: Date | null;
  noEnd: boolean;
}): Date | null {
  return input.typed ?? (input.noEnd ? null : input.held);
}

type PersonInvite = Exclude<Out["sharePage"], { status: "proposed" }>["person"];
/** What sharing a page, or a copy of a view (which has no end date), answered. */
type SharedAnswer =
  | { status: "proposed"; proposalId: string }
  | {
      status: "created" | "updated" | "exists";
      email: string;
      person: PersonInvite;
      expiresAt?: Date | string | null;
    };
/** What the pod knows of an email it can't say went. */
export type InviteMailIssue = NonNullable<PersonInvite["emailIssue"]>;

/** What the last invitation, or the last new version sent, came to. */
export type PageInvite =
  /** The email went. The link stays reachable: an email can land in spam. */
  | { kind: "emailed"; email: string; token: string | null }
  /**
   * No email is known to have gone: the link is here, once. `issue`: this pod
   * can't send, nobody answered (it may still arrive), or it did not go.
   * `token: null` = not handed out.
   * `until`: the day it stops, with the invitation or with their access.
   */
  | {
      kind: "copyLink";
      issue: InviteMailIssue;
      email: string;
      token: string | null;
      until: Date | null;
    }
  | { kind: "alreadyInvited"; email: string }
  | { kind: "joined"; email: string }
  | { kind: "proposed"; email: string };

export function pageInviteOf(result: SharedAnswer, email: string): PageInvite {
  if (result.status === "proposed") return { kind: "proposed", email };
  const { person } = result;
  switch (person.status) {
    case "joined":
      return { kind: "joined", email: result.email };
    case "already_invited":
      return { kind: "alreadyInvited", email: result.email };
    case "invited":
      return person.emailSent
        ? {
            kind: "emailed",
            email: result.email,
            token: person.token ?? null,
          }
        : {
            kind: "copyLink",
            issue: person.emailIssue ?? "not_sent",
            email: result.email,
            token: person.token ?? null,
            until: earliest(person.expiresAt, result.expiresAt ?? null),
          };
  }
}

const earliest = (...ends: (Date | string | null)[]): Date | null => {
  const at = ends.flatMap((d) => (d ? [new Date(d).getTime()] : []));
  return at.length > 0 ? new Date(Math.min(...at)) : null;
};

export type PeopleFailure =
  /** The page could not be read first, or has no version: nothing was asked. */
  | "notRead"
  /** The page is not what was shown any more: nothing was sent. */
  | "pageChanged"
  /** The page has changes no version holds, and they could not be saved. */
  | "notSaved"
  | "noVersion"
  /** The pod refused, and said why: nothing was done. */
  | "changed"
  | "policy"
  | "notAllowed"
  | "version"
  | "ended"
  | "email"
  | "until"
  /** No answer, or a fault: it may have been done all the same. */
  | "unsure";

/**
 * The pod's own words, for the refusals that share one code
 * (`services/sharing/page-share.ts`; the model's test holds them equal).
 */
export const REFUSAL_WORDS = {
  policy: "does not let its documents be shared with people outside it",
  version: "This version has nothing to show",
  otherVersion: "This version is not one of this page's",
  ended: "This share is past its date",
  email: "is not an email address",
  until: "expiresAt must be in the future",
} as const;

/** Why an act did not land; "nothing was done" only when the pod refused it. */
export function peopleFailureOf(error: unknown): PeopleFailure {
  const e = error as {
    message?: string;
    data?: { code?: string } | null;
  } | null;
  const said = (words: string) => (e?.message ?? "").includes(words);
  switch (e?.data?.code) {
    // The list moved under it.
    case "CONFLICT":
      return isShownChanged(error) ? "pageChanged" : "changed";
    case "NOT_FOUND":
      return "changed";
    case "FORBIDDEN":
      return said(REFUSAL_WORDS.policy) ? "policy" : "notAllowed";
    case "BAD_REQUEST":
      if (said(REFUSAL_WORDS.version) || said(REFUSAL_WORDS.otherVersion))
        return "version";
      if (said(REFUSAL_WORDS.ended)) return "ended";
      if (said(REFUSAL_WORDS.until)) return "until";
      // Refused by the door's input check, or by the pod: the address.
      if (said(REFUSAL_WORDS.email) || said('"email"')) return "email";
      return "unsure";
    default:
      return "unsure";
  }
}

/** What a row says of its person: `blocked` = the space's sharing is off. */
export type PersonStanding = PagePerson["status"] | "blocked";

/** The pod refuses every open while the space shares with nobody outside. */
export function standingOf(
  person: Pick<PagePerson, "status">,
  allowed: boolean
): PersonStanding {
  return allowed || person.status === "expired" ? person.status : "blocked";
}

/** People a page is shared with by name: who opens it now, who has yet to join. */
export interface PeopleCount {
  joined: number;
  invited: number;
}
export const NO_PEOPLE: PeopleCount = { joined: 0, invited: 0 };

/** How many of each; null when the pod did not say (never "nobody"). */
export function peopleCountOf(read: PeopleRead): PeopleCount | null {
  // A page reaches people by name only from a space, and never leaves one.
  if (read.state === "refused" && read.why === "noSpace") return NO_PEOPLE;
  if (read.state !== "read") return null;
  const { people, allowed } = read.data;
  const count = (standing: PersonStanding) =>
    people.filter((p) => standingOf(p, allowed) === standing).length;
  return { joined: count("joined"), invited: count("invited") };
}
