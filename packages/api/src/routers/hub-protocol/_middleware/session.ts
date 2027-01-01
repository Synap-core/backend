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
import { runWithNamedSession } from "@synap/database";
import {
  readSessionAccess,
  readSessionExists,
} from "../../../utils/session-governance.js";
import { PG_UUID_RE } from "../rest/_codecs/_openapi.js";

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
export type SessionHandleVerdictCode =
  "SESSION_ID_INVALID" | "SESSION_NOT_YOURS" | "SESSION_UNREAD";

export type SessionHandleVerdict =
  | { kind: "named"; sessionId: string; access: "owned" | "room" }
  | {
      kind: "refused";
      status: 400 | 403 | 503;
      code: SessionHandleVerdictCode;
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

/** The doors that start a session: the header's session is not the one they work in. */
const SESSION_START_PATH = /\/focus-sessions(?:\/orchestrate)?\/?$/;

/** Does this request WRITE under the header's session (so its handle must hold)? */
export function isWriteThatBindsSession(
  method: string | undefined,
  path: string | undefined
): boolean {
  const m = (method ?? "").toUpperCase();
  if (m === "GET" || m === "HEAD" || m === "OPTIONS") return false;
  return !(m === "POST" && SESSION_START_PATH.test(path ?? ""));
}

/**
 * Is the header's session refused for THIS request? A session that could not
 * be read is refused on every write, a start included (its rule is unknown, so
 * nothing may begin); a dead or foreign one only where the write binds it.
 */
export function refusesHeaderSession(
  code: SessionHandleVerdictCode,
  method: string | undefined,
  path: string | undefined
): boolean {
  if (code === "SESSION_UNREAD") {
    const m = (method ?? "").toUpperCase();
    return !(m === "GET" || m === "HEAD" || m === "OPTIONS");
  }
  return isWriteThatBindsSession(method, path);
}

/**
 * A header id that names NO session on this pod binds no rule, so the request
 * goes on as if the header were absent (a client holding an id from another
 * pod, or from a session since deleted, still works). A session that exists
 * and is not the caller's stays refused. A failed existence read refuses
 * (`SESSION_UNREAD`), never goes on as "none". Returns the refusal, or `null`
 * to go on with no session.
 */
async function refusalAfterExistence(
  verdict: Extract<SessionHandleVerdict, { kind: "refused" }>,
  handle: string
): Promise<{
  status: 400 | 403 | 503;
  body: { error: string; code: SessionHandleVerdictCode };
} | null> {
  const refused = {
    status: verdict.status,
    body: { error: verdict.error, code: verdict.code },
  };
  if (verdict.code !== "SESSION_NOT_YOURS") return refused;
  try {
    return (await readSessionExists(handle)) ? refused : null;
  } catch (err) {
    logger.warn(
      { err, sessionId: handle },
      "hub: session existence read failed"
    );
    return {
      status: 503,
      body: {
        error:
          "The session named on this request could not be read. Nothing was written; try again.",
        code: "SESSION_UNREAD",
      },
    };
  }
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
      // A header that names a session the caller cannot name (somebody
      // else's, a room they left) is refused where it would bind a WRITE to
      // that session's rule; one that names NO session on this pod goes on
      // with none (`refusalAfterExistence`). A read binds nothing, and a call
      // that STARTS a session names none; refusing those would leave a client
      // holding such an id unable to read anything or begin again. They go on
      // with no session.
      if (refusesHeaderSession(verdict.code, c.req.method, c.req.path)) {
        const refusal = await refusalAfterExistence(verdict, raw.trim());
        if (refusal) return c.json(refusal.body, refusal.status);
      }
      await next();
      return;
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
 * the request BODY names: the body's when it is the caller's own (the more
 * exact of the two), else the header's. A body handle that is not the
 * caller's, or names no session, is REFUSED (a FORBIDDEN / BAD_REQUEST /
 * INTERNAL `TRPCError`, mapped by `httpStatusForTrpcError`), as the header is,
 * and in the SAME words whether the session is somebody else's or does not
 * exist: the session's rule must hold or the write must not happen. (A handle
 * dropped to "no session" would let the write skip the rule of the session it
 * named.)
 */
export async function requireOwnedSessionHandle(
  userId: string,
  verifiedHandle: string | null | undefined,
  bodyHandle: string | null | undefined
): Promise<string | undefined> {
  if (!bodyHandle || bodyHandle === verifiedHandle)
    return verifiedHandle ?? undefined;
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

/**
 * The session a write is filed in: the one its BODY names, when it is the
 * caller's, else the request's own (the verified header). A body handle that
 * is not the caller's is refused (`requireOwnedSessionHandle`). A route reads a
 * body's session id through here, `requireOwnedSessionHandle` or
 * `resolveVerifiedSessionId` (`body-session-id-is-checked.test.ts`).
 */
export async function sessionOfWrite(
  c: { get: (key: string) => unknown },
  bodyHandle: string | null | undefined
): Promise<string | undefined> {
  return requireOwnedSessionHandle(
    c.get("userId") as string,
    c.get("sessionId") as string | undefined,
    bodyHandle
  );
}
