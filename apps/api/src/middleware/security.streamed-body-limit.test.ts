/**
 * `requestSizeLimit` limits a body by the bytes that arrive, on a real HTTP
 * server (`@hono/node-server`, as index.ts serves) and through `app.request`.
 *
 * Real: the middleware, the Hub write wrapper (`guardHubWrites`, which reads
 * the body to fingerprint it before a handler runs), the OAuth `/register`
 * route (which answers 400 to a body it cannot read), the inbound webhook
 * route (its signature is over the raw bytes) and the tRPC adapter behind
 * `trpcEnvelope`. Stand-ins: the write record store, the subscription row, and
 * the signed-in user.
 *
 * Negative control: put back a middleware that only judges Content-Length.
 * Every "is refused" case goes RED (the route answers) and the memory and
 * bytes-read bounds fail. Verified when this was written.
 *
 * NOT covered: index.ts itself (importing it boots a server); a door's own
 * tighter ceiling (its own tests).
 */

import { createHmac, randomBytes } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { initTRPC } from "@trpc/server";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { markTrpcAnswer, trpcEnvelope } from "@synap/api/trpc-refusal";
import { RENDERER_BUNDLE_MAX_PACK_BYTES } from "@synap-core/types/renderables";
import { Hono, type Context } from "hono";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const SECRET = "test-signing-key";

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: {
    query: {
      webhookSubscriptions: {
        findFirst: async () => ({
          id: "source-1",
          userId: "user-1",
          workspaceId: null,
          secret: SECRET,
          secretVaultRef: null,
          active: true,
          direction: "inbound",
          apiKeyId: null,
        }),
      },
    },
  },
}));
vi.mock(
  "../../../../packages/api/src/services/write-receipts/write-requests.js",
  () => ({ runWriteRequest: (_write: unknown, run: () => unknown) => run() })
);

const MB = 1024 * 1024;
const BOUNDARY = "-".repeat(20) + "boundary0123";
const CHUNK = Buffer.alloc(64 * 1024, "a");

let app: Hono;
let port = 0;
let server: ReturnType<typeof serve>;
/** Handlers that ran, by route: a refused body must not reach a Hub one. */
const ran: string[] = [];
/** Runs when `/swallow` has caught the failed read. */
let onSwallow = () => {};

const t = initTRPC.create();
const router = t.router({
  size: t.procedure
    .input((v) => v as { text: string })
    .mutation(({ input }) => input.text.length),
});

beforeAll(async () => {
  process.env.DATABASE_URL ??=
    "postgresql://synap:test@localhost:5432/synap_test";
  process.env.PUBLIC_URL = "https://pod.example.test";
  const { requestSizeLimit } = await import("./security.js");
  const { oauthApp } = await import("@synap/api");
  const { guardHubWrites } =
    await import("../../../../packages/api/src/routers/hub-protocol/_middleware/guarded-write.js");
  const { webhooksInboundRouter } =
    await import("../../../../packages/api/src/routers/webhooks-inbound.js");

  app = new Hono();
  app.use("/trpc/*", trpcEnvelope(router));
  app.use("*", async (c, next) => {
    c.header("access-control-allow-origin", "https://app.example.test");
    await next();
  });
  app.use("*", requestSizeLimit);

  const hub = new Hono();
  hub.use("*", async (c, next) => {
    c.set("userId" as never, "user-1" as never);
    await next();
  });
  guardHubWrites(hub);
  hub.post("/entities", async (c) => {
    ran.push("entities");
    return c.json({ length: (await c.req.text()).length });
  });
  app.route("/api/hub", hub);

  app.route("/api/webhooks", webhooksInboundRouter);
  app.route("/", oauthApp);

  // A body read each way a door reads one.
  const read: Record<string, (c: Context) => Promise<number>> = {
    text: async (c) => (await c.req.text()).length,
    arrayBuffer: async (c) => (await c.req.arrayBuffer()).byteLength,
    blob: async (c) => (await c.req.blob()).size,
    clone: async (c) =>
      (await c.req.raw.clone().arrayBuffer()).byteLength &&
      (await c.req.raw.arrayBuffer()).byteLength,
    // Unread: the answer is sent while the body still arrives.
    nothing: async () => 0,
  };
  app.post("/read/:how", async (c) =>
    c.json({ length: await read[c.req.param("how")]!(c) })
  );
  app.post("/swallow", async (c) => {
    const body = await c.req.json().catch(() => null);
    onSwallow();
    if (!body) return c.json({ error: "Invalid JSON body" }, 400);
    return c.json({ ok: true });
  });
  app.post("/slow", async (c) => {
    await new Promise((r) => setTimeout(r, 900));
    return c.text("ok");
  });
  app.post("/form", async (c) => {
    const form = await c.req.parseBody();
    const file = form.file as File;
    return c.json({
      title: form.title,
      name: file.name,
      hex: Buffer.from(await file.arrayBuffer()).toString("hex"),
    });
  });
  app.use("/trpc/*", async (c) => {
    const res = await fetchRequestHandler({
      endpoint: "/trpc",
      req: c.req.raw,
      router,
      createContext: () => ({}),
    });
    markTrpcAnswer(c);
    return c.newResponse(res.body, res);
  });
  // The larger doors: count the bytes, keep none.
  app.post("*", async (c) => {
    let length = 0;
    for await (const chunk of c.req.raw
      .body as unknown as AsyncIterable<Uint8Array>)
      length += chunk.byteLength;
    return c.json({ length });
  });

  await new Promise<void>((ready) => {
    server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, () =>
      ready()
    );
  });
  port = (server.address() as AddressInfo).port;
}, 180_000);

afterAll(() => {
  server?.close();
});

/** Sends `body` chunked (no Content-Length) and reads the answer. */
async function sendChunked(
  path: string,
  body: Iterable<Uint8Array>,
  headers: Record<string, string> = {},
  // Kept alive, as proxies and fetch do: a caller that asks to close is cut off
  // as soon as it is answered, before it can read an early answer.
  agent = new http.Agent({ keepAlive: true })
) {
  const req = http.request({
    host: "127.0.0.1",
    port,
    path,
    agent,
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
  });
  req.on("error", () => {}); // the server may close once it has answered
  const answer = new Promise<http.IncomingMessage>((resolve, reject) => {
    req.once("response", resolve);
    req.once("close", () => reject(new Error("closed without an answer")));
  });
  let answered = false;
  const done = answer.then(
    () => (answered = true),
    () => (answered = true)
  );
  for (const chunk of body) {
    if (answered) break;
    if (!req.write(chunk))
      await Promise.race([new Promise((r) => req.once("drain", r)), done]);
  }
  req.end();
  const res = await answer;
  const localPort = res.socket.localPort;
  const parts: Buffer[] = [];
  for await (const part of res) parts.push(part as Buffer);
  const text = Buffer.concat(parts).toString("utf8");
  return { status: res.statusCode, headers: res.headers, text, localPort };
}

function* megabytes(n: number): Generator<Uint8Array> {
  for (let i = 0; i < n * 16; i += 1) yield CHUNK;
}

const TOO_LARGE = {
  error: "Payload too large",
  message: "Request body must be less than 10MB",
};

describe("a body with no declared length, over the limit", () => {
  it("a signed-in Hub write is refused 413, and its handler never runs", async () => {
    ran.length = 0;
    const res = await sendChunked("/api/hub/entities", megabytes(11));
    expect(res.status).toBe(413);
    expect(JSON.parse(res.text)).toEqual(TOO_LARGE);
    expect(ran).toEqual([]);
  });

  it("a route with no sign-in that answers 400 to an unreadable body answers 413", async () => {
    const res = await sendChunked("/register", megabytes(11));
    expect(res.status).toBe(413);
    expect(JSON.parse(res.text)).toEqual(TOO_LARGE);
  });

  it("the refusal keeps the headers set before it, and describes its own body", async () => {
    const res = await sendChunked("/swallow", megabytes(11));
    expect(res.status).toBe(413);
    expect(res.headers["access-control-allow-origin"]).toBe(
      "https://app.example.test"
    );
    expect(res.headers["content-type"]).toContain("application/json");
    expect(JSON.parse(res.text)).toEqual(TOO_LARGE);
  });

  it.each(["text", "arrayBuffer", "blob", "clone"])(
    "read as %s, it is refused",
    async (how) => {
      const res = await sendChunked(`/read/${how}`, megabytes(11));
      expect(res.status).toBe(413);
      expect(JSON.parse(res.text)).toEqual(TOO_LARGE);
    }
  );

  it("on /trpc the refusal is a tRPC error", async () => {
    const res = await sendChunked("/trpc/size", megabytes(11));
    expect(res.status).toBe(413);
    const { error } = JSON.parse(res.text) as {
      error: { message: string; data: { code: string } };
    };
    expect(error.data.code).toBe("PAYLOAD_TOO_LARGE");
    expect(error.message).toBe(TOO_LARGE.message);
  });

  it("the memory held stays bounded, however long the body is", async () => {
    const before = process.memoryUsage();
    let peak = 0;
    const timer = setInterval(() => {
      const now = process.memoryUsage();
      peak = Math.max(peak, now.rss - before.rss);
    }, 5);
    const res = await sendChunked("/read/arrayBuffer", megabytes(300));
    clearInterval(timer);
    expect(peak).toBeLessThan(150 * MB);
    expect(res.status).toBe(413);
  }, 60_000);

  it("nothing past the limit is read for the handler", async () => {
    let pulled = 0;
    let atFailure = 0;
    onSwallow = () => (atFailure = pulled);
    const source = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled >= 40 * MB) return controller.close();
        pulled += CHUNK.byteLength;
        controller.enqueue(new Uint8Array(CHUNK));
      },
    });
    const res = await app.request("/swallow", {
      method: "POST",
      body: source,
      duplex: "half",
    } as RequestInit);
    expect(res.status).toBe(413);
    // The chunk that crossed the limit, and the one the source keeps ready.
    expect(atFailure).toBeGreaterThan(10 * MB);
    expect(atFailure).toBeLessThanOrEqual(10 * MB + 2 * CHUNK.byteLength);
  });
});

describe("a body with no declared length, within the limit", () => {
  it("reaches a Hub write whole, at exactly the limit", async () => {
    const res = await sendChunked("/api/hub/entities", megabytes(10));
    expect(res.status).toBe(200);
    expect(JSON.parse(res.text)).toEqual({ length: 10 * MB });
  });

  it.each(["text", "arrayBuffer", "blob", "clone"])(
    "reads whole as %s",
    async (how) => {
      const res = await sendChunked(`/read/${how}`, megabytes(2));
      expect(JSON.parse(res.text)).toEqual({ length: 2 * MB });
    }
  );

  it("a tRPC call reads its input", async () => {
    const res = await sendChunked("/trpc/size", [
      Buffer.from('{"text":"ab'),
      Buffer.from('cd"}'),
    ]);
    expect(res.status).toBe(200);
    expect(JSON.parse(res.text)).toEqual({ result: { data: 4 } });
  });

  it("a signed webhook verifies: the bytes are the sender's", async () => {
    // Split inside a multi-byte character, with whitespace JSON would drop.
    const body = Buffer.from('{ "text" : "é€😀",\r\n "n": 1.0 }\n');
    const signature = `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;
    const chunks = [...body].map((byte) => Buffer.from([byte]));
    const headers = {
      "x-synap-signature": signature,
      "x-synap-event": "ping",
    };
    const ok = await sendChunked("/api/webhooks/inbound/s1", chunks, headers);
    expect([ok.status, JSON.parse(ok.text)]).toEqual([
      200,
      { received: true, ping: true },
    ]);
    const changed = await sendChunked(
      "/api/webhooks/inbound/s1",
      [...chunks, Buffer.from(" ")],
      headers
    );
    expect(changed.status).toBe(401);
  });

  it("a multipart upload arrives byte for byte", async () => {
    const bytes = randomBytes(100_000);
    const body = Buffer.concat([
      Buffer.from(
        `--${BOUNDARY}\r\ncontent-disposition: form-data; name="title"\r\n\r\nA title\r\n` +
          `--${BOUNDARY}\r\ncontent-disposition: form-data; name="file"; filename="a.bin"\r\n` +
          "content-type: application/octet-stream\r\n\r\n"
      ),
      bytes,
      Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
    ]);
    const chunks = [body.subarray(0, 7), body.subarray(7, 5000)];
    chunks.push(body.subarray(5000));
    const res = await sendChunked("/form", chunks, {
      "content-type": `multipart/form-data; boundary=${BOUNDARY}`,
    });
    expect(JSON.parse(res.text)).toEqual({
      title: "A title",
      name: "a.bin",
      hex: bytes.toString("hex"),
    });
  });

  it.each([
    ["an answer sent without reading the body", "/read/nothing", 3, 200],
    ["a refusal", "/swallow", 11, 413],
  ])(
    "after %s, the connection serves the next request",
    async (_what, path, mb, status) => {
      const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
      try {
        const first = await sendChunked(path, megabytes(mb), {}, agent);
        expect(first.status).toBe(status);
        // Longer than the server waits (500 ms) before it closes a connection
        // whose body is still unread.
        const next = await sendChunked("/slow", [], {}, agent);
        expect(next.status).toBe(200);
        expect(next.localPort).toBe(first.localPort);
      } finally {
        agent.destroy();
      }
    }
  );

  it("a POST with no body at all passes", async () => {
    const res = await sendChunked("/read/text", []);
    expect([res.status, res.text]).toEqual([200, '{"length":0}']);
  });
});

describe("a door with a larger budget of its own keeps it", () => {
  const DOORS: Array<[string, number]> = [
    ["/api/hub/import/store-unit", 32],
    ["/api/hub/import/enqueue-corpus", 48],
    ["/api/hub/media/transcribe", 32],
    ["/api/webhooks/mailgun/token-1", 40],
    ["/api/sync/receive", 20],
    ["/api/sync/receive-file", 20],
    ["/api/code-host/events", 26],
    [
      "/api/hub-protocol/renderer-bundles/lab-preview",
      RENDERER_BUNDLE_MAX_PACK_BYTES / MB,
    ],
  ];

  /** The middleware alone, in front of a handler that counts what it reads. */
  async function doorApp() {
    const { requestSizeLimit } = await import("./security.js");
    const door = new Hono();
    door.use("*", requestSizeLimit);
    door.post("*", async (c) => {
      let length = 0;
      for await (const chunk of c.req.raw
        .body as unknown as AsyncIterable<Uint8Array>)
        length += chunk.byteLength;
      return c.json({ length });
    });
    return door;
  }

  function streamOf(bytes: number) {
    let left = bytes;
    return new ReadableStream<Uint8Array>({
      pull(controller) {
        if (left <= 0) return controller.close();
        controller.enqueue(CHUNK.subarray(0, Math.min(left, CHUNK.length)));
        left -= CHUNK.length;
      },
    });
  }

  it.each(DOORS)("%s: %i MB, counted or declared", async (path, mb) => {
    const door = await doorApp();
    const send = (bytes: number) =>
      door.request(path, {
        method: "POST",
        body: streamOf(bytes),
        duplex: "half",
      } as RequestInit);
    const declare = (bytes: number) =>
      door.request(path, {
        method: "POST",
        headers: { "content-length": String(bytes) },
        body: "x",
      });

    const full = await send(mb * MB);
    expect([full.status, await full.json()]).toEqual([
      200,
      { length: mb * MB },
    ]);
    expect((await declare(mb * MB)).status).toBe(200);
    for (const over of [await send(mb * MB + 1), await declare(mb * MB + 1)]) {
      expect(over.status).toBe(413);
      expect(((await over.json()) as { message: string }).message).toBe(
        `Request body must be less than ${mb}MB`
      );
    }
  });

  it.each([
    "/api/hub/messaging/inbound",
    "/api/hub-protocol/messaging/conversations/t1/send",
  ])(
    "%s: a messaging door holds to 1 MB, counted or declared",
    async (path) => {
      const door = await doorApp();
      const send = (bytes: number) =>
        door.request(path, {
          method: "POST",
          body: streamOf(bytes),
          duplex: "half",
        } as RequestInit);
      const declare = (bytes: number) =>
        door.request(path, {
          method: "POST",
          headers: { "content-length": String(bytes) },
          body: "x",
        });
      const full = await send(MB);
      expect([full.status, await full.json()]).toEqual([200, { length: MB }]);
      expect((await declare(MB)).status).toBe(200);
      for (const over of [await send(MB + 1), await declare(MB + 1)]) {
        expect(over.status).toBe(413);
        expect(((await over.json()) as { message: string }).message).toBe(
          "Request body must be less than 1MB"
        );
      }
    }
  );

  it("a path that only contains the messaging route keeps 10 MB", async () => {
    const door = await doorApp();
    for (const path of [
      "/api/hub/entities/messaging/x",
      "/api/webhooks/messaging",
      "/.ory/kratos/public/api/hub/messaging/inbound",
    ]) {
      const res = await door.request(path, {
        method: "POST",
        body: streamOf(2 * MB),
        duplex: "half",
      } as RequestInit);
      expect(res.status, path).toBe(200);
    }
  });

  it("a path that only contains a larger door's route keeps 10 MB", async () => {
    const door = await doorApp();
    for (const path of [
      "/self-service/api/sync/receive",
      "/.ory/kratos/public/api/webhooks/mailgun/token-1",
      "/api/webhooks/mailgun/token-1/extra",
      "/api/code-host/events/extra",
      "/api/hub/renderer-bundles/lab-preview/extra",
    ]) {
      const res = await door.request(path, {
        method: "POST",
        body: streamOf(11 * MB),
        duplex: "half",
      } as RequestInit);
      expect(res.status, path).toBe(413);
    }
  });
});
