/**
 * ACCESS LOG — one line in, one line out, per request, naming WHO asked.
 *
 *   2026-12-10T14:02:11.482Z <-- POST /mcp
 *   2026-12-10T14:02:11.517Z --> POST /mcp 200 35ms key=3f9a1c2e client=synap-bridge/0.6.0
 *
 * It replaces `hono/logger`, whose line carried no time, no key and no client:
 * a sweep of the pod's logs could not say which caller made the load (finding
 * 2739bf9f; ranked report 1eb818d9 #20).
 *
 * - `key`: the first 8 characters of the calling key's `api_keys.id`, the id
 *   the key-auth door wrote into the request's usage slot
 *   (`usage-telemetry.ts`, `runWithCallingKey`). Never the secret: the
 *   bearer token is not read here. `-` when no key authenticated (a person's
 *   session, a public door, a refused key, health).
 * - `client`: `X-Synap-Client`, else the conversation's harness
 *   (`claude-code`), the same rule as the usage counts; `-` when neither.
 * - The path is redacted (`redactSecretPath`): routes carry their capability
 *   in the path.
 *
 * The slot is read from the Hono context (`usageSlotOf`), so the line names
 * the key whichever order the two middlewares are mounted in.
 */
import type { MiddlewareHandler } from "hono";
import { redactSecretPath } from "./redact-secret-path.js";
import { requestClient, usageSlotOf } from "./usage-telemetry.js";

/** `35ms` under a second, else `4s` (the format `hono/logger` printed). */
export function formatElapsed(ms: number): string {
  return ms < 1000 ? `${ms}ms` : `${Math.round(ms / 1000)}s`;
}

/** The logged reference of a key: its id's first 8 characters, never the secret. */
export function keyRef(apiKeyId: string | undefined): string {
  return apiKeyId ? apiKeyId.slice(0, 8) : "-";
}

export function accessLog(
  opts: { print?: (line: string) => void; now?: () => number } = {}
): MiddlewareHandler {
  const print = opts.print ?? ((line: string) => console.log(line));
  const now = opts.now ?? Date.now;
  return async (c, next) => {
    const { method, url } = c.req;
    const path = redactSecretPath(url.slice(url.indexOf("/", 8)));
    const started = now();
    print(`${new Date(started).toISOString()} <-- ${method} ${path}`);
    await next();
    const ended = now();
    const slot = usageSlotOf(c);
    print(
      `${new Date(ended).toISOString()} --> ${method} ${path} ${c.res.status} ${formatElapsed(ended - started)} key=${keyRef(slot?.apiKeyId)} client=${requestClient(c, slot) ?? "-"}`
    );
  };
}
