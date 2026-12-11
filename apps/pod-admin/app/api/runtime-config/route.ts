/**
 * The console's pod address, from its own origin. Public configuration (it is
 * already in every page); no gate (`/api/*` is outside the proxy matcher).
 * Read at request time, never cached: a managed pod moves to its claimed
 * hostname without a rebuild. The browser asks it when the root layout's prop
 * did not reach it (`lib/pod-address.ts`).
 */
import { serverPodUrl } from "../../../lib/public-pod-url";

export const dynamic = "force-dynamic";

export function GET() {
  const podUrl = serverPodUrl();
  return Response.json(
    podUrl
      ? { podUrl }
      : { podUrl: "", error: "POD_PUBLIC_URL_NOT_CONFIGURED" },
    {
      status: podUrl ? 200 : 503,
      headers: { "Cache-Control": "no-store" },
    }
  );
}
