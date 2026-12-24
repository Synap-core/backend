/**
 * What a move, or its undo, would do, in the lines a person reads: one
 * derivation for the sheet, the undo and an agent's request. Counts first;
 * what the reader cannot open is a number, never a name.
 */
import type { AppRouter } from "@synap-core/api-types";
import type { TFunction } from "@synap-core/types/i18n";
import type { inferRouterOutputs } from "@trpc/server";
import type { en } from "./copy";

type Outputs = inferRouterOutputs<AppRouter>["tracks"];
export type GoalMovePreview = Outputs["movePreview"];
export type GoalMoveUndoPreview = Outputs["undoMovePreview"];
type T = TFunction<typeof en>;

export type MoveGroupKey = "stops" | "moves" | "stays" | "changes";
export interface MoveGroup {
  key: MoveGroupKey;
  lines: string[];
}

const groups = (all: Record<MoveGroupKey, string[]>): MoveGroup[] =>
  // Something in the way: only that is said, the rest cannot happen yet.
  all.stops.length > 0
    ? [{ key: "stops", lines: all.stops }]
    : (["moves", "stays", "changes"] as const).flatMap((key) =>
        all[key].length > 0 ? [{ key, lines: all[key] }] : []
      );

const quoted = (list: ReadonlyArray<{ name: string }>) =>
  list.map((x) => `“${x.name}”`).join(", ");

function cutLines(
  cut: GoalMovePreview["cut"],
  leaves: string | null,
  t: T
): string[] {
  const unseen = cut.spaces.total - cut.spaces.named.length;
  const spaces = [
    ...cut.spaces.named.map((s) => s.name),
    ...(unseen > 0 ? [t("changes.spaces.unseen", { n: unseen })] : []),
  ];
  return [
    ...(cut.parentGoals.length > 0
      ? [t("changes.parents", { names: quoted(cut.parentGoals) })]
      : []),
    ...(spaces.length > 0
      ? [t("changes.spaces", { names: spaces.join(", ") })]
      : []),
    ...(cut.mainGoal && leaves ? [t("changes.main", { project: leaves })] : []),
  ];
}

export function goalMoveGroups(p: GoalMovePreview, t: T): MoveGroup[] {
  const from = p.from.name;
  const to = p.to.name;
  /** A count's line, with what the reader cannot open. */
  const line = (words: string, notVisible: number, ...more: string[]) =>
    [
      words,
      ...more,
      ...(notVisible > 0 ? [t("unseen", { n: notVisible })] : []),
    ].join(" · ");
  const moves = [
    ...(p.sessions.total > 0
      ? [
          line(
            t("moves.jobs", { n: p.sessions.total }),
            p.sessions.notVisible,
            ...(p.sessions.open > 0
              ? [t("moves.open", { n: p.sessions.open })]
              : [])
          ),
        ]
      : []),
    ...(p.subSessions.total > 0
      ? [
          line(
            t("moves.subJobs", {
              n: p.subSessions.total,
              jobs: p.sessions.total,
            }),
            p.subSessions.notVisible
          ),
        ]
      : []),
    ...(p.subGoals.length > 0
      ? [
          t("moves.subGoals", {
            n: p.subGoals.length,
            names: quoted(p.subGoals),
          }),
        ]
      : []),
    ...(p.pendingRequests.total > 0
      ? [
          line(
            t("moves.requests", { n: p.pendingRequests.total }),
            p.pendingRequests.notVisible
          ),
        ]
      : []),
    ...(p.workers.total > 0
      ? [line(t("moves.workers", { n: p.workers.total }), p.workers.notVisible)]
      : []),
  ];
  return groups({
    stops: p.blockers.map((b) =>
      b.kind === "name_taken"
        ? t("stops.name", { project: to, name: b.goal.name })
        : b.kind === "seats_without_access"
          ? t("stops.seats", { n: b.people, project: to })
          : t("stops.owners", { n: b.people, project: to })
    ),
    moves: moves.length > 0 ? moves : [t("moves.goalOnly")],
    stays: [
      ...(p.recordsFiled.total > 0
        ? [
            line(
              t("stays.records", { n: p.recordsFiled.total, project: from }),
              p.recordsFiled.notVisible
            ),
          ]
        : []),
      ...(p.checksOnOldProject.length > 0
        ? [
            t("stays.checks", {
              n: p.checksOnOldProject.length,
              project: from,
            }),
          ]
        : []),
    ],
    changes: [
      ...cutLines(p.cut, from, t),
      ...(p.people.lose > 0 ? [t("changes.lose", { n: p.people.lose })] : []),
      ...(p.leftEmpty ? [t("changes.empty", { project: from })] : []),
    ],
  });
}

/** `leaves` = the project the goal is in now, `null` while it is not read. */
export function goalMoveUndoGroups(
  p: GoalMoveUndoPreview,
  leaves: string | null,
  t: T
): MoveGroup[] {
  return groups({
    stops: p.refusals,
    moves: [
      ...(p.sessions > 0
        ? [
            [
              t("moves.jobs", { n: p.sessions }),
              ...(p.newWork.sessions > 0
                ? [t("undo.newJobs", { n: p.newWork.sessions })]
                : []),
            ].join(" · "),
          ]
        : []),
      ...(p.newWork.goals > 0
        ? [t("undo.newGoals", { n: p.newWork.goals })]
        : []),
    ],
    stays:
      p.staying.total > 0
        ? [
            [
              t("undo.staying", {
                n: p.staying.total,
                project: leaves ?? "",
              }),
              ...(p.staying.notVisible > 0
                ? [t("unseen", { n: p.staying.notVisible })]
                : []),
            ].join(" · "),
          ]
        : [],
    changes: [
      ...cutLines(p.cut, leaves, t),
      ...(p.people.lose > 0 ? [t("changes.lose", { n: p.people.lose })] : []),
      ...(p.leftEmpty && leaves
        ? [t("changes.empty", { project: leaves })]
        : []),
    ],
  });
}

/** An undo is shown first when it does more than put things back. */
export function undoNeedsALook(p: GoalMoveUndoPreview): boolean {
  return (
    p.refusals.length > 0 ||
    p.staying.total > 0 ||
    p.newWork.goals + p.newWork.sessions > 0 ||
    p.cut.parentGoals.length + p.cut.spaces.total > 0 ||
    p.cut.mainGoal ||
    p.people.lose > 0
  );
}

/** The paused workers as one sentence's subject. */
export function pausedNames(workers: ReadonlyArray<string | null>, t: T) {
  const named = workers.filter((w): w is string => w !== null);
  const unseen = workers.length - named.length;
  return [
    ...named.map((n) => `“${n}”`),
    ...(unseen > 0 ? [t("paused.unseen", { n: unseen })] : []),
  ].join(", ");
}
