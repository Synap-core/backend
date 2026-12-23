/**
 * THE NEXT MOVE of each criterion of a goal, and the one the page leads with
 * (concept 3adcbe61, slice 4). PURE: no React, no tRPC.
 *
 *   met, or marks not read     nothing to do here
 *   claimed                    Accept, for the goal's judge; for anyone else
 *                              it waits on the judge
 *   a session is on it         that session, as a door: never a second Start
 *   anything else              Start
 */
import type { GoalCriterionRow } from "@synap-core/types/goal";
import type { GoalCriterionServer } from "@synap-core/types/units";
import {
  processAct,
  type ProcessAct,
  type ProcessMatchLike,
} from "../command-bar/routes-model";

export type CriterionMove =
  | { kind: "none" }
  | { kind: "accept" }
  | { kind: "judge" }
  /** `session: null`: someone works on it in a session this reader cannot open. */
  | { kind: "working"; session: GoalCriterionServer | null }
  | { kind: "start" };

export function criterionMove(
  row: Pick<GoalCriterionRow, "mark" | "judgeable" | "servedBy">
): CriterionMove {
  switch (row.mark.state) {
    case "claimed":
      return { kind: row.judgeable ? "accept" : "judge" };
    case "under_way":
    case "not_met":
    case "not_started": {
      const session = row.servedBy?.[0] ?? null;
      return session || row.mark.state === "under_way"
        ? { kind: "working", session }
        : { kind: "start" };
    }
    // Met, or a mark that was not read: never a guessed Start.
    default:
      return { kind: "start" };
  }
}

export interface NextCriterion {
  key: string;
  act: "accept" | "start";
}

/**
 * The criterion the page leads with: the first claim that waits on this
 * person, else the first one nobody works on, in the goal's own order.
 */
export function nextCriterion(
  rows: ReadonlyArray<
    Pick<GoalCriterionRow, "key" | "mark" | "judgeable" | "servedBy">
  >
): NextCriterion | null {
  for (const act of ["accept", "start"] as const) {
    const row = rows.find((r) => criterionMove(r).kind === act);
    if (row) return { key: row.key, act };
  }
  return null;
}

// ── The playbooks of one criterion ──────────────────────────────────────────

/** A playbook as `tracks.criterionPlaybooks` returns it, as this page reads it. */
export interface CriterionPlaybookLike {
  id: string;
  name: string;
  why: "declared" | "suggested";
  params: unknown;
  workspaceId: string | null;
  subjectId: string | null;
  startsHere: boolean;
  mayStart: boolean;
  runs: { ended: number; checked: number };
}

/** How it starts from here: at once, after its questions, or from its page. */
export function playbookAct(p: CriterionPlaybookLike): ProcessAct {
  const like: ProcessMatchLike = {
    ...p,
    reason: "",
    scope: "session",
    runsWithoutSubject: p.startsHere,
    signals: [],
  };
  return processAct({ ...like, params: [] });
}

/**
 * The one to lead with: the first, in the pod's order, this person can start
 * from here; with none, the first (its page says what it needs).
 */
export function leadPlaybook<P extends CriterionPlaybookLike>(
  playbooks: readonly P[]
): P | null {
  return (
    [...playbooks]
      .reverse()
      .find((p) => p.mayStart && playbookAct(p).act !== "page") ??
    playbooks[0] ??
    null
  );
}
