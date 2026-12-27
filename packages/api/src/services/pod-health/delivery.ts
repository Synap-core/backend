/**
 * Is what happened being handled on time? One read over the pod's four
 * delivery lanes: the three outboxes (what is due is the outbox engine's own
 * definition) and the `reactions` queue. Each lane is read alone: a failed
 * one is `read: false`, never zero. And the one act on what was given up on:
 * put it back for another try.
 */

import { createLogger } from "@synap-core/core";
import {
  db,
  drizzleSql,
  readEventOutboxBacklog,
  readInboundDeliveryBacklog,
  readTransitionOutboxBacklog,
  putBackGivenUpInboundDeliveries,
  putBackParkedEvents,
  OUTBOX_SWEEP_GRACE_SECONDS,
  type OutboxBacklog,
} from "@synap/database";
import { WEEK_MS } from "@synap-core/types/time";
import { getBoss } from "@synap/jobs";
import { REACTIONS_QUEUE } from "@synap/jobs/workers/reactions.js";
import { rowsOf } from "../../utils/execute-rows.js";
import { readableEventType } from "../event-outbox/parked-events-signal.js";

const logger = createLogger({ module: "pod-health-delivery" });

/** The sweepers run every minute: two passes missed is no longer normal. */
export const DELIVERY_LATE_SECONDS = 2 * 60;
/** Ten sweeps have passed it by: it is not going to clear on its own soon. */
export const DELIVERY_STUCK_SECONDS = 10 * 60;
/** Counting and putting back stop here, so an outage never makes either heavy. */
export const DELIVERY_COUNT_CAP = 1000;
/**
 * Something given up on marks the pod stuck while the newest is this recent
 * (as long as a finished job is kept). Older ones are still said, not alarmed.
 */
export const DELIVERY_GIVEN_UP_STUCK_MS = WEEK_MS;

export type DeliveryState = "on_time" | "late" | "stuck" | "unknown";
export type DeliveryLaneId =
  "events" | "status_changes" | "incoming" | "follow_ups";

export type DeliveryLane =
  | { lane: DeliveryLaneId; read: false }
  | {
      lane: DeliveryLaneId;
      read: true;
      waiting: number;
      oldestWaitingSeconds: number | null;
      retrying: number;
      oldestRetryingSeconds: number | null;
      parked: number;
      newestParked: { type: string | null; at: string } | null;
    };

export function gaveUpRecently(
  lanes: readonly DeliveryLane[],
  now: number = Date.now()
): boolean {
  return lanes.some(
    (l) =>
      l.read &&
      l.newestParked !== null &&
      now - Date.parse(l.newestParked.at) < DELIVERY_GIVEN_UP_STUCK_MS
  );
}

/**
 * The worst thing known wins; a lane that could not be read only matters when
 * nothing worse is known, and then nothing is called on time.
 */
export function deliveryState(
  lanes: readonly DeliveryLane[],
  now: number = Date.now()
): DeliveryState {
  const read = lanes.flatMap((l) => (l.read ? [l] : []));
  const oldest = Math.max(
    0,
    ...read.flatMap((l) => [
      l.oldestWaitingSeconds ?? 0,
      l.oldestRetryingSeconds ?? 0,
    ])
  );
  if (gaveUpRecently(lanes, now) || oldest >= DELIVERY_STUCK_SECONDS)
    return "stuck";
  if (oldest >= DELIVERY_LATE_SECONDS) return "late";
  return read.length < lanes.length || lanes.length === 0
    ? "unknown"
    : "on_time";
}

/**
 * The `reactions` pg-boss queue, its own partition. Waiting and retrying use
 * `job_i5` (name, start_after; unfinished jobs). Given-up jobs have no index:
 * the read scans the partition, which holds 7 days of finished jobs.
 */
async function readReactionsBacklog(): Promise<OutboxBacklog> {
  const result = await db.execute(drizzleSql`
    WITH waiting AS (
      SELECT created_on FROM pgboss.job
      WHERE name = ${REACTIONS_QUEUE} AND state < 'active'
        AND start_after < now() - make_interval(secs => ${OUTBOX_SWEEP_GRACE_SECONDS})
      ORDER BY start_after LIMIT ${DELIVERY_COUNT_CAP}
    ), retrying AS (
      SELECT created_on FROM pgboss.job
      WHERE name = ${REACTIONS_QUEUE} AND state < 'active'
        AND state = 'retry' AND start_after >= now()
      ORDER BY start_after LIMIT ${DELIVERY_COUNT_CAP}
    ), parked AS (
      SELECT completed_on FROM pgboss.job
      WHERE name = ${REACTIONS_QUEUE} AND state = 'failed'
      ORDER BY completed_on DESC LIMIT ${DELIVERY_COUNT_CAP}
    )
    SELECT
      (SELECT count(*) FROM waiting)::int AS waiting,
      (SELECT floor(extract(epoch from (now() - min(created_on)))) FROM waiting)::int AS waiting_age,
      (SELECT count(*) FROM retrying)::int AS retrying,
      (SELECT floor(extract(epoch from (now() - min(created_on)))) FROM retrying)::int AS retrying_age,
      (SELECT count(*) FROM parked)::int AS parked,
      (SELECT floor(extract(epoch from max(completed_on))) FROM parked)::float8 AS parked_epoch
  `);
  const [row] = rowsOf<Record<string, unknown>>(result);
  if (!row) throw new Error("reactions backlog: no row");
  const n = (v: unknown) => (v == null ? null : Number(v));
  const parkedEpoch = n(row.parked_epoch);
  return {
    waiting: Number(row.waiting),
    oldestWaitingSeconds: n(row.waiting_age),
    retrying: Number(row.retrying),
    oldestRetryingSeconds: n(row.retrying_age),
    parked: Number(row.parked),
    newestParked:
      parkedEpoch === null
        ? null
        : { type: null, at: new Date(parkedEpoch * 1000) },
  };
}

async function readLane(
  lane: DeliveryLaneId,
  read: () => Promise<OutboxBacklog>,
  typeWords: (type: string) => string = (type) => type
): Promise<DeliveryLane> {
  try {
    const { newestParked, ...counts } = await read();
    return {
      lane,
      read: true,
      ...counts,
      newestParked: newestParked && {
        type: newestParked.type && typeWords(newestParked.type),
        at: newestParked.at.toISOString(),
      },
    };
  } catch (err) {
    logger.warn({ err, lane }, "delivery health: this lane was not read");
    return { lane, read: false };
  }
}

export async function readDeliveryHealth(): Promise<{
  state: DeliveryState;
  gaveUpRecently: boolean;
  countCap: number;
  lanes: DeliveryLane[];
}> {
  const lanes = await Promise.all([
    readLane(
      "events",
      () => readEventOutboxBacklog(db, DELIVERY_COUNT_CAP),
      readableEventType
    ),
    readLane("status_changes", () =>
      readTransitionOutboxBacklog(db, DELIVERY_COUNT_CAP)
    ),
    readLane("incoming", () =>
      readInboundDeliveryBacklog(db, DELIVERY_COUNT_CAP)
    ),
    readLane("follow_ups", readReactionsBacklog),
  ]);
  return {
    state: deliveryState(lanes),
    gaveUpRecently: gaveUpRecently(lanes),
    countCap: DELIVERY_COUNT_CAP,
    lanes,
  };
}

/**
 * pg-boss's own retry of failed jobs (one more attempt each); it writes the
 * queue, this only reads which jobs failed, oldest first. A job sent again
 * more than a day after its fact runs only the rules that had failed
 * (`handleReactions`).
 */
async function retryFailedReactions(): Promise<number> {
  const result = await db.execute(drizzleSql`
    SELECT id FROM pgboss.job
    WHERE name = ${REACTIONS_QUEUE} AND state = 'failed'
    ORDER BY completed_on LIMIT ${DELIVERY_COUNT_CAP}
  `);
  const ids = rowsOf<{ id: string }>(result).map((r) => r.id);
  if (ids.length > 0) await getBoss().retry(REACTIONS_QUEUE, ids);
  return ids.length;
}

/**
 * Put back what was given up on, at most the cap per lane. Nothing is
 * delivered here: the sweepers and the queue do. Status changes are never
 * given up on. A lane that could not be put back is named in `failed`.
 */
export async function retryGivenUpDeliveries(): Promise<{
  putBack: Record<"events" | "incoming" | "follow_ups", number>;
  failed: DeliveryLaneId[];
}> {
  const putBack = { events: 0, incoming: 0, follow_ups: 0 };
  const failed: DeliveryLaneId[] = [];
  const acts = {
    events: () => putBackParkedEvents(db, DELIVERY_COUNT_CAP),
    incoming: () => putBackGivenUpInboundDeliveries(db, DELIVERY_COUNT_CAP),
    follow_ups: retryFailedReactions,
  };
  for (const lane of Object.keys(acts) as Array<keyof typeof acts>) {
    try {
      putBack[lane] = await acts[lane]();
    } catch (err) {
      logger.warn({ err, lane }, "delivery retry: this lane was not put back");
      failed.push(lane);
    }
  }
  return { putBack, failed };
}
