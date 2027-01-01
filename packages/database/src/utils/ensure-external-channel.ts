/**
 * ensureExternalChannel — jobs-reachable find-or-create of the canonical EXTERNAL
 * channel for (provider, externalId). Mirrors the race-safe upsert in the api-side
 * `resolveOrCreateExternalChannel` (services/connectors/inbound-recorder.ts) but
 * lives in `@synap/database` so jobs-side producers (mail-feed / event workers)
 * can create the Synap channel they post into. Both paths target the SAME partial
 * unique index on (externalSource, externalId), so they converge on one row.
 *
 * ORIGIN EDGE: this door does NOT write the `producer --produced--> channel`
 * origin edge, because the `createLinks` ONE door lives in @synap/api and this
 * module lives in @synap/database (importing upward would be circular). It
 * returns `created`, and the api-side CALLERS stamp the edge via
 * `recordChannelOrigin` (api/src/services/channels/channel-origin.ts) on a fresh
 * create. The api-side inbound path (`resolveOrCreateExternalChannel`) writes it
 * inline instead.
 *
 * Unlike the inbound path this does NOT cache per-message metadata — it is for
 * feed/system channels created by a worker, where an optional `branchPurpose`
 * (e.g. 'team') documents the firewall role.
 *
 * OWNER: a conversation is its owner's. This door finds only `userId`'s own;
 * when the provider's key is already held by another account's row, it throws
 * `ExternalChannelHeldError` and writes nothing.
 */

import { getDb } from "../client-pg.js";
import { channels, ChannelType, ChannelScope } from "../schema/channels.js";
import { and, asc, eq } from "drizzle-orm";
import { setChannelBranchPurpose } from "./set-channel-branch-purpose.js";
import type { MirrorChannelRef } from "./mirror-to-external.js";

/** The message a person reads when a door needs the account's own row. */
export const EXTERNAL_CHANNEL_HELD_MESSAGE =
  "This channel can't be used for your account yet.";

/**
 * The outside channel as the mirror reads it when the account keeps no row:
 * `mirrorMessageToBoundExternal({ channel: outsideChannelRef(args), … })`
 * sends through the same firewall and stores nothing on the pod.
 */
export function outsideChannelRef(
  args: Pick<
    EnsureExternalChannelArgs,
    "provider" | "externalId" | "workspaceId" | "branchPurpose"
  >
): MirrorChannelRef {
  return {
    channelType: ChannelType.EXTERNAL,
    externalSource: args.provider,
    externalId: args.externalId,
    branchPurpose: args.branchPurpose ?? null,
    contextObjectId: null,
    workspaceId: args.workspaceId ?? null,
  };
}

/**
 * The account's own row for an outside channel (found or made), or null when
 * another account's row holds the provider's key: a feed then posts with
 * `outsideChannelRef` and keeps nothing.
 */
export async function ownExternalChannel(
  args: EnsureExternalChannelArgs
): Promise<{ channelId: string; created: boolean } | null> {
  try {
    return await ensureExternalChannel(args);
  } catch (err) {
    if (err instanceof ExternalChannelHeldError) return null;
    throw err;
  }
}

/** The provider's key is held by a row this account does not own. */
export class ExternalChannelHeldError extends Error {
  constructor() {
    super(EXTERNAL_CHANNEL_HELD_MESSAGE);
    this.name = "ExternalChannelHeldError";
  }
}

export interface EnsureExternalChannelArgs {
  provider: string;
  externalId: string;
  userId: string;
  workspaceId?: string | null;
  title?: string;
  /** Firewall role for the channel ('team' | 'client-comms' | null). */
  branchPurpose?: string | null;
  /** Subject binding at birth — the real-world thing this channel is about. */
  contextObjectType?: string | null;
  contextObjectId?: string | null;
  /** Optional metadata stored on CREATE only (provider account info, etc.). */
  metadata?: Record<string, unknown>;
}

export async function ensureExternalChannel(
  args: EnsureExternalChannelArgs
): Promise<{ channelId: string; created: boolean }> {
  const database = await getDb();

  const findExisting = async () =>
    database.query.channels.findFirst({
      where: and(
        eq(channels.channelType, ChannelType.EXTERNAL),
        eq(channels.externalSource, args.provider),
        eq(channels.externalId, args.externalId),
        eq(channels.userId, args.userId)
      ),
      columns: { id: true, branchPurpose: true, contextObjectId: true },
      // Deterministic oldest-wins so a duplicate external channel resolves to a
      // stable survivor run-to-run.
      orderBy: [asc(channels.createdAt)],
    });

  const existing = await findExisting();
  if (existing) {
    // Firewall alignment: if the caller designates a purpose (e.g. 'team' for a
    // feed channel) and the existing row has NONE, UPGRADE it — the mirror's
    // fail-closed allowlist only mirrors bot/AI to 'team', so a null-purpose row
    // would silently drop feed posts. NEVER override an existing non-null purpose
    // (that would let a 'client-comms' channel be reclassified as team).
    if (args.branchPurpose && existing.branchPurpose == null) {
      // Upgrade a NULL role only, via the one door (which also enforces
      // client-comms immutability — a no-op here since we gate on `== null`).
      await setChannelBranchPurpose({
        channelId: existing.id,
        branchPurpose: args.branchPurpose,
      });
    }
    // Subject binding: upgrade a NULL binding only — never repoint a channel that
    // is already linked to a subject (that would silently rebind under a caller).
    if (args.contextObjectId && existing.contextObjectId == null) {
      await database
        .update(channels)
        .set({
          contextObjectType: args.contextObjectType ?? "entity",
          contextObjectId: args.contextObjectId,
          updatedAt: new Date(),
        })
        .where(eq(channels.id, existing.id));
    }
    return { channelId: existing.id, created: false };
  }

  // Insert; on a unique conflict (a race, or the key held by another account)
  // nothing is written and the account's own row is read again. No conflict
  // target: the door works with whichever unique index the schema holds.
  const [inserted] = await database
    .insert(channels)
    .values({
      userId: args.userId,
      workspaceId: args.workspaceId ?? null,
      channelType: ChannelType.EXTERNAL,
      scope: args.workspaceId ? ChannelScope.WORKSPACE : ChannelScope.POD,
      title: args.title ?? `${args.provider} feed`,
      externalSource: args.provider,
      externalChannelId: args.externalId,
      externalId: args.externalId,
      branchPurpose: args.branchPurpose ?? null,
      contextObjectType: args.contextObjectId
        ? (args.contextObjectType ?? "entity")
        : null,
      contextObjectId: args.contextObjectId ?? null,
      metadata: args.metadata ?? undefined,
    })
    .onConflictDoNothing()
    .returning({ id: channels.id });

  if (inserted) return { channelId: inserted.id, created: true };

  const survivor = await findExisting();
  if (!survivor) throw new ExternalChannelHeldError();
  return { channelId: survivor.id, created: false };
}
