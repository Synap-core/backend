/**
 * Who a Hub REST request READS as. A key that may name another pod user
 * (`keyMayNameOthers`: the AI service's or a system key) says whom in the
 * request's `userId` (query, or the JSON body). The handlers act as that person
 * (`actingUserIdFor`), so the person grant entered for the request must be
 * theirs, not the key owner's: their team roles narrow what is read. The key's
 * own grant keeps applying on top; this only ever adds the named person's role.
 *
 * Doors that never honour the name (`getCaller` builds the caller as the key's
 * owner) still read as the owner under the NAMED person's roles: a request that
 * names somebody is judged as that person, and a pod-wide key can act as anybody
 * anyway, so the owner's own role adds nothing to say here.
 *
 * Mounted between auth and `personGrantHubMiddleware`, which reads
 * `actingPersonId`. A name the key may not use is left to the handler, which
 * refuses it. Only a key that may name others is looked at: no other request's
 * body is read here.
 */
import type { Context, Next } from "hono";
import {
  actingUserIdFor,
  keyMayNameOthers,
  type HubVariables,
} from "../rest/_shared.js";

/**
 * Every place a handler reads the person it acts for from: the query's
 * `userId`; a JSON body's `userId` and its `data.userId` (a document edit); a
 * form's `userId`. Not `agentUserId`: a write carries it beside `userId` as the
 * persona, which is not whom the request reads as. One read of
 * the body, cached by Hono, so the handler reads it as before.
 */
/** A file or a stream, never read for a name (its names ride in the query). */
const FILE_TYPE =
  /^(application\/(octet-stream|pdf|zip|gzip)|image\/|audio\/|video\/|font\/)/;

async function namedUserIds(
  c: Context<{ Variables: HubVariables }>
): Promise<string[]> {
  const names: unknown[] = [c.req.query("userId")];
  if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    const type = (c.req.header("content-type") ?? "").toLowerCase();
    try {
      if (type.startsWith("multipart/form-data")) {
        const form = await c.req.parseBody({ all: true });
        names.push(form["userId"]);
      } else if (!FILE_TYPE.test(type)) {
        // Whatever the content type says: a body that parses as JSON names
        // its person; one that does not names nobody.
        const body = (await c.req.json()) as {
          userId?: unknown;
          data?: { userId?: unknown } | null;
        } | null;
        names.push(body?.userId, body?.data?.userId);
      }
    } catch {
      // not JSON: the route answers a body it cannot read
    }
  }
  return names.filter((n): n is string => typeof n === "string" && n !== "");
}

export async function actingPersonMiddleware(
  c: Context<{ Variables: HubVariables }>,
  next: Next
): Promise<Response | void> {
  if (keyMayNameOthers(c as never)) {
    // The people it acts as for what the request names, by the handlers' rule.
    const acting = new Set(
      (await namedUserIds(c))
        .map((n) => actingUserIdFor(c as never, n))
        .filter((n): n is string => !!n)
    );
    // Two places naming two people: the handler would pick one, so none is
    // read as the other's. Refused; the request names one person.
    if (acting.size > 1) {
      return c.json({ error: "A request names one person." }, 400);
    }
    const [person] = acting;
    if (person && person !== c.get("userId")) c.set("actingPersonId", person);
  }
  await next();
}
