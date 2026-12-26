/**
 * THE NEXT MOVE of ONE criterion of a goal. PURE. Read by the goal page
 * (pod-admin `goal-next-model.ts`) and by the pod's answers to an AI
 * (`services/tracks/goal-next-steps.ts`), so both offer the same start.
 *
 *   met, or marks not read     nothing to do here
 *   claimed                    Accept, for the goal's judge; for anyone else
 *                              it waits on the judge
 *   a session is on it         that session, as a door: never a second Start
 *   anything else              Start
 */
import type { GoalCriterionServer } from "../units/index.js";
import type { GoalCriterionRow } from "./model.js";

export type CriterionMove =
  | { kind: "none" }
  | { kind: "accept" }
  | { kind: "judge" }
  /** `session: null`: someone works on it in a session this reader cannot open. */
  | { kind: "working"; session: GoalCriterionServer | null }
  | { kind: "start" };

export function criterionMove(
  row: Pick<GoalCriterionRow, "judgeable" | "servedBy"> & {
    mark: { state: string };
  }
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
      return { kind: "none" };
  }
}
