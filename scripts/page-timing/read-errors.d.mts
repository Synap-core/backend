/** Types for read-errors.mjs (failed pod reads of a timed page). */
export interface ReadError {
  /** The call's place in the batch; null = the body as a whole. */
  call: number | null;
  message: string;
}
export interface ReadState {
  failedReads: string[];
  /** Pod reads asked and not finished yet. */
  open: Set<{ url(): string }>;
  /** The context is closing: a body lost now is ours, not the pod's. */
  closed?: boolean;
}
export function readErrors(body: string): ReadError[];
export function watchReads(
  page: { on(event: string, listener: (arg: never) => void): unknown },
  state: ReadState
): void;
export function settleReads(state: ReadState, ms: number): Promise<string[]>;
export interface RunResult {
  status: "ok" | "timeout" | "error" | "no-signal";
  ms?: number;
  error?: string;
}
export function judgeRun(
  out: RunResult,
  found: { violations: string[]; failedReads: string[]; unread: string[] }
): RunResult & { unreadBodies: number };
