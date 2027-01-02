/**
 * Who decides a rule for the WHOLE POD.
 *
 * Every agent of the pod reads such a rule, so it is a pod admin's to make, as
 * it is theirs to publish a pod-wide skill (`skills/skill-write-authority.ts`)
 * and to change one (`./update.ts`). Anybody else's is a request a pod admin
 * decides, and it is applied by the approver's own right.
 *
 * Both doors of the rule (`./create.ts`, `./update.ts`) ask it here, so the
 * answer has one home.
 */
import { isRuleSkill, type RuleSkillLike } from "@synap-core/types/skill-rule";
import { isPodAdmin } from "../../utils/workspace-role.js";

/** A rule filed for a pod admin, whoever makes it: a person or their agent. */
export const FILED_FOR_A_POD_ADMIN = {
  personRequestsReview: true,
  forcePropose: true,
  // Filed in no session (`PermissionCheckOpts.filedInNoSession`): an option of
  // the door, not a field of a payload.
  filedInNoSession: true,
} as const;

/** What a person is told when nothing can be filed for a pod admin to decide. */
export const POD_WIDE_RULE_MADE_BY_A_POD_ADMIN =
  "A rule for the whole pod is made by a pod admin: every agent of the pod reads it. Nothing was made.";

/**
 * Is a rule of this scope made for a pod admin to decide, when `userId` (the
 * person: an agent's is its person) makes it? Only one for the whole pod, and
 * only for somebody who is not a pod admin.
 */
export async function podWideRuleNeedsAPodAdmin(
  scopeKind: "pod" | "workspace" | "user",
  userId: string
): Promise<boolean> {
  return scopeKind === "pod" && !(await isPodAdmin(userId));
}

/** What is said when a pod-wide rule's change cannot be filed for a pod admin. */
export const POD_WIDE_RULE_CHANGED_BY_A_POD_ADMIN =
  "A rule for the whole pod is changed by a pod admin: every agent of the pod reads it. Nothing was changed.";

/** A skill row as far as "is it a rule, and how far does it reach" goes. */
export type RuleRowShape = RuleSkillLike & {
  scope?: string | null;
  alwaysOn?: boolean | null;
};

const reachOf = (row: RuleRowShape): string => row.scope ?? "pod";

/**
 * Is this row one every agent reads in its place, as a rule? The pod serves by
 * `isRuleSkill` (its category, a rule block, or a `rules/` slug), and also puts
 * into every turn a row that is loaded each turn (`metadata.autoLoad`) or
 * always on (`alwaysOn`): all of them are read the same way.
 */
export const isServedAsARule = (row: RuleRowShape): boolean =>
  isRuleSkill(row) ||
  row.alwaysOn === true ||
  (typeof row.metadata === "object" &&
    row.metadata !== null &&
    (row.metadata as Record<string, unknown>).autoLoad === true);

/**
 * Is a change to this skill row, made as a skill, one for a pod admin to
 * decide? Yes for a rule for the whole pod and a person who is not a pod
 * admin, its own person included: the words, the sentence and the reach of
 * such a rule are theirs to ask for, never to write. (Turning it off and
 * deleting it have their own doors, which only take away.)
 *
 * `after` is the row as the edit leaves it (merged category, metadata, scope):
 * the row is judged as it is before AND as it will be.
 */
export async function podWideRuleChangeNeedsAPodAdmin(
  row: RuleRowShape,
  userId: string,
  after: RuleRowShape = row
): Promise<boolean> {
  const aRule = isServedAsARule(row) || isServedAsARule(after);
  const wholePod = reachOf(row) === "pod" || reachOf(after) === "pod";
  return aRule && wholePod && !(await isPodAdmin(userId));
}
