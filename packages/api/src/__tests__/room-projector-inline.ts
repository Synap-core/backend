/**
 * The room projector, delivered inline, for suites that test a DOOR rather
 * than the outbox: each owed fact not yet delivered is matched against the
 * built-in rules whose effect is `converge_asks` and, on a match, converged,
 * in order, as the reactions job would after the commit. A suite that mocks
 * `needs-you-raised.js` owes no needs-you fact, so it passes the sessions its
 * doors handed something over on (`handedOff`, drained here).
 */
import {
  BUILT_IN_REACTIONS,
  factReactionMatches,
  reactionMatches,
} from "@synap/jobs/utils/reactions.js";
import { projectRoomAsks } from "../services/focus-sessions/room-projector.js";

type Query = <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;

const RULES = BUILT_IN_REACTIONS.filter((r) => r.do.effect === "converge_asks");

const hearsFact = (type: string) =>
  RULES.some((r) => factReactionMatches(r, { type }));

const hearsMove = (subjectType: string) =>
  RULES.some((r) =>
    reactionMatches(r, {
      subjectType: subjectType as "slot",
      to: "",
      category: "active",
    })
  );

export function roomProjectorInline(query: Query, handedOff: string[] = []) {
  // By id, not `seq`: the PGlite DDL has no serial, so `seq` reads null.
  const delivered = new Set<string>();
  // A slot's subject id is `<session id>/<slot key>`.
  const converge = (subjectId: string) =>
    projectRoomAsks(subjectId.split("/")[0]!);
  return async function deliver(): Promise<void> {
    const { rows } = await query<{
      id: string;
      type: string;
      subject_key: string;
    }>(`select id, type, subject_key from event_outbox order by created_at`);
    for (const row of rows) {
      if (delivered.has(row.id)) continue;
      delivered.add(row.id);
      if (!hearsFact(row.type)) continue;
      await converge(row.subject_key.slice(row.subject_key.indexOf(":") + 1));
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
      if (hearsMove(subjectType)) await converge(subjectId);
    }
    for (const sessionId of handedOff.splice(0)) await converge(sessionId);
  };
}
