/**
 * "Is this the acting agent's OWN FRESH work?" — the I/O half of the B3
 * governance class "organising its own fresh work" (FB1020, founder
 * 2026-10-21; engine side: `OWN_ORGANISE_CLASS_PATTERN` in
 * @synap/governance-policy).
 *
 * ONE answer, derived from the pod's own records and never from the caller's
 * input. A subject qualifies only when ALL hold:
 *
 *  1. SAME KEY — made through the very key this request authenticated with
 *     (B7: one agent user serves every computer, the key names one).
 *     - a record: its `entity.create.completed` event names this agent and
 *       the proposal (receipt) it went through records this key
 *       (`proposals.api_key_id`);
 *     - a session: it is bound to this key (`metadata.clientKey`
 *       `key:<id>[|conv:…|call:…]`, stamped when the client opened it);
 *     - either: an applied plan this agent filed through this key made it
 *       (the proposal's `data.materialized` names it). Its making — the
 *       create event the approval wrote — is not a person's touch.
 *  2. FRESH — created in the last `governance.own_work_fresh_hours` hours
 *     (a pod setting, `pod-settings.ts`; 24 unless a person changed it).
 *  3. UNTOUCHED BY A PERSON — no completed write on it since that a person
 *     made (an event with no agent, from a person's door — not the system,
 *     an automation, a sync or a migration).
 *
 * Fail-closed: a subject that is missing, deleted, unattributed, made before
 * key attribution existed (0346), or unreadable answers `false` — the write
 * then proposes exactly as it did before the class existed. An EMPTY subject
 * list is `false` (nothing proven), never a vacuous `true`.
 *
 * What it does NOT read: a person editing a record's body DOCUMENT (its events
 * are on the document), or reading it. The B3 doors add their own checks
 * (the project the person named; a `done` option of a task).
 */

import {
  and,
  count,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  min,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { createLogger } from "@synap-core/core";
import { isUuid } from "@synap-core/types/property-render";
import { documentVersions, documents } from "../schema/documents.js";
import { entities } from "../schema/entities.js";
import { entityFacets } from "../schema/entity-facets.js";
import { eventOutbox } from "../schema/event-outbox.js";
import { events } from "../schema/events.js";
import { focusSessions } from "../schema/focus-sessions.js";
import { ProposalStatus, proposals } from "../schema/proposals.js";
import { liveRelationWhere, relations } from "../schema/relations.js";
import { readPodNumberSetting } from "./pod-settings.js";

type DbHandle = typeof import("../client-pg.js").db;

const logger = createLogger({ module: "own-fresh-work" });

/**
 * How long before its subject's `created_at` an event about it can be
 * recorded. Measured on the founder's pod (14 Dec 2026, 90 days): no
 * completed event preceded its subject's creation (44,729 entity events,
 * 121,739 session events; the closest came 0.5 ms after). The margin only
 * keeps a clock skew between the two writes from hiding a touch.
 */
export const SUBJECT_EVENT_LEAD_MS = 60 * 60 * 1000;

/** Event sources that are never a person (`auditLog`'s `source`). */
const NON_PERSON_SOURCES = ["system", "automation", "sync", "migration"];

export interface OwnFreshWorkInput {
  /** The acting agent (the key's principal). */
  agentUserId: string | null | undefined;
  /** The key this request authenticated with (`getRequestApiKeyId()`). */
  apiKeyId: string | null | undefined;
  subjectType: "entity" | "focus_session";
  subjectIds: readonly string[];
  /** Test seam. */
  now?: Date;
}

/**
 * Which of `subjectIds` an APPLIED proposal made that this agent filed through
 * this key — a plan it proposed and a person approved: the record of what the
 * approval materialized (`data.materialized`) names them. An item the
 * reviewer EDITED at approval (`data.dispositions[ref].status === "edit"`) is
 * the person's work too, so it is left out.
 */
async function planMadeSubjectIds(
  db: DbHandle,
  input: {
    agentUserId: string;
    apiKeyId: string;
    subjectType: OwnFreshWorkInput["subjectType"];
    subjectIds: readonly string[];
  }
): Promise<Set<string>> {
  const list = input.subjectType === "entity" ? "entityIds" : "sessionIds";
  const rows = await db
    .select({ data: proposals.data })
    .from(proposals)
    .where(
      and(
        eq(proposals.agentUserId, input.agentUserId),
        eq(proposals.apiKeyId, input.apiKeyId),
        inArray(proposals.status, [
          ProposalStatus.APPROVED,
          ProposalStatus.AUTO_APPROVED,
        ]),
        sql`(${proposals.data} -> 'materialized' -> ${list}) ?| ARRAY[${sql.join(
          input.subjectIds.map((id) => sql`${id}`),
          sql`, `
        )}]::text[]`
      )
    );
  const wanted = new Set(input.subjectIds);
  const made = new Set<string>();
  for (const row of rows) {
    const data = row.data as {
      materialized?: Record<string, unknown>;
      dispositions?: Record<string, { status?: unknown } | undefined>;
    } | null;
    const edited = new Set(
      Object.entries(data?.dispositions ?? {})
        .filter(([, d]) => d?.status === "edit")
        .flatMap(([ref]) => {
          const op = (
            data?.materialized?.byOp as
              Record<string, Record<string, unknown> | undefined> | undefined
          )?.[ref];
          const id = op?.entityId ?? op?.sessionId;
          return typeof id === "string" ? [id] : [];
        })
    );
    const named = (data?.materialized?.[list] ?? []) as unknown[];
    for (const id of named) {
      if (typeof id === "string" && wanted.has(id) && !edited.has(id)) {
        made.add(id);
      }
    }
  }
  return made;
}

/** The api key a session's `metadata.clientKey` binds it to, or undefined. */
export function sessionClientApiKeyId(metadata: unknown): string | undefined {
  const clientKey = (metadata as { clientKey?: unknown } | null)?.clientKey;
  if (typeof clientKey !== "string") return undefined;
  return /^key:([^|]+)/.exec(clientKey)?.[1];
}

export async function isOwnFreshWork(
  db: DbHandle,
  input: OwnFreshWorkInput
): Promise<boolean> {
  const { agentUserId, apiKeyId } = input;
  const ids = [...new Set(input.subjectIds)];
  if (!agentUserId || !apiKeyId || ids.length === 0) return false;

  try {
    const freshHours = await readPodNumberSetting(
      db,
      "governance.own_work_fresh_hours"
    );
    const since = new Date(
      (input.now ?? new Date()).getTime() - freshHours * 3_600_000
    );
    const planMade = await planMadeSubjectIds(db, {
      agentUserId,
      apiKeyId,
      subjectType: input.subjectType,
      subjectIds: ids,
    });
    if (input.subjectType === "entity") {
      const rows = await db
        .select({ id: entities.id, createdAt: entities.createdAt })
        .from(entities)
        .where(and(inArray(entities.id, ids), isNull(entities.deletedAt)));
      if (rows.length !== ids.length) return false;
      if (rows.some((r) => !r.createdAt || r.createdAt < since)) return false;

      // 1. Made by THIS agent through THIS key: the create event's governed
      // proposal records the key, or an applied plan of theirs made it. Every
      // subject was created after `since` (checked above), so its create
      // event is too: the constant bound lets the `events` hypertable skip
      // every older chunk.
      const made = await db
        .selectDistinct({ id: events.subjectId })
        .from(events)
        .innerJoin(proposals, eq(proposals.id, events.proposalId))
        .where(
          and(
            gte(
              events.timestamp,
              new Date(since.getTime() - SUBJECT_EVENT_LEAD_MS)
            ),
            inArray(events.subjectId, ids),
            eq(events.type, "entity.create.completed"),
            eq(events.agentUserId, agentUserId),
            eq(proposals.apiKeyId, apiKeyId)
          )
        );
      const madeIds = new Set([
        ...made.flatMap((r) => (r.id ? [r.id] : [])),
        ...planMade,
      ]);
      if (ids.some((id) => !madeIds.has(id))) return false;
    } else {
      const rows = await db
        .select({
          id: focusSessions.id,
          createdAt: focusSessions.createdAt,
          metadata: focusSessions.metadata,
        })
        .from(focusSessions)
        .where(inArray(focusSessions.id, ids));
      if (rows.length !== ids.length) return false;
      if (
        rows.some(
          (r) =>
            !r.createdAt ||
            r.createdAt < since ||
            (sessionClientApiKeyId(r.metadata) !== apiKeyId &&
              !planMade.has(r.id))
        )
      ) {
        return false;
      }
    }

    // 3. Untouched by a person since.
    return (
      (
        await personTouchedSubjectIds(db, input.subjectType, ids, {
          madeByPlan: planMade,
        })
      ).size === 0
    );
  } catch (err) {
    // A failed read proves nothing: the write proposes, as it did before the
    // class existed — never applied on a guess. Logged, not swallowed.
    logger.warn(
      { err, subjectType: input.subjectType, count: ids.length },
      "own-fresh-work read failed; the write will propose"
    );
    return false;
  }
}

/**
 * Test 3 of {@link isOwnFreshWork}, on its own: which of `subjectIds` a PERSON
 * has made a completed write on (an event with no agent, from a person's door
 * — not the system, an automation, a sync or a migration). Shared with orient's
 * `looseEnds` (W-B2), where an agent may close its own idle session only when
 * no person touched it. THROWS on a failed read: the caller decides what an
 * unknown answer means.
 *
 * "Ever" starts when the subject was made: no event about a subject precedes
 * its creation by more than {@link SUBJECT_EVENT_LEAD_MS} (founder's pod, all
 * history, 14 Dec 2026: 0 of 61,828 entity and 231,249 session completed
 * events precede their subject's `created_at`). So the read is bounded below
 * by the oldest subject's creation, a CONSTANT, and the `events` hypertable
 * plans and scans only the chunks since (finding cb8a0090: one session, 73-93
 * ms planning + 37-69 ms execution unbounded, 0.7-1.2 + 0.8-1.1 bounded).
 * A subject whose creation cannot be read leaves the read unbounded.
 */
export async function personTouchedSubjectIds(
  db: DbHandle,
  subjectType: OwnFreshWorkInput["subjectType"],
  subjectIds: readonly string[],
  options?: {
    /** Subjects a plan made: their create event is the making, not a touch. */
    madeByPlan?: ReadonlySet<string>;
  }
): Promise<Set<string>> {
  if (subjectIds.length === 0) return new Set();
  const madeByPlan = [...(options?.madeByPlan ?? [])];
  const since = await subjectsMadeSince(db, subjectType, subjectIds);
  const touched = await db
    .selectDistinct({ id: events.subjectId })
    // read-guard: "ever touched by a person" starts at the subject's creation: bounded by the oldest subject's created_at less the lead (a constant, computed above); unbounded only when a subject's creation cannot be read, where a later bound would hide an older touch.
    .from(events)
    .where(
      and(
        ...(since
          ? [
              gte(
                events.timestamp,
                new Date(since.getTime() - SUBJECT_EVENT_LEAD_MS)
              ),
            ]
          : []),
        inArray(events.subjectId, [...subjectIds]),
        sql`${events.type} LIKE ${`${subjectType}.%.completed`}`,
        ...(madeByPlan.length > 0
          ? [
              sql`NOT (${events.type} = ${`${subjectType}.create.completed`} AND ${inArray(events.subjectId, madeByPlan)})`,
            ]
          : []),
        byAPersonWhere()
      )
    );
  return new Set(
    touched.map((r) => r.id).filter((id): id is string => id != null)
  );
}

/** An event a PERSON made: no agent on it, and not a machine's own source. */
function byAPersonWhere() {
  return and(
    sql`COALESCE(${events.isAgent}, false) = false`,
    isNull(events.agentUserId),
    notAMachineSource(sql`${events.source}`)
  );
}

function notAMachineSource(source: SQL): SQL {
  return sql`COALESCE(${source}, 'api') NOT IN (${sql.join(
    NON_PERSON_SOURCES.map((s) => sql`${s}`),
    sql`, `
  )})`;
}

/**
 * Which of `entityIds` a PERSON changed since `since`: the record itself, its
 * body document, a role on it, or a link made to or from it. The SAME reading
 * of "a person" as {@link personTouchedSubjectIds}, so a sync refreshing the
 * record, or an agent's write, is not a change by a person. A write's fact is
 * owed in its own transaction and logged only after it, so the OWED facts are
 * read too; and a body is typed long before its version is saved, so an open
 * draft and a version a person wrote count. THROWS on a failed read. NOT SEEN:
 * a link a person took away (its row is gone, or no longer active).
 */
export async function personChangedRecordsSince(
  db: Pick<DbHandle, "select" | "selectDistinct">,
  entityIds: readonly string[],
  since: Date
): Promise<Set<string>> {
  if (entityIds.length === 0) return new Set();
  const ids = [...entityIds];
  const bodies = await db
    .select({
      part: entities.documentId,
      record: entities.id,
      typed: sql<boolean>`(${documents.workingState} IS NOT NULL AND COALESCE(${documents.workingStateUpdatedAt} >= ${since.toISOString()}::timestamptz, false))
        OR EXISTS (SELECT 1 FROM ${documentVersions}
          WHERE ${documentVersions.documentId} = ${entities.documentId}
            AND ${documentVersions.author} = 'user'
            AND ${documentVersions.createdAt} >= ${since.toISOString()}::timestamptz)`,
    })
    .from(entities)
    .leftJoin(documents, eq(documents.id, entities.documentId))
    .where(and(inArray(entities.id, ids), isNotNull(entities.documentId)));
  const roles = await db
    .select({ part: entityFacets.id, record: entityFacets.entityId })
    .from(entityFacets)
    .where(
      and(
        inArray(entityFacets.entityId, ids),
        gte(entityFacets.updatedAt, since)
      )
    );
  const links = await db
    .select({
      part: relations.id,
      source: relations.sourceEntityId,
      target: relations.targetEntityId,
    })
    .from(relations)
    .where(
      and(
        gte(relations.createdAt, since),
        liveRelationWhere(),
        or(
          inArray(relations.sourceEntityId, ids),
          inArray(relations.targetEntityId, ids)
        )
      )
    );
  // What each event's subject is a part of.
  const recordsOf = new Map<string, string[]>(ids.map((id) => [id, [id]]));
  for (const { part, record } of [...bodies, ...roles]) {
    if (part) recordsOf.set(part, [...(recordsOf.get(part) ?? []), record]);
  }
  const asked = new Set(ids);
  for (const { part, source, target } of links) {
    recordsOf.set(
      part,
      [source, target].filter((id): id is string => !!id && asked.has(id))
    );
  }
  const touched = await db
    .selectDistinct({ id: events.subjectId })
    .from(events)
    .where(
      and(
        gte(events.timestamp, since),
        inArray(events.subjectId, [...recordsOf.keys()]),
        sql`${events.type} LIKE '%.completed'`,
        byAPersonWhere()
      )
    );
  const KIND = [
    ["entity", ids],
    ["document", bodies.map((b) => b.part)],
    ["entity_facet", roles.map((r) => r.part)],
    ["relation", links.map((l) => l.part)],
  ] as const;
  const owed = await db
    .selectDistinct({ id: sql<string>`${eventOutbox.payload}->>'subjectId'` })
    .from(eventOutbox)
    .where(
      and(
        gte(eventOutbox.createdAt, since),
        inArray(
          eventOutbox.subjectKey,
          KIND.flatMap(([kind, parts]) => parts.map((id) => `${kind}:${id}`))
        ),
        sql`${eventOutbox.type} LIKE '%.completed'`,
        sql`${eventOutbox.payload}->>'agentUserId' IS NULL`,
        sql`COALESCE((${eventOutbox.payload}->>'automationRun')::boolean, false) = false`,
        sql`${eventOutbox.payload}->>'origin' IS DISTINCT FROM 'sync'`,
        notAMachineSource(sql`${eventOutbox.payload}->>'source'`)
      )
    );
  return new Set([
    ...[...touched, ...owed].flatMap((r) => recordsOf.get(r.id) ?? []),
    ...bodies.filter((b) => b.typed).map((b) => b.record),
  ]);
}

/**
 * When the oldest of `subjectIds` was made, or null when one of them cannot
 * be read (not an id, or no such row): then no bound is safe.
 */
async function subjectsMadeSince(
  db: DbHandle,
  subjectType: OwnFreshWorkInput["subjectType"],
  subjectIds: readonly string[]
): Promise<Date | null> {
  const ids = [...new Set(subjectIds)];
  if (!ids.every(isUuid)) return null;
  const [row] =
    subjectType === "entity"
      ? await db
          .select({ made: min(entities.createdAt), found: count() })
          .from(entities)
          .where(inArray(entities.id, ids))
      : await db
          .select({ made: min(focusSessions.createdAt), found: count() })
          .from(focusSessions)
          .where(inArray(focusSessions.id, ids));
  if (!row?.made || Number(row.found) !== ids.length) return null;
  return new Date(row.made);
}
