/**
 * AN EVENT'S END IS A WAIT, while a session is bound to it (event mode): origin
 * `event_end`, subject the event, until its `endDate`, then its session moves to
 * its `post` step (`eventEndWaitEffect`, api `event-end/run-event-end.ts`).
 *
 * Armed by the doors that bind a session to a thing: its birth
 * (`insertFocusSessionRow`) and a changed subject (`updateFocusSession`). An
 * end that moves is not written by one door, so the Wait names the end it was
 * armed on: fired on another one, it re-arms; the waits tick's `event_end`
 * coverage pass arms what is missing.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { createLogger } from "@synap-core/core";
import { isUuid } from "@synap-core/types/property-render";
import { EVENT_END_WAIT_ORIGIN } from "@synap-core/types/waits";
import type * as schema from "../../schema/index.js";
import { entities } from "../../schema/entities.js";
import { createWait, type CreateWaitResult } from "./waits-service.js";

const logger = createLogger({ module: "event-end-waits" });

type Db = PostgresJsDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Arm the end of the event a session is bound to. Nothing when the thing is no
 * event, has no end, or ended by `boundAt`: a session opened on an event that is
 * over works past it. Idempotent (`exists`). Never throws: a failure is logged
 * and rolls back its own savepoint only, never the caller's write.
 */
export async function armEventEndWait(
  db: Db | Tx,
  thingId: string,
  boundAt: Date,
  now: Date = new Date()
): Promise<CreateWaitResult | null> {
  if (!isUuid(thingId)) return null;
  try {
    return await (db as Db).transaction(async (tx) => {
      const [thing] = await tx
        .select({
          kind: entities.type,
          userId: entities.userId,
          workspaceId: entities.workspaceId,
          endDate: sql<string | null>`${entities.properties}->>'endDate'`,
        })
        .from(entities)
        .where(and(eq(entities.id, thingId), isNull(entities.deletedAt)))
        .limit(1);
      if (thing?.kind !== "event" || !thing.endDate) return null;
      if (!(Date.parse(thing.endDate) > boundAt.getTime())) return null;
      const r = await createWait(
        tx,
        {
          userId: thing.userId,
          workspaceId: thing.workspaceId,
          subjectType: "entity",
          subjectId: thingId,
          until: { date: thing.endDate },
          then: {
            kind: "advance_stage",
            params: { stage: "post", endDate: thing.endDate },
          },
          origin: EVENT_END_WAIT_ORIGIN,
        },
        now
      );
      if (r.status === "invalid") {
        logger.warn(
          { eventId: thingId, message: r.message },
          "event end: its date could not be armed"
        );
      }
      return r;
    });
  } catch (err) {
    logger.error(
      { err, eventId: thingId },
      "event end: arming failed (the coverage pass is the net)"
    );
    return null;
  }
}
