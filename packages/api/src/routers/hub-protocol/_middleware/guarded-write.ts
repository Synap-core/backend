/**
 * The Hub REST half of the guarded write doors (`services/write-receipts/
 * write-requests.ts`, plan 7684aee5 A): a route in `GUARDED_HUB_WRITE_ROUTES`
 * registers its handler through {@link guardedHubWrite}.
 *
 *  - No answer delivered means not done yet: a twin sent while the first
 *    runs gets 409 `IN_PROGRESS` (with its `operationId`), a retry of a write
 *    whose answer never reached its caller gets that answer
 *    (`X-Idempotent-Replay: true`), a delivered write is never collapsed.
 *  - Still running at the end of the request's budget (the guard's timeout,
 *    or the caller's `X-Synap-Deadline-Ms`): 202 `pending` with an
 *    `operationId` and `Location: /api/hub/operations/<id>`.
 *  - An `Idempotency-Key` header keeps its 24-hour replay; the same key with
 *    another body is refused 422 `IDEMPOTENCY_KEY_REUSED`.
 *
 * WHY A HANDLER WRAPPER, NOT A MIDDLEWARE: Hono keeps the FIRST response a
 * chain answers (`compose`: a handler's response is dropped once the context
 * is finalized). A middleware that answered `pending` would never see the
 * handler's real answer afterwards, and could not keep it for the retry. The
 * wrapper holds the handler's own return value. (The opt-in `Idempotency-Key`
 * middleware skips these routes: one claim per request.)
 */

import type { Context } from "hono";
import type { HubVariables } from "../rest/_shared.js";
import {
  guardedHubWriteRoute,
  runWriteRequest,
  type WriteAnswerCodec,
} from "../../../services/write-receipts/write-requests.js";
import { hashWriteRequest } from "../../../services/write-receipts/write-receipts.js";
import { hubRelativePath } from "../../../middleware/hub-request-guard.js";
import { DEFAULT_SECRET_BODY_PATTERN } from "./idempotency.js";

/** The Hub read of one operation (`rest/operations.ts`). */
export function operationPath(operationId: string): string {
  return `/api/hub/operations/${operationId}`;
}

function json(
  body: unknown,
  status: number,
  headers: Record<string, string> = {}
) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

/** The answers of a guarded Hub write. */
export function hubWriteCodec(key: string | null): WriteAnswerCodec<Response> {
  return {
    async store(res) {
      const clone = res.clone();
      const text = await clone.text();
      const ok = res.status >= 200 && res.status < 300;
      return {
        ok,
        status: res.status,
        // A body that looks like it carries a secret is never kept: a replay
        // then says the write is done instead of repeating it.
        body: DEFAULT_SECRET_BODY_PATTERN.test(text) ? null : text,
        contentType: clone.headers.get("content-type") ?? "application/json",
      };
    },
    replay: (stored) =>
      new Response(
        stored.body ??
          JSON.stringify({
            outcome: "duplicate-ignored",
            ...(key ? { idempotencyKey: key } : {}),
            message:
              "This request already ran; nothing was written again. Its response was not kept: read what it made with a get route.",
          }),
        {
          status: stored.status,
          headers: {
            "Content-Type":
              stored.body !== null && stored.contentType
                ? stored.contentType
                : "application/json",
            "X-Idempotent-Replay": "true",
          },
        }
      ),
    pending: (operationId) =>
      json(
        {
          outcome: "pending",
          status: "pending",
          writeAck: "pending",
          operationId,
          operation: operationPath(operationId),
          message:
            "The write is still running; it will not run twice. Read its answer at `operation`, or send the same request again.",
        },
        202,
        { Location: operationPath(operationId) }
      ),
    inProgress: (operationId) =>
      json(
        {
          error: "IN_PROGRESS",
          code: "IN_PROGRESS",
          outcome: "in_progress",
          ...(operationId
            ? { operationId, operation: operationPath(operationId) }
            : {}),
          ...(key ? { idempotencyKey: key } : {}),
          message:
            "The same request is still running; ask again in a few seconds.",
        },
        409,
        { "Retry-After": "5" }
      ),
    refused: (reason) =>
      reason === "key_reused"
        ? json(
            {
              error: "Idempotency-Key reused",
              code: "IDEMPOTENCY_KEY_REUSED",
              message:
                "This Idempotency-Key was already used for a different request. Nothing was changed: use a new key for a new write.",
            },
            422
          )
        : json(
            {
              error: "Write lookup failed",
              code: "WRITE_LOOKUP_FAILED",
              outcome: "not_sent",
              message:
                "The pod could not check whether this request already ran. Nothing was sent: retry in a moment.",
            },
            503
          ),
  };
}

/** A Hub route's context, for any path and input. */
type HubContext = Context<{ Variables: HubVariables }, any, any>;

/** Set on a handler registered through {@link guardedHubWrite}: its path. */
export const GUARDED_HUB_WRITE: unique symbol = Symbol.for(
  "synap.guardedHubWrite"
);

/**
 * Register a guarded Hub write route's handler through this:
 * `app.post("/capture/graph", guardedHubWrite("/capture/graph", async (c) => …))`.
 * The path must be declared in `GUARDED_HUB_WRITE_ROUTES` (a typo fails at
 * boot, never silently unguarded).
 */
export function guardedHubWrite(
  path: string,
  handler: (c: HubContext) => Response | Promise<Response>
): (c: HubContext) => Promise<Response> {
  const route = guardedHubWriteRoute("POST", path);
  if (!route) {
    throw new Error(
      `guardedHubWrite: POST ${path} is not in GUARDED_HUB_WRITE_ROUTES`
    );
  }
  const guarded = async (c: HubContext): Promise<Response> => {
    const principal = c.get("userId") as string | undefined;
    if (!principal) return handler(c);
    const raw =
      c.req.header("idempotency-key") ?? c.req.header("Idempotency-Key");
    const key = raw?.trim() ? raw.trim() : null;
    if (key && (key.length < 8 || key.length > 256)) {
      return json({ error: "Idempotency-Key must be 8-256 chars" }, 400);
    }
    let bodyText = "";
    try {
      bodyText = await c.req.text();
    } catch {
      bodyText = "";
    }
    // A Synap app's device token partitions by device too (as the
    // Idempotency-Key middleware does).
    const deviceId = c.get("personDeviceId" as never) as string | undefined;
    return runWriteRequest(
      {
        principal: deviceId ? `${principal}#device:${deviceId}` : principal,
        door: `hub:POST ${hubRelativePath(c.req.path)}`,
        requestHash: hashWriteRequest(bodyText),
        explicitKey: key,
        external: route.external,
      },
      async () => handler(c),
      hubWriteCodec(key)
    );
  };
  // The served route's handler says it is guarded (the doors tripwire reads
  // it), and reads as the route's own handler: the route classification
  // tripwire (`grant-door-classification`) judges a route by its handler's
  // source, which must stay the handler's, not this wrapper's.
  Object.defineProperty(guarded, "toString", {
    value: () => `${String(handler)}\n/* guardedHubWrite(${path}) */`,
  });
  return Object.defineProperty(guarded, GUARDED_HUB_WRITE, { value: path });
}
