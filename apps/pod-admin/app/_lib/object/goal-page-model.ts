/**
 * The goal page's own half — only what pod-admin adds on top of the shared
 * goal model (`@synap-core/types/goal`, the desk's and the phone's). Every
 * mark, row, verb, move and verdict comes from there; this file maps them
 * onto the console's pills and words, and reads the goal's sessions.
 *
 * PURE: no React, no tRPC.
 */

import type {
  GoalMarkView,
  GoalView,
  GoalWriteResult,
} from "@synap-core/types/goal";
import { resolveSessionTitle } from "@synap-core/types/focus-sessions";
import type { TFunction } from "@synap-core/types/i18n";
import { unitToneEnum } from "@synap-core/types/property-render";
import type { StatusKind } from "../../(admin)/components/status-pill";
import {
  statusKindForTone,
  unitTonePill,
} from "../../(admin)/components/status-tone";
import { sessionStatusMark } from "./session-status";
import type { en as GOAL_WORK_EN } from "./views/goal-work-copy";

/** The goal page's translator (`GOAL_WORK_CATALOGS`, `useT`). */
type GoalWorkT = TFunction<typeof GOAL_WORK_EN>;

/** A goal mark as a console pill (the one unit-tone map, `unitTonePill`). */

export function goalPill(mark: GoalMarkView): {
  kind: StatusKind;
  label: string;
} {
  return { kind: unitTonePill(mark.tone), label: mark.label };
}

/**
 * The goal's own STATUS as a pill: a lifecycle status, so its tone is read as
 * a session's status is (`statusMarkPill`). One "Active", one colour, on a
 * page that shows both.
 */
export function goalStatusPill(mark: GoalMarkView): {
  kind: StatusKind;
  label: string;
} {
  return {
    kind: statusKindForTone(unitToneEnum(mark.tone)),
    label: mark.label,
  };
}

/** How many sessions the page lists; past it the page says there are more. */
export const GOAL_SESSIONS_CAP = 5;

export interface GoalSessionRow {
  id: string;
  title: string;
  status: { kind: StatusKind; label: string } | undefined;
}

/** The goal's sessions, as `focusSessions.list({ trackId })` returns them. */
export function goalSessionRows(
  sessions: ReadonlyArray<{
    id: string;
    status: string;
    title?: string | null;
    goal?: string | null;
    triage?: { pending?: boolean | null } | null;
    /** Holds the close door's not-done record: such a close reads "Not done". */
    verificationReport?: unknown;
  }>
): GoalSessionRow[] {
  return sessions.map((s) => {
    const mark = sessionStatusMark(s);
    return {
      id: s.id,
      title: resolveSessionTitle({
        title: s.title ?? null,
        goal: s.goal ?? null,
      }),
      status: mark ? { kind: mark.kind, label: mark.label } : undefined,
    };
  });
}

/**
 * What a goal write answered, said once: applied, already so, or held for
 * review (a success — never retried). `done` is the act's past-tense words
 * ("Accepted", "Paused"); the rest is the page's catalog's (`t`).
 */
export function goalWriteNotice(
  done: string,
  result: GoalWriteResult,
  t: GoalWorkT
): { title: string; proposalId: string | null } {
  if (result.outcome === "proposed") {
    return {
      title: t("goal.notice.proposed"),
      proposalId: result.proposalId,
    };
  }
  if (result.outcome === "unchanged") {
    return { title: t("goal.notice.unchanged"), proposalId: null };
  }
  return { title: done, proposalId: null };
}

/**
 * The goal as one pasteable text: name, status, end state, every criterion
 * with its mark. What a person forwards when asked "where is this goal?".
 * Its one label is the page's catalog's (`t`); the rest is the view's.
 */
export function goalSummaryText(
  name: string,
  view: GoalView,
  t: GoalWorkT
): string {
  const lines = [`${name} — ${view.header.status.label}`];
  if (view.header.purpose) lines.push(view.header.purpose);
  if (view.doneWhen.endState)
    lines.push(
      "",
      t("goal.summary.doneWhen", {
        label: t("goal.doneWhen.title"),
        endState: view.doneWhen.endState,
      })
    );
  if (view.count.label) lines.push(view.count.label);
  for (const row of view.criteria) {
    lines.push(`- [${row.mark.label}] ${row.statement}`);
  }
  return lines.join("\n");
}
