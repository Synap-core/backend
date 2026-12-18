/**
 * Shared OpenAPI primitives for Hub Protocol REST.
 *
 * - `IdempotencyKeyHeader` — opt-in `Idempotency-Key` header documented on
 *   every write (POST/PUT/PATCH/DELETE) operation. The middleware itself lives
 *   in `_middleware/idempotency.ts`.
 * - `ErrorSchema` — canonical `{ error: string }` payload returned by every
 *   non-2xx handler in the hub.
 * - `errorResponse` / `okJson` — small helpers so per-resource files don't
 *   repeat the same `content: { "application/json": { schema } }` boilerplate.
 *
 * These are intentionally thin so callers can compose richer route configs.
 */

import { z } from "@hono/zod-openapi";

/** Reusable opt-in idempotency header parameter. */
export const IdempotencyKeyHeader = z
  .string()
  .min(8)
  .max(256)
  .optional()
  .openapi({
    param: {
      name: "Idempotency-Key",
      in: "header",
      required: false,
    },
    description:
      "Optional UUID/ULID; identical (key, body, user) returns cached 2xx response for 24h.",
    example: "01HV3RZJ4M5T7Q9Z3E0X2B6N8K",
  });

/**
 * The text form Postgres accepts for a `uuid` column: 8-4-4-4-12 hex, any
 * version/variant nibble. Deliberately NOT zod's `.uuid()` (RFC 9562 — it
 * rejects version/variant nibbles Postgres happily stores, so a valid stored
 * id could be refused at the door). The ONE copy: `_shared.ts`'s `isUuid` and
 * `uuidPathParam` read this constant.
 */
export const PG_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Canonical REQUEST-input schema for a caller-supplied id bound to a Postgres
 * `uuid` column (query string or JSON body) — the sibling of `_shared.ts`'s
 * `uuidPathParam`. Use it for every `workspaceId` a Hub route accepts.
 *
 * WHY: `workspaceId: z.string()` accepts anything; the value then reaches a
 * `uuid` column comparison (e.g. `verifyWorkspaceReadAccess`), Postgres throws
 * `invalid input syntax for type uuid` (22P02), and the route's catch turns a
 * caller mistake into a 500 (reproduced live 2026-09-25:
 * `GET /entities?workspaceId=notauuid` → 500). A malformed id is a CLIENT
 * error and must be a 400 at the door.
 *
 * The EMPTY string is accepted on purpose: every handler reading these params
 * treats `""` as "absent" (`query.workspaceId || null`), and callers (CLI with
 * an unset env var) do send `?workspaceId=`. Refusing it would be a behaviour
 * change riding on a bug fix. Chain `.optional()` / `.nullable()` as needed.
 *
 * Kept in this pure module (not `_shared.ts`) so `_codecs/*` request schemas
 * can use it without importing the router graph `_shared.ts` pulls in.
 * Tripwire: `__tripwires__/hub-workspace-id-input-is-uuid.test.ts` walks the
 * live OpenAPI registry, so a new route joins the scan by existing.
 */
export const uuidQueryParam = z
  .string()
  .refine((v) => v === "" || PG_UUID_RE.test(v), {
    message:
      "must be a full 36-character UUID (8-4-4-4-12 hex). A truncated, " +
      "display-shortened or slug value will not resolve — re-fetch the full " +
      "id (e.g. GET /api/hub/workspaces) and retry.",
  });

/**
 * The NON-EMPTY sibling of `uuidQueryParam`: a required id (path params, a
 * body field that must name a row). Same `PG_UUID_RE` shape — so a path, a
 * query and a body carrying the same stored id validate identically.
 * `_shared.ts`'s `uuidPathParam` IS this schema.
 */
export const uuidParam = z
  .string()
  .regex(PG_UUID_RE, {
    message:
      "must be a full 36-character UUID (8-4-4-4-12 hex). A truncated or " +
      "display-shortened id will not resolve — re-fetch the full id from the " +
      "corresponding list endpoint (e.g. GET /api/hub/entities) and retry.",
  })
  .openapi({ format: "uuid" });

/**
 * `supersedes` on the filing doors that take it (plan 8032a127 D3,
 * `supersedesDoors()`): read and refused by the door's wrapper
 * (`_middleware/supersedes.ts`) before the route runs, declared here so the
 * contract says it. A plain string: a malformed id is the door's 409, said
 * in the same words as MCP's.
 */
export const SupersedesBodyField = z
  .string()
  .optional()
  .describe(
    "The id of a FAILED proposal (status approval_failed) filed for the same person that this request replaces, corrected. The proposal this call files for review ends it (withdrawn, supersededBy = the new one); refused with 409 SUPERSEDES_REFUSED (nothing filed) when it names no such proposal. The answer carries supersedes: { proposalId, replacedBy, note? }. Its author repairs a failed proposal with a revision instead."
  );

/** Canonical error envelope returned by every hub handler. */
export const ErrorSchema = z
  .object({
    error: z.string(),
    /**
     * On a 400 for a body or query that failed validation: dotted field path
     * (`items.0.title`; `""` = the input as a whole) → its messages. The same
     * projection as tRPC `error.data.fieldErrors` (`utils/zod-field-errors.ts`).
     */
    fieldErrors: z.record(z.string(), z.array(z.string())).optional(),
    /**
     * On a LIMIT (no capability, no kind of space by that name here): the
     * marketplace offer, so the caller grows the pod instead of stopping
     * (`services/access-requests/limit-enhance.ts`).
     */
    enhance: z
      .object({
        limit: z.enum(["capability", "domain"]),
        search: z.object({
          verbId: z.literal("market.search"),
          query: z.string(),
          kind: z.enum(["capability", "template"]),
        }),
        install: z.object({
          verbId: z.literal("market.install"),
          proposes: z.literal(true),
        }),
        suggestion: z.string(),
      })
      .optional()
      .describe(
        "A limit the pod can grow past: run market.search with search.query and search.kind, then offer market.install (a proposal) tied to the task."
      ),
  })
  .openapi("HubError");

/**
 * Build a standard JSON response entry for a given Zod schema.
 * Used by route configs in per-resource files.
 */
export function jsonContent<T extends z.ZodType>(
  schema: T,
  description: string
) {
  return {
    description,
    content: {
      "application/json": {
        schema,
      },
    },
  };
}

/** Generic error response entry. */
export function errorResponse(description: string) {
  return jsonContent(ErrorSchema, description);
}

/** Standard write-response set: 401, 403, 500. Spread into responses object. */
export const writeErrorResponses = {
  400: errorResponse("Bad request"),
  401: errorResponse("Unauthorized"),
  403: errorResponse("Forbidden — missing scope or workspace access"),
  500: errorResponse("Internal error"),
} as const;

/** Standard read-response set: 401, 403, 500. */
export const readErrorResponses = {
  401: errorResponse("Unauthorized"),
  403: errorResponse("Forbidden — missing scope or workspace access"),
  500: errorResponse("Internal error"),
} as const;

/**
 * Every status `httpStatusForTrpcError` (`_shared.ts`) can return. Spread FIRST
 * into a route's `responses` whose catch maps through that helper, so the typed
 * handler may return the mapped status (route-specific entries after it win).
 */
export const trpcErrorResponses = {
  400: errorResponse("Bad request — the wrapped door refused the input"),
  403: errorResponse("Forbidden"),
  404: errorResponse("Not found"),
  409: errorResponse("Conflict — a refusal the caller can act on"),
  412: errorResponse("Precondition failed"),
  500: errorResponse("Internal error"),
} as const;

/** Bearer-auth security requirement for protected routes. */
export const bearerSecurity = [{ bearerAuth: [] }];
