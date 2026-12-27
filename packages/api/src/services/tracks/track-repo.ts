/**
 * The ONE construction of `TrackRepository` in the api — shared by the tracks
 * service and the stage gate's track adapter (`services/playbooks/stage-gate.ts`),
 * which cannot import the service without a cycle. Every `project_tracks` write
 * goes through the repository, so every one emits `track.update.completed`.
 *
 * Hookless `new EventRepository(sql)`, like every other track write: `track.*`
 * has no realtime mapping (see `__tripwires__/realtime-event-hooks.test.ts`,
 * whose REALTIME_REPO_CLASSES does not list it). If tracks gain a realtime
 * mapping, switch THIS line to the `eventRepository` singleton — once.
 */

import {
  EventRepository,
  TrackRepository,
  getDb,
  holdEchoes,
  sql,
  type HeldEchoes,
} from "@synap/database";

type TrackDb = Awaited<ReturnType<typeof getDb>>;

/** A goal write's open transaction, and what waits for its commit. */
export interface TrackWrite {
  tx: Parameters<Parameters<TrackDb["transaction"]>[0]>[0];
  /** Flushed by whoever opened `tx`, once it has committed. */
  held: HeldEchoes;
}

export async function trackRepository(): Promise<TrackRepository> {
  const db = await getDb();
  return new TrackRepository(db, new EventRepository(sql));
}

/** What a goal write holds back until its transaction commits. */
export function holdTrackEchoes(): HeldEchoes {
  return holdEchoes(new EventRepository(sql));
}

/** The repository on a goal write's transaction, its echo held to the commit. */
export function trackRepositoryIn(write: TrackWrite): TrackRepository {
  return new TrackRepository(write.tx, write.held.repo);
}

/**
 * Run a goal write in a transaction of its own, then what it held: the echo
 * first, so a delivery held after it (`dispatchOwed`) adopts it. A throw
 * leaves neither the write, nor its owed fact, nor its echo. Never call it
 * with a transaction open: pass that one on instead.
 */
export async function commitTrackWrite<T>(
  write: (w: TrackWrite) => Promise<T>
): Promise<T> {
  const held = holdTrackEchoes();
  const db = await getDb();
  const done = await db.transaction((tx) => write({ tx, held }));
  await held.flush();
  return done;
}
