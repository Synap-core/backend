/**
 * `sessionStage` / `sessionOutputs` — a session update (`focus_session`,
 * `update`) that moves the session's step or marks one of its outputs done or
 * withdrawn, read with the names the SESSION itself declares: the step's
 * authored name ("PR opened"), the output's label ("Pull request on backend").
 *
 * WHY. The patch carries only keys (`currentStage: "pr-opened"`,
 * `completeOutput: "pull-request"`). Read off the row, a card can only turn a
 * key into words ("Pr opened"); the names are on the session.
 *
 * SOURCE. The session's own `stages` and `expectedOutputs` — what the session
 * is doing, seeded from its playbook and authorable afterwards, never read
 * back off the template for display (`focus_sessions.stages`). A key the
 * session does not declare, or a stage with no authored name, gets nothing
 * (absent = the card says the key's words, never a guess).
 *
 * VISIBILITY. One batched read floored by the ONE session read rule
 * (`sessionReadableWhere`, decision D1) — a session the viewer may not read
 * names nothing.
 */

import { db, and, inArray, focusSessions } from "@synap/database";
import { readTrackStage } from "@synap-core/types/units";
import { sessionReadableWhere } from "../../access/session-visibility.js";
import { updatedSessionIdOf } from "./session-before.js";

export interface ProposalSessionName {
  key: string;
  /** The name the session declares for this key. */
  label: string;
}

/** Spread onto the enriched row as is (`proposals.get`). */
export interface ProposalSessionNames {
  /** The step `currentStage` moves to, by its authored name. */
  sessionStage?: ProposalSessionName;
  /** The outputs `completeOutput` / `retireOutput` name, by their labels. */
  sessionOutputs?: ProposalSessionName[];
}

export interface SessionNamesCandidate {
  /** The row's verb (`request.changeType`); only an `update` names anything. */
  changeType: string;
  targetType: string;
  targetId: string;
  payload: Record<string, unknown> | undefined;
}

const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;

/** The keys this row asks names for, or null when it names none. */
function keysOf(c: SessionNamesCandidate) {
  if (c.changeType !== "update") return null;
  const sessionId = updatedSessionIdOf(c.targetType, c.targetId, c.payload);
  if (!sessionId) return null;
  const stage = str(c.payload?.currentStage);
  const outputs = [
    ...new Set(
      [str(c.payload?.completeOutput), str(c.payload?.retireOutput)].filter(
        (k): k is string => !!k
      )
    ),
  ];
  if (!stage && outputs.length === 0) return null;
  return { sessionId, stage, outputs };
}

function outputLabel(expected: unknown, key: string): string | null {
  if (!Array.isArray(expected)) return null;
  for (const raw of expected) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const row = raw as Record<string, unknown>;
    // Outputs are keyed by `key`, else by their label (`byKey` in the card).
    if ((str(row.key) ?? str(row.label)) === key) return str(row.label);
  }
  return null;
}

export async function resolveSessionNames(
  candidates: SessionNamesCandidate[],
  viewer: { userId: string; roster: boolean }
): Promise<Array<ProposalSessionNames | undefined>> {
  const plans = candidates.map(keysOf);
  const unique = [...new Set(plans.flatMap((p) => (p ? [p.sessionId] : [])))];
  if (unique.length === 0) return candidates.map(() => undefined);
  const rows = await db
    .select({
      id: focusSessions.id,
      stages: focusSessions.stages,
      expectedOutputs: focusSessions.expectedOutputs,
    })
    .from(focusSessions)
    .where(
      and(
        inArray(focusSessions.id, unique),
        sessionReadableWhere({ userId: viewer.userId, roster: viewer.roster })
      )
    );
  const byId = new Map(rows.map((r) => [r.id, r]));
  return plans.map((plan) => {
    const row = plan ? byId.get(plan.sessionId) : undefined;
    if (!plan || !row) return undefined;
    const found = plan.stage ? readTrackStage(row.stages, plan.stage) : null;
    // `readTrackStage` answers the key itself for a stage with no name: that
    // is not an authored name.
    const stage =
      found && found.name !== found.key
        ? { key: found.key, label: found.name }
        : undefined;
    const outputs = plan.outputs.flatMap((key) => {
      const label = outputLabel(row.expectedOutputs, key);
      return label ? [{ key, label }] : [];
    });
    if (!stage && outputs.length === 0) return undefined;
    return {
      ...(stage ? { sessionStage: stage } : {}),
      ...(outputs.length > 0 ? { sessionOutputs: outputs } : {}),
    };
  });
}
