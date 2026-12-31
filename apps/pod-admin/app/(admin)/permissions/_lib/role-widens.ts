/**
 * Does saving a role give more than it gave before? Asked before an edit
 * reaches the agents that hold it (founder decision D2): a widening save
 * waits for one plain warning, any other applies at once.
 *
 * Only permissions are compared: the role's page edits nothing else that
 * reaches an agent (where the role applies is read-only there).
 */
import { covers } from "@synap-core/types/grants";

export function roleWidens(
  before: readonly string[],
  after: readonly string[]
): boolean {
  return after.some((next) => !before.some((was) => covers(was, next)));
}

/**
 * The same question for a role for PEOPLE, whose permissions and answers are
 * read with its base: the pod's own answer (`teamRoleWidens`), so the page
 * warns exactly where the pod checks the edit as a wider one.
 */
export { teamRoleWidens } from "@synap-core/types/grants";
