/**
 * Hub Protocol REST — `script_once`, the AGENT side.
 *
 *   POST /script-once        a script, an interpreter, the computer, a variable's name
 *                            → { id, state: "awaiting_approval" }
 *   GET  /script-once/:id    → { id, state, exitCode, durationMs, reason, output? }
 *
 * The agent never sends a key and is never answered one: the person pastes
 * it into a masked field on the room's card and approves
 * (`trpc.scriptOnce.approve`, a person signed in); only the computer's own
 * runner collects it (`POST /host-jobs/:id/script-secret`). What this door
 * returns is a state, an exit code and a duration; output only when the
 * request asked for it, with the key and its encoded forms masked.
 *
 * It files a REQUEST, not an effect: nothing runs, no key exists, and the
 * job is never leasable until a person approves, whatever governance rules
 * the person has (the approval is not a proposal, so no auto-approve rule
 * can stand in for it). The honest limit is on the card and in the docs: an
 * agent working with the same account on the same computer can read back
 * what the script wrote.
 */

import type { Context } from "hono";
import {
  fileScriptOnce,
  scriptOnceStatus,
} from "../../../services/script-once.js";
import {
  hasScope,
  httpStatusForTrpcError,
  logger,
  requireUuidParam,
  resolveActingContext,
  type HubHono,
  type HubVariables,
} from "./_shared.js";

export function registerScriptOnceRoutes(app: HubHono): void {
  const failure = (
    c: Context<{ Variables: HubVariables }>,
    err: unknown
  ): Response => {
    const status = httpStatusForTrpcError(err);
    const cause = (err as { cause?: { reasonCode?: string } }).cause;
    if (status === 500) {
      logger.error({ err }, "script-once route failed");
      return c.json({ error: "The script request failed." }, 500);
    }
    return c.json(
      {
        error: err instanceof Error ? err.message : "Refused",
        ...(cause?.reasonCode ? { reasonCode: cause.reasonCode } : {}),
      },
      status
    );
  };

  app.post("/script-once", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write"))
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    const raw = await c.req.json().catch(() => null);
    if (raw === null || typeof raw !== "object")
      return c.json({ error: "A JSON body is required." }, 400);
    const acting = await resolveActingContext(c, {
      workspaceId: (raw as { workspaceId?: string }).workspaceId,
    });
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);
    const { workspaceId: _ws, ...body } = raw as Record<string, unknown>;
    try {
      const filed = await fileScriptOnce({
        personId: acting.userId,
        agentUserId: (c.get("agentUserId") as string | undefined) ?? null,
        workspaceId: acting.workspaceId,
        body,
      });
      return c.json(filed, 201);
    } catch (err) {
      return failure(c, err);
    }
  });

  app.get("/script-once/:id", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read"))
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    const id = requireUuidParam(c, "id");
    if (id instanceof Response) return id;
    const acting = await resolveActingContext(c, {});
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);
    try {
      const status = await scriptOnceStatus({
        jobId: id,
        personId: acting.userId,
        agentUserId: (c.get("agentUserId") as string | undefined) ?? null,
      });
      if (!status) return c.json({ error: "No such script request." }, 404);
      c.header("Cache-Control", "no-store");
      return c.json(status);
    } catch (err) {
      return failure(c, err);
    }
  });
}
