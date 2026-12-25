/**
 * WHERE an ask a caller files for the person lands — the ONE ladder behind
 * `synap_ask_person` and a question asked in a comment (`comments/ask-on-anchor.ts`),
 * first that applies:
 *   1. the open ask THIS agent filed earlier with the same `dedupeKey`
 *      (updated in place, never a second card);
 *   2. a session it names (its own, open), else the session bound to THIS
 *      caller (`findClientSession` on the request's client key: the session
 *      its conversation started, else its write receipt). NEVER the person's
 *      one unclaimed open session (`resolveWorkSession` rung 3): an outside
 *      AI's ask must not land in the person's unrelated work;
 *   3. the asker's ONE standing "Asks from <agent>" session (opened on its
 *      first ask, with no criteria asked of the caller): never one session
 *      per ask, which would escape the per-session push dedupe.
 */
import type { ExpectedOutput } from "@synap/playbooks";
import { isUuid } from "@synap-core/types/property-render";
import { openStandingAskSession } from "./standing-sessions.js";

/**
 * The OPEN ask this agent filed with `dedupeKey`, on any open session of the
 * person's, or null. EXACT in SQL — the session holds a slot that is owed
 * (`owedSlotPredicateIn`, THE owed-slot predicate), unanswered, asked by this
 * agent, with this key — so no page window can hide it; the slot is then
 * picked in TypeScript with the same rule (`isOwedSlot`). An answered, done or
 * withdrawn ask is never reopened.
 */
async function findDedupedAsk(input: {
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

export type AskSessionHome =
  | {
      status: "ok";
      sessionId: string;
      filedOn: "dedupe" | "named" | "conversation" | "standing";
      /** The deduped ask's key; absent otherwise. */
      slotKey?: string;
    }
  | { status: "refused"; error: string }
  /** Opening the standing session waits for the person: the caller's reply. */
  | { status: "proposed"; answer: Record<string, unknown> };

export async function resolveAskSession(input: {
  userId: string;
  agentUserId?: string;
  /** A session the caller names. */
  named?: string;
  /** The session the request verifiably runs in (ownership-checked). */
  verifiedSessionId?: string | null;
  dedupeKey?: string;
}): Promise<AskSessionHome> {
  const { userId, agentUserId, named, dedupeKey } = input;
  if (named && !isUuid(named)) {
    return {
      status: "refused",
      error: `sessionId must be a session UUID — NOTHING WAS FILED.`,
    };
  }
  let sessionId: string | undefined;
  let filedOn: "dedupe" | "named" | "conversation" | "standing";
  let slotKey: string | undefined;
  const deduped =
    agentUserId && dedupeKey
      ? await findDedupedAsk({ userId, agentUserId, dedupeKey })
      : null;
  if (deduped) {
    sessionId = deduped.sessionId;
    slotKey = deduped.slot.key;
    filedOn = "dedupe";
  } else if (named) {
    // The adapter resolved the named handle (`resolveSessionHandle`): one
    // the caller does not own is DROPPED there, and filing elsewhere would
    // put the person's answer where the caller never looks.
    if (input.verifiedSessionId !== named) {
      return {
        status: "refused",
        error: `Focus session ${named} is not one of yours — NOTHING WAS FILED. Omit sessionId to file it on your conversation's session or your standing asks session.`,
      };
    }
    sessionId = named;
    filedOn = "named";
  } else {
    // Only the session bound to THIS caller (its conversation's own, else
    // its write receipt) — never the adapter's rung-3 guess, the person's
    // one unclaimed open session, which is unrelated work for an outside AI.
    const [{ findClientSession }, { requestClientKey }] = await Promise.all([
      import("@synap/database"),
      import("./resolve-work-session.js"),
    ]);
    const clientKey = requestClientKey(agentUserId);
    const bound = clientKey ? await findClientSession(userId, clientKey) : null;
    if (bound) {
      sessionId = bound.id;
      filedOn = "conversation";
    } else {
      filedOn = "standing";
    }
  }

  // An ask on an ENDED session reaches nobody (pod finding 619aa1e3).
  if (sessionId && filedOn !== "dedupe") {
    const { db, focusSessions, and, eq } = await import("@synap/database");
    const { isTerminalSessionStatus } = await import("./session-statuses.js");
    const [row] = await db
      .select({ status: focusSessions.status })
      .from(focusSessions)
      .where(
        and(eq(focusSessions.id, sessionId), eq(focusSessions.userId, userId))
      )
      .limit(1);
    if (!row) {
      return {
        status: "refused",
        error: `Focus session ${sessionId} not found — NOTHING WAS FILED.`,
      };
    }
    if (isTerminalSessionStatus(row.status)) {
      if (filedOn === "named") {
        return {
          status: "refused",
          error: `Focus session ${sessionId} has ended (${row.status}): an ask there reaches nobody — NOTHING WAS FILED. Omit sessionId to file it on your standing asks session.`,
        };
      }
      sessionId = undefined;
      filedOn = "standing";
    }
  }

  if (!sessionId) {
    const standing = await openStandingAskSession({ userId, agentUserId });
    if (standing.status === "proposed") {
      return {
        status: "proposed",
        answer: {
          status: "proposed",
          filedOn,
          proposalId: standing.proposalId,
          reviewUrl: standing.reviewUrl,
          message:
            "Opening the session that holds your asks needs the person's approval first: nothing is in front of them yet, and your ask was NOT filed. Do not retry; ask again once it is approved, or name a session you own with sessionId.",
        },
      };
    }
    sessionId = standing.sessionId;
  }

  return {
    status: "ok",
    sessionId,
    filedOn,
    ...(slotKey ? { slotKey } : {}),
  };
}
