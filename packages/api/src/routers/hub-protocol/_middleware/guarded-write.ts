/**
 * The Hub REST half of the guarded write doors (`services/write-receipts/
 * write-requests.ts`, plan 7684aee5 A). EVERY Hub write route is guarded when
 * it is registered ({@link guardHubWrites}, installed once on the Hub app
 * before its route slices): its own handler runs through
 * {@link guardedHubWrite}. A new write route is guarded by existing.
 *
 *  - No answer delivered means not done yet: a twin sent while the first
 *    runs gets 409 `IN_PROGRESS` (with its `operationId`), a retry of a write
 *    whose answer never reached its caller gets that answer
 *    (`X-Idempotent-Replay: true`), a delivered write is never collapsed.
 *  - Still running at the end of the request's budget (the guard's timeout,
 *    or the caller's `X-Synap-Deadline-Ms`): 202 `pending` with an
 *    `operationId` and `Location: /api/hub/operations/<id>`.
 *  - An `Idempotency-Key` header keeps its 24-hour replay; the same key with
 *    another request is refused 422 `IDEMPOTENCY_KEY_REUSED`.
 *
 * NOT GUARDED (allowlisted `no-principal-or-secret` in `__tripwires__/
 * write-request-doors.allowlist.json`): a route that runs before auth (no
 * person to key a record on: `hubAuthSkipped`) or answers a one-shot secret
 * or credential ({@link SECRET_HUB_WRITE_PATHS}): never recorded, never
 * replayed. A POST the grant fence classes a read (`hubRouteClass`) writes
 * nothing and is not a write door, unless it is listed in
 * {@link GUARDED_FENCE_READ_ROUTES} (a read by the grant's gate that writes).
 *
 * WHY A HANDLER WRAPPER, NOT A MIDDLEWARE: Hono keeps the FIRST response a
 * chain answers (`compose`: a handler's response is dropped once the context
 * is finalized). A middleware that answered `pending` would never see the
 * handler's real answer afterwards, and could not keep it for the retry. The
 * old opt-in `Idempotency-Key` middleware had exactly this defect: it read
 * the request guard's 503 as the handler's answer and gave up its claim, so a
 * timed-out keyed write ran again on retry (finding 31a0529b). It is retired:
 * the wrapper holds the handler's own return value.
 */

import { createHash } from "node:crypto";
import type { Context, Next } from "hono";
import type { HubVariables } from "../rest/_shared.js";
import {
  runWriteRequest,
  type WriteAnswerCodec,
} from "../../../services/write-receipts/write-requests.js";
import {
  classifyHubRestRequest,
  hubRelativePath,
} from "../../../middleware/hub-request-guard.js";
import { hubRouteClass } from "../../../access/grant-door-fence.js";
import { hubAuthSkipped } from "./auth-skip.js";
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

/** A response read as it arrives (a stream): never buffered to be kept. */
const STREAMED_RESPONSE = /^(text\/event-stream|application\/x-ndjson)/i;

/** The answers of a guarded Hub write. */
export function hubWriteCodec(key: string | null): WriteAnswerCodec<Response> {
  return {
    async store(res) {
      const ok = res.status >= 200 && res.status < 300;
      const contentType = res.headers.get("content-type") ?? "application/json";
      // A stream is never read to be kept (that would hold the answer until
      // the stream ends): a replay says the write is done.
      if (STREAMED_RESPONSE.test(contentType)) {
        return { ok, status: res.status, body: null, contentType };
      }
      const text = await res.clone().text();
      return {
        ok,
        status: res.status,
        // A body that looks like it carries a secret is never kept: a replay
        // then says the write is done instead of repeating it.
        body: DEFAULT_SECRET_BODY_PATTERN.test(text) ? null : text,
        contentType,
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

// ── Which routes ──────────────────────────────────────────────────────────

/** A Hub route's context, for any path and input. */
type HubContext = Context<{ Variables: HubVariables }, any, any>;
type HubHandler = (c: HubContext, next: Next) => unknown;

const WRITE_METHODS: ReadonlySet<string> = new Set([
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
]);

/**
 * Routes (relative to the Hub base, any method) that answer a one-shot
 * secret or credential, or run under their own out-of-band auth: never
 * recorded, never replayed (the retired `Idempotency-Key` middleware skipped
 * the same list).
 */
export const SECRET_HUB_WRITE_PATHS: readonly string[] = [
  "/setup/agent", // a one-shot `hubApiKey`
  "/setup/service", // a one-shot `serviceKey`
  "/entity-share/deliver", // CP JWT auth, no person
  "/setup/magic-link", // a signed setup JWT
  "/setup/first-admin",
  "/setup/accept-invite",
  "/federation/oidc-config", // CP issuer signature
  "/mcp/redeem", // an `apiKey`
  "/mcp/revoke",
  "/setup/device", // the device door: no credential yet
  "/setup/device/token", // one-shot keys
  "/keys/requests", // the poll secret (`request_code`)
  "/keys/requests/token", // a one-shot key
  "/calendar/feed", // the plaintext feed URL, once
  "/calendar/feed/rotate",
  "/delegation/refresh", // a fresh IS delegation token
  "/keys/rotate-cli", // a new CLI key
  "/apps/:id/key", // an app's key
  "/host-jobs/:id/agent-key", // an agent's key for a host job
  "/vault/redeem", // a vault secret's value
  "/forms/:id/rotate-token", // a form's new public token
  "/focus-sessions/:id/code-pass", // a run's code host token
  "/focus-sessions/:id/github-pass", // the same, by its older name
];

/**
 * Hub write routes whose effect leaves the pod: a failed lookup refuses them
 * (nothing sent) instead of running them unguarded.
 */
export const EXTERNAL_HUB_WRITE_ROUTES: readonly string[] = [
  "POST /capabilities/execute",
  // One provider read, spending the owner's LinkedIn lookup budget (it writes
  // the measured reach back); the effect leaves the pod.
  "POST /channels/linkedin-reach/:personId",
  // An AI command run: a turn of the person's Synap AI (the IS, AI credits).
  "POST /commands/:id/run",
];

/**
 * POSTs the grant fence classes a read (`GRANT_REST_POST_READS`: its own
 * gate decides what the key may do) that run a write all the same: guarded
 * like any write route (`POST /capabilities/execute` runs a capability;
 * `POST /catalog/refresh` rewrites the `cp_catalog_cache` mirror;
 * `POST /channels/linkedin-reach/:personId` writes a measurement;
 * `POST /commands/:id/run` makes a thread and a run and starts an AI turn:
 * a timed-out retry must never run the command twice).
 *
 * NOT here, on purpose: `POST /chat/turns` (and `/chat/stream`) answer an SSE
 * stream and own their retry key (`clientRequestId`: a retry reconnects to the
 * SAME turn). The wrapper would answer a retry `duplicate-ignored` JSON
 * instead of the reconnect, breaking that contract (finding 4d8b5f83).
 */
export const GUARDED_FENCE_READ_ROUTES: readonly string[] = [
  "POST /capabilities/execute",
  "POST /catalog/refresh",
  "POST /channels/linkedin-reach/:personId",
  "POST /commands/:id/run",
];

/**
 * Hub write routes whose OWN durable key is the truth (finding #2127): the
 * route reads the `Idempotency-Key` header (or a body key) itself, bounds it
 * itself, and dedupes on it in the write's own transaction, so its retry
 * answers the FIRST result marked `duplicate: true`. The wrapper never takes
 * that header as its explicit key there: it would replay its stored first
 * answer before the route ran (no `duplicate`), and refuse a 1-7 character
 * key the route accepts (two length rules for one key). Still guarded: a
 * twin sent while the first runs gets 409, a timeout answers `pending`, and
 * an answer never delivered is replayed to the retry. The header is folded
 * into the request's fingerprint, so two different keys are never collapsed.
 *
 * `POST /agent-runs`: the run's `event_outbox` dedupe key (E-delta1).
 */
export const ROUTE_KEYED_HUB_WRITES: readonly string[] = ["POST /agent-runs"];

const PARAM_ID = "3f2a1b4c-5d6e-4f70-8192-a3b4c5d6e7f8";

/** `/files/:entityId/url` → a path the fence's patterns can be asked about. */
export function concreteHubPath(path: string): string {
  return path
    .replace(/:[A-Za-z0-9_]+(\{[^}]*\})?\??/g, PARAM_ID)
    .replace(/\*/g, "x");
}

/**
 * Why a Hub write route is not under the wrapper, or null when it is. A
 * non-write method, or a POST the fence classes a read, is not a write door
 * at all (`"not-a-write"`).
 */
export function unguardedHubRoute(
  method: string,
  path: string
): "not-a-write" | "no-principal-or-secret" | null {
  const m = method.toUpperCase();
  if (!WRITE_METHODS.has(m)) return "not-a-write";
  const concrete = concreteHubPath(path);
  if (
    hubRouteClass(m, concrete) === "read" &&
    !GUARDED_FENCE_READ_ROUTES.includes(`${m} ${path}`)
  )
    return "not-a-write";
  if (
    SECRET_HUB_WRITE_PATHS.includes(path) ||
    hubAuthSkipped(`/api/hub${concrete}`)
  ) {
    return "no-principal-or-secret";
  }
  return null;
}

// ── The wrapper ───────────────────────────────────────────────────────────

/** Set on a handler registered through {@link guardedHubWrite}: its path. */
export const GUARDED_HUB_WRITE: unique symbol = Symbol.for(
  "synap.guardedHubWrite"
);

/**
 * The request's fingerprint: its query and focus session (when present) and
 * its body, read from a CLONE so the handler still reads the body itself
 * (a multipart form included). A body an earlier handler already parsed (a
 * validator) is read from Hono's cache. null: the body was consumed where
 * this cannot read it again, so the request cannot be told from another.
 */
async function requestHash(c: HubContext): Promise<string | null> {
  const h = createHash("sha256");
  const search = new URL(c.req.url).search;
  if (search) h.update(`query:${search}\n`);
  const session = c.get("sessionId");
  if (session) h.update(`session:${session}\n`);
  if (Object.keys(c.req.bodyCache).length > 0) {
    h.update(await c.req.text());
    return h.digest("hex");
  }
  const raw = c.req.raw;
  if (raw.bodyUsed) return null;
  if (!raw.body) return h.digest("hex");
  const reader = raw.clone().body!.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    h.update(value);
  }
  return h.digest("hex");
}

/**
 * An upload's body is never read to fingerprint it (it can be large), nor a
 * body consumed before the wrapper: the request is fingerprinted by what it
 * declares, and never collapsed by its content (an explicit key still pins
 * it; it still answers `pending`).
 */
function uploadHash(c: HubContext): string {
  return createHash("sha256")
    .update(
      [
        "upload",
        new URL(c.req.url).search,
        c.req.header("content-type") ?? "",
        c.req.header("content-length") ?? "",
      ].join("\n")
    )
    .digest("hex");
}

/**
 * Whose write this is: the person, the agent acting for them (as the MCP
 * door keys it, `mcpReceiptPrincipal`: one agent never gets another's
 * answer) and a Synap app's device (another device of the same person never
 * gets an answer this device's request earned). null: no person.
 */
export function hubWritePrincipal(c: HubContext): string | null {
  const userId = c.get("userId") as string | undefined;
  if (!userId) return null;
  const agent = c.get("agentUserId") as string | undefined;
  const device = c.get("personDeviceId") as string | undefined;
  return `${userId}${agent ? `#agent:${agent}` : ""}${device ? `#device:${device}` : ""}`;
}

/**
 * The requests already running under a guarded handler: a handler that falls
 * through (`next()`) to another route's guarded handler runs it as part of
 * the same write, never as a second one (it would meet its own marker).
 */
const insideGuard = new WeakSet<object>();

/**
 * Wrap one Hub write route's own handler (`method path` as registered,
 * relative to the Hub base). {@link guardHubWrites} does it for every write
 * route; call it directly only on an app it is not installed on (a test).
 */
export function guardedHubWrite(
  method: string,
  path: string,
  handler: HubHandler
): (c: HubContext, next: Next) => Promise<Response> {
  const m = method.toUpperCase();
  const external = EXTERNAL_HUB_WRITE_ROUTES.includes(`${m} ${path}`);
  const upload = classifyHubRestRequest(m, concreteHubPath(path)) === "upload";
  const routeKeyed = ROUTE_KEYED_HUB_WRITES.includes(`${m} ${path}`);
  const guarded = async (c: HubContext, next: Next): Promise<Response> => {
    const run = async () => (await handler(c, next)) as Response;
    const principal = hubWritePrincipal(c);
    if (!principal || insideGuard.has(c)) return run();
    insideGuard.add(c);
    const raw =
      c.req.header("idempotency-key") ?? c.req.header("Idempotency-Key");
    const header = raw?.trim() ? raw.trim() : null;
    // A route that owns its key (`ROUTE_KEYED_HUB_WRITES`) bounds and
    // honours it itself.
    const key = routeKeyed ? null : header;
    if (key && (key.length < 8 || key.length > 256)) {
      return json({ error: "Idempotency-Key must be 8-256 chars" }, 400);
    }
    const body = upload ? null : await requestHash(c);
    const content =
      body !== null && routeKeyed && header
        ? createHash("sha256")
            .update(`${body}\nidempotency-key:${header}`)
            .digest("hex")
        : body;
    return runWriteRequest(
      {
        principal,
        door: `hub:${m} ${hubRelativePath(c.req.path)}`,
        requestHash: content ?? uploadHash(c),
        explicitKey: key,
        external,
        // Never collapsed by a content it could not read (an upload's body).
        repeatable: content === null,
      },
      run,
      hubWriteCodec(key)
    );
  };
  // The served route's handler says it is guarded (the doors tripwire reads
  // it), and reads as the route's own handler: the route classification
  // tripwire (`grant-door-classification`) judges a route by its handler's
  // source, which must stay the handler's, not this wrapper's.
  Object.defineProperty(guarded, "toString", {
    value: () => `${String(handler)}\n/* guardedHubWrite(${m} ${path}) */`,
  });
  return Object.defineProperty(guarded, GUARDED_HUB_WRITE, { value: path });
}

/** The handlers of one registration, the route's own (the last) wrapped. */
function wrapLast(method: string, path: string, handlers: unknown[]) {
  if (handlers.length === 0 || unguardedHubRoute(method, path) !== null)
    return handlers;
  const last = handlers[handlers.length - 1] as HubHandler;
  return [...handlers.slice(0, -1), guardedHubWrite(method, path, last)];
}

/**
 * Guard every write route registered on `app` from now on: `post`, `put`,
 * `patch`, `delete` and `on` (which `openapi` registers through) wrap the
 * route's own handler (the last one; validators before it run first). Install
 * it ONCE on the Hub app, before its route slices
 * (`routers/hub-protocol-rest.ts`).
 */
export function guardHubWrites(app: object): void {
  const target = app as Record<string, (...args: unknown[]) => unknown>;
  for (const name of ["post", "put", "patch", "delete"]) {
    const register = target[name]!;
    target[name] = (first: unknown, ...handlers: unknown[]) =>
      typeof first === "string"
        ? register(first, ...wrapLast(name, first, handlers))
        : register(first, ...handlers);
  }
  const on = target.on!;
  target.on = (method: unknown, path: unknown, ...handlers: unknown[]) => {
    for (const p of [path].flat() as string[])
      for (const m of [method].flat() as string[])
        on(m, p, ...wrapLast(m, p, handlers));
    return app;
  };
}
