/**
 * WHO MAY APPROVE A REQUEST — the one rule. Pure (no I/O).
 *
 * Before this module three places answered it, each with its own role list:
 *  - the review ladder's role rung (`canReviewProposal`,
 *    `routers/proposals/review-authority.ts`), with the cell and install
 *    rungs beside it;
 *  - the gate that decides whether a member's refused write can be filed at
 *    all, because someone else could approve it
 *    (`checkPermissionOrPropose`, `utils/permission-check.ts`);
 *  - the structure guideline approvers
 *    (`assertCanApproveStructureGuideline`,
 *    `services/guidelines/guideline-versions.ts`).
 * Each now asks this module, as does naming who else may decide a request
 * (`othersWhoDecide`, `services/proposals/approved-act.ts`), and the tripwire
 * `__tripwires__/one-rule-who-may-approve.test.ts` refuses a fourth answer.
 *
 * What is decided here is the AUTHORITY: which seat in a space, the request's
 * own person, or a pod admin may approve. The floors that only ever narrow it
 * (an agent never approves, nobody decides what they cannot read) stay in the
 * review ladder, which applies them before it asks this rule.
 *
 * TEAM ROLES (PR #3080): approving is an act a team role answers for,
 * `proposal.approve` (`APPROVE_ACT`, in the role vocabulary of
 * `@synap-core/types/grants`). The seat carries the role's answer
 * (`roleApproves`): the seat rung admits only when the role does not say
 * "never". A role can narrow who approves, never widen a rung: the space's
 * policy still picks the seat roles, and a seat the rung does not name is not
 * admitted whatever its role says. Callers read the answer through
 * `roleMayApprove` (`role-may-approve.ts`).
 *
 * The one place that does not read it: `approverSeatRoles`, the list of seat
 * roles the gate looks up in the database to ask whether anyone else could
 * approve a refused write. Narrowing it per candidate is heavier, so a role
 * that never approves still counts as a possible approver when a request is
 * filed; it cannot approve it.
 */

import { SPACE_MANAGE_ROLES } from "@synap-core/types/workspaces";

export { APPROVE_ACT } from "@synap-core/types/grants";

/** A space's setting: who approves an ordinary request in it. */
export type ProposalApprovalPolicy =
  "admins_only" | "any_editor" | "owner_and_admins";

/** The policy a space has when it says none. */
export const DEFAULT_APPROVAL_POLICY: ProposalApprovalPolicy =
  "owner_and_admins";

/** A space's approval policy, read from its settings (default when unset). */
export function approvalPolicyOf(
  settings:
    | { aiGovernance?: { proposalApprovalPolicy?: string | null } | null }
    | null
    | undefined
): ProposalApprovalPolicy {
  const said = settings?.aiGovernance?.proposalApprovalPolicy;
  return said === "admins_only" ||
    said === "any_editor" ||
    said === "owner_and_admins"
    ? said
    : DEFAULT_APPROVAL_POLICY;
}

/**
 * Which rung of the rule a request is judged on — what approving it does.
 *  - `policy`: an ordinary request; the space's approval policy decides.
 *  - `space-manage`: it makes a cell version live, or installs a package in
 *    a space; an owner or admin of the space decides, whatever the policy.
 *  - `guideline-audience`: a structure guideline; whom it applies to decides
 *    (founder D1). Checked ON TOP of the `policy` rung on approve (the review
 *    ladder runs first), never instead of it.
 *  - `pod-admin-only`: deleting a record for good, or an install that lands
 *    pod-wide; only a pod admin decides.
 */
export type ApprovalRung =
  "policy" | "space-manage" | "guideline-audience" | "pod-admin-only";

const POLICY_ROLES: Record<ProposalApprovalPolicy, readonly string[]> = {
  admins_only: ["owner", "admin"],
  owner_and_admins: ["owner", "admin"],
  any_editor: ["owner", "admin", "editor"],
};

/**
 * The seat roles of a space that approve a request on this rung. The list
 * form of the same table `mayApprove` reads, for a caller that must look the
 * seats up in the database (the gate asking whether anyone else could approve).
 */
export function approverSeatRoles(args: {
  rung: ApprovalRung;
  policy: ProposalApprovalPolicy;
}): readonly string[] {
  switch (args.rung) {
    case "policy":
      return POLICY_ROLES[args.policy];
    case "space-manage":
      return SPACE_MANAGE_ROLES;
    case "guideline-audience":
      // Every policy: a workspace guideline biases every member, so a member
      // who writes there decides it (founder D1).
      return POLICY_ROLES.any_editor;
    case "pod-admin-only":
      return [];
  }
}

/** Does being the request's own person admit, on this rung and place? */
function ownerAdmits(
  rung: ApprovalRung,
  policy: ProposalApprovalPolicy,
  inSpace: boolean
): boolean {
  switch (rung) {
    case "policy":
      return inSpace ? policy === "owner_and_admins" : true;
    case "guideline-audience":
      // Pod-wide it only ever applies to its subject; in a space being the
      // subject is not enough.
      return !inSpace;
    case "space-manage":
    case "pod-admin-only":
      return false;
  }
}

/** Why the rule admitted the viewer; `null` when it did not. */
export type ApprovalBasis = "seat" | "own" | "pod-admin-role" | null;

/**
 * THE RULE: may this viewer approve this request?
 *
 *  - `inSpace`: the request belongs to a space (false: pod-wide; no seat).
 *  - `seat`: the viewer's seat in that space; `role` undefined = no seat.
 *    `roleApproves`: false when the seat's team role answers `APPROVE_ACT`
 *    "never" (it narrows the seat out); undefined: no role answered.
 *  - `ownsIt`: the request is the viewer's own: they proposed it, own the
 *    agent that did, or (a guideline) it applies to them.
 *  - `viewerIsPodAdmin`: a pod admin decides on every rung.
 *
 * Answers in a fixed order (seat, own, pod admin), so a caller that narrates
 * the basis keeps the reason it gave before.
 */
export function mayApprove(args: {
  rung: ApprovalRung;
  policy: ProposalApprovalPolicy;
  inSpace: boolean;
  seat: { role: string | undefined; roleApproves?: boolean };
  ownsIt: boolean;
  viewerIsPodAdmin: boolean;
}): ApprovalBasis {
  const { rung, policy, inSpace } = args;
  const role = args.seat.role;
  if (
    inSpace &&
    role &&
    args.seat.roleApproves !== false &&
    approverSeatRoles({ rung, policy }).includes(role)
  ) {
    return "seat";
  }
  if (args.ownsIt && ownerAdmits(rung, policy, inSpace)) return "own";
  if (args.viewerIsPodAdmin) return "pod-admin-role";
  return null;
}
