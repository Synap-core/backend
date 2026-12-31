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

/**
 * The PERSON a request was made for: the user it was filed as
 * (`subject_user_id`, 0248; an older row has the proposer, the agent or the
 * author). An agent that acts as itself has no account of its own: it asks for
 * the person who answers for it (`users.created_by_user_id`). Null when the
 * row names nobody. The approver's own request needs no read.
 */
export async function askerOf(
  proposal: {
    subjectUserId?: string | null;
    proposedByUserId?: string | null;
    agentUserId?: string | null;
    createdBy?: string | null;
  },
  approver: string
): Promise<string | null> {
  const id =
    proposal.subjectUserId ??
    proposal.proposedByUserId ??
    proposal.agentUserId ??
    proposal.createdBy ??
    null;
  if (!id || id === approver) return id;
  const [row] = await db
    .select({ type: users.userType, owner: users.createdByUserId })
    .from(users)
    .where(eq(users.id, id))
    .limit(1);
  return row?.type === "agent" ? row.owner : id;
}

/**
 * The refusal of an approved run that would act with somebody else's personal
 * connection, or null when it may go on. `askedAs` absent: not an approval's
 * replay, nothing to hold.
 */
export async function askersAccountRefusal(args: {
  askedAs: string | null | undefined;
  runsAs: string;
  /** The rows the call may be made with. */
  rows: readonly Way[];
}): Promise<string | null> {
  if (args.askedAs === undefined || args.askedAs === args.runsAs) return null;
  if (!args.rows.some(isPersonalConnection)) return null;
  return askersAccountMessage(args.askedAs);
}

/** What the approver reads: who can approve it, and what they can do. */
export async function askersAccountMessage(
  askedAs: string | null
): Promise<string> {
  const [row] = askedAs
    ? await db
        .select({ name: users.name })
        .from(users)
        .where(eq(users.id, askedAs))
        .limit(1)
    : [];
  const name = row?.name?.trim();
  return name
    ? `This was asked with ${name}'s account, so nothing was sent. ${name} can approve it, or you can ask for it yourself.`
    : "This was asked with another person's account, so nothing was sent. The person who asked can approve it, or you can ask for it yourself.";
}
