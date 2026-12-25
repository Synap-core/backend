/**
 * A goal's next step, for the MCP replies that start or read a goal or a
 * session in it. The words are `services/tracks/goal-next-steps.ts`; a check's
 * playbooks come through the door the goal page reads
 * (`tracks.criterionPlaybooks`), as this caller.
 */
import { getRequestGrant } from "@synap/database";
import { createLogger } from "@synap-core/core";
import {
  READS,
  grantBoundsDoor,
  isFencedGrant,
} from "../../access/grant-door-fence.js";
import {
  goalNextLine,
  readGoalNextSteps,
  type GoalNextSteps,
  type GoalOfSteps,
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
  // A fenced key that does not read playbooks is named none.
  const grant = getRequestGrant();
  const reads =
    !isFencedGrant(grant) || grantBoundsDoor(READS("playbook"), grant!);
  let door: Promise<{
    criterionPlaybooks: (input: {
      id: string;
      criterionKey: string;
    }) => Promise<{
      playbooks: Awaited<
        ReturnType<NonNullable<GoalStepsReader["playbooksOf"]>>
      >;
    }>;
  }> | null = null;
  const open = async () => {
    const { tracksRouter } = await import("../tracks.js");
    return tracksRouter.createCaller(
      await createHubProtocolCallerContext(
        ctx.userId,
        ctx.apiKeyScopes,
        null,
        null,
        null,
        ctx.agentUserId ?? null,
        ctx.keyType,
        ctx.keyWorkspaceId
      )
    );
  };
  return {
    userId: ctx.userId,
    agentUserId: ctx.agentUserId ?? null,
    playbooksOf: reads
      ? async (goalId, criterionKey) =>
          (
            await (
              await (door ??= open())
            ).criterionPlaybooks({
              id: goalId,
              criterionKey,
            })
          ).playbooks
      : null,
  };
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
  session: { id: string; trackId?: string | null; ended?: boolean }
): Promise<GoalNextSteps | undefined> {
  if (!session.trackId) return undefined;
  try {
    const actor = { userId: ctx.userId, agentUserId: ctx.agentUserId ?? null };
    const goal = await getTrack(session.trackId, actor);
    if (!goal) return undefined;
    return await readGoalNextSteps(
      await loadTrackView(goal, actor),
      readerOf(ctx),
      { nextOnly: true, ...(session.ended ? {} : { ownSessionId: session.id }) }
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
 * The work loop of a session in a goal: the goal's next move first, unless
 * this session follows a playbook, which is that move.
 */
export async function workLoopWithGoal(
  ctx: Caller,
  session: {
    id: string;
    trackId?: string | null;
    playbookId?: string | null;
    subjectEntityId?: string | null;
  },
  loop: readonly string[]
): Promise<readonly string[]> {
  if (!session.trackId) return loop;
  if (session.playbookId) {
    return [
      `This session moves its goal${session.subjectEntityId ? " for ONE record: each other record takes its own session, started the same way, without waiting for this one" : ""}. \`complete_session\` names the goal's next step.`,
      ...loop,
    ];
  }
  const steps = await sessionGoalSteps(ctx, session);
  return steps ? [goalNextLine(steps), ...loop] : loop;
}
