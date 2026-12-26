/**
 * A live source through THE frame read door (`source.live`, `source.image`,
 * frame contract 62), on PGlite: the real door, op table, connection choice,
 * live read and shaping, and the real guarded download.
 *
 * Stood in: the row -> sync tool join, the provider's page (`fetchListPage`),
 * and the network under the guarded download (`node:dns/promises`,
 * `node:https`), so its address checks run for real.
 *
 * Rows, each ruling out a wrong outcome:
 *  - an agent, a key, the Hub REST door, a published snapshot's caller with no
 *    session: refused, nothing asked of the service, logged refused;
 *  - another person: `not_connected`, never the first person's list;
 *  - a cell, a page or a draft that does not declare it: refused;
 *  - not connected, paused, rate limited, broken: four answers, no empty list;
 *  - nothing listed lands in the log or the events;
 *  - a picture is fetched only when the pod listed it for this person; a
 *    private address, a redirect to one or to http, a type that is not an
 *    image and one too big are refused.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";
import dnsPromises from "node:dns/promises";
import { EventEmitter } from "node:events";
import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { Readable } from "node:stream";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  fetchListPage: vi.fn(),
  tool: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  const noop = new Proxy(
    {},
    { get: (_t, k) => (k === "then" ? undefined : async () => undefined) }
  );
  return { ...actual, db, getDb: async () => db, eventRepository: noop };
});
vi.mock("../capabilities/capability-nango-sync.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  resolveRowSyncProvider: vi.fn(
    async (_capability: string, _connection: string, wanted?: string) =>
      wanted && wanted !== "acme-music"
        ? null
        : { provider: "acme-music", tool: h.tool }
  ),
}));
vi.mock("../event-sync/declared-sync-kind.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  fetchListPage: h.fetchListPage,
}));

import { OpenAPIHono } from "@hono/zod-openapi";
import {
  SOURCE_IMAGE_MAX_BYTES,
  type SourceImageAnswer,
  type SourceLiveAnswer,
} from "@synap-core/types/cell-bridge";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { registerFrameReadRoutes } from "../../routers/hub-protocol/rest/frame-read.js";
import type {
  HubHono,
  HubVariables,
} from "../../routers/hub-protocol/rest/_shared.js";
import { clearLiveRecordsCache } from "../capabilities/connection-live.js";
import { SyncReadError } from "../event-sync/sync-kind-registry.js";
import { frameRead, type FrameSurface } from "./frame-read.js";
import { clearSourceImageCache } from "./frame-source-reads.js";

const ALICE = randomUUID();
const BOB = randomUUID();
const CONNECTION = randomUUID();
const TOOL = randomUUID();
const PAGE = randomUUID();
const CELL = "cell:space:home";
const SILENT_CELL = "cell:space:other";
const TITLE = "A title nobody keeps";
const AT = { provider: "acme-music", kind: "record.playlist" };

const listVerb = {
  verb: "acme_list_playlists",
  collection: "items",
  pageBy: "offset",
  pageMax: 50,
  params: { limit: "{pageSize}", offset: "{offset}" },
};
h.tool = {
  id: TOOL,
  createdBy: ALICE,
  workspaceId: null,
  metadata: {
    sync: {
      enabled: true,
      kinds: {
        "record.playlist": {
          mapping: {
            version: 1,
            shape: "record",
            form: "declared",
            mode: "live",
            read: listVerb,
            record: {
              kind: "playlist",
              id: "id",
              title: "name",
              url: "link",
              image: "pic",
              properties: { owner: "owner" },
            },
          },
        },
      },
    },
  },
};

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const cell = (typeKey: string): FrameSurface => ({ kind: "cell", typeKey });
const person = (userId = ALICE, over: Record<string, unknown> = {}) =>
  ({
    authenticated: true,
    userId,
    workspaceId: null,
    session: { id: "s1" },
    ...over,
  }) as unknown as Parameters<typeof frameRead>[0];

const live = (
  ctx = person(),
  params: Record<string, unknown> = AT,
  surface = cell(CELL)
) =>
  frameRead(ctx, {
    surface,
    op: "source.live",
    params,
  }) as Promise<SourceLiveAnswer>;
const image = (id: string, ctx = person(), extra = {}) =>
  frameRead(ctx, {
    surface: cell(CELL),
    op: "source.image",
    params: { ...AT, id, ...extra },
  }) as Promise<SourceImageAnswer>;

const item = (id: string, pic?: string) => ({
  id,
  name: TITLE,
  link: `https://listen.example/${id}`,
  pic,
  owner: "me",
});

/** A 1 x 1 PNG's header: what the byte check and the size check read. */
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from([0, 0, 0, 13]),
  Buffer.from("IHDR"),
  Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]),
]);

type Served = {
  status?: number;
  headers?: Record<string, string>;
  body?: Buffer;
};
const net = {
  hosts: {} as Record<string, string>,
  served: {} as Record<string, Served>,
  asked: [] as string[],
};
const request = (url: unknown) => {
  const href = String(url);
  net.asked.push(href);
  const req = new EventEmitter() as EventEmitter & {
    end: () => void;
    destroy: () => void;
  };
  req.destroy = () => undefined;
  req.end = () => {
    const s = net.served[href] ?? { status: 404 };
    const res = Object.assign(Readable.from(s.body ? [s.body] : []), {
      statusCode: s.status ?? 200,
      statusMessage: "",
      headers: s.headers ?? {},
    });
    queueMicrotask(() => req.emit("response", res));
  };
  return req;
};

beforeAll(async () => {
  vi.spyOn(dnsPromises, "lookup").mockImplementation((async (host: string) => [
    { address: net.hosts[host] ?? "93.184.216.34", family: 4 },
  ]) as never);
  vi.spyOn(https, "request").mockImplementation(request as never);
  vi.spyOn(http, "request").mockImplementation(request as never);
  syncBuiltinESMExports();

  await import("@synap/database");
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, user_type) values ($1,'a@x.test','human'), ($2,'b@x.test','human')`,
    [ALICE, BOB]
  );
  await q(
    `insert into secrets (id, user_id, name, type, capability_id) values ($1,$2,'conn','api_key',$3)`,
    [CONNECTION, ALICE, randomUUID()]
  );
  for (const [key, reads] of [
    [CELL, [{ op: "source.live" }, { op: "source.image" }]],
    [SILENT_CELL, [{ op: "entities.recent" }]],
  ] as const) {
    await q(
      `insert into widget_definitions (type_key, workspace_id, name, renderer_type, renderer_source, content_kind, is_active, reads, trust_level)
       values ($1, null, 'Home', 'frame', 'export default () => null', 'widget', true, $2::jsonb, 'generated')`,
      [key, JSON.stringify(reads)]
    );
  }
  // A page that says nothing of what it reads: answered for other reads.
  await q(
    `insert into documents (id, user_id, title, type, metadata) values ($1,$2,'Page','html','{}'::jsonb)`,
    [PAGE, ALICE]
  );
}, 120_000);

afterAll(() => {
  vi.restoreAllMocks();
  syncBuiltinESMExports();
});

beforeEach(async () => {
  clearLiveRecordsCache();
  clearSourceImageCache();
  h.fetchListPage.mockReset();
  h.fetchListPage.mockResolvedValue({
    items: [item("p1", "https://img.example/p1.png")],
    nextPageToken: "50",
  });
  net.hosts = {};
  net.served = {
    "https://img.example/p1.png": {
      headers: { "content-type": "image/png" },
      body: PNG,
    },
  };
  net.asked = [];
  await q(`delete from connection_sync_state`);
  await q(`delete from frame_read_log`);
});

describe("source.live: who reads it", () => {
  it("the person, through a cell that declares it: their own list", async () => {
    await expect(live()).resolves.toEqual({
      status: "ok",
      items: [
        {
          id: "p1",
          title: TITLE,
          url: "https://listen.example/p1",
          image: "https://img.example/p1.png",
          fields: { owner: "me" },
        },
      ],
      nextCursor: "50",
    });
  });

  it.each([
    ["an agent", { agentUserId: randomUUID() }],
    ["an API key", { keyType: "api" }],
    ["a Hub key", { isHubProtocol: true }],
    ["no session (a share, a job)", { session: undefined }],
    ["a key handed to an app", { keyHandedToApp: true }],
  ])("%s is refused, and nothing is asked", async (_n, over) => {
    for (const read of [
      () => live(person(ALICE, over)),
      () => image("p1", person(ALICE, over)),
    ]) {
      await expect(read()).rejects.toMatchObject({
        status: 403,
        code: "FRAME_READ_PERSON_ONLY",
      });
    }
    expect(h.fetchListPage).not.toHaveBeenCalled();
    expect(net.asked).toEqual([]);
    const { rows } = await q<{ allowed: boolean }>(
      `select allowed from frame_read_log`
    );
    expect(rows).toEqual([{ allowed: false }, { allowed: false }]);
  });

  it("the Hub REST door refuses it, whoever's key it is", async () => {
    const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
    app.use("*", async (c, next) => {
      c.set("userId", ALICE);
      c.set("scopes", ["hub-protocol.read"]);
      await next();
    });
    registerFrameReadRoutes(app);
    const res = await app.request("/frame/read", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        surface: cell(CELL),
        op: "source.live",
        params: AT,
      }),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "FRAME_READ_PERSON_ONLY" });
    expect(h.fetchListPage).not.toHaveBeenCalled();
  });

  it("another person has not connected it: never the first one's list, nor picture", async () => {
    await live();
    await expect(live(person(BOB))).resolves.toEqual({
      status: "not_connected",
    });
    await expect(image("p1", person(BOB))).resolves.toEqual({
      status: "not_connected",
    });
    expect(h.fetchListPage).toHaveBeenCalledTimes(1);
    expect(net.asked).toEqual([]);
  });

  it.each([
    ["a cell that declares other reads", cell(SILENT_CELL)],
    ["a page that declares nothing", { kind: "document", id: PAGE }],
    ["a draft", { kind: "draft", draftId: randomUUID() }],
  ] as Array<[string, FrameSurface]>)("%s is refused", async (_n, surface) => {
    await expect(live(person(), AT, surface)).rejects.toMatchObject({
      status: 403,
      code: "FRAME_READ_UNDECLARED",
    });
    expect(h.fetchListPage).not.toHaveBeenCalled();
  });
});

describe("source.live: each state is its own answer, never an empty list", () => {
  it("a service the person has not connected", async () => {
    await expect(live(person(), { ...AT, provider: "other" })).resolves.toEqual(
      { status: "not_connected" }
    );
  });

  it("a paused source, and its pictures", async () => {
    await q(
      `insert into connection_sync_state (tool_id, kind, connection_id, state) values ($1,'record.playlist',$2,'{"paused":true}'::jsonb)`,
      [TOOL, CONNECTION]
    );
    await expect(live()).resolves.toEqual({ status: "paused" });
    await expect(image("p1")).resolves.toEqual({ status: "paused" });
    expect(h.fetchListPage).not.toHaveBeenCalled();
  });

  it("a rate limit, with when to ask again; the service's words stay out", async () => {
    h.fetchListPage.mockRejectedValue(
      new SyncReadError(`429: ${TITLE}`, "acme_list_playlists", {
        errorClass: "rate_limited",
        retryAt: "2027-01-01T00:00:00.000Z",
      })
    );
    const answer = await live();
    expect(answer).toMatchObject({
      status: "failed",
      failure: {
        errorClass: "rate_limited",
        retryAt: "2027-01-01T00:00:00.000Z",
      },
    });
    expect(JSON.stringify(answer)).not.toContain(TITLE);
  });

  it("any other failure", async () => {
    h.fetchListPage.mockRejectedValue(new Error(`boom ${TITLE}`));
    const answer = await live();
    expect(answer).toMatchObject({ status: "failed" });
    expect(answer).not.toHaveProperty("items");
    expect(JSON.stringify(answer)).not.toContain(TITLE);
  });

  it("a kind this connection does not bring is a refusal, said", async () => {
    await expect(
      live(person(), { ...AT, kind: "record.book" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("nothing of it is kept", () => {
  it("the log holds the read, not its answer nor what it named; no event", async () => {
    await live();
    await image("p1");
    const { rows } = await q(`select * from frame_read_log`);
    expect(rows).toHaveLength(2);
    const log = JSON.stringify(rows);
    for (const kept of [TITLE, "acme-music", "img.example", "listen.example"]) {
      expect(log).not.toContain(kept);
    }
    expect((await q(`select 1 from events`)).rows).toEqual([]);
    expect((await q(`select 1 from event_outbox`)).rows).toEqual([]);
  });
});

describe("source.image: only what the pod listed, only a public https image", () => {
  const listed = async (url: string) => {
    h.fetchListPage.mockResolvedValue({
      items: [item("p1", url)],
      nextPageToken: null,
    });
    await live();
  };

  it("the listed item's bytes, asked once of the service's host", async () => {
    await live();
    const answer = {
      status: "ok",
      id: "p1",
      mimeType: "image/png",
      size: PNG.length,
      base64: PNG.toString("base64"),
    };
    await expect(image("p1")).resolves.toEqual(answer);
    await expect(image("p1")).resolves.toEqual(answer);
    expect(net.asked).toEqual(["https://img.example/p1.png"]);
  });

  it("an item not listed, and an address the page adds: nothing is fetched", async () => {
    await expect(image("p1")).resolves.toEqual({ status: "not_listed" });
    await live();
    await expect(
      image("p9", person(), { url: "https://img.example/p1.png" })
    ).resolves.toEqual({ status: "not_listed" });
    await expect(image("https://img.example/p1.png")).resolves.toEqual({
      status: "not_listed",
    });
    expect(net.asked).toEqual([]);
  });

  it("a host that resolves to a private address is refused before any request", async () => {
    net.hosts["inside.example"] = "10.0.0.5";
    await listed("https://inside.example/a.png");
    await expect(image("p1")).resolves.toEqual({
      status: "failed",
      reason: "blocked",
    });
    expect(net.asked).toEqual([]);
  });

  it.each([
    ["a private address", "https://inside.example/a.png"],
    ["the metadata address", "https://169.254.169.254/latest"],
    ["plain http", "http://img.example/a.png"],
  ])("a redirect to %s is refused", async (_n, location) => {
    net.hosts["inside.example"] = "169.254.169.254";
    net.served["https://img.example/go"] = {
      status: 302,
      headers: { location },
    };
    await listed("https://img.example/go");
    await expect(image("p1")).resolves.toEqual({
      status: "failed",
      reason: "blocked",
    });
    expect(net.asked).toEqual(["https://img.example/go"]);
  });

  it.each([
    ["a page that says it is an image", Buffer.from("<html>hello</html>")],
    ["an SVG", Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")],
  ])("%s is refused by its bytes", async (_n, body) => {
    net.served["https://img.example/p1.png"] = {
      headers: { "content-type": "image/png" },
      body,
    };
    await live();
    await expect(image("p1")).resolves.toEqual({
      status: "failed",
      reason: "not_image",
    });
  });

  it("one too big is refused, whether or not it says its size", async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(SOURCE_IMAGE_MAX_BYTES)]);
    for (const headers of [{ "content-length": String(big.length) }, {}]) {
      net.served["https://img.example/p1.png"] = {
        headers: headers as Record<string, string>,
        body: big,
      };
      await live();
      await expect(image("p1")).resolves.toEqual({
        status: "failed",
        reason: "too_large",
      });
    }
  });
});
