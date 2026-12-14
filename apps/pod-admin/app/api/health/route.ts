import {
  healthFromLedger,
  thresholdFromEnv,
} from "../../../lib/console-health";
import { getErrorLedger } from "../../../lib/error-ledger";

/**
 * Health of the console, never gated by the proxy so the deploy pipeline can
 * ask without a Kratos session. It answers from this process alone (no pod
 * call): `{ok, app, errors}`, and 503 `degraded: "render-errors"` while the
 * console has failed at least POD_ADMIN_HEALTH_ERROR_THRESHOLD (default 3)
 * renders in the last 60 s (`lib/console-health.ts`). Never prerendered: the
 * answer changes with the ledger.
 *
 * `?probe=liveness` is the container healthcheck's door: the same body, always
 * 200. A 503 here means "unhealthy" for a person or a monitor; it must never
 * make Docker mark the container unhealthy, because `synap heal` restarts an
 * unhealthy container, and a restart does not fix a render bug.
 */
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  const { status, body } = healthFromLedger(
    getErrorLedger(),
    Date.now(),
    thresholdFromEnv(process.env.POD_ADMIN_HEALTH_ERROR_THRESHOLD)
  );
  const liveness =
    new URL(request.url).searchParams.get("probe") === "liveness";
  return Response.json(body, {
    status: liveness ? 200 : status,
    headers: { "Cache-Control": "no-store" },
  });
}
