/**
 * Does saving a role give more than it gave before? Asked before an edit
 * reaches the agents that hold it (founder decision D2): a widening save
 * waits for one plain warning, any other applies at once.
 *
 * Only permissions are compared: the role's page edits nothing else that
 * reaches an agent (where the role applies is read-only there).
 */
import {
  ANSWERED_ROLE_ACTS,
  answerWithin,
  covers,
  roleAnswer,
  type MemberRole,
  type TeamRoleActs,
} from "@synap-core/types/grants";

export function roleWidens(
  before: readonly string[],
  after: readonly string[]
): boolean {
  return after.some((next) => !before.some((was) => covers(was, next)));
}

/**
 * The same question for what a role for people answers (delete, post,
 * approve, …): an act is widened when the role would answer it more freely
 * than before, each side compared by what it EFFECTIVELY allows (its own
 * answer, else its base's default, never past its base). Never by the stored
 * words: "goes ahead" stored on a role that could not go ahead anyway widens
 * nothing.
 */
export function actsWiden(
  base: MemberRole,
  before: TeamRoleActs | null | undefined,
  after: TeamRoleActs | null | undefined
): boolean {
  return ANSWERED_ROLE_ACTS.some(
    (act) =>
      !answerWithin(
        roleAnswer({ base, acts: after }, act),
        roleAnswer({ base, acts: before }, act)
      )
  );
}
