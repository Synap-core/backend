/**
 * A RUN THAT NAMES NO GOAL AND THE GOALS THAT NAME ITS PLAYBOOK (founder,
 * 23 December 2026, decision b1bb3cbb, narrowing the one of 4 August: work is
 * never filed by itself):
 *   exactly one  the run is filed there, the person is told and can undo it;
 *   two or more  it is filed in none: the person is told and chooses;
 *   none         nothing, as before.
 * "One" and "several" are counted on what the PERSON can reach, never on what
 * the calling key was granted. Goals are named only when the key can see every
 * one of them; otherwise the caller learns that more than one fits, no more.
 * The one place that files work by itself. What counts as "names its playbook"
 * is `goalsNamingPlaybook`; no other clue ever files anything.
 *
 * Told where a person looks whoever started the run: a line in the session's
 * room and `goalFiling` in the reply of the start, both pointing to the
 * session's page: its Undo says first what it changes (`goal-filing-undo.ts`).
 */
import { createLogger } from "@synap-core/core";
import type { FocusSession, Playbook } from "@synap/database/schema";
import { getRequestGrant, runWithoutGrant } from "@synap/database";
import { requestIsAnAppGrant } from "../../access/session-counted-spaces.js";
import { openLink } from "../../utils/deep-links.js";
import type { GoalFilingUndoEffects } from "../tracks/goal-filing-undo.js";
import type { GoalNamingPlaybook } from "../tracks/goals-naming-playbook.js";

const logger = createLogger({ module: "run-goal-filing" });

/** Marks the receipts this file writes (`data.filedBecause`). */
const FILED_BECAUSE = "goal_names_playbook";

/** The goal of a run that named none. */
export type RunGoalChoice =
  | { status: "filed"; goal: GoalNamingPlaybook }
  | GoalsToChoose
  /** The one goal ended between the read and the start. */
  | { status: "closed"; goal: { trackId: string; name: string } }
  | { status: "unread" };

interface GoalsToChoose {
  status: "choose";
  /** Empty when the caller's key cannot see all of them (`unnamed`). */
  goals: GoalNamingPlaybook[];
  unnamed?: true;
}

/** What the start's reply says of it (`goalFiling`). */
export type RunGoalFiling =
  | {
      status: "filed";
      goal: GoalNamingPlaybook;
      /** The receipt its Undo reverts; `null` = it could not be recorded. */
      receiptId: string | null;
    }
  | Exclude<RunGoalChoice, { status: "filed" }>;

/**
 * The goals naming the playbook, counted for the person and named for the
 * caller. `null` = none, or one the caller's key cannot reach: it is neither
 * used nor hinted at (the person finds it on the session's page).
 */
async function goalsFor(input: {
  playbook: Pick<Playbook, "id" | "name">;
  userId: string;
  projectId: string | null;
  subjectId: string | null;
}): Promise<{ one: GoalNamingPlaybook } | GoalsToChoose | null> {
  const { goalsNamingPlaybook } =
    await import("../tracks/goals-naming-playbook.js");
  const theirs = await runWithoutGrant(() => goalsNamingPlaybook(input));
  if (theirs.length === 0) return null;
  const seen = getRequestGrant() ? await goalsNamingPlaybook(input) : theirs;
  const named = theirs.filter((g) => seen.some((s) => s.trackId === g.trackId));
  if (theirs.length === 1) return named[0] ? { one: named[0] } : null;
  return named.length === theirs.length
    ? { status: "choose", goals: theirs }
    : { status: "choose", goals: [], unnamed: true };
}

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
    const goals = await goalsFor(input);
    return goals && "one" in goals
      ? { status: "filed", goal: goals.one }
      : goals;
  } catch (err) {
    logger.warn(
      { err, playbookId: input.playbook.id },
      "the goals naming this playbook were NOT read: the run is filed in none"
    );
    return { status: "unread" };
  }
}

/** Why the one goal refused the run after all: it ended meanwhile, or unknown. */
export async function goalRefusedRun(
  goal: GoalNamingPlaybook,
  userId: string
): Promise<RunGoalChoice> {
  try {
    const [{ getTrack }, { isTrackClosed }] = await Promise.all([
      import("../tracks/tracks-service.js"),
      import("@synap-core/types/units"),
    ]);
    const now = await getTrack(goal.trackId, { userId });
    if (now && isTrackClosed(now))
      return {
        status: "closed",
        goal: { trackId: now.id, name: now.name },
      };
  } catch (err) {
    logger.warn({ err, trackId: goal.trackId }, "the goal was not re-read");
  }
  return { status: "unread" };
}

const quoted = (names: readonly string[]) =>
  names.map((n) => `"${n}"`).join(", ");

/** The sentence a person reads. Pure: every word is here. */
export function runGoalFilingLine(
  filing: RunGoalFiling | null | undefined,
  sessionId: string
): string {
  if (!filing) return "";
  switch (filing.status) {
    case "filed":
      return (
        ` Filed into the goal "${filing.goal.name}" (${filing.goal.projectName}): one of its checks names this playbook.` +
        (filing.receiptId ? ` Undo is on its page: ${openLink(sessionId)}` : "")
      );
    case "choose":
      if (filing.unnamed)
        return " More than one goal has a check that names this playbook, so it is filed in none: the person chooses on its page.";
      return ` ${filing.goals.length} goals have a check that names this playbook: ${quoted(filing.goals.map((g) => g.name))}. It is filed in none of them: choose one on its page.`;
    case "closed":
      return ` The goal "${filing.goal.name}" ended while this was starting, so it is filed in none.`;
    // Nothing to tell: the run is as it always was. The read's failure is
    // logged and in `goalFiling`, and the session's page asks again.
    case "unread":
      return "";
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
  const line = runGoalFilingLine(filing, session.id).trim();
  if (line) {
    try {
      const { postSessionNotice } =
        await import("../agent-dispatch/binding-call.js");
      await postSessionNotice(
        session.id,
        line,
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
    const [
      { createAutoApprovedProposal },
      { stampSessionUpdate, recordFilingLink },
    ] = await Promise.all([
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
      // The session update door's own type: applied already, undone by its plan.
      proposalType: "update",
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
    // The run was born pointing at the goal's project (`instantiateSession`):
    // that edge is the filing's too, unless the person named the project.
    if (projectIdBefore !== goal.projectId) {
      const { and, db, eq, links, liveLinkWhere } =
        await import("@synap/database");
      const [edge] = await db
        .select({ id: links.id })
        .from(links)
        .where(
          and(
            eq(links.fromType, "session"),
            eq(links.fromId, session.id),
            eq(links.toType, "project"),
            eq(links.toId, goal.projectId),
            eq(links.linkType, "targets"),
            liveLinkWhere()
          )
        )
        .limit(1);
      if (edge) await recordFilingLink(proposal.id, edge.id);
    }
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
      /** What that Undo would change, read now. Present with `receiptId`. */
      undo?: GoalFilingUndoEffects;
    }
  | GoalsToChoose;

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
    if (!receipt)
      return {
        status: "filed",
        goal: { trackId: goal.id, name: goal.name },
        receiptId: null,
      };
    const { readGoalFilingUndoEffects } =
      await import("../tracks/goal-filing-undo.js");
    return {
      status: "filed",
      goal: { trackId: goal.id, name: goal.name },
      receiptId: receipt.id,
      undo: await readGoalFilingUndoEffects({ goal, session }),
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
  const goals = await goalsFor({
    playbook,
    userId: input.userId,
    projectId: session.projectId,
    subjectId: session.subjectEntityId,
  });
  if (!goals) return { status: "none" };
  return "one" in goals ? { status: "choose", goals: [goals.one] } : goals;
}
