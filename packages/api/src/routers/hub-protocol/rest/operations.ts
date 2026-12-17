/**
 * Hub Protocol REST — one guarded write's operation.
 *
 * `GET /operations/:id` reads a write that answered `pending` (202, its
 * `operationId`; `services/write-receipts/write-requests.ts`, plan 7684aee5
 * A, decision A2 893fe259): still `running`, `done` or `failed` with the
 * write's own answer (its status and body), `lost` when its request died
 * before it ended, or 404 when the caller holds no such operation (another
 * caller's is never read). The MCP twin is `synap_get_operation`.
 *
 * A failed read is a 500, never a 404: "not found" and "could not look" are
 * different facts.
 */

import { createRoute, z } from "@hono/zod-openapi";
import { getWriteOperation } from "../../../services/write-receipts/write-requests.js";
import { ErrorSchema, trpcErrorResponses } from "./_codecs/_openapi.js";
import { logger, type HubHono, uuidPathParam } from "./_shared.js";

const OperationSchema = z
  .object({
    operationId: z.string(),
    status: z.enum(["running", "lost", "done", "failed"]),
    /** The write's own answer, once it ended. */
    answer: z
      .object({
        status: z.number().int(),
        contentType: z.string().nullable(),
        body: z.unknown().nullable(),
      })
      .optional(),
  })
  .openapi("WriteOperation");

/** The stored body, parsed when it is JSON. */
function parsedBody(body: string | null, contentType: string | null): unknown {
  if (body === null) return null;
  if (!contentType?.includes("json")) return body;
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return body;
  }
}

export function registerOperationsRoutes(app: HubHono): void {
  const route = createRoute({
    method: "get",
    path: "/operations/{id}",
    tags: ["Operations"],
    summary: "Read a write that answered pending",
    description:
      "A guarded write (capture, a capability run) still running at the end of its request's budget answers 202 `pending` with an `operationId`. " +
      "This reads it: `running`, `done` or `failed` with the write's own answer, or `lost` when its request died before it ended. " +
      "Sending the same request again also returns the answer once it is done, and never runs the write twice.",
    request: { params: z.object({ id: uuidPathParam }) },
    responses: {
      ...trpcErrorResponses,
      200: {
        description: "The operation.",
        content: { "application/json": { schema: OperationSchema } },
      },
      404: {
        description: "The caller holds no operation with this id.",
        content: { "application/json": { schema: ErrorSchema } },
      },
      500: {
        description: "The operation could not be read.",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(route, async (c) => {
    const userId = c.get("userId");
    const { id } = c.req.valid("param");
    // The same principal the guarded write recorded (`guarded-write.ts`).
    const deviceId = c.get("personDeviceId");
    const principal = deviceId ? `${userId}#device:${deviceId}` : userId;
    try {
      const op = await getWriteOperation(principal, id);
      if (op.status === "not_found") {
        return c.json({ error: "No such operation for this caller." }, 404);
      }
      if (op.status === "running" || op.status === "lost") {
        return c.json({ operationId: id, status: op.status }, 200);
      }
      return c.json(
        {
          operationId: id,
          status: op.status,
          answer: {
            status: op.answer.status,
            contentType: op.answer.contentType,
            body: parsedBody(op.answer.body, op.answer.contentType),
          },
        },
        200
      );
    } catch (err) {
      logger.error({ err, operationId: id }, "operation read failed");
      return c.json({ error: "The operation could not be read." }, 500);
    }
  });
}
