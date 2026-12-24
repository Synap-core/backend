/**
 * The room projector, delivered inline, for suites that test a DOOR rather
 * than the outbox: each owed fact not yet delivered is handed to the real
 * reactor, in order, as the outbox would after the commit. A suite that mocks
 * `needs-you-raised.js` owes no needs-you fact, so it passes the sessions its
 * doors handed something over on (`handedOff`, drained here).
 */
import { roomAskProjectorReactor } from "../services/focus-sessions/room-projector.js";

type Query = <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;

export function roomProjectorInline(query: Query, handedOff: string[] = []) {
  // By id, not `seq`: the PGlite DDL has no serial, so `seq` reads null.
  const delivered = new Set<string>();
  const run = async (
    subjectType: string,
    action: string,
    subjectId: string,
    data: Record<string, unknown>
  ) => {
    const payload = { subjectType, action, subjectId, userId: "", data };
    if (!roomAskProjectorReactor.match!(payload)) return;
    await roomAskProjectorReactor.handler(payload, {} as never);
  };
  return async function deliver(): Promise<void> {
    const { rows } = await query<{
      id: string;
      type: string;
      subject_key: string;
    }>(`select id, type, subject_key from event_outbox order by created_at`);
    for (const row of rows) {
      if (delivered.has(row.id)) continue;
      delivered.add(row.id);
      const [subjectType, action] = row.type.split(".");
      const subjectId = row.subject_key.slice(row.subject_key.indexOf(":") + 1);
      await run(subjectType!, action!, subjectId, {});
    }
    // A slot's or a session's status move is owed on the transition outbox.
    const moves = await query<{
      transition_id: string;
      transition: { subjectType: string; subjectId: string };
    }>(`select transition_id, transition from lifecycle_transition_outbox`);
    for (const move of moves.rows) {
      if (delivered.has(move.transition_id)) continue;
      delivered.add(move.transition_id);
      const { subjectType, subjectId } = move.transition;
      await run(subjectType, "transition", subjectId, {});
    }
    for (const sessionId of handedOff.splice(0)) {
      await run("focus_session", "needs_you_raised", sessionId, {});
    }
  };
}
