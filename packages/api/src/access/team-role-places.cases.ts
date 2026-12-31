/**
 * WHICH ROLE ANSWERS for a record, for somebody who holds roles in several
 * places: ONE table, read by the test of what they read and by the test of what
 * they change (`team-role-places.pglite.test.ts`), so the two never disagree.
 *
 * The nearest place answers: each project the record is filed in where they
 * hold a seat (all of them must allow it), the role in its space for a project
 * where they hold none, else the role in its space, else the one at the pod. A
 * role that does not name records sets no limit on them, in its own place.
 */

/** `tasks`: names records, tasks only. `documents`: names no record. */
export const PLACE_ROLES = {
  tasks: ["entity.task.read", "entity.task.update"],
  documents: ["document.read", "document.update"],
} as const;

/** A role made for people, a default member role, or the owner's seat. */
export type PlaceRole = keyof typeof PLACE_ROLES | "default" | "owner";

type Project = "P" | "Q" | "R";
type Space = "A" | "B" | null;

export interface PlaceCase {
  name: string;
  seats: Partial<Record<"pod" | "A" | "B" | "P" | "Q", PlaceRole>>;
  /** Kind, space (null: in none), and the projects it is filed in. */
  record: { kind: "task" | "deal"; space: Space; filed: Project[] };
  allowed: boolean;
}

const deal = (space: Space, ...filed: Project[]): PlaceCase["record"] => ({
  kind: "deal",
  space,
  filed,
});
const task = (space: Space, ...filed: Project[]): PlaceCase["record"] => ({
  kind: "task",
  space,
  filed,
});
const when = (
  seats: PlaceCase["seats"],
  rows: Array<[string, PlaceCase["record"], boolean]>
): PlaceCase[] =>
  rows.map(([name, record, allowed]) => ({ name, seats, record, allowed }));

export const PLACE_CASES: readonly PlaceCase[] = [
  ...when({ A: "tasks", B: "documents" }, [
    ["limited in A: a task there", task("A"), true],
    ["limited in A: not a deal there", deal("A"), false],
    ["a role in B that names no record: a deal there", deal("B"), true],
  ]),
  ...when({ A: "documents", B: "tasks" }, [
    ["the other way round: a deal in A", deal("A"), true],
    ["the other way round: not a deal in B", deal("B"), false],
  ]),
  ...when({ pod: "tasks", A: "documents" }, [
    ["limited at the pod, not in A: a deal in A", deal("A"), true],
    ["no seat in B: the pod's role answers", deal("B"), false],
    ["in no space: the pod's role answers", deal(null), false],
    ["in no space: a task", task(null), true],
  ]),
  ...when({ pod: "documents", A: "tasks" }, [
    ["limited in A, not at the pod: not a deal in A", deal("A"), false],
    ["limited in A, not at the pod: a deal in B", deal("B"), true],
    ["limited in A, not at the pod: a deal in no space", deal(null), true],
  ]),
  ...when({ A: "default", B: "tasks" }, [
    ["a default seat in A sets no limit there", deal("A"), true],
    ["and takes none from B", deal("B"), false],
  ]),
  ...when({ A: "default", P: "tasks", Q: "documents" }, [
    ["filed in no project: the space answers", deal("A"), true],
    ["filed in P: P's role answers", deal("A", "P"), false],
    ["filed in Q: Q's role sets no limit", deal("A", "Q"), true],
    ["filed in both: each must allow it", deal("A", "P", "Q"), false],
    ["filed in both: a task passes both", task("A", "P", "Q"), true],
  ]),
  ...when({ A: "tasks", P: "documents" }, [
    ["filed in P: P's role answers before the space's", deal("A", "P"), true],
    [
      "filed in P and in R, no seat in R: the space answers for R",
      deal("A", "P", "R"),
      false,
    ],
    ["filed in R alone: the space answers", deal("A", "R"), false],
  ]),
  ...when({ A: "tasks", P: "default" }, [
    ["a default seat on P answers before the space's", deal("A", "P"), true],
    ["and for what is filed in P alone", deal("A"), false],
  ]),
  ...when({ A: "owner", P: "tasks" }, [
    ["what sits in a space they own is not limited", deal("A", "P"), true],
  ]),
];
