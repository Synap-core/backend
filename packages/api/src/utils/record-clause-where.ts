/**
 * A `RecordClause` ("...and the record matches") as a condition on `entities`,
 * through the entity list's own door: `entityListFiltersWhere`, so the same
 * compiler and the same safety rules (the clause cap, a property needs a kind,
 * a secret is refused), and the list's own kind-or-role scope. Fills the
 * `@synap/jobs` slot at boot (`registerRecordClauseCompiler`); the save doors
 * ask it first ({@link recordClauseRefusal}).
 */
import { TRPCError } from "@trpc/server";
import { and, type SQL } from "drizzle-orm";
import { getDb, profileSlugScopeConditionFromRows } from "@synap/database";
import {
  readTriggerRecordClause,
  type RecordClause,
} from "@synap-core/types/automations";
import {
  RecordClauseRefusedError,
  recordClausesMet,
} from "@synap/jobs/utils/record-clause.js";
import { assertKnownProfileSlug } from "./assert-known-profile-slug.js";
import { entityListFiltersWhere } from "./entity-list-filters.js";
import { resolveFacetVisibilityScope } from "./workspace-membership.js";

export async function recordClauseWhere(
  clause: RecordClause,
  readerUserId: string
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
      undefined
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
 * Why this trigger's `record` clause cannot be read, or `null`: read by the
 * matcher's reader, compiled, then run once on no record, so a value the
 * database refuses is caught too. A failed read throws. `shapeOnly`: the kind
 * it names may not exist yet.
 */
export async function recordClauseRefusal(
  triggerConfig: unknown,
  createdBy: string,
  { shapeOnly = false } = {}
): Promise<string | null> {
  const read = readTriggerRecordClause(triggerConfig);
  if (!read.ok) return read.error;
  const { clause } = read;
  if (!clause || shapeOnly) return null;
  let refused: string | null = null;
  await recordClausesMet({
    recordIds: [NO_RECORD],
    asks: [{ id: "save", clause, createdBy, workspaceId: null }],
    compile: recordClauseWhere,
    onRefused: (_id, reason) => {
      refused = reason;
    },
  });
  return refused === null ? null : `triggerConfig.record: ${refused}`;
}
