/**
 * The person's roster and their designated orchestrator — Hub Protocol REST
 * schemas for GET /agents/roster and PUT /agents/orchestrator
 * (`services/agent-dispatch/agents-for-handoff.ts` `leanRoster`,
 * `services/agent-dispatch/orchestrator.ts`). The lean roster is what an
 * orchestrator (the intelligence service, an agent) reads to choose who takes
 * a piece of work.
 */

import { z } from "@hono/zod-openapi";

export const AgentRosterQuerySchema = z.object({
  detail: z
    .enum(["lean", "full"])
    .optional()
    .describe(
      "lean (default): what choosing who takes work needs. full: every field of the roster (`agentUsers.roster`)."
    ),
});

const RoleSchema = z.object({
  slug: z.string(),
  label: z.string(),
  sentence: z.string().nullable(),
});

const OrchestratorSchema = z
  .object({
    agentUserId: z.string().nullable(),
    synapAi: z.boolean(),
  })
  .describe(
    "Who orchestrates the person's work: the agent they named, or Synap AI (`synapAi: true`)."
  );

export const LeanRosterAgentSchema = z.object({
  agentUserId: z.string(),
  name: z.string().nullable(),
  agentType: z.string().nullable(),
  computer: z.string().nullable(),
  role: z
    .string()
    .nullable()
    .describe("Its default role's slug; null = General."),
  also: z
    .array(z.string())
    .optional()
    .describe("Only when it can also be other roles: their slugs."),
  live: z
    .literal(true)
    .optional()
    .describe("Only when a runner serves it now."),
  nobodyRuns: z
    .boolean()
    .optional()
    .describe(
      "Only when measured: true = nothing on its computer runs it now."
    ),
  wake: z.enum(["awake", "can_wake", "cant_wake"]),
  wakeWhy: z.string().optional(),
  canTakeYourWork: z.boolean(),
  whyNot: z.string().optional(),
  handOff: z.enum(["direct", "asks_you", "blocked"]),
  handOffReason: z.string().optional(),
  paused: z.literal(true).optional(),
  orchestrator: z.literal(true).optional(),
});

export const LeanRosterSchema = z.object({
  agents: z.array(LeanRosterAgentSchema),
  computers: z.array(
    z.object({
      agentUserId: z.string().nullable(),
      name: z.string(),
      agents: z.number(),
    })
  ),
  roles: z.array(RoleSchema),
  orchestrator: OrchestratorSchema,
});

export const SetOrchestratorBodySchema = z.object({
  agentUserId: z
    .string()
    .uuid()
    .nullable()
    .describe(
      "One of your own agents, not paused; null = back to Synap AI (the default)."
    ),
});

export const SetOrchestratorResultSchema = z.object({
  orchestratorAgentId: z.string().nullable(),
  synapAi: z.boolean(),
});
