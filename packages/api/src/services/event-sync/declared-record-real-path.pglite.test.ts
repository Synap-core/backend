/**
 * A declared record kind, end to end on a REAL Postgres (PGlite with every
 * schema table): the question the unit suites cannot answer is whether a
 * source's later change ever LANDS on a record the source made, with a
 * person's edits kept, through the real writers:
 *
 *   - the runner (`connection-sync.ts`) and the declared-record handler, real;
 *   - the entity writer of a steady run: the REAL `EntityUpsertService`;
 *   - the first import: filed as a real `capture.graph` proposal row (the
 *     operations the runner built), approved through the REAL approval
 *     executor (`ImportOrchestrator.apply` -> `applyProposalApproval` ->
 *     the composite materializer -> `entities.create` + the external-link door);
 *   - the refresh reads `entities.updated_at` and the link's `last_synced_at`
 *     and `sync_hash` exactly as stored.
 *
 * Stubbed: the upstream (`executeCapability`), the runner's private run state
 * (an in-memory store, as in `declared-record-run.test.ts`), the space's kind
 * lookup (a seam), the connection's rule verdict, the facts' delivery, the
 * governance gate and review authority of the approval (granted: not under
 * test), the entity-event bus.
 *
 *   a) a steady run creates a record, the source changes the title and a
 *      number, the next run updates both;
 *   b) a first run is proposed, approved through the real executor, the
 *      source changes, the next run updates;
 *   c) both again with a person's edit in between: the edited field stays,
 *      the other updates;
 *   d) one person's connection lands privately: its first import always
 *      (unless the owner chose a space), and later runs where anybody else
 *      reads the space (another member, another owner, the space open to the
 *      pod), for a space kind and for a pod-level kind's home; a space the
 *      owner chose keeps it; a later run into a space only the owner reads is
 *      unchanged (a), c));
 *   e) one person's connection matches only records its owner reads, and
 *      writes nothing on a matched record anybody else reads (steady and
 *      approved first run), keeping the association in its own run state; a
 *      record only the owner reads is updated as before; a record the owner
 *      cannot read is not a match; a chosen space or a pod-wide connection is
 *      unchanged.
 */
import {
  describe,
  it,
  expect,
  vi,
  beforeAll,
  beforeEach,
  afterEach,
} from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  sync: { enabled: true, kinds: {} as Record<string, unknown> },
  state: {} as Record<string, Record<string, unknown>>,
  executeCapability: vi.fn(),
  decision: vi.fn(),
  findApproved: vi.fn(),
  proposalStatus: vi.fn(),
  connections: [] as Array<{ id: string; userId: string }>,
  toolWorkspace: null as string | null,
  /** The person's own choices for the connection's kind (`intake`). */
  intake: undefined as Record<string, unknown> | undefined,
  /** The upstream's current records. */
  items: [] as unknown[],
  /** Every row written on `events`: repository echoes and log rows. */
  rows: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return {
    ...actual,
    db,
    getDb: async () => db,
    // The connection's rule verdict (its own suites): a steady run is "auto".
    resolveConnectionSyncDecision: (...a: unknown[]) => h.decision(...a),
    // The entity-event bus: each append recorded, none stored.
    eventRepository: {
      append: async (e: Record<string, unknown>) => {
        h.rows.push(e);
        return e;
      },
      emitCompleted: async () => undefined,
    },
  };
});

vi.mock("./sync-state-store.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./sync-state-store.js")>();
  return {
    ...actual,
    resolveSyncTool: vi.fn(async () => ({
      id: "tool-1",
      createdBy: "creator",
      workspaceId: h.toolWorkspace,
      metadata: { sync: h.sync },
    })),
    renewLease: vi.fn(async () => true),
    resolveSyncConnections: vi.fn(async () => h.connections),
    readOwnedConnectionIds: vi.fn(async () => new Set<string>()),
    findApprovedConnectionImport: h.findApproved,
    acquireLease: vi.fn(async (key: { kind: string }) => {
      h.state[key.kind] = {
        ...(h.state[key.kind] ?? {}),
        leaseUntil: new Date(Date.now() + 60_000).toISOString(),
      };
      return {
        state: { ...h.state[key.kind] },
        ...(h.intake ? { intake: h.intake } : {}),
      };
    }),
    readToolKindStates: vi.fn(async () => new Map()),
    patchKindState: vi.fn(
      async (key: { kind: string }, patch: Record<string, unknown>) => {
        h.state[key.kind] = {
          ...(h.state[key.kind] ?? {}),
          ...actual.normalizeKindStatePatch(patch),
        };
      }
    ),
    proposalStatus: h.proposalStatus,
  };
});
vi.mock("./sync-status-facts.js", () => ({
  withConnectionFacts: async (rows: unknown[]) => rows,
}));
vi.mock("./sync-lands-scope.js", () => ({
  withLandsScope: async (rows: unknown[]) => rows,
}));
vi.mock(
  "../connection-health/notify-connector-unhealthy.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    notifyConnectorUnhealthy: vi.fn(),
  })
);
vi.mock("../../connectors/index.js", () => ({
  resolveBroker: vi.fn(async () => ({
    ok: true,
    source: "control-plane",
    broker: { reportSyncFailure: vi.fn(async () => ({ sent: true })) },
  })),
}));
vi.mock("../capabilities/execute-capability.js", () => ({
  executeCapability: h.executeCapability,
}));
vi.mock("../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => null),
}));

// The filing door: the proposal row, written as the SSOT insert writes it,
// with the operations the runner built and the proposal data builder's shape.
vi.mock("../connector-import-bridge.js", () => ({
  submitSyncGraphToImport: async (input: {
    userId: string;
    workspaceId: string | null;
    operations: unknown[];
    summary: string;
    connectionSync: Record<string, unknown>;
  }) => {
    const { buildImportGraphProposalData } =
      await import("../import/structuring.js");
    const id = randomUUID();
    const targetId = randomUUID();
    const data = {
      ...buildImportGraphProposalData({
        operations: input.operations as never,
        source: "connector_sync",
        sourceId: targetId,
        workspaceId: input.workspaceId,
      }),
      connectionSync: input.connectionSync,
    };
    await h.client!.query(
      `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, data, status, created_by, subject_user_id, comments, revision_history, created_at, updated_at)
       values ($1,$2,'entity',$3,'capture.graph',$4::jsonb,'pending',$5,$5,'[]'::jsonb,'[]'::jsonb,now(),now())`,
      [id, input.workspaceId, targetId, JSON.stringify(data), input.userId]
    );
    return { proposalId: id, deduplicated: false };
  },
}));

// The approval's gates are granted: governance, review authority, audit.
vi.mock("../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: vi.fn(async () => ({ allowed: true })),
  previewPermissionDecision: vi.fn(async () => ({ decision: "allow" })),
}));
vi.mock(
  "../../routers/proposals/review-authority.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    computeCanReviewApproval: vi.fn(async () => ({
      allowed: true,
      reason: "owner",
    })),
  })
);
vi.mock("../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async (o: Record<string, unknown>) => {
    if (o.phase === "completed") {
      h.rows.push({ ...o, type: `${o.subjectType}.${o.action}.completed` });
    }
    return { id: randomUUID() };
  }),
}));
vi.mock("../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
// The REAL event outbox (0502): a fact stays owed (its delivery stubbed).
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { captureOwedFacts } = await import("../../__tests__/owed-facts.js");
  return {
    ...actual,
    ...captureOwedFacts(actual, () => undefined),
    dispatchOwed: async () => 0,
    getBoss: () => ({ send: async () => null }),
  };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { ImportOrchestrator } from "../import-orchestrator.js";
import { db } from "@synap/database";
import { runConnectionSync } from "./connection-sync.js";
import { connectionMatchRule, sharedGuardFor } from "./private-landing.js";
import { EntityUpsertService } from "@synap/database";
import { recordKindLookup } from "./declared-record-kinds.js";

const PROVIDER = "acme-music";
const KEY = "record.track";
const CONN = randomUUID();
const OWNER = randomUUID();
const WS = randomUUID();

const MAPPING = {
  version: 1,
  shape: "record",
  form: "declared",
  read: {
    verb: "acme_list_tracks",
    collection: "items",
    pageMax: 50,
    params: { limit: "{pageSize}", page: "{pageToken}" },
  },
  record: {
    kind: "track",
    id: "id",
    title: "name",
    properties: { artist: "artist", plays: "plays" },
  },
};

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(
    readFileSync(
      new URL(
        "../../../../database/migrations/0502_event_outbox.sql",
        import.meta.url
      ),
      "utf8"
    )
  );
  // The baseline's unique index the link door's ON CONFLICT names.
  for (const t of Object.values(schema) as unknown[]) {
    if (
      !t ||
      typeof t !== "object" ||
      !(Symbol.for("drizzle:IsDrizzleTable") in t)
    )
      continue;
    const cfg = getTableConfig(t as PgTable);
    if (cfg.name !== "entity_external_links") continue;
    await h.client!.exec(
      `create unique index if not exists u_links on entity_external_links (provider, external_id, nango_connection_id)`
    );
  }
  await q(`insert into users (id, email) values ($1, 'owner@x.test')`, [OWNER]);
  await q(
    `insert into workspaces (id, name, owner_id) values ($1, 'Music', $2)`,
    [WS, OWNER]
  );
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner')`,
    [WS, OWNER]
  );
  const [track] = await q<{ id: string }>(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints, applicable_kinds)
     values (gen_random_uuid(),'track','track','kind','system','pod',null,true,'{}'::jsonb,null) returning id`
  );
  for (const [slug, type] of [
    ["artist", "string"],
    ["plays", "number"],
  ]) {
    await q(
      `insert into property_defs (id, slug, profile_id, value_type) values (gen_random_uuid(), $1, $2, $3)`,
      [slug, track!.id, type]
    );
  }
  recordKindLookup.properties = async () => [
    { slug: "artist", valueType: "string", isLifecycle: false },
    { slug: "plays", valueType: "number", isLifecycle: false },
  ];
  recordKindLookup.canWrite = async () => true;
  recordKindLookup.writableSpaces = async () => [WS];
}, 120_000);

beforeEach(async () => {
  h.rows = [];
  for (const t of [
    "entity_external_links",
    "entities",
    "proposals",
    "event_outbox",
  ]) {
    await h.client!.exec(`delete from "${t}"`);
  }
  h.sync = { enabled: true, kinds: { [KEY]: { mapping: MAPPING } } };
  h.state = {};
  h.toolWorkspace = WS;
  h.intake = undefined;
  recordKindLookup.homeSpaces = async () => [];
  h.connections = [{ id: CONN, userId: OWNER }];
  h.findApproved.mockResolvedValue(null);
  h.proposalStatus.mockResolvedValue("approved");
  h.decision.mockResolvedValue({
    verdict: "auto",
    source: "rule",
    ruleId: "r1",
  });
  h.executeCapability.mockImplementation(async () => ({
    kind: "run",
    skillId: "s",
    ackState: "applied",
    result: { nextPageToken: null, items: h.items },
  }));
});

const track = (over: Record<string, unknown> = {}) => ({
  id: "t1",
  name: "Song A",
  artist: "Ana",
  plays: 10,
  ...over,
});

/** The record the source made, as the pod holds it now. */
const record = async () => {
  const rows = await q<{
    id: string;
    title: string;
    properties: Record<string, unknown>;
    workspace_id: string | null;
  }>(
    `select e.id, e.title, e.properties, e.workspace_id from entities e where e.type = 'track' and e.deleted_at is null`
  );
  expect(rows).toHaveLength(1);
  return rows[0]!;
};

/** A steady run, as the scheduled tick runs it (rule: auto). */
async function steadyRun() {
  h.state[KEY] = { phase: "synced", cursor: "2026-09-10T00:00:00.000Z" };
  h.decision.mockResolvedValue({
    verdict: "auto",
    source: "rule",
    ruleId: "r1",
  });
  h.findApproved.mockResolvedValue({ id: "approved-import" });
  const res = await runConnectionSync({ provider: PROVIDER });
  expect(h.state[KEY], JSON.stringify(h.state[KEY])).toMatchObject({
    phase: "synced",
  });
  return res;
}

/** A person edits the record in the pod, later than anything the source wrote. */
async function personEdits(
  entityId: string,
  edit: { title?: string; properties?: Record<string, unknown> }
) {
  await new Promise((r) => setTimeout(r, 15));
  await q(
    `update entities set title = coalesce($2, title),
       properties = properties || $3::jsonb, updated_at = clock_timestamp()
     where id = $1`,
    [entityId, edit.title ?? null, JSON.stringify(edit.properties ?? {})]
  );
  await new Promise((r) => setTimeout(r, 15));
}

/** First run proposed, then approved through the real executor. */
async function firstRunApproved() {
  h.state = {};
  h.decision.mockResolvedValue({ verdict: "propose", source: "none" });
  await runConnectionSync({ provider: PROVIDER });
  expect(h.state[KEY], JSON.stringify(h.state[KEY])).toMatchObject({
    phase: "review_ready",
  });
  const [proposal] = await q<{ id: string; status: string }>(
    `select id, status from proposals`
  );
  expect(proposal!.status).toBe("pending");
  const orchestrator = new ImportOrchestrator({
    workspaceId: WS,
    userId: OWNER,
    trpcCtx: { authenticated: true, userId: OWNER, workspaceId: WS },
  } as never);
  await orchestrator.apply({
    source: "connector_sync",
    proposalId: proposal!.id,
  } as never);
  const [after] = await q<{ status: string }>(`select status from proposals`);
  expect(after!.status).toBe("approved");
  await new Promise((r) => setTimeout(r, 15));
}

describe("a declared record's later source change lands, on the real writers", () => {
  it("a) a steady run creates the record; the source changes the title and a number; the next run updates both", async () => {
    h.items = [track()];
    await steadyRun();
    const made = await record();
    expect(made).toMatchObject({
      title: "Song A",
      properties: { artist: "Ana", plays: 10 },
      workspace_id: WS,
    });
    const [link] = await q<{
      nango_connection_id: string;
      sync_hash: string | null;
    }>(
      `select nango_connection_id, sync_hash from entity_external_links where entity_id = $1 and provider = 'acme-music'`,
      [made.id]
    );
    expect(link!.nango_connection_id).toBe(CONN);
    // The creating run stamped what the source wrote, by value.
    expect(link!.sync_hash).toMatch(/"v":1/);
    // ONE `events` row for the created record, under its outbox id, carrying
    // what the run's log row carried.
    const owed = await q<{ id: string }>(
      `select id from event_outbox where type = 'entity.create.completed' and subject_key = $1`,
      [`entity:${made.id}`]
    );
    const rows = h.rows.filter(
      (r) => r.type === "entity.create.completed" && r.subjectId === made.id
    );
    expect(owed).toHaveLength(1);
    expect(rows.map((r) => r.id)).toEqual([owed[0]!.id]);
    expect(rows[0]).toMatchObject({
      workspaceId: WS,
      source: "sync",
      data: {
        profileSlug: "track",
        source: PROVIDER,
        sync: { connectionId: CONN, kind: KEY, externalId: "track:t1" },
      },
    });

    await new Promise((r) => setTimeout(r, 15));
    h.items = [track({ name: "Song A (remaster)", plays: 12 })];
    await steadyRun();
    expect(await record()).toMatchObject({
      id: made.id,
      title: "Song A (remaster)",
      properties: { artist: "Ana", plays: 12 },
    });
  });

  it("a record the owner may no longer write is left as it is by the refresh", async () => {
    h.items = [track()];
    await steadyRun();
    const made = await record();
    // It moved to a space of someone else, where the owner only reads.
    const ELSEWHERE = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id) values ($1, 'Elsewhere', $2)`,
      [ELSEWHERE, OWNER]
    );
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'viewer')`,
      [ELSEWHERE, OWNER]
    );
    await q(
      `update entities set user_id = $2, workspace_id = $3 where id = $1`,
      [made.id, randomUUID(), ELSEWHERE]
    );
    const before = recordKindLookup.canWrite;
    recordKindLookup.canWrite = async (_user, space) => space === WS;
    try {
      await new Promise((r) => setTimeout(r, 15));
      h.items = [track({ name: "Renamed upstream", plays: 99 })];
      await steadyRun();
      expect(await record()).toMatchObject({
        id: made.id,
        title: "Song A",
        properties: { plays: 10 },
      });
      // Allowed again, the same change lands.
      recordKindLookup.canWrite = async () => true;
      await steadyRun();
      expect(await record()).toMatchObject({ title: "Renamed upstream" });
    } finally {
      recordKindLookup.canWrite = before;
    }
  });

  it("b) a first run is proposed and approved through the real executor; the source changes; the next run updates", async () => {
    h.items = [track()];
    await firstRunApproved();
    const made = await record();
    expect(made).toMatchObject({
      title: "Song A",
      properties: { artist: "Ana", plays: 10 },
    });
    const [link] = await q<{
      nango_connection_id: string;
      sync_hash: string | null;
    }>(
      `select nango_connection_id, sync_hash from entity_external_links where entity_id = $1 and provider = 'acme-music'`,
      [made.id]
    );
    expect(link!.nango_connection_id).toBe(CONN);
    // The approval stamped what the source wrote, by value.
    expect(link!.sync_hash).toMatch(/"v":1/);

    h.items = [track({ name: "Song A (remaster)", plays: 12 })];
    await steadyRun();
    expect(await record()).toMatchObject({
      id: made.id,
      title: "Song A (remaster)",
      properties: { artist: "Ana", plays: 12 },
    });
  });

  it("c) a) again with a person's edit in between: the edited field stays, the other updates", async () => {
    h.items = [track()];
    await steadyRun();
    const made = await record();
    await personEdits(made.id, { title: "My title" });

    h.items = [track({ name: "Song A (remaster)", plays: 12 })];
    await steadyRun();
    expect(await record()).toMatchObject({
      title: "My title",
      properties: { artist: "Ana", plays: 12 },
    });
    // And again: the person's title is still theirs, the number still follows.
    await new Promise((r) => setTimeout(r, 15));
    h.items = [track({ name: "Song A (v3)", plays: 13 })];
    await steadyRun();
    expect(await record()).toMatchObject({
      title: "My title",
      properties: { plays: 13 },
    });
  });

  it("c) a person edits a number: the number stays, the title updates", async () => {
    h.items = [track()];
    await steadyRun();
    const made = await record();
    await personEdits(made.id, { properties: { plays: 99 } });

    h.items = [track({ name: "Song A (remaster)", plays: 12 })];
    await steadyRun();
    expect(await record()).toMatchObject({
      title: "Song A (remaster)",
      properties: { plays: 99 },
    });
  });

  it("c) b) again with a person's edit in between: the edited field stays, the other updates", async () => {
    h.items = [track()];
    await firstRunApproved();
    const made = await record();
    await personEdits(made.id, { title: "My title" });

    h.items = [track({ name: "Song A (remaster)", plays: 12 })];
    await steadyRun();
    expect(await record()).toMatchObject({
      title: "My title",
      properties: { plays: 12 },
    });
  });
});

// ── A record a person removed from the pod ─────────────────────────────────────

describe("a record removed from the pod does not come back with the next sync", () => {
  const remove = (where = "true") =>
    q(
      `update entities set deleted_at = now() where type = 'track' and ${where}`
    );
  const live = () =>
    q<{ title: string }>(
      `select title from entities where type = 'track' and deleted_at is null order by title`
    );
  const asked = async () =>
    (
      await q<{ data: { operations: Array<{ title?: string }> } }>(
        `select data from proposals where status = 'pending'`
      )
    ).flatMap((p) => p.data.operations.flatMap((o) => o.title ?? []));
  /** A steady run whose rule applies updates but asks before a create. */
  async function reviewedRun(only?: "create") {
    h.state[KEY] = { phase: "synced", cursor: "2026-09-10T00:00:00.000Z" };
    h.findApproved.mockResolvedValue({ id: "approved-import" });
    h.decision.mockImplementation(async (d: { action: string }) => ({
      verdict: only && d.action !== only ? "auto" : "propose",
      source: "rule",
      ruleId: "r1",
    }));
    await runConnectionSync({ provider: PROVIDER });
  }
  const leftOut = (n: number) => ({
    created: 0,
    skipped: n,
    skippedBy: { removed_from_pod: n },
  });
  const two = () => [track(), track({ id: "t2", name: "Song B" })];

  it("the rule applies by itself: nothing is made again, the others still follow", async () => {
    h.items = two();
    await steadyRun();
    await remove(`title = 'Song A'`);
    await new Promise((r) => setTimeout(r, 15));
    h.items = [
      track({ name: "Song A (remaster)" }),
      track({ id: "t2", name: "Song B (remaster)" }),
    ];
    await steadyRun();
    expect(await live()).toEqual([{ title: "Song B (remaster)" }]);
    expect(h.state[KEY]).toMatchObject({ counts: leftOut(1) });
    expect(
      await q(`select id from entities where type = 'track'`)
    ).toHaveLength(2);
    expect(await asked()).toEqual([]);
  });

  it.each([
    ["every write needs review", undefined],
    ["only its creates need review", "create" as const],
  ])("%s: it is not proposed as new; a really new one is", async (_n, only) => {
    h.items = [track()];
    await steadyRun();
    await remove();
    await reviewedRun(only);
    expect(await asked()).toEqual([]);
    // A deliberate re-import that brings nothing back says so.
    expect(h.state[KEY]).toMatchObject({ counts: leftOut(1) });

    h.items = two();
    await reviewedRun(only);
    expect(await asked()).toEqual(["Song B"]);
    expect(await live()).toEqual([]);
  });

  it("an import that was UNDONE may be asked again", async () => {
    h.items = [track()];
    await firstRunApproved();
    await q(`update proposals set status = 'reverted'`);
    await q(
      `update entities set source_proposal_id = (select id from proposals limit 1) where type = 'track'`
    );
    await remove();
    await reviewedRun();
    expect(await asked()).toEqual(["Song A"]);
  });
});

// ── A pod-level kind's record is filed for the space that homes the kind ───────

describe("a pod-level kind: records stay pod-wide and are filed for the kind's home space", () => {
  const WS2 = randomUUID();
  const homeOf = async () => {
    const rows = await q<{
      workspace_id: string | null;
      home_workspace_id: string | null;
    }>(
      `select workspace_id, home_workspace_id from entities where type = 'track' and deleted_at is null`
    );
    expect(rows).toHaveLength(1);
    return rows[0]!;
  };

  beforeAll(async () => {
    await q(
      `insert into workspaces (id, name, owner_id) values ($1, 'Radio', $2)`,
      [WS2, OWNER]
    );
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner')`,
      [WS2, OWNER]
    );
  });

  beforeEach(() => {
    // No tool space and no chosen space: the kind is looked up pod-wide.
    h.toolWorkspace = null;
    recordKindLookup.homeSpaces = async () => [WS];
  });

  it("one declaring space: a steady run files the new record for it, workspace_id stays null", async () => {
    h.items = [track()];
    await steadyRun();
    expect(await homeOf()).toEqual({
      workspace_id: null,
      home_workspace_id: WS,
    });
  });

  it("one declaring space: a first import is filed for no space, even one only its owner reads", async () => {
    h.items = [track()];
    await firstRunApproved();
    expect(await homeOf()).toEqual({
      workspace_id: null,
      home_workspace_id: null,
    });
  });

  it("two declaring spaces: no home, on both paths, and nothing fails", async () => {
    recordKindLookup.homeSpaces = async () => [WS, WS2];
    h.items = [track()];
    await steadyRun();
    expect(await homeOf()).toEqual({
      workspace_id: null,
      home_workspace_id: null,
    });
    await h.client!.exec(`delete from "entity_external_links"`);
    await h.client!.exec(`delete from "entities"`);
    h.state = {};
    await firstRunApproved();
    expect(await homeOf()).toEqual({
      workspace_id: null,
      home_workspace_id: null,
    });
  });

  it("a record that already exists keeps the home it has (or none)", async () => {
    // Made with no home, then the kind gains one: the next run leaves it.
    recordKindLookup.homeSpaces = async () => [];
    h.items = [track()];
    await steadyRun();
    expect((await homeOf()).home_workspace_id).toBeNull();
    recordKindLookup.homeSpaces = async () => [WS];
    await new Promise((r) => setTimeout(r, 15));
    h.items = [track({ name: "Song A (remaster)" })];
    await steadyRun();
    expect(await homeOf()).toEqual({
      workspace_id: null,
      home_workspace_id: null,
    });
    // And a person's filing elsewhere is never overwritten.
    await q(`update entities set home_workspace_id = $1 where type = 'track'`, [
      WS2,
    ]);
    await new Promise((r) => setTimeout(r, 15));
    h.items = [track({ name: "Song A (v3)" })];
    await steadyRun();
    expect((await homeOf()).home_workspace_id).toBe(WS2);
  });

  it("the rule people gave under no space still applies: the run asks it with a null space and lands without asking", async () => {
    h.decision.mockClear();
    h.items = [track()];
    await steadyRun();
    expect(h.decision).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: null })
    );
    expect(await q(`select id from proposals`)).toHaveLength(0);
    expect((await homeOf()).home_workspace_id).toBe(WS);
  });
});

// ── A list longer than itemLimit, paged by offset ──────────────────────────────

describe("d) one person's connection lands privately where others read the space", () => {
  const MEMBER = randomUUID();
  const landed = async () => {
    const rows = await q<{
      workspace_id: string | null;
      home_workspace_id: string | null;
    }>(
      `select workspace_id, home_workspace_id from entities where type = 'track' and deleted_at is null`
    );
    expect(rows).toHaveLength(1);
    return rows[0]!;
  };

  beforeAll(async () => {
    await q(`insert into users (id, email) values ($1, 'member@x.test')`, [
      MEMBER,
    ]);
  });
  beforeEach(async () => {
    await q(`delete from workspace_members where user_id = $1`, [MEMBER]);
    await q(`update workspaces set settings = '{}'::jsonb where id = $1`, [WS]);
  });

  it("another member in the tool's space: the record lands in no space, and only its owner reads it", async () => {
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor')`,
      [WS, MEMBER]
    );
    h.items = [track()];
    await steadyRun();
    expect(await landed()).toEqual({
      workspace_id: null,
      home_workspace_id: null,
    });
  });

  it("the space open to the pod: the record lands in no space", async () => {
    await q(
      `update workspaces set settings = '{"workspaceVisibility":"pod_visible"}'::jsonb where id = $1`,
      [WS]
    );
    h.items = [track()];
    await firstRunApproved();
    expect(await landed()).toEqual({
      workspace_id: null,
      home_workspace_id: null,
    });
  });

  it("a pod-level kind whose home others read: filed for no space", async () => {
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor')`,
      [WS, MEMBER]
    );
    h.toolWorkspace = null;
    recordKindLookup.homeSpaces = async () => [WS];
    h.items = [track()];
    await steadyRun();
    expect(await landed()).toEqual({
      workspace_id: null,
      home_workspace_id: null,
    });
  });

  it("a space somebody else owns: the record lands in no space", async () => {
    const THEIRS = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id) values ($1, 'Theirs', $2)`,
      [THEIRS, MEMBER]
    );
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor')`,
      [THEIRS, OWNER]
    );
    h.toolWorkspace = THEIRS;
    h.items = [track()];
    await steadyRun();
    expect(await landed()).toEqual({
      workspace_id: null,
      home_workspace_id: null,
    });
  });

  it("CONTROL: a seat held by the owner's own agent leaves the space the owner's", async () => {
    const AGENT = randomUUID();
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1, 'agent@x.test', 'agent', $2)`,
      [AGENT, OWNER]
    );
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor')`,
      [WS, AGENT]
    );
    h.items = [track()];
    await steadyRun();
    expect((await landed()).workspace_id).toBe(WS);
    await q(`delete from workspace_members where user_id = $1`, [AGENT]);
  });

  it("a first import into a space only its owner reads still lands in no space", async () => {
    h.items = [track()];
    await firstRunApproved();
    expect(await landed()).toEqual({
      workspace_id: null,
      home_workspace_id: null,
    });
  });

  it("a first import's later runs stay private, in a space only its owner reads", async () => {
    h.items = [track()];
    await firstRunApproved();
    expect(h.state[KEY]).toMatchObject({ landedPrivate: true });
    // The connection now has a cursor: later runs are steady ones.
    h.state[KEY] = {
      ...h.state[KEY],
      phase: "synced",
      cursor: "2026-09-10T00:00:00.000Z",
    };
    h.decision.mockResolvedValue({
      verdict: "auto",
      source: "rule",
      ruleId: "r1",
    });
    h.findApproved.mockResolvedValue({ id: "approved-import" });
    h.items = [track(), track({ id: "t2", name: "Song B" })];
    await runConnectionSync({ provider: PROVIDER });
    const rows = await q<{
      workspace_id: string | null;
      home_workspace_id: string | null;
    }>(
      `select workspace_id, home_workspace_id from entities where type = 'track' and deleted_at is null`
    );
    expect(rows).toHaveLength(2);
    expect(rows).toEqual([
      { workspace_id: null, home_workspace_id: null },
      { workspace_id: null, home_workspace_id: null },
    ]);
  });

  it("a seat held by an app's own agent counts as somebody else: the record lands in no space", async () => {
    const APP_AGENT = randomUUID();
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1, 'app@x.test', 'agent', $2)`,
      [APP_AGENT, OWNER]
    );
    await q(
      `insert into apps (id, owner_user_id, public_id, name, agent_user_id) values ($1, $2, 'app_shop', 'Shop', $3)`,
      [randomUUID(), OWNER, APP_AGENT]
    );
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor')`,
      [WS, APP_AGENT]
    );
    h.items = [track()];
    await steadyRun();
    expect(await landed()).toEqual({
      workspace_id: null,
      home_workspace_id: null,
    });
    await q(`delete from workspace_members where user_id = $1`, [APP_AGENT]);
  });

  it("the owner chose the space: the record lands there, shared as chosen", async () => {
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor')`,
      [WS, MEMBER]
    );
    h.intake = { space: WS };
    h.items = [track()];
    await steadyRun();
    expect((await landed()).workspace_id).toBe(WS);
  });
});

describe("a list paged by offset, longer than the item limit (450 records, itemLimit 200)", () => {
  const TOTAL = 450;
  const t0 = Date.parse("2026-01-01T00:00:00Z");
  const library = Array.from({ length: TOTAL }, (_, i) => ({
    id: `t${i}`,
    name: `Song ${i}`,
    artist: "Ana",
    plays: i,
    added_at: new Date(t0 + i * 60_000).toISOString(),
  }));

  /** Offsets each upstream read asked for, in order, per run. */
  let offsets: number[] = [];

  const offsetMapping = (extraParams: Record<string, string> = {}) => ({
    ...MAPPING,
    read: {
      verb: "acme_list_tracks",
      collection: "items",
      nextPageToken: "next",
      pageBy: "offset",
      pageMax: 50,
      params: { limit: "{pageSize}", offset: "{offset}", ...extraParams },
    },
  });

  /** A provider that pages by limit/offset, `next` a whole URL; it filters on `since` when sent. */
  function provider() {
    offsets = [];
    h.executeCapability.mockImplementation(
      async ({ parameters }: { parameters: Record<string, unknown> }) => {
        const offset = Number(parameters.offset ?? 0);
        const limit = Number(parameters.limit);
        offsets.push(offset);
        const since =
          typeof parameters.since === "string"
            ? Date.parse(parameters.since)
            : null;
        const list =
          since === null
            ? library
            : library.filter((r) => Date.parse(r.added_at) > since);
        return {
          kind: "run",
          skillId: "s",
          ackState: "applied",
          result: {
            items: list.slice(offset, offset + limit),
            total: list.length,
            next:
              offset + limit < list.length
                ? `https://api.example/v1/tracks?offset=${offset + limit}`
                : null,
          },
        };
      }
    );
  }

  const count = async () =>
    Number(
      (
        await q<{ n: string }>(
          `select count(*) as n from entities where type = 'track' and deleted_at is null`
        )
      )[0]!.n
    );

  const names = async () =>
    (
      await q<{ title: string }>(
        `select title from entities where type = 'track' and deleted_at is null order by title`
      )
    ).map((r) => r.title);

  /** What the pod holds, row by row, as a run could have written it. */
  const snapshot = () =>
    q(
      `select e.id, e.title, e.properties, e.updated_at, l.sync_hash, l.last_synced_at
         from entities e join entity_external_links l on l.entity_id = e.id
        where e.type = 'track' and e.deleted_at is null order by e.id`
    );

  /** One steady run under the connection's auto rule; the offsets it asked for. */
  async function autoRun() {
    h.decision.mockResolvedValue({
      verdict: "auto",
      source: "rule",
      ruleId: "r1",
    });
    h.findApproved.mockResolvedValue({ id: "approved-import" });
    offsets = [];
    await runConnectionSync({ provider: PROVIDER });
    expect(h.state[KEY], JSON.stringify(h.state[KEY])).toMatchObject({
      phase: "synced",
    });
    return {
      offsets: [...offsets],
      token: (h.state[KEY]!.pageToken as string | null | undefined) ?? null,
    };
  }

  /** Steady runs until the stored token clears. */
  async function untilTokenClears(max = 10) {
    const runs: Array<{ offsets: number[]; token: string | null }> = [];
    do {
      runs.push(await autoRun());
    } while (runs.at(-1)!.token !== null && runs.length < max);
    return runs;
  }

  it("no since in the read: the first import brings 200, later steady runs bring the rest with nobody asking, then a walk writes nothing", async () => {
    h.sync = { enabled: true, kinds: { [KEY]: { mapping: offsetMapping() } } };
    provider();
    await firstRunApproved();
    // The first import stopped at the limit: 200 of 450, nothing kept to resume.
    expect(await count()).toBe(200);
    expect(h.state[KEY]!.firstImportTruncated).toMatchObject({
      itemLimit: 200,
    });
    expect(h.state[KEY]!.pageToken ?? null).toBeNull();

    const runs = await untilTokenClears();
    // What each run asked for: the first re-walks 0..199 (already there), the
    // next continue from the checkpointed offset.
    expect(runs.map((r) => [r.offsets[0], r.offsets.at(-1), r.token])).toEqual([
      [0, 150, "200"],
      [200, 350, "400"],
      [400, 400, null],
    ]);
    expect(await count()).toBe(TOTAL);
    // Every record exactly once: one title, one link, per source id.
    expect(await names()).toEqual(library.map((r) => r.name).sort());
    const links = await q<{ n: string; d: string }>(
      `select count(*) as n, count(distinct external_id) as d from entity_external_links where provider = 'acme-music'`
    );
    expect(Number(links[0]!.n)).toBe(TOTAL);
    expect(Number(links[0]!.d)).toBe(TOTAL);

    // A whole further walk (the cleared token starts again at 0): nothing written.
    const before = await snapshot();
    const second = await untilTokenClears();
    expect(second.map((r) => r.token)).toEqual(["200", "400", null]);
    expect(await count()).toBe(TOTAL);
    expect(await snapshot()).toEqual(before);
  }, 240_000);

  it("with {since} in the read: later runs only ask for what changed, so the rest of the list never arrives", async () => {
    h.sync = {
      enabled: true,
      kinds: { [KEY]: { mapping: offsetMapping({ since: "{since}" }) } },
    };
    provider();
    await firstRunApproved();
    expect(await count()).toBe(200);

    const runs = await untilTokenClears();
    // One run, no token: the provider, asked for records since the cursor,
    // answers none, so the walk ends and the cursor moves on.
    expect(runs.map((r) => r.token)).toEqual([null]);
    expect(await count()).toBe(200);
    await autoRun();
    await autoRun();
    expect(await count()).toBe(200);
  }, 240_000);
});

describe("e) one person's connection matches only records its owner reads", () => {
  let realProperties = recordKindLookup.properties;
  const MEMBER = randomUUID();
  const SHARED = randomUUID();
  const THEIRS = randomUUID();

  beforeAll(async () => {
    // What the suite's own setup put there, restored after each test.
    realProperties = recordKindLookup.properties;
    await q(`insert into users (id, email) values ($1, 'member-e@x.test')`, [
      MEMBER,
    ]);
    for (const [id, name, owner] of [
      [SHARED, "Shared", OWNER],
      [THEIRS, "Theirs", MEMBER],
    ] as const) {
      await q(
        `insert into workspaces (id, name, owner_id) values ($1, $2, $3)`,
        [id, name, owner]
      );
    }
    for (const [ws, user, role] of [
      [SHARED, OWNER, "owner"],
      [SHARED, MEMBER, "editor"],
      [THEIRS, MEMBER, "owner"],
    ] as const) {
      await q(
        `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, $3)`,
        [ws, user, role]
      );
    }
  });
  beforeEach(async () => {
    // Nobody else reads the connection's own space, as in a)..c).
    await q(
      `delete from workspace_members where workspace_id = $1 and user_id <> $2`,
      [WS, OWNER]
    );
    await q(`update workspaces set settings = '{}'::jsonb where id = $1`, [WS]);
    // The connection's registry row: one person's own (not pod-wide).
    await q(`delete from secrets`);
    await q(
      `insert into secrets (id, user_id, name, encrypted_data, iv, auth_tag, is_pod_wide)
       values ($1, $2, 'acme', 'x', 'x', 'x', false)`,
      [CONN, OWNER]
    );
  });
  afterEach(() => {
    recordKindLookup.properties = realProperties;
  });

  /** A record the source's item t1 is already linked to, in `workspace`. */
  const seed = async (
    workspace: string | null,
    userId: string,
    connection: string = CONN
  ) => {
    const [row] = await q<{ id: string }>(
      `insert into entities (id, user_id, type, title, properties, workspace_id)
       values (gen_random_uuid(), $1, 'track', 'Song A', '{"artist":"Ana","plays":1}'::jsonb, $2) returning id`,
      [userId, workspace]
    );
    await q(
      `insert into entity_external_links (entity_id, provider, external_id, nango_connection_id)
       values ($1, $2, 'track:t1', $3)`,
      [row!.id, PROVIDER, connection]
    );
    await new Promise((r) => setTimeout(r, 15));
    return row!.id;
  };
  /** The whole row and its links, as stored: compared before and after. */
  const stored = async (id: string) => ({
    row: await q(
      `select to_jsonb(e)::text as j from entities e where id = $1`,
      [id]
    ),
    links: await q(
      `select to_jsonb(l)::text as j from entity_external_links l where entity_id = $1 order by id`,
      [id]
    ),
  });
  const tracks = () =>
    q<{ id: string; workspace_id: string | null }>(
      `select id, workspace_id from entities where type = 'track' and deleted_at is null`
    );
  const matches = () =>
    (h.state[KEY]?.privateMatches ?? {}) as Record<
      string,
      { entityId: string }
    >;

  it("a steady run leaves a record others read as it is, keeps the association, makes no duplicate", async () => {
    const id = await seed(SHARED, OWNER);
    const before = await stored(id);
    h.items = [track({ plays: 12, name: "Renamed upstream" })];
    await steadyRun();
    expect(await stored(id)).toEqual(before);
    expect(await tracks()).toHaveLength(1);
    expect(Object.values(matches()).map((m) => m.entityId)).toEqual([id]);
    // The connection's owner is told, in the run's own state, how many items
    // were matched to a shared record.
    expect(h.state[KEY]).toMatchObject({
      counts: { skippedBy: { matched_to_a_shared_record: 1 } },
    });
    // Later runs know the item: still nothing written, still one record.
    h.items = [track({ plays: 13 })];
    await steadyRun();
    expect(await stored(id)).toEqual(before);
    expect(await tracks()).toHaveLength(1);
  });

  it("an approved first run leaves it as it is; the item nobody holds is made, privately", async () => {
    const id = await seed(SHARED, OWNER);
    const before = await stored(id);
    h.items = [track({ plays: 12 }), track({ id: "t2", name: "Song B" })];
    await firstRunApproved();
    expect(await stored(id)).toEqual(before);
    const all = await tracks();
    expect(all).toHaveLength(2);
    expect(all.find((t) => t.id !== id)!.workspace_id).toBeNull();
    expect(Object.values(matches()).map((m) => m.entityId)).toEqual([id]);
  });

  it("an approved first run with only that item files nothing", async () => {
    const id = await seed(SHARED, OWNER);
    const before = await stored(id);
    h.items = [track({ plays: 12 })];
    h.state = {};
    h.decision.mockResolvedValue({ verdict: "propose", source: "none" });
    await runConnectionSync({ provider: PROVIDER });
    expect(await q(`select id from proposals`)).toHaveLength(0);
    expect(await stored(id)).toEqual(before);
    expect(await tracks()).toHaveLength(1);
  });

  it("a record only the owner reads is updated as before", async () => {
    const id = await seed(WS, OWNER);
    h.items = [track({ plays: 12 })];
    await steadyRun();
    const [row] = await q<{ properties: Record<string, unknown> }>(
      `select properties from entities where id = $1`,
      [id]
    );
    expect(row!.properties).toMatchObject({ plays: 12 });
    expect(await tracks()).toHaveLength(1);
    expect(matches()).toEqual({});
  });

  it("a record the owner cannot read is not a match: a new record appears for the owner", async () => {
    const id = await seed(THEIRS, MEMBER, "someone-elses-connection");
    const before = await stored(id);
    h.items = [track({ plays: 12 })];
    await steadyRun();
    expect(await stored(id)).toEqual(before);
    const all = await tracks();
    expect(all).toHaveLength(2);
    // The new record lands where the run lands (a space only its owner reads).
    expect(all.find((t) => t.id !== id)!.workspace_id).toBe(WS);
    expect(matches()).toEqual({});
  });

  it("a record the owner can no longer read, carrying this connection's own link, is left alone and not made again", async () => {
    // Moved to a space the owner does not read: its own link would collide
    // with a new record's, so each run would otherwise make another.
    const id = await seed(THEIRS, OWNER);
    const before = await stored(id);
    h.items = [track({ plays: 12 })];
    await steadyRun();
    h.items = [track({ plays: 13 })];
    await steadyRun();
    expect(await stored(id)).toEqual(before);
    expect(await tracks()).toHaveLength(1);
  });

  it("a space the owner chose keeps today's behaviour on a shared record", async () => {
    const id = await seed(SHARED, OWNER);
    h.intake = { space: WS };
    h.items = [track({ plays: 12 })];
    await steadyRun();
    const [row] = await q<{ properties: Record<string, unknown> }>(
      `select properties from entities where id = $1`,
      [id]
    );
    expect(row!.properties).toMatchObject({ plays: 12 });
    expect(matches()).toEqual({});
  });

  /**
   * A page kind: its `url` is its identity, the one identity a declared
   * record can carry. The source's item b1 is read from `record.bookmark`.
   */
  const BKEY = "record.bookmark";
  const PAGE = "https://example.test/p";
  const withPages = async () => {
    const [bookmark] = await q<{ id: string }>(
      `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints, applicable_kinds)
       values (gen_random_uuid(),'bookmark','bookmark','kind','system','pod',null,true,'{}'::jsonb,null)
       on conflict do nothing returning id`
    );
    if (bookmark) {
      await q(
        `insert into property_defs (id, slug, profile_id, value_type) values (gen_random_uuid(), 'url', $1, 'string')`,
        [bookmark.id]
      );
    }
    h.sync = {
      enabled: true,
      kinds: {
        [BKEY]: {
          mapping: {
            ...MAPPING,
            record: {
              kind: "bookmark",
              id: "id",
              title: "name",
              properties: { url: "url" },
            },
          },
        },
      },
    };
    recordKindLookup.properties = async () => [
      { slug: "url", valueType: "string", isLifecycle: false },
    ];
    h.items = [{ id: "b1", name: "A page", url: PAGE }];
  };
  const pageRun = async (mode: "steady" | "first") => {
    h.state =
      mode === "steady"
        ? { [BKEY]: { phase: "synced", cursor: "2026-09-10T00:00:00.000Z" } }
        : {};
    h.decision.mockResolvedValue(
      mode === "steady"
        ? { verdict: "auto", source: "rule", ruleId: "r1" }
        : { verdict: "propose", source: "none" }
    );
    h.findApproved.mockResolvedValue(
      mode === "steady" ? { id: "approved-import" } : null
    );
    await runConnectionSync({ provider: PROVIDER });
    expect(h.state[BKEY], JSON.stringify(h.state[BKEY])).toMatchObject({
      phase: mode === "steady" ? "synced" : expect.any(String),
    });
  };
  /** A record of a colleague's, in a space the owner reads too, holding the page's identity. */
  const colleaguePage = async (workspace: string = SHARED) => {
    const [row] = await q<{ id: string }>(
      `insert into entities (id, user_id, type, title, properties, workspace_id)
       values (gen_random_uuid(), $1, 'bookmark', 'Theirs', $2::jsonb, $3) returning id`,
      [MEMBER, JSON.stringify({ url: PAGE }), workspace]
    );
    await q(
      `insert into entity_identity_signals (entity_id, signal_type, signal_value, source)
       values ($1, 'url', $2, 'test')`,
      [row!.id, PAGE]
    );
    await new Promise((r) => setTimeout(r, 15));
    return row!.id;
  };
  const pages = () =>
    q<{ id: string; workspace_id: string | null }>(
      `select id, workspace_id from entities where type = 'bookmark' and deleted_at is null`
    );
  const pageMatches = () =>
    (h.state[BKEY]?.privateMatches ?? {}) as Record<
      string,
      { entityId: string }
    >;

  /**
   * A declared record is found by its provider id or, on a page kind, by what
   * a personal connection reads of its url: it never carries an address. So
   * the rule of a connection that is not personal is driven through the real
   * upsert, with the guard a run passes it and a record found by an address.
   */
  const ADDRESS = "lea@example.test";
  const colleagueContact = async (workspace: string | null) => {
    const [row] = await q<{ id: string }>(
      `insert into entities (id, user_id, type, title, properties, workspace_id)
       values (gen_random_uuid(), $1, 'track', 'Theirs', '{}'::jsonb, $2) returning id`,
      [MEMBER, workspace]
    );
    await q(
      `insert into entity_identity_signals (entity_id, signal_type, signal_value, source)
       values ($1, 'email', $2, 'test')`,
      [row!.id, ADDRESS]
    );
    await new Promise((r) => setTimeout(r, 15));
    return row!.id;
  };
  const bringIn = () =>
    new EntityUpsertService(
      db as never,
      {
        append: async () => undefined,
        emitCompleted: async () => undefined,
      } as never
    ).upsert({
      profileSlug: "track",
      title: "Lea",
      properties: {},
      source: PROVIDER,
      externalId: "contact:lea",
      connectionId: CONN,
      signals: [{ type: "email", value: ADDRESS }],
      matchGuard: sharedGuardFor({ owner: OWNER, connectionId: CONN }, db),
      workspaceId: WS,
      userId: OWNER,
      provenance: { createdByKind: "system", createdByUserId: OWNER },
    });
  const seat = (role: string) =>
    q(
      `update workspace_members set role = $3 where workspace_id = $1 and user_id = $2`,
      [WS, OWNER, role]
    );

  it.each([
    ["in no space", null, "owner"],
    ["in a space the person only reads", WS, "viewer"],
  ])(
    "a shared connection: a colleague's record %s is left as it is, and the item is a new record",
    async (_where, workspace, role) => {
      const theirs = await colleagueContact(workspace);
      const before = await stored(theirs);
      await seat(role);
      try {
        const res = await bringIn();
        expect(res.action).toBe("created");
        expect(res.entity.id).not.toBe(theirs);
        expect(await stored(theirs)).toEqual(before);
      } finally {
        await seat("owner");
      }
    }
  );

  it("a shared connection: a colleague's record in a space the person writes in is the item's record", async () => {
    const theirs = await colleagueContact(WS);
    const res = await bringIn();
    expect(res.action).toBe("matched");
    expect(res.entity.id).toBe(theirs);
  });

  it("a connection with only chosen spaces is asked at approval too: a colleague's record in no space is no match", async () => {
    await q(
      `insert into connection_sync_state (tool_id, kind, connection_id, state, intake)
       values (gen_random_uuid(), $1, $2, '{}'::jsonb, $3::jsonb)`,
      [BKEY, CONN, JSON.stringify({ space: WS })]
    );
    await withPages();
    const theirs = await colleaguePage(null as never);
    const rule = await connectionMatchRule(
      { connectionId: CONN, kinds: [BKEY] },
      OWNER
    );
    expect(rule).not.toBeNull();
    expect(await rule!.classify(db, theirs, BKEY)).toBe("none");
    await q(`delete from connection_sync_state`);
  });

  it("a chosen space the person now only reads: a colleague's record there is left as it is", async () => {
    await withPages();
    h.intake = { space: WS };
    const theirs = await colleaguePage(WS);
    const before = await stored(theirs);
    const seat = (role: string) =>
      q(
        `update workspace_members set role = $3 where workspace_id = $1 and user_id = $2`,
        [WS, OWNER, role]
      );
    await seat("viewer");
    try {
      await pageRun("steady");
      expect(await stored(theirs)).toEqual(before);
      expect(await pages()).toHaveLength(2);
    } finally {
      await seat("owner");
    }
  });

  it("an approval leaves alone a record a colleague made after the import was filed", async () => {
    await withPages();
    await pageRun("first");
    const [proposal] = await q<{ id: string }>(`select id from proposals`);
    expect(proposal).toBeTruthy();
    // Between filing and approval a colleague makes the same page.
    const id = await colleaguePage();
    const before = await stored(id);
    const orchestrator = new ImportOrchestrator({
      workspaceId: WS,
      userId: OWNER,
      trpcCtx: { authenticated: true, userId: OWNER, workspaceId: WS },
    } as never);
    await orchestrator.apply({
      source: "connector_sync",
      proposalId: proposal!.id,
    } as never);
    expect(await stored(id)).toEqual(before);
    expect(await pages()).toHaveLength(1);
    expect(Object.values(pageMatches()).map((m) => m.entityId)).toEqual([id]);
  });

  it("a record the old link names, now out of the owner's reach, does not send the item onto a shared record found by its url", async () => {
    await withPages();
    const [old] = await q<{ id: string }>(
      `insert into entities (id, user_id, type, title, properties, workspace_id)
       values (gen_random_uuid(), $1, 'bookmark', 'Old', '{}'::jsonb, $2) returning id`,
      [OWNER, THEIRS]
    );
    await q(
      `insert into entity_external_links (entity_id, provider, external_id, nango_connection_id)
       values ($1, $2, 'bookmark:b1', 'someone-elses-connection')`,
      [old!.id, PROVIDER]
    );
    const shared = await colleaguePage();
    const beforeOld = await stored(old!.id);
    const beforeShared = await stored(shared);
    await pageRun("steady");
    expect(await stored(old!.id)).toEqual(beforeOld);
    expect(await stored(shared)).toEqual(beforeShared);
    expect(await pages()).toHaveLength(2);
    expect(Object.values(pageMatches()).map((m) => m.entityId)).toEqual([
      shared,
    ]);
  });

  it("a page kind matched by its url is held at filing, never proposed", async () => {
    await withPages();
    const id = await colleaguePage();
    const before = await stored(id);
    await pageRun("first");
    expect(await q(`select id from proposals`)).toHaveLength(0);
    expect(await stored(id)).toEqual(before);
    expect(await pages()).toHaveLength(1);
    expect(Object.values(pageMatches()).map((m) => m.entityId)).toEqual([id]);
  });

  it("a record on a live public page counts as read by others", async () => {
    const PUB = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, 'Public', $2, $3::jsonb)`,
      [
        PUB,
        OWNER,
        JSON.stringify({
          publicProjection: { enabled: true, roles: ["fan"], fields: [] },
        }),
      ]
    );
    await q(
      `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints, applicable_kinds)
       values (gen_random_uuid(),'fan','fan','role','system','pod',null,true,'{}'::jsonb,null)
       on conflict do nothing`
    );
    const [role] = await q<{ id: string }>(
      `select id from profiles where slug = 'fan' limit 1`
    );
    // Read by its owner alone, yet published through a facet.
    const id = await seed(WS, OWNER);
    await q(
      `insert into entity_facets (entity_id, profile_id, user_id, workspace_id) values ($1, $2, $3, $4)`,
      [id, role!.id, OWNER, PUB]
    );
    const before = await stored(id);
    h.items = [track({ plays: 12 })];
    await steadyRun();
    expect(await stored(id)).toEqual(before);
    expect(await tracks()).toHaveLength(1);
  });

  const apply = async (proposalId: string) => {
    const orchestrator = new ImportOrchestrator({
      workspaceId: WS,
      userId: OWNER,
      trpcCtx: { authenticated: true, userId: OWNER, workspaceId: WS },
    } as never);
    await orchestrator.apply({
      source: "connector_sync",
      proposalId,
    } as never);
  };

  it("an approval whose connection was removed meanwhile still leaves a colleague's record alone", async () => {
    await withPages();
    await pageRun("first");
    const [proposal] = await q<{ id: string }>(`select id from proposals`);
    expect(proposal).toBeTruthy();
    const id = await colleaguePage();
    const before = await stored(id);
    await q(`delete from secrets`);
    await apply(proposal!.id);
    expect(await stored(id)).toEqual(before);
    expect(await pages()).toHaveLength(1);
  });

  it("an op whose kind is not named follows the rule as soon as one kind of the connection is personal", async () => {
    // One kind has a space the owner chose, the other has none.
    for (const [kind, intake] of [
      [KEY, null],
      [BKEY, { space: WS }],
    ] as const) {
      await q(
        `insert into connection_sync_state (tool_id, kind, connection_id, state, intake)
         values (gen_random_uuid(), $1, $2, '{}'::jsonb, $3::jsonb)`,
        [kind, CONN, intake ? JSON.stringify(intake) : null]
      );
    }
    const id = await seed(SHARED, OWNER);
    const rule = await connectionMatchRule(
      { connectionId: CONN, kinds: [KEY, BKEY] },
      OWNER
    );
    expect(rule).not.toBeNull();
    expect(await rule!.classify(db, id, undefined)).toBe("held");
    expect(await rule!.classify(db, id, KEY)).toBe("held");
    // The kind whose space the owner chose is not held to it.
    expect(await rule!.classify(db, id, BKEY)).toBe("own");
    await q(`delete from connection_sync_state`);
  });

  it("an item matched to a record others read follows it once only the owner reads it: the same record, no copy", async () => {
    await withPages();
    const [rec] = await q<{ id: string }>(
      `insert into entities (id, user_id, type, title, properties, workspace_id)
       values (gen_random_uuid(), $1, 'bookmark', 'Mine', $2::jsonb, $3) returning id`,
      [OWNER, JSON.stringify({ url: PAGE }), SHARED]
    );
    await q(
      `insert into entity_identity_signals (entity_id, signal_type, signal_value, source)
       values ($1, 'url', $2, 'test')`,
      [rec!.id, PAGE]
    );
    await new Promise((r) => setTimeout(r, 15));
    await pageRun("steady");
    expect(Object.values(pageMatches()).map((m) => m.entityId)).toEqual([
      rec!.id,
    ]);
    // Only its owner reads it now, and the item's page moved upstream.
    await q(`update entities set workspace_id = $2 where id = $1`, [
      rec!.id,
      WS,
    ]);
    h.items = [{ id: "b1", name: "A page", url: `${PAGE}-moved` }];
    h.state[BKEY] = {
      ...h.state[BKEY]!,
      phase: "synced",
      cursor: "2026-09-11T00:00:00.000Z",
    };
    await runConnectionSync({ provider: PROVIDER });
    expect(await pages()).toHaveLength(1);
    expect(
      await q(
        `select 1 from entity_external_links where entity_id = $1 and external_id = 'bookmark:b1'`,
        [rec!.id]
      )
    ).toHaveLength(1);
  });

  it("a pod-wide connection keeps today's behaviour on a shared record", async () => {
    await q(`update secrets set is_pod_wide = true where id = $1`, [CONN]);
    const id = await seed(SHARED, OWNER);
    h.items = [track({ plays: 12 })];
    await steadyRun();
    const [row] = await q<{ properties: Record<string, unknown> }>(
      `select properties from entities where id = $1`,
      [id]
    );
    expect(row!.properties).toMatchObject({ plays: 12 });
    expect(matches()).toEqual({});
  });
});
