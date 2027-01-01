/**
 * An automation reads, and is started by, a conversation only when its OWN
 * person reads it and so does everybody who reads what it writes (founder
 * decision eff3f76e, 2026-12-26). Through the REAL trigger matcher and the REAL
 * `messages_query` step on PGlite, with the one channel floor. Rows hold:
 *   - a conversation starts, and is read by, only the automations of who reads it;
 *   - in a space with other people, or in no space, a conversation not everybody
 *     there reads is left out, asked by the record, by its id or across all;
 *   - nothing is left out where the person is alone, or once everybody in the
 *     space reads the conversation; a second person joining changes it by itself;
 *   - later steps read the answer without what was left out;
 *   - its person is told, once, and nobody else is told anything.
 *
 * Stubbed (seams with their own suites): the pg-boss transport, the fact that
 * has its person told (captured and put on the log; what its rule does with it:
 * `converted-notice-reactors.pglite.test.ts`, @synap/api), the process engine.
 * Cannot see: the executor handing the step its owner, or calling `tellLeftOut`
 * for a read.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  sent: [] as Array<{ queue: string; automationId: string }>,
  told: [] as Array<{
    subjectId: string;
    userId: string;
    workspaceId: string | null;
    data: { what: string; inSpace: boolean };
  }>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client, { schema }) };
});
vi.mock("@synap/events", () => ({
  getBoss: () => ({
    send: async (queue: string, payload: { automationId: string }) => {
      h.sent.push({ queue, automationId: payload.automationId });
      return "job-id";
    },
  }),
  oweEvent: async (_db: unknown, fact: (typeof h.told)[number]) => {
    h.told.push(fact);
    return { id: "fact" };
  },
  dispatchOwed: async () => {
    const { subjectId, userId, data } = h.told.at(-1)!;
    // No notice is stored, as for a person who muted it.
    await h.client!.query(
      `insert into events (id, timestamp, type, subject_type, subject_id, user_id, data)
       values (gen_random_uuid(), now(), 'automation.conversation_left_out.completed', 'automation', $1, $2, $3::jsonb)`,
      [subjectId, userId, JSON.stringify(data)]
    );
    return 1;
  },
}));
vi.mock("../../utils/process-sync.js", () => ({
  syncProcessOnEvent: async () => undefined,
}));

import { is, sql } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "@synap/database/testing/pglite-table-ddl";
import { registerObjectRoomFloor } from "@synap/database/channel-visibility";
import { handleAutomationTriggerMatch } from "../automation-trigger-matcher.js";
import {
  forLaterSteps,
  tellLeftOut,
} from "../../utils/left-out-conversations.js";
import { executeMessagesQueryStep } from "../steps/messages-query.js";

// The API registers who reads a record or a document. None exists in this
// suite, so nobody reads one.
registerObjectRoomFloor("entity", () => sql`false`);
registerObjectRoomFloor("document", () => sql`false`);

const q = <T>(text: string, params?: unknown[]) =>
  h.client!.query<T>(text, params);

const TEAM = randomUUID(); // OWNER, MATE and WATCHER
const ALONE = randomUUID(); // OWNER only
const OWNER = randomUUID(); // has the conversations
const OWNER_AI = randomUUID(); // OWNER's agent
const MATE = randomUUID(); // a colleague, an admin of TEAM
const MATE_AI = randomUUID(); // MATE's agent
const WATCHER = randomUUID(); // on the roster of the first conversation
const NOBODYS = randomUUID(); // an agent nobody owns
const PERSON = randomUUID(); // the first conversations are with them
const SHARED_WITH = randomUUID(); // the shared one is
const IN_TEAM = randomUUID(); // OWNER's, stamped TEAM, WATCHER on its roster
const IN_ALONE = randomUUID(); // OWNER's, stamped ALONE
const IN_NONE = randomUUID(); // OWNER's, in no space
const SHARED = randomUUID(); // OWNER's, stamped TEAM, all of TEAM on its roster
const TEXT = "the client's private words";

const EVERYONE: Array<[string, string]> = [
  ["the person's own", OWNER],
  ["their agent's", OWNER_AI],
  ["one of somebody on the roster", WATCHER],
  ["a colleague's", MATE],
  ["the colleague's agent's", MATE_AI],
  ["one nobody owns", NOBODYS],
];

/** Every fact that has an automation's person told. */
const told = h.told;

async function automationOf(createdBy: string, space: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status, success_count, failure_count, run_count, version, metadata, state)
     values ($1, $2, $3, 'On a message', 'event', '{"eventPattern":"message.received"}'::jsonb, '{"nodes":[],"edges":[]}'::jsonb, 'active', 0, 0, 0, 1, '{}'::jsonb, '{}'::jsonb)`,
    [id, space, createdBy]
  );
  return id;
}

const messageArrives = (channelId: string | undefined, space: string | null) =>
  handleAutomationTriggerMatch({
    data: {
      eventType: "external_message.received.completed",
      subjectId: PERSON,
      userId: OWNER,
      workspaceId: space,
      eventId: randomUUID(),
      data: {
        entityId: PERSON,
        channelId,
        provider: "linkedin",
        messageId: randomUUID(),
        content: TEXT,
      },
    } as never,
  });

const fired = (automationId: string) =>
  h.sent.filter(
    (s) => s.queue === "automation-execute" && s.automationId === automationId
  ).length;

const seat = (space: string, user: string) =>
  q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'admin')`,
    [randomUUID(), space, user]
  );

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable))
      await h.client!.exec(pgliteTableDdl(value as PgTable));
  }
  for (const u of [OWNER, MATE, WATCHER]) {
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [u, `${u}@x.test`]
    );
    await seat(TEAM, u);
  }
  await seat(ALONE, OWNER);
  for (const [agent, person] of [
    [OWNER_AI, OWNER],
    [MATE_AI, MATE],
    [NOBODYS, null],
  ])
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1, $2, 'agent', $3)`,
      [agent, `${agent}@x.test`, person]
    );
  for (const [id, name] of [
    [TEAM, "Team"],
    [ALONE, "Mine"],
  ])
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, $2, $3, '{}'::jsonb)`,
      [id, name, OWNER]
    );
  for (const [id, space, person, roster] of [
    [IN_TEAM, TEAM, PERSON, [WATCHER]],
    [IN_ALONE, ALONE, PERSON, []],
    [IN_NONE, null, PERSON, []],
    [SHARED, TEAM, SHARED_WITH, [MATE, WATCHER]],
  ] as const) {
    await q(
      `insert into channels (id, user_id, workspace_id, channel_type, status, context_object_type, context_object_id, external_source, external_id, metadata)
       values ($1, $2, $3, 'external', 'active', 'entity', $4, 'linkedin', $5, '{"accountId":"acc-1"}'::jsonb)`,
      [id, OWNER, space, person, `chat-${id}`]
    );
    for (const member of roster)
      await q(
        `insert into channel_members (id, channel_id, member_id, member_kind, role) values ($1, $2, $3, 'human', 'member')`,
        [randomUUID(), id, member]
      );
    await q(
      `insert into messages (id, channel_id, role, author_type, message_category, content, user_id, timestamp, hash, ephemeral)
       values ($1, $2, 'user', 'external', 'chat', $3, $4, now(), 'h', false)`,
      [randomUUID(), id, TEXT, OWNER]
    );
  }
}, 120_000);

beforeEach(async () => {
  h.sent.length = 0;
  told.length = 0;
  await h.client!.exec(
    "delete from automations; delete from automation_runs; delete from automation_claims; delete from events;"
  );
});

describe("a message starts an automation", () => {
  it.each(EVERYONE)(
    "in a space with other people, not one of anybody: %s",
    async (_, createdBy) => {
      const id = await automationOf(createdBy, TEAM);
      await messageArrives(IN_TEAM, TEAM);
      await messageArrives(IN_TEAM, TEAM);
      expect(fired(id)).toBe(0);
      // Told once, and only somebody who reads the conversation.
      const hears = { [OWNER]: OWNER, [OWNER_AI]: OWNER, [WATCHER]: WATCHER }[
        createdBy
      ];
      expect(told.map((t) => t.userId)).toEqual(hears ? [hears] : []);
      expect(JSON.stringify(told)).not.toContain(TEXT);
    }
  );

  it("where the person is alone: theirs, and nothing is said", async () => {
    const id = await automationOf(OWNER, ALONE);
    await messageArrives(IN_ALONE, ALONE);
    expect(fired(id)).toBe(1);
    expect(told).toEqual([]);
  });

  it("once everybody in the space reads the conversation: a colleague's too", async () => {
    const own = await automationOf(OWNER, TEAM);
    const mates = await automationOf(MATE, TEAM);
    await messageArrives(SHARED, TEAM);
    expect([fired(own), fired(mates)]).toEqual([1, 1]);
    expect(told).toEqual([]);
  });

  it("a message that names no conversation starts none", async () => {
    const id = await automationOf(OWNER, ALONE);
    await messageArrives(undefined, ALONE);
    expect(fired(id)).toBe(0);
    expect(told.map((t) => t.data.what)).toEqual(["unnamed"]);
  });
});

describe("a message in no space reaches the automations of each space", () => {
  // It goes to every space of its person (`noSpaceEventReachesEverySpace`),
  // and each automation is judged where IT runs: its own space.
  it("on a conversation everybody in that space reads, it starts there", async () => {
    const id = await automationOf(OWNER, TEAM);
    await messageArrives(SHARED, null);
    expect(fired(id)).toBe(1);
    expect(told).toEqual([]);
  });

  it("on the person's own, in a space with other people, it does not start, and the person is told", async () => {
    const id = await automationOf(OWNER, TEAM);
    await messageArrives(IN_NONE, null);
    expect(fired(id)).toBe(0);
    expect(told.map((t) => t.userId)).toEqual([OWNER]);
    expect(JSON.stringify(told)).not.toContain(TEXT);
  });

  it("on the person's own, where they are alone, it starts", async () => {
    const id = await automationOf(OWNER, ALONE);
    await messageArrives(IN_NONE, null);
    expect(fired(id)).toBe(1);
    expect(told).toEqual([]);
  });
});

describe("the messages_query step", () => {
  const read = (
    data: Record<string, unknown>,
    ownerId: string,
    space: string | null
  ) =>
    executeMessagesQueryStep(
      data,
      { trigger: { payload: {} }, steps: {} } as never,
      space as string,
      ownerId
    );
  const ways = (person: string, channel: string) => [
    { subjectEntityId: person },
    { subjectEntityId: person, scope: "all-channels" },
    { channelId: channel },
  ];

  it("leaves its person's conversation out of a space with other people, and says how many", async () => {
    for (const way of ways(PERSON, IN_TEAM)) {
      const out = await read(way, OWNER, TEAM);
      expect(out.count).toBe(0);
      expect(JSON.stringify(out)).not.toContain(TEXT);
      expect(out.leftOut).toMatchObject({
        note: expect.stringMatching(/left out: not shared with this space\.$/),
      });
    }
  });

  it.each([MATE, MATE_AI, NOBODYS])(
    "tells one who does not read it nothing, not even that there is one",
    async (ownerId) => {
      const out = await read({ subjectEntityId: PERSON }, ownerId, TEAM);
      expect(out).toEqual({ messages: [], channelId: null, count: 0 });
      await expect(read({ channelId: IN_TEAM }, ownerId, TEAM)).rejects.toThrow(
        /not visible/
      );
    }
  );

  it("reads all of them where the person is alone", async () => {
    for (const way of ways(PERSON, IN_ALONE)) {
      const out = await read(way, OWNER, ALONE);
      expect(JSON.stringify(out)).toContain(TEXT);
      expect(out.leftOut).toBeUndefined();
    }
  });

  it("reads what everybody in the space reads, for a colleague too", async () => {
    for (const ownerId of [OWNER, MATE])
      expect(
        await read({ subjectEntityId: SHARED_WITH }, ownerId, TEAM)
      ).toMatchObject({ count: 1, channelId: SHARED });
  });

  it("a run in no space leaves it out: others on the pod may read what it writes", async () => {
    const out = await read({ channelId: IN_NONE }, OWNER, null);
    expect(out.count).toBe(0);
    expect(out.leftOut).toMatchObject({
      note: "1 conversation left out: not shared with everybody on this pod.",
    });
  });

  it("a second person joining the space changes it, by itself", async () => {
    await seat(ALONE, MATE);
    try {
      const out = await read({ subjectEntityId: PERSON }, OWNER, ALONE);
      expect(out.count).toBe(0);
      expect(out.leftOut).toBeDefined();
    } finally {
      await q(
        `delete from workspace_members where workspace_id = $1 and user_id = $2`,
        [ALONE, MATE]
      );
    }
  });
});

describe("its person is told what a read left out", () => {
  it("and no later step reads it, from the step, a capability or a loop", async () => {
    const out = await executeMessagesQueryStep(
      { subjectEntityId: PERSON },
      { trigger: { payload: {} }, steps: {} } as never,
      TEAM,
      OWNER
    );
    expect(out.leftOut).toBeDefined();
    const { leftOut, ...rest } = out;
    expect(forLaterSteps(out)).toEqual(rest);
    expect(forLaterSteps({ result: { channels: [], leftOut } })).toEqual({
      result: { channels: [] },
    });
    // A loop hands on what each of its steps answered.
    expect(
      forLaterSteps({
        status: "completed",
        results: [{ iteration: 0, nodeId: "read", output: out }],
      })
    ).toEqual({
      status: "completed",
      results: [{ iteration: 0, nodeId: "read", output: rest }],
    });
    // Another step's own field of that name is its own.
    expect(forLaterSteps({ leftOut: ["a"] })).toEqual({ leftOut: ["a"] });
  });

  it("once, by a fact of their own that lies in no space", async () => {
    const id = await automationOf(OWNER_AI, TEAM);
    for (let i = 0; i < 2; i++)
      await tellLeftOut({
        automationId: id,
        ownerId: OWNER_AI,
        workspaceId: TEAM,
        what: "read",
      });
    // In the space, everybody there would read that the conversation exists.
    expect(told).toEqual([
      expect.objectContaining({
        subjectId: id,
        userId: OWNER,
        workspaceId: null,
        data: { what: "read", inSpace: true },
      }),
    ]);
  });
});
