/**
 * A request is filed as the key that files it: who asked and which agent come
 * from the key at the general filing door, and what is applied for a person is
 * applied for the one its row names.
 *
 * Real: the tables, the filing door, the merge executor, the undo and the
 * right each asks. Stood in for: the merge itself (as whom it is made is
 * read) and the presence proof.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** As whom a merge, and its undo, were made. */
    mergedAs: [] as string[],
    unmergedAs: [] as string[],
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
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository,
    mergeEntities: async (_db: unknown, input: { userId: string }) => {
      h.mergedAs.push(input.userId);
      throw new Error("far enough");
    },
    unmergeEntities: async (_db: unknown, input: { userId: string }) => {
      h.unmergedAs.push(input.userId);
      throw new Error("far enough");
    },
  };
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
import type { HubHono, HubVariables } from "../hub-protocol/rest/_shared.js";
import { registerProposalsRoutes } from "../hub-protocol/rest/proposals.js";
import { proposalsRouter } from "../proposals.js";
import { proposalExecRegistry } from "./execution-registry.js";

const [
  MEMBER,
  OTHER,
  MINE,
  MINE_TOO,
  THEIRS,
  SPACE,
  KIND,
  A,
  B,
  SHARED,
  THEIR_AI,
  UNLINKED,
] = Array.from({ length: 12 }, () => randomUUID()) as [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
];

const q = async <T = Record<string, unknown>>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const [id, type, person, via, personal] of [
    [MEMBER, "human", null, null, false],
    [OTHER, "human", null, null, false],
    [MINE, "agent", MEMBER, "cli", false],
    [MINE_TOO, "agent", MEMBER, "cli", false],
    [THEIRS, "agent", OTHER, "cli", false],
    // The pod's own, installed by the other: it serves everybody.
    [SHARED, "agent", OTHER, "intelligence-service", false],
    [THEIR_AI, "agent", OTHER, "system", true],
    // One's own that no key links yet.
    [UNLINKED, "agent", MEMBER, "ui", false],
  ])
    await q(
      `insert into users (id, email, user_type, created_by_user_id, created_via, is_personal_agent) values ($1, $2, $3, $4, $5, $6)`,
      [id, `${id}@x.test`, type, person, via, personal]
    );
  // The key that lets each agent act for its person.
  for (const [agent, person] of [
    [MINE, MEMBER],
    [MINE_TOO, MEMBER],
    [THEIRS, OTHER],
  ])
    await q(
      `insert into api_keys (id, user_id, linked_user_id, key_name, key_prefix, key_hash, is_active)
       values ($1, $2, $3, 'k', 'p', $4, true)`,
      [randomUUID(), agent, person, randomUUID()]
    );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'Space', $2, '{}'::jsonb)`,
    [SPACE, OTHER]
  );
  for (const [user, role] of [
    [OTHER, "owner"],
    [MEMBER, "editor"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), SPACE, user, role]
    );
  await q(
    `insert into profiles (id, slug, display_name, scope, profile_kind, entity_scope, is_active)
     values ($1, 'invoice', 'Invoice', 'system', 'kind', 'workspace', true)`,
    [KIND]
  );
  for (const id of [A, B])
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties)
       values ($1, $2, $3, $4, 'invoice', 'Invoice', '{}')`,
      [id, OTHER, SPACE, KIND]
    );
  await q(
    `insert into channels (id, user_id, channel_type, status, external_source, external_id) values ($1, $2, 'external', 'active', 'linkedin', 'thread-1')`,
    [randomUUID(), MEMBER]
  );
}, 120_000);

beforeEach(async () => {
  h.mergedAs.length = 0;
  h.unmergedAs.length = 0;
  await h.client!.exec(`delete from proposals;`);
});

/** The filing door, called with one of the member's keys. */
async function file(
  key: { agent?: string; type?: string },
  body: { agentUserId?: string }
) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    c.set("userId", MEMBER);
    if (key.agent) c.set("agentUserId", key.agent);
    if (key.type) c.set("keyType", key.type);
    await next();
  });
  registerProposalsRoutes(app);
  const res = await app.request("/proposals", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      targetType: "messaging_conversation",
      targetId: "thread-1",
      proposalType: "messaging.external.send",
      data: { threadId: "thread-1", body: "Hello" },
      ...body,
    }),
  });
  return { status: res.status, body: (await res.json()) as { id?: string } };
}
const filedAs = async () =>
  (
    await q(
      `select agent_user_id as agent, created_by as author, subject_user_id as person, data ->> 'sourceId' as source from proposals`
    )
  )[0];

describe("who a request is filed by", () => {
  const SERVICE = { type: "is_internal" };
  it.each([
    ["a person, by themselves", {}, undefined, null],
    ["a person, naming an agent of theirs", {}, MINE, MINE],
    ["an agent's key", { agent: MINE }, undefined, MINE],
    ["an agent's key, naming itself", { agent: MINE }, MINE, MINE],
    ["the AI service, through their own agent", SERVICE, MINE, MINE],
    ["the AI service, through one no key links", SERVICE, UNLINKED, UNLINKED],
    // Theirs still (`person` below), never its creator's.
    ["the AI service, through the pod's shared agent", SERVICE, SHARED, SHARED],
  ])("%s", async (_who, key, agentUserId, agent) => {
    const answer = await file(key, { agentUserId });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(await filedAs()).toEqual({
      agent,
      author: agent ?? MEMBER,
      person: MEMBER,
      source: agent ?? MEMBER,
    });
  });

  it.each([
    ["a person, somebody else's agent", {}, { agentUserId: THEIRS }],
    [
      "an agent's key, another of its person's",
      { agent: MINE },
      { agentUserId: MINE_TOO },
    ],
    [
      "an agent's key, somebody else's",
      { agent: MINE },
      { agentUserId: THEIRS },
    ],
    ["a person, the pod's shared agent", {}, { agentUserId: SHARED }],
    [
      "the AI service, an agent another person connected",
      SERVICE,
      { agentUserId: THEIRS },
    ],
    [
      "the AI service, another person's own AI",
      SERVICE,
      { agentUserId: THEIR_AI },
    ],
  ])("is refused: %s", async (_who, key, body) => {
    expect((await file(key, body)).status).toBe(403);
    expect(await filedAs()).toBeUndefined();
  });
});

describe("a merge", () => {
  const PRIVATE = [randomUUID(), randomUUID()] as const;
  beforeAll(async () => {
    for (const id of PRIVATE)
      await q(
        `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties)
         values ($1, $2, null, $3, 'invoice', 'Invoice', '{}')`,
        [id, OTHER, KIND]
      );
  });

  /** A merge that waits, or one already applied. */
  async function merge(o: {
    pair?: readonly [string, string];
    person: string | null;
    source?: string;
    applied?: boolean;
  }): Promise<string> {
    const id = randomUUID();
    const [winnerId, loserId] = o.pair ?? [A, B];
    const snapshot = {
      title: "Invoice",
      preview: null,
      properties: {},
      documentId: null,
      systemData: {},
    };
    await q(
      `insert into proposals (id, status, target_type, proposal_type, target_id, data, comments, revision_history, workspace_id, created_by, subject_user_id, created_at, updated_at)
       values ($1, $2, 'entity', 'merge', $3, $4::jsonb, '[]', '[]', $5, $6, $7, now(), now())`,
      [
        id,
        o.applied ? "approved" : "pending",
        winnerId,
        JSON.stringify({
          winnerId,
          loserId,
          confidence: 1,
          method: "manual",
          ...(o.source !== undefined ? { sourceId: o.source } : {}),
          ...(o.applied
            ? {
                previousWinnerSnapshot: snapshot,
                previousLoserSnapshot: snapshot,
                materialized: {
                  merge: {
                    winnerId,
                    loserId,
                    movedSignalIds: [],
                    movedExternalLinkIds: [],
                    movedFacetIds: [],
                    rewiredRelations: [],
                    documentMoved: false,
                  },
                },
              }
            : {}),
        }),
        o.pair ? null : SPACE,
        MEMBER,
        o.person,
      ]
    );
    return id;
  }
  /** The executor itself, for whoever said yes. */
  async function applied(id: string, decidedBy: string) {
    const [row] = await q<Record<string, unknown>>(
      `select * from proposals where id = $1`,
      [id]
    );
    return proposalExecRegistry.resolveExact("entity/merge")!.execute({
      proposal: {
        id,
        targetType: "entity",
        proposalType: "merge",
        targetId: row!.target_id,
        workspaceId: row!.workspace_id,
        agentUserId: null,
        createdBy: row!.created_by,
        subjectUserId: row!.subject_user_id,
        sourceMessageId: null,
        data: row!.data,
      },
      payload: null,
      userId: decidedBy,
      input: { proposalId: id },
      ctx: { authenticated: true, userId: decidedBy },
      deps: { reportProposalOutcome: vi.fn(), emitProposalReviewed: vi.fn() },
    } as never);
  }
  const undo = async (id: string, userId: string) =>
    proposalsRouter
      .createCaller({
        db: await h.init(),
        authenticated: true,
        userId,
        workspaceId: null,
      } as never)
      .revert({ proposalId: id });

  it.each([
    ["another person in its payload", OTHER],
    ["an empty name there", ""],
    ["none there", undefined],
  ])("is made as its row's person, with %s", async (_what, source) => {
    const id = await merge({ person: MEMBER, source });
    await expect(applied(id, MEMBER)).rejects.toThrow();
    expect(h.mergedAs).toEqual([MEMBER]);
  });

  it("whose row names nobody is refused, with a sentence", async () => {
    const id = await merge({ person: null, source: OTHER });
    await expect(applied(id, OTHER)).rejects.toThrow(/whose records these are/);
    expect(h.mergedAs).toEqual([]);
  });

  it("in a space is any writer's of that space to approve", async () => {
    const id = await merge({ person: OTHER, source: OTHER });
    await expect(applied(id, MEMBER)).rejects.toThrow();
    expect(h.mergedAs).toEqual([OTHER]);
  });

  it("in a space is not a reader's", async () => {
    const seat = `update workspace_members set role = $1 where user_id = $2`;
    await q(seat, ["viewer", MEMBER]);
    try {
      const id = await merge({ person: OTHER, source: OTHER });
      await expect(applied(id, MEMBER)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(h.mergedAs).toEqual([]);
    } finally {
      await q(seat, ["editor", MEMBER]);
    }
  });

  it("of records in no space is their person's alone", async () => {
    const id = await merge({ pair: PRIVATE, person: OTHER, source: OTHER });
    await expect(applied(id, MEMBER)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(h.mergedAs).toEqual([]);
    await expect(applied(id, OTHER)).rejects.toThrow();
    expect(h.mergedAs).toEqual([OTHER]);
  });

  it("of one record that may be changed and one that may not is refused", async () => {
    const id = await merge({
      pair: [A, PRIVATE[1]],
      person: OTHER,
      source: OTHER,
    });
    await expect(applied(id, MEMBER)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(h.mergedAs).toEqual([]);
  });

  it.each([MEMBER, "", undefined])(
    "is undone as the records' owner, whatever its payload names (%s)",
    async (source) => {
      const id = await merge({ person: OTHER, source, applied: true });
      await expect(undo(id, OTHER)).rejects.toThrow();
      expect(h.unmergedAs).toEqual([OTHER]);
    }
  );

  it("of records in no space is undone by their person alone", async () => {
    const id = await merge({
      pair: PRIVATE,
      person: MEMBER,
      source: OTHER,
      applied: true,
    });
    await expect(undo(id, MEMBER)).rejects.toThrow();
    expect(h.unmergedAs).toEqual([]);
  });
});
