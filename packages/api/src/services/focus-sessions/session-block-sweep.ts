/**
 * THE BLOCKS A CLOCK RAISES OR LIFTS (decision ff90e1a7), on the run reaper's
 * 5-minute tick.
 *
 * NEVER STARTED: a session nobody runs (THE rule, `listSessionsNobodyRuns`),
 * handed at least {@link NOBODY_RUNNING_AFTER_MS} ago, with no run of a handed
 * agent since that hand. A run that started and died is not this block. It
 * lifts when a run starts (at once in `session-runners.ts`, else here), when
 * the session is handed elsewhere, or when it ends.
 *
 * AI UNAVAILABLE is raised where the run is held (`run-turn-end.ts`); it holds
 * exactly while the session is held on AI (`sessionHeldOnAiWhere`): the hold
 * resumes when AI is back or on its retry date, and the block lifts here.
 *
 * Every raise and lift goes through the one door, so a second tick over the
 * same facts changes nothing.
 */
import {
  and,
  db,
  drizzleSql,
  eq,
  focusSessionColumnSql,
  focusSessions,
  sessionHandedAgentsSql,
  sessionHandedAtSql,
  sessionHandedToAgentSql,
  sessionHeldOnAiWhere,
  runnerIsRunSql,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import { dispatchOwed, type OwedEvent } from "@synap/events";
import { handOffFix, type BlockLiftCause } from "@synap-core/types/blocked";
import { isTerminalSessionStatus } from "@synap-core/types/focus-sessions";

import {
  NOBODY_RUNNING_AFTER_MS,
  listSessionsNobodyRuns,
} from "../agent-dispatch/nobody-running.js";
import { lastAgentLinesOfSessions } from "../signals/open-question-sessions.js";
import {
  liftSessionBlocks,
  openSessionBlock,
  readOpenBlocksOfWhats,
  type OpenSessionBlock,
} from "./session-blocks.js";

const logger = createLogger({ module: "session-block-sweep" });

/** The most people whose handed sessions one tick reads. */
const OWNERS_MAX = 500;

/** A run of a handed agent on this session, seen at or after `since`. */
function ranSinceSql(since: ReturnType<typeof drizzleSql>) {
  return drizzleSql<boolean>`EXISTS (
    SELECT 1 FROM session_runners sr
    WHERE sr.session_id = ${focusSessionColumnSql(focusSessions.id)}
      AND ${sessionHandedToAgentSql(drizzleSql`sr.agent_user_id`)}
      AND ${runnerIsRunSql("sr")}
      AND greatest(sr.last_seen_at, sr.state_reported_at) >= ${since})`;
}

/** Why an open block stopped holding, or null while it holds. */
async function liftCauseOf(
  block: OpenSessionBlock
): Promise<BlockLiftCause | null> {
  const [session] = await db
    .select({
      status: focusSessions.status,
      handed: sessionHandedAgentsSql(),
      ran: ranSinceSql(
        drizzleSql`${block.openedAt.toISOString()}::timestamptz`
      ),
    })
    .from(focusSessions)
    .where(eq(focusSessions.id, block.sessionId))
    .limit(1);
  if (!session || isTerminalSessionStatus(session.status))
    return "session_ended";
  if (block.what === "ai_unavailable") {
    const [held] = await db
      .select({ id: focusSessions.id })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.id, block.sessionId),
          sessionHeldOnAiWhere(focusSessionColumnSql(focusSessions.id))
        )
      )
      .limit(1);
    return held ? null : "cleared_by_fact";
  }
  if (session.ran) return "run_started";
  return block.agentUserId && !session.handed?.includes(block.agentUserId)
    ? "handed_elsewhere"
    : null;
}

async function liftStaleBlocks(): Promise<number> {
  let lifted = 0;
  for (const block of await readOpenBlocksOfWhats([
    "never_started",
    "ai_unavailable",
  ])) {
    const cause = await liftCauseOf(block);
    if (!cause) continue;
    const owed = await db.transaction((tx) =>
      liftSessionBlocks(tx, {
        sessionId: block.sessionId,
        match: { what: [block.what] },
        cause,
      })
    );
    if (owed.length > 0) await dispatchOwed(owed);
    lifted += owed.length;
  }
  return lifted;
}

/** Open the never-started block on each of this person's sessions due one. */
async function raiseNeverStartedOf(userId: string, now: Date): Promise<number> {
  const { sessions } = await listSessionsNobodyRuns({ userId, now });
  const due: typeof sessions = [];
  for (const s of sessions) {
    const handedAt = sessionHandedAtSql(s.agentUserId);
    const [facts] = await db
      .select({ handedAt, ran: ranSinceSql(drizzleSql`${handedAt}`) })
      .from(focusSessions)
      .where(eq(focusSessions.id, s.id))
      .limit(1);
    if (!facts?.handedAt || facts.ran) continue;
    const waited = now.getTime() - new Date(facts.handedAt).getTime();
    if (waited >= NOBODY_RUNNING_AFTER_MS) due.push(s);
  }
  if (due.length === 0) return 0;
  const lines = await lastAgentLinesOfSessions(
    due.map((s) => s.id),
    db,
    now
  );
  const authors = [...lines.values()].flatMap((l) =>
    l.agentUserId ? [l.agentUserId] : []
  );
  let names = new Map<string, string>();
  if (authors.length > 0) {
    const { participantDisplayNames } =
      await import("../tracks/track-participant-store.js");
    names = await participantDisplayNames(authors);
  }
  const owed: OwedEvent[] = [];
  for (const s of due) {
    const line = lines.get(s.id);
    const from = line?.agentUserId ? names.get(line.agentUserId) : undefined;
    const fact = await db.transaction((tx) =>
      openSessionBlock(tx, {
        sessionId: s.id,
        agentUserId: s.agentUserId,
        onePerWhat: true,
        at: now,
        block: {
          what: "never_started",
          why: {
            reason: line
              ? `Last from ${from ?? "the agent"}: ${line.text}`
              : "No run has started since it was handed to the agent.",
          },
          fix: handOffFix(),
          liftedBy: "person",
        },
      })
    );
    if (fact) owed.push(fact);
  }
  if (owed.length > 0) await dispatchOwed(owed);
  return owed.length;
}

export async function sweepSessionBlocks(
  p: { now?: Date } = {}
): Promise<{ raised: number; lifted: number }> {
  const now = p.now ?? new Date();
  const lifted = await liftStaleBlocks();
  const owners = await db
    .selectDistinct({ userId: focusSessions.userId })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.status, "active"),
        drizzleSql`cardinality(${sessionHandedAgentsSql()}) > 0`
      )
    )
    .limit(OWNERS_MAX);
  let raised = 0;
  for (const { userId } of owners) {
    // One person's failed read never stops the others'.
    try {
      raised += await raiseNeverStartedOf(userId, now);
    } catch (err) {
      logger.warn({ err, userId }, "never-started sweep failed for a person");
    }
  }
  return { raised, lifted };
}
