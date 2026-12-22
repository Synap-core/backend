/**
 * Source Configs Router (tRPC)
 *
 * Pod-admin-gated management surface for the pluggable feed source system.
 * Every mutation runs through `podAdminProcedure` — the same gate used for
 * other Pod-administration tooling (raw DB, tool execution, event injection).
 *
 * Procedures:
 *   list             — the sources owned by this user (never the relay credential)
 *   listProviders    — metadata for every registered ISourceProvider
 *   create           — insert a new source_config
 *   update           — patch an existing source_config
 *   delete           — remove + cascade subscriptions + purge its secrets
 *   testConnection   — live-probe the config, persist lastTested*
 *
 * Vault contract:
 *   `create` takes a key two ways: a `vault://<uuid>` reference already in
 *   `input.config`, or inline in `input.secrets` (`{ field, value }`). An
 *   inline key goes to the vault through the admin door's own write
 *   (`insertSourceConfigWithSecrets`, `admin-source-configs.ts`), in one
 *   transaction with the row, so the stored config holds only its
 *   `vault://<uuid>` reference. The key is never logged and never returned.
 *   A pod whose vault has no server key refuses an inline key
 *   (`PRECONDITION_FAILED`), naming the fix.
 */

import { z } from "zod";
import {
  db,
  eq,
  and,
  isNull,
  inArray,
  like,
  not,
  cpRelayCredentialRows,
  sql as drizzleSql,
} from "@synap/database";
import { sourceConfigs, secrets } from "@synap/database/schema";
import { router, podAdminProcedure } from "../trpc.js";
import { TRPCError } from "@trpc/server";
import { createLogger } from "@synap-core/core";
import {
  sourceProviderRegistry,
  type SourceProviderMeta,
} from "@synap/feed-service";
import { resolveVaultReferences } from "../utils/vault-resolver.js";
import { isServerVaultAvailable } from "@synap/database";
import {
  inlineSecretSchema,
  insertSourceConfigWithSecrets,
  setDeep,
} from "./admin-source-configs.js";

const logger = createLogger({ module: "source-configs-router" });

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Collect every string leaf in `config`, flatten to a `Record<string, string>`
 * keyed by JSON path, run the vault resolver, then rebuild the original shape
 * with plaintext leaves swapped in. Mirrors the helper in
 * jobs/feed-source-executor.ts — kept here so the router can probe configs
 * synchronously without having to re-implement on the executor side.
 */
async function resolveConfigVault(
  config: Record<string, unknown>,
  userId: string
): Promise<Record<string, unknown>> {
  const flat: Record<string, string> = {};
  const paths: Array<string[]> = [];

  function walk(node: unknown, path: string[]): void {
    if (typeof node === "string") {
      const key = path.join(".");
      flat[key] = node;
      paths.push(path);
    } else if (Array.isArray(node)) {
      node.forEach((child, idx) => walk(child, [...path, String(idx)]));
    } else if (node && typeof node === "object") {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        walk(v, [...path, k]);
      }
    }
  }
  walk(config, []);

  const resolved = await resolveVaultReferences(flat, userId);

  const out = structuredClone(config) as Record<string, unknown>;
  for (const path of paths) {
    const key = path.join(".");
    setByPath(out, path, resolved[key]);
  }
  return out;
}

function setByPath(
  root: Record<string, unknown>,
  path: string[],
  value: unknown
): void {
  if (path.length === 0) return;
  let node: unknown = root;
  for (let i = 0; i < path.length - 1; i++) {
    if (node == null) return;
    if (Array.isArray(node)) {
      node = node[Number.parseInt(path[i], 10)];
    } else if (typeof node === "object") {
      node = (node as Record<string, unknown>)[path[i]];
    }
  }
  const tail = path[path.length - 1];
  if (Array.isArray(node)) {
    node[Number.parseInt(tail, 10)] = value;
  } else if (node && typeof node === "object") {
    (node as Record<string, unknown>)[tail] = value;
  }
}

function toProviderMeta(meta: SourceProviderMeta) {
  return {
    type: meta.type,
    displayName: meta.displayName,
    description: meta.description,
    capabilities: meta.capabilities,
    // Zod schemas don't serialise cleanly over the wire — expose only the
    // high-level capability flags here. UI can fetch richer descriptors via
    // a follow-up RPC (e.g. JSON-Schema generation) in a later phase.
  };
}

// ── Input schemas ────────────────────────────────────────────────────────────

const configJsonSchema = z.record(z.string(), z.unknown());

const createInputSchema = z.object({
  providerType: z.string().min(1),
  name: z.string().min(1).max(255),
  description: z.string().max(2000).optional(),
  config: configJsonSchema,
  workspaceId: z.string().uuid().nullable().optional(),
  enabled: z.boolean().optional(),
  /**
   * Keys given inline: each is stored in the vault and its `field` (a dotted
   * path into `config`) receives the `vault://<uuid>` reference.
   */
  secrets: z.array(inlineSecretSchema).max(10).optional(),
});

/** The refusal when the vault cannot keep a key (same words as webhooks'). */
export const NO_VAULT_KEY_MESSAGE =
  "This pod's vault has no server key, so it cannot keep this key. Set VAULT_SERVER_KEY and try again.";

const updateInputSchema = z.object({
  id: z.string().uuid(),
  patch: z.object({
    name: z.string().min(1).max(255).optional(),
    description: z.string().max(2000).nullable().optional(),
    config: configJsonSchema.optional(),
    enabled: z.boolean().optional(),
  }),
});

// ── Router ───────────────────────────────────────────────────────────────────

export const sourceConfigsRouter = router({
  /**
   * List every source_config owned by the caller. Admin-scope only.
   *
   * The control plane's relay credential rows are not sources (they hold the
   * pod's key to the control plane, rotated every 20 days), so they are never
   * listed here; the relay's archetype feeds are.
   */
  list: podAdminProcedure.query(async ({ ctx }) => {
    const rows = await db
      .select()
      .from(sourceConfigs)
      .where(
        and(eq(sourceConfigs.userId, ctx.userId), not(cpRelayCredentialRows()))
      );
    return rows;
  }),

  /**
   * Return metadata for every provider registered in the
   * SourceProviderRegistry. UI uses this to build the "new source" form.
   */
  listProviders: podAdminProcedure.query(() => {
    return sourceProviderRegistry.list().map(toProviderMeta);
  }),

  create: podAdminProcedure
    .input(createInputSchema)
    .mutation(async ({ input, ctx }) => {
      const provider = sourceProviderRegistry.get(input.providerType);
      if (!provider) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Unknown providerType "${input.providerType}". Call listProviders to see supported types.`,
        });
      }

      const inline = input.secrets ?? [];
      if (inline.length > 0 && !isServerVaultAvailable()) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: NO_VAULT_KEY_MESSAGE,
        });
      }

      // Validate the static shape of `config` against the provider's own
      // Zod schema. vault:// references are allowed as string leaves —
      // they'll be resolved at fetch time. An inline key's field is checked
      // as the reference it will hold.
      const shaped = structuredClone(input.config);
      for (const s of inline) setDeep(shaped, s.field, "vault://pending");
      const configParse = provider.meta.configSchema.safeParse(
        // For validation we need to swap vault:// strings for placeholder
        // strings that satisfy shape checks (otherwise .url() etc. would
        // reject "vault://..."). We only check structure here.
        replaceVaultRefsWithPlaceholders(shaped)
      );
      if (!configParse.success) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Config does not match provider schema: ${configParse.error.message}`,
        });
      }

      const { row: created } = await db.transaction((tx) =>
        insertSourceConfigWithSecrets(tx, {
          userId: ctx.userId,
          workspaceId: input.workspaceId ?? undefined,
          providerType: input.providerType,
          name: input.name,
          description: input.description,
          config: input.config,
          secrets: inline,
          enabled: input.enabled,
        })
      );

      logger.info(
        {
          sourceConfigId: created.id,
          providerType: input.providerType,
          inlineKeys: inline.length,
        },
        "Source config created"
      );
      return created;
    }),

  update: podAdminProcedure
    .input(updateInputSchema)
    .mutation(async ({ input, ctx }) => {
      const existing = await db.query.sourceConfigs.findFirst({
        where: and(
          eq(sourceConfigs.id, input.id),
          eq(sourceConfigs.userId, ctx.userId)
        ),
      });
      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Source config not found",
        });
      }

      // Re-validate config against the provider's schema if the caller
      // is changing it.
      if (input.patch.config) {
        const provider = sourceProviderRegistry.get(existing.providerType);
        if (provider) {
          const configParse = provider.meta.configSchema.safeParse(
            replaceVaultRefsWithPlaceholders(input.patch.config)
          );
          if (!configParse.success) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: `Config does not match provider schema: ${configParse.error.message}`,
            });
          }
        }
      }

      const [row] = await db
        .update(sourceConfigs)
        .set({
          name: input.patch.name ?? existing.name,
          description:
            input.patch.description === undefined
              ? existing.description
              : input.patch.description,
          config: input.patch.config ?? existing.config,
          enabled: input.patch.enabled ?? existing.enabled,
          updatedAt: new Date(),
        })
        .where(eq(sourceConfigs.id, input.id))
        .returning();
      return row;
    }),

  delete: podAdminProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ input, ctx }) => {
      const existing = await db.query.sourceConfigs.findFirst({
        where: and(
          eq(sourceConfigs.id, input.id),
          eq(sourceConfigs.userId, ctx.userId)
        ),
      });
      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Source config not found",
        });
      }

      // Cascade: source_subscriptions drop via FK CASCADE. Also purge any
      // secrets this source_config owns (they live under serviceId
      // "source:<id>" — the admin REST endpoint tags them this way).
      await db
        .delete(secrets)
        .where(eq(secrets.serviceId, `source:${input.id}`));

      await db.delete(sourceConfigs).where(eq(sourceConfigs.id, input.id));

      logger.info(
        { sourceConfigId: input.id },
        "Source config deleted (+ cascade)"
      );
      return { ok: true };
    }),

  testConnection: podAdminProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ input, ctx }) => {
      const existing = await db.query.sourceConfigs.findFirst({
        where: and(
          eq(sourceConfigs.id, input.id),
          eq(sourceConfigs.userId, ctx.userId)
        ),
      });
      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Source config not found",
        });
      }

      const provider = sourceProviderRegistry.get(existing.providerType);
      if (!provider) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `No provider registered for type "${existing.providerType}"`,
        });
      }

      let result: { ok: boolean; error?: string; sampleCount?: number };
      try {
        const resolved = await resolveConfigVault(
          existing.config as Record<string, unknown>,
          ctx.userId
        );
        result = await provider.testConnection(resolved);
      } catch (err) {
        result = {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }

      await db
        .update(sourceConfigs)
        .set({
          lastTestedAt: new Date(),
          lastTestStatus: result.ok ? "ok" : "error",
          lastTestError: result.ok ? null : (result.error ?? "unknown error"),
          updatedAt: new Date(),
        })
        .where(eq(sourceConfigs.id, input.id));

      return result;
    }),
});

// ── Internal helpers — kept out of the exported surface ─────────────────────

/**
 * Replace every `vault://...` string leaf with a placeholder `"__vault__"`
 * before running a Zod schema check. Provider config schemas typically use
 * `.url()` or similar stricter rules that would reject the literal
 * `vault://<uuid>` reference even though it's meant to be resolved later.
 */
function replaceVaultRefsWithPlaceholders(
  config: Record<string, unknown>
): Record<string, unknown> {
  const walk = (node: unknown): unknown => {
    if (typeof node === "string") {
      return node.startsWith("vault://") ? "https://placeholder.vault" : node;
    }
    if (Array.isArray(node)) return node.map(walk);
    if (node && typeof node === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        out[k] = walk(v);
      }
      return out;
    }
    return node;
  };
  return walk(config) as Record<string, unknown>;
}

// Dead-import guards used above (keep tree-shakers from dropping these if
// unused in a specific path). `inArray`, `isNull`, `like`, and `drizzleSql`
// are imported for potential future filters; mark them used here.
void inArray;
void isNull;
void like;
void drizzleSql;
