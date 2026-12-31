/**
 * The ONE pass that lets `applyProposalApproval` skip the key's
 * `proposal.approve` check for an ORDINARY approval made inside a trusted pod
 * app (`ordinary-approval.ts`, issued only by `routers/proposals/approve-in-app.ts`).
 *
 * Its own module with no imports, so the approval door can read it without a
 * cycle. A pass cannot be built by hand: only an object this module issued is
 * held in the set (a plain object with the same fields is refused), and it is
 * bound to one proposal. Tripwire `ordinary-approval-one-door` pins who may
 * issue one.
 */

export interface OrdinaryApprovalPass {
  readonly proposalId: string;
  /** The app's OAuth client id and name, for the audit line. */
  readonly clientId: string;
  readonly appName: string;
}

const issued = new WeakSet<object>();

/** Issue a pass for one proposal. Called by the in-app approve door only. */
export function issueOrdinaryPass(
  pass: OrdinaryApprovalPass
): OrdinaryApprovalPass {
  const frozen = Object.freeze({ ...pass });
  issued.add(frozen);
  return frozen;
}

/** Does this pass cover this proposal? Never true for a hand-made object. */
export function ordinaryPassHolds(
  pass: OrdinaryApprovalPass | null | undefined,
  proposalId: string
): boolean {
  return !!pass && issued.has(pass) && pass.proposalId === proposalId;
}
