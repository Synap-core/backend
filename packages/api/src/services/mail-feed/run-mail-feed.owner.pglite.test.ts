/**
 * A feed's conversation is its owner's: two accounts whose mail feeds post to
 * the same Discord channel never share one conversation on the pod.
 *
 * Real: `runMailFeed`, the external-channel door, the message insert, the
 * mirror and its egress outbox, on PGlite. Faked: Gmail, the triage, the tool
 * row, the channel origin edge.
 *
 *  - on the unique index (source, key): the first account's conversation holds
 *    only its own mail; the second account's mail goes out to the channel and
 *    is kept nowhere on the pod;
 *  - on the unique index (source, key, owner): each account has its own;
 *  - the feed's own owner, run after run, keeps one conversation.
 *
 * NEGATIVE CONTROL: drop the owner from `ensureExternalChannel`'s lookup and
 * the second account's mail lands in the first one's conversation.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  owner: "",
  toolId: "",
  emails: [] as Array<{ id: string; from: string; subject: string }>,
  async init(): Promise<unknown> {
    if (!h.db) {
      const { PGlite } = await import("@electric-sql/pglite");
      const { drizzle } = await import("drizzle-orm/pglite");
      const schema = await import("@synap/database/schema");
      const client = new PGlite();
      h.client = client as unknown as typeof h.client;
      h.db = drizzle(client, { schema });
    }
    return h.db;
  },
  async clientPgModule() {
    const db = await h.init();
    return {
      db,
      sql: undefined,
      getDb: async () => db,
      setCurrentUser: async () => undefined,
      clearCurrentUser: async () => undefined,
      closeDatabase: async () => undefined,
    };
  },
}));

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  return { ...actual, db, getDb: async () => db };
});
// The message fact door registers when @synap/events loads, as in a pod.
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { captureOwedFacts } = await import("../../__tests__/owed-facts.js");
  return {
    ...actual,
    ...captureOwedFacts(actual, async () => undefined),
    getBoss: () => ({ send: async () => "job-1" }),
    dispatchOwed: async () => 0,
  };
});
vi.mock("../tools/resolve-tool.js", () => ({
  resolveTool: async () => ({
    id: h.toolId,
    createdBy: h.owner,
    workspaceId: null,
    metadata: {
      discord: { mailFeed: { enabled: true, channelId: "discord-team" } },
    },
  }),
}));
vi.mock("../capabilities/execute-capability.js", () => ({
  executeCapability: async () => ({
    kind: "run",
    result: { results: h.emails },
  }),
}));
vi.mock("../connection-health/notify-connector-unhealthy.js", () => ({
  notifyConnectorUnhealthy: vi.fn(),
  isConnectionAuthError: () => false,
  capErrorMessage: () => undefined,
  resolveNoticeChannelId: () => undefined,
}));
vi.mock("../channels/channel-origin.js", () => ({
  recordChannelOrigin: vi.fn(),
}));
vi.mock("./triage.js", () => ({
  triageEmails: async (emails: Array<{ id: string }>) =>
    emails.map((e) => ({
      id: e.id,
      relevant: true,
      category: "lead",
      summary: "s",
      suggestedAction: "",
    })),
}));

import "@synap/events";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { runMailFeed } from "./run-mail-feed.js";

const BASELINE = readFileSync(
  join(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../database/migrations/0000_baseline_schema.sql"
  ),
  "utf8"
);

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const ANA = randomUUID();
const BEN = randomUUID();

/** One run of the feed, as `owner`, with one email whose subject is `subject`. */
async function feedAs(owner: string, subject: string) {
  h.owner = owner;
  h.emails = [{ id: randomUUID(), from: "someone@x.test", subject }];
  return runMailFeed();
}

/** The conversations on the Discord channel, with the subjects each keeps. */
async function conversations() {
  return q<{ owner: string; kept: string[] }>(
    `select c.user_id as owner,
            coalesce(array_agg(m.content order by m.timestamp) filter (where m.id is not null), '{}') as kept
       from channels c left join messages m on m.channel_id = c.id
      where c.external_source = 'discord' and c.external_id = 'discord-team'
      group by c.user_id`
  );
}

const sentOut = async () =>
  (
    await q<{ content: string }>(
      `select payload->>'content' as content from channel_egress where external_id = 'discord-team'`
    )
  ).map((r) => r.content);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const name of [
    "messages_hash_unique",
    "messages_channel_ext_msg_uniq",
  ]) {
    const m = new RegExp(
      `CREATE UNIQUE INDEX IF NOT EXISTS "${name}"[\\s\\S]*?;`
    ).exec(BASELINE);
    if (m) await h.client!.exec(m[0]);
  }
  for (const id of [ANA, BEN]) {
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@example.test`]
    );
  }
  h.toolId = randomUUID();
  await q(
    `insert into tools (id, name, metadata) values ($1, 'discord', '{}'::jsonb)`,
    [h.toolId]
  );
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    `delete from messages; delete from channel_egress; delete from channels;
     drop index if exists channels_key_uniq;`
  );
});

const keyedBy = (cols: string) =>
  h.client!.exec(
    `create unique index channels_key_uniq on channels (${cols}) where external_id is not null`
  );

describe("two accounts' mail feeds on one Discord channel", () => {
  it("one key per channel: the second account's mail goes out and is kept nowhere", async () => {
    await keyedBy("external_source, external_id");
    await feedAs(ANA, "ana-mail");
    const out = await feedAs(BEN, "ben-mail");

    expect(out).toMatchObject({ posted: 1, kept: false });
    const held = await conversations();
    expect(held).toHaveLength(1);
    expect(held[0]!.owner).toBe(ANA);
    expect(held[0]!.kept.join("\n")).toContain("ana-mail");
    expect(held[0]!.kept.join("\n")).not.toContain("ben-mail");
    expect((await sentOut()).join("\n")).toContain("ben-mail");
  });

  it("one key per account: each account keeps its own mail in its own conversation", async () => {
    await keyedBy("external_source, external_id, user_id");
    await feedAs(ANA, "ana-mail");
    const out = await feedAs(BEN, "ben-mail");

    expect(out).toMatchObject({ posted: 1 });
    expect(out.kept).toBeUndefined();
    const byOwner = new Map(
      (await conversations()).map((c) => [c.owner, c.kept.join("\n")])
    );
    expect([...byOwner.keys()].sort()).toEqual([ANA, BEN].sort());
    expect(byOwner.get(ANA)).toContain("ana-mail");
    expect(byOwner.get(ANA)).not.toContain("ben-mail");
    expect(byOwner.get(BEN)).toContain("ben-mail");
  });

  it("the feed's own owner keeps one conversation, run after run", async () => {
    await keyedBy("external_source, external_id");
    await feedAs(ANA, "first");
    await feedAs(ANA, "second");
    const held = await conversations();
    expect(held).toHaveLength(1);
    expect(held[0]!.owner).toBe(ANA);
    expect(held[0]!.kept.join("\n")).toContain("first");
    expect(held[0]!.kept.join("\n")).toContain("second");
  });
});
