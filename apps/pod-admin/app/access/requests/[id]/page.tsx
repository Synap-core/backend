/**
 * /access/requests/[id] — allow a request to widen an EXISTING key (Access
 * P3, design 8a6437cb §5 variant 5A). A refusal the pod recorded, or an
 * agent asking (`synap_request_access`), files ONE open request per key;
 * Requests (Needs you) and "Refused lately" open it here, and so does the
 * console link the pod puts on its needs-you row (`accessRequestConsoleTarget`).
 *
 * A receiver, like `/keys/requests/[id]`: the server half reads the headers
 * so the page says which pod asks and who the reader is signed in as. Auth:
 * `lib/route-policy.ts` lists `/access/requests/` as signed-in only; the pod
 * answers only the key's owner or a pod admin (anyone else is NOT_FOUND).
 */

import { headers } from "next/headers";
import { AccessRequestReview } from "./AccessRequestReview";

export const dynamic = "force-dynamic";

export default async function AccessRequestPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const h = await headers();
  return (
    <AccessRequestReview
      requestId={id}
      podHost={h.get("host") ?? undefined}
      identity={h.get("x-pod-admin-email") ?? undefined}
    />
  );
}
