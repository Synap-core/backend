/**
 * The write behind an AI-provider credential override
 * (`ai_provider_credentials`): ONE place for the upsert and the removal, shared
 * by the Hub REST door (a person's own call applies it at once) and the
 * `aiProvider/update` / `aiProvider/delete` approve-executors (an agent's call
 * is filed as a proposal and applied when a person approves it).
 *
 * The proposal payload holds the key SEALED for its row, never the plaintext
 * (a pending proposal is a broadly-readable row): the same rule as provider
 * CRUD (`AiProviderProposalPayload`).
 */
import { randomUUID } from "node:crypto";
import {
  db,
  eq,
  and,
  getWorkspaceMembership,
  isNull,
  inArray,
  rebindField,
} from "@synap/database";
import { isSpaceManageRole } from "@synap-core/types/workspaces";
import { actingPerson } from "../utils/stored-row-write.js";
import { aiProviderCredentials } from "@synap/database/schema";
import type { CredentialOverrideProposalPayloadInput } from "./ai-providers.schema.js";

/**
 * Who may write this override: a space's, its owner or an admin; a person's
 * own, that person (an agent's is its person's). Asked by the direct door of
 * the caller, and by an approval of the approver.
 */
export async function mayWriteCredentialOverride(
  userId: string,
  scope: { workspaceId: string | null; userId: string }
): Promise<boolean> {
  if (!scope.workspaceId) return (await actingPerson(scope.userId)) === userId;
  const seat = await getWorkspaceMembership(db, scope.workspaceId, userId);
  return isSpaceManageRole(seat?.role);
}

/** Which override rows a scope names: the workspace's, or the user's own. */
function scopeConditions(args: {
  providerId: string;
  workspaceId: string | null;
  userId: string;
}) {
  const conditions = [eq(aiProviderCredentials.providerId, args.providerId)];
  if (args.workspaceId) {
    conditions.push(
      eq(aiProviderCredentials.workspaceId, args.workspaceId as any),
      isNull(aiProviderCredentials.userId)
    );
  } else {
    conditions.push(eq(aiProviderCredentials.userId, args.userId));
  }
  return and(...conditions);
}

/**
 * Upsert the override. `sealFor(rowId)` returns the key sealed for that row
 * (its id is the AAD): the caller's own key for a direct call, the proposal's
 * ciphertext re-bound for an approval.
 */
export async function writeCredentialOverride(args: {
  providerId: string;
  workspaceId: string | null;
  userId: string;
  enabled: boolean;
  priority: number;
  sealFor: (rowId: string) => string;
}): Promise<void> {
  const existing = await db.query.aiProviderCredentials.findFirst({
    where: scopeConditions(args),
  });
  const now = new Date();
  if (existing) {
    await db
      .update(aiProviderCredentials)
      .set({
        encryptedApiKey: args.sealFor(existing.id),
        enabled: args.enabled,
        priority: args.priority,
        updatedAt: now,
      })
      .where(eq(aiProviderCredentials.id, existing.id));
    return;
  }
  const id = randomUUID();
  await db.insert(aiProviderCredentials).values({
    id,
    providerId: args.providerId,
    workspaceId: (args.workspaceId ?? null) as any,
    userId: args.workspaceId ? null : args.userId,
    encryptedApiKey: args.sealFor(id),
    enabled: args.enabled,
    priority: args.priority,
    createdBy: args.userId,
    createdAt: now,
    updatedAt: now,
  });
}

/** Remove the override rows a scope names; how many were removed. */
export async function removeCredentialOverride(args: {
  providerId: string;
  workspaceId: string | null;
  userId: string;
}): Promise<number> {
  const existing = await db.query.aiProviderCredentials.findMany({
    where: scopeConditions(args),
  });
  if (existing.length === 0) return 0;
  await db.delete(aiProviderCredentials).where(
    inArray(
      aiProviderCredentials.id,
      existing.map((e) => e.id)
    )
  );
  return existing.length;
}

/** Apply an approved "set" ask: the sealed key is re-bound to its final row. */
export async function applyCredentialOverrideProposal(
  p: CredentialOverrideProposalPayloadInput
): Promise<void> {
  const sealed = p.encryptedApiKey;
  if (p.credentialOverride !== "set" || !sealed) {
    throw new Error("credential override proposal holds no key to apply");
  }
  await writeCredentialOverride({
    providerId: p.providerId,
    workspaceId: p.workspaceId,
    userId: p.userId,
    enabled: p.enabled ?? true,
    priority: p.priority ?? 10,
    sealFor: (rowId) =>
      rebindField(sealed, {
        column: "ai_provider_credentials.encrypted_api_key",
        fromRowId: p.keyRowId ?? rowId,
        rowId,
      }),
  });
}
