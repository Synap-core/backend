/**
 * The proxy's two questions to the pod ("who is this?", "may they admin?"),
 * asked together and answered from memory for 30 s.
 *
 * Every page request ran Kratos whoami, THEN the role probe, with nothing
 * kept: two sequential round trips before any byte of the page, on every
 * click. Now both start at once, and a POSITIVE answer (an active session, an
 * admin or member role) is reused for `GATE_ANSWER_TTL_MS` for the same
 * Kratos session cookie.
 *
 * A third question rides with the role probe: which console the person is
 * shown (`preferences.consoleView`: a pod owner or admin may view it as a
 * member). It is kept with the role, only once the pod answered it, and its key also reads the
 * console-view cookie, so a changed choice is asked again at once.
 *
 * Trade-off, founder accepted 2026-11-20: a revoked session or a removed role
 * can keep opening console pages for up to 30 s. The data behind those pages
 * stays gated by the pod on every read; this only shapes the page shell.
 *
 * Never kept: `none` (no session), `unavailable` (the pod did not answer),
 * any error, and a role asked without an active session. A request with no
 * Kratos session cookie is answered `none` without asking the pod.
 *
 * The memory is one module-level Map: the proxy runs in the Node.js runtime
 * (Next 16 proxy docs, "Runtime") and `next-server` `require()`s the compiled
 * proxy once per process (`loadNodeMiddleware`), so it lives as long as the
 * server process. Bounded to `GATE_CACHE_MAX_ENTRIES`, oldest first out.
 */

import { createHash } from "node:crypto";
import {
  checkSession,
  podAdminRole,
  podConsoleView,
  SHOWN_READ_TIMEOUT_MS,
  type KratosIdentity,
  type SessionCheck,
} from "./kratos";
import {
  CONSOLE_VIEW_COOKIE,
  consoleShown,
  type ConsoleShown,
} from "./route-policy";

export const GATE_ANSWER_TTL_MS = 30_000;
export const GATE_CACHE_MAX_ENTRIES = 1_000;

/**
 * Kratos's default cookie name, the same literal every auth path in the pod
 * reads (`apps/api` `rate-limit-classes.ts` `KRATOS_SESSION_COOKIE`). The
 * whoami answer depends on it alone; the other cookies on the request vary
 * (theme, nav state) and must not split the key.
 */
const KRATOS_SESSION_COOKIE = "ory_kratos_session";

type Role = "admin" | "member";

interface Remembered {
  identity: KratosIdentity;
  identityUntil: number;
  role?: Role;
  roleUntil?: number;
  /** The console shown, kept with the role once the pod answered both. */
  shown?: ConsoleShown;
}

const remembered = new Map<string, Remembered>();

/**
 * SHA-256 of every Kratos session cookie value on the request (a browser may
 * send two with the same name), or null when there is none. The raw value is
 * a bearer secret: only its hash is held.
 *
 * The console-view cookie (`CONSOLE_VIEW_COOKIE`, a nonce set when the person
 * changes their "View as" choice) is hashed in too, so that change is never answered from the memory of the old one. It cannot change
 * an answer: only which entry is read.
 */
export function sessionCacheKey(incoming: Headers): string | null {
  const values: string[] = [];
  const views: string[] = [];
  for (const part of (incoming.get("cookie") ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (!value) continue;
    if (name === KRATOS_SESSION_COOKIE) values.push(value);
    else if (name === CONSOLE_VIEW_COOKIE) views.push(value);
  }
  if (values.length === 0) return null;
  const hash = createHash("sha256").update(values.join("\n"));
  if (views.length > 0) hash.update(`\nview:${views.join("\n")}`);
  return hash.digest("hex");
}

export interface GateAnswers {
  session: SessionCheck;
  /** null when the path did not ask for the role. */
  role: Role | "unavailable" | null;
  /**
   * The console shown (`consoleShown`): set whenever `role` is answered. An
   * owner viewing as a member has `role: "admin"` (the gate) and
   * `shown.role: "member"` (what the console offers).
   */
  shown?: ConsoleShown;
}

/**
 * Both answers for this request. The decisions (login, 503, /forbidden) stay
 * in `proxy.ts`; this only changes how the answers are fetched. `roleGates`
 * is false where the role only shapes what the page shows: it is then waited
 * for `SHOWN_READ_TIMEOUT_MS` at most.
 */
export async function gateAnswers(
  incoming: Headers,
  needRole: boolean,
  roleGates = true
): Promise<GateAnswers> {
  const key = sessionCacheKey(incoming);
  // No Kratos session cookie: whoami can only answer 401 (the cookie is all
  // `podCallerHeaders` sends it), so nobody is signed in and the role is not
  // asked. Answered here, the pod is not asked at all: Docker's health probe,
  // a bot and a signed-out visit used to cost the backend two calls each
  // (measured 6 Dec 2026: 120 whoami + 120 sync.getStatus an hour from the
  // probe alone).
  if (key === null) return { session: { state: "none" }, role: null };
  const now = Date.now();
  let known = key ? remembered.get(key) : undefined;
  if (known && known.identityUntil <= now) {
    remembered.delete(key!);
    known = undefined;
  }
  const knownRole =
    known?.role && (known.roleUntil ?? 0) > now ? known.role : undefined;
  const knownShown = knownRole ? known?.shown : undefined;

  // "Which console?" goes out with the role probe (its answer only matters
  // for an admin, and asking together costs no extra wait).
  const [session, role, view] = await Promise.all([
    known
      ? ({ state: "active", identity: known.identity } as const)
      : checkSession(incoming),
    needRole
      ? (knownRole ??
        podAdminRole(incoming, roleGates ? undefined : SHOWN_READ_TIMEOUT_MS))
      : null,
    needRole && !knownShown ? podConsoleView(incoming) : null,
  ]);
  const shown =
    role === "admin" || role === "member"
      ? (knownShown ?? consoleShown(role, view))
      : undefined;

  if (key && session.state === "active") {
    const stamp = Date.now() + GATE_ANSWER_TTL_MS;
    const entry: Remembered = known ?? {
      identity: session.identity,
      identityUntil: stamp,
    };
    if (!knownRole && (role === "admin" || role === "member")) {
      entry.role = role;
      entry.roleUntil = stamp;
      entry.shown = undefined;
    }
    // Only a settled answer is kept: an unread view is asked again.
    if (shown?.settled && !knownShown) entry.shown = shown;
    if (!known) remember(key, entry);
  }

  return shown ? { session, role, shown } : { session, role };
}

function remember(key: string, entry: Remembered): void {
  remembered.delete(key);
  remembered.set(key, entry);
  // A Map iterates in insertion order: the first key is the oldest entry.
  while (remembered.size > GATE_CACHE_MAX_ENTRIES) {
    const oldest = remembered.keys().next().value;
    if (oldest === undefined) break;
    remembered.delete(oldest);
  }
}
