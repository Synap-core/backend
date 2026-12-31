/**
 * A declared record kind through THE runner (`connection-sync.ts`): a made-up
 * provider with no code registered, one tool row that declares
 * `record.playlist`, a paged list verb.
 *
 * SEAM: the capability door's recorded results -> the REAL handler built from
 * the row -> the REAL declared-mapping read and writer -> the REAL operation
 * builder / upsert loop. Faked edges are the same as `connection-sync.test.ts`
 * (state store, proposal filer, entity writer, event bus, connection rule) plus
 * the space's kind lookup. Held here: the first run is proposed for review, a
 * steady run writes through the connection's rule, a second run names the same
 * records the same way, a changed record updates and an unchanged one writes
 * nothing, and a space without the kind fails the sync kind and writes nothing.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  sync: { enabled: true, kinds: {} as Record<string, unknown> },
  state: {} as Record<string, Record<string, unknown>>,
  executeCapability: vi.fn(),
  submit: vi.fn(),
  decision: vi.fn(),
  upsert: vi.fn(),
  relCreate: vi.fn(),
  /** Every fact owed (`oweEvent`): progress signals and each sync write's. */
  owe: vi.fn(),
  /** What happened, in order: a write's transaction, its owe, the log, the dispatch. */
  steps: [] as string[],
  /** The handle each owe ran on, and each upsert / edge write. */
  oweTx: [] as unknown[],
  upsertTx: [] as unknown[],
  relTx: [] as unknown[],
  dispatched: [] as string[],
  /** Make the next owe of a write throw (the write's transaction then fails). */
  failOwe: null as null | string,
  send: vi.fn(),
  notify: vi.fn(),
  proposalStatus: vi.fn(),
  register: vi.fn(),
  entityRows: [] as unknown[],
  toolRows: [] as unknown[],
  /**
   * The private run state of each tool row's connections (`connection_sync_state`),
   * by tool id → kind → connection id. A tool id not listed reads `h.state`
   * (the runner's own state of `conn-1`, per kind).
   */
  /** Each connection's stored intake rules, by kind → connection id (its record's `intake`). */
  intake: {} as Record<string, Record<string, unknown>>,
  toolStates: {} as Record<
    string,
    Record<string, Record<string, Record<string, unknown>>>
  >,
  connections: [] as Array<{ id: string; userId: string }>,
  owned: new Set<string>(),
  findApproved: vi.fn(),
  lookup: vi.fn(),
  /** The log row of each owed write (`auditLog`). */
  log: vi.fn(),
  dbUpdate: vi.fn(),
  findRejected: vi.fn(),
  relationExists: vi.fn(),
  renewLease: vi.fn(),
  report: vi.fn(),
  /** A channel record's landing (a Gmail thread): its messages through the one writer. */
  landRecord: vi.fn(),
  bindRecord: vi.fn(),
  /** What a matched event already holds, as its refresh reads it. */
  /** The tool row's own space (null: a pod-wide row). */
  toolWorkspace: "ws-1" as string | null,
  /** What an entity update / link update set, in order. */
  updates: [] as Array<{ table: unknown; values: Record<string, unknown> }>,
  /** The record's external link, as the refresh reads it. */
  storedLink: null as null | Record<string, unknown>,
  storedUpdatedAt: undefined as Date | undefined,
  storedProps: null as null | Record<string, unknown>,
  storedTitle: undefined as string | undefined,
}));

// The channel + message writer has its own PGlite suite
// (land-channel-records.pglite.test.ts); here, what the runner hands it and
// what it does with the facts it owed.
vi.mock("./land-channel-records.js", () => ({
  landChannelRecord: (...a: unknown[]) => {
    h.steps.push(
      `record-thread:${(a[0] as { externalId: string }).externalId}`
    );
    return h.landRecord(...a);
  },
  bindChannelRecord: (...a: unknown[]) => h.bindRecord(...a),
}));

// The broker seam: the pod's report of a failed sync to its operator (the CP).
// The facts join has its own suite (sync-status-facts.test.ts).
vi.mock("./sync-status-facts.js", () => ({
  withConnectionFacts: async (rows: unknown[]) => rows,
}));
// Where each kind lands reads the kinds' declared scope (the profiles table).
vi.mock("./sync-lands-scope.js", () => ({
  withLandsScope: async (rows: unknown[]) => rows,
}));
vi.mock("../../connectors/index.js", () => ({
  resolveBroker: vi.fn(async () => ({
    ok: true,
    source: "control-plane",
    broker: { reportSyncFailure: h.report },
  })),
}));

vi.mock("../../utils/pending-capture-dedup.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../utils/pending-capture-dedup.js")
    >();
  return { ...actual, findRejectedConnectionSyncImport: h.findRejected };
});

vi.mock("../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: h.log,
}));

// Where a personal connection's records land privately reads the space's
// readers from the database; its own suite is the real-path pglite test.
// What the person may do with a matched record has its own suite
// (`utils/match-verdicts.pglite.test.ts`): here they may change it.
vi.mock("./role-verdict.js", () => ({
  roleVerdict: async () => "own",
}));

vi.mock("./private-landing.js", () => ({
  keepConnectionRecordsPrivate: vi.fn(async () => false),
  // Matching on records the owner alone reads: its own suite is the real-path test.
  privateMatchingFor: vi.fn(async () => null),
  readerOfOwner: vi.fn(async (c: { owner: string }) => c.owner),
}));
vi.mock("./sync-state-store.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./sync-state-store.js")>();
  // Each kind's run state of `conn-1`, as the store's records hold it.
  const ownStates = () =>
    Object.fromEntries(
      Object.entries(h.state).map(([kind, state]) => [
        kind,
        { "conn-1": state },
      ])
    );
  return {
    ...actual,
    resolveSyncTool: vi.fn(async () => ({
      id: "tool-1",
      createdBy: "creator",
      workspaceId: h.toolWorkspace,
      // The tool row carries the kinds' config only (never a run state).
      metadata: { sync: h.sync },
    })),
    renewLease: h.renewLease,
    resolveSyncConnections: vi.fn(async () => h.connections),
    readOwnedConnectionIds: vi.fn(async () => h.owned),
    findApprovedConnectionImport: h.findApproved,
    acquireLease: vi.fn(async (key: { kind: string; connectionId: string }) => {
      const held = h.state[key.kind]?.leaseUntil as string | null | undefined;
      if (held && Date.parse(held) > Date.now()) return null;
      h.state[key.kind] = {
        ...(h.state[key.kind] ?? {}),
        leaseUntil: new Date(Date.now() + 60_000).toISOString(),
      };
      const intake = h.intake[key.kind]?.[key.connectionId];
      return {
        state: { ...h.state[key.kind] },
        ...(intake !== undefined ? { intake } : {}),
      };
    }),
    readToolKindStates: vi.fn(async (toolId: string) => {
      const byKind = h.toolStates[toolId] ?? ownStates();
      return new Map(
        Object.entries(byKind).map(([kind, byConnection]) => [
          kind,
          new Map(Object.entries(byConnection)),
        ])
      );
    }),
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

vi.mock("../capabilities/execute-capability.js", () => ({
  executeCapability: h.executeCapability,
}));

vi.mock("../connector-import-bridge.js", () => ({
  submitSyncGraphToImport: h.submit,
}));

vi.mock("../../utils/entity-link-idempotency.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../utils/entity-link-idempotency.js")
  >()),
  // No record was removed here (declared-record-real-path has those).
  removedExternalIds: async () => new Set<string>(),
  makeExternalLinkIdempotency: () => ({
    namespace: "connection-sync",
    provider: "google",
    lookup: (provider: string, externalId: string) =>
      h.lookup(provider, externalId),
    register: h.register,
    relationExists: (s: string, t: string, type: string) =>
      h.relationExists(s, t, type),
  }),
}));

vi.mock(
  "../connection-health/notify-connector-unhealthy.js",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../connection-health/notify-connector-unhealthy.js")
      >();
    return { ...actual, notifyConnectorUnhealthy: h.notify };
  }
);

vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/events")>();
  return {
    ...actual,
    getBoss: () => ({ send: h.send }),
    // The progress SIGNAL is owed through the outbox (W-b); recorded here,
    // its delivery is the outbox's (owed-events.test.ts).
    oweEvent: async (tx: unknown, fact: Record<string, unknown>) => {
      if (h.failOwe && fact.action === h.failOwe) {
        throw new Error("outbox insert failed");
      }
      h.owe(fact);
      h.oweTx.push(tx);
      const id = `owed-${h.owe.mock.calls.length}`;
      h.steps.push(`owe:${fact.subjectType}.${fact.action}:${id}`);
      return {
        id,
        at: new Date("2026-09-12T08:00:00.000Z"),
        type: "",
        duplicate: false,
      };
    },
    dispatchOwed: async (owed: { id: string } | Array<{ id: string }>) => {
      for (const o of ([] as Array<{ id: string }>).concat(owed)) {
        h.dispatched.push(o.id);
        h.steps.push(`dispatch:${o.id}`);
      }
      return 0;
    },
  };
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    db: {
      query: {
        entities: { findMany: async () => h.entityRows },
        tools: { findMany: async () => h.toolRows },
      },
      // The progress signal is owed in its own transaction.
      transaction: async (fn: (tx: unknown) => unknown) => fn({}),
      // The event kind refreshes a matched event's times through db.update.
      update: (...args: unknown[]) => {
        h.dbUpdate(...args);
        return { set: () => ({ where: async () => undefined }) };
      },
    },
    // Each sync write runs in its own transaction: a fresh handle per
    // transaction, so a test can tell which write each owe ran with.
    getDb: async () => ({
      transaction: async (fn: (tx: unknown) => unknown) => {
        const tx = {
          id: `tx-${h.steps.filter((x) => x.startsWith("tx:")).length}`,
          // A matched event's refresh writes through the transaction.
          update: (...args: unknown[]) => {
            h.dbUpdate(...args);
            return {
              set: (values: Record<string, unknown>) => {
                h.updates.push({ table: args[0], values });
                return { where: async () => undefined };
              },
            };
          },
          // ...after reading what the record holds (`h.storedProps`: none
          // stored = no record) and its external link (`h.storedLink`).
          select: () => ({
            from: (table: unknown) => ({
              where: () => ({
                limit: async () =>
                  table === entityExternalLinks
                    ? h.storedLink
                      ? [h.storedLink]
                      : []
                    : h.storedProps
                      ? [
                          {
                            properties: h.storedProps,
                            title: h.storedTitle,
                            updatedAt: h.storedUpdatedAt,
                          },
                        ]
                      : [],
              }),
            }),
          }),
        };
        h.steps.push(`tx:${tx.id}`);
        const out = await fn(tx);
        h.steps.push(`commit:${tx.id}`);
        return out;
      },
    }),
    resolveIdentity: async () => ({ match: null }),
    resolveConnectionSyncDecision: h.decision,
    EntityUpsertService: class {
      constructor(private readonly tx: unknown) {}
      upsert = (input: unknown) => {
        h.upsertTx.push(this.tx);
        return h.upsert(input);
      };
    },
    RelationRepository: class {
      constructor(private readonly tx: unknown) {}
      create = (...args: unknown[]) => {
        h.relTx.push(this.tx);
        return h.relCreate(...args);
      };
    },
  };
});

import { entityExternalLinks } from "@synap/database";
import {
  enqueueConnectionSync,
  getConnectionSyncStatus,
  runConnectionSync,
} from "./connection-sync.js";
import {
  digestOf,
  parseDigests,
  recordKindLookup,
  serializeDigests,
} from "./declared-record-kinds.js";

const PROVIDER = "acme-music";
const KEY = "record.playlist";
const lookup = vi.fn();
const canWrite = vi.fn();
const writableSpaces = vi.fn();
const PROPS = [
  { slug: "description", valueType: "string" },
  { slug: "mood", valueType: "string" },
];
const SPACE_A = "11111111-1111-4111-8111-111111111111";
const SPACE_B = "22222222-2222-4222-8222-222222222222";

const MAPPING = {
  version: 1,
  shape: "record",
  form: "declared",
  read: {
    verb: "acme_list_playlists",
    collection: "items",
    pageMax: 50,
    params: { limit: "{pageSize}", page: "{pageToken}" },
  },
  record: {
    kind: "playlist",
    id: "id",
    title: "name",
    url: "links.web",
    properties: { description: "about", mood: "mood" },
  },
};

const PAGE_1 = {
  nextPageToken: "p2",
  items: [
    {
      id: "p1",
      name: "Morning",
      about: "Soft start",
      links: { web: "https://music.example/p1" },
    },
    { name: "No id" },
  ],
};
const PAGE_2 = { nextPageToken: null, items: [{ id: "p3", name: "Night" }] };

function run(result: unknown) {
  return { kind: "run", skillId: "s", result, ackState: "applied" };
}

function scriptPages() {
  h.executeCapability.mockImplementation(
    async ({ parameters }: { parameters: Record<string, unknown> }) =>
      run(parameters.page === "p2" ? PAGE_2 : PAGE_1)
  );
}

/** The text parameters of a drizzle `sql` value (what the merge writes). */
function sqlParams(value: unknown): string[] {
  const chunks = (value as { queryChunks?: unknown[] } | undefined)
    ?.queryChunks;
  // A value interpolated into `sql` is kept raw (a string) or as a `Param`.
  return (chunks ?? []).flatMap((c) =>
    typeof c === "string"
      ? [c]
      : c &&
          typeof c === "object" &&
          typeof (c as { value?: unknown }).value === "string"
        ? [(c as { value: string }).value]
        : []
  );
}

/** A page of ONE record: what the mocked stored row stands for. */
function one() {
  h.executeCapability.mockImplementation(async () =>
    run({ nextPageToken: null, items: [PAGE_1.items[0]] })
  );
}

type UpsertInput = {
  profileSlug: string;
  title: string;
  properties: Record<string, unknown>;
  externalId: string;
  workspaceId: string | null;
};
const upserts = () => h.upsert.mock.calls.map((c) => c[0] as UpsertInput);

beforeEach(() => {
  vi.clearAllMocks();
  h.steps = [];
  h.oweTx = [];
  h.upsertTx = [];
  h.relTx = [];
  h.dispatched = [];
  h.failOwe = null;
  h.log.mockImplementation(async (o: { id?: string }) => {
    h.steps.push(`record:${o.id ?? "unowed"}`);
    return null;
  });
  h.sync = { enabled: true, kinds: {} };
  h.state = {};
  h.submit.mockResolvedValue({ proposalId: "prop-1", deduplicated: false });
  h.upsert.mockImplementation(
    async (input: { source: string; externalId: string }) => ({
      entity: { id: `id:${input.source}:${input.externalId}` },
      action: "created",
    })
  );
  h.relCreate.mockResolvedValue({ id: "rel" });
  h.landRecord.mockImplementation(
    async (rec: {
      externalId: string;
      messages: Array<{ externalId: string; text: string | null }>;
    }) => {
      const stored = rec.messages.filter((m) => m.text !== null);
      return {
        channelId: `ch:${rec.externalId}`,
        bound: false,
        factIds: new Map(
          stored.map((m) => [m.externalId, `fact:${m.externalId}`])
        ),
        recorded: stored.length,
      };
    }
  );
  h.bindRecord.mockResolvedValue(true);
  h.entityRows = [];
  h.toolRows = [];
  h.toolStates = {};
  h.intake = {};
  h.connections = [{ id: "conn-1", userId: "u1" }];
  h.owned = new Set();
  h.lookup.mockResolvedValue(null);
  h.decision.mockResolvedValue({ verdict: "propose", source: "none" });
  h.findApproved.mockResolvedValue(null);
  h.findRejected.mockResolvedValue(null);
  h.relationExists.mockResolvedValue(false);
  h.send.mockResolvedValue(undefined);
  h.report.mockResolvedValue({ sent: true });
  h.renewLease.mockImplementation(async (key: { kind: string }) => {
    h.state[key.kind] = {
      ...(h.state[key.kind] ?? {}),
      leaseUntil: new Date(Date.now() + 60_000).toISOString(),
    };
    // The connection is live: the lease was renewed.
    return true;
  });
  h.storedProps = null;
  h.storedTitle = undefined;
  scriptPages();
  h.toolWorkspace = "ws-1";
  h.updates = [];
  h.storedLink = null;
  h.storedUpdatedAt = undefined;
  lookup.mockReset();
  lookup.mockResolvedValue(PROPS);
  canWrite.mockReset();
  canWrite.mockResolvedValue(true);
  writableSpaces.mockReset();
  writableSpaces.mockResolvedValue([]);
  recordKindLookup.properties = lookup;
  recordKindLookup.canWrite = canWrite;
  recordKindLookup.writableSpaces = writableSpaces;
  recordKindLookup.homeSpaces = vi.fn(async () => []);
});

describe("first run: proposed for review, as every source is", () => {
  beforeEach(() => {
    h.sync = { enabled: true, kinds: { [KEY]: { mapping: MAPPING } } };
  });

  it("files ONE proposal naming the declared kind and its mapped properties; nothing is written", async () => {
    const res = await runConnectionSync({ provider: PROVIDER });
    expect(res.skipped).toBeUndefined();
    expect(h.submit).toHaveBeenCalledTimes(1);
    const ops = h.submit.mock.calls[0]![0].operations as Array<{
      op: string;
      profileSlug?: string;
      title?: string;
      properties?: Record<string, unknown>;
      externalLinks?: Array<{ provider: string; externalId: string }>;
    }>;
    const creates = ops.filter((o) => o.op === "create_entity");
    expect(creates.map((o) => [o.profileSlug, o.title])).toEqual([
      ["playlist", "Morning"],
      ["playlist", "Night"],
    ]);
    expect(creates[0]!.properties).toEqual({ description: "Soft start" });
    expect(creates[0]!.externalLinks![0]).toMatchObject({
      provider: PROVIDER,
      externalId: "playlist:p1",
    });
    expect(h.submit.mock.calls[0]![0].workspaceId).toBe("ws-1");
    expect(h.upsert).not.toHaveBeenCalled();
    // The record with no id is counted, not written half.
    expect(h.state[KEY]).toMatchObject({ phase: "review_ready" });
    expect(res.connections?.[0]?.kinds[KEY]).toMatchObject({
      counts: { fetched: 3, skipped: 1, skippedBy: { incomplete: 1 } },
    });
  });
});

describe("steady run under an auto rule", () => {
  const CURSOR = "2026-09-10T00:00:00.000Z";
  beforeEach(() => {
    h.sync = { enabled: true, kinds: { [KEY]: { mapping: MAPPING } } };
    h.state[KEY] = { phase: "synced", cursor: CURSOR };
    h.decision.mockResolvedValue({
      verdict: "auto",
      source: "rule",
      ruleId: "r1",
    });
  });

  it("lands each record as the declared kind in the space the source is used in", async () => {
    await runConnectionSync({ provider: PROVIDER });
    expect(h.submit).not.toHaveBeenCalled();
    expect(upserts()).toEqual([
      expect.objectContaining({
        profileSlug: "playlist",
        title: "Morning",
        properties: { description: "Soft start" },
        externalId: "playlist:p1",
        workspaceId: "ws-1",
      }),
      expect.objectContaining({
        profileSlug: "playlist",
        title: "Night",
        externalId: "playlist:p3",
        workspaceId: "ws-1",
      }),
    ]);
  });

  it("a second run names the same records by the same identities: the upsert finds them, nothing is made twice", async () => {
    await runConnectionSync({ provider: PROVIDER });
    const first = upserts().map((u) => u.externalId);
    expect(first).toEqual(["playlist:p1", "playlist:p3"]);
    h.upsert.mockClear();
    h.owe.mockClear();
    h.dbUpdate.mockClear();
    one();
    h.state[KEY] = { phase: "synced", cursor: CURSOR };
    h.upsert.mockImplementation(
      async (input: { source: string; externalId: string }) => ({
        entity: { id: `id:${input.source}:${input.externalId}` },
        action: "updated",
        changed: false,
      })
    );
    h.storedProps = { description: "Soft start" };
    h.storedTitle = "Morning";
    h.storedUpdatedAt = new Date("2026-09-01T00:00:00.000Z");
    h.storedLink = {
      id: "link-1",
      syncHash: null,
      lastSyncedAt: new Date("2026-09-09T00:00:00.000Z"),
    };
    await runConnectionSync({ provider: PROVIDER });
    // The same record by the same identity as the first run named it.
    expect(upserts().map((u) => u.externalId)).toEqual([first[0]]);
    // Exact re-read: no refresh written, no fact owed.
    expect(h.dbUpdate).not.toHaveBeenCalled();
    expect(
      h.owe.mock.calls.filter(
        (c) => (c[0] as { subjectType?: string }).subjectType === "entity"
      )
    ).toHaveLength(0);
  });

  it("a changed record updates the record it already made", async () => {
    h.upsert.mockImplementation(
      async (input: { source: string; externalId: string }) => ({
        entity: { id: `existing:${input.externalId}` },
        action: "updated",
        changed: false,
      })
    );
    one();
    // The stored record holds yesterday's description, untouched since the
    // source last synced it.
    h.storedProps = { description: "Old words" };
    h.storedTitle = "Morning";
    h.storedUpdatedAt = new Date("2026-09-01T00:00:00.000Z");
    h.storedLink = {
      id: "link-1",
      syncHash: null,
      lastSyncedAt: new Date("2026-09-09T00:00:00.000Z"),
    };
    await runConnectionSync({ provider: PROVIDER });
    expect(h.dbUpdate).toHaveBeenCalled();
    expect(
      h.owe.mock.calls.some(
        (c) =>
          (c[0] as { action?: string; subjectId?: string }).action ===
            "update" &&
          (c[0] as { subjectId?: string }).subjectId === "existing:playlist:p1"
      )
    ).toBe(true);
  });
});

describe("the space decides", () => {
  beforeEach(() => {
    h.sync = { enabled: true, kinds: { [KEY]: { mapping: MAPPING } } };
    h.state[KEY] = { phase: "synced", cursor: "2026-09-10T00:00:00.000Z" };
    h.decision.mockResolvedValue({
      verdict: "auto",
      source: "rule",
      ruleId: "r1",
    });
  });

  it("a kind the space does not have fails the sync kind: nothing read, proposed or written", async () => {
    lookup.mockResolvedValue(null);
    const res = await runConnectionSync({ provider: PROVIDER });
    expect(res.connections?.[0]?.kinds[KEY]).toMatchObject({
      phase: "failed",
      failure: { errorClass: "kind_missing" },
    });
    expect(h.state[KEY]).toMatchObject({
      phase: "failed",
      failure: { errorClass: "kind_missing" },
    });
    expect(h.executeCapability).not.toHaveBeenCalled();
    expect(h.upsert).not.toHaveBeenCalled();
    expect(h.submit).not.toHaveBeenCalled();
  });

  it("a property the kind does not declare fails the sync kind", async () => {
    lookup.mockResolvedValue([PROPS[0]]);
    await runConnectionSync({ provider: PROVIDER });
    expect(h.state[KEY]).toMatchObject({
      phase: "failed",
      failure: { errorClass: "validation" },
    });
    expect(h.upsert).not.toHaveBeenCalled();
  });

  it("an invalid declaration fails the kind; no built-in runs in its place", async () => {
    h.sync = {
      enabled: true,
      kinds: {
        [KEY]: {
          mapping: {
            ...MAPPING,
            record: { ...MAPPING.record, title: "constructor.name" },
          },
        },
      },
    };
    await runConnectionSync({ provider: PROVIDER });
    expect(h.state[KEY]).toMatchObject({
      phase: "failed",
      failure: { errorClass: "validation" },
    });
    expect(h.executeCapability).not.toHaveBeenCalled();
    expect(h.upsert).not.toHaveBeenCalled();
  });

  it("an owner who cannot write in the space is refused on this run", async () => {
    canWrite.mockResolvedValue(false);
    const res = await runConnectionSync({ provider: PROVIDER });
    expect(res.connections?.[0]?.kinds[KEY]).toMatchObject({
      phase: "failed",
      failure: { errorClass: "permission" },
    });
    expect(h.executeCapability).not.toHaveBeenCalled();
    expect(h.upsert).not.toHaveBeenCalled();
  });
});

describe("a pod-wide tool row: the space is found per connection and kind", () => {
  const CURSOR = "2026-09-10T00:00:00.000Z";
  beforeEach(() => {
    h.toolWorkspace = null;
    h.sync = { enabled: true, kinds: { [KEY]: { mapping: MAPPING } } };
    h.decision.mockResolvedValue({
      verdict: "auto",
      source: "rule",
      ruleId: "r1",
    });
    writableSpaces.mockResolvedValue([SPACE_A, SPACE_B]);
    lookup.mockImplementation(async (_k: string, space: string | null) =>
      space === SPACE_B ? PROPS : null
    );
  });

  it("the kind is in ONE space: records, proposal, rule and state all use it", async () => {
    h.state[KEY] = { phase: "synced", cursor: CURSOR };
    await runConnectionSync({ provider: PROVIDER });
    expect(upserts().length).toBeGreaterThan(0);
    for (const u of upserts()) expect(u.workspaceId).toBe(SPACE_B);
    expect(h.decision).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: SPACE_B })
    );
    expect(h.state[KEY]).toMatchObject({ landedIn: SPACE_B });
  });

  it("a first run is proposed in that space", async () => {
    await runConnectionSync({ provider: PROVIDER });
    expect(h.submit.mock.calls[0]![0].workspaceId).toBe(SPACE_B);
  });

  it("two candidate spaces and no choice: fails with the reason, writes nothing", async () => {
    lookup.mockImplementation(async (_k: string, space: string | null) =>
      space ? PROPS : null
    );
    h.state[KEY] = { phase: "synced", cursor: CURSOR };
    const res = await runConnectionSync({ provider: PROVIDER });
    expect(res.connections?.[0]?.kinds[KEY]).toMatchObject({
      phase: "failed",
      error: expect.stringContaining("choose the space"),
      failure: { errorClass: "space_choice", remedy: "choose_space" },
    });
    expect(h.executeCapability).not.toHaveBeenCalled();
    expect(h.upsert).not.toHaveBeenCalled();
    expect(h.submit).not.toHaveBeenCalled();
  });

  it("the space the person chose settles it", async () => {
    lookup.mockImplementation(async (_k: string, space: string | null) =>
      space ? PROPS : null
    );
    h.intake[KEY] = { "conn-1": { exclude: [], space: SPACE_A } };
    h.state[KEY] = { phase: "synced", cursor: CURSOR };
    await runConnectionSync({ provider: PROVIDER });
    for (const u of upserts()) expect(u.workspaceId).toBe(SPACE_A);
  });
});

describe("a refresh never overwrites a person's edit", () => {
  const CURSOR = "2026-09-10T00:00:00.000Z";
  const LAST = new Date("2026-09-09T00:00:00.000Z");
  const wrote = (title: string, props: Record<string, string>) =>
    serializeDigests({
      t: digestOf(title),
      p: Object.fromEntries(
        Object.entries(props).map(([k, v]) => [k, digestOf(v)])
      ),
    });
  beforeEach(() => {
    h.sync = { enabled: true, kinds: { [KEY]: { mapping: MAPPING } } };
    h.state[KEY] = { phase: "synced", cursor: CURSOR };
    h.decision.mockResolvedValue({
      verdict: "auto",
      source: "rule",
      ruleId: "r1",
    });
    h.executeCapability.mockImplementation(async () =>
      run({
        nextPageToken: null,
        items: [
          {
            id: "p1",
            name: "Source title",
            about: "Source words",
            mood: "calm",
          },
        ],
      })
    );
    h.upsert.mockImplementation(async (input: { externalId: string }) => ({
      entity: { id: `existing:${input.externalId}` },
      action: "updated",
      changed: false,
    }));
  });

  it("an edited title and an edited property survive; an untouched property updates", async () => {
    h.storedTitle = "My title";
    h.storedProps = { description: "My words", mood: "old mood" };
    h.storedLink = {
      id: "link-1",
      syncHash: wrote("Source title", {
        description: "Old source words",
        mood: "old mood",
      }),
      lastSyncedAt: LAST,
    };
    await runConnectionSync({ provider: PROVIDER });
    const entityUpdate = h.updates.find(
      (u) => "updatedAt" in u.values && !("syncHash" in u.values)
    );
    expect(entityUpdate).toBeDefined();
    // The title is not in the write; the properties write holds only the mood.
    expect("title" in entityUpdate!.values).toBe(false);
    const props = sqlParams(entityUpdate!.values.properties).join(" ");
    expect(props).toContain("calm");
    expect(props).not.toContain("Source words");
    // The stamp now holds what the source believes, for next time.
    const link = h.updates.find((u) => "syncHash" in u.values)!;
    expect(parseDigests(link.values.syncHash as string)?.p.mood).toBe(
      digestOf("calm")
    );
  });

  it("everything edited by a person: nothing is written, no fact is owed", async () => {
    h.storedTitle = "My title";
    h.storedProps = { description: "My words", mood: "My mood" };
    h.storedLink = {
      id: "link-1",
      syncHash: wrote("Source title", { description: "a", mood: "b" }),
      lastSyncedAt: LAST,
    };
    await runConnectionSync({ provider: PROVIDER });
    expect(h.dbUpdate).not.toHaveBeenCalled();
  });

  it("an untouched record follows the source: title, then properties", async () => {
    h.storedTitle = "Old source title";
    h.storedProps = { description: "Old source words", mood: "old mood" };
    h.storedLink = {
      id: "link-1",
      syncHash: wrote("Old source title", {
        description: "Old source words",
        mood: "old mood",
      }),
      lastSyncedAt: LAST,
    };
    await runConnectionSync({ provider: PROVIDER });
    const entityUpdate = h.updates.find(
      (u) => "updatedAt" in u.values && !("syncHash" in u.values)
    )!;
    expect(entityUpdate.values.title).toBe("Source title");
  });

  it("a record the approved import made (no stamp) updates while nothing touched it since", async () => {
    h.storedTitle = "Old";
    h.storedProps = { description: "Old words" };
    h.storedUpdatedAt = new Date("2026-09-01T00:00:00.000Z");
    h.storedLink = { id: "link-1", syncHash: null, lastSyncedAt: LAST };
    await runConnectionSync({ provider: PROVIDER });
    expect(h.updates.some((u) => u.values.title === "Source title")).toBe(true);
  });

  it("the same record, edited after the last sync (no stamp): the edit stays", async () => {
    h.storedTitle = "Old";
    h.storedProps = { description: "Old words" };
    h.storedUpdatedAt = new Date("2026-09-09T12:00:00.000Z");
    h.storedLink = { id: "link-1", syncHash: null, lastSyncedAt: LAST };
    await runConnectionSync({ provider: PROVIDER });
    expect(h.updates.some((u) => "title" in u.values)).toBe(false);
  });
});

describe("the person sees a declared kind and its failure", () => {
  const ROW = (metadata: unknown) => ({
    id: "tool-1",
    name: PROVIDER,
    workspaceId: null,
    metadata,
  });

  it("the status lists the declared kind with its profile, where it landed and why it failed", async () => {
    h.toolRows = [
      ROW({ sync: { enabled: true, kinds: { [KEY]: { mapping: MAPPING } } } }),
    ];
    h.state[KEY] = {
      phase: "failed",
      error: 'The kind "playlist" does not exist',
      failure: { errorClass: "kind_missing" },
      landedIn: SPACE_B,
    };
    const rows = await getConnectionSyncStatus({ provider: PROVIDER });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      provider: PROVIDER,
      kind: KEY,
      profileSlugs: ["playlist"],
      phase: "failed",
      workspaceId: SPACE_B,
      failure: { errorClass: "kind_missing" },
    });
  });

  it("a row with no declaration lists nothing", async () => {
    h.toolRows = [ROW({ sync: { enabled: true, kinds: {} } })];
    expect(await getConnectionSyncStatus({ provider: PROVIDER })).toEqual([]);
  });
});

describe("a provider with neither code nor a declaration runs nothing", () => {
  it("is skipped, as before", async () => {
    h.sync = { enabled: true, kinds: {} };
    const res = await runConnectionSync({ provider: PROVIDER });
    expect(res).toEqual({ skipped: true, reason: "no_sync_kinds_registered" });
  });
});

describe("a live kind is never copied", () => {
  const LIVE = { ...MAPPING, mode: "live" };
  const OTHER_KEY = "record.album";
  const OTHER = {
    ...MAPPING,
    read: { ...MAPPING.read, verb: "acme_list_albums" },
    record: { ...MAPPING.record, kind: "album" },
  };

  it.each(["cron", "manual", "connect"] as const)(
    "a %s run reads nothing, takes no lease and files nothing for it, while a kept kind of the same source runs",
    async (reason) => {
      h.sync = {
        enabled: true,
        kinds: { [KEY]: { mapping: LIVE }, [OTHER_KEY]: { mapping: OTHER } },
      };
      const res = await runConnectionSync({ provider: PROVIDER, reason });
      expect(res.connections?.[0]?.kinds[KEY]).toEqual({
        skipped: true,
        reason: "live",
      });
      // No state of its own was ever written (no lease, no phase).
      expect(h.state[KEY]).toBeUndefined();
      // Only the kept kind's verb was called.
      const verbs = h.executeCapability.mock.calls.map(
        (c) => (c[0] as { verbId: string }).verbId
      );
      expect(verbs.length).toBeGreaterThan(0);
      expect(new Set(verbs)).toEqual(new Set(["acme_list_albums"]));
      expect(h.state[OTHER_KEY]).toBeDefined();
    }
  );

  it("an enqueue does not mark it as fetching", async () => {
    h.sync = { enabled: true, kinds: { [KEY]: { mapping: LIVE } } };
    await enqueueConnectionSync({
      provider: PROVIDER,
      connectionId: "conn-1",
      reason: "manual",
    });
    expect(h.state[KEY]).toBeUndefined();
  });

  it("the status says it is live", async () => {
    h.toolRows = [
      {
        id: "tool-1",
        name: PROVIDER,
        workspaceId: null,
        metadata: {
          sync: { enabled: true, kinds: { [KEY]: { mapping: LIVE } } },
        },
      },
    ];
    const rows = await getConnectionSyncStatus({ provider: PROVIDER });
    expect(rows.find((r) => r.kind === KEY)).toMatchObject({ mode: "live" });
  });

  it("an older reader of the declaration refuses `mode` (strict), so it copies nothing", async () => {
    const { syncKindMappingSchema } = await import("./sync-mapping.js");
    const { mode: _m, ...withoutMode } = LIVE;
    expect(syncKindMappingSchema.safeParse(LIVE).success).toBe(true);
    expect(syncKindMappingSchema.parse(withoutMode)).toMatchObject({
      mode: "keep",
    });
    expect(
      syncKindMappingSchema.safeParse({ ...LIVE, mode: "elsewhere" }).success
    ).toBe(false);
  });
});
