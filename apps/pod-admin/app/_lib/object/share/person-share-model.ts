/**
 * Share › Person, for a VIEW: the pure half (founder, 29 Dec 2026). Somebody on
 * this pod sees it live, anybody else gets a copy as it is now; the POD says
 * which (`shares.viewPerson`), never this code. What the section says, from
 * what the pod answered; no React, no reads. Its twin is `use-person-share.ts`.
 *
 * A failed read is a failure with Try again, never a guess of what would
 * happen.
 */

import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@synap-core/api-types";
import type { exportT } from "../export/copy";

type Out = inferRouterOutputs<AppRouter>["shares"];
/** What sharing the view with an address does, as the pod answered. */
export type ViewStanding = Out["viewPerson"];
export type ViewCopies = Out["listViewCopies"];
export type ViewCopyHolder = ViewCopies["people"][number];
type CopyPreview = Extract<ViewStanding, { mode: "copy" }>["copy"];

/** The copy this standing offers, if any. */
export const copyOf = (standing: ViewStanding): CopyPreview | null =>
  "copy" in standing ? standing.copy : null;

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** An address worth sending: the door's own shape check, trimmed. */
export function validEmail(raw: string): boolean {
  const email = raw.trim();
  return email.length <= 320 && EMAIL_SHAPE.test(email);
}

/** May this person share the view at all, and who has a copy of it. */
export type CopiesRead =
  | { state: "loading" }
  | { state: "failed" }
  | { state: "refused" }
  | { state: "read"; data: ViewCopies };

type ReadError = { data?: { code?: string } | null } | null;

export function copiesReadOf(input: {
  data: ViewCopies | undefined;
  error: ReadError;
}): CopiesRead {
  if (input.error?.data?.code === "FORBIDDEN") return { state: "refused" };
  if (input.error) return { state: "failed" };
  return input.data
    ? { state: "read", data: input.data }
    : { state: "loading" };
}

/** What is known of the address typed. `none`: nothing worth asking yet. */
export type StandingRead =
  | { state: "none" }
  | { state: "checking" }
  | { state: "failed" }
  /** Too many addresses asked about: the pod answers again later. */
  | { state: "often" }
  | { state: "read"; standing: ViewStanding };

export function standingReadOf(input: {
  typed: string;
  /** The address the pod was asked about: an older one answers nothing here. */
  asked: string;
  data: ViewStanding | undefined;
  error: ReadError;
}): StandingRead {
  if (!validEmail(input.typed)) return { state: "none" };
  if (input.typed.trim().toLowerCase() !== input.asked) {
    return { state: "checking" };
  }
  if (input.error?.data?.code === "TOO_MANY_REQUESTS") {
    return { state: "often" };
  }
  if (input.error) return { state: "failed" };
  return input.data
    ? { state: "read", standing: input.data }
    : { state: "checking" };
}

type Say = ReturnType<typeof exportT>;

const columnName = (column: CopyPreview["columns"][number], t: Say): string =>
  column.core ? t(`share.view.col.${column.core}`) : column.label;

/** What a copy holds, in sentences: said beside the button that sends it. */
export function copyWords(copy: CopyPreview, has: boolean, t: Say): string[] {
  return [
    ...(has ? [t("share.view.copy.again")] : []),
    `${t(copy.more ? "share.view.copy.rows.more" : "share.view.copy.rows", {
      rows: copy.rows,
    })} ${t("share.view.copy.columns", {
      columns: copy.columns.map((c) => columnName(c, t)).join(", "),
    })}`,
    ...(copy.leftOut.length > 0
      ? [t("share.view.copy.leftOut", { columns: copy.leftOut.join(", ") })]
      : []),
  ];
}

/** What sharing with `email` does, in sentences, before anything is pressed. */
export function standingWords(
  standing: ViewStanding,
  email: string,
  t: Say
): string[] {
  switch (standing.mode) {
    case "self":
      return [t("share.view.self")];
    case "copy":
      return [
        t(standing.here ? "share.view.copy.here" : "share.view.copy", {
          email,
        }),
      ];
    case "no_copy":
      return [
        standing.why === "type"
          ? t(
              standing.here
                ? "share.view.none.type.here"
                : "share.view.none.type",
              { email }
            )
          : t(`share.view.none.${standing.why}`),
      ];
    case "live": {
      const { rows } = standing;
      return [
        t("share.view.live", { email }),
        ...(rows && rows.of > 0 ? [liveRowsWords(rows, t)] : []),
        t("share.view.live.send"),
      ];
    }
    case "live_blocked": {
      const space = standing.space.name;
      return [
        t("share.view.blocked", { email, space }),
        // The whole space, not this view: said before the button that does it.
        standing.add
          ? t("share.view.blocked.reach", { space })
          : standing.admins.length > 0
            ? t("share.view.blocked.ask", {
                space,
                admins: standing.admins.join(", "),
              })
            : t("share.view.blocked.askAny", { space }),
      ];
    }
  }
}

function liveRowsWords(
  rows: { seen: number; of: number; more: boolean },
  t: Say
): string {
  if (rows.seen === 0) return t("share.view.live.zero");
  // All of the first rows is not all of them.
  if (rows.seen === rows.of && !rows.more) {
    return t("share.view.live.all", { of: rows.of });
  }
  return t(rows.more ? "share.view.live.some.more" : "share.view.live.some", {
    seen: rows.seen,
    of: rows.of,
  });
}

export type ViewShareFailure = "changed" | "notAllowed" | "often" | "unsure";

/** Why an act did not go: the pod refused (nothing was done), or no answer came. */
export function viewShareFailureOf(error: unknown): ViewShareFailure {
  const code = (error as ReadError)?.data?.code;
  if (code === "FORBIDDEN") return "notAllowed";
  if (code === "TOO_MANY_REQUESTS") return "often";
  return code === "CONFLICT" ||
    code === "BAD_REQUEST" ||
    code === "PRECONDITION_FAILED" ||
    code === "NOT_FOUND"
    ? "changed"
    : "unsure";
}

/** The person invite page's path for a token (shown ONCE, never stored). */
export function inviteLinkPath(token: string): string {
  return `/invite/${encodeURIComponent(token)}`;
}
