/**
 * A memo for a few seconds: the same question asked again inside `ttlMs`
 * shares the first answer (its promise, so calls made at once share one
 * read). A read that FAILED is not kept: the next ask reads again. At most
 * `max` keys are held; past it the oldest goes first.
 *
 * Built for the frame read door's project spaces (`callerProjectSpaces`):
 * one render of a project's map asks the same (caller, project) tens of
 * times within a second.
 */
export interface ShortMemo<T> {
  get(key: string, read: () => Promise<T>): Promise<T>;
  /** Forget everything (tests, and a change that must show at once). */
  clear(): void;
}

export function shortMemo<T>(
  ttlMs: number,
  max: number,
  now: () => number = Date.now
): ShortMemo<T> {
  const held = new Map<string, { at: number; value: Promise<T> }>();
  return {
    get(key, read) {
      const t = now();
      const hit = held.get(key);
      if (hit && t - hit.at < ttlMs) return hit.value;
      if (hit) held.delete(key);
      const value = read();
      held.set(key, { at: t, value });
      // A failed read is dropped (only if it is still this one).
      value.catch(() => {
        if (held.get(key)?.value === value) held.delete(key);
      });
      while (held.size > max) {
        const oldest = held.keys().next().value;
        if (oldest === undefined) break;
        held.delete(oldest);
      }
      return value;
    },
    clear() {
      held.clear();
    },
  };
}
