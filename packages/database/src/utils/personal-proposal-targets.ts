/**
 * WHOSE A REQUEST IS — the one rule (founder decisions eff3f76e and 13d92d46;
 * 31 Dec 2026: what comes from one person's connected account is that
 * person's by default).
 *
 * A request is PERSONAL when what it carries, or what approving it acts with,
 * is one person's own:
 *  - its target is theirs: their Library (`library`), or a message going out
 *    from their messaging account (`messaging`); or its TYPE runs with the
 *    account of the person it runs as (`messaging.external.send`,
 *    `provider.action`), whatever target it names;
 *  - it carries the records a connection of theirs read (a connection's
 *    import, `data.connectionSync`, stamped only by the sync door);
 *  - approving it runs with one person's account: the filing door read the
 *    credential the run will use and found it resolves per person (their
 *    broker connection, their own key, their pick of a connection). It is
 *    stamped `data.actsWithAccountOf` by the ONE insert door from a typed
 *    input (`insertPendingProposal`), never from the caller's `data`: the
 *    person's id, or `null` when the run uses nobody's account.
 *  - a capability run with NO reading (one the filing door could not read)
 *    is judged as its own person's, in every status, until it is read: the
 *    page, the apply door and the expiry sweep read it with the same function
 *    the filing door uses and write the answer
 *    (`services/proposals/settle-personal-requests.ts`, @synap/api). So the
 *    lists (this SQL) and the page (this code) read the same stored answer,
 *    and agree on an unread one by treating it the same way.
 *
 * A personal request is that person's alone, whatever space it is filed in:
 * nobody else reads its content, nobody else decides it, and so it only ever
 * runs as them. A pod admin is nobody else's exception. Read by the by-id
 * gate (`proposal-visibility.ts`), the list floors (`userVisibleWhere`,
 * `scope-conditions.ts`, the automation ledger), the apply door and the
 * notices: every reader asks the functions below, never the parts.
 */

import { sql, type SQL } from "drizzle-orm";
import { proposals } from "../schema/proposals.js";
import { readConnectionSync } from "./connection-governance.js";

/** The request type of a capability run (`CAPABILITY_RUN_PROPOSAL_TYPE`, @synap/api). */
export const RUN_REQUEST_TYPE = "capability.run";

/**
 * Is this request a capability run, in either form an executor answers:
 * `capability.run`, or `run` on a capability (the `capability/run` key)?
 */
export function isRunRequest(row: {
  targetType: string | null;
  proposalType: string | null;
}): boolean {
  return (
    row.proposalType === RUN_REQUEST_TYPE ||
    (row.targetType === "capability" && row.proposalType === "run")
  );
}

/** Targets that are one person's own, whatever space the request is in. */
const PERSONAL_TARGET_TYPES = ["library", "messaging"] as const;

/**
 * Request types whose approval acts with the account of the person it runs
 * as, whatever target the row names: judged by the TYPE, because the type is
 * what picks the executor (`messaging.external.send`, `provider.action`).
 */
const PERSONAL_REQUEST_TYPES = [
  "messaging.external.send",
  "provider.action",
] as const;

/** The request types a connection's import is filed as (`isConnectionSyncProposal`). */
const CONNECTION_IMPORT_TYPES = ["import.graph", "capture.graph"] as const;

/**
 * `data` key: the person whose account approving this request runs with.
 * Written only by `insertPendingProposal` from its typed input; a value in
 * the caller's `data` is dropped there.
 */
export const ACTS_WITH_ACCOUNT_OF_KEY = "actsWithAccountOf";

/** The key as a SQL literal (a fixed constant, never caller data). */
const KEY = sql.raw(`'${ACTS_WITH_ACCOUNT_OF_KEY}'`);

/** The row fields the rule reads. All required: a select that forgets one must not compile. */
export type PersonalRequestRow = {
  targetType: string | null;
  proposalType: string | null;
  subjectUserId: string | null;
  data: unknown;
};

function stampedAccountOf(data: unknown): string | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const v = (data as Record<string, unknown>)[ACTS_WITH_ACCOUNT_OF_KEY];
  return typeof v === "string" && v.length > 0 ? v : null;
}

/**
 * A capability run whose account was never read, whatever its status (no
 * stamp at all; a stamp of `null` is a reading: nobody's account). Deciding
 * it does not read it, so it stays its person's until it is read.
 */
export function isUnreadRunRequest(row: PersonalRequestRow): boolean {
  return (
    isRunRequest(row) &&
    !(
      !!row.data &&
      typeof row.data === "object" &&
      !Array.isArray(row.data) &&
      Object.hasOwn(row.data, ACTS_WITH_ACCOUNT_OF_KEY)
    )
  );
}

function carriesConnectionImport(row: PersonalRequestRow): boolean {
  if (
    !(CONNECTION_IMPORT_TYPES as readonly string[]).includes(
      row.proposalType ?? ""
    )
  ) {
    return false;
  }
  const sync = readConnectionSync(row.data);
  return sync !== undefined && sync !== "malformed";
}

/** Is this request one person's own (see the module comment)? */
export function isPersonalRequest(row: PersonalRequestRow): boolean {
  return (
    (PERSONAL_TARGET_TYPES as readonly string[]).includes(
      row.targetType ?? ""
    ) ||
    (PERSONAL_REQUEST_TYPES as readonly string[]).includes(
      row.proposalType ?? ""
    ) ||
    carriesConnectionImport(row) ||
    stampedAccountOf(row.data) !== null ||
    isUnreadRunRequest(row)
  );
}

/**
 * The person a personal request is for: the account's person when the filing
 * door stamped it, else the request's own person (`subjectUserId`). `null`
 * when the request is personal and nobody is recorded (then it is nobody
 * else's either); `undefined` when the request is not personal.
 */
export function personalRequestOwner(
  row: PersonalRequestRow
): string | null | undefined {
  if (!isPersonalRequest(row)) return undefined;
  return stampedAccountOf(row.data) ?? row.subjectUserId ?? null;
}

/** A personal request that is not `userId`'s: they may not read, decide or run it. */
export function isAnothersPersonalRequest(
  row: PersonalRequestRow,
  userId: string
): boolean {
  const owner = personalRequestOwner(row);
  return owner !== undefined && owner !== userId;
}

/** SQL: the request carries a stamp naming a person. */
function stampedSql(): SQL {
  return sql`(jsonb_typeof(${proposals.data} -> ${KEY}) = 'string' AND length(${proposals.data} ->> ${KEY}) > 0)`;
}

/** SQL twin of {@link isPersonalRequest}: the `proposals` rows that are one person's own. Never NULL. */
export function personalRequestSql(): SQL {
  return sql`coalesce((
    coalesce(${proposals.targetType}, '') IN (${sql.join(
      PERSONAL_TARGET_TYPES.map((t) => sql`${t}`),
      sql`, `
    )})
    OR coalesce(${proposals.proposalType}, '') IN (${sql.join(
      PERSONAL_REQUEST_TYPES.map((t) => sql`${t}`),
      sql`, `
    )})
    OR (
      coalesce(${proposals.proposalType}, '') IN (${sql.join(
        CONNECTION_IMPORT_TYPES.map((t) => sql`${t}`),
        sql`, `
      )})
      AND jsonb_typeof(${proposals.data} -> 'connectionSync') = 'object'
      AND jsonb_typeof(${proposals.data} -> 'connectionSync' -> 'connectionId') = 'string'
      AND length(${proposals.data} -> 'connectionSync' ->> 'connectionId') > 0
    )
    OR ${stampedSql()}
    OR (
      (
        ${proposals.proposalType} = ${sql.raw(`'${RUN_REQUEST_TYPE}'`)}
        OR (${proposals.targetType} = 'capability' AND ${proposals.proposalType} = 'run')
      )
      AND (${proposals.data} -> ${KEY}) IS NULL
    )
  ), false)`;
}

/** SQL twin of {@link personalRequestOwner}, for a row {@link personalRequestSql} holds. */
export function personalRequestOwnerSql(): SQL<string | null> {
  return sql<
    string | null
  >`CASE WHEN ${stampedSql()} THEN ${proposals.data} ->> ${KEY} ELSE ${proposals.subjectUserId} END`;
}

/**
 * SQL twin of {@link isAnothersPersonalRequest}, negated: the `proposals` rows
 * `userId` may see as far as this rule goes (every row that is not personal,
 * and their own personal ones). Never NULL.
 */
export function personalRequestVisibleWhere(userId: string): SQL {
  return sql`(NOT ${personalRequestSql()} OR coalesce(${personalRequestOwnerSql()} = ${userId}, false))`;
}

/**
 * The part of `proposals.data` the rule reads, for a caller that projects the
 * row instead of loading its whole payload: pass it as the row's `data`.
 */
export function personalRequestDataSql(): SQL<unknown> {
  // Only the keys present: an absent stamp and a stamp of `null` differ.
  return sql<unknown>`(SELECT coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) FROM jsonb_each(coalesce(${proposals.data}, '{}'::jsonb)) e WHERE e.key IN ('connectionSync', ${KEY}))`.mapWith(
    proposals.data
  );
}
