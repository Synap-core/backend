/**
 * The refusal envelope (Approvals v2 design dbd81816 §5.3, wave 1 "agents
 * ask"): a refusal of something an agent may ASK for carries the request the
 * pod already filed for it, so the agent hands the person one link and goes
 * on, instead of saying "I can't" or sending the person to a settings page.
 *
 *   { status: "denied", code, reason, permission?, request?: RefusalRequest }
 *
 * The request is the key's ONE open access request (`fileAccessRequest`, the
 * one writer of `access_requests`), filed by the refusal itself
 * (`noteAccessRefusal`). Who decides it: the person the agent works for when
 * they hold every permission it asks, else a pod admin
 * (`accessRequestDecider`).
 *
 * No logger import: the write gate (`grant-write-check.ts`) imports this
 * module, and realtime bundles that gate without `@synap-core/core`.
 */

import { accessRequestReviewUrl } from "../../utils/pod-admin-origin.js";

/** The request a refusal filed, as the refusal carries it. */
export interface RefusalRequest {
  readonly kind: "access_request";
  readonly id: string;
  /** Its review page in pod admin (one approval); null when the pod has no public URL. */
  readonly url: string | null;
  readonly status: "open";
}

/** The request a refusal filed, by its id. */
export function refusalRequestOf(id: string): RefusalRequest {
  return {
    kind: "access_request",
    id,
    url: accessRequestReviewUrl(id),
    status: "open",
  };
}

/**
 * The words a refusal adds when it filed a request: its id and where the
 * person allows it. Never a settings page, never "full access".
 */
export function filedRequestSentence(request: RefusalRequest): string {
  const where = request.url ? ` at ${request.url}` : "";
  return `Filed a request: ${request.id}. The person allows it with one approval${where}, and this same key gets it (no new key).`;
}
