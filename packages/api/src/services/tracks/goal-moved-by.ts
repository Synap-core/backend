/**
 * WHICH PLAYBOOK a goal's own check names: the template the goal was started
 * from says it (`metadata.goal.movedBy`, criterion key → playbook names). Read
 * both ways, by one rule: a check's playbooks (`goal-criterion-playbooks.ts`)
 * and a playbook's goals (`goals-naming-playbook.ts`).
 */
import type { Playbook } from "@synap/database/schema";
import { readGoalTemplate } from "../../schemas/goal-template.js";

/** Criterion key → the playbook names that move it; an unreadable template names none. */
export function movedByOf(
  metadata: unknown
): Readonly<Record<string, readonly string[]>> {
  const read = readGoalTemplate(metadata);
  return ("goal" in read ? read.goal?.movedBy : undefined) ?? {};
}

/**
 * The playbook a name means for a goal whose project lives in `home`. A name
 * can be held in several spaces: the goal's own first, then a pod-wide one.
 */
export function playbookNamed<
  P extends Pick<Playbook, "id" | "name" | "workspaceId">,
>(rows: readonly P[], name: string, home: string | null): P | undefined {
  const near = (p: P) =>
    p.workspaceId === home ? 0 : p.workspaceId === null ? 1 : 2;
  return rows
    .filter((p) => p.name === name)
    .sort((a, b) => near(a) - near(b) || a.id.localeCompare(b.id))[0];
}
