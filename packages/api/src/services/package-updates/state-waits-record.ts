/**
 * Carrying a "this state waits for an update" refusal to a Hub REST body.
 * Same mechanism as the limit block (`access-requests/limit-enhance.ts`): the
 * producer (`mapDbError` in `trpc.ts`) records the refusal it answered; the one
 * Hub middleware (`_middleware/state-waits-code.ts`) adds the machine code to
 * the 4xx body whose words carry that sentence. No Hub route re-derives it.
 */
import { AsyncLocalStorage } from "node:async_hooks";

/** One refusal answered during a request: its words, its code and its link. */
export interface StateWaitsRecord {
  readonly message: string;
  readonly code: string;
  readonly reviewUrl?: string;
}

const sink = new AsyncLocalStorage<StateWaitsRecord[]>();

/** Run `fn` collecting every refusal answered under it. */
export function runCollectingStateWaits<T>(
  records: StateWaitsRecord[],
  fn: () => T
): T {
  return sink.run(records, fn);
}

/** Record a refusal answered during this request (no-op outside one). */
export function recordStateWaits(record: StateWaitsRecord): void {
  sink.getStore()?.push(record);
}
