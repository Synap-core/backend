/**
 * Know-how router: what reaches an agent (pod admin's agent page, tab Knows)
 * and which agents one skill or rule reaches now (Know-how, "Reaches now").
 *
 *   knowhow.agentReach({ agentUserId, workspaceId? }) → AgentReach
 *     the skills and rules that reach that agent in that space (or none):
 *     where each comes from (pod / space / its person / a personality), how it
 *     reaches (always / when it fits / no, with why), a rule's strength, and a
 *     rule the turn skips (`skipped: "too-long" | "no-room"`).
 *   knowhow.reachesNow({ skillId }) → ReachesNow
 *     the spaces it applies in and every agent it reaches now.
 *   knowhow.overview() → KnowhowOverview
 *     every skill and rule the viewer can see, each with its delivery, why,
 *     and the agents it reaches now: see `services/knowhow/overview.ts`.
 *
 * READ-ONLY, and a mirror only of what the doors that feed an agent return:
 * see `services/knowhow/agent-reach.ts`. Floors: the agent roster
 * (`queryAgentUsers`), the space read (`canRead`), the skill visibility
 * predicate (`visibleSkillsWhere`); a viewer who is not the agent's person
 * never sees that person's own skills by name.
 */

import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, protectedProcedure } from "../trpc.js";
import { requireUserId } from "../utils/user-scoped.js";
import {
  ReachNotFound,
  readAgentReach,
  readReachesNow,
} from "../services/knowhow/agent-reach.js";
import { readKnowhowOverview } from "../services/knowhow/overview.js";
import { AccessContext } from "../access/context.js";

function notFound(err: unknown): never {
  if (err instanceof ReachNotFound)
    throw new TRPCError({ code: "NOT_FOUND", message: err.message });
  throw err;
}

export const knowhowRouter = router({
  agentReach: protectedProcedure
    .input(
      z.object({
        agentUserId: z.string().min(1),
        /** The space to read it in; omitted: none (an outside agent: its focus). */
        workspaceId: z.string().uuid().optional(),
      })
    )
    .query(async ({ ctx, input }) =>
      readAgentReach({
        viewerUserId: requireUserId(ctx.userId),
        agentUserId: input.agentUserId,
        workspaceId: input.workspaceId ?? null,
      }).catch(notFound)
    ),

  overview: protectedProcedure.query(async ({ ctx }) =>
    readKnowhowOverview({
      viewerUserId: requireUserId(ctx.userId),
      access: AccessContext.from(ctx),
    })
  ),

  reachesNow: protectedProcedure
    .input(z.object({ skillId: z.string().uuid() }))
    .query(async ({ ctx, input }) =>
      readReachesNow({
        viewerUserId: requireUserId(ctx.userId),
        skillId: input.skillId,
      }).catch(notFound)
    ),
});
