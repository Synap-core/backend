/**
 * Where a request about ONE existing object opens: on the object itself, the
 * change shown in place (founder, 6 Dec 2026: "opening a proposal opens the
 * underlying object, not the proposal card"). Pure.
 *
 * It redirects a document, an entity or a session that the request updates,
 * while it waits or once decided (approved, applied by a rule, refused). It
 * stays on the request page for everything the object's page cannot decide:
 *   - a create (no object yet) or a delete (the object is going away);
 *   - a capture graph (many objects at once);
 *   - a failed or stopped approval, a withdrawn or expired request (the
 *     request page owns their next step);
 *   - a target the object pages do not host.
 * `?details=1` keeps the full request card for anyone who asks for it.
 * A choice only the request page offers (which twin, a tool run's values) is
 * `decidesOnObject`'s: those requests are never about one existing object.
 */

import { resolveProposalAction } from "@synap-core/types/proposals";
import { isUuid } from "../../../lib/format";
import { isGraphPayload } from "./proposal-review-model";

/** The object pages that draw "a change on the object" (`/open/<kind>/<id>`). */
const OBJECT_KIND_OF_TARGET: Readonly<Record<string, string>> = {
  document: "document",
  entity: "entity",
  focus_session: "session",
};

/** Waiting, or decided with a verdict the object's page can say. */
const OPENS_ON_OBJECT: ReadonlySet<string> = new Set([
  "pending",
  "approved",
  "auto_approved",
  "rejected",
]);

export function proposalObjectPath(
  p: {
    id: string;
    status: string;
    proposalType?: string | null;
    targetType?: string | null;
    targetId?: string | null;
    data?: unknown;
  },
  { details }: { details: boolean }
): string | null {
  if (details) return null;
  if (!OPENS_ON_OBJECT.has(p.status)) return null;
  const kind = p.targetType ? OBJECT_KIND_OF_TARGET[p.targetType] : undefined;
  if (!kind || !p.targetId || !isUuid(p.targetId)) return null;
  if (isGraphPayload(p.data)) return null;
  const action = resolveProposalAction({
    proposalType: p.proposalType ?? "",
    data: p.data,
  });
  if (action === "create" || action === "delete") return null;
  return `/open/${kind}/${encodeURIComponent(p.targetId)}?change=${encodeURIComponent(p.id)}`;
}
