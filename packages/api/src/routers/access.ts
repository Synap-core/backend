/**
 * `access` — what one holder can do, read and changed in ONE place (Access in
 * pod admin P1, design 8a6437cb, founder decisions of 29 Nov 2026).
 *
 *  - `forHolder({kind, id})`: the normalized reading, every area and line with
 *    its source, for an agent, a computer, a device (through its computer), a
 *    key, an app or a member (`services/access-reading.ts`).
 *  - `change({holder, change})`: ONE facade over the writers that already
 *    exist (`services/access-change.ts`): a key's grants, an agent's limits
 *    and keys, a computer's keys; an app is changed on its own page.
 *  - `list({kind?})`: EVERY holder of the pod and its areas, for "Who can do
 *    what" (Access P4): the owner or a pod admin only, batched
 *    (`listHolderAccess`: one read per store, never one per holder).
 *
 * All are SESSION doors: a key or an agent never reads or reshapes access
 * here (`protectedProcedure` carries no key middleware, so none is
 * key-reachable; the S7 tripwire pins it). `change` widens credentials, so it
 * is a credential door with a proof of presence (`SENSITIVE_ACTIONS`). Every
 * reading is worded in the viewer's language (`viewerLocale`).
 */

import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  credentialProcedure,
  podAdminProcedure,
  protectedProcedure,
  router,
} from "../trpc.js";
import { presenceInput } from "../utils/presence-input.js";
import { GrantInputSchema } from "../services/key-grant.js";
import {
  HOLDER_KINDS,
  listHolderAccess,
  loadHolderAccess,
  viewerLocale,
} from "../services/access-reading.js";
import { changeHolderAccess } from "../services/access-change.js";

const HolderRefSchema = z.object({
  kind: z.enum(HOLDER_KINDS),
  id: z.string().min(1).max(200),
});

const LevelSchema = z.enum(["none", "see", "change", "full"]);

/** One level per area named; an area left out is left as it is. */
const AreaLevelsSchema = z
  .object({
    records: LevelSchema.optional(),
    content: LevelSchema.optional(),
    work: LevelSchema.optional(),
    activity: LevelSchema.optional(),
    schema: LevelSchema.optional(),
    agents: LevelSchema.optional(),
    secrets: LevelSchema.optional(),
  })
  .strict();

const ChangeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("areas"),
    levels: AreaLevelsSchema,
    raiseComputer: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal("grants"),
    grants: z.array(GrantInputSchema).min(1).max(64),
    raiseComputer: z.boolean().optional(),
  }),
]);

/** A person signed in — never a key, an agent or the Hub door. */
function assertSignedIn(ctx: {
  session?: unknown;
  keyType?: unknown;
  agentUserId?: unknown;
  isHubProtocol?: unknown;
}): void {
  if (!ctx.session || ctx.keyType || ctx.agentUserId || ctx.isHubProtocol) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Read and change access while signed in.",
    });
  }
}

export const accessRouter = router({
  /**
   * What one holder can do: state, the one sentence, every area at None /
   * See / Change / Full with where and its source, the computer's limit
   * above a hosted agent, a computer's hosted agents, and whether the viewer
   * may change it (its owner or a pod admin). NOT_FOUND for anyone else.
   */
  forHolder: protectedProcedure
    .input(HolderRefSchema)
    .query(async ({ ctx, input }) => {
      assertSignedIn(ctx);
      const locale = await viewerLocale(ctx.userId);
      return (await loadHolderAccess(input, ctx.userId, Date.now(), locale))
        .reading;
    }),

  /**
   * Every holder of the pod (agents, computers, devices through their
   * computer, people's keys, apps, members) with every area at None / See /
   * Change / Full and its source: the rows of "Who can do what". `kind`
   * narrows to one type. The owner or a pod admin only (FORBIDDEN otherwise);
   * signed in, never a key or an agent.
   */
  list: podAdminProcedure
    .input(z.object({ kind: z.enum(HOLDER_KINDS).optional() }).optional())
    .query(async ({ ctx, input }) => {
      assertSignedIn(ctx);
      const locale = await viewerLocale(ctx.userId);
      return listHolderAccess({ kind: input?.kind }, locale);
    }),

  /**
   * Change what one holder can do, area by area (or a key kind by kind),
   * routed to the writer that already owns it. Returns the change in words
   * (nothing saved unseen) and the reading after it; `proposed` when the
   * pod files it for approval (nothing has changed yet).
   */
  change: credentialProcedure
    .input(presenceInput)
    .input(z.object({ holder: HolderRefSchema, change: ChangeSchema }))
    .mutation(async ({ ctx, input }) => {
      assertSignedIn(ctx);
      return changeHolderAccess({
        ref: input.holder,
        change: input.change,
        actorId: ctx.userId,
        locale: await viewerLocale(ctx.userId),
      });
    }),
});
