/**
 * WHICH PLAYBOOK a goal's own check names: the template the goal was started
 * from says it (`metadata.goal.movedBy`, criterion key → playbook names). Read
 * both ways, by one rule: a check's playbooks (`goal-criterion-playbooks.ts`)
 * and a playbook's goals (`goals-naming-playbook.ts`).
 */
import { drizzleSql, inArray, or, playbooks } from "@synap/database";
import type { Playbook } from "@synap/database/schema";
import { readMarketSource } from "../capabilities/market-source.js";
import { playbookNameStamp } from "../playbooks/template-playbook-names.js";
import { readGoalTemplate } from "../../schemas/goal-template.js";

/** Criterion key → the playbook names that move it; an unreadable template names none. */
export function movedByOf(
  metadata: unknown
): Readonly<Record<string, readonly string[]>> {
  const read = readGoalTemplate(metadata);
  return ("goal" in read ? read.goal?.movedBy : undefined) ?? {};
}

/** The name a template installed it under; `null` for one a person wrote. */
function givenName(p: Pick<Playbook, "metadata">): string | null {
  const slug = readMarketSource(
    p.metadata as Record<string, unknown> | null
  )?.packageSlug;
  return slug ? playbookNameStamp(p as Playbook, slug) : null;
}

/** The names a playbook goes by in a template: the one it gave, then the shown one. */
export function playbookTemplateNames(
  p: Pick<Playbook, "name" | "metadata">
): string[] {
  const given = givenName(p);
  return given && given !== p.name ? [given, p.name] : [p.name];
}

/** The rows any of `names` can mean: what {@link playbookNamed} picks from. */
export const playbooksNamedWhere = (names: readonly string[]) =>
  or(
    inArray(playbooks.name, [...names]),
    inArray(
      drizzleSql`${playbooks.metadata} #>> '{marketSource,baseline,name}'`,
      [...names]
    )
  );

/**
 * The playbook a template's name means for a goal whose project lives in
 * `home`: the one a template installed under that name, whatever its person
 * calls it now, before one that only shows it. A name can be held in several
 * spaces: the goal's own first, then a pod-wide one.
 */
export function playbookNamed<
  P extends Pick<Playbook, "id" | "name" | "workspaceId" | "metadata">,
>(rows: readonly P[], name: string, home: string | null): P | undefined {
  const near = (p: P) =>
    p.workspaceId === home ? 0 : p.workspaceId === null ? 1 : 2;
  // One a person wrote under the same name was never the template's.
  const given = (p: P) => (givenName(p) === name ? 0 : 1);
  return rows
    .filter((p) => playbookTemplateNames(p).includes(name))
    .sort(
      (a, b) =>
        given(a) - given(b) || near(a) - near(b) || a.id.localeCompare(b.id)
    )[0];
}
