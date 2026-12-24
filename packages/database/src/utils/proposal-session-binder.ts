/**
 * THE PROPOSAL SESSION BINDER: every pending proposal belongs to a session
 * (founder, decision 36d5d901). A row filed with none is bound to its floor
 * human's standing Pod care session by `insertPendingProposal`, the one caller.
 *
 * Opening that session is an api service this package cannot import, so
 * `@synap/api` registers it ({@link registerProposalSessionBinder}), as the
 * proposal fact door does. Never a reason to refuse a proposal: with no binder,
 * no human or a failed bind, the row is filed with no session and it is logged.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { and, desc, eq, inArray, sql as drizzleSql } from "drizzle-orm";
import { createLogger } from "@synap-core/core";
import { IN_FLIGHT_SESSION_STATUSES } from "@synap-core/types/focus-sessions";
import type { db } from "../client-pg.js";
import { focusSessions } from "../schema/focus-sessions.js";
import { users } from "../schema/users.js";

type BinderExecutor =
  typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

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
 * The session a pending proposal filed with none belongs to, and why, or null
 * when it cannot be bound. The person's open Pod care session is read on the
 * caller's `executor`; only opening one goes to the binder (on the pool).
 */
export async function bindProposalSession(
  input: { subjectUserId?: string | null; agentUserId?: string | null },
  executor: BinderExecutor
): Promise<{ sessionId: string; cause: ProposalBindCause } | null> {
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
  const open = binder;
  const cause: ProposalBindCause = input.agentUserId
    ? "agent-unsessioned"
    : "system-scan";
  try {
    const userId = await floorHuman(input.subjectUserId, executor);
    if (!userId) {
      logger.warn(
        { subjectUserId: input.subjectUserId ?? null },
        "no person to bind a proposal's session to: filed with none"
      );
      return null;
    }
    const [care] = await executor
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
    if (care) return { sessionId: care.id, cause };
    const sessionId = await binding.run(true, () =>
      open({
        ...(input.agentUserId ? { agentUserId: input.agentUserId } : {}),
        userId,
        cause,
      })
    );
    return { sessionId, cause };
  } catch (err) {
    logger.error(
      { err, subjectUserId: input.subjectUserId ?? null, cause },
      "binding a proposal to a session failed: filed with none"
    );
    return null;
  }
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
