/**
 * Renderers — what a host with no renderers of its own (pod admin) reads to
 * draw pod content through the installed renderer packs (spec c9b1e4d0 §3c;
 * several packs per pod, decision d69849d3).
 *
 *   status       every installed pack (`packs`: version, set, source,
 *                defaults, its cells), the pod's choices (`choices`: the
 *                default pack and a pack per content type), the frame /
 *                iframe cells the caller may read, without their source
 *                (pod-wide, plus those of `workspaceId`, a space the caller
 *                may see); and,
 *                for a reader that predates packs, the DEFAULT pack as
 *                `bundle` (or null; `part` says `public` or `full`) with
 *                its `defaults` (by cell key; the cell is
 *                `cell:<slug>:<key>`)
 *   hostModules  a pack's host-module set (`bundleSlug`; absent = the
 *                default pack): the base set (`modules` names exactly the
 *                ones to read, e.g. a kit layer), or `notModified` when the
 *                caller already holds `knownSetSha256`; NOT_FOUND
 *                (`reasonCode: NO_RENDERER_BUNDLE`) when that pack (or any)
 *                is not installed
 *   hostModuleManifest  a pack's modules (`bundleSlug` as above), kit layers
 *                included, with the sha256 install recorded and no source;
 *                the host reads each module at its immutable URL
 *                `GET /api/renderers/modules/:sha256` (decision a2e3315c),
 *                which the browser keeps across page loads. NOT_FOUND
 *                (`NO_RENDERER_BUNDLE`) as above
 *   choices      the pod's pack choices alone
 *   setChoices   (pod admins, a person) change them: `default` and `types`
 *                (a content type → a pack, `null` = back to the default
 *                pack); each choice is checked against the installed packs
 *                (refused BAD_REQUEST `RENDERER_PACK_CHOICES_INVALID` with
 *                why); an agent is refused NEEDS_PERSON (no governed
 *                proposal for a pack choice yet)
 *   removePack   (pod admins, a person) remove an installed pack: its cells
 *                retired, its set and choices gone (what it drew falls back)
 *   updates      (pod admins) what the 10-minute pass last read about a
 *                pack's updates (`bundleSlug`; absent = the default pack):
 *                the newest version, why it waits, a hold, a refusal, a
 *                pause; null = never read (`renderer-bundle-updates.ts`).
 *                Applying, Undo and Pause are `packageUpdates.*`.
 *   coverage     (pod admins) may this pod have Synap's full renderers now?
 *                Asked of the control plane each time (`updates` can be ten
 *                minutes old); `covered: null` = it gave no answer.
 *
 * A cell's source stays on `widgetDefinitions.get`. The Hub REST mirror of
 * `hostModules` is `GET /api/hub/renderers/host-modules` (ETag / 304).
 * Installing is `market.install` kind `renderer-bundle`.
 */

import { z } from "zod";
import { RENDERER_HOST_MODULES_READ_MAX } from "@synap-core/types/renderables";
import { router, podProcedure, podAdminProcedure } from "../trpc.js";
import {
  SYNAP_RENDERERS_SLUG,
  officialRendererBundleCoverage,
} from "../services/renderers/official-renderer-bundle.js";
import { readRendererBundleUpdateState } from "../services/renderers/renderer-bundle-updates.js";
import {
  readRendererHostModuleManifest,
  readRendererHostModules,
  readRendererStatus,
} from "../services/renderers/read-renderer-bundle.js";
import {
  readRendererPackChoices,
  removeRendererPack,
  updateRendererPackChoices,
} from "../services/renderers/renderer-pack-choices.js";
import { refuseAgentCaller } from "../services/package-updates/refusals.js";
import { auditLog } from "../utils/audit-log.js";
import {
  bundleSlugSchema,
  rendererPackChoicesPatchSchema,
} from "../schemas/renderer-pack-choices.js";

export const renderersRouter = router({
  status: podProcedure
    .input(z.object({ workspaceId: z.string().uuid().nullish() }).optional())
    .query(({ ctx, input }) =>
      readRendererStatus({
        workspaceId: input?.workspaceId ?? ctx.workspaceId ?? null,
        userId: ctx.userId,
      })
    ),

  hostModules: podProcedure
    .input(
      z
        .object({
          knownSetSha256: z
            .string()
            .regex(/^[0-9a-f]{64}$/)
            .optional(),
          /**
           * Exactly these modules (a kit layer `kit:editor`, frame contract
           * v6); absent = the base set, never a layer.
           */
          modules: z
            .array(
              z.string().regex(/^(?:[A-Za-z]{1,32}|kit:[a-z][a-z0-9-]{0,31})$/)
            )
            .min(1)
            .max(RENDERER_HOST_MODULES_READ_MAX)
            .optional(),
          /** The pack; absent = the default pack. */
          bundleSlug: bundleSlugSchema.optional(),
        })
        .optional()
    )
    .query(({ input }) =>
      readRendererHostModules({
        knownSetSha256: input?.knownSetSha256,
        modules: input?.modules,
        bundleSlug: input?.bundleSlug,
      })
    ),

  hostModuleManifest: podProcedure
    .input(z.object({ bundleSlug: bundleSlugSchema.optional() }).optional())
    .query(({ input }) =>
      readRendererHostModuleManifest({ bundleSlug: input?.bundleSlug })
    ),

  choices: podProcedure.query(() => readRendererPackChoices()),

  setChoices: podAdminProcedure
    .input(rendererPackChoicesPatchSchema)
    .mutation(async ({ ctx, input }) => {
      refuseAgentCaller(
        ctx as { agentUserId?: string | null },
        "An agent cannot choose the pod's renderer packs: a person does it on pod admin (Settings › Renderers)."
      );
      const choices = await updateRendererPackChoices({
        ...(input.default !== undefined ? { default: input.default } : {}),
        ...(input.types !== undefined ? { types: input.types } : {}),
      });
      // Every pack change leaves a trace in the pod's log
      // (`renderer_pack.update.completed`, the fact catalog).
      void auditLog({
        subjectType: "renderer_pack",
        action: "update",
        phase: "completed",
        subjectId: "choices",
        userId: ctx.userId,
        data: { choices },
      });
      return choices;
    }),

  removePack: podAdminProcedure
    .input(z.object({ slug: bundleSlugSchema }))
    .mutation(async ({ ctx, input }) => {
      refuseAgentCaller(
        ctx as { agentUserId?: string | null },
        "An agent cannot remove a renderer pack: a person does it on pod admin (Settings › Renderers)."
      );
      const removed = await removeRendererPack(input.slug);
      // `renderer_pack.delete.completed` (the fact catalog).
      void auditLog({
        subjectType: "renderer_pack",
        action: "delete",
        phase: "completed",
        subjectId: input.slug,
        userId: ctx.userId,
        data: { ...removed },
      });
      return removed;
    }),

  updates: podAdminProcedure
    .input(z.object({ bundleSlug: bundleSlugSchema.optional() }).optional())
    .query(({ input }) => readRendererBundleUpdateState(input?.bundleSlug)),

  coverage: podAdminProcedure.query(() =>
    officialRendererBundleCoverage(SYNAP_RENDERERS_SLUG)
  ),
});
