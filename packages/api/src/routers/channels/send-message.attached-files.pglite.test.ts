/**
 * WHAT A MESSAGE CARRIES, AND WHO ADDS TO A CONVERSATION, on PGlite through
 * the real doors:
 *   - `channels.sendMessage` with file ids: the message and the conversation's
 *     context hold the files its SENDER may read. Any other id is left out,
 *     like one that names nothing;
 *   - `channels.addContextItem`, `linking.linkEntity`, `linking.linkDocument`
 *     and the upload door add to a conversation their person reads.
 *
 * Two people share a space: ANA and BEN. Each also has what is theirs alone.
 *
 * Stubbed: the model turn (a send stops once its files are attached), the live
 * fan-out, the mention notifier, the event log's own connection, the sign-in
 * and the storage of the upload door.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

const STOP = "STOP_ONCE_ATTACHED";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  signedIn: "",
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: "event" }) }
  );
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository,
    dispatchMessageEvent: async () => undefined,
  };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchOwed: async () => 0,
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../../utils/chat-realtime-broadcast.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitChatEvent: () => undefined,
}));
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));
vi.mock(
  "../../services/messaging/notify-room-post.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    notifyHumanMentions: async () => [],
  })
);
// The step right after the files are attached: stop before the model call.
vi.mock(
  "../../services/messaging/turn-principal.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    resolveTurnAgentUserId: () => {
      throw new Error(STOP);
    },
  })
);
vi.mock("../../middleware/app-session.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  appSessionMiddleware:
    () =>
    async (
      c: { set: (key: string, value: unknown) => void },
      next: () => Promise<void>
    ) => {
      c.set("userId", h.signedIn);
      await next();
    },
}));
vi.mock("../file-upload-presign.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  parsePresignedUploadKey: () => null,
  storeDocumentFromPresignedUpload: async (p: {
    userId: string;
    uploadToken: string;
  }) => {
    const id = randomUUID();
    await h.client!.query(
      `insert into documents (id, user_id, workspace_id, title, type, storage_key) values ($1,$2,$3,'notes.txt','text',$4)`,
      [id, p.userId, p.uploadToken, `files/${id}`]
    );
    return {
      ok: true,
      workspaceId: p.uploadToken,
      mimeType: "text/plain",
      filename: "notes.txt",
      stored: {
        document: { id, storageKey: `files/${id}` },
        documentId: id,
        storageKey: `files/${id}`,
        storageUrl: "u",
        size: 1,
      },
    };
  },
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { channelsRouter } from "../channels.js";
import { fileUploadApp } from "../file-upload.js";
import { linkingRouter } from "../hub-protocol/linking.js";

const ANA = randomUUID();
const BEN = randomUUID();
const SPACE = randomUUID(); // ANA and BEN
const BENS_SPACE = randomUUID(); // BEN alone
const ROOM = randomUUID(); // a shared room of SPACE
const BENS_THREAD = randomUUID(); // BEN's own thread, in SPACE
const DOC = randomUUID(); // a document of SPACE

const FILES = {
  "ANA's own": randomUUID(),
  "BEN's, in the space they share": randomUUID(),
  "BEN's own": randomUUID(),
  "BEN's, in a space of his": randomUUID(),
} as const;
type FileName = keyof typeof FILES;

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const as = (userId: string) =>
  channelsRouter.createCaller({ userId, authenticated: true } as never);
const hubAs = (userId: string) =>
  linkingRouter.createCaller({
    userId,
    authenticated: true,
    apiKeyId: "key",
    scopes: ["hub-protocol.write"],
    isHubProtocol: true,
  } as never);

const contextOf = async (channelId: string) =>
  (
    await q<{ object_id: string }>(
      `select object_id from channel_context_items where channel_id = $1`,
      [channelId]
    )
  )
    .map((r) => r.object_id)
    .sort();
const clearContext = () => q(`delete from channel_context_items`);

/** One send with these file ids: what the message and the context then hold. */
async function send(userId: string, attachmentEntityIds: string[]) {
  await clearContext();
  const content = `with files ${randomUUID()}`;
  await expect(
    as(userId).sendMessage({
      channelId: ROOM,
      workspaceId: SPACE,
      content,
      attachmentEntityIds,
    })
  ).rejects.toThrow(STOP);
  const [message] = await q<{
    metadata: { attachments?: Array<Record<string, unknown>> } | null;
  }>(`select metadata from messages where content = $1`, [content]);
  expect(message).toBeDefined();
  return {
    attachments: message!.metadata?.attachments ?? [],
    context: await contextOf(ROOM),
  };
}

const codeOf = (call: Promise<unknown>) =>
  call.then(
    () => "done",
    (err: { code?: string }) => err.code
  );

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [ANA, BEN]) {
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@example.test`,
    ]);
    await q(
      `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, 'member')`,
      [id]
    );
  }
  for (const [ws, people] of [
    [SPACE, [BEN, ANA]],
    [BENS_SPACE, [BEN]],
  ] as const) {
    await q(
      `insert into workspaces (id, owner_id, name, settings) values ($1,$2,'Space','{}'::jsonb)`,
      [ws, BEN]
    );
    for (const id of people) {
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(),$1,$2,'editor')`,
        [ws, id]
      );
    }
  }
  const kind = randomUUID();
  await q(
    `insert into profiles (id, slug, display_name, scope, entity_scope, profile_kind, is_active, origin, ui_hints, default_values)
     values ($1,'file','File','system','pod','kind',true,'authored','{}','{}')`,
    [kind]
  );
  const places: Record<FileName, [string, string | null]> = {
    "ANA's own": [ANA, null],
    "BEN's, in the space they share": [BEN, SPACE],
    "BEN's own": [BEN, null],
    "BEN's, in a space of his": [BEN, BENS_SPACE],
  };
  for (const [name, [owner, ws]] of Object.entries(places)) {
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data)
       values ($1,$2,$3,$4,'file',$5,'{"mimeType":"text/plain"}'::jsonb,'{}'::jsonb)`,
      [FILES[name as FileName], owner, ws, kind, name]
    );
  }
  await q(
    `insert into channels (id, user_id, workspace_id, channel_type, status, title)
     values ($1,$2,$3,'group','active','Room'), ($4,$2,$3,'thread','active','Mine')`,
    [ROOM, BEN, SPACE, BENS_THREAD]
  );
  await q(
    `insert into documents (id, user_id, workspace_id, title, type) values ($1,$2,$3,'Doc','markdown')`,
    [DOC, BEN, SPACE]
  );
}, 120_000);

describe("a message carries the files its sender may read", () => {
  const all = Object.values(FILES);
  const meta = (names: FileName[]) =>
    names.map((name) => ({
      entityId: FILES[name],
      fileName: name,
      mimeType: "text/plain",
    }));

  it("their own and one of a space they are in, in the order given; any other id is left out like an unknown one", async () => {
    const unknown = randomUUID();
    const { attachments, context } = await send(ANA, [unknown, ...all]);
    const names: FileName[] = ["ANA's own", "BEN's, in the space they share"];
    expect(attachments).toEqual(meta(names));
    expect(context).toEqual(names.map((n) => FILES[n]).sort());
  });

  it("the same files, sent by the person who reads them", async () => {
    const { attachments } = await send(BEN, all);
    expect(attachments).toEqual(
      meta([
        "BEN's, in the space they share",
        "BEN's own",
        "BEN's, in a space of his",
      ])
    );
  });

  it("no file they may read: the message is sent, with none", async () => {
    const { attachments, context } = await send(ANA, [FILES["BEN's own"]]);
    expect(attachments).toEqual([]);
    expect(context).toEqual([]);
  });
});

describe("a conversation's context is added to by who reads the conversation", () => {
  const file = FILES["BEN's, in the space they share"];

  const add = {
    "in the app": (userId: string, channelId: string) =>
      as(userId).addContextItem({
        channelId,
        objectType: "entity",
        objectId: file,
      }),
    "an entity, through a key": (userId: string, channelId: string) =>
      hubAs(userId).linkEntity({
        userId,
        threadId: channelId,
        entityId: file,
      }),
    "a document, through a key": (userId: string, channelId: string) =>
      hubAs(userId).linkDocument({
        userId,
        threadId: channelId,
        documentId: DOC,
      }),
  };

  it.each(Object.entries(add))("%s", async (_, door) => {
    await clearContext();
    expect(await codeOf(door(ANA, BENS_THREAD))).toBe("NOT_FOUND");
    expect(await contextOf(BENS_THREAD)).toEqual([]);
    expect(await codeOf(door(BEN, BENS_THREAD))).toBe("done");
    expect(await contextOf(BENS_THREAD)).toHaveLength(1);
    expect(await codeOf(door(ANA, ROOM))).toBe("done");
    expect(await contextOf(ROOM)).toHaveLength(1);
  });

  it("an upload: the file is kept, and linked to a conversation its person reads", async () => {
    await clearContext();
    const upload = async (userId: string, channelId: string) => {
      h.signedIn = userId;
      const res = await fileUploadApp.request("/uploads/finalize", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ uploadToken: SPACE, channelId }),
      });
      expect(res.status).toBe(200);
      return ((await res.json()) as { entityId: string }).entityId;
    };
    expect(await upload(ANA, BENS_THREAD)).toBeTruthy();
    expect(await contextOf(BENS_THREAD)).toEqual([]);
    const mine = await upload(BEN, BENS_THREAD);
    expect(await contextOf(BENS_THREAD)).toEqual([mine]);
    const shared = await upload(ANA, ROOM);
    expect(await contextOf(ROOM)).toEqual([shared]);
  });
});
