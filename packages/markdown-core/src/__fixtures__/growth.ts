/**
 * How the work grows with its input, for a reader that must go over a page
 * once whatever is in it. The same work is done on an input and on one eight
 * times as large: read once, it costs about eight times as much; a scan inside
 * a scan costs sixty-four times. A slow or busy machine slows both alike, so
 * it is measured against itself and never against the clock, and in processor
 * time: waiting for a turn is not work.
 */

const TIMES = 8;
/** Between 8 (once) and 64 (a scan in a scan), as far from one as the other. */
const TOO_MUCH = 22;
/** Less than this says nothing: a scan in a scan of a whole page takes far more. */
const NOTHING_MS = 500;
/** Memory cleared in the middle can double a short measure, not a long one. */
const SURE_MS = 3_000;
const TRIES = 3;

/** A test that uses this is slow only when the machine is: the runner's own limit is no measure. */
export const GROWTH_TEST_MS = 120_000;

function costOf(work: () => void): number {
  const from = process.cpuUsage();
  work();
  const { user, system } = process.cpuUsage(from);
  return (user + system) / 1_000;
}

function growsAsRead(small: () => void, large: () => void): boolean {
  for (let i = 0; i < TRIES; i += 1) {
    const little = costOf(small);
    const much = costOf(large);
    if (much < NOTHING_MS || much / Math.max(little, 1) < TOO_MUCH) return true;
    if (much > SURE_MS) return false;
  }
  return false;
}

/**
 * Whether `work` goes over its input once, up to `size`. The sizes go up, so a
 * scan in a scan is found while it still takes seconds. Making the inputs is
 * not part of what is measured.
 */
export function readsOnce<T>(
  inputOf: (size: number) => T,
  work: (input: T) => void,
  size: number
): boolean {
  const sizes = [3, 2, 1, 0].map((n) => Math.floor(size / TIMES ** n));
  const inputs = sizes.map(inputOf);
  return inputs.slice(1).every((large, i) =>
    growsAsRead(
      () => work(inputs[i]!),
      () => work(large)
    )
  );
}
