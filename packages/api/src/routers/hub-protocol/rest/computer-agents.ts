/**
 * Hub Protocol REST — a computer binds an agent it runs (founder-approved
 * 29 Nov 2026, pod note 836e13e2: "no more duplicate agents").
 *
 *   POST /computers/me/agents/move  { agentUserId, agentType? }
 *     → 200 { agent: ComputerAgentMoved }
 *
 * The CLI worker on a computer calls it with the COMPUTER's key to bind the
 * agent it runs to this computer, when that agent runs on no computer yet
 * (made by `/setup/agent` with the person's own key, or before computers).
 * The same agent moves: same id, history, rules and posture; its keys are
 * clipped to the computer's reach (`moveAgentToComputer`, the one re-host
 * door). It is never re-created and never merged.
 *
 * WHO MAY CALL: a COMPUTER's own key (`users.agent_type = 'machine'`, the
 * device-flow key) of its own person, on a device session that is not
 * stale, holding `hub-protocol.write`. Any other key — a person's, an
 * agent's (the agent itself included), an app's — is refused
 * `NOT_A_COMPUTER` before a row is read. The agent must be its person's and
 * run on NO computer: moving an agent off another computer is its person's
 * decision, signed in (`agentUsers.move`, pod admin "Move to a computer").
 *
 * ANSWERS: 200 with the move (`moved: false` when it already ran here:
 * nothing written); 400 a body that is not `{ agentUserId }` or names
 * another engine (`WRONG_TYPE`); 404 `NOT_FOUND`; 409
 * `ALREADY_ON_A_COMPUTER`, `SYNAP_ACCOUNT_AGENT`, or `TAKEN` (another agent
 * already holds that place on this computer: `holder` names it).
 */

import { z } from "@hono/zod-openapi";
import { hasScope, refuseStaleDeviceSession, type HubHono } from "./_shared.js";
import { registerOpenApi } from "./_codecs/_register.js";
import { ErrorSchema } from "./_codecs/_openapi.js";
import { resolveComputerSelf } from "./computer-report.js";
import {
  moveAgentToComputer,
  type AgentMoveRefusalCode,
} from "../../../services/agent-move.js";

/** What a move did (`ComputerAgentMoved`). */
export const ComputerAgentMovedSchema = z
  .object({
    agentUserId: z.string(),
    computer: z.object({ id: z.string(), name: z.string() }),
    /** false = it already ran on this computer: nothing was written. */
    moved: z.boolean(),
    /** The computer it left; null = it ran on none. */
    fromComputerId: z.string().nullable(),
    /** Its keys whose grants were narrowed to the computer's reach. */
    clippedKeys: z.number().int(),
  })
  .openapi("ComputerAgentMoved");

const MoveBodySchema = z
  .object({
    /** The agent to bind to this computer (its user id). */
    agentUserId: z.string().min(1).max(128),
    /** The engine the caller runs it as; refused when it is not the agent's. */
    agentType: z.string().min(1).max(64).optional(),
  })
  .openapi("ComputerAgentMoveBody");

/** A refused move: the sentence, its machine code, and who holds the place. */
const MoveRefusalSchema = z
  .object({
    error: z.string(),
    code: z.enum([
      "NOT_FOUND",
      "WRONG_TYPE",
      "ALREADY_ON_A_COMPUTER",
      "NOT_ALLOWED",
      "SYNAP_ACCOUNT_AGENT",
      "TAKEN",
    ]),
    /** TAKEN: the agent already in that place on this computer. */
    holder: z
      .object({ agentUserId: z.string(), name: z.string().nullable() })
      .optional(),
  })
  .openapi("ComputerAgentMoveRefusal");

const STATUS: Record<AgentMoveRefusalCode, 400 | 403 | 404 | 409> = {
  NOT_FOUND: 404,
  WRONG_TYPE: 400,
  ALREADY_ON_A_COMPUTER: 409,
  NOT_ALLOWED: 403,
  SYNAP_ACCOUNT_AGENT: 409,
  TAKEN: 409,
};

export function registerComputerAgentsRoutes(app: HubHono): void {
  registerOpenApi(app, {
    method: "post",
    path: "/computers/me/agents/move",
    tags: ["Computers"],
    summary: "A computer binds an agent it runs (moves it onto itself)",
    description:
      "A connected computer's own key only (the device-flow key). Moves the agent `agentUserId` — its person's, running on no computer — onto this computer: the same agent (id, history, rules, posture), its keys clipped to the computer's reach. Never creates an agent. `agentType`, when sent, must be the agent's engine. An agent already on a computer is refused (`ALREADY_ON_A_COMPUTER`): its person moves it, signed in. Another agent already in that place on this computer is refused (`TAKEN`, named in `holder`).",
    request: { body: MoveBodySchema },
    responses: {
      200: {
        description: "The agent runs on this computer",
        schema: z.object({ agent: ComputerAgentMovedSchema }),
      },
      400: {
        description: "The body is not { agentUserId }, or names another engine",
        schema: ErrorSchema,
      },
      401: { description: "Unauthorized", schema: ErrorSchema },
      403: {
        description: "Not this computer's own key, or no hub-protocol.write",
        schema: ErrorSchema,
      },
      404: {
        description: "No such agent of this computer's person",
        schema: MoveRefusalSchema,
      },
      409: {
        description:
          "On another computer already, reached through the Synap account, or its place on this computer is taken",
        schema: MoveRefusalSchema,
      },
    },
  });
  app.post("/computers/me/agents/move", async (c) => {
    const stale = refuseStaleDeviceSession(c);
    if (stale) return stale;
    // The key's scope first, as every sibling route (resolveComputerSelf
    // checks it again, with the computer).
    const scopes = (c.get("scopes") as string[] | undefined) ?? [];
    if (!hasScope(scopes, "hub-protocol.write"))
      return c.json(
        {
          code: "SCOPE_REQUIRED",
          error: "Insufficient scope: hub-protocol.write required",
        },
        403
      );
    const who = await resolveComputerSelf(c);
    if (!who.ok)
      return c.json({ code: who.code, error: who.error }, who.status);
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json(
        { code: "BAD_REQUEST", error: "body is not valid JSON" },
        400
      );
    }
    const body = MoveBodySchema.safeParse(raw);
    if (!body.success)
      return c.json(
        {
          code: "BAD_REQUEST",
          error: "Send { agentUserId }, and optionally agentType.",
        },
        400
      );
    const moved = await moveAgentToComputer({
      machineUserId: who.machineUserId,
      agentUserId: body.data.agentUserId,
      agentType: body.data.agentType ?? null,
      door: { kind: "computer" },
    });
    if (!moved.ok)
      return c.json(
        {
          code: moved.code,
          error: moved.message,
          ...(moved.holder ? { holder: moved.holder } : {}),
        },
        STATUS[moved.code]
      );
    return c.json(
      {
        agent: {
          agentUserId: moved.agentUserId,
          computer: { id: moved.machineUserId, name: moved.computerName },
          moved: moved.moved,
          fromComputerId: moved.fromMachineUserId,
          clippedKeys: moved.clippedKeys,
        },
      },
      200
    );
  });
}
