/**
 * Entity reads for a pin list. The decision of WHICH id wins stays in
 * `pinned-subject.ts`. This file only answers "which of these ids may the
 * run read?" and "what is the one fallback row?": what the run reads
 * (`runReadWhere`), in a space what everybody there reads.
 *
 * The filter and order are the automation query DSL. Copying that grammar
 * here is how a pin fallback and a query node would start to disagree.
 */
import {
  getDb,
  and,
  asc,
  desc,
  inArray,
  entities,
  drizzleSql,
  profileSlugScopeCondition,
  listableEntityWhere,
} from "@synap/database";
import { resolveFacetVisibilityScope } from "../../utils/workspace-membership.js";
import { runReadWhere } from "@synap/jobs/workers/entity-query-scope.js";
import {
  numericPropertyExpr,
  parseQueryFilterConditions,
  parseQueryOrderBy,
  queryConditionSql,
} from "@synap/jobs/workers/query-dsl.js";
import type { StepContext } from "@synap/jobs/workers/automation-executor-types.js";
import type { PinnedFallback } from "@synap/playbooks";

/**
 * Object filters do not read templates, and a stored string filter has no run
 * to template against. The empty context exists so the shared parser can be
 * called without an automation run.
 */
const BARE_CONTEXT: StepContext = {
  trigger: { payload: {}, subject: null },
  steps: {},
  automation: { id: "", state: {} },
};

/** Visible rows for a write check. Kind is NOT filtered — the caller names a mismatch. */
export async function loadVisibleEntitiesById(args: {
  ids: readonly string[];
  workspaceId: string | null;
  ownerId: string;
}): Promise<Array<{ id: string; type: string }>> {
  if (args.ids.length === 0) return [];
  const db = await getDb();
  return db
    .select({ id: entities.id, type: entities.type })
    .from(entities)
    .where(
      and(
        inArray(entities.id, [...args.ids]),
        await runReadWhere({
          workspaceId: args.workspaceId,
          ownerId: args.ownerId,
        })
      )
    );
}

/**
 * A stored query-DSL filter (`subjectProfile.filter`) as conditions on the
 * thing. An unreadable one throws `QueryFilterParseError`: it never widens a
 * set.
 */
export function storedFilterSql(filter: unknown) {
  return filter
    ? parseQueryFilterConditions(filter, BARE_CONTEXT).map(queryConditionSql)
    : [];
}

/** Visible ids of the playbook's kind. An empty slug keeps every visible type. */
export async function loadVisibleEntityIds(args: {
  ids: readonly string[];
  workspaceId: string | null;
  ownerId: string;
  profileSlug: string | null;
}): Promise<string[]> {
  if (args.ids.length === 0) return [];
  const db = await getDb();
  const conditions = [
    inArray(entities.id, [...args.ids]),
    await runReadWhere({
      workspaceId: args.workspaceId,
      ownerId: args.ownerId,
    }),
  ];
  if (args.profileSlug) {
    // The kind-aware door: a role-subject playbook's pins are its WEARERS,
    // whose `entities.type` is their primary kind, never the role slug.
    conditions.push(
      await profileSlugScopeCondition(
        db,
        args.profileSlug,
        await resolveFacetVisibilityScope(args.ownerId, args.workspaceId)
      )
    );
  }
  const rows = await db
    .select({ id: entities.id })
    .from(entities)
    .where(and(...conditions));
  return rows.map((row) => row.id);
}

/**
 * One fallback subject. Not added to the pin list. No profile slug is the
 * caller's problem — this function requires one, because a filter with no
 * kind would scan every record the person can see.
 */
export async function findFallbackSubject(args: {
  profileSlug: string;
  workspaceId: string | null;
  ownerId: string;
  fallback: PinnedFallback;
  /** The project the run files into: its demo records may be chosen. */
  projectId?: string | null;
}): Promise<string | null> {
  // Parsed before any read: an unreadable filter refuses the pick
  // (`QueryFilterParseError`), it never widens it.
  const filterSql = storedFilterSql(args.fallback.filter);
  const db = await getDb();
  const conditions = [
    // The kind-aware door: a role's wearers carry their primary kind in `type`.
    await profileSlugScopeCondition(
      db,
      args.profileSlug,
      await resolveFacetVisibilityScope(args.ownerId, args.workspaceId)
    ),
    await runReadWhere({
      workspaceId: args.workspaceId,
      ownerId: args.ownerId,
    }),
    // THE listing rule: a fallback is a pick from a LIST ("the oldest open
    // deal"), so it never lands on a probe or demo row — except the demo
    // rows of the project this run files into. (The pinned ids above are
    // chosen by id and stay open.)
    listableEntityWhere({ revealSampleOf: args.projectId }),
  ];
  conditions.push(...filterSql);

  const base = db
    .select({ id: entities.id })
    .from(entities)
    .where(and(...conditions));

  const orderBy = parseQueryOrderBy({
    orderBy: args.fallback.orderBy,
    orderDir: args.fallback.orderDir,
  });
  const orderTerms = !orderBy
    ? null
    : orderBy.kind === "column"
      ? [orderBy.dir === "asc" ? asc(orderBy.column) : desc(orderBy.column)]
      : [
          orderBy.dir === "asc"
            ? asc(numericPropertyExpr(orderBy.propKey))
            : desc(numericPropertyExpr(orderBy.propKey)),
          orderBy.dir === "asc"
            ? asc(drizzleSql`${entities.properties}->>${orderBy.propKey}`)
            : desc(drizzleSql`${entities.properties}->>${orderBy.propKey}`),
        ];

  const rows = orderTerms
    ? await base.orderBy(...orderTerms).limit(1)
    : await base.limit(1);
  return rows[0]?.id ?? null;
}
