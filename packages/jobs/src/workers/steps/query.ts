/**
 * `query` step executor: the records of a kind and/or role category that match
 * the shared filters (`filters`; the older `filter` is read into them).
 */
import { grantReadClauseFor } from "@synap/database/grant-read-hook";
import {
  db,
  and,
  asc,
  desc,
  entities,
  isNull,
  drizzleSql,
  listableEntityWhere,
  ownerPrivateVisibleWhere,
  profileScopeConditions,
  profileSlugRows,
  profileSlugScopeConditionFromRows,
  profilesByRoleCategory,
  userVisibleWhere,
  workspaces,
} from "@synap/database";
import type { SQL } from "@synap/database";
import {
  entityQueryVisibilityWhere,
  runReadWhere,
} from "../entity-query-scope.js";
import type { AutomationReadScope } from "@synap-core/types/automations";
import {
  resolveQueryProfileSlug,
  resolveQueryRoleCategory,
  parseQueryOrderBy,
  numericPropertyExpr,
} from "../query-dsl.js";
import { deepResolveTemplates } from "../template-resolve.js";
import {
  recordClauseSql,
  RecordClauseRefusedError,
} from "../../utils/record-clause.js";
import {
  readStoredFilter,
  storedFiltersWhere,
} from "../../utils/stored-filter-words.js";
import { readRecordClause } from "@synap-core/types/automations";
import type { StepContext } from "../automation-executor-types.js";

export interface QueryStepData {
  profileSlug?: string;
  roleCategory?: string;
  /** The shared filters, as lists and views take them; all must hold. */
  filters?: unknown;
  /** The older words for the same thing, still read as stored. */
  filter?: string | Record<string, unknown>;
  limit: number;
  scope?: string;
  orderBy?: string;
  orderDir?: string;
}

/**
 * The step's `filters` with this run's values in them. A `{{reference}}` that
 * resolves to nothing fails the step: as an empty value it would quietly ask
 * another question. Null: the step has none.
 */
function readFilters(
  data: QueryStepData,
  profileSlug: string,
  context: StepContext
) {
  if (data.filters === undefined || data.filters === null) return null;
  const list = Array.isArray(data.filters) ? data.filters : [data.filters];
  if (list.length === 0) return null;
  const filters = list.map((raw) => {
    const said = (raw as { value?: unknown } | null)?.value;
    const filter = deepResolveTemplates(raw, context) as { value?: unknown };
    const pairs = Array.isArray(said)
      ? said.map((v, i) => [v, (filter.value as unknown[])[i]] as const)
      : [[said, filter?.value] as const];
    for (const [v, now] of pairs) {
      const blank = now === undefined || now === null || now === "";
      if (blank && typeof v === "string" && v.includes("{{")) {
        throw new RecordClauseRefusedError(
          `query node: ${JSON.stringify(v)} in its filters is empty in this run; refusing to run the query on an empty value`
        );
      }
    }
    return filter;
  });
  const read = readRecordClause(
    { ...(profileSlug ? { profileSlug } : {}), filters },
    "query node: filters"
  );
  if (!read.ok) throw new RecordClauseRefusedError(read.error);
  return read.clause;
}

/**
 * What the step asks for, without where it looks: its kind or role, its
 * filter, and the listing rule. Null: no profile carries the role category.
 */
async function askedFor(
  data: QueryStepData,
  context: StepContext,
  /** Where a role must be worn to count. */
  facetScope: Parameters<typeof profileScopeConditions>[2],
  ruleProjectId: string | null | undefined
): Promise<SQL[] | null> {
  const ownerId = facetScope.userId;
  const profileSlug = resolveQueryProfileSlug(data, context);
  const roleCategory = resolveQueryRoleCategory(data, context);

  if (!profileSlug && !roleCategory)
    throw new Error("query node: profileSlug or roleCategory is required");
  // An unreadable filter fails the step before anything is read (it throws).
  const stored = readStoredFilter(data.filter, context);
  const clause = readFilters(data, profileSlug, context);
  if (clause && !ownerId)
    throw new Error(
      "query node: filters are read as its owner, and it has none"
    );

  const conditions: SQL[] = [];
  if (profileSlug) {
    conditions.push(
      profileSlugScopeConditionFromRows(
        db,
        profileSlug,
        await profileSlugRows(db, profileSlug),
        facetScope
      )
    );
  }
  if (roleCategory) {
    const roleScope = profileScopeConditions(
      db,
      await profilesByRoleCategory(db, roleCategory),
      facetScope
    );
    if (!roleScope) return null;
    conditions.push(roleScope);
  }
  // THE listing rule (FB1020 B5): a scheduled loop ("each deal in
  // negotiation → draft a follow-up") never works on probe or demo rows,
  // unless the rule is scoped to that demo project.
  conditions.push(listableEntityWhere({ revealSampleOf: ruleProjectId }));
  if (stored.length > 0) {
    conditions.push(
      await storedFiltersWhere({
        stored,
        ...(profileSlug ? { kind: profileSlug } : {}),
      })
    );
  }
  if (clause && ownerId) {
    conditions.push(
      await recordClauseSql(clause, ownerId, {
        workspaceId: facetScope.workspaceId,
      })
    );
  }
  return conditions;
}

/** The tool that lists records, as a `capability` step names it. */
export const LIST_TOOL = "entity.query";

/**
 * How many records the step asks for that its owner may read and the step does
 * not look at, because they are kept, or wear the role, in other spaces. For
 * the OWNER alone: to anybody else even the number tells of records they may
 * not see. It never goes into the step's output, which later steps repeat and
 * the space reads.
 *
 * For the `query` step and for {@link LIST_TOOL}, which looks in the same
 * places. When in doubt a record counts as looked at: too few, never too many.
 */
export async function countNotListed(
  data: QueryStepData,
  context: StepContext,
  workspaceId: string | null,
  ownerId: string,
  ruleProjectId?: string | null,
  /** {@link LIST_TOOL} with scope "pod" reads only roles worn pod-wide. */
  roleSpace: string | null = workspaceId,
  /** `"pod"`: the step looks in every space (`whereItLooks`). */
  readScope?: AutomationReadScope
): Promise<number> {
  const theirs = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(userVisibleWhere(workspaces.id, ownerId));
  const anywhere = await askedFor(
    data,
    context,
    { userId: ownerId, allowedWorkspaceIds: theirs.map((w) => w.id) },
    ruleProjectId
  );
  const here = await askedFor(
    data,
    context,
    { userId: ownerId, workspaceId: roleSpace },
    ruleProjectId
  );
  if (!anywhere || !here) return 0;
  const looksAt = whereItLooks(data, workspaceId, ownerId, readScope);
  const [row] = await db
    .select({ n: drizzleSql<number>`count(*)::int` })
    .from(entities)
    .where(
      and(
        ...anywhere,
        ownerPrivateVisibleWhere(
          entities.workspaceId,
          entities.userId,
          ownerId
        ),
        // Only what the owner's team roles read is counted (0597).
        grantReadClauseFor(entities.id, ownerId),
        drizzleSql`(${and(...here, looksAt)}) is not true`
      )
    );
  return Number(row?.n ?? 0);
}

/**
 * Where the step looks, before the rule of who else reads the run: the
 * run's space and the owner's pod-wide records (`entityQueryVisibilityWhere`),
 * or, for `readScope: "pod"`, every space. Undefined: no narrowing.
 */
function whereItLooks(
  data: QueryStepData,
  workspaceId: string | null,
  ownerId: string,
  readScope: AutomationReadScope | undefined
): SQL | undefined {
  const podOnly = data.scope === "pod";
  if (readScope === "pod" && workspaceId !== null) {
    return podOnly ? isNull(entities.workspaceId) : undefined;
  }
  return entityQueryVisibilityWhere({ workspaceId, ownerId, podOnly });
}

/**
 * How many records the step found where it looks, that its owner may read,
 * and that it left out because not everybody who reads the run may read them
 * (`runReadWhere`). For the OWNER alone, like {@link countNotListed}, and
 * never in the step's output. Zero in no space: such a run reads as its owner.
 */
export async function countNotShared(
  data: QueryStepData,
  context: StepContext,
  workspaceId: string | null,
  ownerId: string,
  ruleProjectId?: string | null,
  readScope?: AutomationReadScope
): Promise<number> {
  if (workspaceId === null) return 0;
  const here = await askedFor(
    data,
    context,
    { userId: ownerId, workspaceId },
    ruleProjectId
  );
  if (!here) return 0;
  const reads = await runReadWhere({
    workspaceId,
    ownerId,
    readScope,
    podOnly: data.scope === "pod",
  });
  const [row] = await db
    .select({ n: drizzleSql<number>`count(*)::int` })
    .from(entities)
    .where(
      and(
        ...here,
        whereItLooks(data, workspaceId, ownerId, readScope),
        ownerPrivateVisibleWhere(
          entities.workspaceId,
          entities.userId,
          ownerId
        ),
        drizzleSql`(${reads}) is not true`
      )
    );
  return Number(row?.n ?? 0);
}

/**
 * Execute a query step: queries entities by profile slug and/or role category,
 * with optional filter + orderBy.
 *
 * Both selectors go through the pod's polymorphic profile scope, the doors
 * `entity.query` and views use: a slug that names a ROLE (`proof-point`)
 * selects the entities wearing it (facet-EXISTS), a kind keeps the plain
 * `entities.type` match; a role category selects every entity wearing any
 * role tagged with it. Matching `entities.type` alone would never find a role
 * (finding 1c2dfe3d).
 */
export async function executeQueryStep(
  data: QueryStepData,
  context: StepContext,
  workspaceId: string | null,
  ownerId?: string,
  /**
   * The project the automation's rule is scoped to (`triggerConfig.projectId`).
   * A rule built for the demo project lists that project's demo records;
   * every other run leaves demo rows out (THE listing rule).
   */
  ruleProjectId?: string | null,
  /** The automation's `triggerConfig.readScope` (`runReadWhere`). */
  readScope?: AutomationReadScope
): Promise<Record<string, unknown>> {
  const limit = Math.min(Math.max(Number(data.limit ?? 20), 1), 100);
  const asked = await askedFor(
    data,
    context,
    // Facets are read under the automation's own space and owner (the facet
    // lens + owner floor, `facetVisibilityConditions`). No owner = only
    // space facets pass: it fails closed, never open.
    { userId: ownerId ?? "", workspaceId },
    ruleProjectId
  );
  // No profile carries the category: an honest empty cohort, not a failure.
  if (!asked) return { entities: [], count: 0 };

  // Visibility lens = this workspace's rows ∪ pod-wide rows (owner-floored).
  // Pod-scoped kinds (company/person/bookmark…) live at `workspace_id IS NULL`,
  // so a plain `workspace_id = X` read missed them ALL — the bug that made every
  // per-client daily loop fan out over ZERO rows. In a space, only what
  // everybody there reads (`runReadWhere`). scope "pod" narrows to ONLY
  // pod-wide rows.
  const conditions = [
    ...asked,
    await runReadWhere({
      workspaceId,
      ownerId,
      readScope,
      podOnly: data.scope === "pod",
    }),
    // The run's grants: its owner's team roles (0597), entered by the
    // automation run. Narrow only.
    grantReadClauseFor(entities.id, ownerId),
  ].filter((c): c is SQL => c !== undefined);

  const baseQuery = db
    .select({
      id: entities.id,
      type: entities.type,
      title: entities.title,
      preview: entities.preview,
      properties: entities.properties,
      createdAt: entities.createdAt,
      updatedAt: entities.updatedAt,
    })
    .from(entities)
    .where(and(...conditions));

  const orderBy = parseQueryOrderBy(data);
  // A real column orders by ONE key. A jsonb property needs TWO — numeric-first
  // so "9" doesn't rank above "30", then text for the rows where the value
  // isn't a number. Keeping the two shapes separate is why `QueryOrderBy` is a
  // discriminated union rather than a string with a flag.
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
  const results = orderTerms
    ? await baseQuery.orderBy(...orderTerms).limit(limit)
    : await baseQuery.limit(limit);

  return { entities: results, count: results.length };
}
