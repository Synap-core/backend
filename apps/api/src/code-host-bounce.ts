/**
 * `GET /admin/code-host` on the POD host → the pod console's code-host card
 * (Réglages, `/settings/review#code-host`; plan 388d5136 lane A4).
 *
 * The Control Plane's GitHub confirm page links back to
 * `https://<pod host><returnPath>` (control-plane-api `pod-code-host.ts`,
 * `returnPath` = `CODE_HOST_RETURN_PATH`, packages/api
 * `services/github/code-host.ts`). The CP knows only the PROVEN pod host, not
 * the console (same rule as `link-cloud-bounce.ts`); the pod, which knows its
 * console through `configuredPodAdminBase`, sends the browser on. The query is
 * dropped: nothing the hop sends belongs in one.
 */

import type { Hono } from "hono";
import { configuredPodAdminBase } from "./pod-admin-config.js";

export function registerCodeHostBounce(app: Hono): void {
  app.get("/admin/code-host", (c) => {
    const admin = configuredPodAdminBase();
    if (!admin.ok) {
      return c.json(
        {
          error: "Pod Console is not configured",
          code: admin.code,
          remediation: "configure_pod_admin_url",
        },
        503
      );
    }
    c.header("Cache-Control", "no-store");
    return c.redirect(
      new URL("/settings/review#code-host", admin.base).toString(),
      302
    );
  });
}
