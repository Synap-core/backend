/**
 * A conversation is read only by Synap's own renderers (frame read door rule
 * 14, `CELL_BRIDGE_SYNAP_ONLY_READ_OPS`; founder default of the renderers
 * wave review, 15 Dec 2026): every `chat.*` read of that set (`chat.channel`,
 * `chat.messages`, `chat.members`, and from frame contract 37 the room's
 * `chat.mentionables` and `chat.search`; DERIVED from the set, never
 * hand-listed, so a new room read joins these rows by existing) is answered
 * for an installed cell of a renderer bundle from Synap, or the person's own
 * draft (a local pack), and refused for any other surface even when it
 * declares them. Driven through the REAL Hub route `POST /frame/read` and
 * the REAL `frameRead` (surface load, the fence, the log), on PGlite.
 *
 * Rows, each ruling out a wrong outcome:
 *  - Synap's room cell reads a channel's messages (rules out "the fence
 *    refuses Synap's own room");
 *  - a third-party pack's cell that declares the same read: 403
 *    `FRAME_READ_SYNAP_ONLY`, nothing read, logged refused (rules out "a
 *    pack reads every conversation the viewer sees");
 *  - the same third-party cell's other declared read is answered (rules out
 *    "the fence refuses a pack everything");
 *  - a cell under Synap's bundle key whose row a later define demoted
 *    (`generated`): refused (rules out "the key alone is the proof");
 *  - the person's own draft (a local pack): answered.
 *
 * Stood in: the op itself (`runFrameReadOp`, the chat procedures have their
 * own floor tests): what is proven here is whether the door lets the read
 * reach it.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    ran: [] as string[],
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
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
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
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
  getBoss: () => ({ send: async () => randomUUID() }),
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => undefined }),
}));
vi.mock(
  "../../../services/surfaces/frame-read-ops.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    runFrameReadOp: vi.fn(async (_ctx: unknown, op: string) => {
      h.ran.push(op);
      return { ran: op };
    }),
  })
);
vi.mock("../../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  CELL_BRIDGE_READ_OPS,
  CELL_BRIDGE_SYNAP_ONLY_READ_OPS,
} from "@synap-core/types/cell-bridge";
import { OpenAPIHono } from "@hono/zod-openapi";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "../../../__tests__/pglite-ddl.js";
import { registerFrameReadRoutes } from "./frame-read.js";
import type { HubHono, HubVariables } from "./_shared.js";

const ME = randomUUID();
const CHANNEL = randomUUID();
const SYNAP_ROOM = "cell:synap-renderers:room";
const ACME_ROOM = "cell:acme-pack:room";
const DEMOTED = "cell:synap-renderers:notes";

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

function read(surface: Record<string, unknown>, op: string) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", ME);
    c.set("scopes", ["hub-protocol.read"]);
    await next();
  });
  registerFrameReadRoutes(app);
  return app.request("/frame/read", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ surface, op, params: { channelId: CHANNEL } }),
  });
}

const cell = (typeKey: string) => ({ kind: "cell", typeKey });

/**
 * The room's reads: every op the Synap-only set names that reads ONE
 * channel (its params name `channelId`): the `chat.*` reads and, from frame
 * contract 49, the session room's cards (`sessions.room`); and from frame
 * contract 50 the room's other doors (`ROOM_DOOR_READS`: reactions by
 * message, the `/` menu, who the viewer is, an image's bytes).
 */
const ROOM_DOOR_READS = [
  "sessions.outputs",
  "chat.reactions",
  "chat.slashables",
  "users.me",
  "files.image",
  // Frame contract 83: a recording the viewer may read.
  "files.media",
  // Frame contract 72: who runs a conversation, which the bar reads before it
  // sends a line there: a third-party cell is refused it like the rest.
  "sendLine.preview",
] as const;
const CHAT_READS = [...CELL_BRIDGE_SYNAP_ONLY_READ_OPS]
  .filter(
    (op) =>
      (CELL_BRIDGE_READ_OPS[op] as readonly string[]).includes("channelId") ||
      (ROOM_DOOR_READS as readonly string[]).includes(op)
  )
  .sort();

beforeAll(async () => {
  await h.init();
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));

  await q(`insert into users (id, email, user_type) values ($1, $2, 'human')`, [
    ME,
    `${ME}@x.test`,
  ]);
  await q(
    `insert into renderer_bundles (slug, version, set_sha256, react_version, source, installed_by)
     values ('synap-renderers','1.0.0','a','19','synap',$1),
            ('acme-pack','2.0.0','b','19','acme',$1)`,
    [ME]
  );
  // Each cell declares every chat read (and Acme's also a lean list).
  const chat = CHAT_READS.map((op) => ({ op }));
  for (const [key, trust, reads] of [
    [SYNAP_ROOM, "installed", chat],
    [ACME_ROOM, "installed", [...chat, { op: "entities.recent" }]],
    [DEMOTED, "generated", chat],
  ] as const) {
    await q(
      `insert into widget_definitions (type_key, workspace_id, name, renderer_type, renderer_source, content_kind, is_active, reads, trust_level)
       values ($1, null, 'Room', 'frame', 'export default () => null', 'room', true, $2::jsonb, $3)`,
      [key, JSON.stringify(reads), trust]
    );
  }
});

describe("a conversation is read only by Synap's own renderers", () => {
  it("the set names the room's reads, the channel's page ones (frame contract 37), its session's cards (49) the room's doors (50) and, from 72, who runs the conversation a line goes to included", () => {
    expect(CHAT_READS).toEqual([
      "chat.branches",
      "chat.channel",
      "chat.memberCandidates",
      "chat.members",
      "chat.mentionables",
      "chat.messages",
      "chat.pins",
      "chat.proposals",
      "chat.reactions",
      "chat.search",
      "chat.slashables",
      "files.image",
      "files.media",
      "sendLine.preview",
      "sessions.outputs",
      "sessions.room",
      "users.me",
    ]);
  });

  it("Synap's room cell reads the channel, its messages, its members, its @ and #, and its search", async () => {
    for (const op of CHAT_READS) {
      h.ran.length = 0;
      const res = await read(cell(SYNAP_ROOM), op);
      expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
      expect(h.ran).toEqual([op]);
    }
  });

  it("a third-party pack's cell that declares them: 403, nothing read, logged refused", async () => {
    for (const op of CHAT_READS) {
      h.ran.length = 0;
      const res = await read(cell(ACME_ROOM), op);
      expect(res.status).toBe(403);
      expect(((await res.json()) as { code?: string }).code).toBe(
        "FRAME_READ_SYNAP_ONLY"
      );
      expect(h.ran).toEqual([]);
    }
    const { rows } = await q<{ op: string; allowed: boolean }>(
      `select op, allowed from frame_read_log where surface_key = $1 order by op`,
      [ACME_ROOM]
    );
    expect(rows).toEqual(CHAT_READS.map((op) => ({ op, allowed: false })));
  });

  it("the same pack's other declared read is answered", async () => {
    h.ran.length = 0;
    const res = await read(cell(ACME_ROOM), "entities.recent");
    expect(res.status).toBe(200);
    expect(h.ran).toEqual(["entities.recent"]);
  });

  it("a cell under Synap's bundle key whose row was demoted (generated): refused", async () => {
    for (const op of CHAT_READS) {
      h.ran.length = 0;
      const res = await read(cell(DEMOTED), op);
      expect(res.status).toBe(403);
      expect(h.ran).toEqual([]);
    }
  });

  it("a preview of Synap's bundle reads it on a lab pod, and nowhere else", async () => {
    const before = process.env.SYNAP_LAB_POD;
    const source = (s: string) =>
      q(`update renderer_bundles set source = $1 where slug = 'acme-pack'`, [
        s,
      ]);
    try {
      for (const [lab, from, status] of [
        ["1", "lab-preview", 200],
        [undefined, "lab-preview", 403],
        ["1", "acme", 403],
      ] as const) {
        if (lab) process.env.SYNAP_LAB_POD = lab;
        else delete process.env.SYNAP_LAB_POD;
        await source(from);
        const res = await read(cell(ACME_ROOM), "sendLine.preview");
        expect(res.status, `${from} on lab=${lab}`).toBe(status);
      }
    } finally {
      if (before === undefined) delete process.env.SYNAP_LAB_POD;
      else process.env.SYNAP_LAB_POD = before;
      await source("acme");
    }
  });

  it("the person's own draft (a local pack on their computer) reads it", async () => {
    for (const op of CHAT_READS) {
      h.ran.length = 0;
      const res = await read({ kind: "draft", draftId: randomUUID() }, op);
      expect(res.status).toBe(200);
      expect(h.ran).toEqual([op]);
    }
  });

  it("only Synap's installed cell is said to play media (widgetDefinitions.get)", async () => {
    const { widgetDefinitionsRouter } =
      await import("../../widget-definitions.js");
    const caller = widgetDefinitionsRouter.createCaller({
      db: h.db,
      userId: ME,
      authenticated: true,
      workspaceId: null,
    } as never);
    // A pod-wide cell is shown to who takes part in the pod, by owning a space.
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, 'W', $2, '{}'::jsonb)`,
      [randomUUID(), ME]
    );
    const plays = async (typeKey: string) =>
      (await caller.get({ typeKey }))?.playsMedia;
    expect(await plays(SYNAP_ROOM)).toBe(true);
    // The third-party cell is installed and declares the read all the same.
    expect(await plays(ACME_ROOM)).toBe(false);
    expect(await plays(DEMOTED)).toBe(false);
  });
});
