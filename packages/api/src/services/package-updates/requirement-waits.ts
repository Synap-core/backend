/**
 * How many records a template update makes WAIT, for the update's preview
 * (`space-update-preview.ts`): a step the records already stand in gains a
 * requirement (`requires: customer` on invoice `draft`), and from the apply on
 * every record there that lacks it shows "waiting on Who it bills".
 *
 * Nothing here decides what the update writes or what a wait is:
 *   - what each step gains is the ONE engine pass's own report
 *     (`enumsUpdated[].requiresAdded`, `reconcileWorkspaceFromDefinition` in
 *     its dry run), never a second diff of the template;
 *   - whether a record lacks it is the pod's waiting-on derivation
 *     (`readRequirementSources`), asked to judge the step as the update leaves
 *     it (`requiresOf`), on the records the reader may read and that are
 *     listed.
 *
 * Bounded: at most `REQUIREMENT_WAITS_MAX` records of one step are judged
 * (more reads as a floor, `atLeast`), and the whole count has the time limit a
 * refusal's update lookup has (`STATE_WAITS_LIMIT_MS`). A count that failed or
 * ran out of time says `unread`, never 0: an empty count and a failed one are
 * different facts.
 */
import {
  and,
  db,
  entities,
  eq,
  isNull,
  listableEntityWhere,
  parseLifecycleOptions,
  ProfileResolutionService,
  type StoredEnumOption,
} from "@synap/database";
import { profiles } from "@synap/database/schema";
import type { LifecycleOptionRequirement } from "@synap-core/types/lifecycle";
import type { UpdateRequirementWait } from "@synap-core/types/package-updates";
import { humanizeToken } from "@synap-core/types/vocabulary";

import { entityReadVisibleWhere } from "../../access/entity-read-floor.js";
import { readRequirementSources } from "../status/requirement-sources.js";
import { STATE_WAITS_LIMIT_MS } from "./state-waits.js";

/** The most records of one step judged; past it the count is a floor. */
export const REQUIREMENT_WAITS_MAX = 1_000;

/** One field's report entry from the engine pass, as far as this reads it. */
export interface FieldRequirementsGained {
  profile: string;
  slug: string;
  requiresAdded?: ReadonlyArray<{
    key: string;
    option: StoredEnumOption;
    blockerKeys: readonly string[];
  }>;
}

type Gained = NonNullable<FieldRequirementsGained["requiresAdded"]>[number];

/** A step's gained requirements, typed by the lifecycle's one parser. */
function parsedRequirements(
  gained: Gained
): LifecycleOptionRequirement[] | null {
  const [option] = parseLifecycleOptions([gained.option]).options;
  const requires = (option?.requires ?? []) as LifecycleOptionRequirement[];
  // A requirement the parser refused is not "nobody lacks it".
  return gained.blockerKeys.every((k) =>
    requires.some((r) => r.blockerKey === k)
  )
    ? requires
    : null;
}

/** Each gained requirement of one step, with how many records it makes wait. */
async function countStep(input: {
  userId: string;
  workspaceId: string;
  field: FieldRequirementsGained;
  gained: Gained;
  requires: LifecycleOptionRequirement[];
}): Promise<Map<string, { waiting: number; atLeast?: true }>> {
  const { userId, workspaceId, field, gained, requires } = input;
  const rows = await db
    .select({ id: entities.id, profileId: entities.profileId })
    .from(entities)
    .innerJoin(profiles, eq(profiles.id, entities.profileId))
    .where(
      and(
        eq(profiles.slug, field.profile),
        eq(entities.workspaceId, workspaceId),
        eq(entities.status, gained.key),
        isNull(entities.deletedAt),
        entityReadVisibleWhere(userId),
        listableEntityWhere()
      )
    )
    .limit(REQUIREMENT_WAITS_MAX + 1);
  const atLeast = rows.length > REQUIREMENT_WAITS_MAX;
  const judged = rows.slice(0, REQUIREMENT_WAITS_MAX);
  // `entities.status` is the step only where this field is the kind's path.
  const resolver = new ProfileResolutionService(db);
  const onPath = new Set<string>();
  for (const profileId of new Set(judged.map((r) => r.profileId))) {
    if (!profileId) continue;
    const lifecycle = await resolver.getEffectiveLifecycle(
      profileId,
      workspaceId
    );
    if (lifecycle?.propertySlug === field.slug) onPath.add(profileId);
  }
  const asks = judged
    .filter((r) => r.profileId && onPath.has(r.profileId))
    .map((r) => ({ entityId: r.id }));
  const sources = await readRequirementSources(userId, asks, {
    requiresOf: ({ profileId, status }) =>
      onPath.has(profileId) && status === gained.key ? requires : undefined,
  });
  const out = new Map<string, { waiting: number; atLeast?: true }>();
  for (const key of gained.blockerKeys) {
    const waiting = [...sources.values()].filter((list) =>
      list.some((s) => s.kind === "requirement" && s.blockerKey === key)
    ).length;
    out.set(key, { waiting, ...(atLeast ? { atLeast: true as const } : {}) });
  }
  return out;
}

/**
 * The records each gained requirement makes wait, one line per (step,
 * requirement). Never throws: what could not be counted says why.
 */
export async function requirementWaits(input: {
  userId: string;
  workspaceId: string;
  fields: readonly FieldRequirementsGained[];
  /** The kind's name, as the template gives it. */
  kindName: (slug: string) => string;
  limitMs?: number;
}): Promise<UpdateRequirementWait[]> {
  const steps = input.fields.flatMap((field) =>
    (field.requiresAdded ?? []).map((gained) => ({ field, gained }))
  );
  if (steps.length === 0) return [];
  const lines = steps.flatMap(({ field, gained }) =>
    gained.blockerKeys.map((key) => {
      const r = (gained.option.requires ?? []).find(
        (x) => (x as { blockerKey?: unknown }).blockerKey === key
      ) as { label?: unknown } | undefined;
      return {
        gained,
        key,
        line: {
          kind: input.kindName(field.profile),
          state: gained.option.label?.trim() || humanizeToken(gained.key),
          // As the wait itself names it (`requirement-sources.ts`).
          requirement:
            typeof r?.label === "string" && r.label.trim()
              ? r.label
              : humanizeToken(key),
        } satisfies UpdateRequirementWait,
      };
    })
  );
  const count = async () => {
    const counted = new Map<
      Gained,
      Map<string, { waiting: number; atLeast?: true }>
    >();
    for (const { field, gained } of steps) {
      const requires = parsedRequirements(gained);
      if (!requires) continue;
      counted.set(
        gained,
        await countStep({
          userId: input.userId,
          workspaceId: input.workspaceId,
          field,
          gained,
          requires,
        })
      );
    }
    return counted;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("counting them took too long")),
      input.limitMs ?? STATE_WAITS_LIMIT_MS
    );
  });
  try {
    const run = count();
    // One that fails after the limit answered has no one left to tell.
    run.catch(() => undefined);
    const counted = await Promise.race([run, limit]);
    return lines.map(({ gained, key, line }) => {
      const n = counted.get(gained)?.get(key);
      return n
        ? { ...line, ...n }
        : { ...line, unread: "the requirement could not be read" };
    });
  } catch (err) {
    const why = (err instanceof Error ? err.message : String(err)).slice(
      0,
      200
    );
    return lines.map(({ line }) => ({ ...line, unread: why }));
  } finally {
    clearTimeout(timer);
  }
}
