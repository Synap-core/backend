"use client";

/**
 * Progress by space (design note 39964291 §5), the first block of a goal's
 * quiet rail: each space the goal advances (its pillars, `projects.get` with
 * `include: ["pillars"]`) with the open work of THIS goal in it
 * (`focusSessions.list({ trackId })`, joined by `workspaceId`: the pure
 * `goalProgressBySpace`). It says exactly where the work is, including
 * "nothing open" in a pillar where none is. Each name is a door to that
 * space. OMITTED when the goal advances no space; a pillar read that failed
 * says so, with Try again, never as "no space".
 */

import Link from "next/link";
import { useT } from "../../../../lib/i18n/locale-provider";
import { openIn } from "../../../../lib/open-in";
import { WORK_MAP_CATALOGS } from "../../work-map/copy";
import {
  goalProgressBySpace,
  type ProgressSession,
} from "../goal-sections-model";
import type { GoalPillar } from "../goal-standing-model";
import { GOAL_WORK_CATALOGS } from "./goal-work-copy";

const DOOR =
  "underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";
const RETRY =
  "text-[12.5px] text-foreground/80 underline decoration-foreground/30 underline-offset-2 hover:text-foreground focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

export function GoalProgress({
  pillars,
  sessions,
  onRetry,
}: {
  /** `"loading"` and `"unread"` as `goalPillars` answers them. */
  pillars: GoalPillar[] | "unread" | "loading";
  /** `null` while the sessions are not read (or failed): no counts are claimed. */
  sessions: ReadonlyArray<ProgressSession> | null;
  onRetry: () => void;
}) {
  const t = useT(GOAL_WORK_CATALOGS);
  const m = useT(WORK_MAP_CATALOGS);
  if (pillars === "loading") return null;
  const heading = (
    <h2 className="text-[13px] font-medium text-foreground">
      {t("goal.progress.title")}
    </h2>
  );
  if (pillars === "unread") {
    return (
      <section className="flex flex-col gap-2" data-testid="goal-progress">
        {heading}
        <p className="flex flex-wrap items-center gap-x-2 text-[12.5px]">
          <span className="text-status-down">{m("goal.pillars.failed")}</span>
          <button type="button" className={RETRY} onClick={onRetry}>
            {m("goal.retry")}
          </button>
        </p>
      </section>
    );
  }
  if (pillars.length === 0) return null;
  const progress = sessions ? goalProgressBySpace(pillars, sessions) : null;
  return (
    <section className="flex flex-col gap-2" data-testid="goal-progress">
      {heading}
      <ul className="flex flex-col gap-2">
        {(
          progress?.rows ??
          pillars.map((p) => ({ ...p, open: null, asking: 0 }))
        ).map((row) => (
          <li
            key={row.workspaceId}
            className="flex flex-col gap-0.5 text-[13px]"
          >
            <Link
              href={
                openIn({
                  kind: "object",
                  objectKind: "workspace",
                  id: row.workspaceId,
                }).href
              }
              className={`${DOOR} font-medium text-foreground`}
            >
              {row.name}
            </Link>
            {row.open !== null && (
              <span className="text-[12.5px] text-foreground/70">
                {t("goal.progress.open", { n: row.open })}
                {row.asking > 0 && (
                  <> · {t("goal.progress.asking", { n: row.asking })}</>
                )}
              </span>
            )}
          </li>
        ))}
      </ul>
      {progress && progress.elsewhere > 0 && (
        <p className="text-[12px] text-foreground/65">
          {t("goal.progress.elsewhere", { n: progress.elsewhere })}
        </p>
      )}
    </section>
  );
}
