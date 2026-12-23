/**
 * Hub Protocol REST — POST /renderer-bundles/lab-preview
 * =======================================================
 *
 * The UI loop's renderer preview door (founder decision D1, 21 Dec 2026): an
 * AI builds a renderer bundle (app-bases `scripts/build-renderer-bundle.mjs`),
 * posts the definition JSON it emitted here, and the lab pod runs it at once.
 *
 * LAB ONLY. Refused 403 unless this pod is a lab (`isLabPod()`: the control
 * plane writes `SYNAP_LAB_POD=1` only for a standing lab with no real data).
 * It runs the SAME install the official door runs (`installRendererBundle`):
 * shape and size validation, the requirements check, and the pod's own
 * re-hash of every module and cell. It skips only what a preview has not got:
 * the control plane's signed index (the digest check) and the soak.
 *
 * The stored row is marked: `source: "lab-preview"` and a version
 * `lab-preview-<hash of the definition>`. The official sync compares the
 * installed version with the official one, so the next normal sync replaces a
 * preview with the official bundle (unless the owner paused updates).
 *
 * Who may call: a pod admin, or that person's agent (the key resolves to the
 * person; `assertPodAdmin` judges them). Requires hub-protocol.write.
 */

import { z as zOpenapi } from "@hono/zod-openapi";
import { isLabPod } from "@synap/shared-utils";
import { bodyLimit } from "hono/body-limit";
import { RENDERER_BUNDLE_MAX_PACK_BYTES } from "@synap-core/types/renderables";
import { ErrorSchema } from "./_codecs/_openapi.js";
import { registerOpenApi } from "./_codecs/_register.js";
import {
  errCode,
  hasScope,
  httpStatusForTrpcError,
  logger,
  type HubHono,
} from "./_shared.js";
import { assertPodAdmin } from "../../../trpc.js";
import { grantWriteDenial } from "../../../utils/grant-write-check.js";
import { configuredPodAdminBase } from "../../../utils/pod-admin-url.js";
import { toPodAdminOrigin } from "../../../utils/pod-admin-origin.js";
import {
  installRendererBundle,
  rendererBundleContentHash,
} from "../../../services/renderers/install-renderer-bundle.js";

/** The `source` stored on a lab preview's rows (the catalog source is `synap`). */
export const LAB_PREVIEW_SOURCE = "lab-preview" as const;

/** Pod admin's renderers page (`building-blocks/renderers`), or null with no public URL. */
export function rendererAdminUrl(): string | null {
  const configured = configuredPodAdminBase();
  if (configured.ok) {
    return `${configured.base.origin}/building-blocks/renderers`;
  }
  const origin = process.env.PUBLIC_URL;
  if (!origin) return null;
  try {
    return `${toPodAdminOrigin(origin)}/building-blocks/renderers`;
  } catch {
    return null;
  }
}

/** The version a lab preview is stored under: never an official version. */
export function labPreviewVersion(contentHash: string): string {
  return `lab-preview-${contentHash.slice(0, 12)}`;
}

const PreviewResponseSchema = zOpenapi
  .object({
    ok: zOpenapi.literal(true),
    slug: zOpenapi.string(),
    version: zOpenapi.string(),
    source: zOpenapi.literal(LAB_PREVIEW_SOURCE),
    contentHash: zOpenapi.string(),
    /** Pod admin's Display > Renderers page (null when the pod has no public URL). */
    adminUrl: zOpenapi.string().nullable(),
    previousVersion: zOpenapi.string().nullable(),
    setSha256: zOpenapi.string(),
    cells: zOpenapi.array(
      zOpenapi.object({
        typeKey: zOpenapi.string(),
        changeType: zOpenapi.enum(["created", "updated"]),
      })
    ),
  })
  .openapi("RendererBundleLabPreviewResponse");

export function registerRendererBundlesRoutes(app: HubHono): void {
  registerOpenApi(app, {
    method: "post",
    path: "/renderer-bundles/lab-preview",
    tags: ["Packages"],
    summary: "Preview a renderer bundle on a lab pod (unsigned)",
    description:
      "Body: the bundle definition JSON that app-bases " +
      "`scripts/build-renderer-bundle.mjs` emits. Lab pods only (403 " +
      "otherwise). Same validation and per-source sha256 checks as the " +
      "official install; no control-plane signature, no soak. The stored " +
      "row is marked `source: lab-preview`, and the next official sync " +
      "replaces it. Pod admin or that person's agent. Requires " +
      "hub-protocol.write scope.",
    responses: {
      200: {
        description: "Installed as a preview",
        schema: PreviewResponseSchema,
      },
      400: {
        description: "Invalid bundle or hash mismatch",
        schema: ErrorSchema,
      },
      403: {
        description: "Not a lab pod, or not a pod admin",
        schema: ErrorSchema,
      },
      412: {
        description: "This pod cannot run the bundle yet",
        schema: ErrorSchema,
      },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  app.post(
    "/renderer-bundles/lab-preview",
    // Who may preview, and on which pod, judged AHEAD of `bodyLimit` (which
    // reads a body with no declared length to measure it): a refused call
    // never reads its body.
    async (c, next) => {
      if (!c.get("userId")) return c.json({ error: "Unauthorized" }, 401);
      if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
        return c.json(
          { error: "Insufficient scope: hub-protocol.write required" },
          403
        );
      }
      if (!isLabPod()) {
        return c.json(
          {
            error:
              "This pod is not a lab pod: an unsigned renderer bundle preview is allowed only on a lab pod. Official bundles install through the catalog.",
          },
          403
        );
      }
      try {
        await assertPodAdmin(c.get("userId") as string);
      } catch (err) {
        if (errCode(err) === "FORBIDDEN") {
          return c.json(
            {
              error: "Only a pod admin (or their agent) can preview a bundle.",
            },
            403
          );
        }
        logger.error({ err }, "renderer lab preview: pod admin check failed");
        return c.json(
          { error: "Could not check your access." },
          httpStatusForTrpcError(err)
        );
      }

      // A scoped key must hold the install right (`package.install`) too:
      // being the pod admin's agent is not enough on its own.
      const denial = await grantWriteDenial({
        subjectType: "package",
        action: "install",
      });
      if (denial) {
        return c.json(
          { error: denial, code: "GRANT_DENIED", reasonCode: "GRANT_DENIED" },
          403
        );
      }
      return next();
    },
    // The installer's own pack limit, judged before the body is parsed.
    bodyLimit({
      maxSize: RENDERER_BUNDLE_MAX_PACK_BYTES,
      onError: (c) =>
        c.json({ error: "The bundle definition is too large." }, 413),
    }),
    async (c) => {
      let definition: unknown;
      try {
        definition = await c.req.json();
      } catch {
        return c.json(
          { error: "The body must be the bundle definition JSON." },
          400
        );
      }
      if (
        typeof definition !== "object" ||
        definition === null ||
        Array.isArray(definition)
      ) {
        return c.json(
          { error: "The body must be the bundle definition JSON." },
          400
        );
      }

      try {
        const contentHash = rendererBundleContentHash(
          definition as Record<string, unknown>
        );
        const out = await installRendererBundle(definition, {
          userId: c.get("userId") as string,
          source: LAB_PREVIEW_SOURCE,
          version: labPreviewVersion(contentHash),
          contentHash,
          labPreview: true,
        });
        return c.json(
          {
            ok: true as const,
            source: LAB_PREVIEW_SOURCE,
            adminUrl: rendererAdminUrl(),
            ...out,
          },
          200
        );
      } catch (err) {
        logger.warn({ err }, "renderer lab preview refused or failed");
        return c.json(
          {
            error:
              err instanceof Error
                ? err.message
                : "The preview could not be installed.",
          },
          httpStatusForTrpcError(err)
        );
      }
    }
  );
}
