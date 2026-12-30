/**
 * WHICH OF THESE CLAUSES DOES ONE RECORD MEET? The one evaluator of a
 * `RecordClause` (`@synap-core/types/automations`): an event trigger's
 * "...and the record matches", for the live matcher, the dry runs and the
 * route suggestions alike.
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

/** The clause itself is refused (not a failed read): its message says why. */
export class RecordClauseRefusedError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "RecordClauseRefusedError";
  }
}

/**
 * The clause as a condition on `entities`, as `readerUserId` reads it. Throws
 * {@link RecordClauseRefusedError} for a clause that cannot be compiled, and
 * anything else for a read that failed.
 */
export type RecordClauseCompiler = (
  clause: RecordClause,
  readerUserId: string
) => Promise<SQL>;

let registered: RecordClauseCompiler | null = null;

/** Fill the compiler's slot (apps/api, at boot). `null` empties it. */
export function registerRecordClauseCompiler(
  compiler: RecordClauseCompiler | null
): void {
  registered = compiler;
}

export type OnClauseRefused = (id: string, reason: string) => void;

export interface RecordClauseAsk {
  /** What asks: an automation's id. */
  id: string;
  clause: RecordClause;
  /** Who set it: a person, or an agent (read as its person). */
  createdBy: string;
  /** The space it would run in; `null` = none (the owner's own records). */
  workspaceId: string | null;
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
  const compile = input.compile ?? registered;
  if (!compile) {
    throw new Error("record clause: no compiler is registered in this process");
  }
  const persons = await personsOfOwners(
    db,
    asks.map((a) => a.createdBy)
  );
  const compiled: { id: string; where: SQL }[] = [];
  for (const ask of asks) {
    const owner = persons.get(ask.createdBy) ?? ask.createdBy;
    try {
      const clause = await compile(ask.clause, owner);
      const floor = runEntityVisibilityWhere(ask.workspaceId, owner);
      compiled.push({ id: ask.id, where: and(floor, clause)! });
    } catch (err) {
      if (!(err instanceof RecordClauseRefusedError)) throw err;
      onRefused(ask.id, err.message);
    }
  }
  return readMet(recordIds, compiled, onRefused);
}

async function readMet(
  recordIds: string[],
  asks: readonly { id: string; where: SQL }[],
  onRefused: OnClauseRefused
): Promise<Map<string, Set<string>>> {
  const met = new Map<string, Set<string>>();
  if (asks.length === 0) return met;
  try {
    const rows: Record<string, unknown>[] = await db
      .select({
        id: entities.id,
        ...Object.fromEntries(
          asks.map((a, i) => [
            `m${i}`,
            drizzleSql<boolean>`coalesce((${a.where}), false)`,
          ])
        ),
      })
      .from(entities)
      .where(and(inArray(entities.id, recordIds), isNull(entities.deletedAt)));
    for (const row of rows) {
      const ids = asks.filter((_, i) => row[`m${i}`] === true).map((a) => a.id);
      met.set(String(row.id), new Set(ids));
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
