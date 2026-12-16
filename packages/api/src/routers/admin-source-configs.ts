/**
 * Admin Source Configs REST Router
 *
 * Trusted-issuer assertion protected endpoint for provisioning a
 * `source_configs` row programmatically. Unlike the tRPC router, this one accepts inline
 * secrets — each `secrets[]` entry is encrypted with the server vault key
 * and replaced with a bare `vault://<uuid>` reference in the stored config.
 * The secret holds the raw string, so the reference carries no field suffix
 * (a suffix makes the resolver parse the plaintext as JSON).
 *
 * Use case: any Pod-approved issuer can provision a source config for an
 * already-linked, locally authorized Pod user. The Pod stores supplied secrets
 * and rewrites their configured fields to vault references.
 *
 * Routes:
 *   POST /api/admin/source-configs  — create a source_config with inline secrets
 *     (a new relay credential row retires the ones it supersedes:
 *     `retireSupersededRelayCredentials`)
 *
 * Auth:
 *   Authorization: Bearer <short-lived issuer assertion>
 *   Verified against the Pod-local trusted-issuer registry. The issuer's
 *   opaque subject resolves through the Pod's local identity-link table.
 */

import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { z } from "zod";
import { createLogger } from "@synap-core/core";
import {
  and,
  consumeFederatedAssertionReceipt,
  cpRelayCredentialRows,
  db,
  isCpRelayCredentialRow,
  eq,
  inArray,
  ne,
  TrustedIssuerService,
  TRUSTED_ISSUER_CAPABILITIES,
} from "@synap/database";
import {
  federatedIdentityLinks,
  secrets,
  sourceConfigs,
  sourceSubscriptions,
  workspaceMembers,
  workspaces,
} from "@synap/database";
import { podAudience, verifyTrustedIssuerJwt } from "../utils/jwks-client.js";
import { encryptServerSide, isServerVaultAvailable } from "@synap/database";
import { sourceProviderRegistry } from "@synap/feed-service";

const logger = createLogger({ module: "admin-source-configs" });

export const adminSourceConfigsRouter = new Hono();

// ── Input schema ─────────────────────────────────────────────────────────────

const MAX_INLINE_SECRETS = 50;
const MAX_CONFIG_ARRAY_INDEX = 10_000;
const UNSAFE_CONFIG_PATH_SEGMENTS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

function isSafeConfigPath(path: string): boolean {
  const parts = path.split(".");
  return parts.every((part) => {
    if (!part || UNSAFE_CONFIG_PATH_SEGMENTS.has(part)) return false;
    if (!/^\d+$/.test(part)) return true;
    const index = Number(part);
    return Number.isSafeInteger(index) && index <= MAX_CONFIG_ARRAY_INDEX;
  });
}

const inlineSecretSchema = z.object({
  /** Dotted JSON path into the config where the vault reference should land. */
  field: z.string().min(1).max(512).refine(isSafeConfigPath, {
    message: "field must be a safe, bounded dotted configuration path",
  }),
  value: z.string().min(1),
});

const createInputSchema = z.object({
  providerType: z.string().min(1),
  name: z.string().min(1).max(255),
  description: z.string().max(2000).optional(),
  config: z.record(z.string(), z.unknown()),
  secrets: z.array(inlineSecretSchema).max(MAX_INLINE_SECRETS).optional(),
  /** Optional: tie the config to a specific workspace. Null/omitted = pod-wide. */
  workspaceId: z.string().uuid().optional(),
});

const MAX_ASSERTION_LIFETIME_SECONDS = 300;

const sourceConfigAssertionSchema = z.object({
  iat: z.number().int().nonnegative(),
  exp: z.number().int().positive(),
  jti: z.string().min(1).max(512),
  iss: z.string().url(),
  sub: z.string().min(1).max(512),
  type: z.literal("federated_assertion"),
  purpose: z.literal("source-config-write"),
});

async function canWriteSourceConfig(input: {
  userId: string;
  workspaceId?: string;
}): Promise<boolean> {
  const allowedRoles = ["owner", "admin", "editor"];
  if (input.workspaceId) {
    const membership = await db
      .select({
        role: workspaceMembers.role,
        archivedAt: workspaces.archivedAt,
      })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(
        and(
          eq(workspaceMembers.userId, input.userId),
          eq(workspaceMembers.workspaceId, input.workspaceId)
        )
      )
      .limit(1);
    return !!(
      membership[0] &&
      !membership[0].archivedAt &&
      allowedRoles.includes(membership[0].role)
    );
  }

  // Pod-wide source configuration is an administrative operation. A user with
  // access only to an ordinary workspace cannot create it through an issuer.
  const podAdmin = await db
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(
      and(
        eq(workspaceMembers.userId, input.userId),
        eq(workspaces.systemSlug, "pod-admin")
      )
    )
    .limit(1);
  return !!podAdmin[0] && ["owner", "admin"].includes(podAdmin[0].role);
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Write `value` into `root` at the dotted path. Arrays and objects are
 * created as needed; numeric segments land as array indices.
 */
function setDeep(
  root: Record<string, unknown>,
  path: string,
  value: unknown
): void {
  // The schema rejects these paths, but retain a local guard because this
  // helper mutates objects and must never be a prototype-pollution primitive
  // if it is reused outside the HTTP boundary.
  if (!isSafeConfigPath(path)) {
    throw new Error("Unsafe source-config secret path");
  }
  const parts = path.split(".");
  let node: unknown = root;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i];
    if (Array.isArray(node)) {
      if (!/^\d+$/.test(key)) {
        throw new Error("Source-config array paths must use numeric indices");
      }
      const idx = Number(key);
      if (node[idx] == null) node[idx] = {};
      node = node[idx];
    } else if (node && typeof node === "object") {
      const obj = node as Record<string, unknown>;
      if (obj[key] == null || typeof obj[key] !== "object") {
        obj[key] = {};
      }
      node = obj[key];
    } else {
      return;
    }
  }
  const tail = parts[parts.length - 1];
  if (Array.isArray(node)) {
    if (!/^\d+$/.test(tail)) {
      throw new Error("Source-config array paths must use numeric indices");
    }
    node[Number(tail)] = value;
  } else if (node && typeof node === "object") {
    (node as Record<string, unknown>)[tail] = value;
  }
}

/**
 * Encrypt each inline secret into its own vault row and return a copy of
 * `config` with every secret's field replaced by a bare `vault://<uuid>`
 * reference, which `resolveVaultReferences` resolves back to the raw value.
 */
export async function writeInlineSourceConfigSecrets(
  tx: Pick<typeof db, "insert">,
  input: {
    userId: string;
    sourceName: string;
    config: Record<string, unknown>;
    secrets: ReadonlyArray<{ field: string; value: string }>;
  }
): Promise<{ configOut: Record<string, unknown>; createdSecretIds: string[] }> {
  const configOut = structuredClone(input.config);
  const createdSecretIds: string[] = [];

  for (const entry of input.secrets) {
    // The row id is the AAD, so it is fixed before encrypting.
    const secretId = randomUUID();
    const blob = encryptServerSide(entry.value, {
      column: "secrets.encrypted_data",
      rowId: secretId,
    });
    // Direct insert (not upsert) — each inline field needs a distinct
    // vault value. The caller re-tags them after the config exists.
    const [secret] = await tx
      .insert(secrets)
      .values({
        id: secretId,
        userId: input.userId,
        serviceId: "source:admin-provisioned",
        name: `source-config "${input.sourceName}" — ${entry.field}`,
        type: "api_key",
        category: "feed-sources",
        description: `Inline secret provisioned by a trusted issuer for source "${input.sourceName}" field "${entry.field}"`,
        encryptedData: blob.encryptedData,
        iv: blob.iv,
        authTag: blob.authTag,
        encryptionMode: "server",
        encryptionVersion: 1,
      })
      .returning();
    createdSecretIds.push(secret.id);
    setDeep(configOut, entry.field, `vault://${secret.id}`);
  }

  return { configOut, createdSecretIds };
}

/**
 * Re-tag the inline secrets written by `writeInlineSourceConfigSecrets` to the
 * source config that now references them (`source:<config id>`).
 */
export async function retagInlineSourceConfigSecrets(
  tx: Pick<typeof db, "update">,
  configId: string,
  secretIds: string[]
): Promise<void> {
  if (secretIds.length === 0) return;
  await tx
    .update(secrets)
    .set({ serviceId: `source:${configId}` })
    .where(inArray(secrets.id, secretIds));
}

/**
 * The control plane rotates the relay key by seeding a NEW credential row
 * through this create-only door (every 20 days). The new row supersedes the
 * earlier ones: their subscriptions move to it and they are disabled, so the
 * pod keeps ONE live relay credential instead of one row per rotation (finding
 * 7151b9ac). Disabled, not deleted: entities name their source config as
 * provenance, and a disabled row is never read as the credential
 * (`readCpRelayCredential` reads enabled rows only). Returns the retired ids.
 */
export async function retireSupersededRelayCredentials(
  tx: Pick<typeof db, "select" | "update">,
  currentId: string
): Promise<string[]> {
  const superseded = await tx
    .select({ id: sourceConfigs.id })
    .from(sourceConfigs)
    .where(
      and(
        cpRelayCredentialRows(),
        eq(sourceConfigs.enabled, true),
        ne(sourceConfigs.id, currentId)
      )
    );
  const ids = superseded.map((r) => r.id);
  if (ids.length === 0) return ids;
  await tx
    .update(sourceSubscriptions)
    .set({ sourceConfigId: currentId })
    .where(inArray(sourceSubscriptions.sourceConfigId, ids));
  await tx
    .update(sourceConfigs)
    .set({ enabled: false })
    .where(inArray(sourceConfigs.id, ids));
  return ids;
}

/**
 * Write a source config and its inline secrets: the door's one write, inside
 * the caller's transaction. A relay credential row retires the ones it
 * supersedes in the same transaction.
 */
export async function insertSourceConfigWithSecrets(
  tx: Pick<typeof db, "insert" | "select" | "update">,
  input: {
    userId: string;
    workspaceId?: string;
    providerType: string;
    name: string;
    description?: string;
    config: Record<string, unknown>;
    secrets?: ReadonlyArray<{ field: string; value: string }>;
  }
): Promise<{
  row: typeof sourceConfigs.$inferSelect;
  secretCount: number;
  retiredIds: string[];
}> {
  const { configOut, createdSecretIds } = await writeInlineSourceConfigSecrets(
    tx,
    {
      userId: input.userId,
      sourceName: input.name,
      config: input.config,
      secrets: input.secrets ?? [],
    }
  );

  const [row] = await tx
    .insert(sourceConfigs)
    .values({
      userId: input.userId,
      workspaceId: input.workspaceId ?? null,
      providerType: input.providerType,
      name: input.name,
      description: input.description,
      config: configOut,
      enabled: true,
    })
    .returning();

  await retagInlineSourceConfigSecrets(tx, row.id, createdSecretIds);
  const retiredIds = isCpRelayCredentialRow(input)
    ? await retireSupersededRelayCredentials(tx, row.id)
    : [];
  return { row, secretCount: createdSecretIds.length, retiredIds };
}

// ── Routes ───────────────────────────────────────────────────────────────────

adminSourceConfigsRouter.post("/", async (c) => {
  // 1. Verify a short-lived assertion from a Pod-approved issuer. The Pod
  // selects the issuer record and its capability before fetching JWKS; no
  // deployment-level provider URL is trusted implicitly.
  const auth = c.req.header("authorization");
  const token = auth?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  if (!token) {
    return c.json({ error: "Missing Bearer token" }, 401);
  }
  const audience = podAudience();
  if (!audience) return c.json({ error: "PUBLIC_URL is required" }, 500);
  const payload = await verifyTrustedIssuerJwt<Record<string, unknown>>(token, {
    audience,
    requiredScope: TRUSTED_ISSUER_CAPABILITIES.SOURCE_CONFIG_WRITE,
    consumeJti: false,
  });
  const claims = sourceConfigAssertionSchema.safeParse(payload);
  if (
    !claims.success ||
    claims.data.exp - claims.data.iat > MAX_ASSERTION_LIFETIME_SECONDS
  ) {
    return c.json({ error: "Invalid source-config assertion" }, 401);
  }
  const issuer = await new TrustedIssuerService().getByUrl(claims.data.iss);
  if (
    !issuer ||
    issuer.status !== "approved" ||
    !issuer.allowedScopes.includes(
      TRUSTED_ISSUER_CAPABILITIES.SOURCE_CONFIG_WRITE
    )
  ) {
    return c.json({ error: "Issuer is not approved" }, 403);
  }

  // 2. Resolve an opaque issuer subject to a Pod-local identity. The issuer
  // never chooses a local owner id in this request.
  const identityLink = await db.query.federatedIdentityLinks.findFirst({
    where: and(
      eq(federatedIdentityLinks.issuerId, issuer.id),
      eq(federatedIdentityLinks.issuerSubject, claims.data.sub)
    ),
    columns: { userId: true },
  });
  if (!identityLink) {
    return c.json(
      { error: "Federated identity is not linked on this Pod" },
      403
    );
  }

  // 3. Parse the requested Pod-local target before consuming the assertion.
  const bodyRaw = await c.req.json().catch(() => null);
  const parsed = createInputSchema.safeParse(bodyRaw);
  if (!parsed.success) {
    return c.json(
      { error: "Invalid body", details: parsed.error.format() },
      400
    );
  }
  const input = parsed.data;

  if (
    !(await canWriteSourceConfig({
      userId: identityLink.userId,
      workspaceId: input.workspaceId,
    }))
  ) {
    return c.json(
      { error: "Local user is not allowed to write this source config" },
      403
    );
  }

  const linkedUserId = identityLink.userId;

  // 4. Validate provider exists.
  const provider = sourceProviderRegistry.get(input.providerType);
  if (!provider) {
    return c.json(
      { error: `Unknown providerType: ${input.providerType}` },
      400
    );
  }

  // Reject unavailable local prerequisites before spending this single-use
  // assertion, so a caller can retry after the Pod operator fixes its vault.
  if (input.secrets?.length && !isServerVaultAvailable()) {
    return c.json(
      {
        error:
          "VAULT_SERVER_KEY is not configured on this pod — cannot encrypt inline secrets",
      },
      500
    );
  }

  // Make a valid, locally authorized mutation assertion durable-single-use
  // before it can create a secret or source config.
  try {
    const receipt = await consumeFederatedAssertionReceipt({
      issuerId: issuer.id,
      jti: claims.data.jti,
      expiresAt: new Date(claims.data.exp * 1_000),
    });
    if (receipt === "expired") {
      return c.json({ error: "Source-config assertion has expired" }, 401);
    }
    if (receipt === "replayed") {
      return c.json(
        { error: "Source-config assertion has already been used" },
        409
      );
    }
  } catch (error) {
    logger.error(
      { error, issuerId: issuer.id },
      "Could not record source-config assertion replay receipt"
    );
    return c.json(
      { error: "Source-config replay protection is unavailable" },
      503
    );
  }

  // 5. Create the config and its encrypted secrets atomically. The assertion
  // receipt is intentionally spent before any write, so this transaction is
  // the rollback boundary that prevents orphaned secrets if a later insert or
  // re-tag fails. A retry receives a new signed assertion rather than a
  // partially provisioned config.
  const { row, secretCount, retiredIds } = await db.transaction((tx) =>
    insertSourceConfigWithSecrets(tx, { ...input, userId: linkedUserId })
  );
  logger.info(
    {
      configId: row.id,
      providerType: row.providerType,
      linkedUserId,
      secretCount,
      retiredRelayRows: retiredIds.length,
    },
    "Source config provisioned through generic issuer federation"
  );

  return c.json(
    {
      id: row.id,
      providerType: row.providerType,
      name: row.name,
    },
    201
  );
});
