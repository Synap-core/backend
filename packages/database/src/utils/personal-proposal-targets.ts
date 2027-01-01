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
 *    `provider.action`), whatever target it names; or it is an agent's
 *    held writes (`held_writes`), its person's whatever they hold;
 *  - it carries the records a connection of theirs read (a connection's
 *    import, `data.connectionSync`, stamped only by the sync door);
 *  - approving it runs with one person's account: the filing door read the
 *    credential the run will use and found it resolves per person (their
 *    broker connection, their own key, their pick of a connection). It is
 *    stamped `data.actsWithAccountOf` by the ONE insert door from a typed
 *    input (`insertPendingProposal`), never from the caller's `data`: the
 *    person's id, or `null` when the run uses nobody's account.
 *  - it is filed in no space about records only their owner reads (the
 *    access registry's owner-private tables: a record, its document, its
 *    links and roles, a session, a project, a view…): what it touches, read
 *    by the filing door from the read rule itself (@synap/api
 *    `services/proposals/own-records.ts`), is one person's, so the request
 *    is stamped to that person like a run; a record others read (filed for a
 *    space, shared through a role or a project) is stamped `null`.
 *  - a capability run, or a request in no space about such records, with NO
 *    reading (one the filing door could not read)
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
import { podAdminWhere } from "./pod-role.js";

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
  // An agent's held writes: its person's alone, whatever they hold.
  "held_writes",
] as const;

/**
 * Targets whose record, in no space, only its owner reads: the access
 * registry's `ownerPrivate` tables as request targets (@synap/api
 * `access/registry.ts`; the guard `owner-private-floor-not-owner-blind` maps
 * each to its table). A request filed in no space on one of them is read at
 * filing (`own-records.ts`, @synap/api).
 */
export const OWN_RECORD_TARGET_TYPES = [
  "entity",
  "document",
  "relation",
  "facet",
  "focus_session",
  "project",
  "view",
  "whiteboard",
  "track",
  "channel",
  "artifact",
] as const;

/**
 * Targets that are no private record themselves but take records where they
 * go (a link puts the records at its ends into a project): judged by those
 * records, wherever it is filed ({@link mayTouchOwnRecords}).
 */
const RECORD_TAKING_TARGET_TYPES = ["link"] as const;

/**
 * Configuration that may be one person's own (their skill, kind or
 * personality): judged by its own row (`own-records.ts`, @synap/api). One
 * that is not a person's own, or cannot be read, stays the admins' to decide.
 */
const OWN_SETTING_TARGET_TYPES = ["skill", "profile", "personality"] as const;

/** The request types a connection's import is filed as (`isConnectionSyncProposal`). */
const CONNECTION_IMPORT_TYPES = ["import.graph", "capture.graph"] as const;

/**
 * `data` key: the person whose account approving this request runs with.
 * Written only by `insertPendingProposal` from its typed input; a value in
 * the caller's `data` is dropped there.
 */
export const ACTS_WITH_ACCOUNT_OF_KEY = "actsWithAccountOf";

/**
 * The stamp of a request that touches the own records of more than one
 * person: nobody can approve it, only refuse it (it would write half of it
 * for each). It names no person, so it is nobody's to read either, but a pod
 * admin's to see that it exists and refuse ({@link personalRequestVisibleWhere}).
 */
export const SEVERAL_PEOPLE = "several-people";

/** The key as a SQL literal (a fixed constant, never caller data). */
const KEY = sql.raw(`'${ACTS_WITH_ACCOUNT_OF_KEY}'`);

/** The row fields the rule reads. All required but the space: a select that forgets one must not compile. */
export type PersonalRequestRow = {
  targetType: string | null;
  proposalType: string | null;
  subjectUserId: string | null;
  data: unknown;
  /** Its space: a request in no space about private records with no reading is its person's ({@link isUnreadRequest}). */
  workspaceId: string | null;
  /**
   * Who filed it: the request's person when nobody else is recorded (an old
   * request with no `subjectUserId`), so it is never nobody's for that alone.
   */
  createdBy: string | null;
};

/**
 * Is this request filed in no space about records only their owner reads
 * (see the module comment)? Such a request carries a reading of whose
 * records they are, like a run.
 */
export function touchesOwnRecordsInNoSpace(row: {
  workspaceId: string | null;
  targetType: string | null;
  proposalType: string | null;
}): boolean {
  return (
    row.workspaceId === null &&
    (OWN_RECORD_TARGET_TYPES as readonly string[]).includes(
      row.targetType ?? ""
    )
  );
}

function stampedAccountOf(data: unknown): string | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const v = (data as Record<string, unknown>)[ACTS_WITH_ACCOUNT_OF_KEY];
  return typeof v === "string" && v.length > 0 ? v : null;
}

/**
 * May this request touch records only their owner reads, in whatever space it
 * is filed? A request filed in a space that takes a private record into it
 * (a move, a role, a project) is its owner's like one in no space: the
 * record is judged where it is now (`own-records.ts`, @synap/api).
 */
export function mayTouchOwnRecords(row: {
  targetType: string | null;
  proposalType: string | null;
}): boolean {
  return (
    (OWN_RECORD_TARGET_TYPES as readonly string[]).includes(
      row.targetType ?? ""
    ) ||
    (RECORD_TAKING_TARGET_TYPES as readonly string[]).includes(
      row.targetType ?? ""
    ) ||
    (OWN_SETTING_TARGET_TYPES as readonly string[]).includes(
      row.targetType ?? ""
    )
  );
}

function hasReading(data: unknown): boolean {
  return (
    !!data &&
    typeof data === "object" &&
    !Array.isArray(data) &&
    Object.hasOwn(data, ACTS_WITH_ACCOUNT_OF_KEY)
  );
}

/**
 * A request filed IN a space with no reading that may take a private
 * record: it shows no words until it is
 * read, to anybody but whom it was filed for, and the sweep reads it. Its
 * record target counts only while the record lies in no space, which only
 * the SQL twin ({@link awaitsInSpaceReadingSql}) and the redaction can see.
 */
export function awaitsInSpaceReadingCandidate(row: {
  workspaceId: string | null;
  targetType: string | null;
  proposalType: string | null;
  data: unknown;
}): boolean {
  return (
    row.workspaceId !== null &&
    !hasReading(row.data) &&
    (IN_SPACE_RECORD_TAKING_TYPES as readonly string[]).includes(
      row.targetType ?? ""
    )
  );
}

/**
 * The targets a request filed in a space can take a private record into it
 * with: a record (moved, merged, changed where it lies), a role on it, a
 * relation or a link from it. What else a space's request touches is that
 * space's.
 */
const IN_SPACE_RECORD_TAKING_TYPES = [
  "entity",
  "facet",
  "relation",
  "link",
] as const;

/**
 * A request that carries a reading (a capability run, a request in no space
 * about records only their owner reads, a request about a setting that may be
 * one person's own) and was never read, whatever its status (no stamp at all;
 * a stamp of `null` is a reading: nobody's). Its words are its person's while
 * it waits; a door that decides it reads it first
 * (`assertMayDecidePersonalRequest`, @synap/api), so the answer, not the
 * wait, says who decides.
 */
export function isUnreadRequest(row: PersonalRequestRow): boolean {
  return (
    (isRunRequest(row) ||
      touchesOwnRecordsInNoSpace(row) ||
      (OWN_SETTING_TARGET_TYPES as readonly string[]).includes(
        row.targetType ?? ""
      )) &&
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
    isUnreadRequest(row)
  );
}

/**
 * The person a personal request is for: the account's person when the filing
 * door stamped it, else the request's own person (`subjectUserId`), else who
 * filed it (an agent there stands for its person: the sweep hands it). `null`
 * when the request is personal and nobody is recorded (then it is nobody
 * else's either); `undefined` when the request is not personal.
 */
export function personalRequestOwner(
  row: PersonalRequestRow
): string | null | undefined {
  if (!isPersonalRequest(row)) return undefined;
  return (
    stampedAccountOf(row.data) ?? row.subjectUserId ?? row.createdBy ?? null
  );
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
    OR ${unreadRequestSql()}
  ), false)`;
}

/** SQL twin of {@link touchesOwnRecordsInNoSpace}. */
function touchesOwnRecordsInNoSpaceSql(): SQL {
  return sql`(
    ${proposals.workspaceId} IS NULL
    AND coalesce(${proposals.targetType}, '') IN (${sql.join(
      OWN_RECORD_TARGET_TYPES.map((t) => sql`${t}`),
      sql`, `
    )})
  )`;
}

/** SQL twin of {@link awaitsInSpaceReadingCandidate}, with its record still in no space: the sweep reads these too. */
export function awaitsInSpaceReadingSql(): SQL {
  return sql`(
    ${proposals.workspaceId} IS NOT NULL
    AND (${proposals.data} -> ${KEY}) IS NULL
    AND coalesce(${proposals.targetType}, '') IN (${sql.join(
      IN_SPACE_RECORD_TAKING_TYPES.map((t) => sql`${t}`),
      sql`, `
    )})
    AND (
      ${proposals.targetType} <> 'entity'
      OR EXISTS (
        SELECT 1 FROM entities e
        WHERE e.id::text = ${proposals.targetId} AND e.workspace_id IS NULL
      )
    )
  )`;
}

/** SQL twin of {@link isUnreadRequest}: the rows the sweep reads. */
export function unreadRequestSql(): SQL {
  return sql`(
    (
      ${proposals.proposalType} = ${sql.raw(`'${RUN_REQUEST_TYPE}'`)}
      OR (${proposals.targetType} = 'capability' AND ${proposals.proposalType} = 'run')
      OR ${touchesOwnRecordsInNoSpaceSql()}
      OR coalesce(${proposals.targetType}, '') IN (${sql.join(
        OWN_SETTING_TARGET_TYPES.map((t) => sql`${t}`),
        sql`, `
      )})
    )
    AND (${proposals.data} -> ${KEY}) IS NULL
  )`;
}

/** SQL twin of {@link personalRequestOwner}, for a row {@link personalRequestSql} holds: who the row names. */
export function personalRequestOwnerSql(): SQL<string | null> {
  return sql<
    string | null
  >`CASE WHEN ${stampedSql()} THEN ${proposals.data} ->> ${KEY} ELSE coalesce(${proposals.subjectUserId}, ${proposals.createdBy}) END`;
}

/**
 * SQL: a personal request with NO PERSON to decide it — nobody recorded, no
 * such user (a request of several people's own records, {@link SEVERAL_PEOPLE},
 * names none), an agent with no person, or a person removed from the pod and
 * not invited back. Read only for a row {@link personalRequestSql} holds.
 */
export function personalRequestHasNoPersonSql(): SQL {
  const named = personalRequestOwnerSql();
  // Two sets, each read once: the users who stand for a person, and those
  // whose person was removed from the pod and not invited back.
  return sql`(
    ${named} IS NULL
    OR ${named} NOT IN (
      SELECT u.id FROM users u
      WHERE u.user_type <> 'agent' OR u.created_by_user_id IS NOT NULL
    )
    OR ${named} IN (
      SELECT u.id FROM users u
      JOIN pod_members pm ON pm.user_id = CASE WHEN u.user_type = 'agent' THEN u.created_by_user_id ELSE u.id END
      WHERE pm.removed_at IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM workspace_members wm
          WHERE wm.user_id = pm.user_id AND wm.joined_at > pm.removed_at
        )
    )
  )`;
}

/**
 * SQL twin of {@link isAnothersPersonalRequest}, negated: the `proposals` rows
 * `userId` may see as far as this rule goes (every row that is not personal,
 * and their own personal ones). One exception, so a request is never a dead
 * end: a pod admin sees THAT a personal request with no person to decide it
 * exists, to refuse it; never its content (`session-content-redaction.ts`,
 * @synap/api) and never to approve it. Never NULL.
 */
export function personalRequestVisibleWhere(userId: string): SQL {
  return sql`(
    ${personalRequestReadableWhere(userId)}
    OR (${podAdminWhere(userId)} AND ${personalRequestHasNoPersonSql()})
  )`;
}

/**
 * SQL: the `proposals` rows whose WORDS `userId` may read as far as this rule
 * goes: every row that is not personal, and their own personal ones, with no
 * exception. For a reader that shows what a request says or did. Never NULL.
 */
export function personalRequestReadableWhere(userId: string): SQL {
  // The viewer and their agents, read once as a set.
  return sql`(
    NOT ${personalRequestSql()}
    OR coalesce(${personalRequestOwnerSql()} IN (
      SELECT ${userId}::text
      UNION ALL
      SELECT u.id FROM users u
      WHERE u.user_type = 'agent' AND u.created_by_user_id = ${userId}
    ), false)
  )`;
}

/**
 * The part of `proposals.data` the rule reads, for a caller that projects the
 * row instead of loading its whole payload: pass it as the row's `data`.
 */
export function personalRequestDataSql(): SQL<unknown> {
  // Only the keys present: an absent stamp and a stamp of `null` differ
  // (`-> key` is SQL NULL only when the key is absent). Each key is picked
  // alone, so the payload itself never leaves the row.
  const pick = (key: string) =>
    sql`CASE WHEN (${proposals.data} -> ${sql.raw(`'${key}'`)}) IS NOT NULL THEN jsonb_build_object(${sql.raw(`'${key}'`)}, ${proposals.data} -> ${sql.raw(`'${key}'`)}) ELSE '{}'::jsonb END`;
  return sql<unknown>`(${pick("connectionSync")} || ${pick(ACTS_WITH_ACCOUNT_OF_KEY)})`.mapWith(
    proposals.data
  );
}
