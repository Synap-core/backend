/**
 * WHICH OF THESE CLAUSES DOES ONE RECORD MEET? The one evaluator of a
 * `RecordClause` (`@synap-core/types/automations`): an event trigger's
 * "...and the record matches" (the live matcher, the dry runs, the route
 * suggestions), a playbook start's condition, and a playbook's own filter on
 * its subject. Older forms come as {@link StoredWords}. A LIST of records (a
 * find step, a schedule's set) takes the same clause as SQL: {@link
 * recordClauseSql}.
 *
 * The clause is compiled by the entity list's own door (its compiler and its
 * safety rules). That door lives in `@synap/api`, which this package cannot
 * import, so apps/api fills the slot at boot (`registerRecordClauseCompiler`,
 * the `registerWaitEffect` pattern); an api caller hands it over itself.
 *
 *   - One read for every record and every ask, each under its owner's floor
 *     (`runEntityVisibilityWhere`). Deleted, absent or not visible: not met.
 *   - A clause that no longer compiles (its kind or field was retired), or
 *     whose value the database refuses, is not met, and `onRefused` is told
 *     why: it never stops the others, and is never silently "no match".
 *   - A FAILED read throws, never "not met": the caller's job is retried.
 */
import {
  and,
  db,
  drizzleSql,
  entities,
  inArray,
  isDataException,
  isNull,
  personsOfOwners,
} from "@synap/database";
import type { SQL } from "drizzle-orm";
import type { RecordClause } from "@synap-core/types/automations";
import { runEntityVisibilityWhere } from "../workers/entity-query-scope.js";
import {
  RecordClauseRefusedError,
  storedFiltersWhere,
  type StoredWords,
} from "./stored-filter-words.js";

export { RecordClauseRefusedError };

/**
 * The clause as a condition on `entities`, as `readerUserId` reads it. Throws
 * {@link RecordClauseRefusedError} for a clause that cannot be compiled, and
 * anything else for a read that failed. `workspaceId`: the space whose roles
 * count (a list's own lens); absent, every space the reader is in.
 */
export type RecordClauseCompiler = (
  clause: RecordClause,
  readerUserId: string,
  workspaceId?: string | null
) => Promise<SQL>;

let registered: RecordClauseCompiler | null = null;

/** Fill the compiler's slot (apps/api, at boot). `null` empties it. */
export function registerRecordClauseCompiler(
  compiler: RecordClauseCompiler | null
): void {
  registered = compiler;
}

/** A clause, or older words, as one condition on `entities`. */
export async function recordClauseSql(
  clause: RecordClause | StoredWords,
  readerUserId: string,
  opts: { compile?: RecordClauseCompiler; workspaceId?: string | null } = {}
): Promise<SQL> {
  if ("stored" in clause) return storedFiltersWhere(clause);
  const compile = opts.compile ?? registered;
  if (!compile) {
    throw new Error("record clause: no compiler is registered in this process");
  }
  return compile(clause, readerUserId, opts.workspaceId);
}

export type OnClauseRefused = (id: string, reason: string) => void;

export interface RecordClauseAsk {
  /** What asks: an automation's id. */
  id: string;
  clause: RecordClause | StoredWords;
  /** Who set it: a person, or an agent (read as its person). */
  createdBy: string;
  /** The space it would run in; `null` = none (the owner's own records). */
  workspaceId: string | null;
  /** The caller's own door already found this record readable for them. */
  readable?: true;
}

/** Per record, the ids of the asks whose clause it meets (none: no entry). */
export async function recordClausesMet(input: {
  recordIds: readonly string[];
  asks: readonly RecordClauseAsk[];
  compile?: RecordClauseCompiler;
  /** Told of each clause that cannot be read, and why, in words. */
  onRefused: OnClauseRefused;
}): Promise<Map<string, Set<string>>> {
  const { asks, onRefused } = input;
  const recordIds = [...new Set(input.recordIds)];
  if (asks.length === 0 || recordIds.length === 0) return new Map();
  const persons = await personsOfOwners(
    db,
    asks.map((a) => a.createdBy)
  );
  const compiled: RecordCondition[] = [];
  for (const ask of asks) {
    const owner = persons.get(ask.createdBy) ?? ask.createdBy;
    try {
      const clause = await recordClauseSql(ask.clause, owner, {
        compile: input.compile,
      });
      const floor = ask.readable
        ? undefined
        : runEntityVisibilityWhere(ask.workspaceId, owner);
      compiled.push({ id: ask.id, where: and(floor, clause)! });
    } catch (err) {
      if (!(err instanceof RecordClauseRefusedError)) throw err;
      onRefused(ask.id, err.message);
    }
  }
  return readMet(recordIds, compiled, onRefused);
}

/** One condition on `entities`, named by whoever asks it. */
export interface RecordCondition {
  id: string;
  where: SQL;
}

/**
 * THE by-id read behind an automation's trigger: each live record of these ids
 * once, the ids of the conditions it meets and, `withProperties`, its fields.
 * A condition carries its reader's own floor; no row is handed to anybody.
 * Absent or deleted: no entry. A failed read throws.
 */
export async function readRecordsUnder(
  recordIds: readonly string[],
  conditions: readonly RecordCondition[],
  { withProperties = false } = {}
): Promise<
  Map<string, { met: Set<string>; properties: Record<string, unknown> | null }>
> {
  const rows: Record<string, unknown>[] = await db
    .select({
      id: entities.id,
      ...(withProperties ? { properties: entities.properties } : {}),
      ...Object.fromEntries(
        conditions.map((c, i) => [
          `m${i}`,
          drizzleSql<boolean>`coalesce((${c.where}), false)`,
        ])
      ),
    })
    .from(entities)
    .where(
      and(inArray(entities.id, [...recordIds]), isNull(entities.deletedAt))
    );
  return new Map(
    rows.map((row) => [
      String(row.id),
      {
        met: new Set(
          conditions.filter((_, i) => row[`m${i}`] === true).map((c) => c.id)
        ),
        properties: (row.properties ?? null) as Record<string, unknown> | null,
      },
    ])
  );
}

async function readMet(
  recordIds: string[],
  asks: readonly RecordCondition[],
  onRefused: OnClauseRefused
): Promise<Map<string, Set<string>>> {
  const met = new Map<string, Set<string>>();
  if (asks.length === 0) return met;
  try {
    for (const [id, record] of await readRecordsUnder(recordIds, asks)) {
      met.set(id, record.met);
    }
    return met;
  } catch (err) {
    if (!isDataException(err)) throw err;
    // One clause's value is refused by the database: find it, keep the rest.
    if (asks.length === 1) {
      onRefused(
        asks[0]!.id,
        "one of its values cannot be read as its field's type"
      );
      return met;
    }
    for (const ask of asks) {
      for (const [id, ids] of await readMet(recordIds, [ask], onRefused)) {
        met.set(id, new Set([...(met.get(id) ?? []), ...ids]));
      }
    }
    return met;
  }
}
