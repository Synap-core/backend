/**
 * What a list step says to the OWNER of its automation about what it left out:
 * how many records it asks for that they may read and that are kept in spaces
 * the step does not look at (`countNotListed`). Merged into the step row's
 * `resolved_inputs`, never into its output: later steps repeat an output, and
 * the space reads it. The one door for a run's content
 * (@synap/api `services/runs/run-content.ts`) turns it into words for the
 * owner and takes it out for everybody else.
 *
 * The value is the number, or null when it could not be counted.
 */
export const NOT_LISTED_KEY = "__notListed";

/**
 * Beside it, under its own key: how many records the step found where it
 * looks, that its owner may read, and that it left out because not everybody
 * who reads the run may (`countNotShared`, the record twin of a conversation
 * left out). Same rule: for the owner alone, never in the output.
 */
export const NOT_SHARED_KEY = "__notShared";

/**
 * How a step hands its executor what it left out because not everybody who
 * reads the run may read it, beside its output and never in it: a symbol
 * key, which JSON leaves out, so the stored output, later steps and the
 * space never see it.
 */
const NOT_SHARED_COUNT = Symbol("notShared");

/** `output`, carrying `n` for its executor alone (nothing when 0). */
export function withNotShared<T extends object>(output: T, n: number): T {
  if (n > 0)
    Object.defineProperty(output, NOT_SHARED_COUNT, {
      value: n,
      enumerable: false,
    });
  return output;
}

/** What a step's output carries for its executor: 0 when nothing. */
export function notSharedOf(output: unknown): number {
  const n =
    output && typeof output === "object"
      ? (output as { [NOT_SHARED_COUNT]?: unknown })[NOT_SHARED_COUNT]
      : undefined;
  return typeof n === "number" ? n : 0;
}
