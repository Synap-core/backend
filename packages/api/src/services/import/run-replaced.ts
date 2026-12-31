/**
 * An import run whose work now waits (or ended) elsewhere (finding 9ac8772b,
 * live verification 18 Dec):
 *   - an edited re-run withdrew the run's proposal as `superseded`, yet the
 *     run stayed `active` and "working", its next move "Declare what this
 *     session should produce": a page that looks in progress with nothing
 *     left to review;
 *   - an unchanged re-run closed (finding 69ba4898) but its page said
 *     "Stopped at Structure … Whether to run it again is yours", never
 *     naming the run that holds the proposal.
 *
 * The run records WHERE its work went, `replacedBy` (`{ sessionId,
 * reason }`) on its run manifest (`metadata.run`), and the next move of a closed run that carries
 * it points at that run (`deriveNextMove`). A run whose import proposal ends
 * (withdrawn, superseded or by its author) with nothing else undecided in it
 * closes through the ONE close door.
 */
import { createLogger } from "@synap-core/core";
import { isImportSession } from "@synap-core/types/imports";
import {
  readSessionRunManifest,
  type RunReplacedBy,
} from "../intake/record-session-run-manifest.js";

export type {
  RunReplacedBy,
  RunReplacedReason,
} from "../intake/record-session-run-manifest.js";

const logger = createLogger({ module: "import/run-replaced" });

/** The run manifest's `replacedBy`, or null when absent or malformed. Pure. */
export function readRunReplacedBy(metadata: unknown): RunReplacedBy | null {
  return readSessionRunManifest(metadata)?.replacedBy ?? null;
}

/**
 * Record where a run's work went, through the ONE writer of the run manifest
 * (`recordSessionRunManifest`, owner-floored on `userId`). Never throws: the
 * run's close still happens, only the pointer is missing.
 */
export async function markRunReplaced(input: {
  sessionId: string;
  userId: string;
  replacedBy: RunReplacedBy;
}): Promise<void> {
  try {
    const { recordSessionRunManifest } =
      await import("../intake/record-session-run-manifest.js");
    await recordSessionRunManifest({
      sessionId: input.sessionId,
      userId: input.userId,
      patch: { replacedBy: input.replacedBy },
    });
  } catch (err) {
    logger.warn(
      { err, sessionId: input.sessionId },
      "import run: where its work went was not recorded"
    );
  }
}

/**
 * True iff the session was opened for the import or capture itself: a curate
 * import, or a room `ensureIntakeSession` minted (`intake.door`). An
 * `import.graph` is also filed in the session its author already works in (an
 * agent's capture in a run); that session has none of these and is not the
 * import's to close. `intake` alone proves nothing: a clarification is
 * remembered under it on any session.
 */
export function isImportOwnRun(metadata: unknown): boolean {
  if (isImportSession(metadata)) return true;
  const intake = (metadata as { intake?: { door?: unknown } } | null)?.intake;
  return typeof intake?.door === "string";
}

/** What the settle step needs from the pod (injectable for tests). */
export interface SettleRunDeps {
  /** Was this session opened by an import or a capture, for its own run? */
  isOwnRun: (sessionId: string) => Promise<boolean>;
  /** The proposal's run session, null when it has none. */
  proposalSession: (proposalId: string) => Promise<string | null>;
  /** How many undecided proposals the session still holds. */
  undecidedInSession: (sessionId: string) => Promise<number>;
  markReplaced: typeof markRunReplaced;
  close: (input: {
    sessionId: string;
    userId: string;
    summary: string;
  }) => Promise<void>;
}

/**
 * After an `import.graph` proposal ENDED without being applied (withdrawn,
 * superseded): its run closes when nothing else in it waits for a decision.
 * Only a run opened for the import itself: any other session goes on.
 * A superseded one names the run that replaced it, and records it. Never
 * throws: the proposal's end already stands.
 */
export async function settleImportRunOfEndedProposal(
  input: {
    proposalId: string;
    sessionId: string | null;
    userId: string;
    supersededBy?: string | null;
  },
  deps: SettleRunDeps = defaultDeps
): Promise<void> {
  const runId = input.sessionId;
  if (!runId) return;
  try {
    if (!(await deps.isOwnRun(runId))) return;
    if ((await deps.undecidedInSession(runId)) > 0) return;
    const next = input.supersededBy
      ? await deps.proposalSession(input.supersededBy)
      : null;
    if (next && next !== runId) {
      await deps.markReplaced({
        sessionId: runId,
        userId: input.userId,
        replacedBy: { sessionId: next, reason: "superseded" },
      });
      await deps.close({
        sessionId: runId,
        userId: input.userId,
        summary: `Import replaced: a re-run of these files filed a new proposal in run ${next}; nothing waits for review here.`,
      });
      return;
    }
    await deps.close({
      sessionId: runId,
      userId: input.userId,
      summary:
        "Import withdrawn: its proposal was taken back, so nothing waits for review in this run.",
    });
  } catch (err) {
    logger.warn(
      { err, proposalId: input.proposalId, sessionId: runId },
      "import run: not settled after its proposal ended"
    );
  }
}

const defaultDeps: SettleRunDeps = {
  async isOwnRun(sessionId) {
    const { db, focusSessions, eq } = await import("@synap/database");
    const [row] = await db
      .select({ metadata: focusSessions.metadata })
      .from(focusSessions)
      .where(eq(focusSessions.id, sessionId))
      .limit(1);
    return isImportOwnRun(row?.metadata);
  },
  async proposalSession(proposalId) {
    const { db, proposals, eq } = await import("@synap/database");
    const [row] = await db
      .select({ sessionId: proposals.sessionId })
      .from(proposals)
      .where(eq(proposals.id, proposalId))
      .limit(1);
    return row?.sessionId ?? null;
  },
  async undecidedInSession(sessionId) {
    const { db, proposals, and, eq, inArray, UNDECIDED_PROPOSAL_STATUSES } =
      await import("@synap/database");
    const rows = await db
      .select({ id: proposals.id })
      .from(proposals)
      .where(
        and(
          eq(proposals.sessionId, sessionId),
          inArray(proposals.status, [...UNDECIDED_PROPOSAL_STATUSES])
        )
      )
      .limit(1);
    return rows.length;
  },
  markReplaced: markRunReplaced,
  async close({ sessionId, userId, summary }) {
    const { completeFocusSession } =
      await import("../focus-sessions/complete-session.js");
    await completeFocusSession({ sessionId, userId, summary });
  },
};
