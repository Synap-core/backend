/**
 * A skill is judged (who may change it, whether it is a rule, how far it
 * reaches) on one read and written some time later. Its write reads the row
 * again under a lock and stands only if what was judged still holds.
 *
 * What a run writes (`RUN_COUNTER_KEYS`) and where a package stands
 * (`marketSource`) are not judged, so a long edit beside a running skill does
 * not fail because of them.
 */
import { TRPCError } from "@trpc/server";
import { eq, skills } from "@synap/database";
import { RUN_COUNTER_KEYS } from "./count-a-run.js";

type Reader = { select: (typeof import("@synap/database"))["db"]["select"] };
export type SkillRow = typeof skills.$inferSelect;

export const SKILL_CHANGED_MEANWHILE =
  "This skill changed while you were editing it. Nothing was changed: open it again and make the change once more.";

export class SkillChangedMeanwhile extends TRPCError {
  constructor() {
    super({ code: "CONFLICT", message: SKILL_CHANGED_MEANWHILE });
  }
}

const JUDGED_COLUMNS = [
  "scope",
  "category",
  "workspaceId",
  "userId",
  "approved",
  "slug",
  "kind",
  "alwaysOn",
] as const;

const ignored = new Set<string>([...RUN_COUNTER_KEYS, "marketSource"]);

const stable = (v: unknown): string =>
  JSON.stringify(v, (_k, x) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(
          Object.entries(x as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0
          )
        )
      : x
  );

/** Equal as data, whatever order an object's keys come back in. */
export const sameJson = (a: unknown, b: unknown): boolean =>
  stable(a ?? null) === stable(b ?? null);

const judgedBag = (m: unknown): string => {
  const bag = (m as Record<string, unknown> | null) ?? {};
  const source = bag.marketSource as { packageSlug?: unknown } | null;
  return stable({
    ...Object.fromEntries(Object.entries(bag).filter(([k]) => !ignored.has(k))),
    // Which package a row comes from is judged; where that package stands is not.
    packageSlug: source?.packageSlug ?? null,
  });
};

/** What the rule door also compares: the words it judges and then writes over. */
export const THE_WORDS = ["body", "name", "description"] as const;

/** What an edit of a skill judges beside the rest, and then writes over. */
export const WHAT_AN_EDIT_JUDGES = [
  "agentTypes",
  "executionMode",
  "body",
  "name",
  "description",
  "code",
  "providerSpec",
  "parameters",
  "timeoutSeconds",
  "urlPatterns",
  "inputMap",
] as const;

/** The late conflict of a write that did other work first (its automations). */
export const RULE_CHANGED_AFTER_ITS_AUTOMATIONS =
  "This rule changed while you were editing it. The rule itself was not changed, but its automations may have been: open it again and save it once more.";

/** Does what was judged differ from the row now? */
export function changedMeanwhile(
  judged: SkillRow,
  current: SkillRow,
  also: readonly (keyof SkillRow)[] = []
): boolean {
  return (
    [...JUDGED_COLUMNS, ...also].some(
      (c) => !sameJson(judged[c], current[c])
    ) || judgedBag(judged.metadata) !== judgedBag(current.metadata)
  );
}

/**
 * The row, locked for this write, after checking it is still as judged.
 * Throws `SkillChangedMeanwhile` when it is not.
 */
export async function lockAsJudged(
  tx: Reader,
  judged: SkillRow,
  also: readonly (keyof SkillRow)[] = []
): Promise<SkillRow> {
  const [current] = await tx
    .select()
    .from(skills)
    .where(eq(skills.id, judged.id))
    .for("update");
  if (!current || changedMeanwhile(judged, current, also))
    throw new SkillChangedMeanwhile();
  return current;
}
