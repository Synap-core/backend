/**
 * `connectors.connectionsFor` through the real procedure on real Postgres
 * (PGlite): a tool with two accounts, a key that a member tool's credential
 * points at, another member's account staying out, a service anchor, and a
 * failed store being an error (never an empty list) or a named gap.
 *
 * Stubbed: the pod-admin probe (a set of ids), the sync door, the CP code-host
 * read. NOT COVERED: pod-admin rendering.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }>;
    },
    db: null as unknown,
    admins: new Set<string>(),
    enrollment: null as null | { podId: string },
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
  };
  return state;
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    db: await h.init(),
    getDb: async () => h.init(),
    readPodEnrollment: () => h.enrollment,
  };
});
vi.mock("../services/github/code-host.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readCodeHostConnections: vi.fn(),
}));
vi.mock("../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async (userId: string) => h.admins.has(userId),
}));
vi.mock(
  "../services/event-sync/connection-sync.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    getConnectionSyncStatus: vi.fn(async () => []),
  })
);
vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

import { connectionsFor } from "../services/sources/connections-for.js";
import { connectorsRouter } from "./connectors-trpc.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { readCodeHostConnections } from "../services/github/code-host.js";
import {
  DEFAULT_SOURCE_READERS,
  type SourceReaders,
} from "../services/sources/list-sources.js";
import type { Context } from "../types/context.js";
import { AccessContext } from "../access/index.js";

const q = (text: string, params?: unknown[]) => h.client!.query(text, params);

const MEMBER = randomUUID();
const ADMIN = randomUUID();
const OTHER = randomUUID();
const CAP = randomUUID();
const TOOL = randomUUID();
const KEY = randomUUID();
const CAP2 = randomUUID();
const TOOL2 = randomUUID();
const KEY2 = randomUUID();
const ACCT1 = randomUUID();
const ACCT2 = randomUUID();
const THEIRS = randomUUID();

const caller = (userId: string) =>
  connectorsRouter.createCaller({
    authenticated: true,
    userId,
    session: { id: "s" },
  } as unknown as Context);

const scope = (userId: string) => ({
  access: AccessContext.from({
    authenticated: true,
    userId,
    session: { id: "s" },
  } as never),
  signedInPerson: true,
});

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const u of [MEMBER, ADMIN, OTHER]) {
    await q(`insert into users (id, email) values ($1, $1 || '@x.test')`, [u]);
  }
  await q(
    `insert into capabilities (id, created_by, name) values ($1, $2, 'Spotify')`,
    [CAP, MEMBER]
  );
  await q(
    `insert into tools (id, name, created_by, status, metadata, credential_ref) values ($1, 'spotify', $2, 'active', '{"sync":{"kinds":{"music":{"arrival":"pull"}}}}'::jsonb, $3)`,
    [TOOL, MEMBER, `vault://${KEY2}`]
  );
  await q(
    `insert into links (id, created_by, from_type, from_id, to_type, to_id, link_type) values (gen_random_uuid(), $1, 'tool', $2, 'capability', $3, 'member_of')`,
    [MEMBER, TOOL, CAP]
  );
  // a key of another package, read by the Spotify tool's credential
  await q(
    `insert into capabilities (id, created_by, name) values ($1, $2, 'Zzz Unknown Package')`,
    [CAP2, MEMBER]
  );
  await q(
    `insert into tools (id, name, created_by, status, metadata) values ($1, 'zzz_pkg', $2, 'active', '{"sync":{"kinds":{"music":{"arrival":"pull"}}}}'::jsonb)`,
    [TOOL2, MEMBER]
  );
  await q(
    `insert into links (id, created_by, from_type, from_id, to_type, to_id, link_type) values (gen_random_uuid(), $1, 'tool', $2, 'capability', $3, 'member_of')`,
    [MEMBER, TOOL2, CAP2]
  );
  await q(
    `insert into secrets (id, user_id, name, type, capability_id, account_hint) values ($1, $2, 'API key', 'api_key', $3, null)`,
    [KEY2, MEMBER, CAP2]
  );
  // two accounts of the member, one key, another member's account
  await q(
    `insert into secrets (id, user_id, name, type, capability_id, account_hint) values
       ($1, $5, 'conn', 'api_key', $6, 'me@x.test'),
       ($2, $5, 'conn', 'api_key', $6, 'work@x.test'),
       ($3, $5, 'API key', 'api_key', $6, null),
       ($4, $7, 'conn', 'api_key', $6, 'you@x.test')`,
    [ACCT1, ACCT2, KEY, THEIRS, MEMBER, CAP, OTHER]
  );
}, 120_000);

beforeEach(() => {
  h.admins.clear();
  vi.mocked(readCodeHostConnections).mockReset();
  vi.mocked(readCodeHostConnections).mockResolvedValue({
    connected: false,
    connections: [],
  } as never);
});

const ids = (r: { connections: { id: string }[] }) =>
  r.connections.map((c) => c.id).sort();

describe("connectors.connectionsFor", () => {
  it("a tool with two accounts, a key and the key its tool reads lists all four, never another member's", async () => {
    const r = await caller(MEMBER).connectionsFor({
      anchor: { kind: "capability", id: CAP },
    });
    expect(ids(r)).toEqual([ACCT1, ACCT2, KEY, KEY2].sort());
    expect(r.connections.find((c) => c.id === ACCT1)).toMatchObject({
      kind: "account",
      account: "me@x.test",
    });
    expect(r.connections.find((c) => c.id === KEY)?.kind).toBe("key");
    expect(ids(r)).not.toContain(THEIRS);
    expect(r.unavailable).toEqual([]);
  });

  it("a service anchor answers the same connections as the capability's service", async () => {
    const viaCap = await caller(MEMBER).connectionsFor({
      anchor: { kind: "capability", id: CAP },
    });
    const viaService = await caller(MEMBER).connectionsFor({
      anchor: { kind: "service", id: viaCap.service!.key },
    });
    expect(ids(viaService)).toEqual(ids(viaCap).filter((i) => i !== KEY2));
  });

  it("a key that a member tool's credential points at is listed even under another package", async () => {
    const r = await caller(MEMBER).connectionsFor({
      anchor: { kind: "capability", id: CAP },
    });
    expect(ids(r)).toContain(KEY2);
    // the service anchor alone does not reach it
    const viaService = await caller(MEMBER).connectionsFor({
      anchor: { kind: "service", id: r.service!.key },
    });
    expect(ids(viaService)).not.toContain(KEY2);
  });

  it("a pod admin reads every member's", async () => {
    h.admins.add(ADMIN);
    const r = await caller(ADMIN).connectionsFor({
      anchor: { kind: "capability", id: CAP },
    });
    expect(ids(r)).toContain(THEIRS);
  });

  it("a failed read with nothing to show is an error, never an empty list", async () => {
    const readers: SourceReaders = {
      ...DEFAULT_SOURCE_READERS,
      connection: async () => {
        throw new Error("db down");
      },
    };
    await expect(
      connectionsFor(
        {
          anchor: { kind: "service", id: "spotify" },
          userId: MEMBER,
          scope: scope(MEMBER),
        },
        readers
      )
    ).rejects.toMatchObject({ name: "ConnectionsUnreadError" });
  });

  it("a failed store beside rows that read names the gap", async () => {
    const readers: SourceReaders = {
      ...DEFAULT_SOURCE_READERS,
      source_config: async () => {
        throw new Error("db down");
      },
    };
    const r = await connectionsFor(
      {
        anchor: { kind: "capability", id: CAP },
        userId: MEMBER,
        scope: scope(MEMBER),
      },
      readers
    );
    expect(ids(r)).toEqual([ACCT1, ACCT2, KEY, KEY2].sort());
    expect(r.unavailable).toEqual(["source_config"]);
  });

  it("an anchor with no connection and every store read is an empty answer", async () => {
    const r = await caller(MEMBER).connectionsFor({
      anchor: { kind: "service", id: "capability:" + randomUUID() },
    });
    expect(r.connections).toEqual([]);
    expect(r.unavailable).toEqual([]);
  });
});
