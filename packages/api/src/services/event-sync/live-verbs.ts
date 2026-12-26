/**
 * The verbs a LIVE source is read through, and the lock that keeps them to the
 * person. A kind declared `mode: "live"` (`sync-mapping.ts`) is read on demand
 * by `connectors.liveRecords` and never copied, indexed, embedded or given to an
 * AI (a service may forbid all four). So the verbs its mapping names (the list
 * and, one level down, the items) run only for that door, whoever else asks:
 * a person's own run, an agent, an approved proposal, an automation, a playbook.
 *
 * This file reads RAW metadata on purpose (no schema parse): a mapping that no
 * longer validates still locks its verbs, never opens them. It imports nothing
 * from the capability runner, which imports it.
 */

import { drizzleSql } from "@synap/database";

export const LIVE_SOURCE_REFUSAL =
  "This service lets only the person read its content, live: it is never kept, searched or handed to an AI, a script or an automation.";

type Rec = Record<string, unknown>;

function rec(v: unknown): Rec | undefined {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Rec)
    : undefined;
}

/** The mappings of a tool row's `sync.kinds` declared `mode: "live"`. */
function liveMappings(metadata: unknown): Rec[] {
  const kinds = rec(rec(rec(metadata)?.sync)?.kinds);
  if (!kinds) return [];
  return Object.values(kinds)
    .map((k) => rec(rec(k)?.mapping))
    .filter((m): m is Rec => m?.mode === "live");
}

/** Whether a tool row declares any live kind. */
export function toolHasLiveKind(metadata: unknown): boolean {
  return liveMappings(metadata).length > 0;
}

/**
 * The column every loader of a skill to run selects (`liveSource`): whether a
 * `mode: "live"` mapping of any tool row names this skill's verb, as its list
 * verb or its items verb. By NAME, not by the skill's tool edge: a missing edge
 * must never open the lock. Both sides are written out in raw SQL: in a
 * single-table select drizzle prints a column without its table, which would
 * resolve `name` to the inner table. Read on the same query that loads the skill, so
 * the lock costs no second read.
 */
export const liveSourceVerbColumn = drizzleSql<boolean>`exists (
  select 1 from "tools" "live_tool"
  where jsonb_path_exists(
    "live_tool"."metadata",
    '$.sync.kinds.* ? (@.mapping.mode == "live" && (@.mapping.read.verb == $v || @.mapping.read.items.read.verb == $v))',
    jsonb_build_object('v', "skills"."name"::text)
  )
)`;

/**
 * The refusal for a run of a verb a live mapping names, unless the caller is
 * the live read itself (`liveRead`, internal only). `liveSource` is the
 * loader's column (`liveSourceVerbColumn`), a REQUIRED field of `ResolvedSkillRow`:
 * a loader that does not select it does not compile.
 */
export function refuseLiveSourceVerb(
  skill: { liveSource: boolean },
  liveRead: boolean | undefined
): { kind: "error"; message: string; errorClass: "permission" } | null {
  if (liveRead || !skill.liveSource) return null;
  return {
    kind: "error",
    message: LIVE_SOURCE_REFUSAL,
    errorClass: "permission",
  };
}
