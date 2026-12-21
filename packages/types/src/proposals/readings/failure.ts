/**
 * THE reading of a failed request's handling (founder, 3 Dec 2026, decision
 * A1 of the errors design): who fixes it now, in the words every surface
 * draws, and the ONE action a person has when it is theirs.
 *
 * It reads the stamp the pod writes beside the failure
 * (`data.failure.handling`, `../failure-handling.ts`) and nothing else:
 *
 *   - `sent_back` — the AI that asked was told why and fixes it:
 *                   "There was a problem: sent back to Claude to fix" · "2 min
 *                   ago". No action: approving now would only fail again.
 *   - `retrying`  — the pod tries again on its own (decision A5): "Try 2 of
 *                   3, next in 9m". No action.
 *   - `needs_you` — the person acts, with ONE action ("Needs you: try it
 *                   again"), and why it came to them when that is news
 *                   ("Claude couldn’t fix it twice", "Tried 3 times on its
 *                   own", "It goes ahead by itself once it is connected").
 *
 * `null` when the row is not a failed approval, or carries no stamp: a
 * surface then draws the failure as it did before (a decision).
 *
 * Pure and React-Native-safe: only this package's leaves.
 */

import { ambientCatalogLocale } from "../../i18n/ambient.js";
import type { Locale } from "../../i18n/index.js";
import { formatRelative, formatUntil } from "../../value-format/dates.js";
import { proposalsT } from "../copy.js";
import {
  FAILURE_RETRY_ATTEMPTS,
  effectiveFailureOwner,
  readFailureHandling,
  type FailureHandling,
  type FailureHandlingOwner,
} from "../failure-handling.js";

/** What the person can do when the failure is theirs. One, never two. */
export const FAILURE_HANDLING_ACTIONS = [
  "try_again",
  "connect",
  "dismiss",
] as const;
export type FailureHandlingAction = (typeof FAILURE_HANDLING_ACTIONS)[number];

/** Classes a plain second try can clear: the cause was not the request. */
const RETRYABLE = new Set(["transient", "rate_limited", "unknown"]);
/** Classes a connection clears: the person connects, then it can go. */
const CONNECT = new Set(["auth", "no_connection", "not_connected"]);

/**
 * The person's one action for a failure that is theirs:
 *   - a connection is missing or refused → connect;
 *   - a temporary or unexplained failure → try again;
 *   - the AI could not fix it twice, or cannot be reached any more, or
 *     nothing a person does makes it apply (a permission, a target gone,
 *     do not contact) → dismiss.
 */
export function failureHandlingAction(
  handling: Pick<FailureHandling, "why" | "errorClass">
): FailureHandlingAction {
  if (handling.why === "loop_cap") return "dismiss";
  const cls = handling.errorClass ?? "";
  if (CONNECT.has(cls)) return "connect";
  if (RETRYABLE.has(cls)) return "try_again";
  return "dismiss";
}

export interface FailureHandlingView {
  state: "sent_back" | "retrying" | "needs_you";
  owner: FailureHandlingOwner;
  /** `progress` while someone else fixes it; `attention` when it is yours. */
  tone: "progress" | "attention";
  /** The state line ("There was a problem: sent back to Claude to fix"). */
  line: string;
  /** How long ago the pod decided it ("2 min ago"); '' when unknown. */
  since: string;
  /** Why it came to the person, when that is news; else null. */
  note: string | null;
  /** The person's one action; null while someone else holds it. */
  action: FailureHandlingAction | null;
  /** That action's button words. */
  actionLabel: string | null;
}

export interface FailureHandlingRow {
  status?: string | null;
  /** The stored envelope (`proposals.data`). */
  data?: unknown;
  /** The filing session's status, when read (see `effectiveFailureOwner`). */
  sessionStatus?: string | null;
}

const named = (name: string | null | undefined): string | null =>
  typeof name === "string" && name.trim() ? name.trim() : null;

/** The handling of a failed request, as every surface draws it. */
export function failureHandlingView(
  row: FailureHandlingRow,
  opts: {
    /** The name of the AI that asked (`agentActorName`); content, as written. */
    agentName?: string | null;
    now?: number;
    locale?: Locale;
  } = {}
): FailureHandlingView | null {
  if ((row.status ?? "").trim().toLowerCase() !== "approval_failed") {
    return null;
  }
  const handling = readFailureHandling(row.data);
  if (!handling) return null;
  // The line and its time in ONE language: the caller's, else the ambient
  // catalog locale the translator falls back to.
  const locale = opts.locale ?? ambientCatalogLocale();
  const t = proposalsT(locale);
  const agent = named(opts.agentName);
  const since = formatRelative(handling.at, opts.now ?? Date.now(), {
    locale,
  });
  const owner = effectiveFailureOwner(
    handling,
    opts.now ?? Date.now(),
    row.sessionStatus
  );
  // Handed back to an AI whose session ended: it reads as the person's, said
  // as "no longer working on this" (the stamp itself is not rewritten).
  const why: FailureHandling["why"] =
    handling.owner === "ai" && owner === "person"
      ? "unreachable"
      : handling.why;
  if (owner === "ai") {
    return {
      state: "sent_back",
      owner: "ai",
      tone: "progress",
      line: agent
        ? t("proposals.failure.sentBack", { agent })
        : t("proposals.failure.sentBackUnnamed"),
      since,
      note: null,
      action: null,
      actionLabel: null,
    };
  }
  if (owner === "system") {
    const max = handling.maxAttempts ?? FAILURE_RETRY_ATTEMPTS;
    return {
      state: "retrying",
      owner: "system",
      tone: "progress",
      line: t("proposals.failure.retrying"),
      since,
      note:
        handling.attempt !== undefined && handling.nextAt
          ? t("proposals.failure.retryingAttempt", {
              attempt: String(handling.attempt),
              max: String(max),
              when: formatUntil(handling.nextAt, opts.now ?? Date.now(), {
                locale,
              }),
            })
          : null,
      action: null,
      actionLabel: null,
    };
  }
  const action = failureHandlingAction({ ...handling, why });
  // Handed back to an AI that is gone, for a request only a fresh change can
  // fix (the item changed, or the request was invalid): Try again would fail
  // the same way, so the one action stays Dismiss, said in one line.
  const staleRequest =
    why === "unreachable" &&
    (handling.errorClass === "conflict" ||
      handling.errorClass === "validation");
  const note = staleRequest
    ? t("proposals.failure.why.changedSince")
    : why === "loop_cap"
      ? agent
        ? t("proposals.failure.why.loop_cap", { agent })
        : t("proposals.failure.why.loop_capUnnamed")
      : why === "unreachable"
        ? agent
          ? t("proposals.failure.why.unreachable", { agent })
          : t("proposals.failure.why.unreachableUnnamed")
        : why === "retries_done"
          ? t("proposals.failure.why.retries_done", {
              max: handling.maxAttempts ?? FAILURE_RETRY_ATTEMPTS,
            })
          : why === "awaiting_connection"
            ? t("proposals.failure.why.awaiting_connection")
            : null;
  return {
    state: "needs_you",
    owner: "person",
    tone: "attention",
    line: t(`proposals.failure.needsYou.${action}`),
    since,
    note,
    action,
    actionLabel: t(`proposals.failure.action.${action}`),
  };
}
