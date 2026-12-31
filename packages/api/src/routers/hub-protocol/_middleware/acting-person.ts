/**
 * Who a Hub REST request READS as. A key that may name another pod user
 * (`keyMayNameOthers`: the AI service's or a system key) says whom in the
 * request's `userId` (query, or the JSON body). The handlers act as that person
 * (`actingUserIdFor`), so the person grant entered for the request must be
 * theirs, not the key owner's: their team roles narrow what is read. The key's
 * own grant keeps applying on top; this only ever adds the named person's role.
 *
 * Mounted between auth and `personGrantHubMiddleware`, which reads
 * `actingPersonId`. A name the key may not use is left to the handler, which
 * refuses it.
 */
import type { Context, Next } from "hono";
import {
  actingUserIdFor,
  keyMayNameOthers,
  type HubVariables,
} from "../rest/_shared.js";

/** The `userId` the request names: the query's, else a JSON body's. */
async function namedUserId(
  c: Context<{ Variables: HubVariables }>
): Promise<string | undefined> {
  const query = c.req.query("userId");
  if (query) return query;
  if (c.req.method === "GET" || c.req.method === "HEAD") return undefined;
  if (!(c.req.header("content-type") ?? "").includes("json")) return undefined;
  try {
    const body: unknown = await c.req.json();
    const named = (body as { userId?: unknown } | null)?.userId;
    return typeof named === "string" && named ? named : undefined;
  } catch {
    return undefined; // the route answers a body it cannot read
  }
}

export async function actingPersonMiddleware(
  c: Context<{ Variables: HubVariables }>,
  next: Next
): Promise<void> {
  if (keyMayNameOthers(c as never)) {
    const named = await namedUserId(c);
    if (named) {
      const acting = actingUserIdFor(c as never, named);
      if (acting && acting !== c.get("userId")) c.set("actingPersonId", acting);
    }
  }
  await next();
}
