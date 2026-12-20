/**
 * The Accounts landing (`/accounts/connect`, P2 slice 6): where every "connect
 * your <service>" ends — Synap AI's ask (the pod's `needs_person` answer
 * carries a `connectUrl` here), Settings (Accounts), onboarding and Review.
 * It is NOT `/connect`, which mints keys. PURE: the link in, one view out.
 *
 * The link (`accountsConnectPath`; the pod builds the same names):
 *   service   the integration to connect (an id `connectors.providers` lists)
 *   ask       the session that owes the `provide` (connection) ask (its id);
 *             the cross-lane contract's name (the pod's `connectUrl`:
 *             `/accounts/connect?service=<id>&ask=<id>&return=<path>`)
 *   label, fp with `ask`: the owed slot and `askFingerprint`. All three
 *             present, the sign-in starts with `answerFor`, so the POD
 *             answers the ask when the connection appears; `ask` alone (the
 *             pod's link) connects, and the asking AI reads the connection
 *   proposal  the install proposal that must be approved first, when the
 *             service's package is not installed yet
 *   return    where "Back" goes: a same-origin path, never another site
 *
 * The view, in order (`landingView`):
 *   1. no service named: the link is broken, said plainly;
 *   2. an install still to decide: that proposal, inline (approve → its setup
 *      → connected, on one card); declined: said, with no connect offered;
 *   3. connected: said, with Back;
 *   4. anything else is the account's own connect view (connect, reconnect,
 *      signing in, a failed read, no broker, not offered, an install waiting).
 */

import {
  isProposalUndecided,
  type ProposalStatusValue,
} from "@synap-core/types/proposals/attention";
import type { ProviderConnectView } from "../../../_lib/connect/provider-connect-model";
import { safeReturnTo } from "../../../../lib/safe-return-to";

export interface LandingAsk {
  sessionId: string;
  expectedLabel: string;
  askFingerprint: string;
}

export interface LandingParams {
  service: string | null;
  ask: LandingAsk | null;
  proposalId: string | null;
  returnTo: string | null;
}

type ParamSource =
  | URLSearchParams
  | Record<string, string | string[] | undefined>;

function one(source: ParamSource, key: string): string | null {
  const raw =
    source instanceof URLSearchParams ? source.get(key) : source[key];
  const value = Array.isArray(raw) ? raw[0] : raw;
  const text = value?.trim();
  return text ? text : null;
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Where Back may go: a path on this site, by the console's one rule
 * (`safeReturnTo`, which `/login?return=` reads with too). `//evil.example`
 * and `/\evil` are other sites to a browser; a full URL is never followed.
 * Null (no Back) where that rule would fall back to the root.
 */
export function safeReturnPath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const path = safeReturnTo(raw);
  return path === "/" && raw !== "/" ? null : path;
}

/** The link's params, each checked; a malformed one is dropped, never guessed. */
export function readLandingParams(source: ParamSource): LandingParams {
  const service = one(source, "service");
  const sessionId = one(source, "ask");
  const expectedLabel = one(source, "label");
  const askFingerprint = one(source, "fp");
  const proposalId = one(source, "proposal");
  const ask =
    sessionId &&
    UUID.test(sessionId) &&
    expectedLabel &&
    expectedLabel.length <= 500 &&
    askFingerprint &&
    askFingerprint.length <= 64
      ? { sessionId, expectedLabel, askFingerprint }
      : null;
  return {
    service: service && service.length <= 200 ? service : null,
    ask,
    proposalId: proposalId && UUID.test(proposalId) ? proposalId : null,
    returnTo: safeReturnPath(one(source, "return")),
  };
}

/** The landing's link; the pod's `connectUrl` uses the same names. */
export function accountsConnectPath(p: {
  service: string;
  ask?: LandingAsk | null;
  proposalId?: string | null;
  returnTo?: string | null;
}): string {
  const q = new URLSearchParams({ service: p.service });
  if (p.ask) {
    q.set("ask", p.ask.sessionId);
    q.set("label", p.ask.expectedLabel);
    q.set("fp", p.ask.askFingerprint);
  }
  if (p.proposalId) q.set("proposal", p.proposalId);
  const back = safeReturnPath(p.returnTo ?? null);
  if (back) q.set("return", back);
  return `/accounts/connect?${q.toString()}`;
}

/** The install proposal as the landing reads it. */
export type InstallRead =
  | { state: "none" }
  | { state: "loading" }
  | { state: "failed" }
  | { state: "read"; status: string };

export type LandingView =
  | { kind: "no_service" }
  | { kind: "needs_approval"; proposalId: string }
  | { kind: "install_declined"; proposalId: string }
  | { kind: "connected"; connectionId: string | null }
  | { kind: "connect"; view: ProviderConnectView };

const INSTALLED: readonly ProposalStatusValue[] = ["approved", "auto_approved"];

export function landingView(input: {
  params: LandingParams;
  install: InstallRead;
  connect: ProviderConnectView | null;
}): LandingView {
  const { params, install, connect } = input;
  if (!params.service || !connect) return { kind: "no_service" };
  if (params.proposalId && install.state !== "none") {
    // Reading, failed or undecided: the proposal's own review draws it (its
    // skeleton, its retry, its verbs). Only a decided install moves on.
    if (install.state !== "read" || isProposalUndecided(install.status)) {
      return { kind: "needs_approval", proposalId: params.proposalId };
    }
    if (!(INSTALLED as readonly string[]).includes(install.status)) {
      return { kind: "install_declined", proposalId: params.proposalId };
    }
  }
  if (connect.kind === "connected") {
    return { kind: "connected", connectionId: connect.connectionId };
  }
  return { kind: "connect", view: connect };
}

// NEGCTL stubs: the fix's exports, with the behaviour before it.
export const SERVED_ROOTS: ReadonlySet<string> = new Set();
export function isServedPath(_path: string): boolean {
  return true;
}
export function installProposalOf(input: {
  params: LandingParams;
  connect: ProviderConnectView | null;
  seen: string | null;
}): string | null {
  return input.params.proposalId;
}
