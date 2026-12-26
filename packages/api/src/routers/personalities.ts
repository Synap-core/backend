/**
 * Personalities router (slice 1, design 880e6ec7 §4, decision 5c657b30): the
 * stored ways Synap AI works, picked on a chat turn
 * (`channels.sendMessage({ personality })`, `/api/chat/stream`).
 *
 *   personalities.list({ includeArchived? }) → { personalities: PersonalityView[] }
 *     the pod-wide ones and the person's own, one per slug (theirs first).
 *   personalities.get({ slug }) → PersonalityView, NOT_FOUND when none.
 *   personalities.upsert(input) → { status: "applied", personality }
 *   personalities.archive({ slug, scope? }) → { status: "applied" }
 *
 * ONE OBJECT (0506): agent duties merged in; an agent holds one default (or
 * none) plus several it can also be (`services/personalities/
 * agent-personalities.ts`):
 *
 *   personalities.forAgent({ agentUserId }) → AgentPersonalitiesView
 *     { agentUserId, defaultSlug, default, available }; the agent's person
 *     or a pod admin, NOT_FOUND otherwise.
 *   personalities.setAgentDefault({ agentUserId, slug | null }) → AgentPersonalitiesView
 *   personalities.addToAgent({ agentUserId, slug }) → { status, agent }
 *   personalities.removeFromAgent({ agentUserId, slug }) → { status, agent }
 *     status: "added" | "removed" | "unchanged". The agent's person, signed in.
 *   personalities.usedBy({ slug }) → PersonalityUsage
 *     { slug, agents: [{ agentUserId, name, isDefault, delivery }],
 *       playbookSteps: [{ playbookId, playbookName, stageKey, stageName }] }
 *
 * A personality NEVER grants access: holding or wearing one changes no
 * permission check.
 *
 * Reads go through the access layer (registry rule on `personalities`).
 *
 * WRITES are a prompt surface (Synap AI wears the instructions), so only a
 * PERSON writes them: these are Kratos-session procedures, which no API key
 * reaches (`protectedProcedure`; no Hub, MCP or key door writes the table:
 * tripwire `personality-writes-person-only`). It is the precedent of the
 * channel agentConfig overlay (tripwire `channel-agent-config-prompt-surface`).
 * A person writes their own; a pod admin the pod-wide ones. An AGENT only
 * proposes (decision 689e87e9): MCP `synap_create|update|archive_personality`
 * and the Hub routes file `personality/*` proposals
 * (`services/personalities/propose-personality.ts`), which always wait for a
 * person and are applied by their approval
 * (`routers/proposals/executors/personality.ts`).
 */

import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, protectedProcedure } from "../trpc.js";
import { AccessContext } from "../access/index.js";
import { assertSignedInPerson } from "../utils/signed-in-person.js";
import {
  addAgentPersonality,
  personalityUsage,
  readAgentPersonalities,
  removeAgentPersonality,
  setAgentDefaultPersonality,
} from "../services/personalities/agent-personalities.js";
import {
  PersonalitySlugSchema,
  PersonalityUpsertInputSchema,
  PersonalityWriteRefused,
  applyPersonalityArchive,
  applyPersonalityUpsert,
  getPersonality,
  listPersonalities,
  planPersonalityArchive,
  planPersonalityUpsert,
} from "../services/personalities/personalities.js";

function refusal(err: unknown): never {
  if (err instanceof PersonalityWriteRefused)
    throw new TRPCError({ code: err.code, message: err.message });
  throw err;
}

const AGENT_WRITE_REFUSAL =
  "Only you, signed in, change an agent's personalities. A key cannot.";

const AgentPersonalityInput = z.object({
  agentUserId: z.string().uuid(),
  slug: PersonalitySlugSchema,
});

export const personalitiesRouter = router({
  list: protectedProcedure
    .input(z.object({ includeArchived: z.boolean().optional() }).optional())
    .query(async ({ ctx, input }) => ({
      personalities: await listPersonalities(AccessContext.from(ctx), {
        includeArchived: input?.includeArchived === true,
      }),
    })),

  get: protectedProcedure
    .input(z.object({ slug: PersonalitySlugSchema }))
    .query(async ({ ctx, input }) => {
      const found = await getPersonality(AccessContext.from(ctx), input.slug);
      if (!found)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `No personality "${input.slug}".`,
        });
      return found;
    }),

  upsert: protectedProcedure
    .input(PersonalityUpsertInputSchema)
    .mutation(async ({ ctx, input }) => {
      const { payload } = await planPersonalityUpsert(ctx.userId, input).catch(
        refusal
      );
      const row = await applyPersonalityUpsert(payload, ctx.userId);
      const view = await getPersonality(AccessContext.from(ctx), row.slug);
      return { status: "applied" as const, personality: view };
    }),

  archive: protectedProcedure
    .input(
      z.object({
        slug: PersonalitySlugSchema,
        scope: z.enum(["person", "pod"]).default("person"),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const payload = await planPersonalityArchive(ctx.userId, input).catch(
        refusal
      );
      await applyPersonalityArchive(payload, ctx.userId);
      return { status: "applied" as const };
    }),

  /** An agent's default and what it can also be. */
  forAgent: protectedProcedure
    .input(z.object({ agentUserId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const found = await readAgentPersonalities(ctx.userId, input.agentUserId);
      if (!found)
        throw new TRPCError({ code: "NOT_FOUND", message: "Agent not found." });
      return found;
    }),

  /**
   * Set the agent's default personality (null = none): the duty door
   * (`setAgentJob`), so a place another agent holds is refused (CONFLICT).
   */
  setAgentDefault: protectedProcedure
    .input(
      z.object({
        agentUserId: z.string().uuid(),
        slug: PersonalitySlugSchema.nullable(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertSignedInPerson(ctx, AGENT_WRITE_REFUSAL);
      return setAgentDefaultPersonality({
        callerId: ctx.userId,
        agentUserId: input.agentUserId,
        slug: input.slug,
      });
    }),

  /** Let the agent also be this personality. */
  addToAgent: protectedProcedure
    .input(AgentPersonalityInput)
    .mutation(async ({ ctx, input }) => {
      assertSignedInPerson(ctx, AGENT_WRITE_REFUSAL);
      return addAgentPersonality({ callerId: ctx.userId, ...input });
    }),

  /** The agent no longer takes this personality on (never its default). */
  removeFromAgent: protectedProcedure
    .input(AgentPersonalityInput)
    .mutation(async ({ ctx, input }) => {
      assertSignedInPerson(ctx, AGENT_WRITE_REFUSAL);
      return removeAgentPersonality({ callerId: ctx.userId, ...input });
    }),

  /** Who uses a personality: agents holding it, playbook steps naming it. */
  usedBy: protectedProcedure
    .input(z.object({ slug: PersonalitySlugSchema }))
    .query(async ({ ctx, input }) => {
      const usage = await personalityUsage(AccessContext.from(ctx), input.slug);
      if (!usage)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `No personality "${input.slug}".`,
        });
      return usage;
    }),
});
