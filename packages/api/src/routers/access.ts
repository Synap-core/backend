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
 *
 *  - `refused({holder})` (P3): "Refused lately", what the holder's keys were
 *    refused in the last two weeks and still lack, each with its key's open
 *    request (`services/access-requests/requests.ts`).
 *  - `requests.list` / `requests.get` / `requests.allow` /
 *    `requests.dismiss` (P3, founder decision 3): a refusal becomes ONE
 *    request that widens the EXISTING key; its owner or any pod admin allows
 *    it (through `change`'s facade) or dismisses it.
 *
 * All are SESSION doors: a key or an agent never reads or reshapes access
 * here (`protectedProcedure` carries no key middleware, so none is
 * key-reachable; the S7 tripwire pins it). An agent files a request through
 * the MCP tool `synap_request_access`, never here. `change` and
 * `requests.allow` widen credentials, so they are credential doors with a
 * proof of presence (`SENSITIVE_ACTIONS`).
 */

import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { credentialProcedure, protectedProcedure, router } from "../trpc.js";
import { presenceInput } from "../utils/presence-input.js";
import { GrantInputSchema } from "../services/key-grant.js";
import { HOLDER_KINDS, loadHolderAccess } from "../services/access-reading.js";
import { changeHolderAccess } from "../services/access-change.js";
import {
  allowAccessRequest,
  dismissAccessRequest,
  getAccessRequest,
  listAccessRequests,
  refusedLately,
} from "../services/access-requests/requests.js";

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
      return (await loadHolderAccess(input, ctx.userId)).reading;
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
      });
    }),

  /**
   * "Refused lately" (design 2A): what this holder's keys were refused in
   * the last two weeks and still lack, newest first. A device reads its
   * computer's keys. NOT_FOUND for anyone but its owner or a pod admin.
   */
  refused: protectedProcedure
    .input(z.object({ holder: HolderRefSchema }))
    .query(async ({ ctx, input }) => {
      assertSignedIn(ctx);
      return refusedLately({ holder: input.holder, viewerId: ctx.userId });
    }),

  /** Requests to widen an existing key (P3, design 5A). */
  requests: router({
    /** The requests the viewer decides (their keys; every key for an admin). */
    list: protectedProcedure
      .input(
        z.object({ status: z.enum(["open", "all"]).optional() }).optional()
      )
      .query(async ({ ctx, input }) => {
        assertSignedIn(ctx);
        return listAccessRequests({
          viewerId: ctx.userId,
          status: input?.status,
        });
      }),

    /** One request: the change, why (its refusals), and what Allow does. */
    get: protectedProcedure
      .input(z.object({ id: z.string().uuid() }))
      .query(async ({ ctx, input }) => {
        assertSignedIn(ctx);
        return getAccessRequest({ id: input.id, viewerId: ctx.userId });
      }),

    /**
     * Allow: the request's key widens in place (no new key). `levels` =
     * "Allow less…" (area levels chosen in the editor); `raiseComputer` =
     * the person saw that its computer's limit rises too.
     */
    allow: credentialProcedure
      .input(presenceInput)
      .input(
        z.object({
          id: z.string().uuid(),
          levels: AreaLevelsSchema.optional(),
          raiseComputer: z.boolean().optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        assertSignedIn(ctx);
        return allowAccessRequest({
          id: input.id,
          actorId: ctx.userId,
          levels: input.levels,
          raiseComputer: input.raiseComputer,
        });
      }),

    /** "Not now": closes it; a refusal does not re-file it for a week. */
    dismiss: protectedProcedure
      .input(z.object({ id: z.string().uuid() }))
      .mutation(async ({ ctx, input }) => {
        assertSignedIn(ctx);
        return dismissAccessRequest({ id: input.id, actorId: ctx.userId });
      }),
  }),
});
