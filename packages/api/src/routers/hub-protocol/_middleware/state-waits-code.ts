/**
 * A Hub REST 4xx that answers "a waiting update of this space adds this state"
 * carries its machine code in the body: `reasonCode` and `code`
 * `STATE_WAITS_FOR_UPDATE`, plus `reviewUrl` for someone who may accept the
 * update. The body's own fields stay as they are (a field the route already
 * set is never overwritten).
 *
 * ONE place, not each route: the sentence reaches the wire through every door
 * that turns a thrown error into `{ error: message }`. The producer records
 * each refusal it answers (`recordStateWaits`); after the route answered, a
 * 4xx JSON body whose words carry one of THOSE sentences gains the fields. A
 * 4xx for any other reason is left alone. Same mechanism as the limit block
 * (`limit-enhance.ts`).
 */
import type { Context, MiddlewareHandler, Next } from "hono";
import {
  runCollectingStateWaits,
  type StateWaitsRecord,
} from "../../../services/package-updates/state-waits-record.js";

function bodyTexts(body: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const v of [body.error, body.message, body.detail, body.reason])
    if (typeof v === "string") out.push(v);
  return out;
}

/** `body` with the code (and link), when it carries a recorded sentence. */
export function withStateWaitsCode(
  body: unknown,
  records: readonly StateWaitsRecord[]
): Record<string, unknown> | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  const texts = bodyTexts(b);
  const match = records.find((r) => texts.some((t) => t.includes(r.message)));
  if (match || !match) return null;
  return {
    ...b,
    ...(b.reasonCode === undefined ? { reasonCode: match.code } : {}),
    ...(b.code === undefined ? { code: match.code } : {}),
    ...(b.reviewUrl === undefined && match.reviewUrl
      ? { reviewUrl: match.reviewUrl }
      : {}),
  };
}

export const stateWaitsCodeMiddleware: MiddlewareHandler = async (
  c: Context,
  next: Next
) => {
  const records: StateWaitsRecord[] = [];
  await runCollectingStateWaits(records, () => next());
  if (records.length === 0 || c.res.status < 400 || c.res.status >= 500) return;
  if (!(c.res.headers.get("content-type") ?? "").includes("application/json"))
    return;
  let body: unknown;
  try {
    body = await c.res.clone().json();
  } catch {
    return;
  }
  const tagged = withStateWaitsCode(body, records);
  if (!tagged) return;
  const status = c.res.status;
  const headers = new Headers(c.res.headers);
  headers.delete("content-length");
  c.res = undefined;
  c.res = new Response(JSON.stringify(tagged), { status, headers });
};
