/**
 * Hub Protocol Idempotency Middleware — Unit Tests (E1.1)
 *
 * A tiny Hono app per test over the REAL durable receipt store
 * (`write_receipts`, migration 0531) on PGlite: the middleware claims a
 * receipt before the handler runs and replays its stored answer. The table is
 * emptied between tests. The bounded in-memory LRU is now only the body-keyed
 * door store (`recallIdempotentResult` / `rememberIdempotentResult`), tested
 * directly at the end.
 */

import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  return {
    client: null as null | { exec: (sql: string) => Promise<unknown> },
  };
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { readFileSync } = await import("node:fs");
  const client = new PGlite();
  // 0531 makes the table; 0543 adds the operation columns the store reads.
  for (const m of [
    "0531_write_receipts.sql",
    "0543_write_receipts_operations.sql",
  ])
    await client.exec(
      readFileSync(
        new URL(`../../../../../database/migrations/${m}`, import.meta.url),
        "utf8"
      )
    );
  h.client = client;
  return { ...actual, db: drizzle(client) };
});

import {
  __idempotencyStoreSizeForTests,
  __resetIdempotencyStoreForTests,
  idempotencyMiddleware,
  recallIdempotentResult,
  rememberIdempotentResult,
} from "./idempotency.js";

beforeEach(async () => {
  // The PGlite client (and its table) is made by the `@synap/database` mock
  // factory, which runs on the module's first import: never rely on the code
  // under test to import it first (the old middleware never does).
  await import("@synap/database");
  __resetIdempotencyStoreForTests();
  await h.client!.exec(`DELETE FROM "write_receipts"`);
  // Silence the secret-body warning so test output stays clean.
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

const VALID_KEY = "test-key-12345678"; // 17 chars, well within [8, 256]

type TestVariables = { userId: string };

function buildApp(opts?: Parameters<typeof idempotencyMiddleware>[0]) {
  const app = new Hono<{ Variables: TestVariables }>();
  // Stand-in for the real auth middleware — sets userId so the cache key
  // is deterministic across tests.
  app.use("*", async (c, next) => {
    c.set("userId", "user-1");
    await next();
  });
  app.use("*", idempotencyMiddleware(opts));
  return app;
}

describe("idempotencyMiddleware", () => {
  it("passes through GET requests without consuming the body", async () => {
    const app = buildApp();
    const handler = vi.fn(async (c) => c.json({ ok: true }));
    app.get("/things", handler);

    const res = await app.request("/things", {
      method: "GET",
      headers: { "Idempotency-Key": VALID_KEY },
    });

    expect(res.status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
    // Read-only requests must NOT carry the replay marker — they didn't go
    // through the cache at all.
    expect(res.headers.get("X-Idempotent-Replay")).toBeNull();
  });

  it("partitions a device token's answers by device: another device of the same person never gets them", async () => {
    const app = new Hono<{
      Variables: { userId: string; personDeviceId?: string };
    }>();
    app.use("*", async (c, next) => {
      c.set("userId", "user-1");
      const device = c.req.header("x-test-device");
      if (device) c.set("personDeviceId", device);
      await next();
    });
    app.use("*", idempotencyMiddleware());
    let invocations = 0;
    app.post("/keys/mint", async (c) => {
      invocations += 1;
      return c.json({ key: `minted-${invocations}` });
    });
    const send = (device?: string) =>
      app.request("/keys/mint", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "device-key-12345678",
          ...(device ? { "x-test-device": device } : {}),
        },
        body: JSON.stringify({ name: "k" }),
      });

    const first = await send("device-a");
    const sameDevice = await send("device-a");
    const otherDevice = await send("device-b");
    const noDevice = await send();

    expect(sameDevice.headers.get("X-Idempotent-Replay")).toBe("true");
    expect(otherDevice.headers.get("X-Idempotent-Replay")).toBeNull();
    expect(noDevice.headers.get("X-Idempotent-Replay")).toBeNull();
    expect(invocations).toBe(3);
    expect(((await first.json()) as { key: string }).key).not.toBe(
      ((await otherDevice.json()) as { key: string }).key
    );
  });

  it("bypasses caching for skipPaths (replay re-invokes handler)", async () => {
    const app = buildApp({ skipPaths: ["/setup/agent"] });
    let invocations = 0;
    app.post("/setup/agent", async (c) => {
      invocations += 1;
      // Simulate a one-shot secret in the response body.
      return c.json({ hubApiKey: `secret-${invocations}` });
    });

    const body = JSON.stringify({ name: "agent-1" });
    const headers = {
      "Content-Type": "application/json",
      "Idempotency-Key": VALID_KEY,
    };

    const first = await app.request("/setup/agent", {
      method: "POST",
      headers,
      body,
    });
    const second = await app.request("/setup/agent", {
      method: "POST",
      headers,
      body,
    });

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(invocations).toBe(2); // handler ran twice — never cached
    expect(first.headers.get("X-Idempotent-Replay")).toBeNull();
    expect(second.headers.get("X-Idempotent-Replay")).toBeNull();

    const firstBody = (await first.json()) as { hubApiKey: string };
    const secondBody = (await second.json()) as { hubApiKey: string };
    expect(firstBody.hubApiKey).not.toEqual(secondBody.hubApiKey);
  });

  it("never caches 4xx responses", async () => {
    const app = buildApp();
    let invocations = 0;
    app.post("/things", async (c) => {
      invocations += 1;
      return c.json({ error: "bad" }, 400);
    });

    const body = JSON.stringify({ x: 1 });
    const headers = {
      "Content-Type": "application/json",
      "Idempotency-Key": VALID_KEY,
    };

    await app.request("/things", { method: "POST", headers, body });
    await app.request("/things", { method: "POST", headers, body });

    expect(invocations).toBe(2); // 4xx must not be cached
  });

  it("never caches 5xx responses", async () => {
    const app = buildApp();
    let invocations = 0;
    app.post("/things", async (c) => {
      invocations += 1;
      return c.json({ error: "boom" }, 500);
    });

    const body = JSON.stringify({ x: 1 });
    const headers = {
      "Content-Type": "application/json",
      "Idempotency-Key": VALID_KEY,
    };

    await app.request("/things", { method: "POST", headers, body });
    await app.request("/things", { method: "POST", headers, body });

    expect(invocations).toBe(2); // 5xx must not be cached either
  });

  it("skips caching when response body matches secretBodyPattern", async () => {
    const app = buildApp();
    let invocations = 0;
    // 2xx response that contains a secret-looking field. Even though the
    // path is NOT in skipPaths, the body pattern should prevent caching.
    app.post("/leak", async (c) => {
      invocations += 1;
      return c.json({ apiKey: `key-${invocations}` });
    });

    const body = JSON.stringify({ x: 1 });
    const headers = {
      "Content-Type": "application/json",
      "Idempotency-Key": VALID_KEY,
    };

    const first = await app.request("/leak", { method: "POST", headers, body });
    const second = await app.request("/leak", {
      method: "POST",
      headers,
      body,
    });

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(invocations).toBe(2);
    expect(second.headers.get("X-Idempotent-Replay")).toBeNull();
  });

  it.each([
    ["a credential under the key `token`", { token: "ghs_x" }, 2],
    ["a nested `token` key", { pass: { token: "ghs_x" } }, 2],
    [
      "a field that only contains the word",
      { tokenCount: 3, note: "token" },
      1,
    ],
  ])(
    '%s: the `"token":` key is never cached, other words are',
    async (_label, answer, expected) => {
      const app = buildApp();
      let invocations = 0;
      app.post("/mint", async (c) => {
        invocations += 1;
        return c.json(answer);
      });
      const body = JSON.stringify({ x: 1 });
      const headers = {
        "Content-Type": "application/json",
        "Idempotency-Key": VALID_KEY,
      };
      await app.request("/mint", { method: "POST", headers, body });
      await app.request("/mint", { method: "POST", headers, body });
      expect(invocations).toBe(expected);
    }
  );

  it("returns X-Idempotent-Replay: true on a cached replay", async () => {
    const app = buildApp();
    let invocations = 0;
    app.post("/things", async (c) => {
      invocations += 1;
      return c.json({ id: invocations });
    });

    const body = JSON.stringify({ x: 1 });
    const headers = {
      "Content-Type": "application/json",
      "Idempotency-Key": VALID_KEY,
    };

    const first = await app.request("/things", {
      method: "POST",
      headers,
      body,
    });
    const second = await app.request("/things", {
      method: "POST",
      headers,
      body,
    });

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(invocations).toBe(1); // handler ran once
    expect(first.headers.get("X-Idempotent-Replay")).toBeNull();
    expect(second.headers.get("X-Idempotent-Replay")).toBe("true");

    const firstBody = (await first.json()) as { id: number };
    const secondBody = (await second.json()) as { id: number };
    expect(firstBody).toEqual(secondBody);
  });
});

describe("a within-call retry (durable)", () => {
  it("still serves a within-call retry — the benefit the receipt exists for", async () => {
    const app = buildApp();
    let invocations = 0;
    app.post("/things", async (c) => {
      invocations++;
      return c.json({ id: invocations });
    });

    const post = () =>
      app.request("/things", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "retry-key-0001",
        },
        body: JSON.stringify({ x: 1 }),
      });
    const first = await post();
    const retry = await post();

    expect(invocations).toBe(1);
    expect(retry.headers.get("X-Idempotent-Replay")).toBe("true");
    expect(await retry.json()).toEqual(await first.json());
  });
});

describe("the body-keyed door store bound (memory)", () => {
  // `entities.updateMany` keys its replay on a body field and keeps it in the
  // bounded in-memory LRU. A unique key per call allocates an entry each
  // time; without a cap the Map grows with write volume for a whole day.
  const MAX_ENTRIES = 5_000;
  const keyOf = (i: number) => `unique-key-${i.toString().padStart(6, "0")}`;

  it("never exceeds MAX_ENTRIES under a stream of unique keys", async () => {
    for (let i = 0; i < MAX_ENTRIES + 250; i++) {
      await rememberIdempotentResult(keyOf(i), "{}");
    }
    expect(__idempotencyStoreSizeForTests()).toBe(MAX_ENTRIES);
  }, 60_000);

  it("evicts least-recently-USED, not merely oldest-written", async () => {
    for (let i = 0; i < MAX_ENTRIES; i++) {
      await rememberIdempotentResult(keyOf(i), `{"i":${i}}`);
    }
    // A hit marks the oldest as most recently used.
    expect(await recallIdempotentResult(keyOf(0))).toBe(`{"i":0}`);

    for (let i = 0; i < 100; i++) {
      await rememberIdempotentResult(`overflow-key-${i}`, "{}");
    }
    expect(__idempotencyStoreSizeForTests()).toBe(MAX_ENTRIES);

    // A FIFO would have dropped key 0; an LRU drops the untouched key 1.
    expect(await recallIdempotentResult(keyOf(0))).toBe(`{"i":0}`);
    expect(await recallIdempotentResult(keyOf(1))).toBeNull();
  }, 60_000);
});
