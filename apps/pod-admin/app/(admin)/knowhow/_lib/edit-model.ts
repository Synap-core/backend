/**
 * Which door an edit of a skill or a rule goes through, and what it may
 * change (`edit-form.tsx` draws it). PURE, tested at the seam
 * (`edit-model.test.ts`).
 *
 *   • A skill, or a rule written as plain words: `skills.update`. Its words
 *     are its body. Where moves between Everywhere and Only me; a space's
 *     own stays in its space (the door takes no space).
 *   • A rule the rule loop wrote: `skills.updateRule`, which takes a space,
 *     sent back with its draft, the skill it joins and the automations it
 *     runs unchanged.
 */

import { scopeOf, type WhereScope } from "../../../_lib/knowhow/knowhow-model";

/** The row fields an edit reads (`skills.get`'s skill, structural). */
export interface EditableRow {
  id: string;
  name: string;
  body?: string | null;
  scope?: string | null;
  workspaceId: string | null;
  slug?: string | null;
  description?: string | null;
  /** Holds the delivery setting (`autoLoad`) and a prose rule's strength. */
  metadata?: unknown;
  alwaysOn?: boolean | null;
  /** The agent types a skill is limited to; null or empty = every agent. */
  agentTypes?: string[] | null;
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
      .replace(/^["“”'‘’«»\s]+/, "")
      .replace(/(?<!["“”'‘’«»\s.!])["“”'‘’«»\s.!]+$/, "")
      .replace(/\s+/g, " ")
      .toLowerCase();
  const x = norm(a);
  return x.length > 0 && x === norm(b);
}

type WriteAnswer = { status: string; reason?: string };

export type ProseRuleOutcome =
  | { status: "updated" }
  /**
   * "all": every change is filed. "strength": the strength is filed, the rest
   * is saved. "words-only": the rest is filed and the strength is not.
   */
  | {
      status: "proposed";
      what: "all" | "strength" | "words-only";
      wordsSaved: boolean;
    }
  | { status: "refused"; reason?: string; wordsSaved: boolean };

/**
 * Save a prose rule whose strength changed (PURE but for the two writes it is
 * handed). The pod's strength door wants the rule's words and scope exactly as
 * stored, also when an approval replays it: so the other changes go FIRST and
 * the strength carries what they left. When they are only filed, a strength
 * request would stop matching the moment they are approved: none is filed, and
 * the person is told. A failure of the first write throws.
 */
export async function saveProseRule<S extends { kind: string }>(args: {
  stored: { intent: string; scope: S };
  /** The other changes; empty = only the strength changed. */
  patch: { body?: string; scope?: "pod" | "user"; name?: string };
  saveWords: () => Promise<WriteAnswer>;
  saveStrength: (current: {
    intent: string;
    scope: S | { kind: "pod" | "user" };
  }) => Promise<WriteAnswer>;
}): Promise<ProseRuleOutcome> {
  const { stored, patch } = args;
  const hasWords = Object.keys(patch).length > 0;
  if (hasWords) {
    const words = await args.saveWords();
    if (words.status === "proposed")
      return { status: "proposed", what: "words-only", wordsSaved: false };
    if (words.status !== "updated")
      return { status: "refused", reason: words.reason, wordsSaved: false };
  }
  let result: WriteAnswer;
  try {
    result = await args.saveStrength({
      intent: patch.body ?? stored.intent,
      scope: patch.scope ? { kind: patch.scope } : stored.scope,
    });
  } catch (err) {
    return {
      status: "refused",
      reason: (err as { message?: string }).message,
      wordsSaved: hasWords,
    };
  }
  if (result.status === "updated") return { status: "updated" };
  if (result.status === "proposed")
    return {
      status: "proposed",
      what: hasWords ? "strength" : "all",
      wordsSaved: hasWords,
    };
  return { status: "refused", reason: result.reason, wordsSaved: hasWords };
}

/** The agents a skill offers to limit it to: one per agent type, named by its agents. */
export interface AgentTypeChoice {
  agentType: string;
  label: string;
}

/**
 * The agent-type choices (PURE): one per type the pod's agents carry
 * (`agentMetadata.agentType`), labelled by the agents of that type, plus any
 * type the skill already names that no agent carries now (never dropped by
 * an edit that did not touch it).
 */
export function agentTypeChoices(
  agents: ReadonlyArray<{
    name: string | null;
    agentMetadata?: unknown;
  }>,
  current: readonly string[] | null | undefined
): AgentTypeChoice[] {
  const names = new Map<string, string[]>();
  for (const a of agents) {
    const md = a.agentMetadata as { agentType?: unknown } | null | undefined;
    const type = typeof md?.agentType === "string" ? md.agentType.trim() : "";
    if (!type) continue;
    const list = names.get(type) ?? [];
    const name = a.name?.trim();
    if (name && !list.includes(name)) list.push(name);
    names.set(type, list);
  }
  for (const type of current ?? []) if (!names.has(type)) names.set(type, []);
  return [...names.entries()]
    .map(([agentType, list]) => ({
      agentType,
      label: list.length > 0 ? list.join(", ") : agentType,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** What an edit sends for Which agents: null = every agent; unchanged = undefined. */
export function agentTypesPatch(
  before: readonly string[] | null | undefined,
  all: boolean,
  picked: readonly string[]
): string[] | null | undefined {
  const was = [...(before ?? [])].filter(Boolean).sort();
  const next = all ? [] : [...picked].filter(Boolean).sort();
  if (was.length === next.length && was.every((v, i) => v === next[i]))
    return undefined;
  return next.length === 0 ? null : next;
}
