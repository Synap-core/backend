/**
 * Hub Protocol REST — AI providers
 *
 * Full CRUD for AI provider configs accessible via hub-protocol Bearer auth.
 * Each mutation syncs the full provider list to the active IS so it hot-reloads.
 *
 * GET    /ai-providers            — list all providers (no API keys)
 * POST   /ai-providers            — upsert (create or update) a provider
 * POST   /ai-providers/:id/enable — enable a provider
 * POST   /ai-providers/:id/disable — disable a provider
 * DELETE /ai-providers/:id        — remove a provider
 * POST   /ai-providers/sync       — re-push all providers to IS
 */

import { randomUUID } from "node:crypto";
import { type z } from "zod";
import { db, eq, getWorkspaceMembership } from "@synap/database";
import { aiProviders } from "@synap/database/schema";
import { encryptServiceKey, resolveServiceKey } from "@synap/database";
import { createLogger } from "@synap-core/core";
import type { Context as HonoLikeContext } from "hono";
import { hasScope, type HubHono } from "./_shared.js";
import { jsonGoverned } from "../proposal-response.js";
import {
  checkPermissionOrPropose,
  type PermissionCheckOpts,
} from "../../../utils/permission-check.js";
import { grantWriteDenial } from "../../../utils/grant-write-check.js";
import { mayExercisePrivilegedScopes } from "../../../services/privileged-mint.js";
import {
  ProviderUpsertSchema,
  AiProviderProposalPayload,
  providerKeyForRow,
  providerPatch,
  newProviderRow,
  type AiProviderProposalPayloadInput,
} from "../../ai-providers.schema.js";
import {
  pushProvidersToIS,
  probeProviderOnIS,
  ISProviderError,
} from "../../../utils/push-providers-to-is.js";
import {
  CredentialOverrideProposalPayload,
  removeCredentialOverride,
  writeCredentialOverride,
} from "../../ai-provider-credential-write.js";
import {
  resolveProviderCredentialsBatch,
  SetCredentialSchema,
} from "../../ai-provider-credentials.js";
import { hubDoor } from "../../../access/door-rule.js";

const logger = createLogger({ module: "hub-ai-providers" });

// ── IS sync ───────────────────────────────────────────────────────────────────
// Payload construction + endpoint/key resolution live in the shared
// pushProvidersToIS() door. Best-effort after a write: the DB write has
// committed, so an IS that is down must not fail the request — log and move
// on. `POST /ai-providers/sync` is not best-effort (see there).

async function syncToIS(): Promise<void> {
  try {
    await pushProvidersToIS();
  } catch (err) {
    logger.warn({ err }, "IS provider sync request failed");
  }
}

// ── Write authority ───────────────────────────────────────────────────────────
//
// SCOPE. These routes previously gated on `hub-protocol.write` — the scope EVERY
// agent key is minted with (`agent-identity-service.ts`). Since an ai_providers
// row carries the `baseUrl` the Intelligence Service sends every prompt to, that
// made "redirect all pod LLM traffic to a host I control" a config change any
// connected agent could perform, with no approval and no audit beyond the
// generic request log. Mutations now require the narrow `providers.write` scope,
// which is deliberately NOT in the default bundle — same treatment as
// `setup.agent`. Reads keep `hub-protocol.read`.
//
// GOVERNANCE. Scope decides who may reach the door; the gate decides whether an
// AGENT gets to walk through it unattended. `aiProvider.*` sits in
// ADMIN_ACTIONS_LIVE, below every floor, so no governance rule and no
// `autoApproveFor` entry can widen it to auto-execute — an agent-initiated
// provider write always becomes a proposal a human approves, and
// `executors/ai-provider.ts` is what applies it on approval.

const PROVIDER_SCOPE = "providers.write";

function missingScope(c: HonoLikeContext): boolean {
  return !hasScope(c.get("scopes") as string[], PROVIDER_SCOPE);
}

/**
 * Who may reach a provider write: a key holding `providers.write` AND acting
 * for a pod admin — the same role the tRPC door requires (`podAdminProcedure`,
 * `routers/ai-providers.ts`). The scope alone is not enough: a member could
 * mint it before the mint doors checked it (`services/privileged-mint.ts`), and
 * a key kept by a person no longer admin must stop working. The human is the
 * one the key acts for (`linkedUserId`), else the key's own user.
 */
async function providerWriteRefusal(
  c: HonoLikeContext
): Promise<string | null> {
  if (missingScope(c)) return `Missing scope: ${PROVIDER_SCOPE}`;
  const actingUserId =
    (c.get("linkedUserId") as string | undefined) ??
    (c.get("userId") as string | undefined);
  if (!(await mayExercisePrivilegedScopes(actingUserId))) {
    return "Only a pod admin can change AI providers.";
  }
  return null;
}

type GateOutcome =
  | { kind: "execute" }
  | { kind: "denied"; reason: string }
  | { kind: "proposed"; proposalId: string };

/**
 * Run the governance gate for one provider write.
 *
 * `userId` is the HUMAN the key acts for (`linkedUserId`) when there is one, so
 * an agent write is attributed to its owner and `agentUserId` carries the agent
 * — the split the ladder keys on. A key with no `linkedUserId` is anonymous and
 * falls to the human path, which is why the narrow scope matters as the
 * first line of defence rather than the only one.
 */
function providerGateOpts(
  c: HonoLikeContext,
  action: "create" | "update" | "delete",
  payload: Record<string, unknown>
): PermissionCheckOpts {
  const agentUserId = c.get("agentUserId") as string | undefined;
  const linkedUserId = c.get("linkedUserId") as string | undefined;
  const userId = linkedUserId ?? (c.get("userId") as string);
  return {
    userId,
    agentUserId,
    subjectType: "aiProvider",
    action,
    data: payload,
  };
}

/** The gate's answer, as the three things a door does with it. */
function gateOutcome(
  perm: Awaited<ReturnType<typeof checkPermissionOrPropose>>
): GateOutcome {
  if ("denied" in perm && perm.denied) {
    return { kind: "denied", reason: perm.reason ?? "Not permitted" };
  }
  if ("proposalId" in perm && perm.proposalId) {
    return { kind: "proposed", proposalId: perm.proposalId };
  }
  return { kind: "execute" };
}

async function gateProviderWrite(
  c: HonoLikeContext,
  action: "create" | "update" | "delete",
  payload: Record<string, unknown>
): Promise<GateOutcome> {
  return gateOutcome(
    await checkPermissionOrPropose(providerGateOpts(c, action, payload))
  );
}

/**
 * Build the payload the gate stores and the approve-executor replays.
 *
 * It carries what the caller SENT, nothing more (the schema has no defaults):
 * applied to an existing provider it changes only those fields
 * (`providerPatch`), so an edit that names no `models` keeps them; a new
 * provider takes the defaults for the rest (`newProviderRow`).
 *
 * The plaintext key is encrypted HERE and never reaches `proposals.data`;
 * `keepExistingKey` records "this write supplied no key" so an approved edit
 * does not blank a working credential.
 */
function toProposalPayload(
  body: z.infer<typeof ProviderUpsertSchema>,
  existingId: string | undefined
): AiProviderProposalPayloadInput {
  const { apiKey, ...rest } = body;
  // The key is bound to the row it is meant for: the existing provider, or
  // the id a new one will be inserted with.
  const keyRowId = existingId ?? randomUUID();
  return AiProviderProposalPayload.parse({
    ...rest,
    encryptedApiKey: apiKey
      ? encryptServiceKey(apiKey, {
          column: "ai_providers.encrypted_api_key",
          rowId: keyRowId,
        })
      : null,
    keyRowId,
    keepExistingKey: !apiKey,
  });
}

async function applyUpsert(
  payload: AiProviderProposalPayloadInput
): Promise<void> {
  const {
    encryptedApiKey: _key,
    keyRowId: _keyRow,
    keepExistingKey: _keep,
    ...rest
  } = payload;
  const existing = await db.query.aiProviders.findFirst({
    where: eq(aiProviders.providerId, rest.providerId),
  });
  const { rowId, encryptedApiKey: resolvedKey } = providerKeyForRow(
    payload,
    existing
  );
  const now = new Date();
  if (existing) {
    await db
      .update(aiProviders)
      .set({
        ...providerPatch(rest),
        encryptedApiKey: resolvedKey,
        updatedAt: now,
      })
      .where(eq(aiProviders.providerId, rest.providerId));
  } else {
    await db.insert(aiProviders).values({
      ...newProviderRow(rest),
      id: rowId,
      encryptedApiKey: resolvedKey,
      createdAt: now,
      updatedAt: now,
    });
  }
}

// ── Credential overrides: read + write authority ─────────────────────────────

const PLAINTEXT_KEY_TYPES: ReadonlySet<string> = new Set([
  "is_internal",
  "system",
]);

/** `sk-or-v1…bdc6` — enough to recognise a key, never enough to use it. */
function maskSecret(secret: string | null): string | null {
  if (!secret) return null;
  if (secret.length <= 12) return "…";
  return `${secret.slice(0, 8)}…${secret.slice(-4)}`;
}

/**
 * Who may write a credential override.
 *
 * A credential override decides which account pays for — and can read — every
 * prompt the IS sends for its scope, so it is never a default-scope write:
 *  - an AGENT key needs the narrow `providers.write` scope (not in the default
 *    bundle, same treatment as provider CRUD above);
 *  - any other key needs `hub-protocol.write`;
 *  - a workspace-level override needs workspace owner/admin;
 *  - a user-level override is always the caller's OWN row;
 *  - every key is bounded by its grant (`ai_provider.update` / `.delete`).
 *
 * The governance gate then decides for EVERY caller: an agent's set or remove
 * is filed as an `aiProvider/update` / `aiProvider/delete` proposal (a person's
 * call applies at once), and `executors/ai-provider.ts` applies it on approval.
 */
async function credentialWriteGate(
  c: HonoLikeContext,
  action: "update" | "delete"
): Promise<
  | { ok: true; userId: string; workspaceId: string | undefined }
  | { ok: false; status: 401 | 403; error: string }
> {
  const userId = c.get("userId") as string | undefined;
  if (!userId) return { ok: false, status: 401, error: "Unauthorized" };
  const agentUserId = c.get("agentUserId") as string | undefined;
  if (agentUserId && missingScope(c)) {
    return {
      ok: false,
      status: 403,
      error: `Missing scope: ${PROVIDER_SCOPE} (agent keys cannot change provider credentials by default)`,
    };
  }
  // Every other key still needs a WRITE scope: a read-only human or service
  // key reached this write with no scope check at all.
  if (
    !agentUserId &&
    !hasScope(c.get("scopes") as string[], "hub-protocol.write")
  ) {
    return {
      ok: false,
      status: 403,
      error: "Missing scope: hub-protocol.write",
    };
  }
  const workspaceId = c.req.query("workspaceId") || undefined;
  const denial = await grantWriteDenial({
    subjectType: "aiProvider",
    action,
    workspaceId: workspaceId ?? null,
  });
  if (denial) return { ok: false, status: 403, error: denial };
  if (workspaceId) {
    const membership = await getWorkspaceMembership(db, workspaceId, userId);
    if (!membership || !["owner", "admin"].includes(String(membership.role))) {
      return {
        ok: false,
        status: 403,
        error: "Workspace owner or admin role required",
      };
    }
  }
  return { ok: true, userId, workspaceId };
}

// ── Route registration ────────────────────────────────────────────────────────

export function registerAiProvidersRoutes(app: HubHono): void {
  // GET /ai-providers
  app.get("/ai-providers", async (c) => {
    if (!hasScope(c.get("scopes"), "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    const rows = await db.query.aiProviders.findMany({
      orderBy: (t, { asc }) => [asc(t.priority)],
    });
    const providers = rows.map(({ encryptedApiKey: _k, ...p }) => ({
      ...p,
      hasApiKey: !!_k,
      createdAt: p.createdAt.toISOString(),
      updatedAt: p.updatedAt.toISOString(),
    }));
    return c.json({ providers });
  });

  // GET /ai-providers/credentials — resolve per-user/workspace credentials (for IS callback)
  app.get("/ai-providers/credentials", async (c) => {
    if (!hasScope(c.get("scopes"), "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    const linkedUserId = c.get("linkedUserId") as string | undefined;
    const agentUserId = c.get("agentUserId") as string | undefined;
    const userId = linkedUserId ?? agentUserId;
    const workspaceId = c.req.query("workspaceId");
    // Plaintext provider secrets go ONLY to the trusted runtime keys
    // (is_internal = the Intelligence Service, system = pod-admin service key).
    // `hub-protocol.read` is in EVERY agent key's default bundle, so gating
    // plaintext on it handed every connected agent the pod's provider keys.
    const mayReadPlaintext = PLAINTEXT_KEY_TYPES.has(
      (c.get("keyType") as string | undefined) ?? ""
    );

    const providerIds = (
      await db.query.aiProviders.findMany({
        where: eq(aiProviders.enabled, true),
      })
    ).map((p) => p.providerId);

    const overrides = await resolveProviderCredentialsBatch(
      providerIds,
      workspaceId ?? undefined,
      userId ?? undefined
    );

    const rows = await db.query.aiProviders.findMany({
      where: eq(aiProviders.enabled, true),
    });

    const providers = rows.map((p) => {
      const decryptedKey = p.encryptedApiKey
        ? resolveServiceKey(p.encryptedApiKey, {
            column: "ai_providers.encrypted_api_key",
            rowId: p.id,
          })
        : undefined;
      const override = overrides.get(p.providerId);
      const apiKey = override?.key ?? decryptedKey ?? null;
      const source = override?.source ?? "pod-wide";
      return {
        providerId: p.providerId,
        apiKey: mayReadPlaintext ? apiKey : maskSecret(apiKey),
        hasApiKey: apiKey !== null,
        source,
      };
    });

    return c.json({ providers, masked: !mayReadPlaintext });
  });

  // POST /ai-providers — upsert (governed)
  app.post(
    "/ai-providers",
    hubDoor({ class: "governed", act: "record.change", target: { on: "pod" } }),
    async (c) => {
      const refused = await providerWriteRefusal(c);
      if (refused) return c.json({ error: refused }, 403);
      let body: z.infer<typeof ProviderUpsertSchema>;
      try {
        body = ProviderUpsertSchema.parse(await c.req.json());
      } catch (err) {
        return c.json({ error: String(err) }, 400);
      }

      const existing = await db.query.aiProviders.findFirst({
        where: eq(aiProviders.providerId, body.providerId),
      });
      const payload = toProposalPayload(body, existing?.id);

      const gate = await gateProviderWrite(
        c,
        existing ? "update" : "create",
        payload as unknown as Record<string, unknown>
      );
      if (gate.kind === "denied") return c.json({ error: gate.reason }, 403);
      if (gate.kind === "proposed") {
        // 202: nothing has been written. The caller must not read this as success
        // — `eve` surfaces the review link rather than reporting "saved".
        return jsonGoverned(c, {
          status: "proposed",
          proposalId: gate.proposalId,
          providerId: body.providerId,
          message:
            "Provider change filed for approval — it takes effect once approved.",
        });
      }

      await applyUpsert(payload);
      await syncToIS();

      const row = await db.query.aiProviders.findFirst({
        where: eq(aiProviders.providerId, body.providerId),
      });
      const { encryptedApiKey: _k, ...safe } = row!;
      return c.json({
        ...safe,
        hasApiKey: !!_k,
        createdAt: safe.createdAt.toISOString(),
        updatedAt: safe.updatedAt.toISOString(),
      });
    }
  );

  // POST /ai-providers/sync — re-push all to IS (must be before /:id routes)
  //
  // The push IS the act here, so its failure is the answer (the tRPC `sync`
  // answers the same): 503 when no IS is configured, 502 when it refused or
  // could not be reached. It used to go through the best-effort `syncToIS`
  // and answered `ok: true` with the IS down.
  app.post(
    "/ai-providers/sync",
    hubDoor({ class: "admin", target: { on: "pod" } }),
    async (c) => {
      const refused = await providerWriteRefusal(c);
      if (refused) return c.json({ error: refused }, 403);
      const count = await db.query.aiProviders.findMany().then((r) => r.length);
      try {
        await pushProvidersToIS();
      } catch (err) {
        if (err instanceof ISProviderError) {
          return c.json(
            { ok: false, error: err.message },
            err.code === "IS_NOT_CONFIGURED" ? 503 : 502
          );
        }
        return c.json(
          {
            ok: false,
            error: `IS provider sync failed: ${err instanceof Error ? err.message : String(err)}`,
          },
          502
        );
      }
      return c.json({ ok: true, count });
    }
  );

  // POST /ai-providers/:id/enable — POST /ai-providers/:id/disable
  //
  // Flipping `enabled` changes which provider the IS cascade actually reaches,
  // so it is an `aiProvider.update` like any other — not a lesser write. The
  // proposal payload REPLAYS the whole stored row with the flag flipped, so
  // approving it cannot quietly reset the rest of the config to defaults.
  for (const [suffix, enabled] of [
    ["enable", true],
    ["disable", false],
  ] as const) {
    app.post(
      `/ai-providers/:id/${suffix}`,
      hubDoor({
        class: "governed",
        act: "record.change",
        target: { on: "pod" },
      }),
      async (c) => {
        const refused = await providerWriteRefusal(c);
        if (refused) return c.json({ error: refused }, 403);
        const providerId = c.req.param("id");
        const existing = await db.query.aiProviders.findFirst({
          where: eq(aiProviders.providerId, providerId),
        });
        // A silent no-op UPDATE on a missing row used to return ok:true, so a
        // typo read as success. An absent provider is a 404.
        if (!existing) {
          return c.json({ error: `No such provider: ${providerId}` }, 404);
        }

        const payload = AiProviderProposalPayload.parse({
          providerId: existing.providerId,
          name: existing.name,
          baseUrl: existing.baseUrl,
          apiKeyEnvVar: existing.apiKeyEnvVar,
          enabled,
          priority: existing.priority,
          tags: existing.tags,
          models: existing.models,
          rateLimit: existing.rateLimit ?? undefined,
          extraBody: existing.extraBody ?? undefined,
          systemPromptPrefix: existing.systemPromptPrefix ?? undefined,
          transcriptionModel: existing.transcriptionModel ?? undefined,
          metadata: existing.metadata,
          encryptedApiKey: existing.encryptedApiKey,
          keepExistingKey: true,
        });

        const gate = await gateProviderWrite(
          c,
          "update",
          payload as unknown as Record<string, unknown>
        );
        if (gate.kind === "denied") return c.json({ error: gate.reason }, 403);
        if (gate.kind === "proposed") {
          return jsonGoverned(c, {
            status: "proposed",
            proposalId: gate.proposalId,
            providerId,
            message: `Request to ${suffix} "${providerId}" filed for approval.`,
          });
        }

        await applyUpsert(payload);
        await syncToIS();
        return c.json({ ok: true });
      }
    );
  }

  // POST /ai-providers/:id/probe — live connectivity test via the IS provider door
  app.post("/ai-providers/:id/probe", async (c) => {
    const refused = await providerWriteRefusal(c);
    if (refused) return c.json({ error: refused }, 403);
    const providerId = c.req.param("id");
    try {
      return c.json(await probeProviderOnIS(providerId));
    } catch (err) {
      if (err instanceof ISProviderError) {
        return c.json(
          { ok: false, error: err.message },
          err.code === "IS_NOT_CONFIGURED" ? 503 : 502
        );
      }
      return c.json({ ok: false, error: String(err) }, 502);
    }
  });

  // DELETE /ai-providers/:id
  app.delete(
    "/ai-providers/:id",
    hubDoor({ class: "governed", act: "record.delete", target: { on: "pod" } }),
    async (c) => {
      const refused = await providerWriteRefusal(c);
      if (refused) return c.json({ error: refused }, 403);
      const providerId = c.req.param("id");
      const existing = await db.query.aiProviders.findFirst({
        where: eq(aiProviders.providerId, providerId),
      });
      if (!existing) {
        return c.json({ error: `No such provider: ${providerId}` }, 404);
      }

      const gate = await gateProviderWrite(c, "delete", { providerId });
      if (gate.kind === "denied") return c.json({ error: gate.reason }, 403);
      if (gate.kind === "proposed") {
        return jsonGoverned(c, {
          status: "proposed",
          proposalId: gate.proposalId,
          providerId,
          message: `Request to remove "${providerId}" filed for approval.`,
        });
      }

      await db
        .delete(aiProviders)
        .where(eq(aiProviders.providerId, providerId));
      await syncToIS();
      return c.json({ ok: true });
    }
  );

  // PATCH /ai-providers/credentials — upsert per-user/workspace API key override
  app.patch("/ai-providers/credentials", async (c) => {
    const gate = await credentialWriteGate(c, "update");
    if (!gate.ok) return c.json({ error: gate.error }, gate.status);
    const { userId, workspaceId } = gate;

    let body: z.infer<typeof SetCredentialSchema>;
    try {
      body = SetCredentialSchema.parse(await c.req.json());
    } catch (err) {
      return c.json({ error: String(err) }, 400);
    }
    const provider = await db.query.aiProviders.findFirst({
      where: eq(aiProviders.providerId, body.providerId),
    });
    if (!provider) {
      return c.json({ error: `No such provider: ${body.providerId}` }, 404);
    }

    // The gate decides for EVERY caller (so the key's grant is bounded too): an
    // agent's ask is filed for a person and never writes. The key is sealed
    // outside `proposals.data` (never the plaintext), like provider CRUD.
    const keyRowId = randomUUID();
    const payload = CredentialOverrideProposalPayload.parse({
      credentialOverride: "set",
      providerId: body.providerId,
      workspaceId: workspaceId ?? null,
      userId,
      enabled: body.enabled,
      priority: body.priority,
      encryptedApiKey: encryptServiceKey(body.apiKey, {
        column: "ai_provider_credentials.encrypted_api_key",
        rowId: keyRowId,
      }),
      keyRowId,
    });
    const verdict = gateOutcome(
      await checkPermissionOrPropose(
        providerGateOpts(
          c,
          "update",
          payload as unknown as Record<string, unknown>
        )
      )
    );
    if (verdict.kind === "denied") {
      return c.json({ error: verdict.reason }, 403);
    }
    if (verdict.kind === "proposed") {
      return jsonGoverned(c, {
        status: "proposed",
        proposalId: verdict.proposalId,
        providerId: body.providerId,
        message:
          "Credential change filed for approval — it takes effect once approved.",
      });
    }

    await writeCredentialOverride({
      providerId: body.providerId,
      workspaceId: workspaceId ?? null,
      userId,
      enabled: body.enabled,
      priority: body.priority,
      // Bound to the row it is written to (its id is the AAD).
      sealFor: (rowId) =>
        encryptServiceKey(body.apiKey, {
          column: "ai_provider_credentials.encrypted_api_key",
          rowId,
        }),
    });

    return c.json({ ok: true });
  });

  // DELETE /ai-providers/credentials/:providerId
  app.delete("/ai-providers/credentials/:providerId", async (c) => {
    const gate = await credentialWriteGate(c, "delete");
    if (!gate.ok) return c.json({ error: gate.error }, gate.status);
    const { userId, workspaceId } = gate;
    const providerId = c.req.param("providerId");

    const target = {
      providerId,
      workspaceId: workspaceId ?? null,
      userId,
    };

    // The gate decides for EVERY caller: an agent's ask is filed for a person.
    const verdict = gateOutcome(
      await checkPermissionOrPropose(
        providerGateOpts(c, "delete", {
          credentialOverride: "remove",
          ...target,
        })
      )
    );
    if (verdict.kind === "denied") {
      return c.json({ error: verdict.reason }, 403);
    }
    if (verdict.kind === "proposed") {
      return jsonGoverned(c, {
        status: "proposed",
        proposalId: verdict.proposalId,
        providerId,
        message: `Request to remove the "${providerId}" credential filed for approval.`,
      });
    }

    // The caller's own row, or the workspace row (owner/admin, checked by the gate)
    const deleted = await removeCredentialOverride(target);
    return c.json({ ok: true, deleted });
  });
}
