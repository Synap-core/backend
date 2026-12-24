/**
 * Where a goal SITS, PURE (founder, 9 Dec 2026: the goal page shows what the
 * pod already computes): its KPI, the goal it is part of, its pillars and
 * the rollup of the work under it. Nothing is derived here that the pod
 * derives: the KPI is `tracks.get`'s (`lensKpiFact`), the parent and the
 * rollup are `lifecycle.statusOf`'s (`include: ["links", "rollup"]`), the
 * pillars are `projects.get`'s (`include: ["pillars"]`).
 *
 * A part that could not be read is `"unread"`, never an empty answer: the
 * page says so beside it.
 */
import { formatKpiFraction, lensKpiFact } from "@synap-core/types/lens";
import {
  WAIT_KINDS,
  type Pillar,
  type StatusOfLinks,
  type StatusOfRollup,
} from "@synap-core/types/units";
import { resolveWaitKindLabel } from "@synap-core/types/vocabulary";
import { workMapT } from "../work-map/copy";

type Unavailable = { status: "unavailable" };
type Translate = ReturnType<typeof workMapT>;

// ── KPI ─────────────────────────────────────────────────────────────────────

export interface GoalKpiLine {
  /** The KPI's own name, as the person wrote it. */
  label: string;
  /** "6 / 10 leads", or "Target 10 leads" while no value is stated. */
  value: string;
  /** Who stated the value, and that nothing measured it. */
  stated: string;
}

/**
 * The goal's KPI as one fact. Its value is STATED by a person or an agent,
 * never measured: the line always says so. Who: the viewer ("you"), else a
 * participant the pod named; an id the pod did not name is not shown.
 */
export function goalKpiLine(
  kpi: unknown,
  who: {
    viewerId: string | null;
    participants?: ReadonlyArray<{
      principalId: string;
      displayName: string | null;
    }> | null;
  },
  t: Translate = workMapT()
): GoalKpiLine | null {
  const fact = lensKpiFact(kpi);
  if (!fact) return null;
  if (fact.current === null) {
    return {
      label: fact.label,
      value: t("goal.kpi.target", {
        target: fact.unit ? `${fact.target} ${fact.unit}` : String(fact.target),
      }),
      stated: t("goal.kpi.notStated"),
    };
  }
  const by =
    kpi && typeof kpi === "object"
      ? (kpi as { updatedBy?: unknown }).updatedBy
      : undefined;
  const name =
    typeof by === "string"
      ? (who.participants?.find((p) => p.principalId === by)?.displayName ??
        null)
      : null;
  return {
    label: fact.label,
    value: formatKpiFraction(fact.current, fact.target, fact.unit),
    stated:
      typeof by === "string" && by === who.viewerId
        ? t("goal.kpi.statedByYou")
        : name
          ? t("goal.kpi.statedBy", { who: name })
          : t("goal.kpi.stated"),
  };
}

// ── parent and rollup (`lifecycle.statusOf`) ────────────────────────────────

export interface GoalParent {
  id: string;
  /** null: the pod did not name it (the page falls back to the noun). */
  name: string | null;
}

export interface GoalRollupLine {
  /** Sessions under the goal nobody is moving. */
  stuck: number;
  /** What its goals and open sessions wait on, in the vocabulary's order. */
  waits: { kind: string; label: string; n: number }[];
}

export type GoalStanding =
  | { state: "loading" }
  /** The read failed, or answered nothing for this goal. */
  | { state: "failed" }
  | {
      state: "ready";
      /** The goals it is part of; [] = a root. */
      parents: GoalParent[] | "unread";
      /** null = nothing stuck and nothing waited on: the line is omitted. */
      rollup: GoalRollupLine | null | "unread";
    };

const unread = (part: unknown): part is Unavailable | undefined =>
  part === undefined ||
  (typeof part === "object" && part !== null && "status" in part);

/** The rollup as the page's one line; null when it has nothing to say. */
export function goalRollupLine(
  rollup: Pick<StatusOfRollup, "stuck" | "waits">
): GoalRollupLine | null {
  const waits = WAIT_KINDS.flatMap((kind) => {
    const n = rollup.waits[kind] ?? 0;
    return n > 0 ? [{ kind, label: resolveWaitKindLabel(kind), n }] : [];
  });
  return rollup.stuck > 0 || waits.length > 0
    ? { stuck: rollup.stuck, waits }
    : null;
}

/** `lifecycle.statusOf({ids: [goal], include: ["links", "rollup"]})` → where the goal sits. */
export function goalStanding(
  read: { isLoading: boolean; error: unknown; data: unknown },
  goalId: string
): GoalStanding {
  if (read.error) return { state: "failed" };
  if (read.isLoading) return { state: "loading" };
  const answer = Array.isArray(read.data)
    ? (
        read.data as Array<{
          id?: string;
          type?: string;
          links?: StatusOfLinks | Unavailable;
          rollup?: StatusOfRollup | Unavailable;
        }>
      ).find((a) => a?.id === goalId)
    : undefined;
  if (!answer || answer.type !== "goal") return { state: "failed" };
  const { links, rollup } = answer;
  return {
    state: "ready",
    parents: unread(links)
      ? "unread"
      : links.serves
          .filter((end) => end.type === "goal")
          .map((end) => ({ id: end.id, name: end.name })),
    rollup: unread(rollup) ? "unread" : goalRollupLine(rollup),
  };
}

// ── pillars (`projects.get`, include pillars) ───────────────────────────────

export interface GoalPillar {
  workspaceId: string;
  name: string;
}

/**
 * The pillars (spaces of the project) this goal advances, primary first.
 * `"unread"`: the project's pillars could not be read; `[]`: it advances
 * none (the fact is omitted).
 */
export function goalPillars(
  read: { isLoading: boolean; error: unknown; data: unknown },
  goalId: string
): GoalPillar[] | "unread" | "loading" {
  if (read.error) return "unread";
  if (read.isLoading) return "loading";
  const pillars = (
    read.data as { pillars?: Pillar[] | Unavailable } | undefined
  )?.pillars;
  if (!Array.isArray(pillars)) return "unread";
  const mine = pillars.flatMap((p) => {
    const goal = p.goals.find((g) => g.goalId === goalId);
    return goal
      ? [{ workspaceId: p.workspaceId, name: p.workspaceName, role: goal.role }]
      : [];
  });
  return mine
    .sort((a, b) => Number(b.role === "primary") - Number(a.role === "primary"))
    .map(({ workspaceId, name }) => ({ workspaceId, name }));
}
