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
  agentUserId: z
    .string()
    .uuid()
    .optional()
    .describe(
      "For a key that is not itself an agent (the IS naming the persona it runs): the agent whose hand-offs each row's `handOff` previews. Only an agent of the key's person; an agent key's own identity always wins."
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

const ComputerSchema = z.object({
  agentUserId: z.string().nullable(),
  name: z.string(),
  belongsTo: z.string().nullable(),
});

/** One agent of the FULL roster (`detail=full`, `agentUsers.roster`). */
export const FullRosterAgentSchema = z
  .object({
    agentUserId: z.string(),
    name: z.string().nullable(),
    agentType: z.string().nullable(),
    duty: RoleSchema.nullable().describe(
      "The old field: `roles.default` carries the same."
    ),
    roles: z.object({
      default: RoleSchema.nullable(),
      also: z.array(RoleSchema),
    }),
    orchestrator: z.boolean(),
    computer: ComputerSchema.nullable(),
    lastSeenOn: z.string().nullable(),
    reach: z.string(),
    canTakeYourWork: z.boolean(),
    whyNot: z.string().nullable(),
    live: z.boolean(),
    paused: z.boolean(),
    lastSeenAt: z.string().nullable(),
    servedAt: z.string().nullable(),
    nobodyRuns: z
      .boolean()
      .nullable()
      .describe("true = nothing runs it now; null = not measured."),
    open: z.record(z.string(), z.unknown()).nullable(),
    template: z.record(z.string(), z.unknown()).nullable(),
    wake: z.object({
      state: z.enum(["awake", "can_wake", "cant_wake"]),
      how: z.string().nullable(),
      why: z.string().nullable(),
    }),
    allowedWork: z.array(z.string()),
    handOff: z.enum(["direct", "asks_you", "blocked"]),
    handOffReason: z.string().nullable(),
  })
  .passthrough();

export const FullRosterSchema = z.object({
  agents: z.array(FullRosterAgentSchema),
  computers: z.array(ComputerSchema.extend({ agents: z.number() })),
  orchestrator: OrchestratorSchema,
});

/** GET /agents/roster: lean (the default) or full (`detail=full`). */
export const RosterResponseSchema = z.union([
  LeanRosterSchema,
  FullRosterSchema,
]);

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
