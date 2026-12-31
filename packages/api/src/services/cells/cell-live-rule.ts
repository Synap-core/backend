/**
 * WHO MAKES A CELL VERSION LIVE — the rule, pure (no I/O), so the governance
 * gate (`utils/permission-check.ts`) and the review ladder
 * (`routers/proposals/review-authority.ts`) read the same words and the same
 * predicate. The check against the database is `cellLiveRefusal`
 * (`cell-live-authority.ts`).
 *
 * Founder decisions (6 Dec 2026, confirmed 7 Dec 2026, cell page plan
 * 98b7dd37): an OWNER or ADMIN of the cell's space makes a version live (a pod
 * admin for a pod-wide cell), any version including their own. An agent
 * proposes, unless the pod's settings let agents define cells by themselves
 * and its person could make the cell live (30 Dec 2026). A space editor
 * proposes too: their write is filed as a `cell/define` proposal, and only an
 * owner or admin approves it.
 *
 * Not covered by this rule, on purpose: an install a person approves (the
 * install doors stamp `trustLevel: "installed"`: `market.install`,
 * `/packages/apply`, `cells.install`, Hub `POST /cells/install`, renderer
 * bundles and their boot re-install), peer sync (`routers/sync.ts`, a
 * replication, not a write by a person). Those keep their own gates.
 */

import { isSpaceManageRole } from "@synap-core/types/workspaces";

/** Machine-readable reason on a refusal. */
export const CELL_LIVE_REQUIRES_ADMIN = "CELL_LIVE_REQUIRES_ADMIN" as const;

/**
 * Does this governed write (or proposal) make a cell version live, or let a
 * live one reach websites? The `cell/define` and `cell/allow_sites` doors, and the legacy `widget/register` payload its executor
 * still applies through the same path.
 */
export function makesCellLive(
  subjectType: string | null | undefined,
  action: string | null | undefined
): boolean {
  return (
    (subjectType === "cell" &&
      (action === "define" || action === "allow_sites")) ||
    (subjectType === "widget" && action === "register")
  );
}

/** May this space role make a cell version live? */
export function roleMakesCellLive(role: string | null | undefined): boolean {
  return isSpaceManageRole(role);
}

/**
 * The sentence a refused person reads: who can, and the route that is open to
 * them. Developer-facing error text (MCP, Hub REST, tRPC), English.
 */
export function cellLiveRuleMessage(scope: "space" | "pod"): string {
  return scope === "pod"
    ? "Only a pod admin can make a pod-wide cell version live: every space draws it. " +
        "Nothing was made live. Save your change as a draft and send it for review " +
        "(tRPC cells.versions.saveDraft, then cells.versions.sendForReview), or " +
        "name a space (workspaceId) to define the cell there."
    : "Only an owner or admin of this space can make a cell version live. " +
        "Nothing was made live. Save your change as a draft and send it for review " +
        "(tRPC cells.versions.saveDraft, then cells.versions.sendForReview): " +
        "an owner or admin of the space approves it. An agent uses " +
        "synap_create_cell (REST: POST /api/hub/cells/define).";
}
