/**
 * THE ONE DOOR of the blocked fact (decision ff90e1a7): every refusal that
 * stops a session is one row of `session_blocks` (0572) and one owed fact,
 * `focus_session.blocked`, in the producer's transaction; when the fix lands
 * the row is lifted and owes `focus_session.block_lifted` the same way. Nothing
 * else writes the table or owes either fact
 * (`__tripwires__/blocked-fact-one-door.tripwire.test.ts`).
 *
 * The caller dispatches what it gets back, after its commit (`dispatchOwed`).
 * A block open already owes nothing new: the partial unique index on the open
 * rows is the dedupe.
 */

import { createHash } from "node:crypto";
import {
  and,
  db,
  desc,
  drizzleSql,
  eq,
  focusSessions,
  inArray,
  isNull,
} from "@synap/database";
import { sessionBlocks } from "@synap/database/schema";
import { oweEvent, type OwedEvent } from "@synap/events";
import type {
  BlockedWhat,
  BlockLiftCause,
  BlockLifter,
  SessionBlock,
} from "@synap-core/types/blocked";
import type { CannotRunCode } from "@synap-core/types/vocabulary";

import { redactSecrets } from "../../utils/redact-secrets.js";
import {
  FOCUS_SESSION_BLOCK_LIFT_ACTION,
  FOCUS_SESSION_BLOCKED_ACTION,
  FOCUS_SESSION_SUBJECT_TYPE,
} from "./lifecycle-events.js";

/** The transaction a block is written and its fact owed in. */
export type BlockTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The most open blocks one read answers (newest first). */
export const OPEN_BLOCKS_READ_MAX = 1000;

function blockKeyOf(block: SessionBlock, agentUserId: string | null): string {
  const why =
    "code" in block.why
      ? block.why.code
      : createHash("sha1").update(block.why.reason).digest("hex");
  const ref = block.fix?.ref ? `:${block.fix.ref}` : "";
  return `${block.what}:${why}:${agentUserId ?? "-"}${ref}`;
}

/**
 * Open a block on a session and owe its fact. Returns null when nothing was
 * opened: the same block is open already, or there is no such session.
 * `onePerWhat`: the session holds one open block of this `what`, whatever its
 * words (they may differ from one reading to the next).
 */
export async function oweSessionBlocked(
  tx: BlockTx,
  p: {
    sessionId: string;
    block: SessionBlock;
    agentUserId: string | null;
    onePerWhat?: boolean;
    at?: Date;
  }
): Promise<OwedEvent | null> {
  const [session] = await tx
    .select({
      userId: focusSessions.userId,
      workspaceId: focusSessions.workspaceId,
    })
    .from(focusSessions)
    .where(eq(focusSessions.id, p.sessionId))
    .limit(1);
  if (!session) return null;
  const at = p.at ?? new Date();
  // Words of a run or a service: redacted before they are stored or owed.
  const why =
    "code" in p.block.why
      ? p.block.why
      : { reason: redactSecrets(p.block.why.reason) };
  const [row] = await tx
    .insert(sessionBlocks)
    .values({
      sessionId: p.sessionId,
      blockKey: p.onePerWhat
        ? p.block.what
        : blockKeyOf(p.block, p.agentUserId),
      what: p.block.what,
      why,
      fix: p.block.fix,
      liftedBy: p.block.liftedBy,
      agentUserId: p.agentUserId,
      openedAt: at,
    })
    .onConflictDoNothing({
      target: [sessionBlocks.sessionId, sessionBlocks.blockKey],
      where: drizzleSql`lifted_at IS NULL`,
    })
    .returning({ id: sessionBlocks.id });
  if (!row) return null;
  const owed = await oweEvent(tx, {
    subjectType: FOCUS_SESSION_SUBJECT_TYPE,
    action: FOCUS_SESSION_BLOCKED_ACTION,
    subjectId: p.sessionId,
    userId: session.userId,
    workspaceId: session.workspaceId ?? null,
    sessionId: p.sessionId,
    agentUserId: p.agentUserId,
    source: "api",
    at,
    data: {
      sessionId: p.sessionId,
      blockId: row.id,
      what: p.block.what,
      why,
      fix: p.block.fix,
      liftedBy: p.block.liftedBy,
      agentUserId: p.agentUserId,
      openedAt: at.toISOString(),
    },
    delivery: "full",
  });
  await tx
    .update(sessionBlocks)
    .set({ openedFactId: owed.id })
    .where(eq(sessionBlocks.id, row.id));
  return owed;
}

/**
 * Lift the open blocks that match, and owe one fact each.
 *
 * With a `sessionId`, an empty `match` lifts every open block of the session.
 * Without one (a door's fix reaches every session blocked on it), `match` must
 * name codes, whats or fix refs; `ownerId` narrows it to one person's
 * sessions, which a person's own grant must (it fixes nothing for anyone else).
 */
export async function liftSessionBlocks(
  tx: BlockTx,
  p: {
    sessionId?: string;
    ownerId?: string;
    match: { codes?: CannotRunCode[]; what?: BlockedWhat[]; refs?: string[] };
    cause: BlockLiftCause;
    at?: Date;
  }
): Promise<OwedEvent[]> {
  const { codes, what, refs } = p.match;
  if (codes?.length === 0 || what?.length === 0 || refs?.length === 0)
    return [];
  if (!p.sessionId && !codes && !what && !refs) {
    throw new Error("liftSessionBlocks: no session and no match");
  }
  const at = p.at ?? new Date();
  const lifted = await tx
    .update(sessionBlocks)
    .set({ liftedAt: at, liftedCause: p.cause })
    .where(
      and(
        isNull(sessionBlocks.liftedAt),
        p.sessionId ? eq(sessionBlocks.sessionId, p.sessionId) : undefined,
        p.ownerId
          ? inArray(
              sessionBlocks.sessionId,
              tx
                .select({ id: focusSessions.id })
                .from(focusSessions)
                .where(eq(focusSessions.userId, p.ownerId))
            )
          : undefined,
        codes
          ? inArray(drizzleSql<string>`${sessionBlocks.why} ->> 'code'`, codes)
          : undefined,
        what ? inArray(sessionBlocks.what, what) : undefined,
        refs
          ? inArray(drizzleSql<string>`${sessionBlocks.fix} ->> 'ref'`, refs)
          : undefined
      )
    )
    .returning({
      id: sessionBlocks.id,
      sessionId: sessionBlocks.sessionId,
      agentUserId: sessionBlocks.agentUserId,
    });
  if (lifted.length === 0) return [];
  const sessions = new Map(
    (
      await tx
        .select({
          id: focusSessions.id,
          userId: focusSessions.userId,
          workspaceId: focusSessions.workspaceId,
        })
        .from(focusSessions)
        .where(
          inArray(focusSessions.id, [
            ...new Set(lifted.map((r) => r.sessionId)),
          ])
        )
    ).map((s) => [s.id, s] as const)
  );
  const owed: OwedEvent[] = [];
  for (const row of lifted) {
    const session = sessions.get(row.sessionId);
    if (!session) continue;
    const fact = await oweEvent(tx, {
      subjectType: FOCUS_SESSION_SUBJECT_TYPE,
      action: FOCUS_SESSION_BLOCK_LIFT_ACTION,
      subjectId: row.sessionId,
      userId: session.userId,
      workspaceId: session.workspaceId ?? null,
      sessionId: row.sessionId,
      agentUserId: row.agentUserId,
      source: "api",
      at,
      data: {
        sessionId: row.sessionId,
        blockId: row.id,
        cause: p.cause,
        liftedAt: at.toISOString(),
      },
      delivery: "full",
    });
    await tx
      .update(sessionBlocks)
      .set({ liftedFactId: fact.id })
      .where(eq(sessionBlocks.id, row.id));
    owed.push(fact);
  }
  return owed;
}

/** A block that still holds. */
export interface OpenSessionBlock extends SessionBlock {
  id: string;
  sessionId: string;
  agentUserId: string | null;
  openedAt: Date;
}

/**
 * The open blocks of these sessions, newest first, at most
 * {@link OPEN_BLOCKS_READ_MAX}. No access floor of its own: the caller passes
 * sessions its reader may already read.
 */
export async function readOpenBlocks(
  sessionIds: readonly string[],
  database: typeof db = db
): Promise<OpenSessionBlock[]> {
  if (sessionIds.length === 0) return [];
  const rows = await database
    .select()
    .from(sessionBlocks)
    .where(
      and(
        inArray(sessionBlocks.sessionId, [...sessionIds]),
        isNull(sessionBlocks.liftedAt)
      )
    )
    .orderBy(desc(sessionBlocks.openedAt))
    .limit(OPEN_BLOCKS_READ_MAX);
  return rows.map(openBlockOf);
}

/**
 * The open blocks of these kinds on any session, oldest first, at most
 * {@link OPEN_BLOCKS_READ_MAX}: the sweep's read, never a person's.
 */
export async function readOpenBlocksOfWhats(
  what: readonly BlockedWhat[],
  database: typeof db = db
): Promise<OpenSessionBlock[]> {
  if (what.length === 0) return [];
  const rows = await database
    .select()
    .from(sessionBlocks)
    .where(
      and(
        inArray(sessionBlocks.what, [...what]),
        isNull(sessionBlocks.liftedAt)
      )
    )
    .orderBy(sessionBlocks.openedAt)
    .limit(OPEN_BLOCKS_READ_MAX);
  return rows.map(openBlockOf);
}

function openBlockOf(r: typeof sessionBlocks.$inferSelect): OpenSessionBlock {
  return {
    id: r.id,
    sessionId: r.sessionId,
    agentUserId: r.agentUserId,
    openedAt: r.openedAt,
    what: r.what as BlockedWhat,
    why: r.why as SessionBlock["why"],
    fix: r.fix as SessionBlock["fix"],
    liftedBy: r.liftedBy as BlockLifter,
  };
}
