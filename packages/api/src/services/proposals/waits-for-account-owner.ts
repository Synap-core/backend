/**
 * What the filer of a request is told when it is another person's own: a run
 * that uses the account of somebody else (`personalRequestOwner`,
 * @synap/database) is theirs alone to see and decide, so the filer will not
 * see it in their lists, and the answer to their filing says why.
 */
import { personalRequestOwner, SEVERAL_PEOPLE } from "@synap/database";

export const WAITS_FOR_ACCOUNT_OWNER =
  "This request uses another person's own account or records, so it waits for that person: only they can see and decide it.";

/**
 * What the filer is told, and the refusal of every approval, of a request
 * that touches the own records of more than one person: nobody can approve
 * it, only refuse it. It names nobody's records.
 */
export const SEVERAL_PEOPLES_OWN =
  "This request touches records that are private to more than one person, so nobody can approve it, only refuse it. Ask for each person's part on its own.";

/** The filer's answer, or undefined when the request is theirs or nobody's. */
export function waitsForAccountOwner(
  proposal: Parameters<typeof personalRequestOwner>[0],
  filerUserId: string
): string | undefined {
  const owner = personalRequestOwner(proposal);
  if (owner === SEVERAL_PEOPLE) return SEVERAL_PEOPLES_OWN;
  return typeof owner === "string" && owner !== filerUserId
    ? WAITS_FOR_ACCOUNT_OWNER
    : undefined;
}
