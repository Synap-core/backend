"use client";

/**
 * Where a goal SITS, drawn on its page (founder, 9 Dec 2026): the facts the
 * header gains (the goal it is part of, its pillars, its KPI) and the one
 * rollup line of the work under it (how many sessions are stuck, what the
 * tree waits on). Every decision is the pure model's
 * (`../goal-standing-model.ts`); this file reads and lays out.
 *
 * Reads: `lifecycle.statusOf({ids: [goal], include: ["links", "rollup"]})`
 * and `projects.get({id, include: ["pillars"]})`, together, each failing on
 * its own: a part that could not be read says so, with Try again, and never
 * reads as "no parent", "no pillar" or "nothing stuck".
 */

import Link from "next/link";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import { useT } from "../../../../lib/i18n/locale-provider";
import { openIn } from "../../../../lib/open-in";
import { trpc } from "../../../../lib/trpc";
import { StatusPill } from "../../../(admin)/components/status-pill";
import type { Fact } from "../facts-grid";
import {
  goalKpiLine,
  goalPillars,
  goalStanding,
  type GoalStanding,
} from "../goal-standing-model";
import { WORK_MAP_CATALOGS } from "../../work-map/copy";

const DOOR =
  "underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";
const RETRY =
  "text-[12.5px] text-foreground/80 underline decoration-foreground/30 underline-offset-2 hover:text-foreground focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

/** The two reads of where a goal sits, and the facts and line they give. */
export function useGoalStanding(input: {
  goalId: string;
  projectId: string | null;
  kpi: unknown;
  viewerId: string | null;
  participants?: ReadonlyArray<{
    principalId: string;
    displayName: string | null;
  }> | null;
  enabled: boolean;
}): { facts: Fact[]; standing: GoalStanding; retry: () => void } {
  const t = useT(WORK_MAP_CATALOGS);
  const { goalId, projectId, enabled } = input;
  const statusOf = trpc.lifecycle.statusOf.useQuery(
    { ids: [goalId], include: ["links", "rollup"] },
    { enabled, retry: false, staleTime: 15_000 }
  );
  const pillarsRead = trpc.projects.get.useQuery(
    { id: projectId ?? "", include: ["pillars"] },
    { enabled: enabled && Boolean(projectId), retry: false, staleTime: 60_000 }
  );
  const standing = goalStanding(statusOf, goalId);
  const pillars = projectId ? goalPillars(pillarsRead, goalId) : [];
  const kpi = goalKpiLine(input.kpi, input, t);

  const facts: Fact[] = [];
  if (standing.state === "ready" && standing.parents !== "unread") {
    if (standing.parents.length > 0) {
      facts.push({
        label: t("goal.parent"),
        value: (
          <span className="flex flex-col items-start gap-0.5">
            {standing.parents.map((p) => (
              <Link
                key={p.id}
                href={
                  openIn({ kind: "object", objectKind: "track", id: p.id }).href
                }
                className={DOOR}
              >
                {p.name ?? resolveObjectNoun("track")}
              </Link>
            ))}
          </span>
        ),
      });
    }
  }
  if (pillars === "unread") {
    facts.push({
      label: t("goal.pillars"),
      value: (
        <span className="flex flex-wrap items-center gap-x-2">
          <span className="text-status-down">{t("goal.pillars.failed")}</span>
          <button
            type="button"
            className={RETRY}
            onClick={() => void pillarsRead.refetch()}
          >
            {t("goal.retry")}
          </button>
        </span>
      ),
    });
  } else if (pillars !== "loading" && pillars.length > 0) {
    facts.push({
      label: t("goal.pillars"),
      value: (
        <span className="flex flex-wrap gap-x-2 gap-y-0.5">
          {pillars.map((p) => (
            <Link
              key={p.workspaceId}
              href={
                openIn({
                  kind: "object",
                  objectKind: "workspace",
                  id: p.workspaceId,
                }).href
              }
              className={DOOR}
            >
              {p.name}
            </Link>
          ))}
        </span>
      ),
    });
  }
  if (kpi) {
    facts.push({
      label: kpi.label,
      value: (
        <span className="flex flex-col">
          <span className="tabular">{kpi.value}</span>
          <span className="text-[12px] text-foreground/65">{kpi.stated}</span>
        </span>
      ),
    });
  }
  return { facts, standing, retry: () => void statusOf.refetch() };
}

/**
 * The rollup line: what is stuck and what the goal's tree waits on. OMITTED
 * when nothing is (and while it is read); a failed read says so with Try
 * again, never as "nothing stuck".
 */
export function GoalRollup({
  standing,
  onRetry,
}: {
  standing: GoalStanding;
  onRetry: () => void;
}) {
  const t = useT(WORK_MAP_CATALOGS);
  if (standing.state === "loading") return null;
  const failed =
    standing.state === "failed" ||
    standing.rollup === "unread" ||
    standing.parents === "unread";
  const line =
    standing.state === "ready" && standing.rollup !== "unread"
      ? standing.rollup
      : null;
  if (!failed && !line) return null;
  return (
    <div className="flex flex-col gap-2" data-testid="goal-rollup">
      {line && (
        <p
          aria-label={t("goal.rollup.aria")}
          className="flex flex-wrap items-center gap-2 text-[12.5px] text-foreground/75"
        >
          {line.stuck > 0 && (
            <StatusPill
              kind="stale"
              label={t("goal.rollup.stuck", { n: line.stuck })}
            />
          )}
          {line.waits.length > 0 && <span>{t("goal.rollup.waits")}</span>}
          {line.waits.map((w) => (
            <StatusPill
              key={w.kind}
              kind="unknown"
              label={t("goal.rollup.wait", { kind: w.label, n: w.n })}
            />
          ))}
        </p>
      )}
      {failed && (
        <p
          role="alert"
          className="flex flex-wrap items-center gap-x-2 text-[12.5px] text-status-down"
        >
          {t("goal.rollup.failed")}
          <button type="button" className={RETRY} onClick={onRetry}>
            {t("goal.retry")}
          </button>
        </p>
      )}
    </div>
  );
}
