/**
 * WHAT A PERSON MAY APPROVE INSIDE ONE TRUSTED APP (founder, 1 Jan 2027): a
 * pod admin chooses, per trusted app, the groups of requests its people may
 * approve with a tap in the app. Everything else is approved on the pod's page.
 *
 * The pod stores the choice on the app's trust and enforces it
 * (`@synap/api` `services/proposals/ordinary-approval.ts`); pod admin draws it.
 * Pure: names, the group of each kind, and one reading of a list.
 */

/**
 * Every group the choice may name, in the order it is shown and stored. While
 * nobody chose, all of them hold.
 */
export const APP_DECIDES_GROUPS = [
  /** Adding and changing records, and writing documents. */
  "changes",
  /** Starting a playbook, and letting a run go on to its next step. */
  "followups",
  /** Adding several records at once: a simple import, or a batch of new ones. */
  "imports",
] as const;

export type AppDecidesGroup = (typeof APP_DECIDES_GROUPS)[number];

/**
 * The group of each kind of request the pod admits in an app (the pod's
 * `ORDINARY_KINDS`); a batch that adds several records is `imports` whatever its
 * kind. A kind missing here fails the pod's typecheck.
 */
export const APP_DECIDES_GROUP_OF_KIND = {
  records: "changes",
  documents: "changes",
  runs: "followups",
  steps: "followups",
  imports: "imports",
} as const satisfies Record<string, AppDecidesGroup>;

/** A list as it is stored and compared: known groups, each once, in order. */
export function normalizeAppDecides(
  list: readonly unknown[]
): AppDecidesGroup[] {
  return APP_DECIDES_GROUPS.filter((group) => list.includes(group));
}
