/**
 * The old Accounts landing's link (`/accounts/connect`), now only a way in:
 * the page redirects to the ONE connect step, "Add a source"
 * (`/sources/add?step=service&service=<id>`; founder, 23 Dec 2026). PURE: the
 * old link in, the new address out. Old links (an AI's earlier ask, a skill,
 * a bookmark) keep working.
 *
 * The link's names (the pod's `sourcesConnectUrl` builds the same ones):
 *   service   the integration to connect (an id the pod's provider list names)
 *   session   the session that owes the `provide` (connection) ask; `ask` is
 *             read as the same id
 *   label, fp with `session`: the owed slot and `askFingerprint`
 *   proposal  the install proposal that must be approved first
 *   return    where "Back" goes: a same-origin path this console SERVES
 *             (`isServedPath`), never another site; one it does not serve is
 *             dropped, never a Back into a 404
 */

import { isUuid } from "@synap-core/types/property-render";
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
  "desktop",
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
  "interfaces",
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
  "shared",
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

/**
 * The ONE connect step: "Add a source" at its service step. No service named
 * lands on the start of the flow. The query names are the pod's own
 * (`sourcesConnectUrl`).
 */
export function sourcesConnectPath(p: {
  service?: string | null;
  /** The asking session alone (the pod's link): no slot to answer. */
  askId?: string | null;
  ask?: LandingAsk | null;
  proposalId?: string | null;
  returnTo?: string | null;
}): string {
  if (!p.service) return "/sources/add";
  const q = new URLSearchParams({ step: "service", service: p.service });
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
  return `/sources/add?${q.toString()}`;
}
