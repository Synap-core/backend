/**
 * The Accounts landing (`/accounts/connect`, P2 slice 6): where every "connect
 * your <service>" ends — Synap AI's ask (the pod's `needs_person` answer
 * carries a `connectUrl` here), Settings (Accounts), onboarding and Review.
 * It is NOT `/connect`, which mints keys. PURE: the link in, one view out.
 *
 * The link (`accountsConnectPath`; the pod builds the same names):
 *   service   the integration to connect (an id `connectors.providers` lists)
 *   session   the session that owes the `provide` (connection) ask (its id):
 *             the contract's name, as the pod's builder writes it
 *             (`accountsConnectUrl`, `utils/pod-admin-origin.ts`). `ask` is
 *             still read as the same id: the lanes' first contract named it
 *             so, and a link built to it must not lose "from Synap AI".
 *             Present, the person came from Synap AI: the end says so.
 *   label, fp with `session`: the owed slot and `askFingerprint`. All three
 *             present, the sign-in starts with `answerFor`, so the POD
 *             answers the ask when the connection appears; the session alone
 *             connects, and the asking AI reads the connection
 *   proposal  the install proposal that must be approved first, when the
 *             service's package is not installed yet
 *   return    where "Back" goes: a same-origin path this console SERVES
 *             (`isServedPath`), never another site; a path it does not serve
 *             (Synap AI's `/chat/…` is the app's, not this console's) is
 *             dropped, never a Back into a 404
 *
 * The view, in order (`landingView`):
 *   1. no service named: the link is broken, said plainly;
 *   2. an install still to decide: that proposal, inline (approve → its setup
 *      → connected, on one card); declined: said, with no connect offered.
 *      The proposal is the link's `proposal`, else the one the account's own
 *      row names (`pendingInstall`): the pod's link never carries it;
 *   3. connected: said, with Back;
 *   4. anything else is the account's own connect view (connect, reconnect,
 *      signing in, a failed read, no broker, not offered, an install waiting).
 */

import {
  isProposalUndecided,
  type ProposalStatusValue,
} from "@synap-core/types/proposals/attention";
import { isUuid } from "@synap-core/types/property-render";
import type { ProviderConnectView } from "../../../_lib/connect/provider-connect-model";
import { safeReturnTo } from "../../../../lib/safe-return-to";

export interface LandingAsk {
  sessionId: string;
  expectedLabel: string;
  askFingerprint: string;
}

export interface LandingParams {
  service: string | null;
  /** The asking session's id: the person came from Synap AI. */
  askId: string | null;
  /** The whole owed slot, when the link names it: the pod answers it. */
  ask: LandingAsk | null;
  proposalId: string | null;
  returnTo: string | null;
}

type ParamSource =
  URLSearchParams | Record<string, string | string[] | undefined>;

function one(source: ParamSource, key: string): string | null {
  const raw = source instanceof URLSearchParams ? source.get(key) : source[key];
  const value = Array.isArray(raw) ? raw[0] : raw;
  const text = value?.trim();
  return text ? text : null;
}

/**
 * The first path segment of every page this console serves (route groups
 * such as `(admin)` dropped; `api` is not a place to go back to). A tripwire
 * (`landing-model.test.ts`) derives the same set from `app/` so it can't
 * drift.
 */
export const SERVED_ROOTS: ReadonlySet<string> = new Set([
  "access",
  "accounts",
  "agents",
  "applications",
  "approvals",
  "approve-agent",
  "approve-agents",
  "apps",
  "audit",
  "automations",
  "backups",
  "building-blocks",
  "connect",
  "connection-requests",
  "d",
  "data",
  "device",
  "devices",
  "disk",
  "display",
  "documents",
  "engine",
  "entities",
  "errors",
  "forbidden",
  "health",
  "history",
  "home",
  "intelligence",
  "invite",
  "keys",
  "kinds",
  "knowhow",
  "link-cloud",
  "login",
  "marketplace",
  "members",
  "my-connections",
  "my-devices",
  "my-notifications",
  "my-vault",
  "oauth",
  "open",
  "pages",
  "permissions",
  "processes",
  "projects",
  "proposal",
  "recovery",
  "review",
  "safety",
  "security",
  "sessions",
  "settings",
  "setup",
  "sources",
  "start",
  "status",
  "tools",
  "updates",
  "views",
  "welcome",
  "workspaces",
]);

/** Whether this console serves `path` (its first segment; `/` is Home). */
export function isServedPath(path: string): boolean {
  const first = path.split(/[?#]/, 1)[0]!.split("/")[1] ?? "";
  return first === "" || SERVED_ROOTS.has(first);
}

/**
 * Where Back may go: a path on this site, by the console's one rule
 * (`safeReturnTo`, which `/login?return=` reads with too), that this console
 * serves. `//evil.example` and `/\evil` are other sites to a browser; a full
 * URL is never followed; `/chat/1` is the app's, a 404 here. Null (no Back)
 * where that rule would fall back to the root.
 */
export function safeReturnPath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const path = safeReturnTo(raw);
  if (path === "/" && raw !== "/") return null;
  return isServedPath(path) ? path : null;
}

/** The link's params, each checked; a malformed one is dropped, never guessed. */
export function readLandingParams(source: ParamSource): LandingParams {
  const service = one(source, "service");
  const sessionId = one(source, "session") ?? one(source, "ask");
  const expectedLabel = one(source, "label");
  const askFingerprint = one(source, "fp");
  const proposalId = one(source, "proposal");
  const ask =
    sessionId &&
    isUuid(sessionId) &&
    expectedLabel &&
    expectedLabel.length <= 500 &&
    askFingerprint &&
    askFingerprint.length <= 64
      ? { sessionId, expectedLabel, askFingerprint }
      : null;
  return {
    service: service && service.length <= 200 ? service : null,
    askId: sessionId && isUuid(sessionId) ? sessionId : null,
    ask,
    proposalId: proposalId && isUuid(proposalId) ? proposalId : null,
    returnTo: safeReturnPath(one(source, "return")),
  };
}

/** The landing's link; the pod's `connectUrl` uses the same names. */
export function accountsConnectPath(p: {
  service: string;
  /** The asking session alone (the pod's link): no slot to answer. */
  askId?: string | null;
  ask?: LandingAsk | null;
  proposalId?: string | null;
  returnTo?: string | null;
}): string {
  const q = new URLSearchParams({ service: p.service });
  if (p.ask) {
    q.set("session", p.ask.sessionId);
    q.set("label", p.ask.expectedLabel);
    q.set("fp", p.ask.askFingerprint);
  } else if (p.askId) {
    q.set("session", p.askId);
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

/**
 * The install proposal the landing follows: the link's, else the one the
 * account's row names while it waits (`pending_install`), else the one this
 * page already followed (`seen`: once decided the row no longer names it,
 * and a declined install must still read declined, not "connect").
 */
export function installProposalOf(input: {
  params: LandingParams;
  connect: ProviderConnectView | null;
  seen: string | null;
}): string | null {
  const { params, connect, seen } = input;
  if (params.proposalId) return params.proposalId;
  if (connect?.kind === "pending_install" && connect.proposalIds[0]) {
    return connect.proposalIds[0];
  }
  return seen;
}

export function landingView(input: {
  params: LandingParams;
  install: InstallRead;
  connect: ProviderConnectView | null;
  /** The install proposal followed (`installProposalOf`); the link's by default. */
  proposalId?: string | null;
}): LandingView {
  const { params, install, connect } = input;
  const proposalId = input.proposalId ?? params.proposalId;
  if (!params.service || !connect) return { kind: "no_service" };
  if (proposalId && install.state !== "none") {
    // Reading, failed or undecided: the proposal's own review draws it (its
    // skeleton, its retry, its verbs). Only a decided install moves on.
    if (install.state !== "read" || isProposalUndecided(install.status)) {
      return { kind: "needs_approval", proposalId };
    }
    if (!(INSTALLED as readonly string[]).includes(install.status)) {
      return { kind: "install_declined", proposalId };
    }
  }
  // The account is connected and its install waits on an approval: that
  // approval, inline, is the next move (never a door off the landing).
  if (connect.kind === "pending_install" && connect.proposalIds[0]) {
    return { kind: "needs_approval", proposalId: connect.proposalIds[0] };
  }
  if (connect.kind === "connected") {
    return { kind: "connected", connectionId: connect.connectionId };
  }
  return { kind: "connect", view: connect };
}
