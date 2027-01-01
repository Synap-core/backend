/**
 * Tell-other-rooms worker: one job per change of a thing or a document some
 * other room names, queued by the `tell_other_rooms` rule effect.
 *
 * Its own queue: who may read the thing is asked for everybody in every room
 * that names it, which must not hold the reactions queue. The work is api-side
 * (`services/reactions/tell-other-rooms.ts`), through the slot below. A failure
 * throws, so pg-boss retries: each line's id comes from the fact and the room,
 * and a retry posts only the lines that are missing.
 */
import type PgBoss from "pg-boss";
import type { NamedItem } from "../utils/rooms-naming.js";

export const TELL_OTHER_ROOMS_QUEUE = "tell-other-rooms";

export interface TellOtherRoomsJob extends NamedItem {
  /** The change: what each line's id is made from. */
  factId: string;
  /** The session it was made in, whose own room already knows. */
  sessionId: string | null;
}

type TellOtherRoomsRunner = (job: TellOtherRoomsJob) => Promise<unknown>;

let runner: TellOtherRoomsRunner | null = null;

/** Filled by apps/api at boot. */
export function registerTellOtherRoomsRunner(fn: TellOtherRoomsRunner): void {
  runner = fn;
}

export async function handleTellOtherRooms(
  job: Pick<PgBoss.Job<TellOtherRoomsJob>, "data">
): Promise<void> {
  if (!runner) throw new Error("tell-other-rooms: no runner registered");
  await runner(job.data);
}
