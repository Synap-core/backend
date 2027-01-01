/**
 * When a followed source is fetched, and what a failed fetch does to it.
 *
 *   - its own cron is honoured, in its own time zone; without a readable one,
 *     every 15 minutes;
 *   - a temporary failure leaves it active, says why, and waits for its next
 *     turn; a success clears the reason;
 *   - a lasting failure, or 96 temporary ones in a row, stops it.
 *
 * Real: the scheduler, the executor and their SQL, on PGlite. Faked: the
 * provider's answer, the queue, the vault, the clock.
 *
 * NEGATIVE CONTROL: send without reading `nextFetchAt` and the cron cases
 * fail; call `markSubscriptionError` for every failed fetch and "a temporary
 * failure" fails; make `isLastingFetchFailure` return false and "a lasting
 * failure" fails.
 */
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  fetch: (async () => ({ items: [] })) as (config: unknown) => Promise<unknown>,
  sent: [] as string[],
  holds: vi.fn(async (_ownerId: string) => true),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return {
    ...actual,
    db: drizzle(client, { schema: schema as never }),
    podCpAuthHeaders: async () => ({ bearer: "relay-bearer" }),
    principalHoldsPodAccess: (ownerId: string) => h.holds(ownerId),
  };
});
vi.mock("@synap/events", () => ({
  getBoss: () => ({
    send: async (queue: string) => {
      h.sent.push(queue);
      return "job";
    },
  }),
}));
vi.mock("@synap/feed-service", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sourceProviderRegistry: {
    get: () => ({ fetch: (config: unknown) => h.fetch(config) }),
  },
}));
vi.mock("../utils/vault-resolver.js", () => ({
  resolveVaultReferences: async (flat: Record<string, string>) => flat,
}));

import { SourceFetchError } from "@synap/feed-service";
import { sourceConfigs, sourceSubscriptions } from "@synap/database/schema";
import { pgliteTableDdl } from "@synap/database/testing/pglite-table-ddl";
import { handleFeedScheduler } from "./feed-scheduler.js";
import {
  handleFeedSourceExecute,
  MAX_FAILED_FETCHES,
} from "./feed-source-executor.js";

const SOURCE = randomUUID();
const SUBSCRIPTION = randomUUID();

const q = async <T>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;

const at = (iso: string) => vi.setSystemTime(new Date(iso));

/** Is a fetch queued by the scheduler's tick at this moment? */
async function dueAt(iso: string): Promise<boolean> {
  at(iso);
  h.sent = [];
  await handleFeedScheduler();
  return h.sent.includes("feed-source-execute");
}

async function subscribe(
  params: Record<string, unknown>,
  lastFetchedAt: string | null,
  providerType = "http-api"
) {
  await h.client!.exec(
    `delete from source_subscriptions; delete from source_configs`
  );
  await q(
    `insert into source_configs (id, user_id, provider_type, name, config, enabled)
     values ($1, 'owner', $2, 'News', '{"relayUrl":"https://cp.test"}'::jsonb, true)`,
    [SOURCE, providerType]
  );
  await q(
    `insert into source_subscriptions (id, user_id, feed_id, source_config_id, params, status, cursor, last_fetched_at)
     values ($1, 'owner', $2, $3, $4::jsonb, 'active', 'cursor-1', $5::timestamptz)`,
    [SUBSCRIPTION, randomUUID(), SOURCE, JSON.stringify(params), lastFetchedAt]
  );
}

const row = async () =>
  (
    await q<{
      status: string;
      error_message: string | null;
      cursor: string;
      last_fetched_at: Date | null;
      params: Record<string, unknown>;
    }>(`select * from source_subscriptions`)
  )[0]!;

const fetchNow = () =>
  handleFeedSourceExecute({ data: { subscriptionId: SUBSCRIPTION } });

const answers = (error: Error | null) => {
  h.fetch = async () => {
    if (error) throw error;
    return { items: [] };
  };
};

beforeAll(async () => {
  await h.client!.exec(pgliteTableDdl(sourceConfigs));
  await h.client!.exec(pgliteTableDdl(sourceSubscriptions));
}, 60_000);

beforeEach(() => {
  // The clock only: PGlite needs the real timers.
  vi.useFakeTimers({ toFake: ["Date"] });
  answers(null);
  h.sent = [];
  h.holds.mockReset();
  h.holds.mockResolvedValue(true);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a source is fetched at its own times", () => {
  it("a daily cron is due once its slot has passed, not every minute", async () => {
    await subscribe({ scheduleCron: "0 6 * * *" }, "2026-12-01T06:00:20Z");
    expect(await dueAt("2026-12-01T06:01:00Z")).toBe(false);
    expect(await dueAt("2026-12-02T05:59:00Z")).toBe(false);
    expect(await dueAt("2026-12-02T06:00:00Z")).toBe(true);
  });

  it("the cron is read in the time zone given with it", async () => {
    // 06:00 in Paris is 05:00 UTC in December.
    await subscribe(
      { scheduleCron: "0 6 * * *", timezone: "Europe/Paris" },
      "2026-12-01T05:00:20Z"
    );
    expect(await dueAt("2026-12-02T04:59:00Z")).toBe(false);
    expect(await dueAt("2026-12-02T05:00:00Z")).toBe(true);
  });

  it("no cron, or one that cannot be read: every 15 minutes", async () => {
    for (const params of [{}, { scheduleCron: "now and then" }]) {
      await subscribe(params, "2026-12-01T06:00:00Z");
      expect(await dueAt("2026-12-01T06:14:00Z")).toBe(false);
      expect(await dueAt("2026-12-01T06:15:00Z")).toBe(true);
    }
  });

  it("left out while its owner is out, one question per owner; kept in when that cannot be read", async () => {
    await subscribe({}, null);
    await q(
      `insert into source_subscriptions (id, user_id, feed_id, source_config_id, params, status)
       values ($1, 'owner', $2, $3, '{}'::jsonb, 'active')`,
      [randomUUID(), randomUUID(), SOURCE]
    );
    const before = await row();
    h.holds.mockResolvedValue(false);
    expect(await dueAt("2026-12-01T06:00:00Z")).toBe(false);
    expect(h.holds.mock.calls).toEqual([["owner"]]);
    expect(await row()).toEqual(before);

    h.holds.mockRejectedValue(new Error("down"));
    expect(await dueAt("2026-12-01T06:01:00Z")).toBe(true);
    h.holds.mockResolvedValue(true);
    expect(await dueAt("2026-12-01T06:02:00Z")).toBe(true);
    expect(h.sent).toHaveLength(2);
  });

  it("never fetched: now", async () => {
    await subscribe({ scheduleCron: "0 6 * * *" }, null);
    expect(await dueAt("2026-12-01T12:00:00Z")).toBe(true);
  });
});

describe("a fetch that failed", () => {
  it("a temporary failure: active, the reason shown, tried at its next turn", async () => {
    await subscribe({ query: "kept" }, "2026-12-01T05:00:00Z");
    at("2026-12-01T06:00:00Z");
    answers(new Error("HTTP API fetch failed: 503 Service Unavailable"));
    expect(await fetchNow()).toMatchObject({ ok: false });

    expect(await row()).toMatchObject({
      status: "active",
      error_message: expect.stringContaining("503"),
      cursor: "cursor-1",
      params: { query: "kept", fetchFailures: { count: 1 } },
    });
    // Nothing was fetched, and the next minute does not try again.
    expect(new Date((await row()).last_fetched_at!).toISOString()).toBe(
      "2026-12-01T05:00:00.000Z"
    );
    expect(await dueAt("2026-12-01T06:01:00Z")).toBe(false);
    expect(await dueAt("2026-12-01T06:15:00Z")).toBe(true);

    answers(null);
    await fetchNow();
    const after = await row();
    expect(after).toMatchObject({ status: "active", error_message: null });
    expect(after.params).not.toHaveProperty("fetchFailures");
  });

  /** RED when the fetch's update sets `status: "active"`. */
  it("a source paused while it is fetched stays paused, its cursor moved", async () => {
    await subscribe({}, null);
    h.fetch = async () => {
      await q(`update source_subscriptions set status = 'paused'`);
      return { items: [], nextToken: "cursor-2" };
    };
    expect(await fetchNow()).toMatchObject({ ok: true });
    expect(await row()).toMatchObject({ status: "paused", cursor: "cursor-2" });
  });

  it("a success keeps what was said about an item given up on", async () => {
    await subscribe(
      {
        fetchFailures: { count: 1, at: "2026-12-01T05:00:00Z" },
        givenUpItems: [
          { title: "One", url: "https://a.test/1", reason: "no score" },
        ],
      },
      null
    );
    await fetchNow();
    expect((await row()).error_message).toContain("https://a.test/1");
  });

  it("a lasting failure stops it at once, with the reason", async () => {
    await subscribe({}, null);
    answers(new SourceFetchError("The feed answered: 410 Gone", true));
    await fetchNow();
    expect(await row()).toMatchObject({
      status: "error",
      error_message: "Fetch: The feed answered: 410 Gone",
    });
    expect(await dueAt("2027-01-01T00:00:00Z")).toBe(false);
  });

  it("too many temporary failures in a row stop it", async () => {
    answers(new Error("timed out"));
    await subscribe(
      {
        fetchFailures: {
          count: MAX_FAILED_FETCHES - 2,
          at: "2026-12-01T05:00:00Z",
        },
      },
      null
    );
    await fetchNow();
    expect((await row()).status).toBe("active");
    await fetchNow();
    expect((await row()).status).toBe("error");
  });

  it("planned queries that all fail are a failed fetch, not an empty one", async () => {
    await subscribe(
      {
        derivedQueries: [
          { upstreamType: "hn", config: { q: "a" }, label: "A" },
          { upstreamType: "hn", config: { q: "b" }, label: "B" },
        ],
      },
      null,
      "cp-relay"
    );
    answers(new Error("CP relay fetch failed: 502 Bad Gateway"));
    expect(await fetchNow()).toMatchObject({ ok: false });
    expect(await row()).toMatchObject({
      status: "active",
      last_fetched_at: null,
      error_message: expect.stringContaining("502"),
    });
  });
});
