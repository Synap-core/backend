/**
 * The look a page's frame wears in this console (`lib/frame-look.ts`), read by
 * the pod's `page-preview` job so the picture of a page looks like the page.
 * No gate (`/api/*` is outside the proxy matcher), and none is needed: tokens,
 * theme and fonts are already served to the signed-out sign-in page.
 */
import { frameLook } from "../../../lib/frame-look";

export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json(await frameLook(), {
    headers: { "Cache-Control": "no-store" },
  });
}
