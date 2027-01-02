/**
 * Capability-credential service — the SINGLE source of truth for CRUD over a
 * capability's credentials (Wave 4).
 *
 * A "credential" is a `secrets` row (the vault IS the credential registry, plan
 * §3.2) that carries `capability_id`. It optionally binds to a context object
 * (`context_type`/`context_id`), is one of possibly-many under a capability with
 * exactly one `is_default`, and — for a Nango 1-of-N account — an `account_hint`.
 * `secrets.name` is the human label.
 *
 * This module NEVER hand-rolls crypto, and its doors NEVER return a decrypted
 * value (`readHandedOverKey` hands one to the approve executor, server-side
 * only). It reuses the SAME `encryptServerSide` path the `POST /vault/secrets` route and the
 * capability-template applier (`create-from-definition.ts:createVaultSecret`) use.
 * Every function is OWNER-GATED — mirrors `tools.ts:bindCredential`
 * (`secret.userId === actorUserId`, with a pod-admin fallback).
 */

import { SCRIPT_ONCE_SECRET_CATEGORY } from "@synap-core/types/host-jobs";
import { invalidateUrlReaderCache } from "./url-reader-cache.js";
import {
  NO_KEY_REPOINT,
  repointStaleToolKeys,
  type KeyRepointOutcome,
  type UpdateToolDoor,
} from "./repoint-stale-key.js";
import { randomUUID } from "node:crypto";
import {
  encryptServerSide,
  decryptServerSide,
  db,
  and,
  eq,
  isNull,
  isNotNull,
  asc,
  drizzleSql,
} from "@synap/database";
import {
  secrets,
  secretAuditLog,
  secretUsages,
  links,
  tools,
  vaultGrants,
} from "@synap/database/schema";
import { makeVaultReference, vaultSecretIdOf } from "@synap-core/types/vault";
import { isSourceAccountHint } from "./source-account-hint.js";
import { refuseKeyWithoutVault } from "../../utils/vault-refusal.js";
import { credentialKind } from "./credential-kind.js";

import { requirePodAdmin, isPodAdmin } from "../../utils/workspace-role.js";
import { resolveBroker } from "../../connectors/index.js";
import {
  syncNangoConnectionsToRegistry,
  detachNangoConnectionRegistry,
} from "./capability-nango-sync.js";
import { resolveCapabilityNangoProviderKeys } from "./capability-provider-resolution.js";

// ── Public shapes ─────────────────────────────────────────────────────────────

/** A credential as surfaced to callers — NEVER carries the secret value. */
export interface CapabilityCredentialView {
  /** Real `secrets.id` for a persisted row; synthetic `nango:<connectionId>`
   *  for a live-Nango connection with no registry row yet. */
  id: string;
  /** Human label (`secrets.name`, or `<provider> · …<last6>` for a synthetic). */
  label: string;
  contextType: string | null;
  contextId: string | null;
  isDefault: boolean;
  accountHint: string | null;
  /**
   * 'nango' when the credential delegates to Nango, 'source' for a SOURCE the
   * pod reads that holds no secret at all (a Storybook: its account hint names
   * it), else 'vault' (direct key).
   */
  kind: "nango" | "vault" | "source";
  /**
   * Pod-wide (0211): a shared vault key any member may USE for this capability
   * without a per-user grant. VAULT ONLY; write-gated to pod-admins.
   */
  isPodWide: boolean;
  /**
   * Nango providerConfigKey (e.g. "google") for a provider connection; null for a
   * vault key or when Nango could not be resolved. The UI reconnects THIS provider.
   */
  provider: string | null;
  /**
   * Liveness, from the connection-health mirror (`secrets.connection_state`, the
   * SAME signal the catalog reads at `capability-catalog.ts:575-593`). A synthetic
   * live connection has no registry row to carry a reauth mark, so it reads
   * `connected`.
   */
  health: "connected" | "needs_reauth";
  /**
   * True when this row is backed by a real `secrets` row; false for a SYNTHETIC
   * row computed live from Nango (no registry row yet — the reconciler could not
   * persist it, or Nango reported it after the last reconcile pass).
   */
  persisted: boolean;
}

/** The registry row's kind, without decrypting it (a leaf module: `credential-kind.ts`). */
export { credentialKind };

/** The credential doors never write a source hint: only `addSourceConnection` does. */
function refuseSourceHint(hint: string | null | undefined): void {
  if (isSourceAccountHint(hint)) {
    throw new Error(
      "This account hint names a source the pod reads (it holds no secret); connect it with its own verb (storybook.sync), not as a credential."
    );
  }
}

/**
 * Liveness from the connection-health mirror (`secrets.connection_state`). This
 * is the SAME `needs_reauth` signal the catalog reads (`capability-catalog.ts`
 * loadConnState, :575-593) — kept in lock-step so the list and the card agree on
 * whether a credential is usable, not merely present.
 */
function credentialHealth(
  connectionState: string | null | undefined
): "connected" | "needs_reauth" {
  return connectionState === "needs_reauth" ? "needs_reauth" : "connected";
}

/** A persisted `secrets` row → its view row (health from its own state). */
function persistedRowToView(
  row: typeof secrets.$inferSelect,
  provider: string | null
): CapabilityCredentialView {
  return {
    id: row.id,
    label: row.name,
    contextType: row.contextType ?? null,
    contextId: row.contextId ?? null,
    isDefault: row.isDefault,
    accountHint: row.accountHint ?? null,
    kind: credentialKind(row),
    isPodWide: row.isPodWide,
    provider,
    health: credentialHealth(row.connectionState),
    persisted: true,
  };
}

/**
 * Force EXACTLY ONE default across the merged view (display normalization): the
 * first row already marked default wins — preferring a persisted default since
 * persisted rows come first — else the first row is defaulted so a picker always
 * has a target. Registry defaults are per-tier (a per-user AND a pod-wide default
 * can coexist under `idx_secrets_capability_default`); this collapses that to one
 * for the UI without touching stored state (setDefault still acts on real rows).
 */
function enforceOneDefault(
  views: CapabilityCredentialView[]
): CapabilityCredentialView[] {
  const idx = views.findIndex((v) => v.isDefault);
  const winner = idx >= 0 ? idx : views.length > 0 ? 0 : -1;
  return views.map((v, i) => ({ ...v, isDefault: i === winner }));
}

// ── Ownership gate (mirrors tools.ts bindCredential) ──────────────────────────

/**
 * Load the credential (a `secrets` row) for `credentialId` scoped to
 * `capabilityId` (so a caller can never address a secret that is not this
 * capability's credential), then OWNER-gate it: `secret.userId === actorUserId`,
 * else fall back to pod-admin. Throws (Error) when not found; `requirePodAdmin`
 * throws a TRPCError when the actor is neither owner nor admin.
 */
async function loadOwnedCredential(
  capabilityId: string,
  credentialId: string,
  actorUserId: string
) {
  const [row] = await db
    .select()
    .from(secrets)
    .where(
      and(
        eq(secrets.id, credentialId),
        eq(secrets.capabilityId, capabilityId),
        isNull(secrets.deletedAt)
      )
    )
    .limit(1);
  if (!row) {
    throw new Error("Credential not found for this capability.");
  }
  // Owner floor, PLUS a pod-wide floor: a pod-wide credential (shared vault key)
  // is a pod-level object even though it is owned by the admin who created it, so
  // mutating it always requires pod-admin — never just the owning actor.
  if (row.isPodWide || row.userId !== actorUserId) {
    await requirePodAdmin(actorUserId);
  }
  return row;
}

/**
 * Unset the current default credential(s) for a capability WITHIN a tier
 * (respects the partial unique index `idx_secrets_capability_default`, which is
 * keyed on (capability_id, is_pod_wide) so a per-user default and a pod-wide
 * default coexist) and, outside the pod-wide tier, on the OWNER: each person
 * has their own default. Scoping to the SAME tier means promoting a pod-wide default
 * never clears a member's per-user default and vice-versa. Excludes `exceptId`
 * so a set-then-unset never clears the row we are promoting.
 */
async function unsetCapabilityDefault(
  capabilityId: string,
  opts: { isPodWide: boolean; ownerUserId: string; exceptId?: string }
): Promise<void> {
  const { isPodWide, ownerUserId, exceptId } = opts;
  const preds = [
    eq(secrets.capabilityId, capabilityId),
    eq(secrets.isDefault, true),
    eq(secrets.isPodWide, isPodWide),
    isNull(secrets.deletedAt),
    ...(isPodWide ? [] : [eq(secrets.userId, ownerUserId)]),
  ];
  const rows = await db
    .select({ id: secrets.id })
    .from(secrets)
    .where(and(...preds));
  for (const r of rows) {
    if (exceptId && r.id === exceptId) continue;
    await db
      .update(secrets)
      .set({ isDefault: false, updatedAt: new Date() })
      .where(eq(secrets.id, r.id));
  }
}

// ── list ──────────────────────────────────────────────────────────────────────

/**
 * List a capability's credentials (metadata only, never values). Owner-scoped:
 * an actor sees their own credentials; if the capability has credentials owned by
 * ANOTHER user, the actor must be a pod-admin to see them (else `requirePodAdmin`
 * throws) — mirrors the bindCredential ownership floor.
 */
export async function listCredentials(
  capabilityId: string,
  actorUserId: string
): Promise<CapabilityCredentialView[]> {
  // Reconcile live Nango OAuth connections into the registry first (backfill +
  // refresh) so a Nango-backed capability's accounts appear here and become
  // pickable. Best-effort: a Nango outage must never break the list.
  await syncNangoConnectionsToRegistry(capabilityId, actorUserId).catch(
    () => {}
  );

  const rows = await db
    .select()
    .from(secrets)
    .where(
      and(eq(secrets.capabilityId, capabilityId), isNull(secrets.deletedAt))
    )
    .orderBy(asc(secrets.createdAt));

  // A member always sees their OWN credentials + any POD-WIDE credential (a shared
  // key they can legitimately use). Foreign PER-USER credentials (another member's
  // private key) are only revealed to a pod-admin — but their mere existence must
  // NOT error a normal member (that was the old all-or-nothing `requirePodAdmin`
  // throw). So compute admin-ness non-throwingly and filter rather than throw.
  const hasForeignPerUser = rows.some(
    (r) => r.userId !== actorUserId && !r.isPodWide
  );
  const canSeeForeign = hasForeignPerUser
    ? await isPodAdmin(actorUserId)
    : true;
  const visible = canSeeForeign
    ? rows
    : rows.filter((r) => r.userId === actorUserId || r.isPodWide);

  // ── Live-truth overlay ────────────────────────────────────────────────────
  // The card shows "Connected" off live Nango; the list must match. Resolve this
  // capability's Nango providers the SAME way the card does, then fetch the
  // actor's live connections (TYPED — a fault ≠ empty).
  const providerKeys = await resolveCapabilityNangoProviderKeys(
    capabilityId
  ).catch(() => []);

  // `liveOk` distinguishes "Nango answered, this is the truth" from "Nango
  // faulted" — on a fault we neither synthesize nor blank, we just return the
  // persisted rows (live-truth must survive an outage). Filter to THIS
  // capability's providers.
  let liveOk = false;
  const liveConnections: Array<{ connectionId: string; provider: string }> = [];
  if (providerKeys.length > 0) {
    const resolved = await resolveBroker("nango");
    if (resolved.ok) {
      const res = await resolved.broker.listConnectionsResult(actorUserId);
      if (res.ok) {
        liveOk = true;
        const keySet = new Set(providerKeys);
        for (const c of res.connections) {
          if (keySet.has(c.provider)) {
            liveConnections.push({
              connectionId: c.connectionId,
              provider: c.provider,
            });
          }
        }
      }
    }
  }

  return mergeCredentialViews(visible, {
    ok: liveOk,
    connections: liveConnections,
  });
}

/**
 * Merge persisted registry rows with the live Nango connections into ONE view —
 * the pure core of `listCredentials` (exported for test). A live connection with
 * no persisted pointer becomes a SYNTHETIC row (`persisted:false`); the
 * persisted↔live join is on accountHint == Nango connectionId, so a mirrored
 * credential appears exactly ONCE. When Nango faulted (`live.ok === false`) the
 * persisted rows are returned untouched — never blanked, never synthesized over.
 */
export function mergeCredentialViews(
  persisted: Array<typeof secrets.$inferSelect>,
  live: {
    ok: boolean;
    connections: Array<{ connectionId: string; provider: string }>;
  }
): CapabilityCredentialView[] {
  const hintToProvider = new Map(
    live.connections.map((c) => [c.connectionId, c.provider] as const)
  );

  // Persisted rows first — a Nango pointer row's provider comes from the live
  // join (the row stores only its accountHint/connectionId, not the provider key).
  const persistedHints = new Set<string>();
  const views: CapabilityCredentialView[] = persisted.map((r) => {
    if (r.accountHint) persistedHints.add(r.accountHint);
    const provider =
      credentialKind(r) === "nango" && r.accountHint
        ? (hintToProvider.get(r.accountHint) ?? null)
        : null;
    return persistedRowToView(r, provider);
  });

  // Synthetic rows for live connections with no persisted pointer — ONLY when
  // Nango actually answered (never invent rows on a fault). A synthetic row has no
  // registry row to carry a reauth mark, so it reads `connected`.
  if (live.ok) {
    for (const c of live.connections) {
      if (persistedHints.has(c.connectionId)) continue; // deduped on connectionId
      views.push({
        id: `nango:${c.connectionId}`,
        label: `${c.provider} · …${c.connectionId.slice(-6)}`,
        contextType: null,
        contextId: null,
        isDefault: false,
        accountHint: c.connectionId,
        kind: "nango",
        isPodWide: false,
        provider: c.provider,
        health: "connected",
        persisted: false,
      });
    }
  }

  return enforceOneDefault(views);
}

// ── add ────────────────────────────────────────────────────────────────────────

export interface AddCredentialInput {
  capabilityId: string;
  actorUserId: string;
  label: string;
  /** Optional secret value — a Nango credential has none of its own. */
  value?: string;
  contextType?: string | null;
  contextId?: string | null;
  accountHint?: string | null;
  isDefault?: boolean;
  /**
   * Mark this a POD-WIDE credential (shared vault key). Pod-admin only (enforced
   * here). VAULT ONLY — rejected for a Nango credential (one carrying an
   * accountHint), which would be an unsupported pod-wide OAuth.
   */
  isPodWide?: boolean;
}

/**
 * Create a server-encrypted credential stamped with `capability_id` + fields.
 * When `isDefault` is set OR this is the capability's FIRST credential IN ITS
 * TIER, any existing default of that tier is unset first and this one becomes
 * default (respects `idx_secrets_capability_default`, keyed on
 * (capability_id, is_pod_wide)). The secret is always owned by the actor.
 */
async function addCredentialWrite(
  input: AddCredentialInput
): Promise<CapabilityCredentialView> {
  const {
    capabilityId,
    actorUserId,
    label,
    value,
    contextType,
    contextId,
    accountHint,
  } = input;
  const isPodWide = input.isPodWide === true;

  // Write RBAC: creating a pod-wide (shared) credential is a pod-level privileged
  // action. VAULT ONLY: reject a pod-wide Nango credential (accountHint present) —
  // a pod-wide OAuth would need run-as-owner proxying and is out of scope.
  if (isPodWide) {
    if (accountHint != null) {
      throw new Error(
        "A pod-wide credential must be a vault key — Nango/account credentials cannot be pod-wide."
      );
    }
    await requirePodAdmin(actorUserId);
  }

  // First-credential auto-default (per TIER): if the capability has no credential
  // yet in this tier, this one must be its default (the resolver's is_default
  // fallback needs a target). Tier-scoped so the first pod-wide credential becomes
  // the pod-wide default without stealing a member's per-user default slot.
  const [existingAny] = await db
    .select({ id: secrets.id })
    .from(secrets)
    .where(
      and(
        eq(secrets.capabilityId, capabilityId),
        eq(secrets.isPodWide, isPodWide),
        isNull(secrets.deletedAt),
        ...(isPodWide ? [] : [eq(secrets.userId, actorUserId)])
      )
    )
    .limit(1);
  const isFirst = !existingAny;
  const makeDefault = input.isDefault === true || isFirst;

  if (makeDefault) {
    await unsetCapabilityDefault(capabilityId, {
      isPodWide,
      ownerUserId: actorUserId,
    });
  }

  // Reuse the SAME server-side encryption the vault route + template applier use.
  // A credential with no value of its own (Nango) still stores an (empty) blob so
  // the row shape is uniform — the credential lives on the linked provider connection.
  // The row id is the AAD, so it is fixed before encrypting.
  const secretId = randomUUID();
  const blob = encryptServerSide(value ?? "", {
    column: "secrets.encrypted_data",
    rowId: secretId,
  });

  const [secret] = await db
    .insert(secrets)
    .values({
      id: secretId,
      userId: actorUserId,
      workspaceId: null,
      name: label,
      type: "api_key",
      capabilityId,
      accountHint: accountHint ?? null,
      contextType: contextType ?? null,
      contextId: contextId ?? null,
      isDefault: makeDefault,
      isPodWide,
      encryptedData: blob.encryptedData,
      iv: blob.iv,
      authTag: blob.authTag,
      encryptionVersion: 1,
      encryptionMode: "server",
    })
    .returning();

  await db.insert(secretAuditLog).values({
    secretId: secret.id,
    userId: actorUserId,
    action: "created",
    metadata: { via: "capability-connections", capabilityId },
  });

  // Record the "used by" join so the vault's Connections face can show this
  // secret is consumed by the capability. context_id uses the '' sentinel when
  // none so context-less rows dedupe under the unique index (NULLs are distinct
  // in Postgres). Idempotent: refresh the label/context on conflict.
  // BEST-EFFORT: the "used by" join is presentational — a hiccup writing it must
  // never fail the credential creation (the secret + audit are already committed).
  try {
    await db
      .insert(secretUsages)
      .values({
        secretId: secret.id,
        consumerType: "capability",
        consumerId: capabilityId,
        consumerLabel: label,
        workspaceId: null,
        contextType: secret.contextType ?? null,
        contextId: secret.contextId ?? "",
      })
      .onConflictDoUpdate({
        target: [
          secretUsages.secretId,
          secretUsages.consumerType,
          secretUsages.consumerId,
          secretUsages.contextId,
        ],
        set: {
          consumerLabel: label,
          contextType: secret.contextType ?? null,
          workspaceId: null,
        },
      });
  } catch (usageErr) {
    console.error(
      "[capability-connections] secret_usages upsert failed (non-fatal):",
      usageErr
    );
  }

  // provider is null here — the write door doesn't resolve live Nango; the merged
  // `listCredentials` is the source of provider truth.
  return persistedRowToView(secret, null);
}

// ── update ─────────────────────────────────────────────────────────────────────

export interface UpdateCredentialInput {
  capabilityId: string;
  credentialId: string;
  actorUserId: string;
  label?: string;
  contextType?: string | null;
  contextId?: string | null;
  accountHint?: string | null;
  isDefault?: boolean;
  /** Promote/demote pod-wide (shared vault key). Pod-admin only. VAULT ONLY. */
  isPodWide?: boolean;
  /** New secret value → re-encrypt (credential rotation). */
  value?: string;
}

/**
 * Update a credential's fields; rotate (re-encrypt) when `value` is supplied;
 * enforce a single default PER TIER (unset the target tier's other default when
 * this row is/becomes default).
 */
export async function updateCredential(
  input: UpdateCredentialInput
): Promise<CapabilityCredentialView> {
  const { capabilityId, credentialId, actorUserId } = input;
  // loadOwnedCredential already requires pod-admin when the EXISTING row is
  // pod-wide (or foreign).
  const existing = await loadOwnedCredential(
    capabilityId,
    credentialId,
    actorUserId
  );
  // A source holds no secret, ever, and no credential becomes a source: its
  // hint is written once, by addSourceConnection.
  if (
    input.accountHint !== undefined &&
    input.accountHint !== existing.accountHint
  ) {
    refuseSourceHint(input.accountHint);
  }
  if (credentialKind(existing) === "source") {
    if (input.value !== undefined) {
      throw new Error(
        "A source connection holds no secret: it cannot be given a key."
      );
    }
    if (
      input.accountHint !== undefined &&
      input.accountHint !== existing.accountHint
    ) {
      throw new Error(
        "A source connection's account hint names its source: it cannot be changed."
      );
    }
  }

  // Promoting a per-user credential TO pod-wide is itself a pod-level privileged
  // action (loadOwnedCredential only gated the existing state). VAULT ONLY: a
  // Nango credential (accountHint present, existing or being set) can't be pod-wide.
  if (input.isPodWide === true && !existing.isPodWide) {
    const effectiveAccountHint =
      input.accountHint !== undefined
        ? input.accountHint
        : existing.accountHint;
    // Gate on the SAME discriminator the runtime resolver uses
    // (`credentialKind` = providerIntegrationId OR accountHint), not accountHint
    // alone. A row carrying `providerIntegrationId` with a null accountHint is
    // still Nango at dispatch time (external-dispatch routes on
    // providerIntegrationId first), so it must never be promotable pod-wide.
    const isNango =
      existing.providerIntegrationId != null || effectiveAccountHint != null;
    if (isNango) {
      throw new Error(
        "A pod-wide credential must be a vault key — Nango/account credentials cannot be pod-wide."
      );
    }
    await requirePodAdmin(actorUserId);
  }

  // Single-default is enforced PER TIER. When this row is/becomes the default,
  // clear the OTHER default in the row's EFFECTIVE tier (covers both "set default"
  // and "move a default row to the other tier").
  const effectiveIsPodWide = input.isPodWide ?? existing.isPodWide;
  const effectiveIsDefault = input.isDefault ?? existing.isDefault;
  if (effectiveIsDefault) {
    await unsetCapabilityDefault(capabilityId, {
      ownerUserId: existing.userId,
      isPodWide: effectiveIsPodWide,
      exceptId: credentialId,
    });
  }

  const patch: Record<string, unknown> = { updatedAt: new Date() };
  if (input.label !== undefined) patch.name = input.label;
  if (input.contextType !== undefined) patch.contextType = input.contextType;
  if (input.contextId !== undefined) patch.contextId = input.contextId;
  if (input.accountHint !== undefined) patch.accountHint = input.accountHint;
  if (input.isDefault !== undefined) patch.isDefault = input.isDefault;
  if (input.isPodWide !== undefined) patch.isPodWide = input.isPodWide;
  if (input.value !== undefined) {
    const blob = encryptServerSide(input.value, {
      column: "secrets.encrypted_data",
      rowId: credentialId,
    });
    patch.encryptedData = blob.encryptedData;
    patch.iv = blob.iv;
    patch.authTag = blob.authTag;
    patch.encryptionVersion = 1;
    patch.encryptionMode = "server";
  }

  const [row] = await db
    .update(secrets)
    .set(patch)
    .where(eq(secrets.id, existing.id))
    .returning();

  if (input.value !== undefined) {
    await db.insert(secretAuditLog).values({
      secretId: row.id,
      userId: actorUserId,
      action: "updated",
      metadata: { via: "capability-connections", capabilityId, rotated: true },
    });
  }

  return persistedRowToView(row, null);
}

// ── rotate from a handed-over secret ───────────────────────────────────────────

/**
 * Replace the key an installed capability's tools use with the value of a
 * secret the person handed over (a session ask's `provide {kind:'secret'}`
 * answer, a `vault://<id>`). The agent that asked never holds the value, so it
 * cannot rotate through `updateCredential({ value })`; the pod copies it
 * server-side, through that same writer.
 *
 * IN PLACE: the value lands on the secret the tools' `vault://<id>` already
 * names, so every reference keeps resolving and none moves. The handed-over row
 * is then soft-deleted, so a rotation leaves exactly one secret — never a second
 * one nothing points at (unipile-linkedin, 2026-10-27).
 *
 * Refused, with nothing written, when the capability's tools point at no vault
 * key or at several (name one with `credentialId`); when the source is not the
 * actor's, is server-unreadable, or is already some capability's or tool's key
 * (consuming it would break that one); and when an AGENT names a secret no one
 * handed it (no vault grant to that agent — a person's other secrets are not
 * raw material for an agent's rotation).
 */
export async function rotateCapabilityKeyFromSecret(input: {
  capabilityId: string;
  actorUserId: string;
  sourceSecretId: string;
  /** The acting agent, when an agent runs it. */
  agentUserId?: string | null;
  /** Which key, when the capability's tools use more than one. */
  credentialId?: string;
}): Promise<{
  status: "rotated" | "unchanged";
  credential: CapabilityCredentialView | null;
}> {
  const { capabilityId, actorUserId, sourceSecretId } = input;

  // The keys the capability's tools read: their `vault://<id>` refs.
  const memberTools = await db
    .select({ credentialRef: tools.credentialRef })
    .from(links)
    .innerJoin(tools, drizzleSql`${tools.id}::text = ${links.fromId}`)
    .where(
      and(
        eq(links.fromType, "tool"),
        eq(links.linkType, "member_of"),
        eq(links.toType, "capability"),
        eq(links.toId, capabilityId)
      )
    );
  const linked = [
    ...new Set(
      memberTools
        .map((t) => vaultSecretIdOf(t.credentialRef))
        .filter((id): id is string => !!id)
    ),
  ];
  if (linked.length === 0) {
    throw new Error(
      "This capability's tools use no vault key, so there is no key to replace."
    );
  }
  const targetId =
    input.credentialId ?? (linked.length === 1 ? linked[0]! : null);
  if (!targetId) {
    throw new Error(
      `This capability's tools use ${linked.length} keys; say which one to replace (credentialId: ${linked.join(", ")}).`
    );
  }
  if (!linked.includes(targetId)) {
    throw new Error(
      "Credential not found for this capability: its tools do not use that key."
    );
  }
  if (targetId === sourceSecretId)
    return { status: "unchanged", credential: null };

  const [source] = await db
    .select()
    .from(secrets)
    .where(and(eq(secrets.id, sourceSecretId), isNull(secrets.deletedAt)))
    .limit(1);
  if (!source || source.userId !== actorUserId) {
    throw new Error("The new key's secret was not found in your vault.");
  }
  // A key pasted for one script is that script's alone: never copied into a
  // capability, whoever asks.
  if (source.category === SCRIPT_ONCE_SECRET_CATEGORY) {
    throw new Error(
      "That secret was made for one script and cannot be used anywhere else."
    );
  }
  if (await secretIsAnyKey(source)) {
    throw new Error(
      "That secret is already the key of another capability or tool; hand over the new key as its own secret."
    );
  }
  if (source.encryptionMode !== "server") {
    throw new Error(
      "That secret is encrypted on your device, so the pod cannot copy it into the capability. Store the new key again from the vault."
    );
  }
  if (input.agentUserId) {
    const [handedOver] = await db
      .select({ id: vaultGrants.id })
      .from(vaultGrants)
      .where(
        and(
          eq(vaultGrants.grantableType, "secret"),
          eq(vaultGrants.grantableId, sourceSecretId),
          eq(vaultGrants.grantedTo, input.agentUserId)
        )
      )
      .limit(1);
    if (!handedOver) {
      throw new Error(
        "That secret was not handed to you. Ask the person for the new key with a provide-secret ask, then use the reference their answer gives you."
      );
    }
  }

  const value = decryptServerSide(
    {
      encryptedData: source.encryptedData,
      iv: source.iv,
      authTag: source.authTag,
    },
    { column: "secrets.encrypted_data", rowId: source.id }
  );
  // The one writer: owner-gated, and refuses a key not stamped as this
  // capability's credential.
  const credential = await updateCredential({
    capabilityId,
    credentialId: targetId,
    actorUserId,
    value,
  });

  await consumeCopiedSecret({
    secretId: source.id,
    actorUserId,
    capabilityId,
    copiedInto: targetId,
  });

  return { status: "rotated", credential };
}

// ── a key handed over on a proposal ────────────────────────────────────────────

/**
 * The value of the key a person added on an agent's credential request, for
 * the approve executor to write through the doors above. Null unless the secret
 * is live, theirs, and readable by the pod. The executor first checks that the
 * person added it themselves (`handedOverBy`).
 */
export async function readHandedOverKey(input: {
  secretId: string;
  ownerUserId: string;
}): Promise<{ id: string; value: string } | null> {
  const [source] = await db
    .select()
    .from(secrets)
    .where(and(eq(secrets.id, input.secretId), isNull(secrets.deletedAt)))
    .limit(1);
  if (
    !source ||
    source.userId !== input.ownerUserId ||
    source.encryptionMode !== "server" ||
    // A key pasted for one script is never read out for anything else.
    source.category === SCRIPT_ONCE_SECRET_CATEGORY
  ) {
    return null;
  }
  return {
    id: source.id,
    value: decryptServerSide(
      {
        encryptedData: source.encryptedData,
        iv: source.iv,
        authTag: source.authTag,
      },
      { column: "secrets.encrypted_data", rowId: source.id }
    ),
  };
}

/**
 * Is this secret already some capability's credential or some tool's key? Such
 * a secret is in use where it stands: a hand-over copies from a secret that is
 * none of those, and retires only that one.
 */
async function secretIsAnyKey(secret: {
  id: string;
  capabilityId: string | null;
}): Promise<boolean> {
  if (secret.capabilityId) return true;
  const [tool] = await db
    .select({ id: tools.id })
    .from(tools)
    .where(eq(tools.credentialRef, makeVaultReference(secret.id)))
    .limit(1);
  return !!tool;
}

/**
 * Soft-delete a secret whose value now lives on a capability's credential, so
 * one key leaves one secret. Only the actor's own live secret that is no
 * capability's or tool's key is retired; any other is left as it is. Returns
 * whether it was retired.
 */
export async function consumeCopiedSecret(input: {
  secretId: string;
  actorUserId: string;
  capabilityId: string;
  copiedInto: string;
}): Promise<boolean> {
  const { secretId, actorUserId, capabilityId, copiedInto } = input;
  const [secret] = await db
    .select({
      id: secrets.id,
      userId: secrets.userId,
      capabilityId: secrets.capabilityId,
    })
    .from(secrets)
    .where(and(eq(secrets.id, secretId), isNull(secrets.deletedAt)))
    .limit(1);
  if (
    !secret ||
    secret.userId !== actorUserId ||
    (await secretIsAnyKey(secret))
  ) {
    return false;
  }
  await db
    .update(secrets)
    .set({
      deletedAt: new Date(),
      deletedBy: actorUserId,
      updatedAt: new Date(),
    })
    .where(and(eq(secrets.id, secretId), eq(secrets.userId, actorUserId)));
  await db.insert(secretAuditLog).values({
    secretId,
    userId: actorUserId,
    action: "deleted",
    metadata: { via: "capability-connections", capabilityId, copiedInto },
  });
  return true;
}

// ── remove ─────────────────────────────────────────────────────────────────────

/**
 * Soft-delete a credential (sets `deleted_at`/`deleted_by`). When the removed row
 * was the capability's default and other credentials remain, the OLDEST remaining
 * credential is promoted to default so the capability always has a resolvable
 * default.
 */
async function removeCredentialWrite(input: {
  capabilityId: string;
  credentialId: string;
  actorUserId: string;
}): Promise<{ ok: true; promotedDefaultId: string | null }> {
  const { capabilityId, credentialId, actorUserId } = input;
  const existing = await loadOwnedCredential(
    capabilityId,
    credentialId,
    actorUserId
  );

  await db
    .update(secrets)
    .set({
      deletedAt: new Date(),
      deletedBy: actorUserId,
      isDefault: false,
      updatedAt: new Date(),
    })
    .where(eq(secrets.id, existing.id));

  await db.insert(secretAuditLog).values({
    secretId: existing.id,
    userId: actorUserId,
    action: "deleted",
    metadata: { via: "capability-connections", capabilityId },
  });

  // Drop the "used by" join row(s) for this secret under this capability — the
  // Connections face must stop showing a removed credential. (Soft-deleting the
  // secret does not cascade the join; the FK cascade only fires on hard delete.)
  await db
    .delete(secretUsages)
    .where(
      and(
        eq(secretUsages.secretId, existing.id),
        eq(secretUsages.consumerType, "capability"),
        eq(secretUsages.consumerId, capabilityId)
      )
    );

  let promotedDefaultId: string | null = null;
  if (existing.isDefault) {
    // Promote WITHIN the removed row's tier — promoting across tiers would create a
    // second default in the target tier and violate idx_secrets_capability_default
    // (keyed on (capability_id, is_pod_wide)).
    const [oldest] = await db
      .select({ id: secrets.id })
      .from(secrets)
      .where(
        and(
          eq(secrets.capabilityId, capabilityId),
          eq(secrets.isPodWide, existing.isPodWide),
          isNull(secrets.deletedAt),
          ...(existing.isPodWide ? [] : [eq(secrets.userId, existing.userId)])
        )
      )
      .orderBy(asc(secrets.createdAt))
      .limit(1);
    if (oldest) {
      await db
        .update(secrets)
        .set({ isDefault: true, updatedAt: new Date() })
        .where(eq(secrets.id, oldest.id));
      promotedDefaultId = oldest.id;
    }
  }

  return { ok: true, promotedDefaultId };
}

// ── disconnect (Nango revoke) ───────────────────────────────────────────────────

/**
 * POD-WIDE Nango revoke, addressed by the Nango `connectionId` (== `accountHint`)
 * so it works on a SYNTHETIC row that has no `secrets` id yet. Reuses the SAME
 * doors the connector disconnect uses — `revokeConnection` (drops the connection
 * on Nango) + `detachNangoConnectionRegistry` (soft-deletes every pointer row for
 * that connectionId across ALL capabilities, and marks its sourced entities
 * disconnected). That cross-capability reach is why the result flags `podWide`
 * so the UI can warn: revoking here logs the OAuth account out everywhere.
 *
 * Ownership: a persisted pointer row is owner/pod-admin gated (pod-wide or
 * foreign rows require pod-admin — same floor as `loadOwnedCredential`); a
 * synthetic connection is authorized by proving it is one of the ACTOR's own live
 * Nango connections (Nango filters by `end_user.id`), so a member can never
 * revoke another user's connection.
 */
async function disconnectConnectionWrite(input: {
  capabilityId: string;
  /** The Nango connectionId (== `accountHint`), not a `secrets` id. */
  connectionId: string;
  actorUserId: string;
}): Promise<{ ok: true; podWide: true; provider: string | null }> {
  const { capabilityId, connectionId, actorUserId } = input;

  const resolved = await resolveBroker("nango");
  if (!resolved.ok) {
    throw new Error(
      resolved.reason === "not-configured"
        ? "No connection broker is configured on this pod."
        : `This pod's connection broker is unavailable (${resolved.reason}): ${resolved.error}`
    );
  }
  const connector = resolved.broker;

  // One Nango read serves both provider resolution and synthetic-ownership proof.
  const live = await connector.listConnectionsResult(actorUserId);
  const liveMatch = live.ok
    ? live.connections.find((c) => c.connectionId === connectionId)
    : undefined;
  const provider = liveMatch?.provider ?? null;

  // Persisted pointer rows for this (capability, connectionId).
  const persisted = await db
    .select()
    .from(secrets)
    .where(
      and(
        eq(secrets.capabilityId, capabilityId),
        eq(secrets.accountHint, connectionId),
        isNull(secrets.deletedAt)
      )
    );

  if (persisted.length > 0) {
    // Pod-wide or foreign pointer → pod-admin, else the owning actor is enough.
    if (persisted.some((r) => r.isPodWide || r.userId !== actorUserId)) {
      await requirePodAdmin(actorUserId);
    }
    // Revoke AS THE ROW'S OWNER. The broker namespaces connections per user, so
    // a revoke under an admin's own id finds nothing, revokes nothing — and the
    // owner's next list re-mirrors the "disconnected" connection.
    const ownerId = persisted[0]!.userId;
    const ownerLive =
      ownerId === actorUserId
        ? live
        : await connector.listConnectionsResult(ownerId);
    if (!ownerLive.ok) {
      throw new Error(
        `Could not verify the connection with its owner's broker (${ownerLive.reason}): ${ownerLive.error}`
      );
    }
    const ownerMatch = ownerLive.connections.find(
      (c) => c.connectionId === connectionId
    );
    if (ownerMatch) {
      // Throws when it was not actually revoked — the rows are then kept.
      await connector.revokeConnection(
        connectionId,
        ownerMatch.provider,
        ownerId
      );
    }
    // No ownerMatch: the owner's broker no longer has it — already gone, so only
    // the registry footprint remains to clean up.
    await detachNangoConnectionRegistry(connectionId);
    return {
      ok: true,
      podWide: true,
      provider: ownerMatch?.provider ?? null,
    };
  }

  // Synthetic: authorize by proving live ownership. A broker fault here can't
  // prove ownership, so refuse rather than revoke on an unverifiable claim.
  if (!live.ok) {
    throw new Error(
      `Could not verify the connection (${live.reason}): ${live.error}`
    );
  }
  if (!liveMatch) {
    throw new Error("Connection not found for this capability.");
  }
  await connector.revokeConnection(
    connectionId,
    liveMatch.provider,
    actorUserId
  );
  await detachNangoConnectionRegistry(connectionId);

  return { ok: true, podWide: true, provider };
}

// ── The doors, each dropping the reader cache: connecting or disconnecting a
// pack changes whether its reader verbs can run (`url-reader-cache.ts`). ──

export async function addCredential(
  ...args: Parameters<typeof addCredentialWrite>
): ReturnType<typeof addCredentialWrite> {
  refuseSourceHint(args[0].accountHint);
  // A key to keep needs the vault's server key: refused, typed, before any
  // write (encrypting would otherwise throw an untyped error mid-door).
  refuseKeyWithoutVault(!!args[0].value);
  try {
    return await addCredentialWrite(...args);
  } finally {
    invalidateUrlReaderCache();
  }
}

/**
 * THE add door both callers use (tRPC `capabilities.credentials.add` and Hub
 * REST `POST /capabilities/:id/credentials`): add the key, then, for a vault key
 * with no context of its own, replace a tool's GONE fixed key (never a live
 * one) through one governed `tools.update` each. `updateTool` is required, so a
 * door cannot add a key and forget the re-point.
 */
export async function addCredentialWithKeyUse(
  input: Parameters<typeof addCredential>[0],
  updateTool: UpdateToolDoor
): Promise<
  Awaited<ReturnType<typeof addCredential>> & { keyUse: KeyRepointOutcome }
> {
  const view = await addCredential(input);
  const keyUse =
    input.value && !input.accountHint && !input.contextType && !input.contextId
      ? await repointStaleToolKeys({
          capabilityId: input.capabilityId,
          actorUserId: input.actorUserId,
          newSecretId: view.id,
          updateTool,
        })
      : NO_KEY_REPOINT;
  return { ...view, keyUse };
}

/**
 * Record a SOURCE connection: a registry row with no secret (an empty blob, as
 * a Nango pointer row stores) whose account hint names what the pod reads
 * (`storybook:<repo|url>`). Its only job is to give connection sync a
 * connection to run and govern: the first run is still ONE import proposal the
 * person approves. Idempotent per (capability, owner, hint): an existing live
 * row is returned as it is.
 */
export async function addSourceConnection(input: {
  capabilityId: string;
  actorUserId: string;
  label: string;
  accountHint: string;
}): Promise<{ id: string; created: boolean }> {
  if (!isSourceAccountHint(input.accountHint)) {
    throw new Error(
      `addSourceConnection: ${JSON.stringify(input.accountHint)} is not a source account hint.`
    );
  }
  const [existing] = await db
    .select({ id: secrets.id })
    .from(secrets)
    .where(
      and(
        eq(secrets.capabilityId, input.capabilityId),
        eq(secrets.userId, input.actorUserId),
        eq(secrets.accountHint, input.accountHint),
        isNull(secrets.deletedAt)
      )
    )
    .limit(1);
  if (existing) return { id: existing.id, created: false };
  try {
    // No `value`: the row stores the empty blob, never a secret.
    const view = await addCredentialWrite({
      capabilityId: input.capabilityId,
      actorUserId: input.actorUserId,
      label: input.label,
      accountHint: input.accountHint,
    });
    return { id: view.id, created: true };
  } finally {
    invalidateUrlReaderCache();
  }
}

export async function removeCredential(
  ...args: Parameters<typeof removeCredentialWrite>
): ReturnType<typeof removeCredentialWrite> {
  try {
    return await removeCredentialWrite(...args);
  } finally {
    invalidateUrlReaderCache();
  }
}

/**
 * Remove a key-only source (`connectors.sources` row with `keyOnly`): the
 * source is the GROUP of one owner's hint-less keys for one capability, and its
 * row id is the first key's `secrets` id (never a broker connection id, so
 * `connectors.disconnect` cannot find it). Each key goes through
 * `removeCredential`, the governed door (soft-delete + audit + default
 * promotion); the owner / pod-wide / pod-admin floor is checked for the whole
 * group BEFORE the first write, so a refusal leaves every key in place.
 * `not_found` only when the id names no live hint-less key.
 */
export async function removeKeySource(input: {
  sourceId: string;
  actorUserId: string;
}): Promise<
  { ok: true; removed: number } | { ok: false; reason: "not_found" }
> {
  const { sourceId, actorUserId } = input;
  const [head] = await db
    .select({
      userId: secrets.userId,
      capabilityId: secrets.capabilityId,
    })
    .from(secrets)
    .where(
      and(
        eq(secrets.id, sourceId),
        isNotNull(secrets.capabilityId),
        isNull(secrets.accountHint),
        isNull(secrets.providerIntegrationId),
        isNull(secrets.deletedAt)
      )
    )
    .limit(1);
  if (!head) return { ok: false, reason: "not_found" };
  const group = await db
    .select({
      id: secrets.id,
      userId: secrets.userId,
      isPodWide: secrets.isPodWide,
    })
    .from(secrets)
    .where(
      and(
        eq(secrets.userId, head.userId),
        eq(secrets.capabilityId, head.capabilityId!),
        isNull(secrets.accountHint),
        isNull(secrets.providerIntegrationId),
        isNull(secrets.deletedAt)
      )
    );
  if (group.some((r) => r.isPodWide || r.userId !== actorUserId)) {
    await requirePodAdmin(actorUserId);
  }
  for (const r of group) {
    await removeCredential({
      capabilityId: head.capabilityId!,
      credentialId: r.id,
      actorUserId,
    });
  }
  return { ok: true, removed: group.length };
}

export async function disconnectConnection(
  ...args: Parameters<typeof disconnectConnectionWrite>
): ReturnType<typeof disconnectConnectionWrite> {
  try {
    return await disconnectConnectionWrite(...args);
  } finally {
    invalidateUrlReaderCache();
  }
}
