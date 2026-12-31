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
