/**
 * WAIT BEFORE ASKING about an unverified fact. The sources that hold only a
 * shared secret are the fast ones; the same fact usually reaches the pod again,
 * verified, minutes later. Asked at once, 835 of 890 requests in 14 days were
 * withdrawn by that copy (counted on a live pod, 30 Dec 2026).
 *
 * So a fact something waits on opens ONE Wait (`waits`, origin
 * `unverified_fact`) per person and thing it is about, due after
 * {@link VERIFIED_COPY_WAIT_MS}:
 *  - a verified copy recorded meanwhile cancels it ({@link cancelWaitsToAsk}):
 *    nothing is filed, nobody is told;
 *  - due, its `ask_about_fact` effect judges the fact AGAIN and files the one
 *    request only when no verified copy is held and something still waits on it.
 *
 * Nothing here trusts the fact more: it still acts on nothing. A later claim
 * about the same thing (a forged time) joins the Wait that stands and never
 * moves its due time. The Wait is a row, so a restart loses nothing: the one
 * sweeper fires what came due.
 */
import {
  and,
  cancelWait,
  createWait,
  db,
  drizzleSql,
  eq,
  hasActingObservation,
  inArray,
  or,
  waits,
} from "@synap/database";
import { UNVERIFIED_FACT_WAIT_ORIGIN } from "@synap-core/types/waits";
import { MINUTE_MS } from "@synap-core/types/time";
import { createLogger } from "@synap-core/core";
import {
  acceptFactAbout,
  acceptFactTarget,
  lockAcceptFact,
} from "./accept-unverified-fact.js";

const logger = createLogger({ module: "wait-before-asking" });

/**
 * How long a verified copy is given. The slowest verified reporter is the gap
 * filler (`scripts/dev-pr-gap-filler.mjs`): it reads a change 10 minutes after
 * it closed, on a run every 10 minutes. MEASURED on a live pod, the 14 days to
 * 30 Dec 2026, from the request filed to its withdrawal by the verified copy:
 * 837 requests, median 10 min 11 s, p90 18:27, p99 20:15, one over 30 minutes.
 */
export const VERIFIED_COPY_WAIT_MS = 30 * MINUTE_MS;

/** What a fact must say to wait; the Wait stores the whole fact it is given. */
export interface FactToAskAbout {
  eventType: string;
  userId: string;
  eventId: string;
  factKey?: string | null;
  workspaceId?: string | null;
}

/** Does the person already hold a verified copy of this fact? */
export const hasVerifiedCopy = async (
  fact: Pick<FactToAskAbout, "factKey" | "userId">
): Promise<boolean> =>
  Boolean(fact.factKey) &&
  (await hasActingObservation(db, fact.factKey!, fact.userId));

/**
 * Open the Wait of this fact, or join the one already waiting on the same
 * thing. Returns its id; null when a verified copy already settled the fact.
 */
export async function waitToAsk(
  fact: FactToAskAbout,
  holdTarget: string | null,
  now: Date = new Date(),
  waitMs: number = VERIFIED_COPY_WAIT_MS
): Promise<string | null> {
  if (await hasVerifiedCopy(fact)) return null;
  const { about } = acceptFactAbout({
    factKey: fact.factKey ?? null,
    eventId: fact.eventId,
    type: fact.eventType,
    holdTarget,
  });
  return db.transaction(async (tx) => {
    // The due time is part of a Wait's unique key, so the index alone would
    // let each claim open its own: the lock and this read keep one.
    await lockAcceptFact(tx, fact.userId, about);
    const [standing] = await tx
      .select({ id: waits.id })
      .from(waits)
      .where(
        and(
          eq(waits.subjectType, "observation"),
          eq(waits.subjectId, about),
          eq(waits.subjectPart, fact.userId),
          eq(waits.origin, UNVERIFIED_FACT_WAIT_ORIGIN),
          eq(waits.state, "waiting")
        )
      )
      .limit(1);
    if (standing) return standing.id;
    const made = await createWait(
      tx,
      {
        userId: fact.userId,
        workspaceId: fact.workspaceId ?? null,
        subjectType: "observation",
        subjectId: about,
        // The subject names the thing, not whose claim it is: two people each
        // have their own Wait on it.
        subjectPart: fact.userId,
        until: {
          date: new Date(now.getTime() + waitMs).toISOString(),
        },
        then: { kind: "ask_about_fact", params: { fact } },
        origin: UNVERIFIED_FACT_WAIT_ORIGIN,
      },
      now
    );
    if (made.status === "invalid") throw new Error(made.message);
    return made.wait.id;
  });
}

/**
 * A verified copy of the fact is recorded: the Waits to ask this person about
 * it end, whatever time an unverified claim gave the same thing. Never throws:
 * it must not cost the fact (the due check reads the copy again).
 */
export async function cancelWaitsToAsk(input: {
  userId: string;
  factKey: string;
}): Promise<string[]> {
  const { userId, factKey } = input;
  try {
    const target = acceptFactTarget(factKey);
    const standing = await db
      .select({ id: waits.id })
      .from(waits)
      .where(
        and(
          eq(waits.subjectType, "observation"),
          eq(waits.subjectPart, userId),
          eq(waits.origin, UNVERIFIED_FACT_WAIT_ORIGIN),
          eq(waits.state, "waiting"),
          or(
            inArray(waits.subjectId, target ? [factKey, target] : [factKey]),
            // A fact with no time in its key waits under the hold it settles.
            drizzleSql`${waits.then}->'params'->'fact'->>'factKey' = ${factKey}`
          )
        )
      );
    const ended: string[] = [];
    for (const { id } of standing) {
      const r = await cancelWait(db, { id, outcomeCode: "verified_copy" });
      if (r.status === "settled") ended.push(id);
    }
    return ended;
  } catch (err) {
    logger.warn(
      { err, factKey },
      "wait before asking: ending the Waits of a verified fact failed (non-fatal)"
    );
    return [];
  }
}
