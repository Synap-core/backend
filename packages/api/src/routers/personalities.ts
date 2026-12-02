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
 * Reads go through the access layer (registry rule on `personalities`).
 *
 * WRITES are a prompt surface (Synap AI wears the instructions), so in slice 1
 * only a PERSON writes them: these are Kratos-session procedures, which no API
 * key reaches (`protectedProcedure`; no Hub, MCP or key door writes the table:
 * tripwire `personality-writes-person-only`). It is the precedent of the
 * channel agentConfig overlay (tripwire `channel-agent-config-prompt-surface`).
 * A person writes their own; a pod admin the pod-wide ones. An AI writing a
 * personality is a later slice: it brings gate doors, their executors and a
 * shared proposal reading (the readings ratchet admits no new generic door).
 * `status` is in the answer for that day: `proposed` will join `applied`.
 */

import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, protectedProcedure } from "../trpc.js";
import { AccessContext } from "../access/index.js";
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
});
