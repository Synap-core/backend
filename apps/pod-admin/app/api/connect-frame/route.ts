/**
 * Which hosts the pod trusts to draw the broker's Connect UI in a frame
 * (`lib/connect-frame.ts`): the same answer the proxy builds the frame policy
 * from, so the page's own check and the policy never disagree. Public
 * configuration (hosts, no secret); no gate (`/api/*` is outside the proxy
 * matcher). Read at request time, never cached.
 */
import { connectFrameTrust } from "../../../lib/connect-frame";

export const dynamic = "force-dynamic";

export function GET() {
  return Response.json(connectFrameTrust(process.env), {
    headers: { "Cache-Control": "no-store" },
  });
}
