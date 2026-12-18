/**
 * Automation Wire Codecs — Hub Protocol REST schemas for automations.
 *
 * Automations: trigger (event/cron/webhook/manual) + flow definition (nodes + edges).
 * State machine: draft → active → paused/error.
 */

import { z } from "@hono/zod-openapi";
import { uuidQueryParam } from "./_openapi.js";

export const AutomationStatusSchema = z
  .enum(["draft", "active", "paused", "error"])
  .openapi("AutomationStatus");

export const AutomationTriggerTypeSchema = z
  .enum(["event", "cron", "webhook", "manual"])
  .openapi("AutomationTriggerType");

/** Free-form flow definition — node/edge shape varies by node type. */
export const FlowDefinitionSchema = z
  .object({
    nodes: z.array(z.record(z.string(), z.unknown())),
    edges: z.array(z.record(z.string(), z.unknown())),
    precondition: z.string().optional(),
  })
  .openapi("FlowDefinition");

/** Wire shape of an automation row. */
export const WireAutomationSchema = z
  .object({
    id: z.string(),
    userId: z.string(),
    workspaceId: z.string().nullable().optional(),
    name: z.string(),
    description: z.string().nullable().optional(),
    triggerType: AutomationTriggerTypeSchema,
    triggerConfig: z.record(z.string(), z.unknown()).optional(),
    flowDefinition: FlowDefinitionSchema.optional(),
    status: AutomationStatusSchema,
    metadata: z.record(z.string(), z.unknown()).optional(),
    createdAt: z.union([z.string(), z.date()]).optional(),
    updatedAt: z.union([z.string(), z.date()]).optional(),
  })
  .openapi("Automation");

/** GET /automations query. */
export const ListAutomationsQuerySchema = z
  .object({
    userId: z.string(),
    workspaceId: uuidQueryParam.optional(),
    status: AutomationStatusSchema.optional(),
    limit: z.string().optional(),
  })
  .openapi("ListAutomationsQuery");

/**
 * Request-side `triggerConfig`: a free record (the doors validate each field),
 * described so a caller can find `audience` (decision 782c862e).
 */
const TriggerConfigRequestSchema = z
  .record(z.string(), z.unknown())
  .describe(
    "Trigger settings (eventPattern, filters, expression, ...). audience: whose events a POD-WIDE automation answers to: 'me' (default; your own events and your agents') or 'everyone' (any member's, in a space you can see). A space automation ignores it."
  );

/** POST /automations/create request body. */
export const CreateAutomationRequestSchema = z
  .object({
    userId: z.string().optional(),
    agentUserId: z.string().optional(),
    workspaceId: uuidQueryParam.nullable().optional(),
    sourceMessageId: z.string().optional(),
    name: z.string(),
    description: z.string().optional(),
    triggerType: AutomationTriggerTypeSchema,
    triggerConfig: TriggerConfigRequestSchema.optional(),
    flowDefinition: FlowDefinitionSchema,
    status: AutomationStatusSchema.optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi("CreateAutomationRequest");

/** PATCH /automations/{automationId} request body. */
export const UpdateAutomationRequestSchema = z
  .object({
    userId: z.string().optional(),
    workspaceId: uuidQueryParam,
    name: z.string().optional(),
    description: z.string().optional(),
    triggerType: AutomationTriggerTypeSchema.optional(),
    triggerConfig: TriggerConfigRequestSchema.optional(),
    flowDefinition: FlowDefinitionSchema.optional(),
    status: AutomationStatusSchema.optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
    reasoning: z
      .string()
      .max(2000)
      .optional()
      .describe(
        "Why — shown to the person reviewing the change when an agent's edit is proposed."
      ),
  })
  .openapi("UpdateAutomationRequest");

/** POST /automations/{automationId}/trigger request body. */
export const TriggerAutomationRequestSchema = z
  .object({
    userId: z.string().optional(),
    agentUserId: z
      .string()
      .optional()
      .describe(
        "Explicit agent user ID when an AI agent asks for the run — routes through the governance gate."
      ),
    reasoning: z
      .string()
      .max(2000)
      .optional()
      .describe("AI reasoning surfaced on the proposal card."),
    workspaceId: uuidQueryParam.nullable().optional(),
    payload: z
      .record(z.string(), z.unknown())
      .optional()
      .describe("Optional payload passed to the flow's first node."),
  })
  .openapi("TriggerAutomationRequest");

/**
 * POST /automations/dry-run and /automations/{automationId}/dry-run body:
 * preview what an automation would do on its latest matching events, writing
 * nothing. `definition` (unsaved) on the first route only.
 */
export const DryRunAutomationRequestSchema = z
  .object({
    userId: z.string().optional(),
    workspaceId: uuidQueryParam
      .nullable()
      .optional()
      .describe("Narrows the events read; never widens them."),
    eventCount: z
      .number()
      .int()
      .min(1)
      .max(20)
      .optional()
      .describe("How many of the latest matching events to walk (default 5)."),
    windowDays: z
      .number()
      .int()
      .min(1)
      .max(90)
      .optional()
      .describe("How far back to look for them (default 30)."),
    definition: z
      .object({
        workspaceId: uuidQueryParam.nullable().optional(),
        name: z.string().optional(),
        triggerType: AutomationTriggerTypeSchema,
        triggerConfig: TriggerConfigRequestSchema.optional(),
        flowDefinition: FlowDefinitionSchema,
        metadata: z.record(z.string(), z.unknown()).optional(),
        state: z.record(z.string(), z.unknown()).optional(),
      })
      .optional()
      .describe("An unsaved automation (POST /automations/dry-run only)."),
  })
  .openapi("DryRunAutomationRequest");

/** POST /automations/{automationId}/activate|pause request body. */
export const AutomationLifecycleRequestSchema = z
  .object({
    userId: z.string().optional(),
    workspaceId: uuidQueryParam,
  })
  .openapi("AutomationLifecycleRequest");
