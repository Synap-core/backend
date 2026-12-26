/**
 * WHERE AN ASK WITH NO SESSION OF ITS OWN IS FILED: the two reads of the ladder
 * that `synap_ask_person` and a room question (`slotless-room-question.ts`)
 * share. The last rung, the asker's standing session, is
 * `openStandingAskSession` (`standing-sessions.ts`).
 */
import type { ExpectedOutput } from "@synap/playbooks";

/**
 * The session bound to THIS caller (its conversation's own, else its write
 * receipt), or null. NEVER the person's one unclaimed open session
 * (`resolveWorkSession` rung 3): that is unrelated work for an outside AI.
 * Always in flight (`findClientSession`).
 */
export async function findBoundAskSession(
  userId: string,
  agentUserId: string | undefined
): Promise<string | null> {
  const [{ findClientSession }, { requestClientKey }] = await Promise.all([
    import("@synap/database"),
    import("./resolve-work-session.js"),
  ]);
  const clientKey = requestClientKey(agentUserId);
  const bound = clientKey ? await findClientSession(userId, clientKey) : null;
  return bound?.id ?? null;
}

/**
 * A room that is not the session's own holds a card of one of its asks: kept on
 * `metadata.askRooms`, which the room projector reads beside the session's room.
 */
export async function rememberAskRoom(
  sessionId: string,
  channelId: string
): Promise<void> {
  const { db, focusSessions, eq, drizzleSql } = await import("@synap/database");
  const rooms = drizzleSql`coalesce(${focusSessions.metadata} -> 'askRooms', '[]'::jsonb)`;
  await db
    .update(focusSessions)
    .set({
      metadata: drizzleSql`jsonb_set(coalesce(${focusSessions.metadata}, '{}'::jsonb), '{askRooms}', (${rooms} - ${channelId}::text) || jsonb_build_array(${channelId}::text), true)`,
    })
    .where(eq(focusSessions.id, sessionId));
}

/**
 * The OPEN ask this agent filed with `dedupeKey`, on any open session of the
 * person's, or null. EXACT in SQL — the session holds a slot that is owed
 * (`owedSlotPredicateIn`, THE owed-slot predicate), unanswered, asked by this
 * agent, with this key — so no page window can hide it; the slot is then
 * picked in TypeScript with the same rule (`isOwedSlot`). An answered, done or
 * withdrawn ask is never reopened.
 */
export async function findDedupedAsk(input: {
  userId: string;
  agentUserId: string;
  dedupeKey: string;
}): Promise<{ sessionId: string; slot: ExpectedOutput } | null> {
  const {
    db,
    focusSessions,
    and,
    eq,
    inArray,
    desc,
    drizzleSql,
    owedSlotPredicateIn,
  } = await import("@synap/database");
  const { OPEN_SESSION_STATUSES } = await import("./session-statuses.js");
  const { isOwedSlot } = await import("./owed-outputs.js");
  const [row] = await db
    .select({ id: focusSessions.id, outputs: focusSessions.expectedOutputs })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.userId, input.userId),
        inArray(focusSessions.status, [...OPEN_SESSION_STATUSES]),
        drizzleSql`EXISTS (
          SELECT 1 FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(${focusSessions.expectedOutputs}) = 'array'
                 THEN ${focusSessions.expectedOutputs}
                 ELSE '[]'::jsonb END
          ) AS slot
          WHERE ${owedSlotPredicateIn(focusSessions.expectedOutputs)}
            AND slot->>'askedBy' = ${input.agentUserId}
            AND slot->'ask'->>'dedupeKey' = ${input.dedupeKey}
            AND slot->'answer' IS NULL
        )`
      )
    )
    // SESSION-KIND-LENS-EXEMPT: a dedupe lookup by the asker's own key, not a
    // list door — the open session holding THIS agent's ask, whatever its kind.
    .orderBy(desc(focusSessions.updatedAt))
    .limit(1);
  if (!row) return null;
  const outputs = Array.isArray(row.outputs)
    ? (row.outputs as ExpectedOutput[])
    : [];
  const slot = outputs.find(
    (o) =>
      o?.askedBy === input.agentUserId &&
      o.ask?.dedupeKey === input.dedupeKey &&
      o.answer === undefined &&
      isOwedSlot(o, outputs)
  );
  return slot ? { sessionId: row.id, slot } : null;
}
