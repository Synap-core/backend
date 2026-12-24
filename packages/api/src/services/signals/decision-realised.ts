/**
 * A decision is met when what carries it out is SEEN, not only when it is
 * answered (plan c6c94b76, B6). A decision names that fact in its `realisedBy`
 * property, in the one `until.moves` grammar holds and Waits use:
 *
 *   `pr:<owner/name>#<n>`   the pull request merged;
 *   `focus_session:<id>`    the session closed with its work done.
 *
 * Its needs-you row then reads "Done in <ref>: accept it?" instead of
 * "Decide"; the person still accepts it (nothing moves its status here).
 * Derived on each read, like the row itself: the PR is judged by the reader
 * and the rule a hold on it uses (`readFactRows`, trusted facts of the
 * owner's own; `holdSettled`), the session by `sessionClosedAs`.
 *
 * A link cannot say this: a pull request is never a link endpoint, and
 * `blocked_by` (which can be released by one, between sessions) would read the
 * decision as blocked. A grant has no ref in the grammar and is not read.
 */
import { and, db, entities, eq, focusSessions, inArray } from "@synap/database";
import { readFactRows } from "@synap/jobs/workers/hold-resume.js";
import { holdSettled } from "@synap-core/types";
import {
  closedNotDoneRecorded,
  resolveSessionTitle,
  sessionClosedAs,
} from "@synap-core/types/focus-sessions";
import { untilFactLabel } from "@synap-core/types/lifecycle";
import { classifyUntilMoves } from "@synap-core/types/waits";
import { realisedDecisionName } from "@synap-core/types/vocabulary";

/** The decision property naming what carries it out. */
export const DECISION_REALISED_BY = "realisedBy";

/**
 * Rename, in place, each of these proposed decisions of the person's whose
 * realising fact is in, and say which.
 */
export async function nameRealisedDecisions(
  userId: string,
  decisions: Array<{ id: string; title: string | null }>
): Promise<Set<string>> {
  const realised = new Set<string>();
  if (decisions.length === 0) return realised;
  const stored = await db
    .select({
      id: entities.id,
      properties: entities.properties,
      createdAt: entities.createdAt,
    })
    .from(entities)
    .where(
      inArray(
        entities.id,
        decisions.map((d) => d.id)
      )
    );

  const prs: Array<{
    id: string;
    ref: { kind: "pr"; repo: string; number: number };
    since: string;
  }> = [];
  const sessions: Array<{ id: string; sessionId: string }> = [];
  for (const row of stored) {
    const value = (row.properties as Record<string, unknown> | null)?.[
      DECISION_REALISED_BY
    ];
    if (typeof value !== "string") continue;
    const target = classifyUntilMoves(value.trim());
    if (target?.kind === "fact" && target.ref.kind === "pr") {
      prs.push({
        id: row.id,
        ref: target.ref,
        since: new Date(row.createdAt).toISOString(),
      });
    } else if (
      target?.kind === "subject" &&
      target.subjectType === "focus_session"
    ) {
      sessions.push({ id: row.id, sessionId: target.subjectId });
    }
  }

  /** decision id → what it was done in, as the person reads it. */
  const seen = new Map<string, string>();
  if (prs.length) {
    const facts = await readFactRows(
      prs.map((p) => ({ ref: p.ref, userId, since: p.since, to: "merged" }))
    );
    prs.forEach((p, i) => {
      if (holdSettled(p.ref, { to: "merged" }, p.since, facts[i] ?? [])) {
        seen.set(p.id, untilFactLabel(p.ref));
      }
    });
  }
  if (sessions.length) {
    const rows = await db
      .select({
        id: focusSessions.id,
        status: focusSessions.status,
        title: focusSessions.title,
        goal: focusSessions.goal,
        verificationReport: focusSessions.verificationReport,
      })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.userId, userId),
          inArray(
            focusSessions.id,
            sessions.map((s) => s.sessionId)
          )
        )
      );
    const done = new Map(
      rows
        .filter(
          (r) =>
            sessionClosedAs(
              r.status,
              closedNotDoneRecorded(r.verificationReport)
            ) === "done"
        )
        .map((r) => [r.id, resolveSessionTitle(r)])
    );
    for (const s of sessions) {
      const title = done.get(s.sessionId);
      if (title) seen.set(s.id, title);
    }
  }

  for (const decision of decisions) {
    const ref = seen.get(decision.id);
    if (ref) {
      decision.title = realisedDecisionName(ref, decision.title ?? "");
      realised.add(decision.id);
    }
  }
  return realised;
}
