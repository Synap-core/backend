/**
 * Hub Protocol REST — capability credentials CRUD (Wave 4).
 *
 * Thin governed door over `services/capabilities/capability-connections.ts` (the
 * single writer). A credential is a `secrets` row carrying `capability_id` — the
 * vault IS the credential registry (plan §3.2). No route ever returns a secret
 * value; the service is owner-gated.
 *
 *   GET    /capabilities/:capabilityId/credentials        (read)
 *   POST   /capabilities/:capabilityId/credentials        (write)
 *   PATCH  /capabilities/:capabilityId/credentials/:id     (write)
 *   DELETE /capabilities/:capabilityId/credentials/:id     (write)
 *   POST   /capabilities/:capabilityId/credentials/:id/check (read)
 */

import { z } from "zod";

import {
  addCredentialWithKeyUse,
  listCredentials,
  removeCredential,
  updateCredential,
} from "../../../services/capabilities/capability-connections.js";
import { checkCredentialKey } from "../../../services/capabilities/credential-key-check.js";

import {
  checkPermissionOrPropose,
  proposedMessageFor,
} from "../../../utils/permission-check.js";
import { jsonGoverned } from "../proposal-response.js";
import { createHubProtocolCallerContext } from "../utils.js";

import { ErrorSchema } from "./_codecs/_openapi.js";
import { registerOpenApi } from "./_codecs/_register.js";
import {
  hasScope,
  logger,
  resolveActingContext,
  type HubHono,
  readJsonBody,
  requireUuidParam,
} from "./_shared.js";
import { hubDoor } from "../../../access/door-rule.js";

// ── OpenAPI schemas ────────────────────────────────────────────────────────────

const CredentialSchema = z.object({
  id: z.string(),
  label: z.string(),
  contextType: z.string().nullable(),
  contextId: z.string().nullable(),
  isDefault: z.boolean(),
  accountHint: z.string().nullable(),
  kind: z.enum(["nango", "vault", "source"]),
  isPodWide: z.boolean(),
  // Merged live-truth fields (capability-connections.listCredentials): the Nango
  // provider key, connection health, and whether the row is a real secrets row or
  // a synthetic live-Nango connection with no registry row yet.
  provider: z.string().nullable(),
  health: z.enum(["connected", "needs_reauth"]),
  persisted: z.boolean(),
});

/**
 * What adding a key did to the capability's tools (see `repoint-stale-key.ts`):
 * a vault key with no context of its own replaces a tool's GONE fixed key.
 */
const KeyUseSchema = z.object({
  repointed: z.array(z.string()),
  proposed: z.array(z.object({ toolId: z.string(), proposalId: z.string() })),
  keptFixedKey: z.array(z.string()),
  failed: z.array(z.object({ toolId: z.string(), reason: z.string() })),
});

const AddedCredentialSchema = CredentialSchema.extend({ keyUse: KeyUseSchema });

const KeyCheckResponseSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("none") }),
  z.object({ status: z.literal("ok") }),
  z.object({
    status: z.literal("failed"),
    code: z.enum([
      "refused",
      "rejected",
      "service_error",
      "unreachable",
      "timeout",
      "not_runnable",
    ]),
    httpStatus: z.number().int().nullable(),
    reason: z.string(),
  }),
]);

const ListCredentialsResponseSchema = z.object({
  credentials: z.array(CredentialSchema),
});

const AddCredentialRequestSchema = z.object({
  label: z.string().min(1).max(255),
  value: z.string().optional(),
  contextType: z.string().nullable().optional(),
  contextId: z.string().nullable().optional(),
  accountHint: z.string().nullable().optional(),
  isDefault: z.boolean().optional(),
  isPodWide: z.boolean().optional(),
});

const UpdateCredentialRequestSchema = z.object({
  label: z.string().min(1).max(255).optional(),
  value: z.string().optional(),
  contextType: z.string().nullable().optional(),
  contextId: z.string().nullable().optional(),
  accountHint: z.string().nullable().optional(),
  isDefault: z.boolean().optional(),
  isPodWide: z.boolean().optional(),
});

/** Map a service error to an HTTP status (owner gate → 403, not found → 404). */
function statusForError(msg: string): 400 | 403 | 404 | 500 {
  const lower = msg.toLowerCase();
  if (lower.includes("not found")) return 404;
  if (
    lower.includes("only pod administrators") ||
    lower.includes("pod administration") ||
    lower.includes("forbidden")
  ) {
    return 403;
  }
  // Vault-only validation (a Nango/account credential can't be pod-wide).
  if (lower.includes("must be a vault key")) return 400;
  return 500;
}

/**
 * The credential's name for a review card: best-effort (a failed lookup files
 * the proposal bare, never blocks it).
 */
async function credentialLabel(
  capabilityId: string,
  credentialId: string,
  userId: string
): Promise<string | null> {
  try {
    const rows = await listCredentials(capabilityId, userId);
    return rows.find((r) => r.id === credentialId)?.label ?? null;
  } catch {
    return null;
  }
}

export function registerCapabilityConnectionsRoutes(app: HubHono): void {
  // ── GET /capabilities/:capabilityId/credentials ─────────────────────────────
  registerOpenApi(app, {
    method: "get",
    path: "/capabilities/{capabilityId}/credentials",
    tags: ["Capabilities"],
    summary: "List a capability's credentials",
    description:
      "Returns metadata for the capability's credentials (vault rows carrying " +
      "capability_id). NEVER returns secret values. Owner-scoped. Requires " +
      "hub-protocol.read.",
    request: { params: z.object({ capabilityId: z.string().uuid() }) },
    responses: {
      200: {
        description: "Credentials",
        schema: ListCredentialsResponseSchema,
      },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  app.get("/capabilities/:capabilityId/credentials", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }
    const capabilityId = requireUuidParam(c, "capabilityId");
    if (capabilityId instanceof Response) return capabilityId;
    try {
      const acting = await resolveActingContext(c, {});
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);
      const credentials = await listCredentials(capabilityId, acting.userId);
      return c.json({ credentials }, 200);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unknown error";
      const status = statusForError(msg);
      if (status === 500)
        logger.error({ err, capabilityId }, "credentials list failed");
      return c.json({ error: msg }, status);
    }
  });

  // ── POST /capabilities/:capabilityId/credentials/:id/check ──────────────────
  registerOpenApi(app, {
    method: "post",
    path: "/capabilities/{capabilityId}/credentials/{id}/check",
    tags: ["Capabilities"],
    summary: "Test a capability credential",
    description:
      "Runs the capability's declared key check (`metadata.keyCheck`: one of " +
      "its own declarative reads, no parameters) with THIS credential, and " +
      "answers `ok`, `failed` (with a code and a short reason) or `none` when " +
      "the capability declares no check. A read: nothing is written or " +
      "proposed; the key and the service's answer are never returned. " +
      "Requires hub-protocol.read.",
    request: {
      params: z.object({
        capabilityId: z.string().uuid(),
        id: z.string().uuid(),
      }),
    },
    responses: {
      200: {
        description: "The check's outcome",
        schema: KeyCheckResponseSchema,
      },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  app.post("/capabilities/:capabilityId/credentials/:id/check", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }
    const capabilityId = requireUuidParam(c, "capabilityId");
    if (capabilityId instanceof Response) return capabilityId;
    const id = requireUuidParam(c, "id");
    if (id instanceof Response) return id;
    try {
      const acting = await resolveActingContext(c, {});
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);
      const outcome = await checkCredentialKey({
        capabilityId,
        credentialId: id,
        actorUserId: acting.userId,
        agentUserId: (c.get("agentUserId") as string | undefined) ?? null,
      });
      return c.json(outcome, 200);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unknown error";
      const status = statusForError(msg);
      if (status === 500)
        logger.error({ err, capabilityId }, "credential check failed");
      return c.json({ error: msg }, status);
    }
  });

  // ── POST /capabilities/:capabilityId/credentials ────────────────────────────
  registerOpenApi(app, {
    method: "post",
    path: "/capabilities/{capabilityId}/credentials",
    tags: ["Capabilities"],
    summary: "Add a credential to a capability",
    description:
      "Server-encrypts and stores a new credential (secrets row) for the " +
      "capability. Promotes it to default when requested or when it is the " +
      "capability's first credential. Requires hub-protocol.write. An agent's " +
      "call is filed as a proposal (202, `status: 'proposed'`): a `value` it " +
      "sends is not kept, the person adds the key on the request and approves it.",
    request: {
      params: z.object({ capabilityId: z.string().uuid() }),
      body: AddCredentialRequestSchema,
    },
    responses: {
      200: {
        description: "Created credential, and which tools now read it",
        schema: AddedCredentialSchema,
      },
      202: {
        description:
          "An agent's call, proposed for the person's review (`{ status: 'proposed', proposalId, reviewUrl }`)",
        schema: z.object({
          status: z.literal("proposed"),
          proposalId: z.string(),
          reviewUrl: z.string().optional(),
          message: z.string().optional(),
        }),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  app.post("/capabilities/:capabilityId/credentials", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }
    const capabilityId = requireUuidParam(c, "capabilityId");
    if (capabilityId instanceof Response) return capabilityId;
    const jsonRead = await readJsonBody(c);
    if (!jsonRead.ok) return jsonRead.res;
    const parsed = AddCredentialRequestSchema.safeParse(jsonRead.body);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid body", details: parsed.error.issues },
        400
      );
    }
    try {
      const acting = await resolveActingContext(c, {});
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);
      // Connecting is the person's act: the gate decides for every caller, and
      // an agent's call is a proposal that never holds the key.
      const { value, ...changes } = parsed.data;
      const needsKey = value !== undefined;
      const perm = await checkPermissionOrPropose({
        userId: acting.userId,
        agentUserId: c.get("agentUserId") as string | undefined,
        workspaceId: null,
        subjectType: "capability",
        action: "add_credential",
        reasoning: needsKey
          ? "Add this key: add it on this request, then approve."
          : "Add this connection.",
        data: {
          capabilityId,
          adds: true,
          needsKey,
          changes,
          name: changes.label,
        },
      });
      if ("denied" in perm && perm.denied) {
        return c.json({ error: perm.reason ?? "Not permitted" }, 403);
      }
      if ("proposalId" in perm && perm.proposalId) {
        return jsonGoverned(c, {
          status: "proposed" as const,
          proposalId: perm.proposalId,
          reviewUrl: perm.reviewUrl,
          message: proposedMessageFor(
            perm.proposalType,
            needsKey
              ? "Adding this key was proposed. The value you sent was not kept: its owner adds the key on the request, then approves it."
              : "Adding this connection was proposed: it is added once its owner approves it."
          ),
        });
      }
      const keyType = c.get("keyType") as string | undefined;
      const credential = await addCredentialWithKeyUse(
        {
          capabilityId,
          actorUserId: acting.userId,
          label: parsed.data.label,
          value: parsed.data.value,
          contextType: parsed.data.contextType,
          contextId: parsed.data.contextId,
          accountHint: parsed.data.accountHint,
          isDefault: parsed.data.isDefault,
          isPodWide: parsed.data.isPodWide,
        },
        // The re-point is a `tools.update`, governed as the key's agent (an
        // agent's key files a proposal), exactly as on the tRPC door.
        async (patch) => {
          const ctx = await createHubProtocolCallerContext(
            acting.userId,
            c.get("scopes") as string[],
            null,
            null,
            (c.get("sessionId") as string | undefined) ?? null,
            keyType === "is_internal"
              ? undefined
              : ((c.get("agentUserId") as string | undefined) ?? undefined),
            keyType,
            c.get("keyWorkspaceId") as string | null | undefined
          );
          const { toolsRouter } = await import("../../tools.js");
          return toolsRouter.createCaller(ctx as never).update(patch);
        }
      );
      return c.json(credential, 200);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unknown error";
      const status = statusForError(msg);
      if (status === 500)
        logger.error({ err, capabilityId }, "credential add failed");
      return c.json({ error: msg }, status);
    }
  });

  // ── PATCH /capabilities/:capabilityId/credentials/:id ───────────────────────
  registerOpenApi(app, {
    method: "patch",
    path: "/capabilities/{capabilityId}/credentials/{id}",
    tags: ["Capabilities"],
    summary: "Update a capability credential",
    description:
      "Updates credential fields; rotates (re-encrypts) when `value` is given; " +
      "enforces a single default. Requires hub-protocol.write. An agent's call " +
      "is filed as a proposal (202, `status: 'proposed'`): a `value` it sends " +
      "is not kept, the person adds the new key on the request and approves it.",
    request: {
      params: z.object({
        capabilityId: z.string().uuid(),
        id: z.string().uuid(),
      }),
      body: UpdateCredentialRequestSchema,
    },
    responses: {
      200: { description: "Updated credential", schema: CredentialSchema },
      202: {
        description:
          "An agent's call, proposed for the person's review (`{ status: 'proposed', proposalId, reviewUrl }`)",
        schema: z.object({
          status: z.literal("proposed"),
          proposalId: z.string(),
          reviewUrl: z.string().optional(),
          message: z.string().optional(),
        }),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  app.patch(
    "/capabilities/:capabilityId/credentials/:id",
    hubDoor({
      class: "governed",
      act: "record.change",
      target: { on: "row", table: "secrets", field: "id" },
    }),
    async (c) => {
      if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
        return c.json(
          { error: "Insufficient scope: hub-protocol.write required" },
          403
        );
      }
      const capabilityId = requireUuidParam(c, "capabilityId");
      if (capabilityId instanceof Response) return capabilityId;
      const id = requireUuidParam(c, "id");
      if (id instanceof Response) return id;
      const jsonRead = await readJsonBody(c);
      if (!jsonRead.ok) return jsonRead.res;
      const parsed = UpdateCredentialRequestSchema.safeParse(jsonRead.body);
      if (!parsed.success) {
        return c.json(
          { error: "Invalid body", details: parsed.error.issues },
          400
        );
      }
      try {
        const acting = await resolveActingContext(c, {});
        if (!acting.ok) return c.json({ error: acting.error }, acting.status);
        // The gate decides for every caller, like DELETE below: a person
        // changes it directly; an agent's call is a proposal. The proposal never
        // holds the key: only `needsKey`, and the person adds the new one on
        // the request (`proposals/repair-setup.ts`).
        const { value, ...changes } = parsed.data;
        const label = await credentialLabel(capabilityId, id, acting.userId);
        const needsKey = value !== undefined;
        const perm = await checkPermissionOrPropose({
          userId: acting.userId,
          agentUserId: c.get("agentUserId") as string | undefined,
          workspaceId: null,
          subjectType: "capability",
          action: "update_credential",
          reasoning: needsKey
            ? "Replace this credential's key: add the new key on this request, then approve."
            : "Change this credential's settings.",
          data: {
            id,
            credentialId: id,
            capabilityId,
            needsKey,
            changes,
            ...(label ? { name: label } : {}),
          },
        });
        if ("denied" in perm && perm.denied) {
          return c.json({ error: perm.reason ?? "Not permitted" }, 403);
        }
        if ("proposalId" in perm && perm.proposalId) {
          return jsonGoverned(c, {
            status: "proposed" as const,
            proposalId: perm.proposalId,
            reviewUrl: perm.reviewUrl,
            message: proposedMessageFor(
              perm.proposalType,
              needsKey
                ? "Replacing this credential's key was proposed. The value you sent was not kept: its owner adds the new key on the request, then approves it."
                : "Changing this credential was proposed: it is applied once its owner approves it."
            ),
          });
        }
        const credential = await updateCredential({
          capabilityId,
          credentialId: id,
          actorUserId: acting.userId,
          label: parsed.data.label,
          value: parsed.data.value,
          contextType: parsed.data.contextType,
          contextId: parsed.data.contextId,
          accountHint: parsed.data.accountHint,
          isDefault: parsed.data.isDefault,
          isPodWide: parsed.data.isPodWide,
        });
        return c.json(credential, 200);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Unknown error";
        const status = statusForError(msg);
        if (status === 500)
          logger.error({ err, capabilityId, id }, "credential update failed");
        return c.json({ error: msg }, status);
      }
    }
  );

  // ── DELETE /capabilities/:capabilityId/credentials/:id ──────────────────────
  registerOpenApi(app, {
    method: "delete",
    path: "/capabilities/{capabilityId}/credentials/{id}",
    tags: ["Capabilities"],
    summary: "Remove a capability credential",
    description:
      "Soft-deletes a credential; promotes the oldest remaining credential to " +
      "default when the removed one was default. Requires hub-protocol.write. " +
      "An agent's call is filed as a proposal (202, `status: 'proposed'`) and " +
      "the removal runs when the person approves it; a person's call removes at once.",
    request: {
      params: z.object({
        capabilityId: z.string().uuid(),
        id: z.string().uuid(),
      }),
    },
    responses: {
      200: {
        description: "Removed",
        schema: z.object({
          ok: z.boolean(),
          promotedDefaultId: z.string().nullable(),
        }),
      },
      202: {
        description:
          "An agent's call, proposed for the person's review (`{ status: 'proposed', proposalId, reviewUrl }`)",
        schema: z.object({
          status: z.literal("proposed"),
          proposalId: z.string(),
          reviewUrl: z.string().optional(),
          message: z.string().optional(),
        }),
      },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  app.delete(
    "/capabilities/:capabilityId/credentials/:id",
    hubDoor({
      class: "governed",
      act: "record.delete",
      target: { on: "row", table: "secrets", field: "id" },
    }),
    async (c) => {
      if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
        return c.json(
          { error: "Insufficient scope: hub-protocol.write required" },
          403
        );
      }
      const capabilityId = requireUuidParam(c, "capabilityId");
      if (capabilityId instanceof Response) return capabilityId;
      const id = requireUuidParam(c, "id");
      if (id instanceof Response) return id;
      try {
        const acting = await resolveActingContext(c, {});
        if (!acting.ok) return c.json({ error: acting.error }, acting.status);
        // The gate decides for every caller (same door as `DELETE
        // /messaging/accounts/:id`): a person removes directly; an agent's call is
        // always a proposal (`delete_credential` carries the destructive verb
        // `delete`) and the removal runs when the person approves it
        // (`proposals/executors/capability-credential.ts`).
        const label = await credentialLabel(capabilityId, id, acting.userId);
        const perm = await checkPermissionOrPropose({
          userId: acting.userId,
          agentUserId: c.get("agentUserId") as string | undefined,
          workspaceId: null,
          subjectType: "capability",
          action: "delete_credential",
          reasoning:
            "Remove this credential: it stops working for the capability and another one may become the default.",
          data: {
            id,
            credentialId: id,
            capabilityId,
            ...(label ? { name: label, label } : {}),
          },
        });
        if ("denied" in perm && perm.denied) {
          return c.json({ error: perm.reason ?? "Not permitted" }, 403);
        }
        if ("proposalId" in perm && perm.proposalId) {
          return jsonGoverned(c, {
            status: "proposed" as const,
            proposalId: perm.proposalId,
            reviewUrl: perm.reviewUrl,
            message: proposedMessageFor(
              perm.proposalType,
              "Removing this credential was proposed: it is removed once its owner approves it."
            ),
          });
        }
        const result = await removeCredential({
          capabilityId,
          credentialId: id,
          actorUserId: acting.userId,
        });
        return c.json(result, 200);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Unknown error";
        const status = statusForError(msg);
        if (status === 500)
          logger.error({ err, capabilityId, id }, "credential remove failed");
        return c.json({ error: msg }, status);
      }
    }
  );
}
