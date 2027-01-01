/**
 * PGlite DDL DERIVED from the real Drizzle schema — for tests that stand up a
 * few tables in a WASM Postgres.
 *
 * Why: a hand-written `create table documents (…)` in a test file is a second
 * copy of the schema that falls behind silently. W4a added
 * `documents.content_revision`; every test with a hand-typed `documents` table
 * then failed at insert ("column does not exist"), because Drizzle names every
 * column in an INSERT (`default` for the ones not given). Deriving the DDL from
 * `getTableConfig` means a new column joins the fixture by existing.
 *
 * Kept deliberately small: every column, its primary key (one over several
 * columns too: writers name it in their ON CONFLICT), and simple defaults
 * (numbers, booleans, strings, `gen_random_uuid()` for uuid, `now()` for
 * timestamps, `'{}'` for jsonb). Enums and other non-basic types map to `text`.
 * NOT emitted: NOT NULL, foreign keys, indexes, checks — a test that needs a
 * constraint asserts it on purpose, by adding it itself.
 *
 * ONE EXCEPTION, `waits`: its one-waiting-row unique index
 * (`uq_waits_waiting`) is emitted with it, read from the migration that made
 * it (never a hand copy), because the Waits write door's dedup IS that index
 * (`INSERT … ON CONFLICT DO NOTHING`): without it a second bind silently makes
 * a second waiting Wait, and a uniqueness bug never shows in a test (finding
 * 38fe083b).
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as schema from "@synap/database/schema";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

type ColumnLike = {
  name: string;
  primary: boolean;
  hasDefault: boolean;
  default: unknown;
  getSQLType(): string;
};

/** `create table "<name>" (…)` for one Drizzle table. */
export function pgliteTableDdl(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = (cfg.columns as unknown as ColumnLike[]).map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    let def = "";
    if (c.hasDefault) {
      const d = c.default;
      if (typeof d === "number" || typeof d === "boolean")
        def = ` default ${d}`;
      else if (typeof d === "string")
        def = ` default '${d.replace(/'/g, "''")}'`;
      // A Postgres array column (`text[]`) with a JS array default is an array
      // literal, not jsonb — `'[]'::jsonb` on `focus_sessions.agent_ids` fails.
      else if (Array.isArray(d) && t.endsWith("[]"))
        def = ` default '{${d.map((v) => `"${String(v).replace(/"/g, '\\"')}"`).join(",")}}'`;
      // A JS object/array default on a jsonb column: its own JSON, not `{}`.
      else if (
        d &&
        typeof d === "object" &&
        !("queryChunks" in d) &&
        type === "jsonb"
      )
        def = ` default '${JSON.stringify(d).replace(/'/g, "''")}'::jsonb`;
      else if (type === "uuid") def = " default gen_random_uuid()";
      else if (type.startsWith("timestamp")) def = " default now()";
      else if (type === "jsonb") def = " default '{}'::jsonb";
    }
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def}`;
  });
  // A key over several columns, which an ON CONFLICT names. As `unique`, not
  // `primary key`: the latter would add the NOT NULLs left out on purpose.
  const keys = cfg.primaryKeys.map(
    (k) => `unique (${k.columns.map((c) => `"${c.name}"`).join(", ")})`
  );
  return `create table "${cfg.name}" (${[...cols, ...keys].join(", ")});`;
}

/**
 * The tables whose status door OWES a transition in the same statement or
 * transaction: a proposal's (`transitionProposal`), a run's (`setRunStatus`), a
 * session's and its slots' (`setSessionStatus`, `oweSlotTransitions`). A
 * fixture that stands one of them up gets the outbox with it, so the next door
 * that owes does not break it again.
 */
const OWING_TABLES: readonly PgTable[] = [
  schema.proposals,
  schema.playbookRuns,
  schema.focusSessions,
];

/**
 * The tables whose door OWES its fact in the same transaction, in the event
 * outbox (W-b): a channel message (`oweMessageEvent`, `message.sent` /
 * `message.received`), a Wait change (`WAIT_FACT_DOOR`, `wait.*`), a
 * session handed to an agent or a run's end on it (`attachSessionAgent`,
 * `reportRunnerState`: `focus_session.agent_handed` / `.run_ended`), a
 * proposal's review (`transitionProposal` owes `proposal.approved` /
 * `.rejected` in its move's statement, E-β2), a notification
 * (`NotificationService.create` owes `notification.created`), an access
 * request's decision (`access_request.decided`). A fixture that
 * stands one of them up gets `event_outbox` with it, so the write does not
 * fail on a missing outbox (and roll back).
 */
const EVENT_OWING_TABLES: readonly PgTable[] = [
  schema.messages,
  schema.waits,
  schema.focusSessions,
  schema.proposals,
  schema.notifications,
  // A person's decision on it owes `access_request.decided`.
  schema.accessRequests,
];

/**
 * What a question's slot write also writes (plan b4e8769a A6/A7): every
 * question the person owes binds its Wait in the slot door's transaction
 * (`bindAskWaits`, from `oweSlotTransitions`), and each Wait change records a
 * `wait.*` fact: owed into `event_outbox` (`WAIT_FACT_DOOR`, registered when
 * @synap/events loads; {@link EVENT_OWING_TABLES}), else appended to
 * `events`. A fixture with `focus_sessions` gets them, so the next door that
 * files a question does not break it again (24 suites went red that way on
 * #1889).
 */
const WAIT_TABLES: readonly PgTable[] = [schema.waits, schema.events];

/**
 * What a door that files a question READS before it writes (F5, the stakes
 * rule: `readPodStakesFacts`): the pending `proposals` that make a question a
 * commitment (the session's awaited gate, a human-only move on its entity).
 * Read only, so no outbox. Created by {@link pgliteWaitsDdl} ("if not
 * exists", after the suite's own tables) and not by `pgliteSchemaDdl`, whose
 * suites name every table they stand up.
 */
const ASK_READ_TABLES: readonly PgTable[] = [schema.proposals];

const WAITS_MIGRATION = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../database/migrations/0499_waits.sql"
);

/**
 * The migration's `uq_waits_waiting` statement, as written there. Throws when
 * the migration no longer has it (the fixture would silently lose the dedup).
 */
export function waitsUniqueIndexDdl(): string {
  const sql = readFileSync(WAITS_MIGRATION, "utf8");
  const m = sql.match(
    /CREATE UNIQUE INDEX IF NOT EXISTS "uq_waits_waiting"[\s\S]*?;/
  );
  if (!m) {
    throw new Error(
      `pglite-ddl: ${WAITS_MIGRATION} has no uq_waits_waiting index statement.`
    );
  }
  return m[0];
}

const LINKS_UNIQUE_EDGE_MIGRATION = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../database/migrations/0535_links_unique_edge_active.sql"
);

/**
 * The migration's `idx_links_unique_edge` statement (one ACTIVE edge per
 * from, to and type), as written there: a link door whose insert names it in
 * its ON CONFLICT needs it. Throws when the migration no longer has it.
 */
export function linksUniqueEdgeDdl(): string {
  const sql = readFileSync(LINKS_UNIQUE_EDGE_MIGRATION, "utf8");
  const m = sql.match(
    /CREATE UNIQUE INDEX IF NOT EXISTS "idx_links_unique_edge"[\s\S]*?;/
  );
  if (!m) {
    throw new Error(
      `pglite-ddl: ${LINKS_UNIQUE_EDGE_MIGRATION} has no idx_links_unique_edge index statement.`
    );
  }
  return m[0];
}

const CHANNEL_MEMBERS_MIGRATION = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../database/migrations/0036_channel_members.sql"
);

/**
 * The migration's `channel_members_channel_member_unique` statement (one seat
 * per member of a room), as written there: seating somebody names it in its ON
 * CONFLICT. Throws when the migration no longer has it.
 */
export function channelMembersUniqueDdl(): string {
  const sql = readFileSync(CHANNEL_MEMBERS_MIGRATION, "utf8");
  const m = sql.match(
    /CREATE UNIQUE INDEX IF NOT EXISTS "channel_members_channel_member_unique"[\s\S]*?;/
  );
  if (!m) {
    throw new Error(
      `pglite-ddl: ${CHANNEL_MEMBERS_MIGRATION} has no channel_members_channel_member_unique index statement.`
    );
  }
  return m[0];
}

const VIEWS_SCOPED_SURFACE_MIGRATION = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../database/migrations/0573_views_scoped_surface_per_person_pod.sql"
);

/**
 * The migration's `views_scoped_surface_uniq_idx` statement (one board per
 * place, one pod board per person), as written there: the board resolver
 * converges a racing second create on it. Throws when the migration no
 * longer has it.
 */
export function viewsScopedSurfaceIndexDdl(): string {
  const sql = readFileSync(VIEWS_SCOPED_SURFACE_MIGRATION, "utf8");
  const m = sql.match(
    /CREATE UNIQUE INDEX IF NOT EXISTS "views_scoped_surface_uniq_idx"[\s\S]*?;/
  );
  if (!m) {
    throw new Error(
      `pglite-ddl: ${VIEWS_SCOPED_SURFACE_MIGRATION} has no views_scoped_surface_uniq_idx index statement.`
    );
  }
  return m[0];
}

const ACCESS_REQUESTS_MIGRATION = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../database/migrations/0465_access_requests.sql"
);

/**
 * The migration's two unique indexes of the access-request tables, as written
 * there: the refusal record (one row per key and permission set) and the ONE
 * open request per key are upserts on them, so without them a filing fails
 * quietly. Throws when the migration no longer has one.
 */
export function accessRequestsUniqueIndexDdl(): string {
  const sql = readFileSync(ACCESS_REQUESTS_MIGRATION, "utf8");
  return ["access_refusals_key_set_uidx", "access_requests_open_key_uidx"]
    .map((name) => {
      const m = sql.match(
        new RegExp(`CREATE UNIQUE INDEX IF NOT EXISTS "${name}"[\\s\\S]*?;`)
      );
      if (!m) {
        throw new Error(
          `pglite-ddl: ${ACCESS_REQUESTS_MIGRATION} has no ${name} index statement.`
        );
      }
      return m[0];
    })
    .join("\n");
}

const EVENT_OUTBOX_MIGRATION = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../database/migrations/0502_event_outbox.sql"
);

/**
 * The migration's `event_outbox_dedupe_uq` statement: an owe with a dedupe key
 * is an upsert on it, so without it that owe fails (and rolls its write back).
 * Throws when the migration no longer has it.
 */
export function eventOutboxDedupeIndexDdl(): string {
  const sql = readFileSync(EVENT_OUTBOX_MIGRATION, "utf8");
  const m = sql.match(
    /CREATE UNIQUE INDEX IF NOT EXISTS "event_outbox_dedupe_uq"[\s\S]*?;/
  );
  if (!m) {
    throw new Error(
      `pglite-ddl: ${EVENT_OUTBOX_MIGRATION} has no event_outbox_dedupe_uq index statement.`
    );
  }
  return m[0];
}

const SESSION_BLOCKS_MIGRATION = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../database/migrations/0572_session_blocks.sql"
);

/**
 * The migration's `uq_session_blocks_open` statement: the block door's dedup
 * IS that index (`ON CONFLICT DO NOTHING`). Throws when the migration no
 * longer has it.
 */
export function sessionBlocksOpenIndexDdl(): string {
  const sql = readFileSync(SESSION_BLOCKS_MIGRATION, "utf8");
  const m = sql.match(
    /CREATE UNIQUE INDEX IF NOT EXISTS "uq_session_blocks_open"[\s\S]*?;/
  );
  if (!m) {
    throw new Error(
      `pglite-ddl: ${SESSION_BLOCKS_MIGRATION} has no uq_session_blocks_open index statement.`
    );
  }
  return m[0];
}

const EXTERNAL_LINKS_MIGRATION = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../database/migrations/0261_entity_external_links_unique_per_connection.sql"
);

/**
 * The migration's one-row-per-outside-id index: a capture notes under which key
 * it made each record with an upsert on it (`makeExternalLinkIdempotency`).
 * Throws when the migration no longer has it.
 */
export function externalLinksUniqueIndexDdl(): string {
  const sql = readFileSync(EXTERNAL_LINKS_MIGRATION, "utf8");
  const m = sql.match(
    /CREATE UNIQUE INDEX IF NOT EXISTS "entity_external_links_provider_external_id_connection_idx"[\s\S]*?;/
  );
  if (!m) {
    throw new Error(
      `pglite-ddl: ${EXTERNAL_LINKS_MIGRATION} has no entity_external_links_provider_external_id_connection_idx index statement.`
    );
  }
  return m[0];
}

/** A table's DDL, plus its index when the fixture must carry one. */
function tableWithIndexDdl(table: PgTable, ddl: string): string {
  if (table === schema.waits) return `${ddl}\n${waitsUniqueIndexDdl()}`;
  if (table === schema.sessionBlocks) {
    return `${ddl}\n${sessionBlocksOpenIndexDdl()}`;
  }
  if (table === schema.eventOutbox) {
    return `${ddl}\n${eventOutboxDedupeIndexDdl()}`;
  }
  return ddl;
}

/**
 * The tables whose reads also read `space_access` (a playbook or skill is
 * usable and readable where it is shared: `usableInSpaceWhere`,
 * `sharedReadableWhere`).
 */
const SHARED_TABLES: readonly PgTable[] = [schema.playbooks, schema.skills];

/**
 * The DDL for several tables, in order, plus what they need: the outbox an
 * owing table writes, the grants a shareable table's reads join.
 */
export function pgliteSchemaDdl(tables: readonly PgTable[]): string {
  const needs = (of: readonly PgTable[], table: PgTable) =>
    tables.some((t) => of.includes(t)) && !tables.includes(table);
  return [
    ...tables,
    ...(needs(OWING_TABLES, schema.lifecycleTransitionOutbox)
      ? [schema.lifecycleTransitionOutbox]
      : []),
    ...(needs(EVENT_OWING_TABLES, schema.eventOutbox)
      ? [schema.eventOutbox]
      : []),
    ...(needs(SHARED_TABLES, schema.spaceAccess) ? [schema.spaceAccess] : []),
    ...WAIT_TABLES.filter((t) => needs([schema.focusSessions], t)),
  ]
    .map((t) => tableWithIndexDdl(t, pgliteTableDdl(t)))
    .concat(readersOf(tables))
    .join("\n");
}

/**
 * For a suite that holds `proposals`: what its readers are read from
 * ({@link REQUEST_READER_TABLES}), after the suite's own tables and only those
 * it lacks, each created only if it is not there yet.
 */
function readersOf(tables: readonly PgTable[]): string[] {
  const names = new Set(tables.map((t) => getTableConfig(t).name));
  if (!names.has(getTableConfig(schema.proposals).name)) return [];
  return REQUEST_READER_TABLES.filter(
    (t) => !names.has(getTableConfig(t).name)
  ).map(ifMissing);
}

/**
 * The `waits`, `events` and `event_outbox` tables, and the `proposals` a
 * question's door reads, each only if it is not there yet, for a suite that
 * builds its own tables and writes a question's slot (see
 * {@link WAIT_TABLES}, {@link EVENT_OWING_TABLES}, {@link ASK_READ_TABLES}).
 * Run it AFTER the suite's own tables: a suite that creates `events` or
 * `proposals` itself keeps its own.
 */
export function pgliteWaitsDdl(): string {
  return [...WAIT_TABLES, schema.eventOutbox, ...ASK_READ_TABLES]
    .map((t) => tableWithIndexDdl(t, ifMissing(t)))
    .concat(REQUEST_READER_TABLES.map(ifMissing))
    .join("\n");
}

/**
 * WHAT A REQUEST'S READERS ARE READ FROM: every door that lists, shows or
 * decides requests asks who may read a request (`userVisibleWhere` on
 * `proposals`, the personal rule in `personal-proposal-targets.ts`, the
 * person behind an agent in `owner-person.ts`) and the record it names
 * (`services/proposals/record-gate.ts`, the owner's right included). A suite
 * that holds `proposals` holds these too: {@link pgliteSchemaDdl} adds them
 * to `proposals` by itself, and a suite that builds its tables another way
 * runs {@link pgliteRecordRuleDdl} after them. The tripwire
 * `request-reader-tables.tripwire.test.ts` compiles those rules and fails when
 * one reads a table this set lacks.
 */
export const REQUEST_READER_TABLES: readonly PgTable[] = [
  schema.entities,
  schema.entityFacets,
  schema.profiles,
  schema.users,
  schema.apiKeys,
  schema.workspaces,
  schema.workspaceMembers,
  schema.podMembers,
  schema.projects,
  schema.projectMembers,
  schema.relations,
  schema.links,
  schema.spaceAccess,
  schema.documents,
];

/** Each table only if it is not there yet (a suite's own copy stays). */
function ifMissing(t: PgTable): string {
  return pgliteTableDdl(t).replace(
    /^create table /,
    "create table if not exists "
  );
}

/**
 * The {@link REQUEST_READER_TABLES}, each only if it is not there yet: run it
 * AFTER the suite's own tables.
 */
export function pgliteRecordRuleDdl(): string {
  return REQUEST_READER_TABLES.map(ifMissing).join("\n");
}

/**
 * EVERY table of `@synap/database/schema`, deduped by name. A test that stands
 * up a hand-picked few tables rots the day the code under test reads one more
 * (governance_rules, links, session_evaluations, … — 11 files went red that
 * way by 2026-10-21). Tables are created empty for the reads the test
 * is not about; the access floors and best-effort side reads then run for real.
 */
export function allSchemaTables(): PgTable[] {
  const seen = new Set<string>();
  const out: PgTable[] = [];
  for (const t of Object.values(schema)) {
    if (!is(t, PgTable)) continue;
    const name = getTableConfig(t).name;
    if (seen.has(name)) continue;
    seen.add(name);
    out.push(t);
  }
  return out;
}

/** The DDL for every schema table — see {@link allSchemaTables}. */
export function pgliteAllTablesDdl(): string {
  return pgliteSchemaDdl(allSchemaTables());
}
