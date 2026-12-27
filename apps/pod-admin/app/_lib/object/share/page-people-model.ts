/**
 * Who a made page is shared with BY NAME, as state: pure (no React, no
 * reads). What it reads is `shares.listPageShares`; what a share did is
 * `shares.sharePage` (`services/sharing/page-share.ts` on the pod).
 *
 * The person gets ONE version of the page, frozen, and nothing else: never the
 * page's document, nor the document it was made from.
 */

import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@synap-core/api-types";

type Out = inferRouterOutputs<AppRouter>["shares"];
export type PageShareListing = Out["listPageShares"];
export type PagePerson = PageShareListing["people"][number];

/** People shown before "Show all". */
export const PEOPLE_SHOWN = 3;

export type PeopleRead =
  /** Not asked yet, or not a made page. */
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
  // A page the pod just made is always a page: what it lacks is a space.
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

/**
 * The end date an invitation carries. None typed for somebody who already has
 * one: theirs is kept, since the pod reads "none" as "no end any more".
 */
export function endDateToSend(
  typed: Date | null,
  email: string,
  people: readonly PagePerson[],
  now: number
): Date | null {
  if (typed) return typed;
  const held = people.find((p) => p.email === email.toLowerCase())?.expiresAt;
  const at = held ? new Date(held) : null;
  return at && at.getTime() > now ? at : null;
}

/** What the last invitation came to. */
export type PageInvite =
  | { kind: "emailed"; email: string }
  /** No email went: the link is here, once. `token: null` = not handed out. */
  | { kind: "copyLink"; email: string; token: string | null }
  | { kind: "alreadyInvited"; email: string }
  | { kind: "joined"; email: string }
  | { kind: "proposed"; email: string };

export function pageInviteOf(
  result: Out["sharePage"],
  email: string
): PageInvite {
  if (result.status === "proposed") return { kind: "proposed", email };
  const { person } = result;
  switch (person.status) {
    case "joined":
      return { kind: "joined", email: result.email };
    case "already_invited":
      return { kind: "alreadyInvited", email: result.email };
    case "invited":
      return person.emailSent
        ? { kind: "emailed", email: result.email }
        : {
            kind: "copyLink",
            email: result.email,
            token: person.token ?? null,
          };
  }
}

export type PeopleFailure = "changed" | "noVersion" | "invite" | "act";

/** Why an act did not land. `changed`: the list moved under it. */
export function peopleFailureOf(
  error: unknown,
  act: "invite" | "act"
): PeopleFailure {
  const code = (error as { data?: { code?: string } | null } | null)?.data
    ?.code;
  return code === "CONFLICT" || code === "NOT_FOUND" ? "changed" : act;
}

/**
 * How many people can open the page now, joined or with an open invitation;
 * null when the pod did not say (never "nobody").
 */
export function peopleWhoCanOpen(read: PeopleRead): number | null {
  return read.state === "read"
    ? read.data.people.filter(
        (p) => p.status === "joined" || p.status === "invited"
      ).length
    : null;
}
