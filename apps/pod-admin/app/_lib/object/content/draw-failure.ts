/**
 * Why a renderer did not draw an object: the STEP that failed and its cause
 * (finding 43a76bdd). The headline stays one line ("Couldn’t draw this
 * view"); the step is one quiet line under it, and the cause (the pod's
 * error code and HTTP status, the frame's own message) sits behind
 * "Details". Pure: the reads, the frame and the drawing all speak it.
 *
 *   resolve   `renderers.status` failed or answered no status
 *   cell      `widgetDefinitions.get` failed (the cell's code)
 *   modules   the host modules (`renderers.hostModuleManifest`, then each
 *             module by its sha) failed or answered no usable set
 *   start     the frame never said it mounted, after its one retry
 *   stopped   the frame said it failed (`synap:error`), with its message
 *   context   what a frame that draws a space or a project is about
 *             (`surfaces.context`) could not be read, so it was not run
 */

export type DrawStep =
  "resolve" | "cell" | "modules" | "start" | "stopped" | "context";

export interface DrawFailure {
  step: DrawStep;
  /** The pod's error code (`INTERNAL_SERVER_ERROR`), when it gave one. */
  code?: string;
  /** The HTTP status of the failed read, when there was one. */
  httpStatus?: number;
  /** The frame's own words (`synap:error`): a detail, never the headline. */
  message?: string;
  /** The read answered, but not in a shape this page can use. */
  unusable?: boolean;
  /** How many starts the frame was given (`start`). */
  attempts?: number;
}

/** A tRPC error's `data`, as the client hands it (loosely typed on purpose). */
function errorData(
  error: unknown
): { code?: unknown; httpStatus?: unknown } | null {
  if (!error || typeof error !== "object") return null;
  const data = (error as { data?: unknown }).data;
  return data && typeof data === "object"
    ? (data as { code?: unknown; httpStatus?: unknown })
    : null;
}

/** A failed read at `step`, with the code and status the pod sent. */
export function readFailure(step: DrawStep, error: unknown): DrawFailure {
  const data = errorData(error);
  const code = typeof data?.code === "string" ? data.code : undefined;
  const httpStatus =
    typeof data?.httpStatus === "number" ? data.httpStatus : undefined;
  return {
    step,
    ...(code ? { code } : {}),
    ...(httpStatus !== undefined ? { httpStatus } : {}),
  };
}

/** Codes a second try can answer differently: the pod or the road was busy. */
const TRANSIENT_CODES: ReadonlySet<string> = new Set([
  "INTERNAL_SERVER_ERROR",
  "BAD_GATEWAY",
  "SERVICE_UNAVAILABLE",
  "GATEWAY_TIMEOUT",
  "TIMEOUT",
  "TOO_MANY_REQUESTS",
  "CLIENT_CLOSED_REQUEST",
]);

/**
 * Whether a failed read looks transient: no answer at all (the network), a
 * 5xx, or a code that says the pod was busy. A refusal (NOT_FOUND,
 * FORBIDDEN, BAD_REQUEST…) is the same on every try.
 */
export function looksTransient(error: unknown): boolean {
  const data = errorData(error);
  if (!data) return true;
  if (typeof data.httpStatus === "number" && data.httpStatus >= 500) {
    return true;
  }
  return typeof data.code === "string" && TRANSIENT_CODES.has(data.code);
}
