/**
 * STANDING SESSIONS — the sessions that stay open to hold asks that have no
 * session of their own (founder decision 36d5d901, D1): one "Asks from
 * <agent>" per agent, and one "Pod care" per person for what the pod proposes
 * on its own (scanners, connect, installs, recommendations).
 */

/** Why an ask or proposal is being filed. */
export type AskCause =
  | "ask"
  | "system-scan"
  | "connect"
  | "install"
  | "recommendation"
  | "automation"
  | "member-request"
  | "agent-unsessioned";

/**
 * The client key that marks an asker's STANDING asks session. Never a
 * request's client key (those are `key:` / `agent:` / `channel:` / per-call),
 * so the session attracts none of the asker's other writes, and it is never
 * the "one unclaimed open session" every other conversation would fall into
 * (`resolveWorkSession` rung 3 reads only sessions with no client key).
 */
export function standingAsksClientKey(
  agentUserId: string | undefined,
  userId: string
): string {
  return agentUserId ? `asks:agent:${agentUserId}` : `asks:person:${userId}`;
}

/**
 * The person's in-flight session carrying this standing marker, newest first.
 * `database` lets the start door re-read inside its locked insert.
 */
export async function findStandingSession(
  userId: string,
  clientKey: string,
  database?: typeof import("@synap/database").db
): Promise<typeof import("@synap/database").focusSessions.$inferSelect | null> {
  const { db, focusSessions, and, eq, inArray, desc, drizzleSql } =
    await import("@synap/database");
  const { IN_FLIGHT_SESSION_STATUSES } = await import("./session-statuses.js");
  const [open] = await (database ?? db)
    .select()
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.userId, userId),
        inArray(focusSessions.status, [...IN_FLIGHT_SESSION_STATUSES]),
        drizzleSql`${focusSessions.metadata} ->> 'clientKey' = ${clientKey}`
      )
    )
    // SESSION-KIND-LENS-EXEMPT: one row by its standing marker, not a list door.
    .orderBy(desc(focusSessions.startedAt))
    .limit(1);
  return open ?? null;
}

/**
 * The asker's ONE standing "Asks from <agent>" session: its open one, else a
 * new one (no criteria asked of the caller — its deliverables ARE the asks).
 *
 * Why one per asker, not one per ask (effects review ef0d7294 §0.5): a
 * `session.needs_you` push is deduped per SESSION (6 h), and attribution
 * declines when several sessions are open, so a fresh session per call would
 * be a fresh push per call. One standing session keeps an outside AI's asks in
 * one place and under one dedupe window.
 */
export async function openStandingAskSession(input: {
  userId: string;
  agentUserId?: string;
}): Promise<
  | { status: "ok"; sessionId: string }
  | { status: "proposed"; proposalId: string; reviewUrl?: string }
> {
  const clientKey = standingAsksClientKey(input.agentUserId, input.userId);
  const open = await findStandingSession(input.userId, clientKey);
  if (open) return { status: "ok", sessionId: open.id };

  const { db, users, eq } = await import("@synap/database");
  const [asker] = input.agentUserId
    ? await db
        .select({ name: users.name })
        .from(users)
        .where(eq(users.id, input.agentUserId))
        .limit(1)
    : [];
  const name = asker?.name?.trim() || (input.agentUserId ? "an agent" : "you");
  const { createFocusSession } = await import("./create-session.js");
  const created = await createFocusSession({
    userId: input.userId,
    agentUserId: input.agentUserId,
    title: `Asks from ${name}`,
    goal: `Answer what ${name} asks you`,
    // Its deliverables are the asks themselves: no NO_CRITERIA refusal.
    requireCriteria: false,
    clientKey,
    // Never turn a conversation's write receipt into the asks session.
    adoptAutoOpened: false,
    // The marker lookup above IS the dedupe: the goal twin check matches by
    // goal text, so two agents with one display name would share a session.
    forceCreate: true,
  });
  if (created.status === "proposed") {
    return {
      status: "proposed",
      proposalId: created.proposalId,
      ...(created.reviewUrl ? { reviewUrl: created.reviewUrl } : {}),
    };
  }
  return { status: "ok", sessionId: created.session.id };
}

/**
 * The client key that marks a person's standing Pod care session. Like the
 * asks key, never a request's client key.
 */
export function podCareClientKey(userId: string): string {
  return `care:person:${userId}`;
}

/** The owner's own governance rule holds the Pod care session's start. */
export class PodCareHeldError extends Error {
  constructor(readonly proposalId: string) {
    super(
      `The Pod care session could not be opened: a governance rule holds it as proposal ${proposalId}.`
    );
    this.name = "PodCareHeldError";
  }
}

/**
 * The person's ONE standing "Pod care" session: its open one, else a new one.
 *
 * It is the POD's write on the person's behalf, so it is started OUTSIDE any
 * request context: a caller inside an agent's request must not turn it into
 * that agent's write (ambient acting agent, key grant). With no agent and no
 * space the start is granted; only the owner's own governance rule on
 * `focus_session.create` can hold it, and then this THROWS (never a null).
 */
export async function podCareSession(
  userId: string
): Promise<{ sessionId: string; created: boolean }> {
  const clientKey = podCareClientKey(userId);
  const open = await findStandingSession(userId, clientKey);
  if (open) return { sessionId: open.id, created: false };

  const { runOutsideRequestContext } = await import("@synap/database");
  const { createFocusSession } = await import("./create-session.js");
  const result = await runOutsideRequestContext(() =>
    createFocusSession({
      userId,
      title: "Pod care",
      goal: "Review what the pod proposes on its own",
      clientKey,
      standing: "pod-care",
      // Two concurrent callers: the second gets the first's row as `deduped`.
      oneOpenPerClientKey: true,
      adoptAutoOpened: false,
      // The marker is the dedupe, never the goal's text.
      forceCreate: true,
    })
  );
  if (result.status === "proposed") {
    throw new PodCareHeldError(result.proposalId);
  }
  return {
    sessionId: result.session.id,
    created: result.status === "created",
  };
}

/**
 * The session an ask or proposal belongs to when it has none of its own.
 * Never null. An agent's `ask` goes to its OPEN Asks session when it has one
 * (found only: opening one is gated and may propose); everything else goes to
 * the person's Pod care session.
 */
export async function sessionForAsk(input: {
  agentUserId?: string;
  userId: string;
  cause: AskCause;
}): Promise<{
  sessionId: string;
  standing: "asks" | "pod-care";
  created: boolean;
}> {
  if (input.cause === "ask" && input.agentUserId) {
    const asks = await findStandingSession(
      input.userId,
      standingAsksClientKey(input.agentUserId, input.userId)
    );
    if (asks) return { sessionId: asks.id, standing: "asks", created: false };
  }
  return { ...(await podCareSession(input.userId)), standing: "pod-care" };
}
