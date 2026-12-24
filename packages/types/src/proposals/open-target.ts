/**
 * WHERE A REQUEST OPENS: on the object it is about, the change drawn there
 * (founder, 7 Dec 2026: "the link to an update is a link to the view with,
 * inside of it, the update"). THE rule every surface reads: pod admin's
 * request page, its Review and History lists and an object's history line
 * (and relay, when it reads requests again). Moved here from pod admin
 * (`proposal-object-path.ts`) so no surface forks it. Pure.
 *
 * It opens `/open/<page>/<id>?change=<request id>`:
 *   - a request that changes ONE existing object whose page draws a change
 *     (`PROPOSAL_OBJECT_PAGES`), while it waits or once decided (approved,
 *     applied by a rule, refused): the page draws it waiting, or its decided
 *     line above the object;
 *   - an approved create: the ONE object it made (`landed`, the pod's read of
 *     what the approval made that the reader may open), decided line above;
 *   - a DOCUMENT create still waiting: the page of the id it will be written
 *     under (founder, 15 Dec 2026: pending creates open on the object page).
 *     The filer reserves it (`data.id`, read first as the request's target)
 *     and the approval writes the row under exactly `targetId`, so the page
 *     is the document's own; it draws "not created yet" until then.
 *   - a whiteboard change (`update_shapes`, `delete_shapes`): its board's
 *     page, `/open/view/<viewId>`. The request targets the board's DOCUMENT
 *     (`targetId`); the page is its view, named by the payload
 *     (`boardViewIdOf`). The board draws the change on itself.
 * It stays on the request page (null) for everything with no such object:
 *   - any other create still waiting, a create refused (no object, nor ever
 *     one), a create with no readable target id; a delete or removal (the
 *     object is going away; a document delete (`document/delete`) opens on
 *     the request page too, until the object page draws a pending delete);
 *   - a capture graph (many objects at once), or an item pack (N records
 *     reviewed item by item; its target is the pack's own id, no object);
 *   - a failed or stopped approval, a withdrawn or expired request (the
 *     request page owns their next step);
 *   - a whiteboard placement (`place`): it has no preview on the board yet;
 *   - a target no object page draws a change on (outside-world actions, tool
 *     runs, installs, grants, keys, ...);
 *   - `?details=1`, the full request card for anyone who asks for it.
 */

import { resolveProposalAction } from "./action.js";
import { isItemPackProposal, isProposalGraph } from "./landed.js";
import { isLikelyUUID } from "./proposal-utils.js";
import { normalizeObjectKind } from "../vocabulary/object-kinds.js";
import { boardViewIdOf } from "../whiteboard/proposed-board.js";

/**
 * The object pages that draw a change on their object (`/open/<page>/<id>`),
 * keyed by the object kind a request names (`normalizeObjectKind` of its
 * target, or a landed object's kind). A kind joins only when its page holds
 * the waiting changes and draws their door: pod admin's tripwire
 * `proposal-object-pages` reads this table and checks each page.
 */
export const PROPOSAL_OBJECT_PAGES = {
  document: "document",
  entity: "entity",
  session: "session",
  skill: "skill",
  // A rule is a `skills` row (`services/rules`), drawn on the skill's page.
  rule: "skill",
  // A board's change is drawn on the board's view, named by its payload
  // (`boardViewIdOf`), never by the target (the board's document).
  whiteboard: "view",
} as const satisfies Readonly<Record<string, string>>;

export type ProposalObjectPage =
  (typeof PROPOSAL_OBJECT_PAGES)[keyof typeof PROPOSAL_OBJECT_PAGES];

/** Waiting, or decided with a verdict the object's page can say. */
const OPENS_ON_OBJECT: ReadonlySet<string> = new Set([
  "pending",
  "approved",
  "auto_approved",
  "rejected",
]);

/** Applied: an approved create has made its object. */
const APPLIED: ReadonlySet<string> = new Set(["approved", "auto_approved"]);

/**
 * The pages whose object a waiting create names up front: the id the filer
 * reserved, the one its approval writes (`document/create` writes
 * `proposal.targetId`). Their page draws the object not created yet.
 */
const RESERVED_CREATE_PAGES: ReadonlySet<ProposalObjectPage> = new Set([
  "document",
]);

/** The object is going away: nothing to open it on. */
const REMOVALS: ReadonlySet<string> = new Set([
  "delete",
  "remove",
  "detach",
  "unlink",
]);

/** The request fields the rule reads: a stored row or a list row both fit. */
export interface ProposalOpenFacts {
  id: string;
  status: string;
  proposalType?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  data?: unknown;
  /**
   * What its approval made that the reader may open (`proposals.get` /
   * `proposals.list` → `landed`). Read for an approved create only.
   */
  landed?: ReadonlyArray<{
    kind: string;
    id: string;
    role?: string | null;
  }> | null;
}

/** The object a request opens on, and the request named in its address. */
export interface ProposalOpenTarget {
  page: ProposalObjectPage;
  id: string;
  /** The request's id: `?change=`. */
  change: string;
}

/** The page that draws a change on this kind of object, or null. */
export function proposalObjectPageOf(
  kind: string | null | undefined
): ProposalObjectPage | null {
  if (!kind || !kind.trim()) return null;
  const k = normalizeObjectKind(kind);
  return Object.prototype.hasOwnProperty.call(PROPOSAL_OBJECT_PAGES, k)
    ? PROPOSAL_OBJECT_PAGES[k as keyof typeof PROPOSAL_OBJECT_PAGES]
    : null;
}

/** The ONE object an approved create made, on a page that draws it; else null. */
function madeObject(
  p: ProposalOpenFacts
): { page: ProposalObjectPage; id: string } | null {
  if (!APPLIED.has(p.status)) return null;
  const made = (p.landed ?? []).flatMap((o) => {
    const page = o.role === "created" ? proposalObjectPageOf(o.kind) : null;
    return page && isLikelyUUID(o.id) ? [{ page, id: o.id }] : [];
  });
  return made.length === 1 ? made[0]! : null;
}

/** A waiting create's reserved object, on a page that draws it not created yet; else null. */
function reservedObject(
  p: ProposalOpenFacts
): { page: ProposalObjectPage; id: string } | null {
  if (p.status !== "pending") return null;
  const page = proposalObjectPageOf(p.targetType);
  if (!page || !RESERVED_CREATE_PAGES.has(page)) return null;
  return p.targetId && isLikelyUUID(p.targetId)
    ? { page, id: p.targetId }
    : null;
}

/** Where a request opens on its object, or null: its own request page. */
export function proposalOpenTarget(
  p: ProposalOpenFacts,
  { details = false }: { details?: boolean } = {}
): ProposalOpenTarget | null {
  if (details) return null;
  if (!OPENS_ON_OBJECT.has(p.status)) return null;
  if (isProposalGraph(p) || isItemPackProposal(p)) return null;
  const action = resolveProposalAction({
    proposalType: p.proposalType ?? "",
    data: p.data,
  });
  if (REMOVALS.has(action)) return null;
  if (action === "create") {
    const made = madeObject(p) ?? reservedObject(p);
    return made ? { ...made, change: p.id } : null;
  }
  const page = proposalObjectPageOf(p.targetType);
  if (!page) return null;
  if (normalizeObjectKind(p.targetType) === "whiteboard") {
    // Only a change the board draws; a placement stays on the request page.
    const board = boardViewIdOf(p);
    return board && isLikelyUUID(board.viewId)
      ? { page, id: board.viewId, change: p.id }
      : null;
  }
  if (!p.targetId || !isLikelyUUID(p.targetId)) return null;
  return { page, id: p.targetId, change: p.id };
}

/** The address of {@link proposalOpenTarget}: `/open/<page>/<id>?change=<id>`. */
export function proposalOpenPath(
  p: ProposalOpenFacts,
  opts: { details?: boolean } = {}
): string | null {
  const target = proposalOpenTarget(p, opts);
  return target
    ? `/open/${target.page}/${encodeURIComponent(target.id)}?change=${encodeURIComponent(target.change)}`
    : null;
}
