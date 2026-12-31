/**
 * AN APPROVED REQUEST KEEPS ITS ASKER'S ACCOUNT (founder, 31 Dec 2026: the pod
 * never switches accounts quietly).
 *
 * An approved request runs as the person who approved it. With a PERSONAL
 * connection (a sign-in, a verified code host, a key looked up per person)
 * that is another account than the one the request was made with, so such a run
 * is refused and nothing is sent. A key the tool holds is the same for both
 * and runs.
 *
 * The asker is already on the proposal (`askerOf`), so a request filed before
 * this rule is held to it too. An asker that cannot be told is treated as
 * another person: refused, on a personal connection only.
 */

import { db, eq } from "@synap/database";
import { users, type tools } from "@synap/database/schema";
import { createLogger } from "@synap-core/core";
import type { ProposalExecutorArgs } from "../routers/proposals/execution-registry.js";

const logger = createLogger({ module: "askers-account" });

type Way = Pick<
  typeof tools.$inferSelect,
  "authBinding" | "authMethod" | "credentialRef"
>;

/** Does this row act with a connection of the person running it? */
export function isPersonalConnection(row: Way): boolean {
  return (
    row.authBinding === "per_user" ||
    /^(nango|code-host):\/\//i.test(row.credentialRef ?? "")
  );
}

/** The person a request was made for. */
export interface Asker {
  id: string;
  /**
   * May they approve this request themselves (the space's approval policy may
   * leave it to its admins)? Null when it could not be read. Asked only to
   * word a refusal.
   */
  mayApprove: () => Promise<boolean | null>;
}

/** The columns of the proposal this reads. */
type AskedProposal = Pick<
  ProposalExecutorArgs["proposal"],
  | "id"
  | "targetType"
  | "targetId"
  | "proposalType"
  | "workspaceId"
  | "sessionId"
  | "projectId"
  | "data"
  | "subjectUserId"
  | "proposedByUserId"
  | "agentUserId"
  | "createdBy"
>;

/**
 * The PERSON a request was made for: the user it was filed as
 * (`subject_user_id`, 0248; an older row has the proposer, the agent or the
 * author). An agent that acts as itself has no account of its own: it asks for
 * the person who answers for it (`users.created_by_user_id`). Null when the
 * row names nobody. The approver's own request needs no read.
 */
export async function askerOf(
  proposal: AskedProposal,
  approver: string
): Promise<Asker | null> {
  const filedAs =
    proposal.subjectUserId ??
    proposal.proposedByUserId ??
    proposal.agentUserId ??
    proposal.createdBy ??
    null;
  if (!filedAs) return null;
  const asker = (id: string): Asker => ({
    id,
    mayApprove: () => mayApproveOwn(proposal, id),
  });
  if (filedAs === approver) return asker(approver);
  const [row] = await db
    .select({ type: users.userType, owner: users.createdByUserId })
    .from(users)
    .where(eq(users.id, filedAs))
    .limit(1);
  const id = row?.type === "agent" ? row.owner : filedAs;
  return id ? asker(id) : null;
}

/**
 * The approval rule's own answer for the asker. It only words the refusal, so
 * a read that fails is "not known", never a failed approval.
 */
export async function mayApproveOwn(
  proposal: AskedProposal,
  asker: string
): Promise<boolean | null> {
  try {
    const { computeCanReviewApproval } =
      await import("../routers/proposals/review-authority.js");
    const { allowed } = await computeCanReviewApproval({
      proposal: {
        ...proposal,
        subjectUserId: proposal.subjectUserId ?? null,
        createdBy: proposal.createdBy ?? null,
      },
      userId: asker,
      roster: true,
      purpose: "approve",
    });
    return allowed;
  } catch (err) {
    logger.warn(
      { err, proposalId: proposal.id },
      "could not read whether the asker may approve their own request"
    );
    return null;
  }
}

/**
 * The refusal of an approved run that would act with somebody else's personal
 * connection, or null when it may go on. `askedAs` absent: not an approval's
 * replay, nothing to hold.
 */
export async function askersAccountRefusal(args: {
  askedAs: Asker | null | undefined;
  runsAs: string;
  /** The rows the call may be made with. */
  rows: readonly Way[];
}): Promise<string | null> {
  if (args.askedAs === undefined || args.askedAs?.id === args.runsAs)
    return null;
  if (!args.rows.some(isPersonalConnection)) return null;
  return askersAccountMessage(args.askedAs);
}

/** What the approver reads: who can approve it, when they can, and what to do. */
export async function askersAccountMessage(
  asker: Asker | null
): Promise<string> {
  const [row] = asker
    ? await db
        .select({ name: users.name })
        .from(users)
        .where(eq(users.id, asker.id))
        .limit(1)
    : [];
  const name = row?.name?.trim() || null;
  const account = name ? `${name}'s account` : "another person's account";
  const said = `This was asked with ${account}, so nothing was sent.`;
  const who = name ?? "The person who asked";
  const mayApprove = asker ? await asker.mayApprove() : null;
  if (mayApprove === true)
    return `${said} ${who} can approve it, or you can ask for it yourself.`;
  if (mayApprove === false)
    return `${said} ${who} may not approve it here, so nobody can. ${who} can do it themselves, or you can ask for it yourself.`;
  return `${said} You can ask for it yourself.`;
}
