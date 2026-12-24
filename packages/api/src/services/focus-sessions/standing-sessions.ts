/**
 * STANDING SESSIONS — the sessions that stay open to hold asks that have no
 * session of their own (founder decision 36d5d901, D1).
 */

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
  const { db, focusSessions, users, and, eq, inArray, desc, drizzleSql } =
    await import("@synap/database");
  const { IN_FLIGHT_SESSION_STATUSES } = await import("./session-statuses.js");
  const clientKey = standingAsksClientKey(input.agentUserId, input.userId);
  const [open] = await db
    .select({ id: focusSessions.id })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.userId, input.userId),
        inArray(focusSessions.status, [...IN_FLIGHT_SESSION_STATUSES]),
        drizzleSql`${focusSessions.metadata} ->> 'clientKey' = ${clientKey}`
      )
    )
    // SESSION-KIND-LENS-EXEMPT: one row by its asker's marker, not a list door.
    .orderBy(desc(focusSessions.startedAt))
    .limit(1);
  if (open) return { status: "ok", sessionId: open.id };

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
