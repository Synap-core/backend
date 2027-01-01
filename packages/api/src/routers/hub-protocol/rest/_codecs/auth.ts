/**
 * Auth Wire Codecs — Hub Protocol REST schemas for the auth surface.
 *
 * - `AuthStatusSchema` — response from `GET /auth/status`. Mirrors the bearer
 *   key + owning user, used by Eve CLI and similar operators to introspect
 *   their credential ("which key am I sending? does it have the scopes I
 *   think it does? when does it expire?").
 * - `OwnGrantSchema` — response from `GET /auth/grant`: the calling
 *   credential's grant by place (pod-wide, spaces, anywhere).
 * - `AuthErrorEnvelopeSchema` — closed-set 401 envelope. Source-of-truth
 *   shape lives in `utils/auth-error.ts`; this is the OpenAPI mirror so the
 *   `/openapi.json` doc references a named schema.
 */

import { z } from "@hono/zod-openapi";

/**
 * Wire shape returned by `GET /api/hub/auth/status` for a valid bearer.
 *
 * `keyIdPrefix` is the first 8 chars of the api_keys.id — safe to log,
 * sufficient to correlate auth failures with the rejected key.
 *
 * `userEmail` / `userName` come from the users row joined to the api_keys
 * row. They MAY be null — agent users (created via `/setup/agent`) often
 * carry only a synthetic email.
 */
export const AuthStatusSchema = z
  .object({
    keyId: z.string().uuid(),
    keyIdPrefix: z.string(),
    userId: z.string(),
    userEmail: z.string().nullable(),
    userName: z.string().nullable(),
    name: z.string().nullable().describe("Human-friendly key name."),
    scopes: z.array(z.string()),
    createdAt: z.string().datetime(),
    expiresAt: z.string().datetime().nullable(),
    lastUsedAt: z.string().datetime().nullable(),
    parentKeyId: z.string().uuid().nullable(),
    isActive: z.boolean(),
    // Keep the enum in sync with the `$type<>` union at api-keys.ts:56-58.
    keyType: z.enum([
      "hub_inbound",
      "user_pat",
      "system",
      "service",
      "is_internal",
    ]),
    workspaceId: z.string().uuid().nullable(),
    /**
     * What this key may touch — its grant, read-only (ids and permission
     * patterns, never a secret). `isFullAccess` is the same predicate the
     * owner-only doors (app connect) apply; `summary` is the same phrase their
     * refusal prints. null = no grant was read for this request.
     */
    access: z
      .object({
        isFullAccess: z.boolean(),
        summary: z.string(),
        scopes: z.array(
          z.object({
            permissions: z.array(z.string()),
            workspaceIds: z
              .array(z.string())
              .nullable()
              .describe(
                'The spaces the scope is limited to (null = not limited). Exactly `["00000000-0000-0000-0000-000000000000"]` is the pod place: an app\'s writes at the rows in no space.'
              ),
            projectIds: z.array(z.string()).nullable(),
            entityIds: z.array(z.string()).nullable(),
          })
        ),
        clientId: z.string().nullable(),
      })
      .nullable(),
  })
  .openapi("AuthStatus");

/**
 * Wire shape of `GET /api/hub/auth/grant` — what the calling credential holds,
 * by place (`describeOwnGrant`, services/key-grant.ts): what an app reads to
 * explain itself ("this app can see notes in Brand, and playbooks everywhere
 * in your pod"). Only ever the caller's own grant.
 */
export const OwnGrantSchema = z
  .object({
    holder: z
      .enum(["app", "key"])
      .describe(
        "`app`: an app's token (its grant names the app); `key`: any other key."
      ),
    clientId: z
      .string()
      .nullable()
      .describe("The app the credential acts as, or null."),
    isFullAccess: z
      .boolean()
      .describe("True only for unrestricted full access (`*`, no limit)."),
    summary: z
      .string()
      .describe("The limit in words, as `/auth/status` prints it."),
    parts: z.array(
      z.object({
        permissions: z.array(z.string()),
        place: z
          .enum(["pod", "podPlace", "spaces", "anywhere"])
          .describe(
            "`pod`: reads everywhere in the pod (an app's pod-wide reads); `podPlace`: writes at the pod place, the rows in no space (an app's); `spaces`: only in `spaces` (none = nowhere); `anywhere`: not limited to spaces."
          ),
        spaces: z.array(
          z.object({ id: z.string(), name: z.string().nullable() })
        ),
        projectIds: z.array(z.string()).nullable(),
        entityIds: z.array(z.string()).nullable(),
      })
    ),
  })
  .openapi("OwnGrant");

/** OpenAPI mirror of the standardized 401 envelope from `auth-error.ts`. */
export const AuthErrorEnvelopeSchema = z
  .object({
    error: z.literal("unauthorized"),
    reason: z.enum([
      "key_revoked",
      "missing_scope",
      "expired",
      "invalid_format",
      "no_auth",
      "no_access",
    ]),
    message: z.string(),
    missingScope: z.string().optional(),
    keyIdPrefix: z.string().optional(),
  })
  .openapi("AuthErrorEnvelope");

/**
 * Wire shape of `GET /api/hub/auth/key-state` — the HOLDER's view of the key it
 * presents, whether or not that key authenticates (`services/key-holder-state.ts`).
 * An unknown secret answers `{ state: "unknown" }` and nothing else.
 */
export const KeyHolderStateSchema = z
  .object({
    state: z.enum([
      "active",
      "awaiting_approval",
      "revoked",
      "expired",
      "no_access",
      "unknown",
    ]),
    keyIdPrefix: z.string().optional(),
    keyId: z.string().uuid().optional(),
    agentType: z.string().nullable().optional(),
    instanceId: z.string().nullable().optional(),
    instanceLabel: z
      .string()
      .nullable()
      .optional()
      .describe("The computer's name this key was made on; null = unlabelled."),
    createdAt: z.string().datetime().optional(),
    expiresAt: z.string().datetime().nullable().optional(),
    approvalUrl: z
      .string()
      .optional()
      .describe("awaiting_approval: the page where the owner approves it."),
    revokedAt: z.string().datetime().nullable().optional(),
    revokedReason: z.string().nullable().optional(),
    replacedBy: z
      .object({
        createdAt: z.string().datetime(),
        instanceId: z.string().nullable(),
        instanceLabel: z.string().nullable().optional(),
      })
      .nullable()
      .optional()
      .describe(
        "revoked by replacement: when the replacing connection was created, and on which instance."
      ),
  })
  .openapi("KeyHolderState");
