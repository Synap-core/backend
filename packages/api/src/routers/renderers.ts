/**
 * Renderers — what a host with no renderers of its own (pod admin) reads to
 * draw pod content through the installed renderer bundle (spec c9b1e4d0 §3c).
 *
 *   status       the active bundle (or null), its defaults (by cell key; the
 *                cell is `cell:<slug>:<key>`) and the frame / iframe cells the
 *                caller may read, without their source
 *   hostModules  the bundle's host-module set (the base set; `modules` names
 *                exactly the ones to read, e.g. a kit layer), or
 *                `notModified` when the caller already holds
 *                `knownSetSha256`; NOT_FOUND
 *                (`reasonCode: NO_RENDERER_BUNDLE`) when none is installed
 *   hostModuleManifest  every module of the set, kit layers included, with
 *                the sha256 install recorded and no source; the host reads
 *                each module at its immutable URL
 *                `GET /api/renderers/modules/:sha256` (decision a2e3315c),
 *                which the browser keeps across page loads. NOT_FOUND
 *                (`NO_RENDERER_BUNDLE`) as above
 *   updates      (pod admins) what the 10-minute pass last read about the
 *                bundle's updates: the newest version, why it waits, a hold,
 *                a refusal, a pause; null = never read
 *                (`renderer-bundle-updates.ts`). Applying, Undo and Pause
 *                are `packageUpdates.*`.
 *
 * A cell's source stays on `widgetDefinitions.get`. The Hub REST mirror of
 * `hostModules` is `GET /api/hub/renderers/host-modules` (ETag / 304).
 * Installing is `market.install` kind `renderer-bundle`.
 */

import { z } from "zod";
import { RENDERER_HOST_MODULES_READ_MAX } from "@synap-core/types/renderables";
import { router, podProcedure, podAdminProcedure } from "../trpc.js";
import { readRendererBundleUpdateState } from "../services/renderers/renderer-bundle-updates.js";
import {
  readRendererHostModuleManifest,
  readRendererHostModules,
  readRendererStatus,
} from "../services/renderers/read-renderer-bundle.js";

export const renderersRouter = router({
  status: podProcedure.query(({ ctx }) =>
    readRendererStatus({ workspaceId: ctx.workspaceId ?? null })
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
        })
        .optional()
    )
    .query(({ input }) =>
      readRendererHostModules({
        knownSetSha256: input?.knownSetSha256,
        modules: input?.modules,
      })
    ),

  hostModuleManifest: podProcedure.query(() =>
    readRendererHostModuleManifest()
  ),

  updates: podAdminProcedure.query(() => readRendererBundleUpdateState()),
});
