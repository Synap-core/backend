/**
 * The key row and its owed `apiKey.create` fact, for every door that makes a
 * key. A PRIMITIVE: it attaches no grant and decides nothing; each caller does,
 * and `__tripwires__/api-key-mint-sites.test.ts` holds them to it.
 */

import {
  ApiKeyRepository,
  EventRepository,
  getDb,
  holdEchoes,
  sql,
  type CreateApiKeyInput,
} from "@synap/database";
import { dispatchOwed, oweEvent, type OwedEvent } from "@synap/events";
import { auditLog } from "../utils/audit-log.js";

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
    const owed = await oweEvent(tx, {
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

/**
 * A key store for the mint doors that go through `createAndVerify*Key` (or call
 * `create` themselves): its `create` is `createKeyOwingFact`, so the key and its
 * `apiKey.create` fact commit together, and `deliver` then writes the log row
 * under the owed id (the fact's ONE `events` row, carrying the name, prefix and
 * type the other key doors carry, never the key or a hash) and delivers the
 * fact. Call `deliver` once the mint returned, even when the verification that
 * follows failed: the key exists, so the fact is true. Without it the sweeper
 * delivers what a crash left.
 */
export function owingKeyStore(workspaceId?: string | null): {
  store: Pick<ApiKeyRepository, "create">;
  /** `auditData`: what this door adds to the log row; never key material. */
  deliver: (
    actingUserId: string,
    auditData?: Record<string, unknown>
  ) => Promise<void>;
} {
  let minted: {
    owed: OwedEvent;
    row: { id: string } & Record<string, unknown>;
  } | null = null;
  return {
    store: {
      create: async (data: CreateApiKeyInput, actingUserId: string) => {
        const made = await createKeyOwingFact({
          data,
          actingUserId,
          workspaceId: workspaceId ?? data.workspaceId ?? null,
        });
        minted = { owed: made.owed, row: made.apiKey };
        return made.apiKey;
      },
    },
    deliver: async (
      actingUserId: string,
      auditData: Record<string, unknown> = {}
    ) => {
      if (!minted) return;
      const { owed, row } = minted;
      minted = null;
      await auditLog({
        subjectType: "apiKey",
        action: "create",
        phase: "completed",
        subjectId: row.id,
        userId: actingUserId,
        workspaceId: workspaceId ?? (row.workspaceId as string | null) ?? null,
        data: {
          keyName: row.keyName,
          keyPrefix: row.keyPrefix,
          keyType: row.keyType,
          ...auditData,
        },
        id: owed.id,
        timestamp: owed.at,
      });
      await dispatchOwed(owed);
    },
  };
}
