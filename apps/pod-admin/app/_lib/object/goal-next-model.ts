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
  unaskableInput,
  type RecordNeed,
  type ProcessInput,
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
      return { kind: "none" };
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
  why: "declared" | "goal" | "suggested";
  params: unknown;
  workspaceId: string | null;
  subjectId: string | null;
  /** The pod's reason it cannot start from this goal; `null` when it can. */
  blocked: "record" | "no_space" | "no_access" | null;
  /** With `blocked: "record"`: the kind a start can be given, when there is one. */
  record?: Omit<RecordNeed, "workspaceId"> | null;
  runs: { ended: number; checked: number };
}

/** How it starts from here, or why it cannot. */
export type PlaybookMove =
  | { act: "run" }
  | { act: "ask"; inputs: ProcessInput[] }
  /** `input`: it requires a record or a secret this page cannot ask for. */
  | {
      act: "blocked";
      why: NonNullable<CriterionPlaybookLike["blocked"]> | "input";
    };

/** The record's place among the inputs: no declared param can carry the name. */
const RECORD_INPUT = "\u0000record";

export function playbookMove(p: CriterionPlaybookLike): PlaybookMove {
  const record =
    p.blocked === "record" && p.record && p.workspaceId
      ? { ...p.record, workspaceId: p.workspaceId }
      : null;
  if (p.blocked && !record) return { act: "blocked", why: p.blocked };
  const like: ProcessMatchLike = {
    ...p,
    reason: "",
    scope: "session",
    runsWithoutSubject: true,
    signals: [],
  };
  const how = processAct(like);
  if (how.act === "page") return { act: "blocked", why: "input" };
  if (!record) return how;
  return {
    act: "ask",
    inputs: [
      {
        name: RECORD_INPUT,
        label: "",
        field: "record",
        options: [],
        record,
      },
      ...(how.act === "ask" ? how.inputs : []),
    ],
  };
}

/**
 * The playbook this page has to pass over because it asks for something its
 * form cannot give yet, with what that is: the first one the pod puts before
 * the lead (any, when none leads). Said on the page, never only left out.
 */
export function passedOver<P extends CriterionPlaybookLike>(
  playbooks: readonly P[]
): { playbook: P; label: string; what: "record" | "secret" } | null {
  for (const playbook of playbooks) {
    const how = playbookMove(playbook);
    if (how.act !== "blocked") return null;
    const input = how.why === "input" ? unaskableInput(playbook.params) : null;
    if (input) return { playbook, ...input };
  }
  return null;
}

/**
 * The one to lead with: the first, in the pod's order, that can start from
 * here. `null` when none can: the page then offers a session without one, so
 * there is always one way forward.
 */
export function leadPlaybook<P extends CriterionPlaybookLike>(
  playbooks: readonly P[]
): P | null {
  return playbooks.find((p) => playbookMove(p).act !== "blocked") ?? null;
}
