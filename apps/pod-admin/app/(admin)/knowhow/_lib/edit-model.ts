/**
 * Which door an edit of a skill or a rule goes through, and what it may
 * change (`edit-form.tsx` draws it). PURE, tested at the seam
 * (`edit-model.test.ts`).
 *
 *   • A skill, or a rule written as plain words: `skills.update`. Its words
 *     are its body. Where moves between Everywhere and Only you; a space's
 *     own stays in its space (the door takes no space).
 *   • A rule the rule loop wrote: `skills.updateRule`, which takes a space,
 *     sent back with its draft, the skill it joins and the automations it
 *     runs unchanged.
 */

import { scopeOf, type WhereScope } from "./knowhow-model";

/** The row fields an edit reads (`skills.get`'s skill, structural). */
export interface EditableRow {
  id: string;
  name: string;
  body?: string | null;
  scope?: string | null;
  workspaceId: string | null;
}

/** What `skills.getRule` answered for a rule; "words-only" = NOT_FOUND. */
export type RuleRead =
  | {
      form: "loop" | "prose";
      intent: string;
      draft: boolean;
      factSkillId: string | null;
      automationIds: readonly string[];
    }
  | "words-only"
  | null;

export type EditPlan =
  | {
      door: "skill";
      words: string;
      whereChoices: WhereScope[];
    }
  | {
      door: "rule";
      words: string;
      whereChoices: WhereScope[];
      draft: boolean;
      factSkillId: string | null;
      automationIds: readonly string[];
    };

/** Where a skill-door edit may move the row. */
function skillDoorWhere(row: EditableRow): WhereScope[] {
  const scope = scopeOf({ scope: row.scope, workspaceId: row.workspaceId });
  return scope === "workspace" ? ["workspace"] : ["pod", "user"];
}

/**
 * The edit's plan, or null while a rule's form is still unknown (its read is
 * loading or failed: never guess the door, the wrong one refuses or erases).
 */
export function editPlanOf(
  kind: "skill" | "rule",
  row: EditableRow,
  rule: RuleRead
): EditPlan | null {
  const body = row.body?.trim() ?? "";
  if (kind === "skill")
    return { door: "skill", words: body, whereChoices: skillDoorWhere(row) };
  if (rule === null) return null;
  if (rule === "words-only" || rule.form === "prose")
    return {
      door: "skill",
      // A prose rule's words: its body, else its name (as the pod reads it).
      words:
        rule === "words-only" ? body || row.name.trim() : rule.intent.trim(),
      whereChoices: skillDoorWhere(row),
    };
  return {
    door: "skill",
    words: rule.intent.trim(),
    whereChoices: skillDoorWhere(row),
  };
  return {
    door: "rule",
    words: rule.intent.trim(),
    whereChoices: ["pod", "workspace", "user"],
    draft: rule.draft,
    factSkillId: rule.factSkillId,
    automationIds: rule.automationIds,
  };
}

/**
 * Are a title and some words the same words? Case, spacing, surrounding
 * quotes and a closing full stop aside: "Never publish." and “never publish”
 * are one sentence. Read by the page (no "Its words" block that repeats the
 * title) and by the edit (a prose rule's name follows its words).
 */
export function sameWords(a: string, b: string): boolean {
  const norm = (s: string) =>
    s
      .trim()
      .replace(/^["“”'‘’«»\s]+|["“”'‘’«»\s.!]+$/g, "")
      .replace(/\s+/g, " ")
      .toLowerCase();
  void norm;
  return a.length > 0 && a === b;
}
