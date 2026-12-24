/**
 * TAKING A SESSION BACK OUT OF THE GOAL it was filed in: what the Undo of that
 * filing carries besides the session's own row, and what it changes in the
 * goal. The Undo itself is the one engine (`revertProposalCreations`).
 *
 * WITH IT GO the sub-sessions born in the goal because their parent was there
 * (any depth, ended ones too, still where the parent is), and each one's edge
 * to the project the filing gave it. A sub-session that existed before the
 * filing is the filing's only when its receipt names it.
 *
 * THE GOAL'S CHECKS are derived from the sessions filed in it: a pass nobody
 * accepted leaves with its run and the check opens again; one the judge
 * accepted stays met, without the run that showed it.
 *
 * A SESSION CHANGED SINCE (its goal, stage or project, or anything else the
 * receipt wrote on it) stays where it is, as the engine keeps any row edited
 * since. Then everything the filing brought stays with it.
 *
 * A goal that has ended keeps what was filed in it: the Undo is refused.
 */
import { isDeepStrictEqual } from "node:util";
import { TRPCError } from "@trpc/server";
import {
  and,
  db,
  eq,
  focusSessions,
  gte,
  inArray,
  links,
  liveLinkWhere,
  projectTracks,
} from "@synap/database";
import type { FocusSession, ProjectTrack } from "@synap/database/schema";
import { deriveGoalCriteria, isTrackClosed } from "@synap-core/types/units";
import { resolveTrackStatusLabel } from "@synap-core/types/vocabulary";
import { findFollowingSubSessions } from "../focus-sessions/session-tree-filing.js";
import type { CreationsRevertPlan } from "../proposals/revert-creations.js";
import {
  readSessionUndoSnapshot,
  type RowPatchRecord,
} from "../proposals/stamp-materialized.js";
import {
  loadGoalRuns,
  readAskedCriteria,
  readGoalCriteria,
} from "./goal-content.js";
import { loadGoalJudge } from "./track-participant-store.js";

/** What an Undo changes in the goal, for the person to read before it. */
export interface GoalFilingUndoEffects {
  /** The goal has ended: the Undo is refused. */
  goalEnded: boolean;
  /** Checks that open again: their pass was this run's, and nobody accepted it. */
  reopens: string[];
  /** Checks that stay met because the judge accepted them, without their run. */
  staysMet: string[];
  /** Sub-sessions that leave with it. */
  subSessions: number;
}

type Placed = Pick<
  FocusSession,
  "id" | "userId" | "workspaceId" | "projectId" | "trackId" | "trackStage"
>;

const placedColumns = {
  id: focusSessions.id,
  userId: focusSessions.userId,
  workspaceId: focusSessions.workspaceId,
  projectId: focusSessions.projectId,
  trackId: focusSessions.trackId,
  trackStage: focusSessions.trackStage,
};

/** The sub-sessions born where `root` is because it was there. */
async function inheritedFrom(root: Placed, since: Date | null) {
  const ids = await findFollowingSubSessions(root, db, { includeEnded: true });
  if (ids.length === 0) return [];
  return db
    .select(placedColumns)
    .from(focusSessions)
    .where(
      and(
        inArray(focusSessions.id, ids),
        since ? gte(focusSessions.createdAt, since) : undefined
      )
    );
}

/** Does the session still hold everything the filing's receipt wrote on it? */
async function stillAsFiled(filing: RowPatchRecord): Promise<boolean> {
  const now = (await readSessionUndoSnapshot(db, filing.id)) as Record<
    string,
    unknown
  > | null;
  return (
    now !== null &&
    Object.entries(filing.after).every(([column, wrote]) =>
      isDeepStrictEqual(now[column] ?? null, wrote ?? null)
    )
  );
}

/**
 * A receipt holds only the columns its write CHANGED. Where the session was
 * filed says the rest, so a later move of any of them is seen: its project is
 * the goal's, and a run was born with no stage unless the receipt names one.
 */
async function withPlaceFiledIn(
  filing: RowPatchRecord,
  bornThere: boolean
): Promise<RowPatchRecord> {
  const known: Record<string, unknown> = bornThere ? { trackStage: null } : {};
  const [goal] = await db
    .select({ projectId: projectTracks.projectId })
    .from(projectTracks)
    .where(eq(projectTracks.id, filing.after.trackId as string));
  if (goal) known.projectId = goal.projectId;
  return {
    ...filing,
    before: { ...known, ...filing.before },
    after: { ...known, ...filing.after },
  };
}

/**
 * The plan of an Undo, with what each goal filing in it carries. Any other
 * plan comes back as it is. THROWS when the goal has ended.
 */
export async function withGoalFilingUndo(
  plan: CreationsRevertPlan,
  /** When the filing was recorded; `null` = the session was born in the goal. */
  filedAt: Date | null
): Promise<CreationsRevertPlan> {
  const filings = (plan.rowPatches ?? []).filter(
    (p) => p.kind === "focus_session" && typeof p.after.trackId === "string"
  );
  // The session filed is stamped first, then the ones its filing carried.
  const [recorded] = filings;
  if (!recorded) return plan;
  const root = await withPlaceFiledIn(recorded, filedAt === null);
  if (!(await stillAsFiled(root)))
    return { ...plan, rowPatches: [root], linkIds: [] };
  filings[0] = root;
  const rowPatches = (plan.rowPatches ?? []).map((p) =>
    p === recorded ? root : p
  );
  const linkIds = [...(plan.linkIds ?? [])];
  for (const filing of filings) {
    const trackId = filing.after.trackId as string;
    const [[goal], [session]] = await Promise.all([
      db
        .select({ name: projectTracks.name, status: projectTracks.status })
        .from(projectTracks)
        .where(eq(projectTracks.id, trackId)),
      db
        .select(placedColumns)
        .from(focusSessions)
        .where(eq(focusSessions.id, filing.id)),
    ]);
    if (!session || !(await stillAsFiled(filing))) continue;
    if (goal && isTrackClosed(goal)) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: `The goal "${goal.name}" is ${resolveTrackStatusLabel(goal.status).toLowerCase()}: what was filed in it stays there. Nothing was undone.`,
      });
    }
    const children = (await inheritedFrom(session, filedAt)).filter(
      (c) => !rowPatches.some((p) => p.id === c.id)
    );
    for (const child of children) {
      const patch: RowPatchRecord = {
        kind: "focus_session",
        id: child.id,
        before: {},
        after: {},
      };
      for (const column of ["projectId", "trackId", "trackStage"] as const) {
        if (!(column in filing.after)) continue;
        patch.before[column] = filing.before[column] ?? null;
        patch.after[column] = child[column] ?? null;
      }
      rowPatches.push(patch);
    }
    const projectId = filing.after.projectId;
    if (
      children.length > 0 &&
      typeof projectId === "string" &&
      projectId !== filing.before.projectId
    ) {
      const edges = await db
        .select({ id: links.id })
        .from(links)
        .where(
          and(
            eq(links.fromType, "session"),
            inArray(
              links.fromId,
              children.map((c) => c.id)
            ),
            eq(links.toType, "project"),
            eq(links.toId, projectId),
            eq(links.linkType, "targets"),
            liveLinkWhere()
          )
        );
      linkIds.push(...edges.map((e) => e.id));
    }
  }
  return { ...plan, rowPatches, linkIds };
}

/** What taking a run the pod filed back out changes in its goal. THROWS on a failed read. */
export async function readGoalFilingUndoEffects(input: {
  goal: ProjectTrack;
  session: Placed;
}): Promise<GoalFilingUndoEffects> {
  const { goal, session } = input;
  const [children, { runsOf }, judgeId] = await Promise.all([
    inheritedFrom(session, null),
    loadGoalRuns([goal]),
    loadGoalJudge(goal),
  ]);
  const leaving = new Set([session.id, ...children.map((c) => c.id)]);
  const runs = runsOf.get(goal.id) ?? [];
  const asked = readAskedCriteria(goal.criteria);
  const ctx = { judgeId, operation: goal.workKind === "operation" };
  const now = deriveGoalCriteria(asked, runs, ctx);
  const then = new Map(
    deriveGoalCriteria(
      asked,
      runs.filter((r) => !leaving.has(r.sessionId)),
      ctx
    ).map((c) => [c.key, c])
  );
  const statementOf = new Map(
    readGoalCriteria(goal.criteria).map((c) => [c.key, c.statement])
  );
  const holds = (mark: string | undefined) =>
    mark === "met" || mark === "claimed";
  const named = (keys: string[]) => keys.map((k) => statementOf.get(k) ?? k);
  return {
    goalEnded: isTrackClosed(goal),
    reopens: named(
      now
        .filter((c) => holds(c.mark) && !holds(then.get(c.key)?.mark))
        .map((c) => c.key)
    ),
    staysMet: named(
      now
        .filter(
          (c) =>
            c.mark === "met" &&
            then.get(c.key)?.mark === "met" &&
            !!c.claim &&
            leaving.has(c.claim.sessionId)
        )
        .map((c) => c.key)
    ),
    subSessions: children.length,
  };
}
