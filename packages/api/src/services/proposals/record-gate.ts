/**
 * A REQUEST ABOUT A RECORD: who may see what it says, and who may decide it.
 *
 * A request copies the record it is about (its title, the values asked for,
 * the values before), and it is filed in the space the work ran in, which may
 * not be a space where that record is read. One rule, for every reader:
 *
 *   - its content is shown only to somebody who may read every record it
 *     names; anybody else sees that a request waits, in neutral words;
 *   - nobody decides what they cannot read (the review ladder's record rung);
 *   - the record's OWNER may see and decide it, when the record is neither
 *     kept in nor filed for the space the request was filed in AND they could
 *     make exactly this change themselves today ({@link recordOwnerDecidesWhere}).
 *
 * WHICH RECORDS A REQUEST NAMES is found, not declared: every record id
 * anywhere in its payload ({@link recordIdsNamed}), so a new kind of request
 * is covered the day it is added. The one part left out is `properties`: a
 * field that points at another record holds its id, never its content.
 *
 * A request that CREATES things and only points at a record (an import that
 * links to it) is not withheld: that record alone is left unnamed
 * (`record-references.ts`). One that would apply something they were not shown
 * (a change to the record, above all) waits, like any other request about it.
 *
 * A record that no longer exists cannot be shown to be readable, so what a
 * request copied from it is withheld, except from the people whose own history
 * it is: who decided the request, and who it was made by or for (a person,
 * never an agent or a limited key). A deleted record's owner still reads it by
 * the record rule. Such a request can still be rejected: there is no record
 * left to protect by keeping it waiting.
 */
import { TRPCError } from "@trpc/server";
import { createLogger } from "@synap-core/core";
import {
  db,
  and,
  drizzleSql,
  entities,
  entityFacets,
  eq,
  exists,
  getActingAgentUserId,
  getRequestGrant,
  getWorkspaceMembership,
  inArray,
  isFullAccessGrant,
  not,
  or,
  podAdminWhere,
  proposals,
  users,
  workspaceMembers,
  WORKSPACE_MEMBERSHIP_ROLE_CATEGORY,
  type SQL,
} from "@synap/database";
import { isUuid } from "@synap-core/types/property-render";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import { packRecordIds } from "@synap-core/types/proposals/item-pack";
import {
  isSpaceWriteRole,
  SPACE_MANAGE_ROLES,
  SPACE_WRITE_ROLES,
} from "@synap-core/types/workspaces";
import { entityReadVisibleWhere } from "../../access/entity-read-floor.js";
import { ownAgentsOf } from "../../access/session-visibility.js";
import {
  homeSpaceInSpacesMemberWhere,
  roleInSpacesWhere,
} from "../../utils/project-scope.js";
import {
  changesHiddenRecord,
  existingRecordOf,
  operationsOf,
  partsNotShown,
  POINTS_AT_HIDDEN,
  withoutHiddenRecords,
  withoutReviewWords,
} from "./record-references.js";
import { grantReadPredicate } from "../../access/grant-read.js";

const logger = createLogger({ module: "record-gate" });

/** What this module reads of a request row. */
export interface RecordRequestRow {
  id?: string;
  targetType: string;
  targetId: string | null;
  proposalType?: string | null;
  data: unknown;
  /** Whether it creates things, for a row whose `data` is only its ids. */
  isSet?: boolean;
  /** Whether it is a set of operations, for a row whose `data` is only its ids. */
  hasOperations?: boolean;
  /**
   * The records it changes in a list (`recordIdsListedIn`), as the database
   * reads them (`listedRecordIdsSql`), for a row whose `data` is only its ids.
   */
  listedChanges?: unknown;
}

const UUID_SQL =
  "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";

/** Field values: they point at other records by id and copy nothing of them. */
const POINTS_ONLY = new Set(["properties"]);

/**
 * The requests whose `target_id` IS a record that was there when they were
 * filed (a role's is its wearer). Named one by one: a capture, an import, a
 * plan or a pack is an "entity" request too, and its target is a made-up id
 * that never was a record, so its absence says nothing.
 */
const CHANGES_A_RECORD: Readonly<Record<string, ReadonlySet<string>>> = {
  entity: new Set([
    "update",
    "delete",
    "transition",
    "merge",
    "restore",
    "purge",
    "renderer.set",
  ]),
  facet: new Set(["attach", "update", "detach"]),
  entity_facet: new Set(["attach", "update", "detach"]),
};

/** Every id a request names, outside field values. */
export function recordIdsNamed(row: RecordRequestRow): Set<string> {
  const ids = new Set<string>();
  const add = (value: string) => {
    if (isUuid(value)) ids.add(value.toLowerCase());
  };
  if (row.targetId) add(row.targetId);
  const walk = (value: unknown): void => {
    if (typeof value === "string") add(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === "object") {
      for (const [key, inner] of Object.entries(value)) {
        if (!POINTS_ONLY.has(key)) walk(inner);
      }
    }
  };
  walk(row.data);
  return ids;
}

/** Does the request change a record that must already exist? */
function changesARecord(row: RecordRequestRow): boolean {
  return CHANGES_A_RECORD[row.targetType]?.has(row.proposalType ?? "") ?? false;
}

/**
 * A request that is no pack and changes records besides its target: the
 * fields of its payload that name them.
 */
const ALSO_CHANGES: Readonly<Record<string, readonly string[]>> = {
  // Both records of a merge change: the one kept and the one that goes.
  "entity/merge": ["winnerId", "loserId"],
};

/**
 * The records a request names in a list as ones it changes, from its full
 * payload: each record a pack's items change (`packRecordIds`,
 * @synap-core/types), each record an operation of a set changes or attaches
 * to (`existingRecordOf`), and those of {@link ALSO_CHANGES}. Values as
 * stored: the caller keeps the ids.
 */
export function recordIdsListedIn(row: {
  targetType: string;
  proposalType?: string | null;
  data: unknown;
}): unknown[] {
  const found: unknown[] = [...(packRecordIds(row.data) ?? [])];
  for (const op of operationsOf(row.data) ?? []) {
    found.push(existingRecordOf(op as unknown as CompositeProposalOperation));
  }
  const fields = ALSO_CHANGES[`${row.targetType}/${row.proposalType ?? ""}`];
  const top =
    row.data && typeof row.data === "object" && !Array.isArray(row.data)
      ? (row.data as Record<string, unknown>)
      : null;
  if (fields && top) {
    const payload =
      top.data && typeof top.data === "object" && !Array.isArray(top.data)
        ? (top.data as Record<string, unknown>)
        : top;
    for (const field of fields) found.push(payload[field]);
  }
  return found;
}

/** JSON paths into `proposals.data` (see {@link listedRecordIdsSql}). */
const path = (p: string): SQL =>
  drizzleSql`jsonb_path_query_array(${proposals.data}, ${p}::jsonpath)`;

/** SQL: the payload at `node` (`proposals.data` or its `data`) is `isUpdatePackData` (@synap-core/types). */
const isUpdatePackAt = (node: SQL): SQL =>
  drizzleSql`(jsonb_typeof(${node}) = 'object' and ${node} -> 'schema' = '1'::jsonb
    and jsonb_typeof(${node} -> 'batchId') = 'string' and jsonb_typeof(${node} -> 'items') = 'array')`;
/** SQL: the payload at `node` is `isDeletePackData` (@synap-core/types). */
const isDeletePackAt = (node: SQL): SQL =>
  drizzleSql`(jsonb_typeof(${node}) = 'object' and ${node} -> 'schema' = '"delete_pack/1"'::jsonb
    and jsonb_typeof(${node} -> 'batchId') = 'string')`;

/**
 * SQL twin of {@link recordIdsListedIn}, as a jsonb array: the ids only, so
 * that a list never loads a pack's items (a removal names up to 10,000 records
 * with their names). A test holds the two to the same ids for every kind.
 *
 * Which list a payload is, is read with the same tests as the page (`->` and
 * `jsonb_typeof`, never a path that unwraps a list). Inside a list the paths
 * read in lax mode, which can only find MORE than the page on a malformed
 * payload (a list where an object belongs), never fewer: a caller's payload
 * (the Hub's filing door keeps it as sent) makes a list withhold more, never
 * show what a page withholds. The same test pins that on malformed payloads.
 */
export function listedRecordIdsSql(): SQL<unknown> {
  const top = drizzleSql`${proposals.data}`;
  const envelope = drizzleSql`(${proposals.data} -> 'data')`;
  const updateItems = (node: string) =>
    path(
      `${node}.items[*] ? (@.type() == "object" && @.ref.type() == "string" && @.id.type() == "string" && @.patch.type() == "object" && @.before.type() == "object").id`
    );
  const deleteItems = (node: string) =>
    path(
      `${node}.items[*] ? (@.type() == "object" && @.ref.type() == "string").ref`
    );
  const held = `$.deferredWrites[*] ? (@.type() == "object" && @.subjectType == "entity" && @.action == "update").data ? (@.type() == "object")`;
  const merge = Object.entries(ALSO_CHANGES).map(
    ([
      kind,
      fields,
    ]) => drizzleSql`(case when (${proposals.targetType} || '/' || ${proposals.proposalType}) = ${kind}
      then jsonb_build_array(${drizzleSql.join(
        fields.map(
          (field) =>
            drizzleSql`(case when jsonb_typeof(${proposals.data} -> 'data') = 'object' then ${proposals.data} -> 'data' else ${proposals.data} end) -> ${field}::text`
        ),
        drizzleSql`, `
      )}) else '[]'::jsonb end)`
  );
  return drizzleSql<unknown>`((case
      when ${isUpdatePackAt(top)} then ${updateItems("$")}
      when ${isUpdatePackAt(envelope)} then ${updateItems("$.data")}
      when ${isDeletePackAt(top)} then ${deleteItems("$")}
      when ${isDeletePackAt(envelope)} then ${deleteItems("$.data")}
      when jsonb_typeof(${proposals.data} -> 'items') = 'array' then
        ${path('$.items[*] ? (@.type() == "object" && @.subject.type() == "object" && @.subject.kind == "entity").subject.id')}
        || ${path('$.items[*] ? (@.type() == "object" && @.action == "merge_entities" && @.params.type() == "object").params.winnerId')}
      when jsonb_typeof(${proposals.data} -> 'deferredWrites') = 'array' then
        ${path(`${held} ? (exists(@.id) && @.id != null).id`)}
        || ${path(`${held} ? (!(exists(@.id)) || @.id == null).data ? (@.type() == "object").id`)}
      else '[]'::jsonb end)
    || (case when jsonb_typeof(${proposals.data} -> 'operations') = 'array' then
        ${path('$.operations[*] ? (@.type() == "object" && @.op == "create_entity").existingEntityId')}
        || ${path('$.operations[*] ? (@.type() == "object" && (@.op == "update_entity" || @.op == "create_document")).entityId')}
      else '[]'::jsonb end)
    || ${drizzleSql.join(merge, drizzleSql` || `)})`;
}

/**
 * The records a request changes that were there when it was filed, so that
 * one missing now is gone: its target (above) and those it lists
 * ({@link recordIdsListedIn}). Never an id a request makes.
 */
function recordsItChanges(row: RecordRequestRow): Set<string> {
  const ids = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value === "string" && isUuid(value))
      ids.add(value.toLowerCase());
  };
  if (changesARecord(row) && row.targetId) add(row.targetId);
  const listed = Array.isArray(row.listedChanges)
    ? row.listedChanges
    : recordIdsListedIn(row);
  for (const id of listed) add(id);
  return ids;
}

/**
 * The kinds of thing one request creates whole: a new record, a new project
 * (whose evidence records it only points at).
 */
const CREATES_ONE = ["entity", "project"] as const;

/** A request that makes things: naming a record in it is usually only pointing at it. */
function creates(row: RecordRequestRow): boolean {
  return (
    row.isSet ??
    (operationsOf(row.data) !== null ||
      ((CREATES_ONE as readonly string[]).includes(row.targetType) &&
        // A receipt is named `<kind>.<action>`.
        [undefined, null, "create", `${row.targetType}.create`].includes(
          row.proposalType
        )))
  );
}

export interface RecordGate<R> {
  /** Rows shown and decided, whose named records are left out (`record-references.ts`). */
  partly: Map<R, ReadonlySet<string>>;
  /** Rows whose content the reader may not see. */
  withheld: Set<R>;
  /** Rows the reader may not decide: they name a record that exists and that they may not read. */
  undecidable: Set<R>;
  /**
   * Rows the reader may not decide because a part of them is not known here,
   * so it could not be shown (`partsNotShown`). Nothing says it is a record's.
   */
  notShown: Set<R>;
}

/**
 * The records `userId` may read, for whatever says a record's words about a
 * request: the record read floor, inside the calling key's grant when there is
 * one. As for sessions (`sessionDecidableWhere`): to a person, a record their
 * own agent holds is theirs. Never through an agent.
 */
export function recordReadableWhere(userId: string): SQL {
  const readable = getActingAgentUserId()
    ? entityReadVisibleWhere(userId)
    : or(
        entityReadVisibleWhere(userId),
        inArray(entities.userId, ownAgentsOf(userId))
      );
  return and(readable, grantReadPredicate(entities, userId)) as SQL;
}

/**
 * THE verdict per row, in two reads for a whole page. "May read the record"
 * is {@link recordReadableWhere}. A failed read throws: it is never "nothing to withhold".
 */
export async function recordGate<R extends RecordRequestRow>(
  rows: readonly R[],
  userId: string
): Promise<RecordGate<R>> {
  const gate = await gateBy(rows, recordReadableWhere(userId));
  for (const id of await ownHistory(gate.gone, userId)) {
    for (const row of gate.gone) {
      if (row.id !== id) continue;
      gate.withheld.delete(row);
      // A set left in part only for its gone records is shown in full, and
      // so nothing in it is unshown: a part nobody listed makes a set wait
      // only when something in it is left out (see `gateBy`).
      gate.partly.delete(row);
      gate.notShown.delete(row);
    }
  }
  return gate;
}

/** Of requests about records that are gone, those that are `userId`'s own history. */
async function ownHistory(
  gone: ReadonlySet<RecordRequestRow>,
  userId: string
): Promise<Set<string>> {
  const ids = [...gone].flatMap((r) => (r.id ? [r.id] : []));
  const grant = getRequestGrant();
  if (
    ids.length === 0 ||
    getActingAgentUserId() ||
    (grant && !isFullAccessGrant(grant))
  ) {
    return new Set();
  }
  const rows = await db
    .select({ id: proposals.id })
    .from(proposals)
    .where(
      and(
        inArray(proposals.id, ids),
        or(
          eq(proposals.reviewedBy, userId),
          eq(proposals.subjectUserId, userId),
          eq(proposals.proposedByUserId, userId),
          eq(proposals.createdBy, userId),
          drizzleSql`${proposals.data} ->> 'sourceId' = ${userId}`
        ),
        not(
          exists(
            db
              .select({ id: users.id })
              .from(users)
              .where(and(eq(users.id, userId), eq(users.userType, "agent")))
          )
        )
      )
    );
  return new Set(rows.map((r) => r.id));
}

/** A key can come from a caller's payload: so many names, so long, no more. */
const REPORTED_AT_MOST = 100;
const reported = new Set<string>();
/**
 * A part of a request nobody listed blocks somebody: say which, once per
 * process (every page read meets it again). Its NAME only, never its value.
 */
function reportOnce(parts: readonly string[]): void {
  for (const name of parts) {
    const part = name.slice(0, 60);
    if (reported.has(part) || reported.size >= REPORTED_AT_MOST) continue;
    reported.add(part);
    logger.warn(
      { part },
      "a request holds a part record-references.ts does not list: it waits for somebody it can be shown to whole"
    );
  }
}

async function gateBy<R extends RecordRequestRow>(
  rows: readonly R[],
  readableWhere: SQL
): Promise<RecordGate<R> & { gone: Set<R> }> {
  const gone = new Set<R>();
  const withheld = new Set<R>();
  const undecidable = new Set<R>();
  const notShown = new Set<R>();
  const partly = new Map<R, ReadonlySet<string>>();
  const named = new Map(rows.map((row) => [row, recordIdsNamed(row)]));
  const changed = new Map(rows.map((row) => [row, recordsItChanges(row)]));
  const ids = [
    ...new Set([...named.values(), ...changed.values()].flatMap((s) => [...s])),
  ];
  if (ids.length === 0)
    return { withheld, undecidable, notShown, partly, gone };
  // ONE parameter for them all: a removal names up to 10,000 records, a page
  // holds many requests, and Postgres takes 65,535 parameters a statement.
  const isNamed = drizzleSql`${entities.id} = ANY(${`{${ids.join(",")}}`}::uuid[])`;
  const [existing, readable] = await Promise.all([
    db
      .select({
        id: entities.id,
        deletedAt: entities.deletedAt,
      })
      .from(entities)
      .where(isNamed),
    db
      .select({ id: entities.id })
      .from(entities)
      .where(and(isNamed, readableWhere)),
  ]);
  const exists = new Set(existing.map((r) => r.id));
  const live = new Set(existing.filter((r) => !r.deletedAt).map((r) => r.id));
  const mayRead = new Set(readable.map((r) => r.id));
  for (const [row, rowIds] of named) {
    const unread = [...rowIds].filter(
      (id) => exists.has(id) && !mayRead.has(id)
    );
    // The one record it made (or would make) is the request itself.
    // Not a set: one read for a short list carries only its ids, so it says.
    const isItsOwn =
      !(row.hasOperations ?? operationsOf(row.data) !== null) &&
      unread.includes(row.targetId?.toLowerCase() ?? "");
    // The records it changes that are no longer there.
    const goneIds = [...changed.get(row)!].filter((id) => !exists.has(id));
    if (
      (unread.length > 0 || goneIds.length > 0) &&
      creates(row) &&
      !isItsOwn
    ) {
      // A set is shown without what names those records: the gone ones are
      // left out as the unreadable ones are, and decide nothing.
      const ids = new Set([...unread, ...goneIds]);
      partly.set(row, ids);
      const parts = partsNotShown(row.data, ids);
      if (unread.length > 0 && changesHiddenRecord(row.data, new Set(unread)))
        undecidable.add(row);
      else if (parts.length > 0) notShown.add(row);
      reportOnce(parts);
      // Only gone records left out: it stays in full for its own people.
      if (unread.length === 0) gone.add(row);
    } else if (unread.length > 0) {
      undecidable.add(row);
      withheld.add(row);
      if (!unread.some((id) => live.has(id))) gone.add(row);
    } else if (goneIds.length > 0) {
      // A record it changes is gone: what it copied cannot be shown to be
      // readable (see the module comment). A pack is not shown in part.
      withheld.add(row);
      gone.add(row);
    }
  }
  return { withheld, undecidable, notShown, partly, gone };
}

async function namedIdRows(proposalIds: readonly string[]) {
  if (proposalIds.length === 0) return [];
  return db
    .select({
      id: proposals.id,
      targetType: proposals.targetType,
      targetId: proposals.targetId,
      proposalType: proposals.proposalType,
      data: namedIdsSql(),
      // As `operationsOf`: a set has at least one operation.
      hasOperations: drizzleSql<boolean>`coalesce(jsonb_typeof(${proposals.data} -> 'operations') = 'array'
        and jsonb_array_length(case when jsonb_typeof(${proposals.data} -> 'operations') = 'array' then ${proposals.data} -> 'operations' else '[]'::jsonb end) > 0, false)`,
      // The records it changes in a list, ids only (`listedRecordIdsSql`).
      listedChanges: listedRecordIdsSql(),
      isSet: drizzleSql<boolean>`(jsonb_typeof(${proposals.data} -> 'operations') is not distinct from 'array'
        or (${proposals.targetType} in ${drizzleSql.raw(`('${CREATES_ONE.join("', '")}')`)}
          and ${proposals.proposalType} in ('create', ${proposals.targetType} || '.create')))`,
    })
    .from(proposals)
    .where(inArray(proposals.id, [...proposalIds]));
}

/** The words of a request a row may carry, each emptied when withheld. */
const EMPTIED = {
  data: {},
  nameData: {},
  operations: null,
  summary: null,
} as const;

/**
 * Request rows with the words left out that the reader may not be told: all of
 * them for a request about a record they may not read, only that record's for
 * one that points at it. For a list that shows a name or a one-line summary,
 * and for what an AI is given. The records are read from the stored request
 * by its id, so a row carries only what it shows.
 *
 * `reader` is a person, or a SPACE for a text that is stored and read by
 * everybody in it (a closing report): a record counts there when the space
 * itself reads it, never because one of its people does.
 */
export async function leaveUnreadableRequestsUnnamed<R extends { id: string }>(
  rows: readonly R[],
  reader: { userId: string } | { spaceId: string }
): Promise<R[]> {
  const named = await namedIdRows(rows.map((r) => r.id));
  const { withheld, partly } =
    "userId" in reader
      ? await recordGate(named, reader.userId)
      : await gateBy(named, readBySpaceWhere(reader.spaceId));
  const hidden = new Set([...withheld].map((r) => r.id));
  const partlyHidden = new Map([...partly].map(([r, what]) => [r.id, what]));
  return rows.map((row) => {
    const ids = partlyHidden.get(row.id);
    if (!ids && !hidden.has(row.id)) return row;
    const words = row as Partial<Record<keyof typeof EMPTIED, unknown>>;
    const shown = (key: keyof typeof EMPTIED): unknown => {
      if (!ids) return EMPTIED[key];
      switch (key) {
        case "data":
          return withoutHiddenRecords(words.data, ids);
        case "operations":
          return withoutHiddenRecords({ operations: words.operations }, ids)
            .operations;
        case "nameData": {
          // Named after what it makes: the operations say which that is.
          const { operations: _made, ...name } = withoutHiddenRecords(
            { ...(words.nameData as object), operations: words.operations },
            ids
          );
          return name;
        }
        case "summary":
          return POINTS_AT_HIDDEN;
      }
    };
    return {
      ...row,
      ...Object.fromEntries(
        (Object.keys(EMPTIED) as Array<keyof typeof EMPTIED>)
          .filter((key) => key in row)
          .map((key) => [key, shown(key)])
      ),
      ...withoutReviewWords(row),
    };
  });
}

/** The records a space reads as a space: kept in it, or reaching it by a role or as its home. */
function readBySpaceWhere(spaceId: string): SQL {
  return or(
    eq(entities.workspaceId, spaceId),
    roleInSpacesWhere(entities.workspaceId, entities.id, [spaceId]),
    homeSpaceInSpacesMemberWhere(entities.workspaceId, [spaceId])
  ) as SQL;
}

/** The ids a payload names outside `properties`, read in the database. */
function namedIdsSql(): SQL<unknown> {
  return drizzleSql<unknown>`(
    with recursive node(v) as (
      select ${proposals.data}
      union all
      select child.v from node cross join lateral (
        select e.value as v from jsonb_each(
          case when jsonb_typeof(node.v) = 'object' then node.v else '{}'::jsonb end
        ) e where e.key <> 'properties'
        union all
        select a.value from jsonb_array_elements(
          case when jsonb_typeof(node.v) = 'array' then node.v else '[]'::jsonb end
        ) a
      ) child
      where jsonb_typeof(node.v) in ('object', 'array')
    )
    select coalesce(jsonb_agg(distinct v), '[]'::jsonb) from node
    where jsonb_typeof(v) = 'string' and (v #>> '{}') ~ ${UUID_SQL}
  )`;
}

// ── The owner of the record ─────────────────────────────────────────────────

/** The payload an approval replays: nested under `data`, or flat on old rows. */
const PAYLOAD = drizzleSql`(case when jsonb_typeof(${proposals.data} -> 'data') = 'object' then ${proposals.data} -> 'data' else ${proposals.data} end)`;
const field = (key: string): SQL => drizzleSql`(${PAYLOAD} ->> ${key}::text)`;
/** The id a field holds, or null: never a cast that fails, and the key's index is used. */
const idField = (key: string): SQL =>
  drizzleSql`(case when ${field(key)} ~ ${UUID_SQL} then ${field(key)}::uuid end)`;

const roleList = (roles: readonly string[]): SQL =>
  drizzleSql.join(
    roles.map((r) => drizzleSql`${r}`),
    drizzleSql`, `
  );

/** `person` holds one of `roles` in `space`; no space asks for nothing. */
function mayIn(space: SQL, person: SQL, roles: readonly string[]): SQL {
  return drizzleSql`(${space} is null or exists (
    select 1 from ${workspaceMembers} wm
    where wm.user_id = ${person} and wm.workspace_id::text = ${space}
      and wm.role in (${roleList(roles)})))`;
}

/**
 * May `person`, the owner of the record `e`, make exactly this change
 * themselves today? What the doors that apply it ask, kind by kind
 * (`entities.update` / `delete`, the status move's write floor, the role
 * doors with `canWriteFacet`): their own record, and a writer's seat in every
 * space the change writes to. An approval still runs through those doors, so a
 * change they refuse is refused there. A kind not named here is not the
 * owner's to decide, nor is a request whose payload names another record than
 * the one it is about: an approval changes the one in the payload.
 */
function ownerCouldDoIt(person: SQL): SQL {
  const writes = (space: SQL) => mayIn(space, person, SPACE_WRITE_ROLES);
  const recordSpace = drizzleSql`e.workspace_id::text`;
  const facet = (extra: SQL) => drizzleSql`exists (
    select 1 from ${entityFacets} f
    where f.id = ${idField("facetId")} and f.entity_id = e.id
      and f.deleted_at is null and ${extra})`;
  // `canWriteFacet`: its author, or a writer of its space (a shared role is
  // its author's); and the gate asks for a writer's seat in that space.
  const ownRole = facet(
    drizzleSql`(f.user_id = ${person} or f.workspace_id is not null) and ${writes(drizzleSql`f.workspace_id::text`)}`
  );
  // A role that belongs to a space (never a shared one, whatever space it was
  // first made in): giving it writes into that space's own data. By name, the
  // rows that count are the request's space's and the lens's.
  const roleOfASpace = drizzleSql`exists (
    select 1 from profiles rp
    where rp.is_active and rp.workspace_id is not null
      and (rp.scope not in ('shared', 'system')
        or rp.role_category = ${WORKSPACE_MEMBERSHIP_ROLE_CATEGORY})
      and (rp.id = ${idField("profileId")}
        or (${field("profileId")} is null and rp.slug = ${field("profileSlug")}
          and rp.workspace_id::text in (${proposals.workspaceId}, coalesce(${field("workspaceId")}, ''))))
      and not ${writes(drizzleSql`rp.workspace_id::text`)})`;
  // Never null: a value that is no id is not this record.
  const isIt = (key: string) =>
    drizzleSql`(${field(key)} is null or coalesce(${idField(key)} = e.id, false))`;
  return drizzleSql`(case
    when not (${isIt("id")} and ${isIt("entityId")}) then false
    when ${proposals.targetType} = 'entity' and ${proposals.proposalType} = 'update' then
      ${writes(recordSpace)}
      and ${writes(field("homeWorkspaceId"))}
      and ${writes(field("targetWorkspaceId"))}
      and ${writes(field("toWorkspaceId"))}
    when ${proposals.targetType} = 'entity' and ${proposals.proposalType} = 'delete' then
      ${mayIn(recordSpace, person, SPACE_MANAGE_ROLES)}
    when ${proposals.targetType} = 'entity' and ${proposals.proposalType} = 'transition' then
      ${writes(recordSpace)}
      and case when ${field("facetId")} is null then ${field("role")} is null else ${ownRole} end
    when ${proposals.targetType} = 'facet' and ${proposals.proposalType} = 'attach' then
      ${writes(recordSpace)}
      and ${writes(field("workspaceId"))}
      and ${writes(field("resolvedWorkspaceId"))}
      and not ${roleOfASpace}
    when ${proposals.targetType} = 'facet' and ${proposals.proposalType} in ('update', 'detach') then
      ${ownRole} and ${writes(field("workspaceId"))}
    else false end)`;
}

/** The record a request is about, kept and filed outside the request's space. */
function recordElsewhere(extra: SQL): SQL {
  return drizzleSql`(${proposals.workspaceId} is not null
    and ${proposals.targetType} in ('entity', 'facet')
    and exists (
      select 1 from ${entities} e
      where e.id = (case when ${proposals.targetId} ~ ${UUID_SQL} then ${proposals.targetId}::uuid end)
        and e.deleted_at is null
        and e.workspace_id::text is distinct from ${proposals.workspaceId}
        and e.home_workspace_id::text is distinct from ${proposals.workspaceId}
        and ${extra}))`;
}

/**
 * THE OWNER'S RIGHT, one predicate over `proposals`: the queue, the by-id
 * gate and the review ladder all read it, so whoever may decide by it is
 * shown the request, and nobody else is.
 */
export function recordOwnerDecidesWhere(userId: string): SQL {
  const person = drizzleSql`${userId}::text`;
  return recordElsewhere(
    drizzleSql`e.user_id = ${person} and ${ownerCouldDoIt(person)}`
  );
}

/** Of `proposalIds`, those `userId` may decide as the record's owner. */
export async function recordOwnerDecides(
  proposalIds: readonly string[],
  userId: string
): Promise<Set<string>> {
  if (proposalIds.length === 0) return new Set();
  const rows = await db
    .select({ id: proposals.id })
    .from(proposals)
    .where(
      and(
        inArray(proposals.id, [...proposalIds]),
        recordOwnerDecidesWhere(userId)
      )
    );
  return new Set(rows.map((r) => r.id));
}

/**
 * Is `userId` deciding this request AS THE RECORD'S OWNER: they hold no
 * writer's seat in its space, and the record is theirs to decide? The approval
 * then applies outside that space ({@link approverSeat}), and the decision
 * says by which right it was made.
 */
export async function decidesAsRecordOwner(
  proposal: { id: string; workspaceId: string | null },
  userId: string
): Promise<boolean> {
  if (!proposal.workspaceId) return false;
  const seat = await getWorkspaceMembership(db, proposal.workspaceId, userId);
  if (isSpaceWriteRole(seat?.role)) return false;
  return (await recordOwnerDecides([proposal.id], userId)).has(proposal.id);
}

/**
 * The space and role an approval of a record or role request replays with:
 * the approver's seat in the request's space, or no space at all for the
 * record's owner, whose own rights then decide in the door that applies it.
 */
export async function approverSeat(
  proposal: { id: string; workspaceId: string | null },
  userId: string
): Promise<{ workspaceId: string | null; workspaceRole: string }> {
  const pod = { workspaceId: null, workspaceRole: "owner" };
  if (!proposal.workspaceId) return pod;
  const seat = await getWorkspaceMembership(db, proposal.workspaceId, userId);
  if (
    !isSpaceWriteRole(seat?.role) &&
    (await recordOwnerDecides([proposal.id], userId)).has(proposal.id)
  ) {
    return pod;
  }
  if (!seat) {
    throw new TRPCError({ code: "FORBIDDEN", message: "No workspace access" });
  }
  return { workspaceId: proposal.workspaceId, workspaceRole: seat.role };
}

/** Keep, beside who decided (`reviewed_by`), that it was by the owner's right. */
export async function stampDecidedAsRecordOwner(
  proposalId: string
): Promise<void> {
  await db
    .update(proposals)
    .set({
      data: drizzleSql`COALESCE(${proposals.data}, '{}'::jsonb) || '{"decidedAs":"record-owner"}'::jsonb`,
    })
    .where(eq(proposals.id, proposalId));
}

/**
 * A request that waits and that the record's owner cannot decide (they left,
 * or it touches a space they do not write to): a pod admin is shown THAT it
 * waits. What it says stays withheld, as for anybody who may not read the
 * record.
 */
export function waitsWithNoOwnerForAdminWhere(userId: string): SQL {
  const owner = drizzleSql`e.user_id`;
  return drizzleSql`(${proposals.status} = 'pending'
    and ${podAdminWhere(userId)}
    and ${recordElsewhere(drizzleSql`(
      not exists (select 1 from pod_members pm where pm.user_id = ${owner} and pm.removed_at is null)
      or not ${ownerCouldDoIt(owner)})`)})`;
}
