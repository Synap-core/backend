/**
 * A `RecordClause` ("...and the record matches") as a condition on `entities`,
 * through the entity list's own door: `entityListFiltersWhere`, so the same
 * compiler and the same safety rules (the clause cap, a property needs a kind,
 * a secret is refused), and the list's own kind-or-role scope. Loading this
 * module fills the `@synap/jobs` slot (`registerRecordClauseCompiler`); the save
 * doors ask it first ({@link clauseRefusal}).
 */
import { TRPCError } from "@trpc/server";
import { and, type SQL } from "drizzle-orm";
import { getDb, profileSlugScopeConditionFromRows } from "@synap/database";
import {
  readRecordClause,
  readTriggerRecordClause,
  type RecordClause,
} from "@synap-core/types/automations";
import {
  RecordClauseRefusedError,
  recordClausesMet,
  registerRecordClauseCompiler,
} from "@synap/jobs/utils/record-clause.js";
import { readStoredFilter } from "@synap/jobs/utils/stored-filter-words.js";
import { assertKnownProfileSlug } from "./assert-known-profile-slug.js";
import { entityListFiltersWhere } from "./entity-list-filters.js";
import { resolveFacetVisibilityScope } from "./workspace-membership.js";

export async function recordClauseWhere(
  clause: RecordClause,
  readerUserId: string,
  /** The space whose roles count, for a list; absent: all the reader's. */
  roleSpace?: string | null
): Promise<SQL> {
  const { profileSlug, filters } = clause;
  try {
    if (!profileSlug) {
      const args = {
        filters,
        profileSlug: undefined,
        kindProfileIds: undefined,
        workspaceId: undefined,
        readerUserId,
      };
      return compiled(await entityListFiltersWhere(args));
    }
    const database = await getDb();
    const rows = await assertKnownProfileSlug(database, profileSlug);
    const idsOf = (role: boolean) =>
      rows.filter((r) => (r.profileKind === "role") === role).map((r) => r.id);
    const [kindProfileIds, roleProfileIds] = [idsOf(false), idsOf(true)];
    // The owner's lens across their spaces, as a goal's check reads a kind.
    const facetScope = await resolveFacetVisibilityScope(
      readerUserId,
      roleSpace
    );
    const scopeOf = (of: typeof rows) =>
      profileSlugScopeConditionFromRows(database, profileSlug, of, facetScope);
    // A named value, not a literal: `readerUserId` is the parameter #3169 adds
    // to this door, passed already so both orders of merging compile.
    const args = {
      filters,
      profileSlug,
      kindProfileIds,
      workspaceId: undefined,
      readerUserId,
      ...(roleProfileIds.length > 0
        ? {
            statusSubject: {
              roleProfileIds,
              facetScope,
              ...(kindProfileIds.length > 0
                ? {
                    kindScope: scopeOf(
                      rows.filter((r) => r.profileKind !== "role")
                    ),
                  }
                : {}),
            },
          }
        : {}),
    };
    return and(scopeOf(rows), compiled(await entityListFiltersWhere(args)))!;
  } catch (err) {
    throw isRefusal(err)
      ? new RecordClauseRefusedError((err as Error).message, { cause: err })
      : err;
  }
}

/** A clause always has filters: none compiled would mean "every record". */
function compiled(where: SQL | null): SQL {
  if (where) return where;
  throw new RecordClauseRefusedError("its filters read nothing on a record");
}

/**
 * Did the door refuse the CLAUSE? It answers BAD_REQUEST / NOT_FOUND; but it
 * also wraps whatever the compiler threw, a failed database read included, and
 * that is not a refusal: only the compiler's own plain `Error` is.
 */
function isRefusal(err: unknown): boolean {
  if (!(err instanceof TRPCError)) return false;
  if (err.code !== "BAD_REQUEST" && err.code !== "NOT_FOUND") return false;
  const cause = err.cause as (Error & { code?: unknown }) | undefined;
  return (
    !cause ||
    (cause.constructor === Error &&
      cause.cause === undefined &&
      cause.code === undefined)
  );
}

/** Any id: the clause is only being tried, no record has to meet it. */
const NO_RECORD = "00000000-0000-0000-0000-000000000000";

/**
 * Why this clause cannot be saved, or `null`: compiled, then run once on no
 * record, so a value the database refuses is caught too. A failed read throws.
 */
export async function clauseRefusal(
  clause: RecordClause,
  createdBy: string,
  where = "record"
): Promise<string | null> {
  let refused: string | null = null;
  await recordClausesMet({
    recordIds: [NO_RECORD],
    asks: [{ id: "save", clause, createdBy, workspaceId: null }],
    compile: recordClauseWhere,
    onRefused: (_id, reason) => {
      refused = reason;
    },
  });
  return refused === null ? null : `${where}: ${refused}`;
}

/**
 * Why this trigger's `record` clause cannot be read, or `null`: read by the
 * matcher's reader, then {@link clauseRefusal}. `shapeOnly`: the kind it names
 * may not exist yet.
 */
export async function recordClauseRefusal(
  triggerConfig: unknown,
  createdBy: string,
  { shapeOnly = false } = {}
): Promise<string | null> {
  const read = readTriggerRecordClause(triggerConfig);
  if (!read.ok) return read.error;
  if (!read.clause || shapeOnly) return null;
  return clauseRefusal(read.clause, createdBy, "triggerConfig.record");
}

const TEMPLATE = /\{\{[^{}]+\}\}/;

/**
 * Why a flow's find steps cannot be saved, or `null`. `filters` (the shared
 * list) is held to every check of a list; a value that only a run knows
 * (`{{…}}`) is left to it, its field still checked. The older `filter` is held
 * to its reader: an operator or a date it cannot read is refused here, where it
 * used to save and return the whole kind. A step the stored flow already has,
 * unchanged, never blocks an edit of another one.
 */
export async function findStepsRefusal(
  flow: unknown,
  createdBy: string,
  opts: { shapeOnly?: boolean; stored?: unknown } = {}
): Promise<string | null> {
  const kept = new Set(findSteps(opts.stored).map((n) => stepIdentity(n)));
  for (const node of findSteps(flow)) {
    if (kept.has(stepIdentity(node))) continue;
    const { filter, filters, profileSlug } = node.data;
    const at = `Find step "${node.id}"`;
    try {
      readStoredFilter(typeof filter === "string" ? sampled(filter) : filter);
    } catch (err) {
      if (!(err instanceof RecordClauseRefusedError)) throw err;
      return `${at}: ${err.message}`;
    }
    if (filters === undefined || filters === null) continue;
    const read = readRecordClause({ filters }, `${at}: filters`);
    if (!read.ok) return read.error;
    const kind = typeof profileSlug === "string" ? profileSlug : "";
    if (opts.shapeOnly || !read.clause || TEMPLATE.test(kind)) continue;
    const refusal = await clauseRefusal(
      {
        ...(kind ? { profileSlug: kind } : {}),
        filters: read.clause.filters.map((f) =>
          TEMPLATE.test(JSON.stringify(f.value ?? null))
            ? { field: f.field, operator: "is_empty" as const }
            : f
        ),
      },
      createdBy,
      `${at}: filters`
    );
    if (refusal) return refusal;
  }
  return null;
}

interface FindStep {
  id: string;
  data: Record<string, unknown>;
}

function findSteps(flow: unknown): FindStep[] {
  const nodes = (flow as { nodes?: unknown } | null | undefined)?.nodes;
  return (Array.isArray(nodes) ? nodes : []).flatMap((n) => {
    const node = n as { id?: unknown; type?: unknown; data?: unknown } | null;
    return node?.type === "query" && node.data && typeof node.data === "object"
      ? [{ id: String(node.id), data: node.data as Record<string, unknown> }]
      : [];
  });
}

const stepIdentity = ({ id, data }: FindStep) =>
  JSON.stringify([id, data.profileSlug, data.filter, data.filters]);

/**
 * A stored filter's text with a sample where a run's value goes: `9` reads as
 * JSON with or without quotes around it, as a number and as a date. A filter
 * that is ONE reference says nothing before it runs.
 */
function sampled(filter: string): string {
  if (/^\s*\{\{[^{}]+\}\}\s*$/.test(filter)) return "";
  return filter
    .replace(/("\$in"\s*:\s*)\{\{[^{}]+\}\}/g, "$1[]")
    .replace(/\{\{[^{}]+\}\}/g, "9");
}

// Boot fills this slot for the workers. An api process previews a flow with no
// workers (the dry run), so loading this module fills it too.
registerRecordClauseCompiler(recordClauseWhere);
