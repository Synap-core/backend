/**
 * `GET /admin/code-host` on the POD host → the pod console's code-host card
 * (the page the connect was started from, else Sources `/sources`; plan
 * 388d5136 lane A4).
 *
 * The Control Plane's GitHub confirm page links back to
 * `https://<pod host><returnPath>` (control-plane-api `pod-code-host.ts`,
 * `returnPath` = `CODE_HOST_RETURN_PATH`, packages/api
 * `services/github/code-host.ts`). The CP knows only the PROVEN pod host, not
 * the console (same rule as `link-cloud-bounce.ts`); the pod, which knows its
 * console through `configuredPodAdminBase`, sends the browser on. Of the query
 * only `returnTo` is read, and only when it is an allow-listed pod admin path
 * (`safeCodeHostReturnTo`, the rule `preferences.connectCodeHost` checked
 * first); nothing else the hop sends is forwarded.
 */

import type { Hono } from "hono";
import {
  CODE_HOST_DEFAULT_RETURN_TO,
  safeCodeHostReturnTo,
} from "@synap-core/types/service-marks";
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
    const to =
      safeCodeHostReturnTo(c.req.query("returnTo")) ??
      CODE_HOST_DEFAULT_RETURN_TO;
    return c.redirect(new URL(to, admin.base).toString(), 302);
  });
}
