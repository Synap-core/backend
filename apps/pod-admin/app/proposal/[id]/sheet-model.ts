/**
 * The proposal confirm sheet's model (plan 2f9239a2): a trusted app opens
 * `/proposal/<id>?sheet=1&client_id=<id>` in a popup, the person decides on
 * the pod, and the result goes back to that app, never anywhere else.
 *
 * Pure, so the rules are executed by tests: when the sheet speaks, to whom,
 * and what it never takes from the URL.
 *
 *  - The app's token never approves or rejects. This file decides only what
 *    is SAID after the person's own decision (`proposals.approve` / `reject`
 *    on the pod session, with presence when the item asks for it).
 *  - Where the result goes comes from the app's REGISTRATION (its redirect
 *    URIs, read by `proposals.sheetTarget`), never from a URL parameter. The
 *    one parameter a link may carry, `return_to`, is honoured only when it
 *    EQUALS one of those registered URIs.
 *  - An untrusted or unknown client gets nothing back: no message, no
 *    redirect. The person can still decide.
 *  - `state` is the app's one-time value (OAuth's `state`): echoed back as is
 *    in the message and the redirect, so the app's return page can relay the
 *    result to the waiting tab and a link a stranger made cannot pass for it.
 *    It decides nothing here; a malformed one is dropped.
 */

import { isProposalUndecided } from "@synap-core/types/proposals/attention";

export const SHEET_MESSAGE_TYPE = "synap:proposal-decided" as const;

/** What the sheet posts to its opener (`window.opener.postMessage`). */
export interface SheetMessage {
  type: typeof SHEET_MESSAGE_TYPE;
  id: string;
  status: string;
  /** The app's `state`, when its link carried one. */
  state?: string;
  /** Set when the request was ALREADY decided before this window opened. */
  already?: true;
}

export interface SheetParams {
  clientId: string | null;
  /** Untrusted input: only ever compared to registered URIs, never used as is. */
  returnTo: string | null;
  /** The revision the app last showed its user; a whole number, else null. */
  expectedRevision: number | null;
  /** The app's one-time value, echoed back; 16-128 of [A-Za-z0-9_-], else null. */
  state: string | null;
}

const STATE_RE = /^[A-Za-z0-9_-]{16,128}$/;

/** What `proposals.sheetTarget` answered; `undefined` while it is read. */
export type SheetTargetRead =
  | { trusted: false }
  | { trusted: true; redirectUris: readonly string[] }
  | undefined;

/** The statuses a person's tap lands on. Anything else is not reported back. */
const REPORTED_STATUSES = ["approved", "rejected"] as const;

type SearchParams = Record<string, string | string[] | undefined>;

function one(v: string | string[] | undefined): string | null {
  const s = Array.isArray(v) ? v[0] : v;
  return typeof s === "string" && s !== "" ? s : null;
}

/** `?sheet=1` reads as sheet mode; anything else is the ordinary page. */
export function readSheetParams(sp: SearchParams): SheetParams | null {
  if (one(sp.sheet) !== "1") return null;
  const rev = one(sp.expectedRevision);
  const state = one(sp.state);
  return {
    clientId: one(sp.client_id),
    returnTo: one(sp.return_to),
    expectedRevision:
      rev !== null && /^\d{1,9}$/.test(rev) ? Number(rev) : null,
    state: state !== null && STATE_RE.test(state) ? state : null,
  };
}

/**
 * The request changed since the revision the app showed? Only then does the
 * sheet say so; the person still decides on the CURRENT version (the approve
 * carries the revision this page rendered, so nothing unseen is approved).
 */
export function revisionChanged(
  expected: number | null,
  rendered: number | undefined
): boolean {
  return expected !== null && rendered !== undefined && rendered !== expected;
}

/**
 * The origins a result may be posted to: each registered redirect URI's
 * origin, web schemes only (a custom or loopback-less scheme has no origin a
 * page can be posted to), without repeats.
 */
export function registeredOrigins(uris: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of uris) {
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      continue;
    }
    if (u.protocol !== "https:" && u.protocol !== "http:") continue;
    if (!out.includes(u.origin)) out.push(u.origin);
  }
  return out;
}

/** `return_to` when it EQUALS a registered redirect URI, else null. */
export function acceptedReturnTo(
  returnTo: string | null,
  uris: readonly string[]
): string | null {
  if (!returnTo) return null;
  return uris.includes(returnTo) ? returnTo : null;
}

/** The registered URI the person comes back to, with the outcome appended. */
export function returnUrl(
  uri: string,
  id: string,
  status: string,
  state: string | null = null
): string {
  const u = new URL(uri);
  u.searchParams.set("synap_proposal", id);
  u.searchParams.set("status", status);
  if (state) u.searchParams.set("state", state);
  return u.toString();
}

/** What the sheet does once the person has decided. */
export interface SheetHandoff {
  /** The message and the exact origins it may go to (one post per origin). */
  post: { message: SheetMessage; origins: string[] } | null;
  /** Where a window with no opener goes back to: a blocked popup, or one a sign-in cut off its opener (the pages on the way send Cross-Origin-Opener-Policy). */
  redirect: string | null;
}

export const NO_HANDOFF: SheetHandoff = { post: null, redirect: null };

export function handoffFor(input: {
  id: string;
  status: string;
  target: SheetTargetRead;
  returnTo: string | null;
  state?: string | null;
  /** The request was decided before this window opened: the message says so. */
  already?: boolean;
}): SheetHandoff {
  // Only approved or rejected go back, decided here or before (the SDK
  // refuses any other status): expired and the rest send nothing.
  if (!(REPORTED_STATUSES as readonly string[]).includes(input.status))
    return NO_HANDOFF;
  return handBack(input);
}

/**
 * Leaving without a decision (this person may not decide the request): the
 * opener is told `closed`, which it reads as "nobody decided here", on the same
 * registered origins as a decision. Never a redirect: the app's sign-in callback
 * takes a decision only, and would read `closed` as a failed sign-in.
 */
export function leaveHandoff(input: {
  id: string;
  target: SheetTargetRead;
  returnTo: string | null;
  state?: string | null;
}): SheetHandoff {
  return { ...handBack({ ...input, status: "closed" }), redirect: null };
}

/** One status, to a trusted app's registered addresses only. */
function handBack(input: {
  id: string;
  status: string;
  target: SheetTargetRead;
  returnTo: string | null;
  state?: string | null;
  already?: boolean;
}): SheetHandoff {
  const state = input.state ?? null;
  const { target } = input;
  if (!target || !target.trusted) return NO_HANDOFF;
  const origins = registeredOrigins(target.redirectUris);
  const back = acceptedReturnTo(input.returnTo, target.redirectUris);
  return {
    post:
      origins.length > 0
        ? {
            message: {
              type: SHEET_MESSAGE_TYPE,
              id: input.id,
              status: input.status,
              ...(state ? { state } : {}),
              ...(input.already ? { already: true as const } : {}),
            },
            origins,
          }
        : null,
    redirect: back ? returnUrl(back, input.id, input.status, state) : null,
  };
}

/** Still open to a decision: the ONE list (`isProposalUndecided`). */
const isUndecided = isProposalUndecided;

/**
 * The sheet's state:
 *  - `deciding`: the person has not decided yet (the bar is the screen);
 *  - `waiting`: they decided here and the answer is still being sent (the
 *    request not yet re-read, or the app's trust still being read);
 *  - `failed`: the trust read failed (`retry` re-asks it), or the approval
 *    itself failed (the decision bar offers its own retry);
 *  - `decided`: decided here, with what goes back to the app;
 *  - `already`: it was decided before this window opened, with what goes back.
 */
export type SheetState =
  | { phase: "deciding" }
  | { phase: "waiting" }
  | { phase: "failed"; reason: "send" | "approval" }
  | { phase: "decided"; handoff: SheetHandoff }
  | { phase: "already"; handoff: SheetHandoff; status: string };

export function sheetState(input: {
  id: string;
  status: string;
  /** The person decided on THIS page (never a state the page opened on). */
  decidedHere: boolean;
  /** No client_id on the link: nothing to ask, nothing to send. */
  hasClient: boolean;
  target: SheetTargetRead;
  /** The trust read failed: nothing is sent until it is asked again. */
  targetFailed?: boolean;
  returnTo: string | null;
  state?: string | null;
}): SheetState {
  const terminal = (REPORTED_STATUSES as readonly string[]).includes(
    input.status
  );
  const decidedBefore =
    !input.decidedHere || (!terminal && !isUndecided(input.status));
  if (input.decidedHere && input.status === "approval_failed")
    return { phase: "failed", reason: "approval" };
  if (!input.decidedHere && isUndecided(input.status))
    return { phase: "deciding" };
  if (decidedBefore) {
    // Decided before this window opened, or by something else meanwhile.
    if (!input.hasClient)
      return { phase: "already", handoff: NO_HANDOFF, status: input.status };
    if (input.targetFailed) return { phase: "failed", reason: "send" };
    if (input.target === undefined) return { phase: "waiting" };
    return {
      phase: "already",
      handoff: handoffFor({ ...input, already: true }),
      status: input.status,
    };
  }
  if (!terminal) return { phase: "waiting" };
  if (!input.hasClient) return { phase: "decided", handoff: NO_HANDOFF };
  if (input.targetFailed) return { phase: "failed", reason: "send" };
  if (input.target === undefined) return { phase: "waiting" };
  return { phase: "decided", handoff: handoffFor(input) };
}

/** The slice of `window` the hand-off touches, so a test can drive it. */
export interface SheetWindow {
  opener: { postMessage(message: unknown, targetOrigin: string): void } | null;
  close(): void;
  location: { assign(url: string): void };
}

/**
 * Do the hand-off. With an opener: one post per registered origin (a post to
 * an origin that is not the opener's is dropped by the browser), then close.
 * Without one (a popup the phone blocked, or one a sign-in on the way cut off its opener): the redirect, when `return_to` was
 * a registered URI. Neither: nothing leaves, the person closes the window.
 * Returns what it did.
 */
export function performHandoff(
  handoff: SheetHandoff,
  win: SheetWindow
): "posted" | "redirected" | "none" {
  if (win.opener && handoff.post) {
    for (const origin of handoff.post.origins) {
      win.opener.postMessage(handoff.post.message, origin);
    }
    win.close();
    return "posted";
  }
  if (!win.opener && handoff.redirect) {
    win.location.assign(handoff.redirect);
    return "redirected";
  }
  return "none";
}
