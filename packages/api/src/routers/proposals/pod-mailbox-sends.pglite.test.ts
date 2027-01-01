/**
 * A message from the pod's own mailbox is sent, or approved, by a pod admin who
 * sees the conversation (`mailboxSendRefusal`): at the direct door, at the
 * executor of a request (by thread and by channel) and in the conversation's
 * own send box. Every other conversation follows its own rule.
 *
 * Real: the tables, the three doors, the send door, the approval and its
 * executor. Stood in for: the connector (what it is handed is read), the event
 * log, the notifications and the presence proof.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** What the connector was handed. */
    out: [] as Array<{ by: string | undefined; to: string; text: string }>,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
        // PGlite is ONE connection: run a transaction body on the same handle.
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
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
vi.mock("../../notifications/NotificationService.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  NotificationService: {
    fromProposal: async () => undefined,
    create: async () => globalThis.crypto.randomUUID(),
  },
}));
vi.mock("../../connectors/index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getMessagingConnector: async (provider?: string) => ({
    requiresAccount: () => provider !== "proton" && provider !== "discord",
    sendMessage: async (_account: string, to: string, text: string) => {
      h.out.push({ by: provider, to, text });
    },
  }),
}));

import {
  EXTERNAL_CHANNEL_HELD_MESSAGE,
  runAsApprovedRequest,
} from "@synap/database";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { openPersonChannel } from "../../services/connectors/inbound-recorder.js";
import { approvedRequestOf } from "../../services/proposals/approved-request.js";
import {
  MAILBOX_REGISTER_MESSAGE,
  NO_ADDRESS_MESSAGE,
  POD_MAILBOX_MESSAGE,
} from "../../services/connectors/sees-conversation.js";
import type { HubHono, HubVariables } from "../hub-protocol/rest/_shared.js";
import { registerChannelConversationsRoutes } from "../hub-protocol/rest/channel-conversations.js";
import { registerChannelsRoutes } from "../hub-protocol/rest/channels.js";
import { registerMessagingRoutes } from "../hub-protocol/rest/messaging.js";
import { BUILTIN_VERBS } from "../../services/capabilities/builtin-verbs.js";
import { resolveOrCreateChannel } from "../../utils/resolve-or-create-channel.js";
import { channelsRouter } from "../channels.js";
import { proposalsRouter } from "../proposals.js";
import { proposalExecRegistry } from "./execution-registry.js";

/** ADMIN and BLIND are pod admins; BLIND sees none of these conversations. */
const ADMIN = randomUUID();
const BLIND = randomUUID();
const MEMBER = randomUUID();
const POD = randomUUID();
/** A space both the admin and the member write in. */
const SPACE = randomUUID();
/** The channels, by what they are; each one's thread is its name. */
const CHANNEL = {
  memberMail: randomUUID(),
  adminMail: randomUUID(),
  noAddress: randomUUID(),
  room: randomUUID(),
  gmail: randomUUID(),
};
type Name = keyof typeof CHANNEL;
const ACCOUNT = "acc-gmail";

const q = async <T = Record<string, unknown>>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [ADMIN, BLIND, MEMBER])
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@x.test`]
    );
  await q(
    `insert into workspaces (id, name, owner_id, system_slug, settings)
     values ($1, 'Pod', $2, 'pod-admin', '{}'::jsonb)`,
    [POD, ADMIN]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'Space', $2, '{}'::jsonb)`,
    [SPACE, ADMIN]
  );
  for (const [space, user, role] of [
    [POD, ADMIN, "owner"],
    [POD, BLIND, "admin"],
    [SPACE, ADMIN, "owner"],
    [SPACE, MEMBER, "editor"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), space, user, role]
    );
  // The index the real table has: the doors that add a channel name it.
  await h.client!.exec(
    `create unique index channels_ext_uniq on channels (external_source, external_id) where external_id is not null`
  );
  for (const [name, source, owner] of [
    ["memberMail", "proton", MEMBER],
    ["adminMail", "proton", ADMIN],
    ["noAddress", "proton", ADMIN],
    ["room", "discord", MEMBER],
    ["gmail", "gmail", MEMBER],
  ] as const)
    await q(
      `insert into channels (id, user_id, channel_type, status, external_source, external_id, metadata)
       values ($1, $2, 'external', 'active', $3, $4, $5::jsonb)`,
      [
        CHANNEL[name],
        owner,
        source,
        name,
        JSON.stringify(
          source === "proton" && name !== "noAddress"
            ? { participantExternalId: "client@example.com" }
            : {}
        ),
      ]
    );
  // The admin has a seat in the member's mail conversation.
  await q(
    `insert into channel_members (id, channel_id, member_id, member_kind, role) values ($1, $2, $3, 'human', 'member')`,
    [randomUUID(), CHANNEL.memberMail, ADMIN]
  );
  await q(
    `insert into messaging_accounts (id, user_id, provider, external_id, status) values ($1, $2, 'gmail', $3, 'connected')`,
    [randomUUID(), MEMBER, ACCOUNT]
  );
}, 120_000);

beforeEach(async () => {
  h.out.length = 0;
  await h.client!.exec(`delete from proposals; delete from messages;`);
});

/** The Hub doors, with a person's own key. */
async function call(userId: string, path: string, body: unknown) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    c.set("userId", userId);
    await next();
  });
  registerMessagingRoutes(app);
  registerChannelConversationsRoutes(app);
  registerChannelsRoutes(app);
  const res = await app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as { error?: string } };
}
const direct = (who: string, name: Name) =>
  call(who, `/messaging/conversations/${name}/send`, {
    accountId: name === "gmail" ? ACCOUNT : "",
    body: "Hello",
  });
const box = (who: string, name: Name) =>
  call(who, `/channels/${CHANNEL[name]}/send`, { text: "Hello" });

/** A request that waits, asked by `asker`. */
async function waiting(asker: string, name: Name, by: "thread" | "channel") {
  const id = randomUUID();
  const targetType = by === "channel" ? "messaging" : "messaging_conversation";
  const targetId = by === "channel" ? CHANNEL[name] : name;
  const data = {
    body: "Hello",
    threadId: name,
    platform: "proton",
    // Whose request it is, as every door that files one writes it.
    sourceId: asker,
    ...(by === "channel" ? { channelId: CHANNEL[name] } : {}),
  };
  await q(
    `insert into proposals (id, status, target_type, proposal_type, target_id, data, comments, revision_history, created_by, subject_user_id, created_at, updated_at)
     values ($1, 'pending', $2, 'messaging.external.send', $3, $4::jsonb, '[]', '[]', $5, $5, now(), now())`,
    [id, targetType, targetId, JSON.stringify(data), asker]
  );
  return { id, targetType, targetId, data, asker };
}
/** The executor, in the request's own context, as the approval runs it. */
async function run(
  row: Awaited<ReturnType<typeof waiting>>,
  approver: string,
  more: Record<string, unknown> = {}
) {
  const data = { ...row.data, ...more };
  const proposal = {
    id: row.id,
    targetType: row.targetType,
    targetId: row.targetId,
    proposalType: "messaging.external.send",
    workspaceId: null,
    sessionId: null,
    agentUserId: null,
    createdBy: row.asker,
    subjectUserId: row.asker,
    data,
  };
  const executor = proposalExecRegistry.resolveExact(
    "messaging.external.send"
  )!;
  return runAsApprovedRequest(await approvedRequestOf(proposal, approver), () =>
    executor.execute({
      proposal,
      payload: data,
      userId: approver,
      input: { proposalId: row.id },
      ctx: {},
      deps: {
        reportProposalOutcome: () => undefined,
        emitProposalReviewed: () => undefined,
      },
    } as never)
  );
}
const stateOf = async (id: string) =>
  (
    await q(
      `select status, external_dispatched_at from proposals where id = $1`,
      [id]
    )
  )[0];
const WAITS = { status: "pending", external_dispatched_at: null };
const sent = (to: Name, by = "proton") => [{ by, to, text: "Hello" }];

describe("the direct door", () => {
  it("a member who sees the mail conversation is told who sends", async () => {
    expect(await direct(MEMBER, "memberMail")).toEqual({
      status: 403,
      body: { error: POD_MAILBOX_MESSAGE },
    });
    expect(h.out).toEqual([]);
  });

  it("a pod admin who sees it sends", async () => {
    expect((await direct(ADMIN, "memberMail")).status).toBe(200);
    expect(h.out).toEqual(sent("memberMail"));
  });

  it("a pod admin who does not see it finds no conversation", async () => {
    expect(await direct(BLIND, "memberMail")).toEqual({
      status: 404,
      body: { error: "Conversation not found" },
    });
    expect(h.out).toEqual([]);
  });

  it("a member answers in a Discord conversation they see", async () => {
    expect((await direct(MEMBER, "room")).status).toBe(200);
    expect(h.out).toEqual(sent("room", "discord"));
  });

  it("a person's own mail account sends", async () => {
    expect((await direct(MEMBER, "gmail")).status).toBe(200);
    expect(h.out).toEqual(sent("gmail", "gmail"));
  });
});

describe.each(["thread", "channel"] as const)(
  "the executor of a request, by %s",
  (by) => {
    it("a member's yes sends nothing, and the request goes on waiting", async () => {
      const row = await waiting(MEMBER, "memberMail", by);
      // What the request says of its service, or of an AI post, changes nothing.
      for (const more of [
        {},
        { platform: "discord" },
        {
          delivery: {
            postId: randomUUID(),
            workspaceId: POD,
            agentUserId: null,
          },
          allowedBy: ADMIN,
        },
      ])
        await expect(run(row, MEMBER, more)).rejects.toThrow(
          POD_MAILBOX_MESSAGE
        );
      expect(h.out).toEqual([]);
      expect(await stateOf(row.id)).toMatchObject(WAITS);
    });

    it("a pod admin who does not see it sends nothing", async () => {
      const row = await waiting(MEMBER, "memberMail", by);
      await expect(run(row, BLIND)).rejects.toThrow(
        /this conversation was not found/
      );
      expect(h.out).toEqual([]);
      expect(await stateOf(row.id)).toMatchObject(WAITS);
    });

    it("a pod admin's yes in their own conversation sends", async () => {
      const row = await waiting(ADMIN, "adminMail", by);
      await run(row, ADMIN);
      expect(h.out).toEqual(sent("adminMail"));
      expect(await stateOf(row.id)).toMatchObject({ status: "approved" });
    });

    it("a member's yes in a Discord conversation they see sends", async () => {
      const row = await waiting(MEMBER, "room", by);
      await run(row, MEMBER, { platform: "discord" });
      expect(h.out).toEqual(sent("room", "discord"));
    });
  }
);

it("a pod admin who sees the conversation approves what a member asked", async () => {
  await run(await waiting(MEMBER, "memberMail", "thread"), ADMIN);
  expect(h.out).toEqual(sent("memberMail"));
});

describe("through the approval itself, what a member asked", () => {
  const approve = async (userId: string, proposalId: string) =>
    proposalsRouter
      .createCaller({
        db: await h.init(),
        authenticated: true,
        userId,
        workspaceId: null,
      } as never)
      .approve({ proposalId });

  it("goes out once on a pod admin's yes", async () => {
    const row = await waiting(MEMBER, "memberMail", "thread");
    await approve(ADMIN, row.id);
    expect(h.out).toEqual(sent("memberMail"));
    expect(await stateOf(row.id)).toMatchObject({ status: "approved" });
    // A second yes, whatever it answers, sends nothing more.
    await approve(ADMIN, row.id).catch(() => undefined);
    expect(h.out).toEqual(sent("memberMail"));
  });

  it.each(["thread", "channel"] as const)(
    "by %s, waits on the member's own yes",
    async (by) => {
      const row = await waiting(MEMBER, "memberMail", by);
      await expect(approve(MEMBER, row.id)).rejects.toThrow(
        /a pod admin sends it/
      );
      expect(h.out).toEqual([]);
      expect(await stateOf(row.id)).toMatchObject(WAITS);
    }
  );

  it("by channel, only the conversation's own person sends in it", async () => {
    const row = await waiting(MEMBER, "memberMail", "channel");
    await expect(approve(ADMIN, row.id)).rejects.toThrow(
      /Only the person whose conversation this is/
    );
    expect(h.out).toEqual([]);
  });
});

describe("the conversation's own send box", () => {
  it("a member's message from the pod's mailbox is not filed", async () => {
    const answer = await box(MEMBER, "memberMail");
    expect(answer.status).toBe(403);
    expect(answer.body.error).toBe(POD_MAILBOX_MESSAGE);
    expect(await q(`select id from proposals`)).toEqual([]);
    expect(h.out).toEqual([]);
  });

  it("a pod admin who does not see it finds no conversation", async () => {
    expect((await box(BLIND, "memberMail")).status).toBe(404);
    expect(h.out).toEqual([]);
  });

  it("a pod admin sends from the pod's mailbox in their own", async () => {
    expect(await box(ADMIN, "adminMail")).toMatchObject({
      status: 200,
      body: { status: "sent" },
    });
    expect(h.out).toEqual(sent("adminMail"));
  });

  it("a member sends in a Discord conversation of theirs", async () => {
    expect(await box(MEMBER, "room")).toMatchObject({
      status: 200,
      body: { status: "sent" },
    });
    expect(h.out).toEqual(sent("room", "discord"));
  });
});

describe("a mail conversation that keeps no address", () => {
  it("the direct door and the send box say so, and file nothing", async () => {
    for (const ask of [direct, box]) {
      const answer = await ask(ADMIN, "noAddress");
      expect(answer.status).toBe(412);
      expect(answer.body.error).toBe(NO_ADDRESS_MESSAGE);
    }
    expect(await q(`select id from proposals`)).toEqual([]);
    expect(h.out).toEqual([]);
  });

  it.each(["thread", "channel"] as const)(
    "a request by %s waits, and goes out once there is one",
    async (by) => {
      const row = await waiting(ADMIN, "noAddress", by);
      await expect(run(row, ADMIN)).rejects.toThrow(NO_ADDRESS_MESSAGE);
      expect(h.out).toEqual([]);
      expect(await stateOf(row.id)).toMatchObject(WAITS);

      const keep = (address: string | null) =>
        q(`update channels set metadata = $2::jsonb where id = $1`, [
          CHANNEL.noAddress,
          JSON.stringify(address ? { participantExternalId: address } : {}),
        ]);
      await keep("client@example.com");
      try {
        await run(row, ADMIN);
        expect(h.out).toEqual(sent("noAddress"));
      } finally {
        await keep(null);
      }
    }
  );
});

describe("linking a conversation with an account", () => {
  const connect = (provider: string, externalThreadId: string) =>
    call(MEMBER, "/messaging/channels/connect", {
      accountId: ACCOUNT,
      provider,
      externalThreadId,
    });
  const kept = (thread: string) =>
    q(`select external_source from channels where external_id = $1`, [thread]);

  it("another service than the account's is refused, and nothing is kept", async () => {
    for (const provider of ["proton", "discord", "linkedin"])
      expect((await connect(provider, "t-other")).status).toBe(400);
    expect(await kept("t-other")).toEqual([]);
  });

  it("a name the pod does not know links on the account's own service", async () => {
    expect((await connect("mail_v9", "t-named")).status).toBe(200);
    expect(await kept("t-named")).toEqual([{ external_source: "gmail" }]);
  });

  it("the provider's own name for the service links", async () => {
    expect((await connect("GOOGLE", "t-google")).status).toBe(200);
    expect(await kept("t-google")).toEqual([{ external_source: "gmail" }]);
  });

  it("the account's own service links", async () => {
    expect((await connect("gmail", "t-own")).status).toBe(200);
    expect(await kept("t-own")).toEqual([{ external_source: "gmail" }]);
  });
});

describe("mail landed from outside", () => {
  const land = (who: string, provider: string, externalId: string) =>
    call(who, "/messaging/inbound", {
      provider,
      externalId,
      messageId: randomUUID(),
      text: "Hi",
      participantExternalId: "client@example.com",
    });
  const keptFor = (owner: string, provider: string) =>
    q<{ external_id: string; address: string | null }>(
      `select external_id, metadata ->> 'participantExternalId' as address from channels
        where user_id = $1 and external_source = $2
          and (external_id like 'in-%' or external_id like 'unaddressed:%')`,
      [owner, provider]
    );

  it("with a member's key it lands with no address, and the admin's lands after", async () => {
    expect((await land(MEMBER, "proton", "in-1")).status).toBe(200);
    expect(await keptFor(MEMBER, "proton")).toEqual([
      { external_id: expect.stringMatching(/^unaddressed:/), address: null },
    ]);
    expect((await land(ADMIN, "proton", "in-1")).status).toBe(200);
    expect(await keptFor(ADMIN, "proton")).toEqual([
      { external_id: "in-1", address: "client@example.com" },
    ]);
  });

  it("on another service, another account's conversation gets one answer", async () => {
    await land(ADMIN, "discord", "in-2");
    const answer = await land(BLIND, "discord", "in-2");
    expect(answer).toEqual({
      status: 409,
      body: { error: EXTERNAL_CHANNEL_HELD_MESSAGE },
    });
  });

  it("on another service, a member's key keeps the key and the address", async () => {
    expect((await land(MEMBER, "discord", "in-3")).status).toBe(200);
    expect(await keptFor(MEMBER, "discord")).toEqual([
      { external_id: "in-3", address: "client@example.com" },
    ]);
  });
});

describe("adding a conversation", () => {
  /** Every door that writes one under the key its caller names. */
  const doors: Array<
    [string, (who: string, source: string, key: string) => Promise<unknown>]
  > = [
    [
      "POST /channels",
      async (who, externalSource, externalChannelId) => {
        const answer = await call(who, "/channels", {
          workspaceId: SPACE,
          externalSource,
          externalChannelId,
          metadata: { participantExternalId: externalChannelId },
        });
        if (answer.status !== 200) throw new Error(answer.body.error);
      },
    ],
    [
      "createExternalChannel",
      async (who, externalSource, externalChannelId) => {
        const caller = channelsRouter.createCaller({
          db: await h.init(),
          authenticated: true,
          userId: who,
          workspaceId: SPACE,
        } as never);
        await caller.createExternalChannel({
          externalSource,
          externalChannelId,
          title: "Client",
          metadata: { participantExternalId: externalChannelId },
        });
      },
    ],
    [
      "resolveOrCreateChannel",
      (who, externalSource, externalId) =>
        resolveOrCreateChannel({
          userId: who,
          channelType: "external",
          externalSource,
          externalId,
        } as never),
    ],
  ];
  const kept = (key: string) =>
    q(`select user_id from channels where external_channel_id = $1`, [key]);

  it.each(doors)(
    "%s: to the pod's mailbox, a member adds none; a pod admin does",
    async (door, add) => {
      const key = `${door.replace(/\W/g, "")}@example.com`;
      await expect(add(MEMBER, "proton", key)).rejects.toThrow();
      expect(await kept(key)).toEqual([]);
      await add(ADMIN, "proton", key);
      expect(await kept(key)).toEqual([{ user_id: ADMIN }]);
    }
  );

  it.each(doors)(
    "%s: to another service, a member adds one",
    async (door, add) => {
      const key = `${door.replace(/\W/g, "")}-room`;
      await add(MEMBER, "discord", key);
      expect(await kept(key)).toEqual([{ user_id: MEMBER }]);
    }
  );
});

describe("channel.ingest in the pod's mailbox", () => {
  const ingest = (who: string, externalId: string) =>
    BUILTIN_VERBS["channel.ingest"]!(
      {
        provider: "proton",
        externalId,
        text: "Hi",
        idempotencySeed: randomUUID(),
        participantExternalId: "client@example.com",
      },
      { userId: who, workspaceId: null } as never
    ) as Promise<{ channelId: string }>;
  const row = async (id: string) =>
    (
      await q(
        `select external_id, metadata ->> 'participantExternalId' as address from channels where id = $1`,
        [id]
      )
    )[0];

  it("a member's lands with no address; a pod admin's keeps it", async () => {
    const theirs = await ingest(MEMBER, "ingest-1");
    expect(await row(theirs.channelId)).toEqual({
      external_id: expect.stringMatching(/^unaddressed:/),
      address: null,
    });
    const mine = await ingest(ADMIN, "ingest-1");
    expect(await row(mine.channelId)).toEqual({
      external_id: "ingest-1",
      address: "client@example.com",
    });
  });
});

describe("opening a conversation with a person", () => {
  const open = (who: string, provider: string) =>
    openPersonChannel({ userId: who, entityId: PERSON, provider });
  const PERSON = randomUUID();
  beforeAll(async () => {
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1, $2, $3, 'person', 'Client', '{}'::jsonb)`,
      [PERSON, ADMIN, SPACE]
    );
  });

  it("in the pod's mailbox, a member opens none; a pod admin does", async () => {
    await expect(open(MEMBER, "proton")).rejects.toThrow(
      MAILBOX_REGISTER_MESSAGE
    );
    expect((await open(ADMIN, "proton")).created).toBe(true);
  });

  it("on another service, a member opens one", async () => {
    expect((await open(MEMBER, "linkedin")).created).toBe(true);
  });
});
