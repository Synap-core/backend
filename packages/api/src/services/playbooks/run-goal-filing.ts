/**
 * A RUN THAT NAMES NO GOAL AND THE GOALS THAT NAME ITS PLAYBOOK (founder,
 * 23 December 2026, decision b1bb3cbb, narrowing the one of 4 August: work is
 * never filed by itself):
 *   exactly one  the run is filed there, the person is told and can undo it;
 *   two or more  it is filed in none: the person is told and chooses;
 *   none         nothing, as before.
 * The one place that files work by itself. What counts as "names its playbook"
 * is `goalsNamingPlaybook`; no other clue ever files anything.
 *
 * Told where a person looks whoever started the run: a line in the session's
 * room, with the receipt whose Undo takes the session out again
 * (`proposals.revert`), and `goalFiling` in the reply of the start.
 */
import { createLogger } from "@synap-core/core";
import type { FocusSession, Playbook } from "@synap/database/schema";
import { requestIsAnAppGrant } from "../../access/session-counted-spaces.js";
import { openLink } from "../../utils/deep-links.js";
import type { GoalNamingPlaybook } from "../tracks/goals-naming-playbook.js";

const logger = createLogger({ module: "run-goal-filing" });

/** Marks the receipts this file writes (`data.filedBecause`). */
const FILED_BECAUSE = "goal_names_playbook";

/** The goal of a run that named none. */
export type RunGoalChoice =
  | { status: "filed"; goal: GoalNamingPlaybook }
  | { status: "choose"; goals: GoalNamingPlaybook[] }
  | { status: "unread" };

/** What the start's reply says of it (`goalFiling`). */
export type RunGoalFiling =
  | {
      status: "filed";
      goal: GoalNamingPlaybook;
      /** The receipt its Undo reverts; `null` = it could not be recorded. */
      receiptId: string | null;
    }
  | { status: "choose"; goals: GoalNamingPlaybook[] }
  | { status: "unread" };

/** `null` = nothing to file and nothing to say. Never throws: a run starts anyway. */
export async function goalForRun(input: {
  playbook: Pick<Playbook, "id" | "name">;
  userId: string;
  projectId: string | null;
  subjectId: string | null;
}): Promise<RunGoalChoice | null> {
  // An app acts inside what it was granted: it never places a person's work.
  if (requestIsAnAppGrant()) return null;
  try {
    const { goalsNamingPlaybook } =
      await import("../tracks/goals-naming-playbook.js");
    const goals = await goalsNamingPlaybook(input);
    if (goals.length === 0) return null;
    return goals.length === 1
      ? { status: "filed", goal: goals[0]! }
      : { status: "choose", goals };
  } catch (err) {
    logger.warn(
      { err, playbookId: input.playbook.id },
      "the goals naming this playbook were NOT read: the run is filed in none"
    );
    return { status: "unread" };
  }
}

const quoted = (names: readonly string[]) =>
  names.map((n) => `"${n}"`).join(", ");

/** The sentence a person reads. Pure: every word is here. */
export function runGoalFilingLine(
  filing: RunGoalFiling | null | undefined
): string {
  if (!filing) return "";
  switch (filing.status) {
    case "filed":
      return (
        ` Filed into the goal "${filing.goal.name}" (${filing.goal.projectName}): one of its checks names this playbook.` +
        (filing.receiptId
          ? ` To take it out, open ${openLink(filing.receiptId)} and choose Undo.`
          : "")
      );
    case "choose":
      return ` ${filing.goals.length} goals have a check that names this playbook: ${quoted(filing.goals.map((g) => g.name))}. It is filed in none of them: choose one on the session.`;
    case "unread":
      return " Whether a goal names this playbook could not be read, so it is filed in none.";
  }
}

/**
 * After the session exists: the receipt of a filing, and the room's line.
 * Best effort, never throws: the run has started.
 */
export async function recordRunGoalFiling(input: {
  choice: RunGoalChoice;
  session: FocusSession;
  /** The project the run had before the goal placed it. */
  projectIdBefore: string | null;
  userId: string;
  agentUserId?: string | null;
}): Promise<RunGoalFiling> {
  const { choice, session } = input;
  const filing: RunGoalFiling =
    choice.status === "filed"
      ? { ...choice, receiptId: await recordReceipt(input, choice.goal) }
      : choice;
  if (filing.status !== "unread") {
    try {
      const { postSessionNotice } =
        await import("../agent-dispatch/binding-call.js");
      await postSessionNotice(
        session.id,
        runGoalFilingLine(filing).trim(),
        `run-goal-filing:${session.id}`
      );
    } catch (err) {
      logger.warn({ err, sessionId: session.id }, "goal line not posted");
    }
  }
  return filing;
}

async function recordReceipt(
  input: Parameters<typeof recordRunGoalFiling>[0],
  goal: GoalNamingPlaybook
): Promise<string | null> {
  const { session, projectIdBefore } = input;
  try {
    const [{ createAutoApprovedProposal }, { stampSessionUpdate }] =
      await Promise.all([
        import("../../utils/event-backed-proposal.js"),
        import("../proposals/stamp-materialized.js"),
      ]);
    const { proposal } = await createAutoApprovedProposal({
      userId: input.userId,
      ...(input.agentUserId ? { agentUserId: input.agentUserId } : {}),
      decidedByRule: true,
      workspaceId: session.workspaceId ?? null,
      targetType: "focus_session",
      targetId: session.id,
      proposalType: "focus_session.update",
      sessionId: session.id,
      projectId: goal.projectId,
      summary: `Filed into the goal "${goal.name}": one of its checks names this playbook`,
      data: {
        id: session.id,
        ...(session.title ? { sessionName: session.title } : {}),
        trackId: goal.trackId,
        trackName: goal.name,
        filedBecause: FILED_BECAUSE,
      },
    });
    if (!proposal) return null;
    const now = {
      projectId: session.projectId,
      trackId: session.trackId,
      trackStage: session.trackStage,
    };
    // Only where it is filed: the goal's checks it carries are read for that
    // goal alone (`fromGoal`), so they need no undo of their own.
    await stampSessionUpdate({
      proposalId: proposal.id,
      sessionId: session.id,
      before: {
        title: null,
        goal: null,
        progress: null,
        criteria: null,
        projectId: projectIdBefore,
        trackId: null,
        trackStage: null,
      },
      after: {
        title: null,
        goal: null,
        progress: null,
        criteria: null,
        ...now,
      },
    });
    return proposal.id;
  } catch (err) {
    logger.warn(
      { err, sessionId: session.id, trackId: goal.trackId },
      "run filed into a goal, but its receipt was not recorded"
    );
    return null;
  }
}

/** What the session's page draws of its goal. */
export type SessionGoalFiling =
  | { status: "none" }
  | {
      status: "filed";
      goal: { trackId: string; name: string };
      /** The receipt whose Undo takes it out, while the filing was the pod's. */
      receiptId: string | null;
    }
  | { status: "choose"; goals: GoalNamingPlaybook[] };

/**
 * The goal of the caller's OWN session: where it is filed, or the goals that
 * name its playbook while it is in none. A person who undid the pod's filing
 * is not asked again. THROWS on a failed read.
 */
export async function readSessionGoalFiling(input: {
  sessionId: string;
  userId: string;
}): Promise<SessionGoalFiling> {
  const { and, desc, eq, focusSessions, getDb, playbooks, proposals } =
    await import("@synap/database");
  const { ProposalStatus } = await import("@synap/database/schema");
  const db = await getDb();
  const [session] = await db
    .select()
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.id, input.sessionId),
        eq(focusSessions.userId, input.userId)
      )
    )
    .limit(1);
  if (!session) return { status: "none" };
  const receipts = (
    await db
      .select({
        id: proposals.id,
        status: proposals.status,
        data: proposals.data,
      })
      .from(proposals)
      .where(
        and(
          eq(proposals.targetType, "focus_session"),
          eq(proposals.targetId, session.id)
        )
      )
      .orderBy(desc(proposals.createdAt))
  ).flatMap((p) => {
    const data = p.data as { filedBecause?: unknown; trackId?: unknown } | null;
    return data?.filedBecause === FILED_BECAUSE
      ? [{ id: p.id, status: p.status, trackId: data.trackId }]
      : [];
  });

  if (session.trackId) {
    const { getTrack } = await import("../tracks/tracks-service.js");
    const goal = await getTrack(session.trackId, { userId: input.userId });
    if (!goal) return { status: "none" };
    const receipt = receipts.find(
      (r) => r.trackId === goal.id && r.status === ProposalStatus.AUTO_APPROVED
    );
    return {
      status: "filed",
      goal: { trackId: goal.id, name: goal.name },
      receiptId: receipt?.id ?? null,
    };
  }

  const { OPEN_SESSION_STATUSES } =
    await import("../focus-sessions/session-statuses.js");
  if (
    receipts.length > 0 ||
    !session.playbookId ||
    !(OPEN_SESSION_STATUSES as readonly string[]).includes(session.status)
  )
    return { status: "none" };
  const [playbook] = await db
    .select({ id: playbooks.id, name: playbooks.name })
    .from(playbooks)
    .where(eq(playbooks.id, session.playbookId))
    .limit(1);
  if (!playbook) return { status: "none" };
  const { goalsNamingPlaybook } =
    await import("../tracks/goals-naming-playbook.js");
  const goals = await goalsNamingPlaybook({
    playbook,
    userId: input.userId,
    projectId: session.projectId,
    subjectId: session.subjectEntityId,
  });
  return goals.length > 0 ? { status: "choose", goals } : { status: "none" };
}
