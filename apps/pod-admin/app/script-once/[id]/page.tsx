/**
 * /script-once/[id] — read one script an agent filed to run once on one of
 * your computers, paste the key, and approve or refuse. The link is the one
 * the filing route answers (`reviewUrl`) and the session's room carries
 * (`scriptOnceReviewUrl`, packages/api/src/utils/pod-admin-origin.ts).
 *
 * A receiver, like `/access/requests/[id]`: the server half reads the headers
 * so the page says which pod asks and who the reader is signed in as. Auth:
 * `lib/route-policy.ts` lists `/script-once/` as signed-in only; the pod's
 * `scriptOnce.*` doors answer only the person the request belongs to.
 * The address holds the request's id and nothing else: never a key.
 */

import { headers } from "next/headers";
import { ScriptOnceReview } from "./ScriptOnceReview";

export const dynamic = "force-dynamic";

export default async function ScriptOncePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const h = await headers();
  return (
    <ScriptOnceReview
      jobId={id}
      podHost={h.get("host") ?? undefined}
      identity={h.get("x-pod-admin-email") ?? undefined}
    />
  );
}
