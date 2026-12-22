/**
 * Hub Protocol REST — GET /pod/purpose
 *
 * What this pod is for (R4 wave 1): personal, or a team pod for one company
 * or project, in the words every connected AI reads (`podScopeText`, the
 * same text that leads the MCP instructions and orient's `startHere.pod`).
 * The read for clients that hold no MCP session: the intelligence service
 * (its "## THIS POD" section), the CLI (`synap init`'s scoped files) and the
 * control plane's mirror.
 *
 * Any key with `hub-protocol.read` may read it, grant-scoped keys included
 * (grant-safe: it reads no row a grant bounds, only the pod's own setting):
 * an AI must know where it stands before it reads anything else.
 */

import { z } from "@hono/zod-openapi";
import { POD_PURPOSE_KINDS } from "@synap-core/types/pod-purpose";
import { readPodPurposeState } from "../../../services/pod-purpose/pod-purpose.js";
import { ErrorSchema } from "./_codecs/_openapi.js";
import { registerOpenApi } from "./_codecs/_register.js";
import {
  hasScope,
  httpStatusForTrpcError,
  logger,
  type HubHono,
} from "./_shared.js";

const PodPurposeSchema = z.object({
  kind: z.enum(["personal", "team", "unset"]),
  /** Who the pod serves (the company or project; a person's name). */
  subject: z.string().nullable(),
  /** The first line of the MCP instructions. */
  line: z.string(),
  /** One rule each: what goes here, what stays out, memory, skills, sessions. */
  block: z.array(z.string()),
  /** When unset: what the pod's facts suggest to its admin. */
  suggested: z.enum(POD_PURPOSE_KINDS).nullable(),
  /** When it was set and how; null when unset. */
  setAt: z.string().nullable(),
});

export function registerPodPurposeRoutes(app: HubHono): void {
  registerOpenApi(app, {
    method: "get",
    path: "/pod/purpose",
    tags: ["System"],
    summary: "What this pod is for: personal, or a team pod",
    description:
      "The pod's purpose in the words every connected AI reads: `line` leads " +
      "the MCP instructions, `block` says what goes here, what stays out, " +
      "memory, skills and sessions. `kind` is `unset` until a pod admin sets it.",
    responses: {
      200: { description: "The pod's purpose", schema: PodPurposeSchema },
      401: { description: "Unauthorized", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  app.get("/pod/purpose", async (c) => {
    if (!c.get("userId")) return c.json({ error: "Unauthorized" }, 401);
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }
    try {
      const state = await readPodPurposeState();
      return c.json({
        kind: state.scope.kind,
        subject: state.scope.subject,
        line: state.scope.line,
        block: state.scope.block,
        suggested: state.suggested,
        setAt: state.purpose?.setAt || null,
      });
    } catch (err) {
      // A failed read is said as such, never as "unset".
      logger.error({ err }, "GET /pod/purpose failed");
      return c.json(
        { error: "The pod's purpose could not be read." },
        httpStatusForTrpcError(err)
      );
    }
  });
}
