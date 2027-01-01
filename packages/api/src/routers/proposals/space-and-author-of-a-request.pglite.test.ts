/**
 * A request that carries the space it writes in and names of people: at its
 * filing, and when it is revised. The space it NAMES is the one its approver
 * is asked about, and whose it is comes from its row.
 *
 * Real: the revise and approve doors, the review ladder, the executors and the
 * tables. Stood in for: the event log and the presence proof. Each kind is
 * filed by its own door: its row is written as that door writes it.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
        // PGlite is ONE connection: run a transaction body on the same handle
        // (atomicity is not under test).
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
      }
      return state.db;
    },
    // The gate's reads inside @synap/database import `db` from its client
    // module, not from the package entry: route that onto the same PGlite.
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        // The event store reads through the raw client, not through Drizzle.
        sql: {
          unsafe: async (text: string, params: unknown[] = []) =>
            (await state.client!.query(text, params)).rows,
        },
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: globalThis.crypto.randomUUID() }) }
  );
  const db = await h.init();
  return { ...actual, db, getDb: async () => db, eventRepository };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // A door owes its fact for real (`event_outbox`); the after-commit
  // delivery is not run.
  dispatchOwed: async () => 0,
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("@synap/storage", () => ({ storage: {} }));
vi.mock("../../utils/chat-realtime-broadcast.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitChatEvent: () => undefined,
}));
vi.mock("../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

vi.mock("../../services/presence/mode.js", async () =>
  (
    await import("../../services/presence/__tests__/mode-double.js")
  ).presenceModeDouble()
);
vi.mock("../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logRequested: vi.fn(async () => undefined),
}));
vi.mock("../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { mergeProposalRevision } from "../../services/proposals/proposals-service.js";
import { proposalsRouter } from "../proposals.js";

const ids = (n: number) => Array.from({ length: n }, () => randomUUID());
/** AGENT is ASKER's; APPROVER owns OURS and holds no seat in THEIRS. */
const [ASKER, AGENT, APPROVER, OTHER] = ids(4) as [
  string,
  string,
  string,
  string,
];
const [OURS, THEIRS] = ids(2) as [string, string];
const SECRET = randomUUID();

const q = async <T = Record<string, unknown>>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const [id, type, maker] of [
    [ASKER, "human", null],
    [APPROVER, "human", null],
    [OTHER, "human", null],
    [AGENT, "agent", ASKER],
  ])
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1, $2, $3, $4)`,
      [id, `${id}@x.test`, type, maker]
    );
  for (const [id, owner] of [
    [OURS, APPROVER],
    [THEIRS, OTHER],
  ])
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, 'Space', $2, '{}'::jsonb)`,
      [id, owner]
    );
  for (const [space, user, role] of [
    [OURS, APPROVER, "owner"],
    [OURS, ASKER, "editor"],
    [THEIRS, OTHER, "owner"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), space, user, role]
    );
  await q(
    `insert into secrets (id, user_id, name, type) values ($1, $2, 'Key', 'api_key')`,
    [SECRET, APPROVER]
  );
}, 120_000);

const TABLES = [
  "proposals",
  "knowledge_keys",
  "artifacts",
  "capabilities",
  "vault_grants",
  "tools",
  "skills",
  "roles",
  "property_defs",
];
beforeEach(async () => {
  await h.client!.exec(TABLES.map((t) => `delete from ${t};`).join(" "));
});

interface Kind {
  /** What its own door files, for `space`. */
  data: (space: string | null) => Record<string, unknown>;
  /** Somebody else's name, wherever its payload may carry one. */
  names?: Record<string, unknown>;
  /** A word its asker may change. */
  words?: Record<string, unknown>;
  /** What is written: where, and whose it is. */
  written: string;
  /** Whose it then is; null where the table keeps nobody. */
  whose: string | null;
  /** Kept for every space, whichever it was asked in. */
  everywhere?: true;
  /** What it is about, when that is a thing already there. */
  about?: string;
}
const KINDS: Record<string, Kind> = {
  "knowledgeKey/create": {
    data: (workspaceId) => ({ key: "notes:one", value: "Text", workspaceId }),
    names: { author: OTHER },
    words: { value: "Better text" },
    written: `select workspace_id as space, author as whose from knowledge_keys`,
    whose: ASKER,
  },
  "artifact/create": {
    data: (workspaceId) => ({
      kind: "cell",
      title: "Board",
      cellKey: "chart",
      workspaceId,
    }),
    names: { userId: OTHER },
    words: { title: "Better board" },
    written: `select workspace_id as space, user_id as whose from artifacts`,
    whose: ASKER,
  },
  "capability/create": {
    data: (workspaceId) => ({ name: "Mail", workspaceId }),
    names: { createdBy: OTHER },
    words: { description: "Better words" },
    written: `select workspace_id as space, created_by as whose from capabilities`,
    whose: ASKER,
  },
  "tool/create": {
    data: (workspaceId) => ({ name: "mail", kind: "api", workspaceId }),
    names: { createdBy: OTHER },
    words: { description: "Better words" },
    written: `select workspace_id as space, created_by as whose from tools`,
    whose: ASKER,
  },
  "skill/create": {
    data: (workspaceId) => ({
      name: "Greet",
      description: "Greets",
      kind: "instruction",
      code: "Say hello.",
      scope: "workspace",
      workspaceId,
    }),
    names: { userId: OTHER },
    words: { description: "Greets well" },
    written: `select workspace_id as space, user_id as whose from skills`,
    whose: ASKER,
  },
  "property_def/create": {
    data: (workspaceId) => ({ slug: "mood", valueType: "string", workspaceId }),
    words: { uiHints: { label: "Mood" } },
    written: `select workspace_id as space, null as whose from property_defs`,
    whose: null,
    everywhere: true,
  },
  "role/create": {
    data: (workspaceId) => ({ name: "Reader", permissions: {}, workspaceId }),
    names: { createdBy: OTHER },
    words: { description: "Better words" },
    written: `select workspace_id as space, created_by as whose from roles`,
    // A role is its approver's, as when they make it themselves.
    whose: APPROVER,
  },
  "vault/grant": {
    data: (workspaceId) => ({
      id: SECRET,
      secretId: SECRET,
      grantedTo: AGENT,
      scope: "once",
      workspaceId,
    }),
    names: { createdBy: OTHER },
    written: `select workspace_id as space, created_by as whose from vault_grants`,
    whose: APPROVER,
    about: SECRET,
  },
};

const written = (door: string) => q(KINDS[door]!.written);
const statusOf = async (id: string) =>
  (
    await q<{ v: string }>(`select status as v from proposals where id = $1`, [
      id,
    ])
  )[0]!.v;
const innerOf = async (id: string) =>
  (
    await q<{ v: Record<string, unknown> }>(
      `select data->'data' as v from proposals where id = $1`,
      [id]
    )
  )[0]!.v;

/** A request of the asker's agent, waiting in OURS, as its own door files it. */
async function filed(door: string, data: Record<string, unknown>) {
  const [targetType, proposalType] = door.split("/") as [string, string];
  const secret = KINDS[door]!.about === SECRET;
  const id = randomUUID();
  await q(
    `insert into proposals (id, status, target_type, proposal_type, target_id, data, comments, revision_history, workspace_id, created_by, agent_user_id, subject_user_id, created_at, updated_at)
     values ($1, 'pending', $2, $3, $4, $5::jsonb, '[]', '[]', $6, $7, $7, $8, now(), now())`,
    [
      id,
      targetType,
      proposalType,
      secret ? SECRET : randomUUID(),
      JSON.stringify({
        requestId: randomUUID(),
        targetType,
        changeType: proposalType,
        data,
        sourceId: AGENT,
      }),
      OURS,
      AGENT,
      // Access to a secret is asked of its owner, who alone answers.
      secret ? APPROVER : ASKER,
    ]
  );
  return id;
}

/** The asker's agent changes its own request. */
const revise = (id: string, fields: Record<string, unknown>) =>
  mergeProposalRevision({
    proposalId: id,
    actorId: ASKER,
    actingAgentUserId: AGENT,
    patch: { kind: "inner", fields },
  });
/** From the request's own page, which says which version it shows. */
const approve = async (id: string) => {
  const [row] = await q<{ n: number }>(
    `select jsonb_array_length(revision_history) as n from proposals where id = $1`,
    [id]
  );
  return proposalsRouter
    .createCaller({
      db: await h.init(),
      authenticated: true,
      userId: APPROVER,
      workspaceId: null,
    } as never)
    .approve({ proposalId: id, expectedRevision: row!.n });
};

async function expectRefused(door: string, id: string) {
  await expect(approve(id)).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(await written(door)).toEqual([]);
  expect(await statusOf(id)).not.toBe("approved");
}
async function expectApplied(door: string, id: string) {
  const { whose, everywhere } = KINDS[door]!;
  await approve(id);
  expect(await written(door)).toEqual([
    { space: everywhere ? null : OURS, whose },
  ]);
  expect(await statusOf(id)).toBe("approved");
}

describe.each(Object.entries(KINDS))("%s", (door, kind) => {
  it("filed for its own space: applied there, and whose it is", async () => {
    await expectApplied(door, await filed(door, kind.data(OURS)));
  });

  it("filed naming a space its approver holds no seat in: refused", async () => {
    await expectRefused(door, await filed(door, kind.data(THEIRS)));
  });

  if (kind.names)
    it("filed with somebody else's name: it is its own person's", async () => {
      await expectApplied(
        door,
        await filed(door, { ...kind.data(OURS), ...kind.names })
      );
    });

  if (kind.words) {
    it("revised to name another space: refused", async () => {
      const id = await filed(door, kind.data(OURS));
      await revise(id, { workspaceId: THEIRS });
      await expectRefused(door, id);
    });

    it("revised in its words, or with somebody else's name: as filed", async () => {
      const id = await filed(door, kind.data(OURS));
      await revise(id, { ...kind.words, ...kind.names });
      expect(await innerOf(id)).toMatchObject(kind.words!);
      await expectApplied(door, id);
    });
  }
});

describe("access to a secret is approved as it was asked", () => {
  const door = "vault/grant";
  it.each([
    ["another space", { workspaceId: THEIRS }],
    ["another agent", { grantedTo: OTHER }],
    ["another secret", { secretId: randomUUID() }],
    ["for longer", { scope: "permanent" }],
  ])("a revision to %s is refused", async (_what, fields) => {
    const id = await filed(door, KINDS[door]!.data(OURS));
    await expect(revise(id, fields)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(await innerOf(id)).toEqual(KINDS[door]!.data(OURS));
  });

  it("nor may one sent back whole leave out who it is for", async () => {
    const id = await filed(door, KINDS[door]!.data(OURS));
    const { grantedTo: _who, ...rest } = KINDS[door]!.data(OURS);
    const whole = (data: Record<string, unknown>) =>
      mergeProposalRevision({
        proposalId: id,
        actorId: ASKER,
        actingAgentUserId: AGENT,
        patch: { kind: "envelope", fields: { data } },
      });
    await expect(whole(rest)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await whole(KINDS[door]!.data(OURS));
    await expectApplied(door, id);
  });

  it("filed about one secret and naming another: nothing is given", async () => {
    const id = await filed(door, {
      ...KINDS[door]!.data(OURS),
      id: undefined,
      secretId: randomUUID(),
    });
    await expect(approve(id)).rejects.toThrow();
    expect(await written(door)).toEqual([]);
  });
});

it("a key asked for in a space stays in it when its payload names none", async () => {
  const door = "knowledgeKey/create";
  await expectApplied(door, await filed(door, KINDS[door]!.data(null)));
});

it("a revision keeps what the request is about", async () => {
  const door = "skill/create";
  const id = await filed(door, KINDS[door]!.data(OURS));
  await expect(revise(id, { id: randomUUID() })).rejects.toMatchObject({
    code: "BAD_REQUEST",
    message: expect.stringMatching(/what the request is about/),
  });
  const [row] = await q<{ target_id: string }>(
    `select target_id from proposals where id = $1`,
    [id]
  );
  await revise(id, { id: row!.target_id });
  expect(await innerOf(id)).toMatchObject({ id: row!.target_id });
});
