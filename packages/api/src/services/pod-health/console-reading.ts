/**
 * The console's own health, read by the backend beside the pod's other
 * readings: `GET <console>/api/health` (pod admin, `app/api/health/route.ts`,
 * `lib/console-health.ts`), which answers `{ok, app, errors:{renderLast60s,
 * lastDigest, lastAt}}` and turns 503 with `degraded: "render-errors"` while
 * the console fails page renders. Nothing read that 503 until now (10 Dec 2026
 * incident: the console failed every render while every other check was green).
 *
 * Mapping (the one rule; `interpretConsoleHealth` is pure and pinned by tests):
 *
 *   200, `ok: true`, no `degraded`          -> ok (`renderLast60s` > 0 below the
 *                                              console's own threshold is a note
 *                                              in the detail, not a mark)
 *   503, `ok: false`, `degraded:
 *        "render-errors"`, valid `errors`   -> degraded (the count and the last
 *                                              digest; the console keeps no
 *                                              message text, only the digest)
 *   any other status (a 5xx that is not that shape, a 3xx, a 4xx),
 *   a non-JSON body, a body that is not that shape,
 *   a timeout, a refused or reset connection -> cannot_tell, with why
 *   no console at all (env unset AND the default host refuses or does not
 *   resolve: a standalone pod without pod admin)  -> not_applicable
 *
 * A failed read is NEVER ok and never a failure of its own: the reading says
 * "cannot tell" (mark `unavailable` in the resources vocabulary) and the
 * evaluator raises no alert from it. The console is not restarted by the pod
 * on this signal either: a restart does not fix a render bug (the compose
 * healthcheck uses `?probe=liveness`, always 200, on purpose).
 *
 * The request: a plain GET, a hard timeout (CONSOLE_READ_TIMEOUT_MS), no
 * retry, no redirect followed, no cookie and no credential of any kind, and
 * a body read capped at CONSOLE_BODY_MAX_BYTES.
 */

/** Pod admin's address on the compose network; `POD_ADMIN_INTERNAL_URL` overrides it. */
export const DEFAULT_CONSOLE_INTERNAL_URL = "http://pod-admin:3000";
/** The whole read (connect, headers, body) gives up after this. One try. */
export const CONSOLE_READ_TIMEOUT_MS = 2_000;
/** The answer is a few hundred bytes; anything larger is not our shape. */
export const CONSOLE_BODY_MAX_BYTES = 8 * 1024;

export type ConsoleCannotTellReason =
  "timeout" | "unreachable" | "http_status" | "bad_body" | "unknown_shape";

export type ConsoleReading =
  | {
      state: "ok";
      renderLast60s: number;
      lastDigest: string | null;
      lastAt: string | null;
    }
  | {
      state: "degraded";
      renderLast60s: number;
      lastDigest: string | null;
      lastAt: string | null;
    }
  | {
      state: "cannot_tell";
      reason: ConsoleCannotTellReason;
      /** The HTTP status, when an answer came. */
      status?: number;
    }
  | { state: "not_applicable" };

interface Errors {
  renderLast60s: number;
  lastDigest: string | null;
  lastAt: string | null;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** The console's `errors` block, or null when it is not that shape. */
function parseErrors(v: unknown): Errors | null {
  if (!isRecord(v)) return null;
  const n = v.renderLast60s;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0) return null;
  const digest = v.lastDigest;
  const at = v.lastAt;
  if (digest !== null && typeof digest !== "string") return null;
  if (at !== null && typeof at !== "string") return null;
  return {
    renderLast60s: n,
    // A digest is a short hash: bounded, so a wrong body cannot flood a finding.
    lastDigest: digest === null ? null : digest.slice(0, 64),
    lastAt: at === null ? null : at.slice(0, 40),
  };
}

/** PURE: what an answer (status + body text) says about the console. */
export function interpretConsoleHealth(
  status: number,
  bodyText: string
): ConsoleReading {
  if (status !== 200 && status !== 503) {
    return { state: "cannot_tell", reason: "http_status", status };
  }
  let body: unknown;
  try {
    body = JSON.parse(bodyText);
  } catch {
    return { state: "cannot_tell", reason: "bad_body", status };
  }
  if (!isRecord(body) || body.app !== "pod-admin") {
    return { state: "cannot_tell", reason: "unknown_shape", status };
  }
  const errors = parseErrors(body.errors);
  if (!errors) return { state: "cannot_tell", reason: "unknown_shape", status };
  if (status === 200 && body.ok === true && body.degraded === undefined) {
    return { state: "ok", ...errors };
  }
  if (
    status === 503 &&
    body.ok === false &&
    body.degraded === "render-errors"
  ) {
    return { state: "degraded", ...errors };
  }
  return { state: "cannot_tell", reason: "unknown_shape", status };
}

/** Connection errors that mean "nothing listens or resolves at that name". */
const NO_HOST_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"]);

function errorCode(err: unknown): string | null {
  const cause = isRecord(err) ? err.cause : null;
  const code = isRecord(cause) ? cause.code : isRecord(err) ? err.code : null;
  return typeof code === "string" ? code : null;
}

/** Reads a response body, stopping at `max` bytes (a bigger body is not ours). */
async function readCapped(res: Response, max: number): Promise<string | null> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export interface ConsoleReadDeps {
  /** `POD_ADMIN_INTERNAL_URL`; undefined or empty = unset. */
  url?: string | undefined;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

/**
 * Read the console's health once. Never throws: every way of failing is a
 * `cannot_tell` reading (or `not_applicable` when there is no console).
 */
export async function readConsoleHealth(
  deps: ConsoleReadDeps = {}
): Promise<ConsoleReading> {
  const configured = (
    "url" in deps ? deps.url : process.env.POD_ADMIN_INTERNAL_URL
  )?.trim();
  const base = configured || DEFAULT_CONSOLE_INTERNAL_URL;
  const doFetch = deps.fetch ?? fetch;
  const timeoutMs = deps.timeoutMs ?? CONSOLE_READ_TIMEOUT_MS;
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const res = await doFetch(new URL("/api/health", base), {
      method: "GET",
      redirect: "manual",
      // No cookie, no authorization: the console's health door needs none.
      headers: { accept: "application/json" },
      signal,
    });
    const text = await readCapped(res, CONSOLE_BODY_MAX_BYTES);
    if (text === null)
      return {
        state: "cannot_tell",
        reason: "bad_body",
        status: res.status,
      };
    return interpretConsoleHealth(res.status, text);
  } catch (err) {
    if (signal.aborted) return { state: "cannot_tell", reason: "timeout" };
    // No env and nothing at the default name: a standalone pod, no console.
    // With the address set, the same failure is a console that should answer.
    if (!configured && NO_HOST_CODES.has(errorCode(err) ?? ""))
      return { state: "not_applicable" };
    return { state: "cannot_tell", reason: "unreachable" };
  }
}
