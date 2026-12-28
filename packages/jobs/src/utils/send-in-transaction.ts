/**
 * A JOB THAT COMMITS WITH THE CALLER'S ROWS: pg-boss's per-send `db` option
 * over an open transaction. The job row is written on the caller's connection
 * (pg-boss lives in the same database), so a rollback or a crash leaves
 * neither the rows nor the job, and a worker sees it only once both are in.
 * Its arrival is announced at commit (`applyArrivalNotify`, @synap/events).
 */
import { db, drizzleSql } from "@synap/database";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** pg-boss's `Db`, as its `options.db` takes it. */
export interface JobDb {
  executeSql(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

/**
 * pg-boss writes for `pg`: numbered placeholders, objects and `undefined` as
 * they come. postgres.js, through drizzle, takes neither of the last two.
 */
const bound = (value: unknown): unknown =>
  value === undefined || value === null
    ? null
    : typeof value === "object" && !(value instanceof Date)
      ? JSON.stringify(value)
      : value;

/**
 * One placeholder read in two ways (`start_after`: a delay or a date) becomes
 * two here, each typed by its own use, so "30" would be refused as a date.
 * Text says what it is, and pg-boss's own casts read it from there.
 */
const placed = (value: unknown) =>
  typeof value === "string"
    ? drizzleSql`${drizzleSql.param(value)}::text`
    : drizzleSql`${drizzleSql.param(value)}`;

export function sendIn(tx: Pick<Tx, "execute">): JobDb {
  return {
    async executeSql(text, values = []) {
      const query = drizzleSql.join(
        text
          .split(/\$(\d+)/)
          .map((part, i) =>
            i % 2 === 0
              ? drizzleSql.raw(part)
              : placed(bound(values[Number(part) - 1]))
          )
      );
      // postgres.js answers the rows themselves, PGlite `{ rows }`.
      const result: unknown = await tx.execute(query);
      return {
        rows: Array.isArray(result)
          ? [...result]
          : ((result as { rows?: unknown[] } | undefined)?.rows ?? []),
      };
    },
  };
}
