/**
 * In-process wake-ups for host jobs (Libraries P3, founder decision D4: a
 * computer library's read waits up to 10 s for its answer).
 *
 *   queued   ← `queueRecipeRun` inserted a job for this computer: an empty
 *              lease the computer holds open (`waitSeconds`) leases it now.
 *   finished ← `finishHostJob` closed this job: a caller waiting for a read
 *              recipe's answer (`awaitHostVerbRun`) reads it now.
 *
 * A signal is a HINT, never the truth: every waiter re-reads the row, and
 * every wait also re-checks on a short tick, so a job queued or finished by
 * another process (a second API replica, the jobs worker) is seen within a
 * tick. Nothing is lost when no one listens.
 */
import { EventEmitter } from "node:events";

const bus = new EventEmitter();
// One listener per waiting lease or read: never a leak warning for a busy pod.
bus.setMaxListeners(0);

const queuedKey = (machineUserId: string) => `queued:${machineUserId}`;
const finishedKey = (jobId: string) => `finished:${jobId}`;

/** A job for this computer was queued. */
export function signalHostJobQueued(machineUserId: string): void {
  bus.emit(queuedKey(machineUserId));
}

/** This job was closed (done, failed, stopped). */
export function signalHostJobFinished(jobId: string): void {
  bus.emit(finishedKey(jobId));
}

/**
 * Resolves on the first of: the signal, `ms` elapsed, the abort. Answers
 * whether the signal came. Never rejects.
 */
function waitFor(
  key: string,
  ms: number,
  signal?: AbortSignal
): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal?.aborted || ms <= 0) return resolve(false);
    let done = false;
    const finish = (signalled: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      bus.off(key, onSignal);
      signal?.removeEventListener("abort", onAbort);
      resolve(signalled);
    };
    const onSignal = () => finish(true);
    const onAbort = () => finish(false);
    const timer = setTimeout(() => finish(false), ms);
    bus.once(key, onSignal);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Wait until a job for this computer is queued, or `ms`, or the abort. */
export function waitForHostJobQueued(
  machineUserId: string,
  ms: number,
  signal?: AbortSignal
): Promise<boolean> {
  return waitFor(queuedKey(machineUserId), ms, signal);
}

/** Wait until this job is closed, or `ms`, or the abort. */
export function waitForHostJobFinished(
  jobId: string,
  ms: number,
  signal?: AbortSignal
): Promise<boolean> {
  return waitFor(finishedKey(jobId), ms, signal);
}
