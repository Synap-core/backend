/**
 * packageUpdates — pod admin's doors over package updates: the list, one
 * update's plan, the apply with a choice per field, Undo, History and "Stop
 * updates". Every procedure calls the one service in
 * `services/package-updates/` (the Hub REST `/package-updates` routes call the
 * same functions), so pod admin, the CLI and agents read one plan.
 *
 * Pod admins only: an update changes what the pod's agents load. The two
 * `…ForSpace` doors are the exception: the owner of ONE space reads and
 * accepts its update, written in that space alone (`owner-update.ts`). Writes go
 * through each row's own governed `.update` door as the caller, so an agent's
 * apply or undo is filed as a proposal there.
 */

import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { getActingAgentUserId } from "@synap/database";
import {
  applyPackageUpdateInputSchema,
  applySpacePackageUpdateInputSchema,
  detachPackageInputSchema,
  pausePackageUpdatesInputSchema,
  answerPackageUpdatePartInputSchema,
  notNowPackageUpdateInputSchema,
  spacePackageUpdateInputSchema,
  undoPackageUpdateInputSchema,
} from "@synap-core/types/package-updates";

import {
  router,
  podAdminProcedure,
  protectedProcedure,
  requireFreshAuthentication,
} from "../trpc.js";
import {
  getPackageUpdatePlan,
  listPackageUpdates,
  readableBy,
} from "../services/package-updates/plan.js";
import { nameSpaceTemplate } from "../services/package-updates/space-template-choice.js";
import {
  applyPackageUpdate,
  undoPackageUpdate,
} from "../services/package-updates/apply.js";
import {
  applyOwnSpaceUpdate,
  getOwnSpaceUpdatePlan,
  sayNotNow,
  skipOwnSpaceUpdate,
} from "../services/package-updates/owner-update.js";
import {
  getCatalogChoice,
  takeCatalogVersion,
} from "../services/package-updates/catalog-choice.js";
import { answerAdminPart } from "../services/package-updates/admin-part.js";
import { listPackageUpdateReceipts } from "../services/package-updates/receipts.js";
import { detachStandaloneConfigSource } from "../services/capabilities/reconcile-standalone-configs-to-templates.js";
import { setRendererBundleUpdatesPaused } from "../services/renderers/renderer-bundle-updates.js";

export const packageUpdatesRouter = router({
  /** Every installed package whose catalog moved, and those it could not read. */
  list: podAdminProcedure.query(({ ctx }) =>
    listPackageUpdates({ userId: ctx.userId as string })
  ),

  /** One update, field by field, with the values and the merges. */
  get: podAdminProcedure
    .input(z.object({ slug: z.string().min(1) }))
    .query(({ ctx, input }) =>
      getPackageUpdatePlan(input.slug, { userId: ctx.userId as string })
    ),

  /**
   * Apply with a choice per field; CONFLICT when the catalog moved since
   * `get`. Not named `apply`: tRPC reserves `apply`, `call` and `then` as
   * procedure names (a router using one fails to build).
   */
  // A whole space update re-applies the template (`installTemplateFromCatalog`),
  // which can enrol agents in the space (workspace_members): a credential
  // write, so a device session needs a fresh sign-in, as `workspaces.installFromCatalog`.
  applyUpdate: podAdminProcedure
    .use(requireFreshAuthentication)
    .input(applyPackageUpdateInputSchema)
    .mutation(({ ctx, input }) => applyPackageUpdate(ctx, input)),

  /** One space's update, as its owner may accept it. */
  getForSpace: protectedProcedure
    .input(spacePackageUpdateInputSchema)
    .query(({ ctx, input }) => getOwnSpaceUpdatePlan(ctx, input)),

  /**
   * One space differs from the catalog and may be newer: what choosing the
   * catalog's version would change. Nothing offers it as an update. For
   * whoever may accept this space's updates: a pod admin, or its owner.
   */
  getCatalogChoice: protectedProcedure
    .input(spacePackageUpdateInputSchema)
    .query(({ ctx, input }) => getCatalogChoice(ctx, input)),

  /** The person chose it, for that space alone. */
  takeCatalogVersion: protectedProcedure
    .use(requireFreshAuthentication)
    .input(
      applySpacePackageUpdateInputSchema.extend({
        acceptDataChanges: z.array(z.string()).optional(),
      })
    )
    .mutation(({ ctx, input }) => takeCatalogVersion(ctx, input)),

  /** Its owner accepts it: that space alone is written. */
  applyForSpace: protectedProcedure
    .use(requireFreshAuthentication)
    .input(applySpacePackageUpdateInputSchema)
    .mutation(({ ctx, input }) => applyOwnSpaceUpdate(ctx, input)),

  /** The owner refuses this version for their space. */
  skipForSpace: protectedProcedure
    .input(applySpacePackageUpdateInputSchema)
    .mutation(({ ctx, input }) => skipOwnSpaceUpdate(ctx, input)),

  /**
   * A pod admin answers for what a private space's update brings to every
   * space (`list.parts`), without entering that space.
   */
  answerPart: podAdminProcedure
    .use(requireFreshAuthentication)
    .input(answerPackageUpdatePartInputSchema)
    .mutation(({ ctx, input }) => answerAdminPart(ctx, input)),

  /** "Not now": the caller is told no more of this version. */
  notNow: protectedProcedure
    .input(notNowPackageUpdateInputSchema)
    .mutation(({ ctx, input }) => sayNotNow(ctx, input)),

  /**
   * Say which template an old space has (`spacesToName`). It applies nothing:
   * the space's update is offered after it. A person's act, never an agent's.
   */
  nameTemplate: podAdminProcedure
    .input(
      z.object({ workspaceId: z.string().uuid(), slug: z.string().min(1) })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.userId as string;
      if (
        getActingAgentUserId() ??
        (ctx as { agentUserId?: string | null }).agentUserId
      )
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only a person says which template a space has.",
        });
      await nameSpaceTemplate({
        ...input,
        userId,
        readable: await readableBy({ userId }),
      });
      return { ok: true as const };
    }),

  /** Take an update back within 30 days. */
  undo: podAdminProcedure
    .input(undoPackageUpdateInputSchema)
    .mutation(({ ctx, input }) => undoPackageUpdate(ctx, input.receiptId)),

  /** What updates changed, newest first: by a person or on their own. */
  history: podAdminProcedure
    .input(
      z
        .object({
          slug: z.string().min(1).optional(),
          limit: z.number().int().min(1).max(200).optional(),
        })
        .optional()
    )
    .query(({ input }) =>
      listPackageUpdateReceipts({ slug: input?.slug, limit: input?.limit })
    ),

  /**
   * "Stop updates": the twin of Hub REST `POST /configs/detach`, refused to an
   * agent in the same words (a config-lifecycle act is a person's).
   */
  detach: podAdminProcedure
    .input(detachPackageInputSchema)
    .mutation(({ ctx, input }) => {
      if (
        getActingAgentUserId() ??
        (ctx as { agentUserId?: string | null }).agentUserId
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "An agent credential cannot detach a config from its template. Run it from a human/operator session.",
        });
      }
      return detachStandaloneConfigSource({
        kind: input.kind,
        id: input.id,
        userId: ctx.userId as string,
      });
    }),

  /**
   * Pause a renderer bundle's updates, or resume them (its code stays the
   * catalog's, so it cannot be detached as rows are). Paused, a newer version
   * waits for a person. A person's act, written to the log.
   */
  pauseUpdates: podAdminProcedure
    .input(pausePackageUpdatesInputSchema)
    .mutation(({ ctx, input }) => setRendererBundleUpdatesPaused(ctx, input)),
});
