/**
 * Every Hub REST 4xx that answers a LIMIT carries its marketplace offer
 * (`enhance`, `services/access-requests/limit-enhance.ts`): founder, 17 Dec
 * 2026, "when using the pod, ANY AI gets that logic". A limit's producer
 * records it (`recordLimit`) when it builds the refusal (an unknown profile,
 * the database's profile refusal); after the route answered, a 4xx JSON body
 * whose words carry one of THOSE sentences gains `enhance`. A door that
 * already set `enhance` (capabilities/execute's 404) is never overwritten,
 * and a 4xx for any other reason is left as it is.
 *
 * ONE place, not each route: the sentence reaches the wire through dozens of
 * doors (`{ error: err.message }`, mapped TRPC errors), and a field added
 * door by door would fork the shape. The same mechanism as the grant denial
 * code (`grant-denial-code.ts`), for the other half of "never a dead end".
 */
import type { Context, MiddlewareHandler, Next } from "hono";
import {
  runCollectingLimits,
  type LimitRecord,
} from "../../../services/access-requests/limit-enhance.js";

/** The words a refusal body may carry its sentence in. */
function bodyTexts(body: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const v of [body.error, body.message, body.detail, body.reason])
    if (typeof v === "string") out.push(v);
  const nested = body.error;
  if (nested && typeof nested === "object") {
    const m = (nested as { message?: unknown }).message;
    if (typeof m === "string") out.push(m);
  }
  return out;
}

/**
 * `body` with `enhance`, when its words carry a limit answered during this
 * request; null otherwise (not a limit, or the route set its own).
 */
export function withLimitEnhance(
  body: unknown,
  limits: readonly LimitRecord[]
): Record<string, unknown> | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  if (b.enhance !== undefined) return null;
  const texts = bodyTexts(b);
  const match = limits.find((l) => texts.some((t) => t.includes(l.message)));
  return match ? { ...b, enhance: match.enhance } : null;
}

export const limitEnhanceMiddleware: MiddlewareHandler = async (
  c: Context,
  next: Next
) => {
  const limits: LimitRecord[] = [];
  await runCollectingLimits(limits, () => next());
  if (limits.length === 0 || c.res.status < 400 || c.res.status >= 500) return;
  if (!(c.res.headers.get("content-type") ?? "").includes("application/json"))
    return;
  let body: unknown;
  try {
    body = await c.res.clone().json();
  } catch {
    return;
  }
  const tagged = withLimitEnhance(body, limits);
  if (!tagged) return;
  const status = c.res.status;
  const headers = new Headers(c.res.headers);
  headers.delete("content-length");
  // Cleared first: Hono's `res` setter otherwise copies the old response's
  // headers onto the new one (a stale content-length among them).
  c.res = undefined;
  c.res = new Response(JSON.stringify(tagged), { status, headers });
};
