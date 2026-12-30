/**
 * Hub Protocol focus-session middleware.
 *
 * The CLI (and any session-aware client) tags EVERY `/api/hub/*` call with an
 * `X-Session-Id` header naming the focus session the work belongs to. Before
 * this middleware only four route files read it by hand
 * (`rest/entities.ts`, `rest/documents.ts`, `rest/capture.ts`,
 * `rest/proposals.ts`); everywhere else it was dropped, so most Hub-authored
 * proposals landed with `sessionId = NULL` and could not be grouped back to the
 * intent that produced them.
 *
 * It is read ONCE here and lands on `c.set("sessionId", …)` → `getCaller`'s
 * default → `ctx.sessionId` → the proposal row, and in the request write
 * context (`runWithNamedSession`), which the governance gate reads when a
 * route's call passes no `sessionId` (plan a640c5bb).
 *
 * ── SECURITY ────────────────────────────────────────────────────────────────
 * `X-Session-Id` is CLIENT-SUPPLIED and must never be trusted as-is: honoured
 * blind, any caller could forge session attribution and point another user's
 * session at their own writes. So the header is only promoted after BOTH:
 *   1. it parses as a UUID (the column is `uuid`), and
 *   2. a `focus_sessions` row with that id exists AND `userId` equals the
 *      authenticated principal (post-remap — the same floor the rest of the
 *      request runs on).
 *
 * This mirrors the check the MCP path already performs (`ownsFocusSession` in
 * `routers/mcp/adapter.ts`).
 *
 * At the Hub door a session handle also carries the session's RULE: a session
 * whose writes are proposals (`forceProposeWrites`) is read by the write gate
 * from this handle. A handle that cannot be honoured is therefore REFUSED
 * (`verifyHubSessionHeader`), never dropped: a dropped handle would let the
 * write go through as if no session had been named, outside its rule. A
 * closed session still belongs to its owner, so a header left over from one
 * keeps working. The tRPC context (`resolveHubSessionHeader`) still drops.
 */

import type { Context, Next } from "hono";
import { createLogger } from "@synap-core/core";
import { TRPCError } from "@trpc/server";
import {
  getActingAgentUserId,
  getDelegatedTurnAgent,
  runWithNamedSession,
} from "@synap/database";
import {
  readSessionAccess,
  readStrictestSessionRule,
} from "../../../utils/session-governance.js";
import { PG_UUID_RE } from "../rest/_codecs/_openapi.js";
import { ASKS_FIRST_PASSES, hubWriteClass } from "./write-classes.js";

const logger = createLogger({ module: "hub-protocol-session" });

/** RFC-4122 shape check — cheap reject before paying for a DB round-trip. */
const UUID_RE = PG_UUID_RE; // the ONE Postgres-uuid shape (rest/_codecs/_openapi.ts)

/**
 * Does this `focus_sessions` row belong to `userId`?
 *
 * Any status is accepted (including closed/stale): attribution is historical —
 * a write that finishes just after its session closed still belongs to it — and
 * the ownership floor, not the status, is what makes the handle safe.
 *
 * Fails CLOSED on a lookup error: an unverifiable handle is never promoted.
 */
export async function ownsFocusSession(
  userId: string,
  sessionId: string
): Promise<boolean> {
  return (await focusSessionOwnership(userId, sessionId)) === "owned";
}

/** {@link ownsFocusSession}, telling a failed read apart from "not yours". */
async function focusSessionOwnership(
  userId: string,
  sessionId: string
): Promise<"owned" | "not-owned" | "unread"> {
  const access = await focusSessionAccess(userId, sessionId);
  return access === "owned" || access === "unread" ? access : "not-owned";
}

/**
 * May the caller name this session: theirs (`owned`), one whose room they may
 * write in (`room`: a second member's turn in a shared room names the owner's
 * session), or neither. `unread` when the read failed.
 */
async function focusSessionAccess(
  userId: string,
  sessionId: string
): Promise<"owned" | "room" | "none" | "unread"> {
  try {
    return await readSessionAccess(userId, sessionId);
  } catch (err) {
    logger.warn(
      { err, sessionId },
      "hub: focus-session ownership check failed — dropping handle"
    );
    return "unread";
  }
}

/**
 * What a session handle a caller named comes to: `named` (theirs, or one whose
 * room they may write in, whose rule then holds their writes) or refused.
 */
export type SessionHandleVerdict =
  | { kind: "named"; sessionId: string; access: "owned" | "room" }
  | {
      kind: "refused";
      status: 400 | 403 | 503;
      code: "SESSION_ID_INVALID" | "SESSION_NOT_YOURS" | "SESSION_UNREAD";
      error: string;
    };

/**
 * Judge ONE session handle the caller named (header or body): its own, or
 * refused with why. The one rule both the header and a body-named session
 * follow at the Hub door.
 */
export async function verifySessionHandle(
  userId: string,
  handle: string
): Promise<SessionHandleVerdict> {
  if (!UUID_RE.test(handle)) {
    return {
      kind: "refused",
      status: 400,
      code: "SESSION_ID_INVALID",
      error: "The session named on this request is not a session id.",
    };
  }
  const access = await focusSessionAccess(userId, handle);
  if (access === "owned" || access === "room") {
    return { kind: "named", sessionId: handle, access };
  }
  if (access === "unread") {
    return {
      kind: "refused",
      status: 503,
      code: "SESSION_UNREAD",
      error:
        "The session named on this request could not be read. Nothing was written; try again.",
    };
  }
  logger.warn(
    { userId, sessionId: handle },
    "hub: the session named on this request is not the caller's — refused"
  );
  return {
    kind: "refused",
    status: 403,
    code: "SESSION_NOT_YOURS",
    error:
      "The session named on this request is not yours, and you do not take part in its room. Name your own session, or none.",
  };
}

/**
 * The header's verdict, or `null` when there is nothing to judge (no header,
 * an empty one, or no authenticated principal on a skip-auth path).
 */
export async function verifyHubSessionHeader(
  rawHeader: string | undefined,
  userId: string | undefined
): Promise<SessionHandleVerdict | null> {
  const candidate = rawHeader?.trim();
  if (!candidate || !userId) return null;
  return verifySessionHandle(userId, candidate);
}

/**
 * Resolve `X-Session-Id` into a VERIFIED session id, or `undefined`.
 *
 * Exported separately from the middleware so it can be unit-tested without a
 * Hono request.
 */
export async function resolveHubSessionHeader(
  rawHeader: string | undefined,
  userId: string | undefined
): Promise<string | undefined> {
  const verdict = await verifyHubSessionHeader(rawHeader, userId);
  return verdict?.kind === "named" ? verdict.sessionId : undefined;
}

/**
 * Hono middleware. Mount AFTER the auth middleware (it reads the resolved
 * `userId`) and before the route registrations.
 */
export async function sessionMiddleware(
  c: Context<{ Variables: { userId: string; sessionId?: string } }>,
  next: Next
): Promise<Response | void> {
  const raw = c.req.header("x-session-id");
  // No header → no DB round-trip. The overwhelmingly common case.
  if (raw) {
    const userId = c.get("userId") as string | undefined;
    const verdict = await verifyHubSessionHeader(raw, userId);
    if (verdict?.kind === "refused") {
      return c.json(
        { error: verdict.error, code: verdict.code },
        verdict.status
      );
    }
    if (verdict?.kind === "named") {
      c.set("sessionId", verdict.sessionId);
      // The governance gate files into it too when a route's own call
      // passes no session (most do not forward `ctx.sessionId`).
      await runWithNamedSession(verdict.sessionId, next);
      return;
    }
  }
  await next();
}

/**
 * The session a Hub route may act in, from the verified header and a handle
 * the request BODY names: the header when there is one, else the body's when
 * it is the caller's own. A body handle that is not is REFUSED (a FORBIDDEN /
 * BAD_REQUEST / INTERNAL `TRPCError`, mapped by `httpStatusForTrpcError`), as
 * the header is: the session's rule must hold or the write must not happen.
 */
export async function requireOwnedSessionHandle(
  userId: string,
  verifiedHandle: string | null | undefined,
  bodyHandle: string | null | undefined
): Promise<string | undefined> {
  if (verifiedHandle) return verifiedHandle;
  if (!bodyHandle) return undefined;
  const verdict = await verifySessionHandle(userId, bodyHandle);
  if (verdict.kind === "named") return verdict.sessionId;
  throw new TRPCError({
    code:
      verdict.status === 400
        ? "BAD_REQUEST"
        : verdict.status === 403
          ? "FORBIDDEN"
          : "INTERNAL_SERVER_ERROR",
    message: verdict.error,
  });
}

/**
 * Resolve the ONE session handle a request may be attributed to, from the two
 * places a caller can put it.
 *
 * The `X-Session-Id` header is already verified by the time it reaches a
 * handler (`resolveHubSessionHeader`, above). A handle on the request BODY is
 * not — and a body field is the only handle a body-only caller has, which is
 * exactly how the Relay app sends it on `capture.execute`. Left unchecked, a
 * caller can stamp ANOTHER USER'S session onto their own rows: that user's
 * session graph grows an edge to a foreign entity and their derived participant
 * list shows someone who never worked there.
 *
 * Same contract as the header path, deliberately: this is a SCOPE HINT, not an
 * authorization decision. A handle that fails ownership DROPS to `undefined`
 * and the write proceeds unattributed, because a stale or foreign session id
 * must never fail a write the user meant to make.
 */
export async function resolveVerifiedSessionId(
  userId: string,
  verifiedHandle: string | null | undefined,
  bodyHandle: string | null | undefined
): Promise<string | undefined> {
  // The header handle already passed `ownsFocusSession`; re-checking it would
  // buy nothing and cost a round-trip on every attributed write.
  if (verifiedHandle) return verifiedHandle;
  if (!bodyHandle) return undefined;
  if (!UUID_RE.test(bodyHandle)) return undefined;
  if (await ownsFocusSession(userId, bodyHandle)) return bodyHandle;
  logger.warn(
    { userId, sessionId: bodyHandle },
    "session handle on the request body does not belong to the caller — ignoring"
  );
  return undefined;
}

// ── Fail closed in a session that asks first ──────────────────────────────

/**
 * Is this Hub request an AI's: an agent's key, the agent acting for the
 * request, the agent the pod signed for this AI-service turn, or the AI
 * service's own key?
 */
export function isAiHubCaller(c: { get: (key: string) => unknown }): boolean {
  return (
    Boolean(
      (c.get("agentUserId") as string | undefined) ??
      getActingAgentUserId() ??
      getDelegatedTurnAgent()?.agentUserId
    ) || c.get("keyType") === "is_internal"
  );
}

/** Marks the fence a write route carries: its `METHOD path`. */
export const ASKS_FIRST_FENCE: unique symbol = Symbol.for(
  "synap.asksFirstFence"
);

const WRITE_METHODS: ReadonlySet<string> = new Set([
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
]);

/**
 * The fence of ONE write route (`method path` as registered), run before the
 * route's validators and handler. An AI caller whose request belongs to a
 * session that asks first (the strictest rule of the request's sessions:
 * the header's, the run's own; `readStrictestSessionRule`) is refused 409
 * `SESSION_ASKS_FIRST` on a route classed `refused-when-asked-first` or not
 * classed at all (`./write-classes.ts`). A trial run's session is held the
 * same way. People, and AI callers in any other session, pass unchanged.
 */
export function asksFirstFence(method: string, path: string) {
  const route = `${method.toUpperCase()} ${path}`;
  const writeClass = hubWriteClass(method, path);
  const passes = writeClass !== null && ASKS_FIRST_PASSES.has(writeClass);
  const fence = async (c: Context, next: Next): Promise<Response | void> => {
    if (passes || !isAiHubCaller(c)) return next();
    const rule = await readStrictestSessionRule([]);
    if (!rule.forceProposeWrites && !rule.trial) return next();
    return c.json(
      {
        error:
          "This session asks for approval before each change, and this route cannot file one. Nothing was done: make the change through a door that files a proposal, or ask the person.",
        code: "SESSION_ASKS_FIRST",
        route,
        class: writeClass ?? "unclassified",
      },
      409
    );
  };
  return Object.defineProperty(fence, ASKS_FIRST_FENCE, { value: route });
}

/**
 * Put the fence ({@link asksFirstFence}) in front of every write route
 * registered on `app` from now on (`post`, `put`, `patch`, `delete`, and
 * `on`, which `openapi` registers through). A middleware cannot tell which
 * route will answer a request; the route's own registration can. Install it
 * ONCE on the Hub app, before its route slices (`routers/hub-protocol-rest.ts`).
 */
export function fenceHubWrites(app: object): void {
  const target = app as Record<string, (...args: unknown[]) => unknown>;
  for (const name of ["post", "put", "patch", "delete"]) {
    const register = target[name]!;
    target[name] = (first: unknown, ...handlers: unknown[]) =>
      typeof first === "string" && handlers.length > 0
        ? register(first, asksFirstFence(name, first), ...handlers)
        : register(first, ...handlers);
  }
  const on = target.on!;
  target.on = (method: unknown, path: unknown, ...handlers: unknown[]) => {
    for (const p of [path].flat() as string[])
      for (const m of [method].flat() as string[])
        on(
          m,
          p,
          ...(WRITE_METHODS.has(m.toUpperCase()) && handlers.length > 0
            ? [asksFirstFence(m, p), ...handlers]
            : handlers)
        );
    return app;
  };
}
