/**
 * `access` — what one holder can do, read and changed in ONE place (Access in
 * pod admin P1, design 8a6437cb, founder decisions of 29 Nov 2026).
 *
 *  - `forHolder({kind, id})`: the normalized reading, every area and line with
 *    its source, for an agent, a computer, a device (through its computer), a
 *    key, an app or a member (`services/access-reading.ts`).
 *  - `change({holder, change})`: ONE facade over the writers that already
 *    exist (`services/access-change.ts`): a key's grants, an agent's limits
 *    and keys (by area, kind by kind, or a role it is given), a computer's
 *    keys; an app is changed on its own page.
 *  - `list({kind?})`: EVERY holder of the pod and its areas, for "Who can do
 *    what" (Access P4): the owner or a pod admin only, batched
 *    (`listHolderAccess`: one read per store, never one per holder).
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
 * proof of presence (`SENSITIVE_ACTIONS`). Every reading is worded in the
 * viewer's language (`viewerLocale`).
 */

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
import { refusedLately } from "../services/access-requests/requests.js";
import {
  AreaLevelsSchema,
  HolderRefSchema,
  assertSignedIn,
} from "./access-shared.js";
import { accessRequestsRouter } from "./access-requests.js";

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
  // Give an AI a role, built-in (`presetId`) or saved (`roleId`): exactly
  // one; the server builds the grant and stamps its lineage (`roleGrant`).
  z.object({
    kind: z.literal("role"),
    roleId: GrantInputSchema.shape.roleId,
    presetId: GrantInputSchema.shape.presetId,
    /** Where it acts, for a role that names no space; refused otherwise. */
    where: GrantInputSchema.shape.workspaceIds,
    raiseComputer: z.boolean().optional(),
  }),
]);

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
   * Change / Full and its source, and the role each one holds (`role`: a
   * grant role and how it is held, a member's pod role, or with `space` their
   * role in that space): the rows of "Who can do what". `kind` narrows to
   * one type. The owner or a pod admin only (FORBIDDEN otherwise); signed
   * in, never a key or an agent.
   */
  list: podAdminProcedure
    .input(
      z
        .object({
          kind: z.enum(HOLDER_KINDS).optional(),
          space: z.string().uuid().optional(),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      assertSignedIn(ctx);
      const locale = await viewerLocale(ctx.userId);
      return listHolderAccess(
        { viewerId: ctx.userId, kind: input?.kind, space: input?.space },
        locale
      );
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

  /** Requests to widen an existing key (P3, design 5A): `access-requests.ts`. */
  requests: accessRequestsRouter,
});
