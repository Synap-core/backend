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
