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
 * first). The CP's RESULT is forwarded too, validated: `codeHost`
 * (`connected` | `error`) and `codeHostError` (an uppercase code), so the page
 * can move on at once or name the refusal; nothing else the hop sends is
 * forwarded.
 */

import type { Context, Hono } from "hono";
import {
  CODE_HOST_DEFAULT_RETURN_TO,
  safeCodeHostReturnTo,
} from "@synap-core/types/service-marks";
import { configuredPodAdminBase } from "./pod-admin-config.js";

const CODE_HOST_RESULTS = new Set(["connected", "error"]);
const CODE_HOST_ERROR_CODE = /^[A-Z0-9_]{1,64}$/;

/** The CP's result params that survive the hop, each validated. */
function forwardedResult(
  c: Context
): Array<readonly [name: string, value: string]> {
  const out: Array<readonly [string, string]> = [];
  const result = c.req.query("codeHost");
  if (result !== undefined && CODE_HOST_RESULTS.has(result)) {
    out.push(["codeHost", result]);
    const code = c.req.query("codeHostError");
    if (code !== undefined && CODE_HOST_ERROR_CODE.test(code)) {
      out.push(["codeHostError", code]);
    }
  }
  return out;
}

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
    const target = new URL(to, admin.base);
    for (const [name, value] of forwardedResult(c)) {
      target.searchParams.set(name, value);
    }
    return c.redirect(target.toString(), 302);
  });
}
