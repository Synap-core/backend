/**
 * Response compression in the API (middleware/response-compression.ts).
 *
 * Drives real requests through the middleware on a Hono app: a JSON answer is
 * gzipped when the client accepts it and sent as is when it does not; a
 * streamed tRPC batch and server-sent events are never encoded and their
 * chunks still arrive one by one (a compressor would hold a chunk back until
 * its window fills, so the first read would never come). The last test pins
 * the wiring: `index.ts` registers it before every other middleware.
 *
 * Negative control: with the middleware reduced to a bare `hono/compress`
 * (no request exclusions, no Vary) and its `app.use` dropped from
 * `index.ts`, the stream, Vary and wiring tests go red.
 */
import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { gunzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { responseCompression } from "./response-compression.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const INDEX_SRC = readFileSync(path.join(HERE, "..", "index.ts"), "utf8");

const BIG = {
  rows: Array.from({ length: 200 }, (_, i) => ({ id: i, title: `row ${i}` })),
};

function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

/** The first chunk's text, or null when none arrived within `ms`. */
async function firstChunkWithin(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  ms: number
): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  const read = reader
    .read()
    .then((r) => (r.value ? new TextDecoder().decode(r.value) : ""));
  const first = await Promise.race([read, timeout]);
  clearTimeout(timer);
  return first;
}

async function readRest(
  reader: ReadableStreamDefaultReader<Uint8Array>
): Promise<string> {
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text;
    text += new TextDecoder().decode(value);
  }
}

function makeApp(streamGate?: { wait: Promise<void> }) {
  const app = new Hono();
  app.use("*", responseCompression());
  app.get("/big", (c) => {
    c.header("Vary", "Origin");
    c.header("ETag", '"v1"');
    return c.json(BIG);
  });
  app.get("/small", (c) => {
    const body = JSON.stringify({ ok: true });
    return c.body(body, 200, {
      "Content-Type": "application/json",
      "Content-Length": String(body.length),
    });
  });
  app.get("/pre-encoded", (c) =>
    c.body(JSON.stringify(BIG), 200, {
      "Content-Type": "application/json",
      "Content-Encoding": "br",
    })
  );
  // A streamed tRPC batch: application/json, no Transfer-Encoding set by the
  // route, so only the request tells it apart.
  app.post("/trpc/batch", () => {
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(new TextEncoder().encode('{"0":"head"}\n'));
        await streamGate?.wait;
        controller.enqueue(new TextEncoder().encode('{"0":"tail"}\n'));
        controller.close();
      },
    });
    return new Response(stream, {
      headers: { "Content-Type": "application/json" },
    });
  });
  app.get("/events", (c) =>
    streamSSE(c, async (stream) => {
      await stream.writeSSE({ data: "one" });
      await streamGate?.wait;
      await stream.writeSSE({ data: "two" });
    })
  );
  return app;
}

describe("responseCompression", () => {
  it("gzips a JSON answer when the client accepts gzip", async () => {
    const res = await makeApp().request("/big", {
      headers: { "Accept-Encoding": "gzip, deflate, br" },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Encoding")).toBe("gzip");
    const body = gunzipSync(Buffer.from(await res.arrayBuffer())).toString();
    expect(JSON.parse(body)).toEqual(BIG);
    // A strong ETag turns weak once the bytes are re-encoded.
    expect(res.headers.get("ETag")).toBe('W/"v1"');
    expect(res.headers.get("Vary")).toBe("Origin, Accept-Encoding");
  });

  it("sends the identity body when the client does not accept gzip", async () => {
    const res = await makeApp().request("/big");
    expect(res.headers.get("Content-Encoding")).toBeNull();
    expect(await res.json()).toEqual(BIG);
    expect(res.headers.get("ETag")).toBe('"v1"');
    expect(res.headers.get("Vary")).toBe("Origin, Accept-Encoding");
  });

  it("leaves an answer under the threshold and an already encoded one alone", async () => {
    const app = makeApp();
    const small = await app.request("/small", {
      headers: { "Accept-Encoding": "gzip" },
    });
    expect(small.headers.get("Content-Encoding")).toBeNull();
    expect(await small.json()).toEqual({ ok: true });

    const pre = await app.request("/pre-encoded", {
      headers: { "Accept-Encoding": "gzip" },
    });
    expect(pre.headers.get("Content-Encoding")).toBe("br");
    expect(JSON.parse(await pre.text())).toEqual(BIG);
  });

  for (const [label, headers] of [
    ["trpc-accept", { "trpc-accept": "application/jsonl" }],
    ["Accept", { Accept: "application/jsonl, application/json" }],
  ] as const) {
    it(`never encodes a streamed tRPC batch (${label}) and its chunks arrive separately`, async () => {
      const g = gate();
      const res = await makeApp(g).request("/trpc/batch", {
        method: "POST",
        headers: { "Accept-Encoding": "gzip", ...headers },
      });
      expect(res.headers.get("Content-Encoding")).toBeNull();
      const reader = res.body!.getReader();
      // The second chunk is written only after the first was read.
      expect(await firstChunkWithin(reader, 1000)).toBe('{"0":"head"}\n');
      g.open();
      expect(await readRest(reader)).toBe('{"0":"tail"}\n');
    });
  }

  it("never encodes server-sent events and each event arrives as written", async () => {
    const g = gate();
    const res = await makeApp(g).request("/events", {
      headers: { "Accept-Encoding": "gzip" },
    });
    expect(res.headers.get("Content-Type")).toMatch(/^text\/event-stream/);
    expect(res.headers.get("Content-Encoding")).toBeNull();
    const reader = res.body!.getReader();
    expect(await firstChunkWithin(reader, 1000)).toContain("data: one");
    g.open();
    expect(await readRest(reader)).toContain("data: two");
  });

  it("index.ts registers it before every other middleware and route", () => {
    const first = INDEX_SRC.match(/^\s*app\.(use|get|post|all|on|route)\(.*$/m);
    expect(first?.[0].trim()).toBe('app.use("*", responseCompression());');
  });
});
