/**
 * `entities.window` — the cross-kind time window for the apps (decision
 * 34706bfd): every record dated in `[from, to)` in a space or a project,
 * across kinds, with which temporal field matched and its role. The read is
 * `services/time-window/read-time-window.ts`; the Hub (`GET /entities/window`)
 * and MCP (`synap_get_entities` with `window`) reach the same procedure.
 *
 * A caller mistake (no scope, an inverted or too-wide window) is a 400; a
 * space the caller cannot read is a 403; a failed read is an error. An empty
 * window is `items: []` — never the same answer as a failure.
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { LIFECYCLE_CATEGORIES } from "@synap/database";
import { podProcedure } from "../../trpc.js";
import { validateWorkspaceAccess } from "../../utils/workspace-membership.js";
import {
  readTimeWindow,
  TimeWindowInputError,
  TIME_WINDOW_MAX_LIMIT,
} from "../../services/time-window/read-time-window.js";

export const entityWindowInput = z.object({
  /** A space. With `projectId` too: the project inside that space. */
  workspaceId: z.string().uuid().optional(),
  /** A project (its `belongs_to_project` members, across its spaces). */
  projectId: z.string().uuid().optional(),
  /** Inclusive lower bound (ISO-8601). */
  from: z.coerce.date(),
  /** Exclusive upper bound: consecutive windows tile. At most 93 days after `from`. */
  to: z.coerce.date(),
  /** Only records in these lifecycle categories (a role's date: its facet's). */
  statusCategory: z
    .array(z.enum(LIFECYCLE_CATEGORIES as unknown as [string, ...string[]]))
    .max(5)
    .optional(),
  limit: z.number().int().min(1).max(TIME_WINDOW_MAX_LIMIT).optional(),
  detail: z.enum(["lean", "full"]).optional(),
});

export const windowProcs = {
  window: podProcedure
    .input(entityWindowInput)
    .query(async ({ input, ctx }) => {
      if (input.workspaceId) {
        const allowed = await validateWorkspaceAccess(ctx.userId, [
          input.workspaceId,
        ]);
        if (!allowed.includes(input.workspaceId)) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "You cannot read that workspace.",
          });
        }
      }
      try {
        return await readTimeWindow({
          userId: ctx.userId,
          ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
          ...(input.projectId ? { projectId: input.projectId } : {}),
          from: input.from,
          to: input.to,
          ...(input.statusCategory
            ? {
                statusCategories: input.statusCategory as Parameters<
                  typeof readTimeWindow
                >[0]["statusCategories"],
              }
            : {}),
          ...(input.limit ? { limit: input.limit } : {}),
          ...(input.detail ? { detail: input.detail } : {}),
        });
      } catch (err) {
        if (err instanceof TimeWindowInputError) {
          throw new TRPCError({ code: "BAD_REQUEST", message: err.message });
        }
        throw err;
      }
    }),
};
