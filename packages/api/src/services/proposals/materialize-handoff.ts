/**
 * The hand-over of an approved write to the materializer's queue. The event
 * hook sends the job on its own (`setup-event-broadcasting.ts`), so whoever
 * says yes could not tell that nothing had been queued. The hook leaves its
 * sending here; the approval waits for it before the request reads approved.
 */
const sending = new Map<string, Promise<unknown>>();

/** The hook: the job of this event is being sent. */
export function noteHandoff(eventId: string, job: Promise<unknown>): void {
  // Read by `handoffOf`; never an unhandled rejection of its own.
  job.catch(() => undefined);
  sending.set(eventId, job);
}

/**
 * The approval: throws when this event's job could not be queued. Finds nothing,
 * and passes, when no hook noted the event: the hook notes it while the event
 * is being written, so before the approval can ask.
 */
export async function handoffOf(eventId: string): Promise<void> {
  const job = sending.get(eventId);
  sending.delete(eventId);
  await job;
}
