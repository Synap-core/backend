/**
 * The ONE mint of a person's own key: `apiKeys.create` calls it after its
 * gate, and a CLI key request calls it when the CLI collects the key the
 * person approved (keys plan Decision 4: "the approval calls the one mint
 * function that apiKeys.create uses").
 *
 * The caller has already decided: validated the grant, derived the scopes from
 * the uses (`deriveKeyScopes`) and passed the governance gate as the person.
 * This writes the key (bcrypt + lookup hash, `ApiKeyRepository`) with its
 * owed `apiKey.create` fact (`createKeyOwingFact`), attaches its grant
 * (revoking the key if that fails), and records the audit line and delivers
 * the fact. The plaintext is returned to the caller ONCE and never stored.
 */

import { randomBytes } from "crypto";
import {
  ApiKeyRepository,
  EventRepository,
  getDb,
  holdEchoes,
  sql,
  type CreateApiKeyInput,
} from "@synap/database";
import { resolveKeyExpiry } from "@synap/governance-policy/grants";
import { dispatchOwed, oweEvent, type OwedEvent } from "@synap/events";
import { auditLog } from "../utils/audit-log.js";
import { attachGrantOrRevoke, type GrantInput } from "./key-grant.js";

// NEGCTL (E-β2): the write commits without its fact.
const NEG_SKIP = async () => ({ id: crypto.randomUUID(), at: new Date(), type: "neg", duplicate: false });

export interface MintPersonKeyInput {
  /** The person who owns the key and acts in minting it. */
  personUserId: string;
  keyName: string;
  scope: string[];
  hubId?: string;
  /** Omitted → 90 days; a number → that many; null → never. */
  expiresInDays?: number | null;
  grant: GrantInput;
  /** "Where you kept it" — stored as the key's description. */
  note?: string;
  /** The space the mint is made in (audit and side effects only). */
  workspaceId?: string;
  /** Extra audit fields (the key request it answers). */
  auditData?: Record<string, unknown>;
}

export interface MintedPersonKey {
  id: string;
  /** The plaintext, returned ONCE. */
  key: string;
  keyPrefix: string;
  expiresAt: Date | null;
}

export function generateApiKey(prefix: string): string {
  return `${prefix}${randomBytes(32).toString("hex")}`;
}

/**
 * Write a key and OWE its `apiKey.create` fact in the same transaction
 * (durable events W-d, E-β2): the key row and its fact commit together.
 * The bcrypt hash is computed BEFORE the transaction (it never holds locks
 * for it), and the repository's echo waits for the commit (`holdEchoes`).
 * The fact carries no key material (`data: {}`; the echo drops the hashes,
 * `keyEcho`). The caller attaches the grant, writes the audit row under the
 * owed id (`auditLog({ id: owed.id, timestamp: owed.at })`, the fact's ONE
 * events row) and delivers it (`dispatchOwed`).
 */
export async function createKeyOwingFact(args: {
  data: CreateApiKeyInput;
  /** The person acting in the mint (the fact's and the audit's user). */
  actingUserId: string;
  /** The space the mint is made in, when one. */
  workspaceId?: string | null;
}): Promise<{
  apiKey: { id: string } & Record<string, unknown>;
  owed: OwedEvent;
}> {
  const keyHash = await ApiKeyRepository.hashKey(args.data.key);
  const database = await getDb();
  const echoes = holdEchoes(new EventRepository(sql));
  const out = await database.transaction(async (tx) => {
    const apiKey = await new ApiKeyRepository(tx, echoes.repo).create(
      args.data,
      args.actingUserId,
      keyHash
    );
    const owed = await (NEG_SKIP as unknown as typeof oweEvent)(tx, {
      subjectType: "apiKey",
      action: "create",
      subjectId: apiKey.id,
      userId: args.actingUserId,
      workspaceId: args.workspaceId ?? null,
      data: {},
      delivery: "full",
    });
    return { apiKey, owed };
  });
  await echoes.flush();
  return out;
}

export async function mintPersonKey(
  input: MintPersonKeyInput
): Promise<MintedPersonKey> {
  const keyPrefix = input.hubId
    ? process.env.NODE_ENV === "production"
      ? "synap_hub_live_"
      : "synap_hub_test_"
    : "synap_user_";
  const key = generateApiKey(keyPrefix);
  const expiresAt = resolveKeyExpiry(input.expiresInDays);

  const { apiKey, owed } = await createKeyOwingFact({
    data: {
      keyName: input.keyName,
      keyPrefix,
      key,
      hubId: input.hubId,
      scope: input.scope,
      expiresAt: expiresAt ?? undefined,
      userId: input.personUserId,
      keyType: input.hubId ? "hub_inbound" : "user_pat",
      ...(input.note ? { description: input.note } : {}),
    },
    actingUserId: input.personUserId,
    workspaceId: input.workspaceId,
  });

  await attachGrantOrRevoke({
    apiKeyId: apiKey.id,
    principalUserId: input.personUserId,
    onBehalfOf: input.personUserId,
    grant: input.grant,
    expiresAt,
    createdBy: input.personUserId,
  });

  // The audit row IS the fact's one events row (same type, the owed id).
  await auditLog({
    subjectType: "apiKey",
    action: "create",
    phase: "completed",
    subjectId: apiKey.id,
    userId: input.personUserId,
    workspaceId: input.workspaceId,
    data: { keyName: input.keyName, keyPrefix, ...(input.auditData ?? {}) },
    id: owed.id,
    timestamp: owed.at,
  });
  await dispatchOwed(owed);

  return { id: apiKey.id, key, keyPrefix, expiresAt };
}
