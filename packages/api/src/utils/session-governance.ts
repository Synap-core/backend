/**
 * The ONE read of a focus session's write governance: whether its AI writes
 * are proposals (`metadata.governance.forceProposeWrites`, stamped by a
 * propose-only playbook run, an asks-first automation's run, a first session),
 * whether it is a TRIAL run, and the deliverables it declared.
 *
 * Two doors read it, so they cannot disagree about one session:
 *   - the single-write gate (`checkPermissionOrPropose`, best-effort through
 *     `loadSessionGovernanceContext` in permission-check.ts);
 *   - the capture graph's member verdict (`captureGraphMemberVerdict`), so a
 *     run's whole capture follows the session's proposal rule as each single
 *     write already did.
 *
 * Throws on a failed read: each caller says what an unread session means for
 * it (the gate degrades, the graph proposes).
 */
import { db, eq } from "@synap/database";
import { focusSessions } from "@synap/database/schema";
import { trialStampOf } from "@synap/capability-gate";
import type { ExpectedOutput } from "@synap/playbooks";

/** What the ONE session read yields: the governance flags and the slots. */
export interface SessionGovernanceContext {
  /** Every AI write in this session is a proposal (decision rung 2.1). */
  forceProposeWrites: boolean;
  /**
   * A TRIAL run's session (the rule lab, design b199a3a4 slice 1b,
   * `metadata.trial`): every AI write in it is refused.
   */
  trial: boolean;
  expectedOutputs: ExpectedOutput[];
}

/** Read `sessionId`'s governance. An absent row governs nothing. */
export async function readSessionGovernanceContext(
  sessionId: string
): Promise<SessionGovernanceContext> {
  const session = await db.query.focusSessions.findFirst({
    where: eq(focusSessions.id, sessionId),
    columns: { metadata: true, expectedOutputs: true },
  });
  const governance = (session?.metadata as Record<string, unknown> | undefined)
    ?.governance as { forceProposeWrites?: unknown } | undefined;
  return {
    forceProposeWrites: governance?.forceProposeWrites === true,
    trial: trialStampOf(session?.metadata) !== null,
    expectedOutputs: Array.isArray(session?.expectedOutputs)
      ? (session.expectedOutputs as ExpectedOutput[])
      : [],
  };
}
