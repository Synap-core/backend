/**
 * A goal's next step, for the MCP replies that start or read a goal or a
 * session in it. The words are `services/tracks/goal-next-steps.ts`; a check's
 * playbooks come through the door the goal page reads
 * (`tracks.criterionPlaybooks`), as this caller.
 */
import { TRPCError } from "@trpc/server";
import {
  and,
  drizzleSql,
  eq,
  focusSessions,
  getDb,
  getRequestGrant,
  isNotNull,
} from "@synap/database";
import { TIME_READ_CAPS } from "@synap-core/types/cell-bridge";
import { isTerminalLifecycleCategory } from "@synap-core/types/lifecycle";
import { createLogger } from "@synap-core/core";
import {
  READS,
  grantBoundsDoor,
  isFencedGrant,
} from "../../access/grant-door-fence.js";
import { mergeSessionMetadata } from "../../services/focus-sessions/session-metadata.js";
import {
  goalNextLine,
  readGoalNextSteps,
  type GoalNextSteps,
  type GoalOfSteps,
  type GoalRecords,
  type GoalStepsReader,
} from "../../services/tracks/goal-next-steps.js";
import {
  getTrack,
  loadTrackView,
} from "../../services/tracks/tracks-service.js";
import { createHubProtocolCallerContext } from "../hub-protocol/utils.js";
import type { McpToolContext } from "./handlers/shared.js";

const logger = createLogger({ module: "mcp-goal-steps" });

type Caller = Pick<
  McpToolContext,
  "userId" | "agentUserId" | "apiKeyScopes" | "keyType" | "keyWorkspaceId"
>;

function readerOf(ctx: Caller): GoalStepsReader {
  // A fenced key is told only of the subjects it reads.
  const grant = getRequestGrant();
  const reads = (subject: string) =>
    !isFencedGrant(grant) || grantBoundsDoor(READS(subject), grant!);
  let context: ReturnType<typeof createHubProtocolCallerContext> | null = null;
  const caller = () =>
    (context ??= createHubProtocolCallerContext(
      ctx.userId,
      ctx.apiKeyScopes,
      null,
      null,
      null,
      ctx.agentUserId ?? null,
      ctx.keyType,
      ctx.keyWorkspaceId
    ));
  // One playbook can move several checks: its records are read once.
  const records = new Map<string, Promise<GoalRecords>>();
  return {
    userId: ctx.userId,
    agentUserId: ctx.agentUserId ?? null,
    playbooksOf: reads("playbook")
      ? async (goalId, criterionKey) => {
          const { tracksRouter } = await import("../tracks.js");
          return tracksRouter
            .createCaller(await caller())
            .criterionPlaybooks({ id: goalId, criterionKey });
        }
      : null,
    recordsOf: reads("entity")
      ? (goalId, kind) => {
          const asked =
            records.get(kind) ??
            caller().then((c) => boardRecords(c, goalId, kind));
          records.set(kind, asked);
          return asked;
        }
      : null,
  };
}

/** Records listed per status; how many are open is counted whole. */
const RECORDS_PER_STATUS = 50;

/** The records of a kind or role in the goal's project, open ones first. */
async function boardRecords(
  context: Awaited<ReturnType<typeof createHubProtocolCallerContext>>,
  goalId: string,
  kind: string
): Promise<GoalRecords> {
  const { lifecycleRouter } = await import("../lifecycle.js");
  try {
    const board = await lifecycleRouter.createCaller(context).board({
      profileSlug: kind,
      trackId: goalId,
      firstN: RECORDS_PER_STATUS,
      // Finished columns are windowed, 30 days by default: a positioning
      // approved before that would read as none, and be written again.
      window: { days: TIME_READ_CAPS.dated.narrowedDays },
    });
    const of = (ended: boolean) =>
      board.columns
        .filter((c) => isTerminalLifecycleCategory(c.category) === ended)
        // Lost is not work: a dropped lead is never the next one.
        .filter((c) => c.category !== "lost")
        .flatMap((c) =>
          c.items.map((i) => ({
            id: i.id,
            title: i.name ?? "Untitled",
            ended: ended ? c.key : null,
          }))
        );
    return {
      open: board.columns
        .filter((c) => !isTerminalLifecycleCategory(c.category))
        .reduce((n, c) => n + c.count, 0),
      records: [...of(false), ...of(true)],
    };
  } catch (err) {
    // A kind with no lifecycle has no board: its records are not known here.
    if (err instanceof TRPCError && err.code === "PRECONDITION_FAILED")
      return { open: 0, records: [] };
    throw err;
  }
}

/** `{ nextSteps }` for a reply that carries the goal, or nothing. */
export async function goalStepsField(
  ctx: Caller,
  goal: GoalOfSteps
): Promise<{ nextSteps?: GoalNextSteps }> {
  const nextSteps = await readGoalNextSteps(goal, readerOf(ctx));
  return nextSteps ? { nextSteps } : {};
}

/**
 * The goal's next move, for a reply about a session in it. Never fails that
 * reply: a failed read is said (or, with no goal this caller sees, nothing).
 */
export async function sessionGoalSteps(
  ctx: Caller,
  session: {
    id: string;
    trackId?: string | null;
    playbookId?: string | null;
    ended?: boolean;
    starting?: boolean;
  }
): Promise<GoalNextSteps | undefined> {
  if (!session.trackId) return undefined;
  try {
    const actor = { userId: ctx.userId, agentUserId: ctx.agentUserId ?? null };
    const goal = await getTrack(session.trackId, actor);
    if (!goal) return undefined;
    return await readGoalNextSteps(
      await loadTrackView(goal, actor),
      readerOf(ctx),
      {
        nextOnly: true,
        starting: session.starting,
        // Its own session is "someone on it" only when it follows a playbook.
        ...(session.ended || session.playbookId
          ? {}
          : { ownSessionId: session.id }),
      }
    );
  } catch (err) {
    logger.warn(
      { err, goalId: session.trackId },
      "goal NOT read for its session"
    );
    return {
      next: `This goal's next step could not be read: synap_list_tracks with trackId ${session.trackId}.`,
    };
  }
}

/**
 * The work loop of a session in a goal: the goal's next move first. A session
 * that follows a playbook IS a move: it is told what comes after it, which it
 * may start while this one waits for a person.
 */
export async function workLoopWithGoal(
  ctx: Caller,
  session: { id: string; trackId?: string | null; playbookId?: string | null },
  loop: readonly string[]
): Promise<readonly string[]> {
  if (!session.trackId) return loop;
  const steps = await sessionGoalSteps(ctx, { ...session, starting: true });
  if (!steps) return loop;
  return [
    session.playbookId
      ? `Do this session's own work first. When it is done, or waits for a person, go on. ${goalNextLine(steps)}`
      : goalNextLine(steps),
    ...loop,
  ];
}

/** `metadata` key: the session's write reply named the goal's next record. */
const NEXT_RECORD_SAID_KEY = "goalNextRecordSaidAt";

/**
 * Said ONCE per session, on the first write filed in it: while an agent works
 * one record of a goal by a playbook, which record comes next, with its call.
 * The write is the one reply it surely reads: one that never updates nor ends
 * its session hears nothing at those doors (measured 25 Dec 2026).
 *
 * One small update per write that filed something. Atomic: of two writes at
 * once, one says it. Never fails the write it rides on.
 */
export async function nextRecordNote(
  ctx: Caller,
  sessionId: string
): Promise<string | undefined> {
  try {
    const db = await getDb();
    const [session] = await db
      .update(focusSessions)
      .set({
        metadata: mergeSessionMetadata({
          [NEXT_RECORD_SAID_KEY]: new Date().toISOString(),
        }),
      })
      .where(
        and(
          eq(focusSessions.id, sessionId),
          eq(focusSessions.userId, ctx.userId),
          isNotNull(focusSessions.trackId),
          isNotNull(focusSessions.playbookId),
          isNotNull(focusSessions.subjectEntityId),
          drizzleSql`NOT (coalesce(${focusSessions.metadata}, '{}'::jsonb) ? ${NEXT_RECORD_SAID_KEY})`
        )
      )
      .returning({
        id: focusSessions.id,
        trackId: focusSessions.trackId,
        playbookId: focusSessions.playbookId,
      });
    if (!session) return undefined;
    const steps = await sessionGoalSteps(ctx, { ...session, starting: true });
    const next = steps?.call?.arguments;
    // Only the next record of the SAME work: another step is not news here.
    return next?.subjectEntityId && next.templateId === session.playbookId
      ? `When this record is done, or waits for the person, go on with the next one. ${goalNextLine(steps!)}`
      : undefined;
  } catch (err) {
    logger.warn({ err, sessionId }, "the goal's next record was NOT read");
    return undefined;
  }
}
