/**
 * What is judged is what runs: a request is its row's target and type
 * together (`services/proposals/request-door.ts`), at the door that files it
 * and at the one that approves it.
 *
 * Real: the tables, the general filing door, the approve and reject doors, the
 * review ladder, the registry and its executors. Stood in for: the event log
 * (what it is given is read) and the presence proof.
 */
import {
  describe,
  it,
  expect,
  afterEach,
  beforeAll,
  beforeEach,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";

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
import { seesConversation } from "../../services/connectors/sees-conversation.js";
import { SAYS_ANOTHER_ACT } from "../../services/proposals/request-door.js";
import { auditLog } from "../../utils/audit-log.js";
import type { HubHono, HubVariables } from "../hub-protocol/rest/_shared.js";
import { registerProposalsRoutes } from "../hub-protocol/rest/proposals.js";
import { proposalsRouter } from "../proposals.js";
import { proposalExecRegistry } from "./execution-registry.js";

const [ADMIN, MEMBER, SPACE, POD_ADMIN_SPACE, KIND, RECORD] = Array.from(
  { length: 6 },
  () => randomUUID()
) as [string, string, string, string, string, string];

const q = async <T = Record<string, unknown>>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [ADMIN, MEMBER])
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@x.test`]
    );
  for (const [id, slug, owner] of [
    [SPACE, null, MEMBER],
    [POD_ADMIN_SPACE, "pod-admin", ADMIN],
  ])
    await q(
      `insert into workspaces (id, name, owner_id, system_slug, settings)
       values ($1, 'Space', $2, $3, '{}'::jsonb)`,
      [id, owner, slug]
    );
  for (const [space, user] of [
    [POD_ADMIN_SPACE, ADMIN],
    [SPACE, MEMBER],
    [SPACE, ADMIN],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
      [randomUUID(), space, user]
    );
  await q(
    `insert into profiles (id, slug, display_name, scope, profile_kind, entity_scope, is_active)
     values ($1, 'invoice', 'Invoice', 'system', 'kind', 'workspace', true)`,
    [KIND]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties)
     values ($1, $2, $3, $4, 'invoice', 'Invoice 12', '{}')`,
    [RECORD, MEMBER, SPACE, KIND]
  );
  // The member's conversation, and one the admin has alone.
  for (const [thread, person] of [
    [RECORD, MEMBER],
    [THEIRS, ADMIN],
  ])
    await q(
      `insert into channels (id, user_id, channel_type, status, external_source, external_id) values ($1, $2, 'external', 'active', 'proton', $3)`,
      [randomUUID(), person, thread]
    );
}, 120_000);
/** A conversation of the admin's. */
const THEIRS = randomUUID();

beforeEach(async () => {
  await h.client!.exec(`delete from proposals;`);
  vi.mocked(auditLog).mockClear();
});
afterEach(() => vi.restoreAllMocks());

const as = async (userId: string) =>
  proposalsRouter.createCaller({
    db: await h.init(),
    authenticated: true,
    userId,
    workspaceId: null,
  } as never);
const statusOf = async (id: string) =>
  (
    await q<{ v: string }>(`select status as v from proposals where id = $1`, [
      id,
    ])
  )[0]?.v;
/** What was handed to the worker that writes. */
const handedOver = () =>
  vi
    .mocked(auditLog)
    .mock.calls.map(([fact]) => fact)
    .filter((fact) => fact.phase === "validated")
    .map((fact) => `${fact.subjectType}/${fact.action}`);
const records = async () =>
  await q(`select title, deleted_at from entities where id = $1`, [RECORD]);

/** A request of the member's that already waits. */
async function waiting(
  targetType: string,
  proposalType: string,
  data: Record<string, unknown>
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into proposals (id, status, target_type, proposal_type, target_id, data, comments, revision_history, workspace_id, created_by, subject_user_id, created_at, updated_at)
     values ($1, 'pending', $2, $3, $4, $5::jsonb, '[]', '[]', $6, $7, $7, now(), now())`,
    [
      id,
      targetType,
      proposalType,
      randomUUID(),
      JSON.stringify({ sourceId: MEMBER, ...data }),
      SPACE,
      MEMBER,
    ]
  );
  return id;
}
const envelope = (
  targetType: string,
  changeType: string,
  data: Record<string, unknown> = { id: RECORD }
) => ({ requestId: randomUUID(), targetType, changeType, data });

/** The general filing door, with a member's own key. */
async function file(
  targetType: string,
  proposalType: string,
  data: Record<string, unknown>,
  targetId: string = RECORD
) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    c.set("userId", MEMBER);
    await next();
  });
  registerProposalsRoutes(app);
  const res = await app.request("/proposals", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      targetType,
      proposalType,
      targetId,
      workspaceId: SPACE,
      data,
    }),
  });
  return { status: res.status, body: await res.json() };
}
const filed = async () => (await q(`select id from proposals`)).length;

describe.each([
  "aiProvider/update",
  "workspaceMember/add",
  "apiKey/create",
  "entity/purge",
])("a type that holds a target: %s", (type) => {
  it("is not filed on another target", async () => {
    const answer = await file("note", type, { id: RECORD });
    expect(answer.status, JSON.stringify(answer.body)).toBe(403);
    expect(await filed()).toBe(0);
  });

  it.each([
    ["its maker", MEMBER],
    ["a pod admin", ADMIN],
  ])("already waiting, it runs nothing on the yes of %s", async (_who, who) => {
    const ran = vi.spyOn(proposalExecRegistry.resolveExact(type)!, "execute");
    const before = await records();
    const id = await waiting("note", type, { id: RECORD });
    await expect((await as(who)).approve({ proposalId: id })).rejects.toThrow(
      SAYS_ANOTHER_ACT
    );
    expect(ran).not.toHaveBeenCalled();
    expect(handedOver()).toEqual([]);
    expect(await records()).toEqual(before);
    expect(await statusOf(id)).toBe("pending");
  });

  it("its person can still refuse it", async () => {
    const id = await waiting("note", type, { id: RECORD });
    await (await as(MEMBER)).reject({ proposalId: id });
    expect(await statusOf(id)).toBe("rejected");
  });
});

describe.each([
  ["entity", "delete"],
  ["view", "delete"],
  ["profile", "update"],
  ["projectMember", "create"],
  ["entity", "create"],
])("a payload that names %s/%s", (target, change) => {
  it("is not filed under another act", async () => {
    for (const [targetType, proposalType] of [
      ["note", "tidy"],
      ["note", change],
      [target === "view" ? "entity" : "view", "update"],
    ] as const) {
      const answer = await file(
        targetType,
        proposalType,
        envelope(target, change)
      );
      expect(answer.status, `${targetType}/${proposalType}`).toBe(403);
    }
    expect(await filed()).toBe(0);
  });

  it("already waiting, it hands nothing over and stays refusable", async () => {
    const before = await records();
    const id = await waiting("note", "tidy", envelope(target, change));
    for (const who of [MEMBER, ADMIN])
      await expect((await as(who)).approve({ proposalId: id })).rejects.toThrow(
        SAYS_ANOTHER_ACT
      );
    expect(handedOver()).toEqual([]);
    expect(await records()).toEqual(before);
    expect(await statusOf(id)).not.toBe("approved");
    await (await as(MEMBER)).reject({ proposalId: id });
    expect(await statusOf(id)).toBe("rejected");
  });
});

it("a payload with the row's target and no change is held to the row's type", async () => {
  const { changeType: _none, ...partial } = envelope("entity", "delete");
  const answer = await file("entity", "tidy.delete", partial);
  expect(answer.status).toBe(403);
  expect(await filed()).toBe(0);
});

it("a type found by itself runs on its own target only", async () => {
  const ran = vi.spyOn(
    proposalExecRegistry.resolveExact("capability.enable")!,
    "execute"
  );
  const answer = await file("note", "capability.enable", { skillIds: [] });
  expect(answer.status).toBe(403);
  const id = await waiting("note", "capability.enable", { skillIds: [] });
  // From its page, which says which version it shows.
  await expect(
    (await as(ADMIN)).approve({ proposalId: id, expectedRevision: 0 })
  ).rejects.toThrow(SAYS_ANOTHER_ACT);
  expect(ran).not.toHaveBeenCalled();
});

const MESSAGE = { threadId: RECORD, body: "Hello", platform: "linkedin" };
const send = (data: Record<string, unknown>) =>
  file("messaging_conversation", "messaging.external.send", data);

describe("the general filing door", () => {
  it("files the message the AI service asks to send, and nothing else in it", async () => {
    for (const more of [
      { accountId: "another" },
      { channelId: RECORD },
      { delivery: { kind: "space" } },
      { threadId: randomUUID() },
      { body: " " },
      { sourceId: ADMIN },
    ])
      expect(
        (await send({ ...MESSAGE, ...more })).status,
        JSON.stringify(more)
      ).toBe(400);
    expect(await filed()).toBe(0);
    const answer = await send({ ...MESSAGE, tool: "send_message_external" });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(await filed()).toBe(1);
  });

  it.each([
    ["entity", "create", "POST /entities"],
    ["entity", "entities.update", "PATCH /entities/{entityId}"],
    ["entity", "purge", "POST /entities/{entityId}/purge-request"],
    ["view", "update", "PATCH /views/{viewId}"],
    ["skill", "create", "POST /skills"],
    ["tool", "create", "POST /tools"],
    ["knowledgeKey", "create", "POST /knowledge"],
    ["artifact", "create", "POST /artifacts"],
    ["vault", "grant", "POST /vault/secrets/{id}/grant"],
    ["capability", "capability.run", "POST /capabilities/execute"],
    ["mail", "provider.action", "POST /connectors/tool-execute"],
    ["automation", "create", "POST /automations/create"],
    ["command", "execute", "POST /commands/execute"],
    ["aiProvider", "update", "POST /ai-providers"],
    ["workspace", "update", "PATCH /workspaces/{workspaceId}"],
    ["project", "update", "PATCH /projects/{id}"],
    ["project", "archive", "its own page"],
    ["project", "delete", "DELETE /projects/{id}"],
    ["project", "instantiate_from_playbook", "its own page"],
    ["project", "spawn_from_session", "its own page"],
    ["skill", "delete", "DELETE /skills/{id}"],
    ["relation", "delete", "DELETE /relations/{relationId}"],
    ["agent", "held_writes", "its own page"],
    ["channel", "delete_external", "DELETE /messaging/channels/{channelId}"],
    ["pod_hygiene", "cleanup_pack", "its own page"],
    ["agentDuty", "create", "its own page"],
    ["a2ai", "join", "its own door"],
    ["governance", "governance.widen_lane", "its own page"],
    ["channel", "channel.mcp.add", "tell the person what is missing"],
  ])("sends %s/%s to its own door", async (target, type, door) => {
    const { status, body } = await file(target, type, { id: RECORD });
    expect(status).toBe(403);
    expect((body as { error: string }).error).toContain(door);
    expect(await filed()).toBe(0);
  });

  it("a conversation its person does not see reads as one that is not there", async () => {
    const answers = [];
    for (const threadId of [THEIRS, randomUUID()])
      answers.push(
        await file(
          "messaging_conversation",
          "messaging.external.send",
          { ...MESSAGE, threadId },
          threadId
        )
      );
    expect(answers[0]).toEqual({
      status: 404,
      body: expect.objectContaining({ error: "Conversation not found" }),
    });
    expect(answers[1]).toEqual(answers[0]);
    expect(await filed()).toBe(0);
  });

  it("a conversation brought in by hand is its person's too", async () => {
    // Its thread is kept as the inbox lists it, and never met by a sync.
    const bring = (person: string, thread: string) =>
      q(
        `insert into channels (id, user_id, channel_type, status, external_source, external_channel_id) values ($1, $2, 'external', 'active', 'linkedin', $3)`,
        [randomUUID(), person, thread]
      );
    const mine = randomUUID();
    await bring(MEMBER, mine);
    const ask = (threadId: string) =>
      file(
        "messaging_conversation",
        "messaging.external.send",
        { ...MESSAGE, threadId },
        threadId
      );
    expect((await ask(mine)).status).toBe(200);
    // Bringing in the admin's again does not make it the member's, nor take
    // it from the admin.
    await bring(MEMBER, THEIRS);
    expect((await ask(THEIRS)).status).toBe(404);
    expect(await seesConversation(ADMIN, THEIRS)).toBe(true);
    expect(await filed()).toBe(1);
    await q(`delete from channels where external_channel_id is not null`);
  });

  it.each([
    ["whoever asked does not see it", THEIRS, MEMBER, ADMIN],
    ["whoever approves does not see it", RECORD, MEMBER, ADMIN],
    ["the pod keeps none, and no account is theirs", "t-9", MEMBER, MEMBER],
  ])("nothing is sent when %s", async (_who, threadId, person, approver) => {
    const id = await waiting(
      "messaging_conversation",
      "messaging.external.send",
      { threadId, body: "Hello", platform: "proton" }
    );
    const [row] = await q<Record<string, unknown>>(
      `select data from proposals where id = $1`,
      [id]
    );
    // The executor itself: who may answer is asked before it, and says more.
    await expect(
      proposalExecRegistry.resolveExact("messaging.external.send")!.execute({
        proposal: {
          id,
          targetType: "messaging_conversation",
          targetId: threadId,
          proposalType: "messaging.external.send",
          workspaceId: SPACE,
          sessionId: null,
          agentUserId: null,
          createdBy: person,
          subjectUserId: person,
          data: row!.data,
        },
        payload: row!.data,
        userId: approver,
        input: { proposalId: id },
        ctx: {},
        deps: {
          reportProposalOutcome: () => undefined,
          emitProposalReviewed: () => undefined,
        },
      } as never)
    ).rejects.toThrow(/this conversation was not found/);
    expect(await q(`select id from channel_egress`)).toEqual([]);
    expect(await statusOf(id)).toBe("pending");
  });

  it("leaves what already waits as it is", async () => {
    const id = await waiting("entity", "update", { id: RECORD });
    await file("entity", "update", { id: RECORD });
    expect(await filed()).toBe(1);
    expect(await statusOf(id)).toBe("pending");
  });
});

describe("a request that already waits", () => {
  it("the worker gets the act its row names", async () => {
    const view = randomUUID();
    await q(
      `insert into views (id, user_id, workspace_id, type, name) values ($1, $2, $3, 'table', 'View')`,
      [view, MEMBER, SPACE]
    );
    const id = await waiting(
      "view",
      "update",
      envelope("view", "update", { id: view })
    );
    await q(`update proposals set target_id = $2 where id = $1`, [id, view]);
    // The event log is stood in for: what matters is what it was given.
    await (await as(MEMBER)).approve({ proposalId: id }).catch(() => undefined);
    expect(handedOver()).toEqual(["view/update"]);
  });
});
