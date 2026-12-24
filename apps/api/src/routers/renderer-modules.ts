/**
 * Renderer host modules at sha-addressed, immutable URLs (decision a2e3315c):
 *
 *   GET /api/renderers/modules/:sha256   session → the module's source
 *
 * Pod admin reads the active set's manifest (`renderers.hostModuleManifest`:
 * each module's name and the sha256 its install recorded) and asks each
 * module it needs here. The URL names the bytes, so the answer never changes:
 * `Cache-Control: private, max-age=31536000, immutable` lets the browser keep
 * it across page loads, where `renderers.hostModules` (a tRPC GET, `no-store`
 * by the pod edge's default) downloaded the base set again on each one.
 *
 * Who may read: the principals a `podProcedure` query admits
 * (`admitPodReadSession` after `appSessionMiddleware()`, wired in
 * `renderer-modules-deps.ts`). Never public: the kit is licensed. `private`
 * keeps every shared cache out; `Vary: Origin` because the pod edge's CORS
 * answer depends on the Origin.
 *
 * Answers: 200 with the source (`text/css` for `tokensCss`, else
 * `text/javascript`); 400 for a malformed sha (64 lowercase hex); 404 when no
 * module of the ACTIVE set has it (an unknown sha, or one of a replaced set);
 * 500 with an error body when the read fails, never a 404.
 *
 * The sandboxed frame never fetches this URL (origin null, `connect-src
 * blob:`): the console fetches it and hands the source on, in the srcdoc or
 * over the module door, as before. No frame contract change.
 */

import { Hono, type MiddlewareHandler } from "hono";

export interface RendererModulesDeps {
  /** The session gate and the admission check, in order. */
  authenticate: MiddlewareHandler[];
  /** One module of the active set by its sha256, or null. Throws on a failed read. */
  readModule(
    sha256: string
  ): Promise<{ module: string; source: string } | null>;
}

/** A host module's sha256 as install records it: 64 lowercase hex. */
export const HOST_MODULE_SHA256 = /^[0-9a-f]{64}$/;

/** The year-long, never-revalidated cache a content-addressed answer earns. */
export const HOST_MODULE_CACHE_CONTROL = "private, max-age=31536000, immutable";

/** The answer's type: the tokens are CSS, every other module is JavaScript. */
export function hostModuleContentType(module: string): string {
  return module === "tokensCss"
    ? "text/css; charset=utf-8"
    : "text/javascript; charset=utf-8";
}

export function createRendererModulesRouter(deps: RendererModulesDeps) {
  const router = new Hono();
  router.use("*", ...deps.authenticate);

  router.get("/:sha256", async (c) => {
    const sha256 = c.req.param("sha256");
    if (!HOST_MODULE_SHA256.test(sha256)) {
      return c.json(
        {
          error:
            "A module is named by its sha256: 64 lowercase hex characters.",
          code: "BAD_REQUEST",
        },
        400
      );
    }
    let row: { module: string; source: string } | null;
    try {
      row = await deps.readModule(sha256);
    } catch {
      return c.json(
        {
          error: "The renderer module could not be read. Try again.",
          code: "INTERNAL_SERVER_ERROR",
        },
        500
      );
    }
    if (!row) {
      return c.json(
        {
          error: "No module of this pod's renderer bundle has this sha256.",
          code: "NOT_FOUND",
        },
        404
      );
    }
    return c.body(row.source, 200, {
      "Content-Type": hostModuleContentType(row.module),
      "Cache-Control": HOST_MODULE_CACHE_CONTROL,
      ETag: `"sha256:${sha256}"`,
      Vary: "Origin",
    });
  });

  return router;
}
