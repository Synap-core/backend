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
 * The run records WHERE its work went, `metadata.run.replacedBy`
 * (`{ sessionId, reason }`), and the next move of a closed run that carries
 * it points at that run (`deriveNextMove`). A run whose import proposal ends
 * (withdrawn, superseded or by its author) with nothing else undecided in it
 * closes through the ONE close door.
 */
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "import/run-replaced" });

/** Why a run's work is in another run. */
export type RunReplacedReason = "superseded" | "deduplicated";

export interface RunReplacedBy {
  /** The run that now holds the import (its proposal waits there). */
  sessionId: string;
  reason: RunReplacedReason;
}

/** `metadata.run.replacedBy`, or null when absent or malformed. Pure. */
export function readRunReplacedBy(metadata: unknown): RunReplacedBy | null {
  if (!metadata || typeof metadata !== "object") return null;
  const run = (metadata as { run?: unknown }).run;
  if (!run || typeof run !== "object") return null;
  const r = (run as { replacedBy?: unknown }).replacedBy;
  if (!r || typeof r !== "object") return null;
  const { sessionId, reason } = r as { sessionId?: unknown; reason?: unknown };
  if (typeof sessionId !== "string" || sessionId === "") return null;
  if (reason !== "superseded" && reason !== "deduplicated") return null;
  return { sessionId, reason };
}

/**
 * Record where a run's work went, merged into `metadata.run` (the close door
 * keeps the rest of it). Owner-floored on `userId`. Never throws: the run's
 * close still happens, only the pointer is missing.
 */
export async function markRunReplaced(input: {
  sessionId: string;
  userId: string;
  replacedBy: RunReplacedBy;
}): Promise<void> {
  try {
    const { db, focusSessions, and, eq, drizzleSql } = await import(
      "@synap/database"
    );
    const value = JSON.stringify(input.replacedBy);
    await db
      .update(focusSessions)
      .set({
        metadata: drizzleSql`jsonb_set(coalesce(${focusSessions.metadata}, '{}'::jsonb), '{run}', coalesce(${focusSessions.metadata} -> 'run', '{}'::jsonb) || jsonb_build_object('replacedBy', ${value}::jsonb))`,
      })
      .where(
        and(
          eq(focusSessions.id, input.sessionId),
          eq(focusSessions.userId, input.userId)
        )
      );
  } catch (err) {
    logger.warn(
      { err, sessionId: input.sessionId },
      "import run: where its work went was not recorded"
    );
  }
}

/** What the settle step needs from the pod (injectable for tests). */
export interface SettleRunDeps {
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
    const { completeFocusSession } = await import(
      "../focus-sessions/complete-session.js"
    );
    await completeFocusSession({ sessionId, userId, summary });
  },
};
