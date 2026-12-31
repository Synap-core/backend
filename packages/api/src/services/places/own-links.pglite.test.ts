/**
 * `ownLinkAddresses` on a real database: a reader is shown the address of their
 * OWN connection's active link only, and only a web address.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: (sql: string, params?: unknown[]) => Promise<unknown>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { ownLinkAddresses, type StoredLink } from "./own-links.js";

const ME = randomUUID();
const OTHER = randomUUID();
const MINE = randomUUID();
const THEIRS = randomUUID();

const link = (over: Partial<StoredLink>): StoredLink => ({
  id: randomUUID(),
  provider: "acme",
  url: "https://music.example/track/1",
  status: "active",
  nangoConnectionId: MINE,
  ...over,
});

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const [id, userId] of [
    [MINE, ME],
    [THEIRS, OTHER],
  ]) {
    await h.client!.query(`insert into secrets (id, user_id) values ($1, $2)`, [
      id,
      userId,
    ]);
  }
}, 120_000);

describe("ownLinkAddresses", () => {
  it("gives the address of the reader's own link", async () => {
    const mine = link({});
    expect(await ownLinkAddresses([mine], ME)).toEqual(
      new Map([
        [
          mine.id,
          {
            url: mine.url,
            host: "music.example",
            provider: "acme",
            pinned: false,
          },
        ],
      ])
    );
  });

  it("never gives another member's, a sentinel's or a deleted connection's", async () => {
    const theirs = link({ nangoConnectionId: THEIRS });
    const sentinel = link({ nangoConnectionId: "direct-import" });
    const gone = link({ nangoConnectionId: randomUUID() });
    expect(await ownLinkAddresses([theirs, sentinel, gone], ME)).toEqual(
      new Map()
    );
  });

  it("never gives a disconnected link or a non-web address", async () => {
    expect(
      await ownLinkAddresses(
        [
          link({ status: "disconnected" }),
          link({ url: "javascript:alert(1)" }),
          link({ url: null }),
          // A provider we know, off its own hosts.
          link({ provider: "spotify" }),
        ],
        ME
      )
    ).toEqual(new Map());
  });
});
