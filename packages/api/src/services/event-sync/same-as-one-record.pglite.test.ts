/**
 * One record, many links, on a REAL Postgres (PGlite with every schema table):
 * a declared record that carries a universal code (`record.sameAs`, an ISRC)
 * lands on the record of the SAME kind that holds the code, and adds its link
 * to it, instead of making a second one. Real writers throughout (the runner,
 * the declared handler, `EntityUpsertService`, the approval executor, the link
 * door); the stubs are those of `declared-record-real-path.pglite.test.ts`.
 *
 * Two services (providers `acme-music`, `other-music`), one connection each:
 *   - auto path: the second service's record joins the first's, fills only
 *     what is empty, and later refreshes never flip a value between the two;
 *   - review path: the second service's first import is a proposal that links
 *     the existing record (it is NOT "nothing new"); two records of one page
 *     fold into one;
 *   - a different kind never matches; a malformed code never matches;
 *   - a record already known by its link gets its code registered; a code held
 *     by another record is counted and neither is changed or merged;
 *   - a record the owner cannot see is never joined and never counted.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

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
  /** The upstream's current records. */
  items: [] as unknown[],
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
    // Not about events: the entity-event bus is left out.
    eventRepository: {
      append: async () => ({ id: randomUUID() }),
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
      return { state: { ...h.state[key.kind] } };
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
vi.mock("../../utils/domain-mutation.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  recordDomainMutation: vi.fn(async () => null),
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
  auditLog: vi.fn(async () => ({ id: randomUUID() })),
}));
vi.mock("../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ...(await import("../../__tests__/owed-facts.js")).stubOwedFacts(),
  emitSideEffects: async () => {},
  getBoss: () => ({ send: async () => null }),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { ImportOrchestrator } from "../import-orchestrator.js";
import { runConnectionSync } from "./connection-sync.js";
import { recordKindLookup } from "./declared-record-kinds.js";
import { registerEntityWriteFloor } from "@synap/database/channel-visibility";
import { entityWriteVisibleWhere } from "../../access/entity-read-floor.js";

// The API's entity write floor, as a running pod registers it: a sync uses a
// matched record only when its owner may change it.
registerEntityWriteFloor(entityWriteVisibleWhere);

const PROVIDER_A = "acme-music";
const PROVIDER_B = "other-music";
const CONN_A = "conn-a";
const CONN_B = "conn-b";
const OWNER = randomUUID();
const STRANGER = randomUUID();
const WS = randomUUID();
/** A space the owner reads and may not write in. */
const WS_READ = randomUUID();

const mapping = (kind: string, withCode = true) => ({
  version: 1,
  shape: "record",
  form: "declared",
  read: {
    verb: "list_tracks",
    collection: "items",
    pageMax: 50,
    params: { limit: "{pageSize}", page: "{pageToken}" },
  },
  record: {
    kind,
    id: "id",
    title: "name",
    ...(withCode ? { sameAs: [{ scheme: "isrc", path: "isrc" }] } : {}),
    properties: { artist: "artist", plays: "plays" },
  },
});

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const t of Object.values(schema) as unknown[]) {
    if (
      !t ||
      typeof t !== "object" ||
      !(Symbol.for("drizzle:IsDrizzleTable") in t)
    )
      continue;
    const cfg = getTableConfig(t as PgTable);
    if (cfg.name === "entity_external_links") {
      await h.client!.exec(
        `create unique index if not exists u_links on entity_external_links (provider, external_id, nango_connection_id)`
      );
    }
    if (cfg.name === "entity_identity_signals") {
      await h.client!.exec(
        `create unique index if not exists u_signals on entity_identity_signals (signal_type, signal_value)`
      );
    }
  }
  await q(`insert into users (id, email) values ($1, 'owner@x.test')`, [OWNER]);
  await q(`insert into users (id, email) values ($1, 'other@x.test')`, [
    STRANGER,
  ]);
  await q(
    `insert into workspaces (id, name, owner_id) values ($1, 'Music', $2)`,
    [WS, OWNER]
  );
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner')`,
    [WS, OWNER]
  );
  await q(
    `insert into workspaces (id, name, owner_id) values ($1, 'Read only', $2)`,
    [WS_READ, STRANGER]
  );
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'viewer')`,
    [WS_READ, OWNER]
  );
  for (const kind of ["track", "single"]) {
    const [p] = await q<{ id: string }>(
      `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints, applicable_kinds)
       values (gen_random_uuid(),$1,$1,'kind','system','pod',null,true,'{}'::jsonb,null) returning id`,
      [kind]
    );
    for (const [slug, type] of [
      ["artist", "string"],
      ["plays", "number"],
    ]) {
      await q(
        `insert into property_defs (id, slug, profile_id, value_type) values (gen_random_uuid(), $1, $2, $3)`,
        [slug, p!.id, type]
      );
    }
  }
  recordKindLookup.properties = async () => [
    { slug: "artist", valueType: "string", isLifecycle: false },
    { slug: "plays", valueType: "number", isLifecycle: false },
  ];
  recordKindLookup.canWrite = async (_user, space) => space !== WS_READ;
  recordKindLookup.writableSpaces = async () => [WS];
  recordKindLookup.homeSpaces = async () => [];
}, 120_000);

beforeEach(async () => {
  for (const t of [
    "entity_external_links",
    "entity_identity_signals",
    "entities",
    "proposals",
  ]) {
    await h.client!.exec(`delete from "${t}"`);
  }
  h.state = {};
  h.toolWorkspace = WS;
  h.findApproved.mockResolvedValue(null);
  h.proposalStatus.mockResolvedValue("approved");
  h.executeCapability.mockImplementation(async () => ({
    kind: "run",
    skillId: "s",
    ackState: "applied",
    result: { nextPageToken: null, items: h.items },
  }));
});

const rec = (over: Record<string, unknown> = {}) => ({
  id: "a1",
  name: "Song",
  artist: "Ana",
  isrc: "FRZ031400001",
  ...over,
});

interface Service {
  provider: string;
  conn: string;
}
const A: Service = { provider: PROVIDER_A, conn: CONN_A };
const B: Service = { provider: PROVIDER_B, conn: CONN_B };

/** Point the runner at one service, its mapping and its page of records. */
function use(
  svc: Service,
  items: unknown[],
  opts: { code?: boolean; kind?: string } = {}
) {
  const kind = opts.kind ?? "track";
  const key = `record.${kind}`;
  h.sync = {
    enabled: true,
    kinds: { [key]: { mapping: mapping(kind, opts.code ?? true) } },
  };
  h.connections = [{ id: svc.conn, userId: OWNER }];
  h.items = items;
  h.state = {};
  return key;
}

/** A steady run (rule: auto) of one service. */
async function steady(
  svc: Service,
  items: unknown[],
  opts: { code?: boolean; kind?: string } = {}
) {
  const key = use(svc, items, opts);
  h.state[key] = { phase: "synced", cursor: "2026-09-10T00:00:00.000Z" };
  h.decision.mockResolvedValue({
    verdict: "auto",
    source: "rule",
    ruleId: "r",
  });
  h.findApproved.mockResolvedValue({ id: "approved-import" });
  await runConnectionSync({ provider: svc.provider });
  expect(h.state[key], JSON.stringify(h.state[key])).toMatchObject({
    phase: "synced",
  });
  return h.state[key] as { counts?: Record<string, number> };
}

/** A first run: proposed, and (when asked) approved through the real executor. */
async function firstRun(
  svc: Service,
  items: unknown[],
  opts: { approve?: boolean; kind?: string } = {}
) {
  const key = use(svc, items, { kind: opts.kind });
  h.decision.mockResolvedValue({ verdict: "propose", source: "none" });
  const before = await q<{ id: string }>(`select id from proposals`);
  await runConnectionSync({ provider: svc.provider });
  const after = await q<{ id: string; data: { operations?: unknown[] } }>(
    `select id, data from proposals`
  );
  const filed = after.filter((p) => !before.some((b) => b.id === p.id));
  if (opts.approve === false) return { key, proposals: filed };
  expect(filed, "a proposal was filed").toHaveLength(1);
  await new ImportOrchestrator({
    workspaceId: WS,
    userId: OWNER,
    trpcCtx: { authenticated: true, userId: OWNER, workspaceId: WS },
  } as never).apply({
    source: "connector_sync",
    proposalId: filed[0]!.id,
  } as never);
  await new Promise((r) => setTimeout(r, 15));
  return { key, proposals: filed };
}

const tracks = (kind = "track") =>
  q<{
    id: string;
    title: string;
    properties: Record<string, unknown>;
  }>(
    `select id, title, properties from entities where type = $1 and deleted_at is null order by created_at`,
    [kind]
  );
// The services' links. An approval also adds one of its own (provider `import`,
// no address), so that a retry finds what it already wrote: not a service.
const links = (entityId: string) =>
  q<{
    provider: string;
    nango_connection_id: string;
    sync_hash: string | null;
    url: string | null;
  }>(
    `select provider, nango_connection_id, sync_hash, url from entity_external_links where entity_id = $1 and provider in ($2, $3) order by provider`,
    [entityId, PROVIDER_A, PROVIDER_B]
  );
const codeSignals = () =>
  q<{ entity_id: string; signal_value: string }>(
    `select entity_id, signal_value from entity_identity_signals where signal_value like 'sameas:%' order by signal_value`
  );

describe("auto path: the second service's record joins the first's", () => {
  it("one track, two links; the title and a first value stay; an empty one is filled", async () => {
    await steady(A, [rec({ id: "a1", name: "Song", artist: "Ana" })]);
    await steady(B, [
      rec({
        id: "b9",
        name: "Song (B's spelling)",
        artist: "Ana B",
        plays: 7,
      }),
    ]);
    const all = await tracks();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      title: "Song",
      properties: { artist: "Ana", plays: 7 },
    });
    const ls = await links(all[0]!.id);
    expect(ls.map((l) => [l.provider, l.nango_connection_id])).toEqual([
      [PROVIDER_A, CONN_A],
      [PROVIDER_B, CONN_B],
    ]);
    // The second link claims only what it wrote itself.
    const hash = JSON.parse(ls[1]!.sync_hash!) as {
      s?: boolean;
      t?: string;
      p: Record<string, string>;
    };
    expect(hash.s).toBe(true);
    expect(hash.t).toBeUndefined();
    expect(Object.keys(hash.p)).toEqual(["plays"]);
    expect(await codeSignals()).toEqual([
      {
        entity_id: all[0]!.id,
        signal_value: "sameas:track:isrc:FRZ031400001",
      },
    ]);
  });

  it("later refreshes of both never flip a value between the links", async () => {
    await steady(A, [rec({ artist: "Ana" })]);
    await steady(B, [rec({ id: "b9", artist: "Ana B", plays: 7 })]);
    const [made] = await tracks();
    // The second source moves a value it wrote: it follows. Its other value
    // (the artist, which the first source wrote) never takes over.
    await new Promise((r) => setTimeout(r, 15));
    await steady(B, [
      rec({ id: "b9", name: "Renamed at B", artist: "Ana B2", plays: 9 }),
    ]);
    expect((await tracks())[0]).toMatchObject({
      id: made!.id,
      title: "Song",
      properties: { artist: "Ana", plays: 9 },
    });
    // The first source later gets a value for the one the second filled: the
    // second keeps it. And it moves its own artist: that follows.
    await new Promise((r) => setTimeout(r, 15));
    await steady(A, [rec({ artist: "Ana A2", plays: 20 })]);
    expect((await tracks())[0]).toMatchObject({
      title: "Song",
      properties: { artist: "Ana A2", plays: 9 },
    });
    await new Promise((r) => setTimeout(r, 15));
    await steady(B, [rec({ id: "b9", artist: "Ana B3", plays: 9 })]);
    expect((await tracks())[0]!.properties).toMatchObject({
      artist: "Ana A2",
      plays: 9,
    });
    expect(await tracks()).toHaveLength(1);
  });

  it("two records of one page with one code land as one record", async () => {
    await steady(B, [
      rec({ id: "b1", name: "Song", plays: 1 }),
      rec({ id: "b2", name: "Song (again)", artist: "Ana 2", plays: 2 }),
    ]);
    const all = await tracks();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ title: "Song", properties: { plays: 1 } });
    expect((await links(all[0]!.id)).map((l) => l.provider)).toEqual([
      PROVIDER_B,
      PROVIDER_B,
    ]);
  });

  it("a different kind with the same code is another record", async () => {
    await steady(A, [rec()]);
    await steady(B, [rec({ id: "s1" })], { kind: "single" });
    expect(await tracks("track")).toHaveLength(1);
    expect(await tracks("single")).toHaveLength(1);
    expect(await codeSignals()).toHaveLength(2);
  });

  it("a malformed code never matches", async () => {
    await steady(A, [rec({ isrc: "not-a-code" })]);
    await steady(B, [rec({ id: "b1", isrc: "not-a-code" })]);
    expect(await tracks()).toHaveLength(2);
    expect(await codeSignals()).toHaveLength(0);
  });

  it("a record the owner cannot see is never joined and never counted", async () => {
    const [foreign] = await q<{ id: string }>(
      `insert into entities (id, type, title, properties, user_id, workspace_id)
       values (gen_random_uuid(), 'track', 'Theirs', '{}'::jsonb, $1, null) returning id`,
      [STRANGER]
    );
    await q(
      `insert into entity_identity_signals (entity_id, signal_type, signal_value, source)
       values ($1, 'external_id', 'sameas:track:isrc:FRZ031400001', 'test')`,
      [foreign!.id]
    );
    const done = await steady(A, [rec()]);
    const mine = (await tracks()).filter((t) => t.title !== "Theirs");
    expect(mine).toHaveLength(1);
    expect(done.counts?.sameAsHeld).toBeUndefined();
    expect(await links(foreign!.id)).toHaveLength(0);
  });

  /** Someone else's record in `space`, holding the code. */
  async function theirs(space: string) {
    const [row] = await q<{ id: string }>(
      `insert into entities (id, type, title, properties, user_id, workspace_id)
       values (gen_random_uuid(), 'track', 'Theirs', '{}'::jsonb, $1, $2) returning id`,
      [STRANGER, space]
    );
    await q(
      `insert into entity_identity_signals (entity_id, signal_type, signal_value, source)
       values ($1, 'external_id', 'sameas:track:isrc:FRZ031400001', 'test')`,
      [row!.id]
    );
    return row!.id;
  }

  it("another member's record in a space the owner writes in is joined", async () => {
    const id = await theirs(WS);
    await steady(A, [rec()]);
    expect((await tracks()).map((t) => t.id)).toEqual([id]);
    expect(await links(id)).toHaveLength(1);
  });

  it("a record the owner may only read is never joined: it is counted", async () => {
    const id = await theirs(WS_READ);
    const done = await steady(A, [rec()]);
    expect(await tracks()).toHaveLength(2);
    expect(await links(id)).toHaveLength(0);
    expect(done.counts?.sameAsHeld).toBe(1);
  });

  it("a deleted record's code is free again", async () => {
    const id = await theirs(WS);
    await q(`update entities set deleted_at = now() where id = $1`, [id]);
    await steady(A, [rec()]);
    const [mine] = await tracks();
    expect(mine!.id).not.toBe(id);
    expect((await codeSignals()).map((c) => c.entity_id)).toEqual([mine!.id]);
  });
});

describe("a record already known by its link", () => {
  it("gets its code registered on a refresh, and the next service then joins it", async () => {
    await steady(A, [rec()], { code: false });
    expect(await codeSignals()).toHaveLength(0);
    await new Promise((r) => setTimeout(r, 15));
    await steady(A, [rec()]);
    expect(await codeSignals()).toHaveLength(1);
    await steady(B, [rec({ id: "b9", plays: 3 })]);
    expect(await tracks()).toHaveLength(1);
  });

  it("whose code another record holds: neither changes, nothing merges, the run counts it", async () => {
    await steady(A, [rec({ id: "a1", isrc: "FRZ031400001" })]);
    // A second record, made before codes were declared, with its own code
    // later turning out to be the first's.
    await steady(B, [rec({ id: "b2", name: "Other", isrc: "FRZ031400002" })], {
      code: false,
    });
    expect(await tracks()).toHaveLength(2);
    await new Promise((r) => setTimeout(r, 15));
    const done = await steady(B, [
      rec({ id: "b2", name: "Other", isrc: "FRZ031400001" }),
    ]);
    expect(done.counts?.sameAsHeld).toBe(1);
    const all = await tracks();
    expect(all.map((t) => t.title)).toEqual(["Song", "Other"]);
    expect(await codeSignals()).toHaveLength(1);
    for (const t of all) expect(await links(t.id)).toHaveLength(1);
  });
});

describe("review path: the second service's first import", () => {
  it("a record removed here still matches its live twin by its code, and is not left out", async () => {
    // Two records of one song: B's own, then removed; A's, live, holds the code.
    await steady(B, [rec({ id: "b9", name: "Song at B" })], { code: false });
    await q(`update entities set deleted_at = now()`);
    await steady(A, [rec()]);
    const [live] = await tracks();
    const { key, proposals } = await firstRun(
      B,
      [rec({ id: "b9", name: "Song at B" })],
      { approve: false }
    );
    expect(proposals).toHaveLength(1);
    expect(JSON.stringify(proposals[0]!.data)).toContain(
      `"existingEntityId":"${live!.id}"`
    );
    expect(h.state[key]).toMatchObject({ counts: { skipped: 0, merged: 1 } });
  });

  it("is filed, links the existing record on approval and creates nothing", async () => {
    await firstRun(A, [rec({ artist: "Ana" })]);
    const [made] = await tracks();
    expect(await codeSignals()).toHaveLength(1);
    const { proposals } = await firstRun(
      B,
      [rec({ id: "b9", name: "Other title", artist: "Ana B", plays: 4 })],
      { approve: false }
    );
    // A record matched only by its code is NOT "nothing new": its link waits.
    expect(proposals).toHaveLength(1);
    const filed = JSON.stringify(proposals[0]!.data);
    expect(filed).toContain(`"existingEntityId":"${made!.id}"`);
    await new ImportOrchestrator({
      workspaceId: WS,
      userId: OWNER,
      trpcCtx: { authenticated: true, userId: OWNER, workspaceId: WS },
    } as never).apply({
      source: "connector_sync",
      proposalId: proposals[0]!.id,
    } as never);
    const all = await tracks();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      title: "Song",
      properties: { artist: "Ana" },
    });
    const ls = await links(made!.id);
    expect(ls.map((l) => l.provider)).toEqual([PROVIDER_A, PROVIDER_B]);
    expect(JSON.parse(ls[1]!.sync_hash!)).toMatchObject({ s: true, p: {} });
  });

  it("two records of one page with one code become one record with two links", async () => {
    await firstRun(B, [
      rec({ id: "b1", name: "Song", plays: 1 }),
      rec({ id: "b2", name: "Song (again)", artist: "Ana 2", plays: 2 }),
    ]);
    const all = await tracks();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ title: "Song", properties: { plays: 1 } });
    expect(await links(all[0]!.id)).toHaveLength(2);
    expect(await codeSignals()).toHaveLength(1);
    // The folded link only fills: its refresh never takes the first's value.
    await new Promise((r) => setTimeout(r, 15));
    await steady(B, [
      rec({ id: "b1", name: "Song", plays: 1 }),
      rec({ id: "b2", name: "Song (again)", artist: "Ana 2", plays: 5 }),
    ]);
    expect((await tracks())[0]!.properties).toMatchObject({
      artist: "Ana",
      plays: 1,
    });
  });
});
