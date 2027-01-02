/**
 * Members inside a record (a playlist's songs), on a REAL Postgres (PGlite
 * with every schema table): the member pass of a kept record kind, its link
 * writer, the gone marks, and the ordered read. Real writers throughout (the
 * runner, the declared handlers, `EntityUpsertService`, the relation
 * repository); the stand-ins are those of `same-as-one-record.pglite.test.ts`,
 * plus a service that answers the playlists, the library and the members.
 *
 * Each protection has a test that fails without it (the lead runs a control
 * with each switched off):
 *   - the change token check (same token: no read),
 *   - the three proofs of "gone" (last page, counted = announced, same token
 *     at the next listing) and "a mark, never a delete",
 *   - the generation (token A, half B, A again),
 *   - positions per generation and per page (a repeat, a page twice),
 *   - the offset checkpoint and the resume,
 *   - the rule's verdict on every write, and the link type declared,
 *   - per-connection stamps and "a link nobody here made survives".
 */
import {
  describe,
  it,
  expect,
  vi,
  afterEach,
  beforeAll,
  beforeEach,
} from "vitest";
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
  /** The service's current answers (see `serve`). */
  playlists: [] as unknown[],
  library: [] as unknown[],
  members: {} as Record<string, { items: unknown[]; total?: number }>,
  /** A members read that must fail: the failure it answers with, or null. */
  failMembers: null as
    | null
    | ((
        p: Record<string, unknown>
      ) => { message: string; errorClass: string } | null),
  calls: [] as Array<{ verb: string; params: Record<string, unknown> }>,
  summaries: [] as string[],
  /** Writes the rule refuses (a relation create). */
  denyEdges: false,
  denyMarks: false,
  /** The person's stored rules, by kind. */
  intake: {} as Record<string, unknown>,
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
      return {
        state: { ...h.state[key.kind] },
        ...(h.intake[key.kind] ? { intake: h.intake[key.kind] } : {}),
      };
    }),
    readToolKindStates: vi.fn(async () => new Map()),
    // The run state of each kind, from the stand-in store (a stand-in tool id is not a uuid).
    readConnectionSync: vi.fn(
      async () =>
        new Map(
          Object.entries(h.state).map(([kind, state]) => [kind, { state }])
        )
    ),
    patchKindState: vi.fn(
      async (key: { kind: string }, patch: Record<string, unknown>) => {
        h.state[key.kind] = {
          ...(h.state[key.kind] ?? {}),
          // A copy, as a database keeps one: what the pass changes after a
          // save is not stored until the next save.
          ...structuredClone(actual.normalizeKindStatePatch(patch)),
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
    h.summaries.push(input.summary);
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
import { AccessContext } from "../../access/index.js";
import { readMembers } from "../links/member-read.js";
import { runConnectionSync } from "./connection-sync.js";
import { recordKindLookup } from "./declared-record-kinds.js";
import { MEMBERS_KEY, readStamp, writeMemberPage } from "./member-edges.js";
import { membersSummary } from "./member-progress.js";
import { renewLease } from "./sync-state-store.js";

const PROVIDER = "acme-music";
const OTHER = "other-music";
const PARENT_KEY = "record.playlist";
const MEMBER_KEY = "record.track";
const LINK = "contains_item";
const CONN_A = randomUUID();
const CONN_B = randomUUID();
const OWNER = randomUUID();
const STRANGER = randomUUID();
const WS = randomUUID();
/** Members per page: small, so a playlist of a handful spans pages. */
const PAGE = 3;

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const parentMapping = (over: { total?: boolean; token?: boolean } = {}) => ({
  version: 1,
  shape: "record",
  form: "declared",
  mode: "keep",
  read: {
    verb: "list_playlists",
    collection: "items",
    pageMax: 50,
    params: { limit: "{pageSize}" },
    items: {
      read: {
        verb: "list_members",
        collection: "items",
        pageMax: PAGE,
        pageBy: "offset",
        params: { id: "{id}", limit: "{pageSize}", offset: "{offset}" },
      },
      record: {
        kind: "track",
        id: "item.id",
        title: "item.name",
        sameAs: [{ scheme: "isrc", path: "item.isrc" }],
        properties: { artist: "item.artist" },
        skipWhen: [{ path: "item.local" }],
      },
      linkType: LINK,
      ...(over.token === false ? {} : { changeToken: "snapshot" }),
      ...(over.total === false ? {} : { total: "total" }),
    },
  },
  record: { kind: "playlist", id: "id", title: "name" },
});
const memberMapping = {
  version: 1,
  shape: "record",
  form: "declared",
  mode: "keep",
  read: {
    verb: "list_tracks",
    collection: "items",
    pageMax: 50,
    params: { limit: "{pageSize}" },
  },
  record: {
    kind: "track",
    id: "id",
    title: "name",
    sameAs: [{ scheme: "isrc", path: "isrc" }],
    properties: { artist: "artist" },
  },
};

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
  // The edge's unique key (migration 0239): one edge per pair and type.
  await h.client!.exec(
    `create unique index if not exists relations_entity_edge_ws_unique
       on relations (source_entity_id, target_entity_id, type, workspace_id)
     where source_kind = 'entity' and target_kind = 'entity'
       and source_entity_id is not null and target_entity_id is not null
       and workspace_id is not null`
  );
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
  for (const kind of ["playlist", "track"]) {
    const [p] = await q<{ id: string }>(
      `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints, applicable_kinds)
       values (gen_random_uuid(),$1,$1,'kind','system','pod',null,true,'{}'::jsonb,null) returning id`,
      [kind]
    );
    await q(
      `insert into property_defs (id, slug, profile_id, value_type) values (gen_random_uuid(), 'artist', $1, 'string')`,
      [p!.id]
    );
  }
  recordKindLookup.properties = async () => [
    { slug: "artist", valueType: "string", isLifecycle: false },
  ];
  recordKindLookup.canWrite = async () => true;
  recordKindLookup.writableSpaces = async () => [WS];
  recordKindLookup.homeSpaces = async () => [];
}, 120_000);

const declareLink = () =>
  q(
    `insert into relation_defs (id, slug, display_name, workspace_id, user_id) values (gen_random_uuid(), $1, 'Songs', $2, $3)`,
    [LINK, WS, OWNER]
  );

/** Each connection's own run state, by kind (the stand-in store is keyed by kind alone). */
let states: Record<string, Record<string, Record<string, unknown>>> = {};

beforeEach(async () => {
  for (const t of [
    "entity_external_links",
    "entity_identity_signals",
    "relations",
    "entities",
    "proposals",
    "relation_defs",
  ]) {
    await h.client!.exec(`delete from "${t}"`);
  }
  await declareLink();
  states = {};
  h.state = {};
  h.toolWorkspace = WS;
  h.playlists = [];
  h.library = [];
  h.members = {};
  h.failMembers = null;
  h.calls = [];
  h.summaries = [];
  h.denyEdges = false;
  h.denyMarks = false;
  h.intake = {};
  h.findApproved.mockResolvedValue({ id: "approved-import" });
  h.proposalStatus.mockResolvedValue("approved");
  h.decision.mockImplementation(
    async (a: { subjectType?: string; action?: string }) =>
      a.subjectType === "relation" &&
      ((h.denyEdges && a.action === "create") ||
        (h.denyMarks && a.action === "update"))
        ? { verdict: "propose", source: "rule", ruleId: "r" }
        : { verdict: "auto", source: "rule", ruleId: "r" }
  );
  h.executeCapability.mockImplementation(
    async (req: { verbId: string; parameters: Record<string, unknown> }) => {
      const p = req.parameters;
      h.calls.push({ verb: req.verbId, params: p });
      const ran = (result: Record<string, unknown>) => ({
        kind: "run",
        skillId: "s",
        ackState: "applied",
        result,
      });
      if (req.verbId === "list_playlists") {
        return ran({ items: h.playlists, nextPageToken: null });
      }
      if (req.verbId === "list_tracks") {
        return ran({ items: h.library, nextPageToken: null });
      }
      if (req.verbId === "list_members") {
        const failure = h.failMembers?.(p) ?? null;
        if (failure) return { kind: "error", ...failure };
        const list = h.members[String(p.id)] ?? { items: [] };
        const offset = Number(p.offset ?? 0);
        const limit = Number(p.limit);
        return ran({
          items: list.items.slice(offset, offset + limit),
          total: list.total ?? list.items.length,
          nextPageToken: offset + limit < list.items.length ? "more" : null,
        });
      }
      throw new Error(`unexpected verb ${req.verbId}`);
    }
  );
});

// ── The service, and a run ──────────────────────────────────────────────────────

const song = (id: string, over: Record<string, unknown> = {}) => ({
  item: { id, name: `Song ${id}`, artist: "Ana", ...over },
});
const local = (id: string) => song(id, { local: true });

/** The service shows ONE playlist, `P1`, at this token, holding these songs. */
function serve(token: string, items: unknown[], total?: number) {
  h.playlists = [{ id: "P1", name: "Road", snapshot: token }];
  h.members["P1"] = { items, ...(total !== undefined ? { total } : {}) };
}

/** One steady run (rule: auto) of a connection; its state is kept for the next. */
async function run(
  conn: string = CONN_A,
  opts: { mapping?: ReturnType<typeof parentMapping>; provider?: string } = {}
) {
  h.sync = {
    enabled: true,
    kinds: {
      [MEMBER_KEY]: { mapping: memberMapping },
      [PARENT_KEY]: { mapping: opts.mapping ?? parentMapping() },
    },
  };
  h.connections = [{ id: conn, userId: OWNER }];
  const mine = (states[conn] ??= {});
  for (const key of [MEMBER_KEY, PARENT_KEY]) {
    mine[key] ??= { phase: "synced", cursor: "2026-09-10T00:00:00.000Z" };
  }
  h.state = mine;
  await runConnectionSync({ provider: opts.provider ?? PROVIDER });
  return {
    parent: h.state[PARENT_KEY] as {
      phase?: string;
      error?: string;
      members?: {
        error?: string | null;
        parents: Record<string, Record<string, unknown>>;
      };
    },
  };
}

const memberCalls = () => h.calls.filter((c) => c.verb === "list_members");
const parentId = async () =>
  (
    await q<{ id: string }>(`select id from entities where type = 'playlist'`)
  )[0]!.id;
const songs = () =>
  q<{ id: string; title: string }>(
    `select id, title from entities where type = 'track' and deleted_at is null order by title`
  );
const songId = async (title: string) =>
  (await songs()).find((s) => s.title === title)?.id;
const edges = () =>
  q<{ id: string; target_entity_id: string; metadata: unknown }>(
    `select id, target_entity_id, metadata from relations where type = $1`,
    [LINK]
  );
/** The members as a reader sees them: title@position, in order. */
async function listing(userId = OWNER) {
  const read = await readMembers({
    access: AccessContext.from({ userId }),
    userId,
    entityId: await parentId(),
    limit: 100,
    offset: 0,
  });
  return {
    ...read,
    rows: read.members.map((m) => `${m.title}@${m.position ?? "-"}`),
  };
}
const stampOf = async (title: string, conn = CONN_A) => {
  const id = await songId(title);
  const edge = (await edges()).find((e) => e.target_entity_id === id);
  return readStamp(edge?.metadata, conn);
};

// ── Landing: by link, by code, else created ────────────────────────────────────

describe("members land as any record does, and a known one is linked, never doubled", () => {
  it("a song known by its link and one known by its universal code are linked, not created", async () => {
    // The library holds T1 (this service, by link); another service brought
    // X1 under the code FR0000000009 (by code).
    h.library = [
      { id: "T1", name: "Song T1", artist: "Ana", isrc: "FR0000000001" },
    ];
    await run();
    h.library = [
      { id: "X1", name: "Song X", artist: "Ana", isrc: "FR0000000009" },
    ];
    await run(CONN_B, { provider: OTHER });
    h.library = [];
    const known = await songs();
    expect(known.map((s) => s.title)).toEqual(["Song T1", "Song X"]);
    serve("s1", [
      song("T1"),
      song("N9", { isrc: "FR0000000009", name: "Song X renamed" }),
    ]);
    await run();
    // T1 matched by its link; N9 matched by its code onto "Song X": neither created.
    expect(await songs()).toEqual(known);
    const linked = (await edges()).map((e) => e.target_entity_id).sort();
    expect(linked).toEqual(known.map((s) => s.id).sort());
  });

  it("a song nobody knows is created, in the member kind, once", async () => {
    serve("s1", [song("A"), song("B")]);
    await run();
    expect((await songs()).map((s) => s.title)).toEqual(["Song A", "Song B"]);
    expect(await edges()).toHaveLength(2);
  });

  it("a known song is not refreshed by the playlist", async () => {
    h.library = [{ id: "T1", name: "Library title", artist: "Ana" }];
    await run();
    serve("s1", [song("T1", { name: "Playlist title" })]);
    await run();
    expect((await songs()).map((s) => s.title)).toEqual(["Library title"]);
  });
});

// ── Order ─────────────────────────────────────────────────────────────────────

describe("the order and the repeats", () => {
  it("the same song at positions 3 and 17, on two pages, keeps both", async () => {
    const items = Array.from({ length: 20 }, (_, i) =>
      song(i === 3 || i === 17 ? "DUP" : `S${i}`)
    );
    serve("s1", items);
    await run();
    expect(await stampOf("Song DUP")).toMatchObject({
      at: [3, 17],
      made: true,
    });
    const read = await listing();
    expect(read.rows.filter((r) => r.startsWith("Song DUP"))).toEqual([
      "Song DUP@3",
      "Song DUP@17",
    ]);
    // 18 distinct songs, 20 places.
    expect(await edges()).toHaveLength(19);
    expect(read.total).toBe(20);
  });

  it("an item skipped by the mapping keeps its position, so the others stay true", async () => {
    serve("s1", [song("A"), local("L"), song("B")]);
    const { parent } = await run();
    expect((await listing()).rows).toEqual(["Song A@0", "Song B@2"]);
    // The skipped place was read all the same.
    expect(parent.members?.parents["P1"]?.count).toBe(3);
  });

  it("a page written twice changes nothing: no double position, no second edge", async () => {
    serve("s1", [song("A"), song("B")]);
    await run();
    const parent = await parentId();
    const [a] = await q<{ target_entity_id: string }>(
      `select target_entity_id from relations where type = $1 order by created_at limit 1`,
      [LINK]
    );
    const edgesBefore = await edges();
    const page = {
      parentId: parent,
      type: LINK,
      workspaceId: WS,
      owner: OWNER,
      connectionId: CONN_A,
      gen: 1,
      members: [{ entityId: a!.target_entity_id, positions: [0] }],
      may: { create: async () => true, stamp: async () => true },
      createEdge: async () => {
        throw new Error("no edge is created for a known one");
      },
    };
    const first = await writeMemberPage(page);
    const second = await writeMemberPage(page);
    expect(first.unchanged).toBe(1);
    expect(second).toEqual({ created: 0, stamped: 0, unchanged: 1, held: 0 });
    expect(await edges()).toEqual(edgesBefore);
  });

  it("a read stopped at page 2 resumes at its offset, and the positions stay one each", async () => {
    serve("s1", [song("A"), song("B"), song("C"), song("D"), song("E")]);
    let failures = 1;
    h.failMembers = (p) =>
      Number(p.offset) === PAGE && failures-- > 0
        ? { message: "slow down", errorClass: "rate_limited" }
        : null;
    const stopped = await run();
    expect(stopped.parent.phase).toBe("failed");
    const progress = stopped.parent.members!.parents["P1"] as {
      read: { offset: number; gen: number };
    };
    expect(progress.read.offset).toBe(PAGE);
    h.calls = [];
    await run();
    // It resumed at the stopped page, not at 0.
    expect(memberCalls().map((c) => c.params.offset)).toEqual([PAGE]);
    expect((await listing()).rows).toEqual([
      "Song A@0",
      "Song B@1",
      "Song C@2",
      "Song D@3",
      "Song E@4",
    ]);
  });
});

// ── Cost: an unchanged playlist ────────────────────────────────────────────────

describe("an unchanged playlist costs nothing", () => {
  it("the same change token twice: no member is read the second time", async () => {
    serve("s1", [song("A"), song("B")]);
    await run();
    h.calls = [];
    await run();
    await run();
    expect(memberCalls()).toHaveLength(0);
  });

  it("a playlist read before its places were counted is counted once from its links, with no read", async () => {
    serve("s1", [song("A"), song("B"), song("A")]);
    await run();
    const done = await run();
    delete done.parent.members!.parents["P1"]!.count;
    h.calls = [];
    const after = await run();
    expect(memberCalls()).toHaveLength(0);
    expect(after.parent.members!.parents["P1"]!.count).toBe(3);
  });

  it("without a change token every run reads the members again", async () => {
    serve("s1", [song("A")]);
    const mapping = parentMapping({ token: false });
    await run(CONN_A, { mapping });
    h.calls = [];
    await run(CONN_A, { mapping });
    expect(memberCalls().length).toBeGreaterThan(0);
  });
});

// ── Gone: the marks, and what proves them ──────────────────────────────────────

describe("a song that left the playlist is marked, never deleted, and only when proven", () => {
  const first = () => {
    serve("s1", [song("A"), song("B"), song("C")]);
  };

  it("is hidden from the list after the next listing shows the same token; nothing is deleted", async () => {
    first();
    await run();
    serve("s2", [song("A"), song("C")]);
    await run(); // read at s2: complete and counted, proof still to come
    expect((await listing()).rows).toContain("Song B@1");
    await run(); // the next listing shows s2 again
    expect((await listing()).rows).toEqual(["Song A@0", "Song C@1"]);
    // The song and its link are still there, marked.
    expect(await songId("Song B")).toBeTruthy();
    const b = await stampOf("Song B");
    expect(b).toMatchObject({ gone: true, made: true });
    expect(await edges()).toHaveLength(3);
  });

  it("a read stopped at page 2 and then resumed marks nothing", async () => {
    first();
    await run();
    serve("s2", [song("A"), song("C"), song("D"), song("E")]);
    let failures = 1;
    h.failMembers = (p) =>
      Number(p.offset) === PAGE && failures-- > 0
        ? { message: "slow down", errorClass: "rate_limited" }
        : null;
    await run(); // page 1 read, page 2 refused
    expect((await listing()).rows).toContain("Song B@1");
    await run(); // resumed and finished: the proof still waits
    expect((await listing()).rows).toContain("Song B@1");
    expect(await stampOf("Song B")).not.toHaveProperty("gone");
  });

  it("a failed read marks nothing, now or after", async () => {
    first();
    await run();
    serve("s2", [song("A"), song("C")]);
    h.failMembers = () => ({ message: "boom", errorClass: "provider" });
    await run();
    await run();
    expect((await listing()).rows).toContain("Song B@1");
    expect(await stampOf("Song B")).not.toHaveProperty("gone");
  });

  it("an empty answer with a total above zero marks nothing", async () => {
    first();
    await run();
    serve("s2", [], 5);
    await run();
    await run();
    expect((await listing()).rows).toHaveLength(3);
    expect(await stampOf("Song A")).not.toHaveProperty("gone");
  });

  it("an empty answer with a total of zero marks every song gone, at the next listing", async () => {
    first();
    await run();
    serve("s2", [], 0);
    await run();
    expect((await listing()).rows).toHaveLength(3);
    await run();
    expect((await listing()).members).toEqual([]);
    expect(await edges()).toHaveLength(3);
  });

  it("a change token that moves before the proof marks nothing", async () => {
    first();
    await run();
    await run(); // s1 is read and proven: nothing of it is pending
    serve("s2", [song("A"), song("C")]);
    await run(); // read at s2, proof pending
    serve("s3", [song("A"), song("C")]); // the playlist changed again
    await run(); // proof dropped; read at s3, its own proof pending
    expect((await listing()).rows).toContain("Song B@1");
    await run();
    expect((await listing()).rows).toEqual(["Song A@0", "Song C@1"]);
  });

  it("without a declared total nothing is ever marked", async () => {
    first();
    const mapping = parentMapping({ total: false });
    await run(CONN_A, { mapping });
    serve("s2", [song("A"), song("C")]);
    await run(CONN_A, { mapping });
    await run(CONN_A, { mapping });
    await run(CONN_A, { mapping });
    expect((await listing()).rows).toContain("Song B@1");
  });

  it("token A done, then B half read, then A again: the half read is finished, then A is read again from 0", async () => {
    serve("A", [song("X"), song("Y"), song("Z")]);
    await run();
    await run(); // the proof: A is done
    serve("B", [song("Z"), song("Y"), song("X"), song("W")]);
    let failures = 1;
    h.failMembers = (p) =>
      Number(p.offset) === PAGE && failures-- > 0
        ? { message: "slow down", errorClass: "rate_limited" }
        : null;
    await run(); // B: page 1 only (the old A is no longer "done")
    serve("A", [song("X"), song("Y"), song("Z")]);
    h.calls = [];
    await run(); // the started read is finished from its offset, tainted
    expect(memberCalls().map((c) => c.params.offset)).toEqual([PAGE]);
    h.calls = [];
    await run(); // a tainted read proved nothing: A is read again, from 0
    expect(memberCalls().map((c) => c.params.offset)).toEqual([0]);
    expect((await listing()).rows).toEqual([
      "Song X@0",
      "Song Y@1",
      "Song Z@2",
    ]);
    await run();
    await run();
    expect((await listing()).rows).toEqual([
      "Song X@0",
      "Song Y@1",
      "Song Z@2",
    ]);
  });

  it("a read whose parent moves under it is finished, never restarted, and is read again afterwards", async () => {
    serve("s1", [song("A"), song("B"), song("C"), song("D"), song("E")]);
    let failures = 1;
    h.failMembers = (p) =>
      Number(p.offset) === PAGE && failures-- > 0
        ? { message: "slow down", errorClass: "rate_limited" }
        : null;
    await run();
    serve("s2", [song("A"), song("B"), song("C"), song("D"), song("E")]);
    h.calls = [];
    const finished = await run();
    expect(memberCalls().map((c) => c.params.offset)).toEqual([PAGE]);
    const progress = finished.parent.members!.parents["P1"] as Record<
      string,
      unknown
    >;
    expect(progress.read).toBeUndefined();
    expect(progress.verify).toBeUndefined();
    expect(progress.done).toBeUndefined();
    h.calls = [];
    await run();
    expect(memberCalls().map((c) => c.params.offset)).toEqual([0, PAGE]);
  });

  it("parents are taken in turn: the never read, then the one whose last turn is oldest", async () => {
    h.playlists = [
      { id: "P1", name: "One", snapshot: "a" },
      { id: "P2", name: "Two", snapshot: "b" },
    ];
    h.members = {
      P1: { items: [song("E")] },
      P2: { items: [song("A"), song("B"), song("C"), song("D")] },
    };
    let failures = 1;
    h.failMembers = (p) =>
      p.id === "P2" && Number(p.offset) === PAGE && failures-- > 0
        ? { message: "slow down", errorClass: "rate_limited" }
        : null;
    await run(); // P1 is finished, P2 stopped at its second page
    // P1, first in the listing, changes; P3 is new and listed last.
    h.playlists = [
      { id: "P1", name: "One", snapshot: "a2" },
      { id: "P2", name: "Two", snapshot: "b" },
      { id: "P3", name: "Three", snapshot: "c" },
    ];
    h.members.P3 = { items: [song("F")] };
    h.calls = [];
    await run();
    expect(
      memberCalls().map((c) => `${c.params.id}:${c.params.offset}`)
    ).toEqual(["P3:0", "P1:0", `P2:${PAGE}`]);
  });

  it("a song that comes back is shown again", async () => {
    first();
    await run();
    serve("s2", [song("A"), song("C")]);
    await run();
    await run();
    expect((await listing()).rows).toEqual(["Song A@0", "Song C@1"]);
    serve("s3", [song("A"), song("B"), song("C")]);
    await run();
    expect((await listing()).rows).toEqual([
      "Song A@0",
      "Song B@1",
      "Song C@2",
    ]);
    expect(await stampOf("Song B")).not.toHaveProperty("gone");
  });
});

describe("links nobody here made, and links two connections share, survive", () => {
  it("a link a person made stays when the song leaves: the sync only takes its own stamp off", async () => {
    serve("s1", [song("A"), song("B")]);
    await run();
    // A person links a song that is not in the playlist, and one that is.
    const parent = await parentId();
    const b = (await songId("Song B"))!;
    await q(`delete from relations where target_entity_id = $1`, [b]);
    await q(
      `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type, metadata)
       values (gen_random_uuid(), $1, $2, $3, $4, $5, '{}'::jsonb)`,
      [OWNER, WS, parent, b, LINK]
    );
    serve("s2", [song("A"), song("B")]);
    await run(); // B's hand-made link is joined by a stamp that did not make it
    expect(await stampOf("Song B")).toMatchObject({ gen: 2 });
    expect(await stampOf("Song B")).not.toHaveProperty("made");
    serve("s3", [song("A")]);
    await run();
    await run();
    // B left the service, but the link a person made is still listed.
    expect((await listing()).rows).toContain("Song B@-");
    expect(await stampOf("Song B")).toBeUndefined();
  });

  it("a link ended in the pod stays ended: not listed, not stamped, not made again, and the rest go on", async () => {
    serve("s1", [song("A"), song("B")]);
    await run();
    const a = await songId("Song A");
    await q(
      `update relations set state = 'voided' where type = $1 and target_entity_id = $2`,
      [LINK, a]
    );
    const before = await stampOf("Song A");
    expect((await listing()).rows).toEqual(["Song B@1"]);

    serve("s2", [song("A"), song("B"), song("C")]);
    const { parent } = await run();
    expect(parent.members?.error ?? null).toBeNull();
    const read = await listing();
    expect(read.rows).toEqual(["Song B@1", "Song C@2"]);
    expect(read.total).toBe(2);
    expect(await stampOf("Song A")).toEqual(before);
    expect(
      await q(
        `select state from relations where type = $1 and target_entity_id = $2`,
        [LINK, a]
      )
    ).toEqual([{ state: "voided" }]);
  });

  it("a link two connections share is hidden only when both say gone, each with its own stamp", async () => {
    serve("s1", [song("A"), song("B")]);
    await run(CONN_A);
    await run(CONN_B);
    expect(
      await q(`select id from entities where type = 'playlist'`)
    ).toHaveLength(1);
    expect(await stampOf("Song B", CONN_A)).toMatchObject({ made: true });
    expect(await stampOf("Song B", CONN_B)).toBeDefined();
    expect(await stampOf("Song B", CONN_B)).not.toHaveProperty("made");
    serve("s2", [song("A")]);
    await run(CONN_A);
    await run(CONN_A);
    // A says B is gone; B's connection has not read it yet: still listed.
    expect(await stampOf("Song B", CONN_A)).toMatchObject({ gone: true });
    expect((await listing()).rows).toContain("Song B@1");
    await run(CONN_B);
    await run(CONN_B);
    expect((await listing()).rows).toEqual(["Song A@0"]);
    expect(await edges()).toHaveLength(2);
  });
});

// ── What the rule and the declaration allow ────────────────────────────────────

describe("rules and declarations", () => {
  it("a rule that does not let the connection create links writes none and keeps the offset", async () => {
    serve("s1", [song("A"), song("B")]);
    h.denyEdges = true;
    const held = await run();
    expect(await edges()).toHaveLength(0);
    expect(held.parent.members?.error).toMatch(/does not let it write/);
    expect(
      (held.parent.members!.parents["P1"] as { read?: { offset: number } }).read
        ?.offset
    ).toBe(0);
    h.denyEdges = false;
    await run();
    expect((await listing()).rows).toEqual(["Song A@0", "Song B@1"]);
  });

  it("a rule that does not let the connection change links marks nothing gone, and says so", async () => {
    serve("s1", [song("A"), song("B")]);
    await run();
    await run();
    serve("s2", [song("A"), song("C")]);
    h.denyMarks = true;
    const held = await run();
    expect(held.parent.members?.error).toMatch(/does not let it/);
    await run();
    expect((await stampOf("Song B"))?.gone).toBeUndefined();
    expect((await stampOf("Song A"))?.gen).toBe(1);
    h.denyMarks = false;
    await run();
    // The read is done; the proof waits for the next listing.
    h.denyMarks = true;
    const unmarked = await run();
    expect(unmarked.parent.members?.error).toMatch(/mark members as gone/);
    expect((await stampOf("Song B"))?.gone).toBeUndefined();
    h.denyMarks = false;
    await run();
    expect((await stampOf("Song B"))?.gone).toBe(true);
  });

  it("a link type that is not declared fails the member pass alone: the parents keep syncing", async () => {
    await q(`delete from relation_defs`);
    serve("s1", [song("A")]);
    const result = await run();
    expect(result.parent.phase).toBe("synced");
    expect(
      await q(`select id from entities where type = 'playlist'`)
    ).toHaveLength(1);
    expect(result.parent.members?.error).toContain(`"${LINK}"`);
    expect(memberCalls()).toHaveLength(0);
    expect(await edges()).toHaveLength(0);
  });

  it("a link type that grants access is refused", async () => {
    const mapping = parentMapping();
    (mapping.read.items as { linkType: string }).linkType =
      "belongs_to_project";
    serve("s1", [song("A")]);
    const result = await run(CONN_A, { mapping });
    expect(result.parent.members?.error).toContain("cannot join members");
    expect(memberCalls()).toHaveLength(0);
  });

  it("one parent whose read fails never stops the others", async () => {
    h.playlists = [
      { id: "P1", name: "One", snapshot: "a" },
      { id: "P2", name: "Two", snapshot: "b" },
    ];
    h.members = {
      P1: { items: [song("A")] },
      P2: { items: [song("B")] },
    };
    h.failMembers = (p) =>
      p.id === "P1" ? { message: "gone", errorClass: "target_missing" } : null;
    const result = await run();
    expect(result.parent.phase).toBe("synced");
    expect((await songs()).map((s) => s.title)).toEqual(["Song B"]);
    expect(
      (result.parent.members!.parents["P1"] as { error?: string }).error
    ).toBeTruthy();
  });

  it("a rate limit stops the pass, keeps the offset, and waits as a rate-limited kind does", async () => {
    h.playlists = [
      { id: "P1", name: "One", snapshot: "a" },
      { id: "P2", name: "Two", snapshot: "b" },
    ];
    h.members = { P1: { items: [song("A")] }, P2: { items: [song("B")] } };
    h.failMembers = () => ({ message: "429", errorClass: "rate_limited" });
    const result = await run();
    expect(result.parent.phase).toBe("failed");
    // The second parent was never asked.
    expect(new Set(memberCalls().map((c) => c.params.id))).toEqual(
      new Set(["P1"])
    );
  });

  // It writes about 1,000 records: more than the usual 30 s on a busy runner.
  it("at most 1,000 members are read in one run; the rest wait", async () => {
    const items = Array.from({ length: 1_200 }, (_, i) => song(`S${i}`));
    serve("s1", items);
    const mapping = parentMapping();
    (mapping.read.items.read as { pageMax: number }).pageMax = 100;
    const result = await run(CONN_A, { mapping });
    const read = memberCalls().length * 100;
    expect(read).toBeLessThanOrEqual(1_000);
    expect(read).toBeGreaterThanOrEqual(900);
    expect((await songs()).length).toBeLessThan(1_200);
    const progress = result.parent.members!.parents["P1"] as {
      read?: { offset: number };
    };
    expect(progress.read?.offset).toBe(read);
  }, 120_000);
});

// ── Nothing gets stuck: a bad parent, a big one, a deleted one, a stopped run ──

/** The service's parents: id → its change token. */
const servePlaylists = (tokens: Record<string, string>) => {
  h.playlists = Object.entries(tokens).map(([id, snapshot]) => ({
    id,
    name: `List ${id}`,
    snapshot,
  }));
};
/** `n` places the mapping skips: they cost a read and no write. */
const places = (n: number) => Array.from({ length: n }, () => local("L"));
const bigPages = (pageMax: number) => {
  const mapping = parentMapping();
  (mapping.read.items.read as { pageMax: number }).pageMax = pageMax;
  return mapping;
};
const progressOf = (
  result: Awaited<ReturnType<typeof run>>,
  id: string
): Record<string, unknown> => result.parent.members!.parents[id]!;
const asked = () =>
  memberCalls().map((c) => `${c.params.id}:${c.params.offset}`);

describe("one parent never keeps the others out", () => {
  /** A write that throws for one title, as a real database refusal does. */
  const breakWritesOf = (title: string) =>
    h.client!.exec(`
      create or replace function refuse_boom() returns trigger as $$
      begin
        if new.title = '${title}' then raise exception 'boom'; end if;
        return new;
      end $$ language plpgsql;
      create or replace trigger boom before insert on entities
        for each row execute function refuse_boom();`);
  const mendWrites = () =>
    h.client!.exec(`drop trigger if exists boom on entities`);
  afterEach(async () => {
    await mendWrites();
  });

  it("a page whose write throws fails its parent alone: the kind syncs, the others are read, it is tried last and then lands", async () => {
    servePlaylists({ P1: "a", P2: "b" });
    h.members = {
      P1: { items: [song("A"), song("BOOM")] },
      P2: { items: [song("B")] },
    };
    await breakWritesOf("Song BOOM");
    const first = await run();
    expect(first.parent.phase).toBe("synced");
    expect((await songs()).map((s) => s.title)).toContain("Song B");
    expect(progressOf(first, "P1")).toMatchObject({
      failed: true,
      read: { offset: 0 },
    });
    expect(progressOf(first, "P1").error).toBeTruthy();

    // Listed first and waiting longest, it still goes after P2, which changed.
    servePlaylists({ P1: "a", P2: "b2" });
    h.calls = [];
    await run();
    expect(asked()).toEqual(["P2:0", "P1:0"]);

    await mendWrites();
    const mended = await run();
    expect(progressOf(mended, "P1").error).toBeNull();
    expect(progressOf(mended, "P1").failed).toBeUndefined();
    expect((await songs()).map((s) => s.title)).toContain("Song BOOM");
  });

  it("a failed parent goes last once, not for ever: one the run never reached is first the next time", async () => {
    servePlaylists({ P1: "a" });
    h.members = { P1: { items: [song("A")] } };
    h.failMembers = () => ({ message: "gone", errorClass: "target_missing" });
    await run();
    h.failMembers = null;
    // Four new parents of 300 places: 250 each is the whole run.
    servePlaylists({ P1: "a", P2: "b", P3: "c", P4: "d", P5: "e" });
    for (const id of ["P2", "P3", "P4", "P5"])
      h.members[id] = { items: places(300) };
    const mapping = bigPages(50);
    h.calls = [];
    await run(CONN_A, { mapping });
    expect(asked()).toHaveLength(20);
    expect(asked().some((c) => c.startsWith("P1:"))).toBe(false);
    h.calls = [];
    await run(CONN_A, { mapping });
    expect(asked()[0]).toBe("P1:0");
  });

  it("a very large parent reads 250 places, lets the never read in, and goes on from its offset", async () => {
    servePlaylists({ BIG: "a" });
    h.members = { BIG: { items: places(2_500) } };
    const mapping = bigPages(50);
    const alone = await run(CONN_A, { mapping });
    // Alone, it has the whole run.
    expect(progressOf(alone, "BIG").read).toMatchObject({ offset: 1_000 });

    servePlaylists({ BIG: "a", P2: "b", P3: "c", P4: "d" });
    for (const id of ["P2", "P3"]) h.members[id] = { items: places(10) };
    h.members.P4 = { items: places(400) };
    h.calls = [];
    const shared = await run(CONN_A, { mapping });
    const order = asked();
    // The new ones first; P4 stops at 250 while BIG waits, then BIG at 250.
    expect(order.slice(0, 8)).toEqual([
      "P2:0",
      "P3:0",
      ...[0, 50, 100, 150, 200].map((o) => `P4:${o}`),
      "BIG:1000",
    ]);
    expect(order.indexOf("P4:250")).toBe(order.indexOf("BIG:1200") + 1);
    for (const id of ["P2", "P3", "P4"])
      expect(progressOf(shared, id).read, id).toBeUndefined();
    // Every page once, none skipped.
    const big = order
      .filter((c) => c.startsWith("BIG:"))
      .map((c) => Number(c.slice(4)));
    expect(big).toEqual(big.map((_, i) => 1_000 + i * 50));

    // It ends, with every place counted.
    await run(CONN_A, { mapping });
    const ended = await run(CONN_A, { mapping });
    expect(progressOf(ended, "BIG")).toMatchObject({ count: 2_500 });
    expect(progressOf(ended, "BIG").read).toBeUndefined();
  });

  it("a source paused while its members are read stops there: no parent is blamed", async () => {
    serve("s1", [song("A"), song("B"), song("C"), song("D")]);
    vi.mocked(renewLease)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce("paused");
    const stopped = await run();
    expect(asked()).toEqual(["P1:0"]);
    expect(progressOf(stopped, "P1")).toMatchObject({
      error: null,
      read: { offset: PAGE },
    });
    expect(progressOf(stopped, "P1").failed).toBeUndefined();
  });

  it("the new generation is saved before its first page is asked", async () => {
    serve("s1", [song("A")]);
    await run();
    await run();
    serve("s2", [song("A")]);
    let savedAtFirstPage: unknown;
    h.failMembers = () => {
      const members = h.state[PARENT_KEY]!.members as {
        parents: Record<string, unknown>;
      };
      savedAtFirstPage ??= structuredClone(members.parents["P1"]);
      return null;
    };
    await run();
    expect(savedAtFirstPage).toMatchObject({
      gen: 2,
      read: { gen: 2, offset: 0 },
    });
  });
});

describe("what a person deleted", () => {
  it("a deleted parent is not read, and the others are", async () => {
    servePlaylists({ P1: "a", P2: "b" });
    h.members = { P1: { items: [song("A")] }, P2: { items: [song("B")] } };
    await run();
    await run();
    await q(`update entities set deleted_at = now() where title = 'List P1'`);
    servePlaylists({ P1: "a2", P2: "b2" });
    h.calls = [];
    const after = await run();
    expect(asked()).toEqual(["P2:0"]);
    expect(progressOf(after, "P1").left).toBe("deleted");
    // Not counted as missing either.
    expect(membersSummary(after.parent.members as never)).toMatchObject({
      parents: { done: 1, known: 1 },
      filling: false,
    });
  });

  it("a deleted song stays deleted when its playlist is read again: not restored, not made twice", async () => {
    serve("s1", [song("A"), song("B")]);
    await run();
    await run();
    await q(`update entities set deleted_at = now() where title = 'Song A'`);
    serve("s2", [song("A"), song("B"), song("C"), song("A")]);
    const again = await run();
    // Said, once however often it is listed.
    expect(again.parent).toMatchObject({
      counts: { skipped: 1, skippedBy: { removed_from_pod: 1 } },
    });
    const kept = await q<{ deleted: boolean }>(
      `select deleted_at is not null as deleted from entities where title = 'Song A'`
    );
    expect(kept).toEqual([{ deleted: true }]);
    expect((await listing()).rows).toEqual(["Song B@1", "Song C@2"]);
  });

  // Cut: a "changed since" listing is not the whole list, so only the rule
  // itself can say why the parent is not read.
  it.each([false, true])(
    "a parent half read that a rule now leaves out is no longer read, counted or waited for (a cut listing: %s)",
    async (more) => {
      servePlaylists({ P1: "a", P2: "b" });
      h.members = {
        P1: { items: [song("A"), song("B"), song("C"), song("D"), song("E")] },
        P2: { items: [song("F")] },
      };
      h.failMembers = (p) =>
        p.id === "P1" && Number(p.offset) === PAGE
          ? { message: "gone", errorClass: "target_missing" }
          : null;
      const half = await run();
      expect(progressOf(half, "P1").read).toMatchObject({ offset: PAGE });
      expect(membersSummary(half.parent.members as never)).toMatchObject({
        parents: { done: 1, known: 2 },
        filling: true,
      });

      h.failMembers = null;
      h.intake[PARENT_KEY] = {
        exclude: [
          {
            key: "not-p1",
            label: "Not this one",
            when: [{ path: "name", equals: "List P1" }],
          },
        ],
      };
      const mapping = parentMapping();
      if (more) {
        (mapping.read as Record<string, unknown>).steadyParams = {
          since: "{since}",
        };
      }
      h.calls = [];
      const after = await run(CONN_A, { mapping });
      expect(asked()).toEqual([]);
      expect(progressOf(after, "P1").left).toBe("skipped");
      expect(membersSummary(after.parent.members as never)).toMatchObject({
        parents: { done: 1, known: 1 },
        read: 1,
        filling: false,
        failed: 0,
      });

      // The rule is taken back: it goes on from where it stopped.
      h.intake = {};
      const back = await run();
      expect(asked()).toEqual([`P1:${PAGE}`]);
      expect(progressOf(back, "P1").left).toBeUndefined();
    }
  );

  it("a parent a whole listing no longer shows is not waited for", async () => {
    servePlaylists({ P1: "a", P2: "b" });
    h.members = { P1: { items: [song("A")] }, P2: { items: [song("B")] } };
    h.failMembers = (p) =>
      p.id === "P2" ? { message: "gone", errorClass: "target_missing" } : null;
    await run();
    servePlaylists({ P1: "a" });
    const after = await run();
    expect(progressOf(after, "P2").left).toBe("unlisted");
    expect(membersSummary(after.parent.members as never)).toMatchObject({
      parents: { done: 1, known: 1 },
      filling: false,
      failed: 0,
    });
  });
});

describe("every read of a source says it only reads", () => {
  it("the list and the members alike", async () => {
    h.executeCapability.mockClear();
    serve("s1", [song("A")]);
    await run();
    const calls = h.executeCapability.mock.calls.map(
      ([req]) => req as { verbId: string; requireReadOnly?: boolean }
    );
    expect(new Set(calls.map((c) => c.verbId))).toEqual(
      new Set(["list_playlists", "list_tracks", "list_members"])
    );
    expect(calls.every((c) => c.requireReadOnly === true)).toBe(true);
  });
});

describe("a pod-wide parent kind, filed for its home space", () => {
  const NONE = async () => [];
  let homes: string[] = [];
  beforeEach(() => {
    // The tool row is used in no space: the records land pod-wide.
    h.toolWorkspace = null;
    homes = [WS];
    recordKindLookup.homeSpaces = async () => homes;
  });
  afterEach(() => {
    recordKindLookup.homeSpaces = NONE;
  });
  const spaces = () =>
    q<{ workspace_id: string | null }>(
      `select distinct workspace_id from relations where type = $1`,
      [LINK]
    );

  it("the links live in the home space, where their type is declared", async () => {
    serve("s1", [song("A"), song("B")]);
    const done = await run();
    expect(done.parent.members?.error ?? null).toBeNull();
    const [parent] = await q<{ workspace_id: string | null }>(
      `select workspace_id from entities where type = 'playlist'`
    );
    expect(parent!.workspace_id).toBeNull();
    expect(await spaces()).toEqual([{ workspace_id: WS }]);
    expect((await listing()).rows).toEqual(["Song A@0", "Song B@1"]);
  });

  it("the space is kept: a kind that gains a second home writes no second set of links", async () => {
    serve("s1", [song("A"), song("B")]);
    await run();
    await run();
    homes = [WS, randomUUID()];
    serve("s2", [song("A"), song("B"), song("C")]);
    await run();
    await run();
    expect(await spaces()).toEqual([{ workspace_id: WS }]);
    expect(await edges()).toHaveLength(3);
    expect((await listing()).rows).toEqual([
      "Song A@0",
      "Song B@1",
      "Song C@2",
    ]);
  });

  it("with no single home, a type declared in one space joins nothing, and says so", async () => {
    homes = [];
    serve("s1", [song("A")]);
    const done = await run();
    expect(done.parent.phase).toBe("synced");
    expect(done.parent.members?.error).toMatch(/is not declared/);
    expect(await edges()).toHaveLength(0);
  });

  it("an owner who may no longer write in that space writes no link", async () => {
    const before = recordKindLookup.canWrite;
    recordKindLookup.canWrite = async (_user, space) => space !== WS;
    try {
      serve("s1", [song("A")]);
      const done = await run();
      expect(done.parent.members?.error).toMatch(/cannot write in the space/);
      expect(await edges()).toHaveLength(0);
    } finally {
      recordKindLookup.canWrite = before;
    }
  });
});

describe("keep syncing off", () => {
  it("the first import is one approval of the parents: no member is read, no link is written", async () => {
    serve("s1", [song("A")]);
    h.sync = {
      enabled: true,
      kinds: {
        [MEMBER_KEY]: { mapping: memberMapping },
        [PARENT_KEY]: { mapping: parentMapping() },
      },
    };
    h.connections = [{ id: CONN_A, userId: OWNER }];
    h.state = {};
    h.decision.mockResolvedValue({ verdict: "propose", source: "none" });
    h.findApproved.mockResolvedValue(null);
    await runConnectionSync({ provider: PROVIDER });
    expect(memberCalls()).toHaveLength(0);
    expect(await edges()).toHaveLength(0);
    // The approval's text says the members follow, with how many parents hold them.
    expect(h.summaries.join("\n")).toMatch(
      /the \w+ inside 1 \w+ are read once syncing runs on its own, and none are read if it stays off/
    );
  });

  it("a steady run under a rule that proposes reads no member and writes no link", async () => {
    serve("s1", [song("A")]);
    h.decision.mockResolvedValue({ verdict: "propose", source: "none" });
    await run();
    expect(memberCalls()).toHaveLength(0);
    expect(await edges()).toHaveLength(0);
  });
});

// ── The ordered read ───────────────────────────────────────────────────────────

describe("the ordered read", () => {
  it("lists a repeated song at each place, and a link nobody ordered after the ordered ones", async () => {
    serve("s1", [song("A"), song("B"), song("A")]);
    await run();
    const parent = await parentId();
    await q(
      `insert into entities (id, type, title, user_id, workspace_id, properties) values (gen_random_uuid(), 'track', 'By hand', $1, $2, '{}'::jsonb)`,
      [OWNER, WS]
    );
    const [hand] = await q<{ id: string }>(
      `select id from entities where title = 'By hand'`
    );
    await q(
      `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type, metadata)
       values (gen_random_uuid(), $1, $2, $3, $4, $5, '{}'::jsonb)`,
      [OWNER, WS, parent, hand!.id, LINK]
    );
    const read = await listing();
    expect(read.rows).toEqual([
      "Song A@0",
      "Song B@1",
      "Song A@2",
      "By hand@-",
    ]);
    expect(read.types).toEqual([LINK]);
    expect(read.total).toBe(4);
  });

  it("pages in order: the second page continues where the first stopped", async () => {
    serve(
      "s1",
      Array.from({ length: 7 }, (_, i) => song(`S${i}`))
    );
    await run();
    const parent = await parentId();
    const page = (offset: number) =>
      readMembers({
        access: AccessContext.from({ userId: OWNER }),
        userId: OWNER,
        entityId: parent,
        limit: 3,
        offset,
      }).then((r) => r.members.map((m) => m.position));
    expect(await page(0)).toEqual([0, 1, 2]);
    expect(await page(3)).toEqual([3, 4, 5]);
    expect(await page(6)).toEqual([6]);
  });

  it("a reader who may not read the edges sees none and counts none", async () => {
    serve("s1", [song("A")]);
    await run();
    const read = await listing(STRANGER);
    expect(read).toMatchObject({ types: [], members: [], total: 0 });
  });

  it("leaves out, and does not count, a song the reader may not read and a demo song", async () => {
    serve("s1", [song("A"), song("B"), song("C")]);
    await run();
    // Someone else's private song, under an edge the reader does read.
    await q(
      `update entities set user_id = $1, workspace_id = null where title = 'Song B'`,
      [STRANGER]
    );
    const demo = randomUUID();
    await q(
      `insert into projects (id, user_id, workspace_id, name, status, sample, settings, metadata)
       values ($1,$2,$3,'Demo','active',true,'{}'::jsonb,'{}'::jsonb)`,
      [demo, OWNER, WS]
    );
    await q(
      `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type)
       values (gen_random_uuid(), $1, $2, $3, $4, 'belongs_to_project')`,
      [OWNER, WS, await songId("Song C"), demo]
    );
    const read = await listing();
    expect(read.rows).toEqual(["Song A@0"]);
    expect(read.total).toBe(1);
  });

  it("names no link type for a record that holds no members", async () => {
    serve("s1", [song("A")]);
    await run();
    const a = (await songId("Song A"))!;
    const read = await readMembers({
      access: AccessContext.from({ userId: OWNER }),
      userId: OWNER,
      entityId: a,
      limit: 10,
      offset: 0,
    });
    expect(read).toEqual({
      types: [],
      members: [],
      total: 0,
      announced: null,
      filling: false,
      fieldDefs: {},
    });
  });
});

// ── A list made by hand: no sync ever stamped it ───────────────────────────────

describe("a list a person made by hand, read by the link type the page names", () => {
  const HAND = "has_track";
  const hereRead = async (
    parent: string,
    over: { type?: string; limit?: number; offset?: number } = {},
    userId = OWNER
  ) =>
    readMembers({
      access: AccessContext.from({ userId }),
      userId,
      entityId: parent,
      limit: over.limit ?? 100,
      offset: over.offset ?? 0,
      type: over.type,
    });
  const titles = (r: { members: Array<{ title: string }> }) =>
    r.members.map((m) => m.title);
  async function makeList(name = "By hand") {
    const id = randomUUID();
    await q(
      `insert into entities (id, type, title, user_id, workspace_id, properties) values ($1, 'playlist', $2, $3, $4, '{}'::jsonb)`,
      [id, name, OWNER, WS]
    );
    return id;
  }
  /** A song linked from the list under HAND, made at `at` (a minute of the hour). */
  async function link(
    parent: string,
    title: string,
    at: number,
    opts: { owner?: string; ws?: string | null; relationId?: string } = {}
  ) {
    const song = randomUUID();
    await q(
      `insert into entities (id, type, title, user_id, workspace_id, properties) values ($1, 'track', $2, $3, $4, '{}'::jsonb)`,
      [song, title, opts.owner ?? OWNER, opts.ws === undefined ? WS : opts.ws]
    );
    await q(
      `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type, metadata, created_at)
       values ($1, $2, $3, $4, $5, $6, '{}'::jsonb, timestamptz '2026-01-01 10:00:00+00' + ($7::text || ' minutes')::interval)`,
      [
        opts.relationId ?? randomUUID(),
        OWNER,
        WS,
        parent,
        song,
        HAND,
        String(at),
      ]
    );
    return song;
  }

  it("only hand-made links, in the order they were made, across two pages; two made at once keep their id order", async () => {
    const parent = await makeList();
    // Made in this order (by time); the two made at minute 3 tie and go by id.
    await link(parent, "Fifth", 5);
    await link(parent, "Tie-b", 3, {
      relationId: "00000000-0000-4000-8000-0000000000b2",
    });
    await link(parent, "First", 1);
    await link(parent, "Tie-a", 3, {
      relationId: "00000000-0000-4000-8000-0000000000a1",
    });
    await link(parent, "Second", 2);
    const first = await hereRead(parent, { type: HAND, limit: 3, offset: 0 });
    const second = await hereRead(parent, { type: HAND, limit: 3, offset: 3 });
    expect([...titles(first), ...titles(second)]).toEqual([
      "First",
      "Second",
      "Tie-a",
      "Tie-b",
      "Fifth",
    ]);
    expect([first.total, second.total]).toEqual([5, 5]);
    expect(first.members.every((m) => m.position === null)).toBe(true);
  });

  it("without the type the list is as it was: a hand-made list names no link type and has no members", async () => {
    const parent = await makeList();
    await link(parent, "Alone", 1);
    expect(await hereRead(parent)).toMatchObject({
      types: [],
      members: [],
      total: 0,
    });
  });

  it("stamped members come first in their places, the hand-made ones after, oldest first", async () => {
    serve("s1", [song("A"), song("B")]);
    await run();
    const parent = await parentId();
    await link(parent, "Hand late", 9);
    await link(parent, "Hand early", 2);
    const read = await hereRead(parent, { type: HAND });
    expect(read.members.map((m) => `${m.title}@${m.position ?? "-"}`)).toEqual([
      "Song A@0",
      "Song B@1",
      "Hand early@-",
      "Hand late@-",
    ]);
    expect(read.total).toBe(4);
    expect(read.types).toEqual([HAND, LINK].sort());
  });

  it("a song the reader may not read is neither shown nor counted", async () => {
    const parent = await makeList();
    await link(parent, "Mine", 1);
    await link(parent, "Private", 2, { owner: STRANGER, ws: null });
    await link(parent, "Also mine", 3);
    const read = await hereRead(parent, { type: HAND, limit: 2 });
    expect(titles(read)).toEqual(["Mine", "Also mine"]);
    expect(read.total).toBe(2);
  });

  it("a type nothing carries is no rows and no error, and answers the same as a list with only hidden links", async () => {
    const parent = await makeList();
    await link(parent, "Private", 1, { owner: STRANGER, ws: null });
    const unknown = await hereRead(parent, { type: "no_such_type" });
    const hiddenOnly = await hereRead(parent, { type: HAND });
    expect(unknown).toMatchObject({ members: [], total: 0 });
    expect(hiddenOnly).toMatchObject({ members: [], total: 0 });
  });
});

// ── How far the read is, on the record's page ──────────────────────────────────

describe("the ordered read says how far the source is", () => {
  const TOOL = randomUUID();
  /** The stand-in run state, as the real store holds it. */
  const store = async () => {
    await q(`delete from connection_sync_state`);
    await q(`delete from tools where id = $1`, [TOOL]);
    await q(
      `insert into tools (id, name, metadata) values ($1, $2, $3::jsonb)`,
      [TOOL, PROVIDER, JSON.stringify({ sync: h.sync })]
    );
    await q(
      `insert into connection_sync_state (tool_id, kind, connection_id, state) values ($1, $2, $3, $4::jsonb)`,
      [TOOL, PARENT_KEY, CONN_A, JSON.stringify(h.state[PARENT_KEY])]
    );
  };
  afterEach(async () => {
    await q(`delete from connection_sync_state`);
  });

  it("a parent never read names its link type and says it is still to come", async () => {
    serve("s1", [song("A")]);
    h.decision.mockResolvedValue({ verdict: "propose", source: "none" });
    await run();
    await q(
      `insert into entities (id, type, title, user_id, workspace_id, properties) values ($1, 'playlist', 'Road', $2, $3, '{}'::jsonb)`,
      [randomUUID(), OWNER, WS]
    );
    await q(
      `insert into entity_external_links (id, entity_id, provider, external_id, nango_connection_id) values (gen_random_uuid(), $1, $2, 'playlist:P1', $3)`,
      [await parentId(), PROVIDER, CONN_A]
    );
    await store();
    expect(await listing()).toMatchObject({
      types: [LINK],
      rows: [],
      total: 0,
      announced: null,
      filling: true,
    });
    // Someone who may not read the record learns nothing of it.
    expect(await listing(STRANGER)).toMatchObject({
      types: [],
      filling: false,
      announced: null,
    });
  });

  it("a read in progress says the service's total from its first page; a finished one is whole", async () => {
    serve("s1", [song("A"), song("B"), song("C"), song("D"), song("E")]);
    let failures = 1;
    h.failMembers = (p) =>
      Number(p.offset) === PAGE && failures-- > 0
        ? { message: "slow down", errorClass: "rate_limited" }
        : null;
    await run();
    await store();
    expect(await listing()).toMatchObject({
      total: 3,
      announced: 5,
      filling: true,
    });
    await run();
    await store();
    expect(await listing()).toMatchObject({
      total: 5,
      announced: 5,
      filling: false,
    });
  });

  it("a half-read parent a rule now leaves out is no longer filling: only what is here is said", async () => {
    serve("s1", [song("A"), song("B"), song("C"), song("D"), song("E")]);
    h.failMembers = (p) =>
      Number(p.offset) === PAGE
        ? { message: "gone", errorClass: "target_missing" }
        : null;
    await run();
    await store();
    expect(await listing()).toMatchObject({ filling: true, announced: 5 });
    h.intake[PARENT_KEY] = {
      exclude: [
        {
          key: "no-road",
          label: "Not this one",
          when: [{ path: "name", equals: "Road" }],
        },
      ],
    };
    await run();
    await store();
    expect(await listing()).toMatchObject({
      types: [LINK],
      total: 3,
      filling: false,
      announced: null,
    });
  });

  it("each row carries its kind's first own fields that hold a value, never a link", async () => {
    const [kind] = await q<{ id: string }>(
      `select id from profiles where slug = 'track'`
    );
    const defs = ["artist", "album", "durationSeconds", "genre", "sourceUrl"];
    for (const [i, slug] of defs.entries()) {
      const [known] = await q<{ id: string }>(
        `select id from property_defs where slug = $1 and profile_id = $2`,
        [slug, kind!.id]
      );
      const id = known?.id ?? randomUUID();
      if (!known) {
        await q(
          `insert into property_defs (id, slug, profile_id, value_type, ui_hints) values ($1, $2, $3, $4, $5::jsonb)`,
          [
            id,
            slug,
            kind!.id,
            slug === "durationSeconds" ? "number" : "string",
            JSON.stringify(slug === "sourceUrl" ? { inputType: "url" } : {}),
          ]
        );
      }
      await q(
        `insert into profile_properties (profile_id, property_def_id, required, display_order) values ($1, $2, false, $3)`,
        // The link is declared first: it is left out, not merely behind.
        [kind!.id, id, slug === "sourceUrl" ? -1 : i]
      );
    }
    serve("s1", [song("A"), song("B")]);
    await run();
    await q(
      `update entities set properties = properties || '{"durationSeconds": 215, "genre": "Folk", "sourceUrl": "https://x.test/a"}'::jsonb where title = 'Song A'`
    );
    const read = await listing();
    // No album on A: the next field that holds a value takes its place.
    expect(read.members.map((m) => m.fields)).toEqual([
      [
        { slug: "artist", value: "Ana" },
        { slug: "durationSeconds", value: 215 },
        { slug: "genre", value: "Folk" },
      ],
      [{ slug: "artist", value: "Ana" }],
    ]);
    expect(read.fieldDefs.track!.map((d) => d.slug).sort()).toEqual([
      "artist",
      "durationSeconds",
      "genre",
    ]);
    await q(`delete from profile_properties where profile_id = $1`, [kind!.id]);
  });
});

it("the stamps live under one key of the edge's metadata", async () => {
  serve("s1", [song("A")]);
  await run();
  const [edge] = await edges();
  expect(Object.keys(edge!.metadata as object)).toEqual([MEMBERS_KEY]);
});
