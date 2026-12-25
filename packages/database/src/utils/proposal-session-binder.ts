/**
 * THE PROPOSAL SESSION BINDER: every pending proposal belongs to a session
 * (founder, decision 36d5d901). A row filed with none is bound to its floor
 * human's standing Pod care session.
 *
 * In two steps, because NO SESSION IS EVER OPENED INSIDE THE INSERT (it often
 * runs in its caller's open transaction: opening one there takes a second
 * connection under a held one, a deadlock on a one-connection database):
 *
 *   1. {@link bindProposalSession}, at the insert, on the caller's executor:
 *      the person's open Pod care session is bound at once; with none yet the
 *      row is filed with no session and `data.sessionBindPending`;
 *   2. {@link bindPendingProposalSession}, after the commit, run by the
 *      built-in rule `builtin:proposal-joins-pod-care` on the row's owed
 *      `proposal.created` (retried by the outbox and the rules' job).
 *
 * Opening that session is an api service this package cannot import, so
 * `@synap/api` registers it ({@link registerProposalSessionBinder}), as the
 * proposal fact door does. Never a reason to refuse a proposal: with no binder
 * or no human the row is filed with no session, as before.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import {
  and,
  desc,
  eq,
  inArray,
  is,
  isNull,
  sql as drizzleSql,
} from "drizzle-orm";
import { PgTransaction } from "drizzle-orm/pg-core";
import { createLogger } from "@synap-core/core";
import { IN_FLIGHT_SESSION_STATUSES } from "@synap-core/types/focus-sessions";
import { isUuid } from "@synap-core/types/property-render";
import type { db } from "../client-pg.js";
import { focusSessions } from "../schema/focus-sessions.js";
import { proposals } from "../schema/proposals.js";
import { users } from "../schema/users.js";

type BinderExecutor =
  typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The `proposals.data` key persisting a derived session for approval time. */
export const SESSION_SOURCE_MARKER_KEY = "sessionSource";
/** The `proposals.data` key saying why the pod bound the session. */
export const SESSION_BOUND_BY_MARKER_KEY = "sessionBoundBy";
/** The `proposals.data` key of a row still to bind, holding that cause. */
export const SESSION_BIND_PENDING_KEY = "sessionBindPending";

/** Why a row with no session of its own is being bound. */
export type ProposalBindCause = "agent-unsessioned" | "system-scan";

export type ProposalSessionBinder = (input: {
  agentUserId?: string;
  /** The HUMAN the proposal waits for, never an agent. */
  userId: string;
  cause: ProposalBindCause;
}) => Promise<string>;

const logger = createLogger({ module: "proposal-session-binder" });

let binder: ProposalSessionBinder | null = null;
let warnedNoBinder = false;

/**
 * Set while the binder runs: opening a session can itself be held as a
 * proposal, and that row must not bind (it would recurse).
 */
const binding = new AsyncLocalStorage<true>();

/** Wired by @synap/api (module load and boot). Last one wins. */
export function registerProposalSessionBinder(
  next: ProposalSessionBinder | null
): void {
  binder = next;
}

/**
 * What the insert does with a proposal filed with no session: the person's
 * open Pod care session and why (read on the caller's `executor`), `pending`
 * when they have none yet, or null when it cannot be bound. Opens nothing.
 */
export async function bindProposalSession(
  input: { subjectUserId?: string | null; agentUserId?: string | null },
  executor: BinderExecutor
): Promise<
  | { sessionId: string; cause: ProposalBindCause }
  | { pending: ProposalBindCause }
  | null
> {
  if (binding.getStore()) return null;
  if (!binder) {
    if (!warnedNoBinder) {
      warnedNoBinder = true;
      logger.warn(
        "no proposal session binder registered (@synap/api never loaded): proposals are filed with no session"
      );
    }
    return null;
  }
  const cause: ProposalBindCause = input.agentUserId
    ? "agent-unsessioned"
    : "system-scan";
  const lookUp = async (reader: BinderExecutor) => {
    const userId = await floorHuman(input.subjectUserId, reader);
    if (!userId) {
      logger.warn(
        { subjectUserId: input.subjectUserId ?? null },
        "no person to bind a proposal's session to: filed with none"
      );
      return null;
    }
    const [care] = await reader
      .select({ id: focusSessions.id })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.userId, userId),
          inArray(focusSessions.status, [...IN_FLIGHT_SESSION_STATUSES]),
          drizzleSql`${focusSessions.metadata} ->> 'standing' = 'pod-care'`
        )
      )
      .orderBy(desc(focusSessions.startedAt))
      .limit(1);
    return care ? { sessionId: care.id, cause } : { pending: cause };
  };
  // In a caller's transaction a failed statement aborts the WHOLE transaction,
  // whatever catches it: the reads run in a savepoint (a nested
  // `transaction`), so only they are rolled back and the filing goes on.
  const inTransaction: boolean = is(executor, PgTransaction);
  try {
    return inTransaction
      ? await (executor as typeof db).transaction(lookUp)
      : await lookUp(executor);
  } catch (err) {
    logger.error(
      { err, subjectUserId: input.subjectUserId ?? null, cause },
      "binding a proposal to a session failed: filed with none"
    );
    // The savepoint left the caller's transaction usable: bind after commit.
    return inTransaction ? { pending: cause } : null;
  }
}

/** A row still to bind, and for whom; null once bound, or never marked. */
export async function readPendingSessionBind(
  executor: BinderExecutor,
  proposalId: string
): Promise<{
  userId: string;
  agentUserId?: string;
  cause: ProposalBindCause;
} | null> {
  if (!isUuid(proposalId)) return null;
  const [row] = await executor
    .select({
      sessionId: proposals.sessionId,
      data: proposals.data,
      subjectUserId: proposals.subjectUserId,
      agentUserId: proposals.agentUserId,
    })
    .from(proposals)
    .where(eq(proposals.id, proposalId))
    .limit(1);
  const cause = (row?.data as Record<string, unknown> | null | undefined)?.[
    SESSION_BIND_PENDING_KEY
  ];
  if (!row || row.sessionId) return null;
  if (cause !== "agent-unsessioned" && cause !== "system-scan") return null;
  const userId = await floorHuman(row.subjectUserId, executor);
  if (!userId) return null;
  return {
    userId,
    ...(row.agentUserId ? { agentUserId: row.agentUserId } : {}),
    cause,
  };
}

/**
 * Step 2, AFTER the filing committed: open (or find) the session through the
 * registered binder and bind the row to it, `derived`. A no-op on a row that
 * is not pending or already has a session. THROWS when it cannot: the caller
 * retries, and the row keeps its marker.
 */
export async function bindPendingProposalSession(
  executor: BinderExecutor,
  proposalId: string
): Promise<{ sessionId: string; cause: ProposalBindCause } | null> {
  const pending = await readPendingSessionBind(executor, proposalId);
  if (!pending) return null;
  const open = binder;
  if (!open) {
    throw new Error("no proposal session binder registered in this process");
  }
  const sessionId = await binding.run(true, () => open(pending));
  const stamp = JSON.stringify({
    [SESSION_SOURCE_MARKER_KEY]: "derived",
    [SESSION_BOUND_BY_MARKER_KEY]: pending.cause,
  });
  const bound = await executor
    .update(proposals)
    .set({
      sessionId,
      data: drizzleSql`(${proposals.data} - ${SESSION_BIND_PENDING_KEY}::text) || ${stamp}::jsonb`,
    })
    .where(and(eq(proposals.id, proposalId), isNull(proposals.sessionId)))
    .returning({ id: proposals.id });
  return bound.length > 0 ? { sessionId, cause: pending.cause } : null;
}

/** The subject, or for an agent subject the person who created it. */
async function floorHuman(
  subjectUserId: string | null | undefined,
  executor: BinderExecutor
): Promise<string | null> {
  if (!subjectUserId) return null;
  const [subject] = await executor
    .select({
      userType: users.userType,
      createdByUserId: users.createdByUserId,
    })
    .from(users)
    .where(eq(users.id, subjectUserId))
    .limit(1);
  if (subject?.userType !== "agent") return subjectUserId;
  return subject.createdByUserId ?? null;
}
