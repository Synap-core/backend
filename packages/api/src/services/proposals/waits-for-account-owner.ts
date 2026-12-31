/**
 * What the filer of a request is told when it is another person's own: a run
 * that uses the account of somebody else (`personalRequestOwner`,
 * @synap/database) is theirs alone to see and decide, so the filer will not
 * see it in their lists, and the answer to their filing says why.
 */
import { personalRequestOwner } from "@synap/database";

export const WAITS_FOR_ACCOUNT_OWNER =
  "This request uses another person's own account, so it waits for that person: only they can see and decide it.";

/** The filer's answer, or undefined when the request is theirs or nobody's. */
export function waitsForAccountOwner(
  proposal: Parameters<typeof personalRequestOwner>[0],
  filerUserId: string
): string | undefined {
  const owner = personalRequestOwner(proposal);
  return typeof owner === "string" && owner !== filerUserId
    ? WAITS_FOR_ACCOUNT_OWNER
    : undefined;
}
