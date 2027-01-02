/**
 * `connectors.sources` through the real procedure on real Postgres (PGlite):
 * one row per store, mine vs everyone (a non-admin is refused `everyone`),
 * `email.thread` read as `mail`, a failing store named in `unavailable`, and
 * a webhook source in a space the caller cannot see staying out of their list,
 * and the GitHub account (`code_host`, mocked at `readCodeHostConnections`).
 *
 * Stubbed: the pod-admin probe (a set of ids), the sync door (returns runs),
 * the CP code-host read and the enrollment record.
 * NOT COVERED: the Hub REST twin (same service), pod-admin rendering.
 */
import {
  describe,
  it,
  expect,
  vi,
  beforeAll,
  beforeEach,
  afterAll,
} from "vitest";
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

import {
  listSources,
  SourcesForbiddenError,
} from "../services/sources/list-sources.js";
import { connectorsRouter } from "./connectors-trpc.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { getConnectionSyncStatus } from "../services/event-sync/connection-sync.js";
import {
  CodeHostError,
  readCodeHostConnections,
} from "../services/github/code-host.js";
import { GithubPassError } from "../services/github/github-pass.js";
import type { Context } from "../types/context.js";

const q = (text: string, params?: unknown[]) => h.client!.query(text, params);

const MEMBER = randomUUID();
const ADMIN = randomUUID();
const OTHER = randomUUID();
const W1 = randomUUID(); // MEMBER's space
const W2 = randomUUID(); // OTHER's space: MEMBER cannot see it
const S1 = randomUUID();
const S2 = randomUUID();
const CAP = randomUUID();
const SUB_OWN = randomUUID();
const SUB_OTHER = randomUUID();
const SUB_OWN_HIDDEN_SPACE = randomUUID();
const TOOL = randomUUID();
const CFG = randomUUID();
const TOKEN = "SECRET-TOKEN-VALUE";
const GH_MEMBER = "code_host:inst-acme";

const caller = (userId: string) =>
  connectorsRouter.createCaller({
    authenticated: true,
    userId,
    session: { id: "s" },
  } as unknown as Context);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const u of [MEMBER, ADMIN, OTHER]) {
    await q(`insert into users (id, email) values ($1, $1 || '@x.test')`, [u]);
  }
  await q(
    `insert into workspaces (id, name, owner_id, settings) values
       ($1, 'W1', $3, '{}'::jsonb), ($2, 'W2', $4, '{}'::jsonb)`,
    [W1, W2, MEMBER, OTHER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values
       (gen_random_uuid(), $1, $2, 'owner'), (gen_random_uuid(), $3, $4, 'owner')`,
    [W1, MEMBER, W2, OTHER]
  );
  await q(
    `insert into capabilities (id, created_by, name) values ($1, $2, 'GitHub')`,
    [CAP, MEMBER]
  );
  await q(
    `insert into secrets (id, user_id, name, type, capability_id, account_hint, workspace_id) values
       ($1, $3, 'conn', 'api_key', $5, 'acc-1', $4),
       ($2, $6, 'conn', 'api_key', $5, 'acc-2', null)`,
    [S1, S2, MEMBER, W1, CAP, OTHER]
  );
  await q(
    `insert into webhook_subscriptions (id, user_id, workspace_id, name, direction, event_types, secret, active, last_triggered_at) values
       ($1, $4, $5, 'Own hook', 'inbound', '{}', 'sek', true, '2026-12-19T10:00:00Z'),
       ($2, $6, $7, 'Other hook', 'inbound', '{}', 'sek', true, null),
       ($3, $4, $7, 'Own hook in a space not visible', 'inbound', '{}', 'sek', false, null)`,
    [SUB_OWN, SUB_OTHER, SUB_OWN_HIDDEN_SPACE, MEMBER, W1, OTHER, W2]
  );
  await q(
    `insert into tools (id, name, created_by, workspace_id, status, metadata) values ($1, 'cal_com', $2, $3, 'active', $4::jsonb)`,
    [
      TOOL,
      MEMBER,
      W1,
      JSON.stringify({
        calcom: {
          webhook: {
            token: TOKEN,
            secretVaultRef: "vault://x",
            workspaceId: W1,
            ownerUserId: MEMBER,
          },
        },
        sync: { kinds: { booking: { arrival: "push" } } },
      }),
    ]
  );
  await q(
    `insert into source_configs (id, user_id, workspace_id, provider_type, name, config, enabled, metadata) values
       ($1, $2, null, 'rss-direct', 'A feed', $3::jsonb, true, '{}'::jsonb)`,
    [
      CFG,
      ADMIN,
      JSON.stringify({ url: "https://u:pw@example.com/feed.xml?token=abc" }),
    ]
  );
}, 120_000);

/** One verified installation per person, as the CP answers it. */
const LOGINS: Record<string, string> = { [MEMBER]: "acme", [ADMIN]: "boss" };

beforeEach(() => {
  h.admins.clear();
  h.enrollment = null;
  vi.mocked(readCodeHostConnections).mockReset();
  vi.mocked(readCodeHostConnections).mockImplementation((async (p: {
    podUserId: string;
  }) => {
    const login = LOGINS[p.podUserId];
    return {
      connected: !!login,
      connections: login
        ? [
            {
              provider: "github",
              host: "github.com",
              installationId: `inst-${login}`,
              account: { login, type: "Organization" },
              verifiedAs: "org_admin",
              connectedAs: login,
              verifiedAt: "2026-12-20T10:00:00.000Z",
            },
          ]
        : [],
    };
  }) as never);
  vi.mocked(getConnectionSyncStatus).mockReset();
  vi.mocked(getConnectionSyncStatus).mockImplementation((async () => [
    {
      provider: "github",
      connectionId: S1,
      kind: "email.thread",
      enabled: true,
      phase: "synced",
      lastRunAt: "2026-12-20T10:00:00.000Z",
    },
    {
      provider: "github",
      connectionId: S1,
      kind: "mail",
      enabled: true,
      phase: "synced",
      lastRunAt: "2026-12-18T10:00:00.000Z",
    },
  ]) as never);
});

describe("connectors.sources — everyone (pod admin)", () => {
  it("returns one row per store, each with its own mode and no secret", async () => {
    h.admins.add(ADMIN);
    const res = await caller(ADMIN).sources({ whose: "everyone" });
    expect(res.unavailable).toEqual([]);
    const byStore = (s: string) => res.sources.filter((r) => r.store === s);
    expect(
      byStore("connection")
        .map((r) => r.id)
        .sort()
    ).toEqual([S1, S2].sort());
    expect(byStore("webhook_subscription")).toHaveLength(3);
    expect(byStore("tool_webhook")).toHaveLength(1);
    expect(byStore("source_config")).toHaveLength(1);

    expect(byStore("connection").find((r) => r.id === S1)).toMatchObject({
      provider: "github",
      ownerUserId: MEMBER,
      workspaceId: W1,
      href: `/sources/${S1}`,
    });
    expect(byStore("webhook_subscription")[0]!.intakes[0]!.mode).toBe("push");
    expect(byStore("tool_webhook")[0]).toMatchObject({
      ownerUserId: MEMBER,
      workspaceId: W1,
      binding: null,
      // No /sources page: its page is the tool's.
      href: null,
      intakes: [{ type: "booking", mode: "push" }],
    });
    expect(byStore("source_config")[0]).toMatchObject({
      intakes: [{ mode: "feed" }],
      state: "needs_moving",
      binding: "https://example.com/feed.xml",
    });
    // Neither the token nor a webhook secret ever leaves.
    const wire = JSON.stringify(res);
    expect(wire).not.toContain(TOKEN);
    expect(wire).not.toContain("sek");
    expect(wire).not.toContain("vault://");
  });

  it("a feed whose fetching stopped is failing, not waiting to be moved", async () => {
    h.admins.add(ADMIN);
    const stateOfFeed = async () =>
      (await caller(ADMIN).sources({ whose: "everyone" })).sources.find(
        (r) => r.store === "source_config"
      )!.state;
    const sub = randomUUID();
    await q(
      `insert into source_subscriptions (id, user_id, feed_id, source_config_id, status) values ($1, $2, $3, $4, 'active')`,
      [sub, ADMIN, randomUUID(), CFG]
    );
    expect(await stateOfFeed()).toBe("needs_moving");
    await q(`update source_subscriptions set status = 'error' where id = $1`, [
      sub,
    ]);
    expect(await stateOfFeed()).toBe("failing");
    await q(`delete from source_subscriptions where id = $1`, [sub]);
  });
});

/**
 * NEGATIVE CONTROL: answer `own: true` for every feed in `readSourceConfigs`
 * and the admin reads the path, in the address and in the name.
 */
describe("the path of a feed's address is its owner's", () => {
  const KEY = "private-4f1c9a";
  const ADDRESS = `cal.example.com/ical/${KEY}/basic.ics`;
  const [feed, api] = [randomUUID(), randomUUID()];

  beforeAll(async () => {
    await q(
      `insert into source_configs (id, user_id, workspace_id, provider_type, name, config, enabled, metadata, last_test_status, last_test_error) values
         ($1, $3, null, 'rss-direct', $4, $5::jsonb, true, '{}'::jsonb, 'error', $6),
         ($2, $3, null, 'http-api', $7, $8::jsonb, true, '{}'::jsonb, null, null)`,
      [
        feed,
        api,
        MEMBER,
        ADDRESS,
        JSON.stringify({ url: `https://${ADDRESS}` }),
        `no answer from https://${ADDRESS}`,
        `Team API https://u:${KEY}@api.example.com:8443/${KEY}?k=${KEY}`,
        JSON.stringify({ endpoint: `https://api.example.com:8443/${KEY}` }),
      ]
    );
  });
  afterAll(async () => {
    await q(`delete from source_configs where id in ($1, $2)`, [feed, api]);
  });

  /** Every door that answers with these rows, as this pod admin reads them. */
  const reads = async (userId: string) => {
    h.admins.add(userId);
    const list = await caller(userId).sources({ whose: "everyone" });
    const entry = list.services.find((s) =>
      s.connections.some((c) => c.id === feed)
    )!;
    return {
      list,
      one: await caller(userId).connection({ id: feed }),
      anchored: await caller(userId).connectionsFor({
        anchor: { kind: "service", id: entry.key },
      }),
      // What the Hub's `GET /connectors/sources` answers.
      byKey: await listSources({
        userId,
        signedInPerson: false,
        access: {} as never,
        whose: "everyone",
      }),
    };
  };

  it("another person, a pod admin included, reads its site", async () => {
    const r = await reads(ADMIN);
    const rowOf = (id: string) => r.list.sources.find((s) => s.id === id);
    expect(rowOf(feed)).toMatchObject({
      name: "cal.example.com",
      binding: "https://cal.example.com",
      ownerUserId: MEMBER,
      state: "failing",
    });
    expect(rowOf(api)).toMatchObject({
      name: "Team API https://api.example.com:8443",
      binding: null,
    });
    expect(r.one.connection.binding).toBe("https://cal.example.com");
    expect(r.anchored.connections.map((c) => c.id)).toContain(feed);
    expect(JSON.stringify(r)).not.toContain(KEY);
  });

  it("its owner reads it whole", async () => {
    const r = await reads(MEMBER);
    for (const row of [
      r.list.sources.find((s) => s.id === feed),
      r.one.connection,
    ]) {
      expect(row).toMatchObject({
        name: ADDRESS,
        binding: `https://${ADDRESS}`,
      });
    }
    // The admin's, read by this one: a name that holds no address is kept.
    expect(r.list.sources.find((s) => s.id === CFG)).toMatchObject({
      name: "A feed",
      binding: "https://example.com",
    });
  });
});

describe("listSources — the service refuses `everyone` itself", () => {
  it("throws for a non-admin, whatever door called it", async () => {
    await expect(
      listSources({
        userId: MEMBER,
        signedInPerson: true,
        access: {} as never,
        whose: "everyone",
      })
    ).rejects.toBeInstanceOf(SourcesForbiddenError);
  });
});

describe("connectors.sources — mine", () => {
  it("refuses `everyone` to a non-admin", async () => {
    await expect(
      caller(MEMBER).sources({ whose: "everyone" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("lists only the caller's own rows, and none in a space they cannot see", async () => {
    const res = await caller(MEMBER).sources({});
    const ids = res.sources.map((r) => r.id).sort();
    expect(ids).toEqual([S1, SUB_OWN, TOOL, GH_MEMBER].sort());
    // Another person's hook, and one's own hook in a space no longer visible.
    expect(ids).not.toContain(SUB_OTHER);
    expect(ids).not.toContain(SUB_OWN_HIDDEN_SPACE);
    // A member holds no feed pollers (pod admin's), and that is not a failure.
    expect(res.unavailable).toEqual([]);
    expect(getConnectionSyncStatus).toHaveBeenCalledWith({ userId: MEMBER });
  });

  it("a tool one's own agent connected is one's own, and nobody else's", async () => {
    const [agent, tool] = [randomUUID(), randomUUID()];
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1, $1 || '@x.test', 'agent', $2)`,
      [agent, MEMBER]
    );
    await q(
      `insert into tools (id, name, created_by, workspace_id, status, metadata) values ($1, 'cal_com', $2, $3, 'active', '{"calcom":{"webhook":{"token":"t"}}}'::jsonb)`,
      [tool, agent, W1]
    );
    const listed = async (person: string) =>
      (await caller(person).sources({})).sources.map((r) => r.id);
    try {
      expect(await listed(MEMBER)).toContain(tool);
      expect(await listed(OTHER)).not.toContain(tool);
    } finally {
      await q(`delete from tools where id = $1`, [tool]);
      await q(`delete from users where id = $1`, [agent]);
    }
  });

  it("filters by workspace", async () => {
    h.admins.add(ADMIN);
    const res = await caller(ADMIN).sources({
      whose: "everyone",
      workspaceId: W2,
    });
    expect(res.sources.map((r) => r.id)).toEqual(
      expect.arrayContaining([SUB_OTHER, SUB_OWN_HIDDEN_SPACE])
    );
    expect(res.sources.every((r) => r.workspaceId === W2)).toBe(true);
  });
});

describe("connectors.sources — intakes and failures", () => {
  it.each([
    ["rate_limit", "live"],
    ["temporary", "live"],
    ["our_bug", "failing"],
  ])("a run failed with %s reads %s", async (remedy, state) => {
    vi.mocked(getConnectionSyncStatus).mockImplementation((async () => [
      {
        provider: "github",
        connectionId: S1,
        kind: "mail",
        enabled: true,
        phase: "failed",
        error: "boom",
        failure: { errorClass: "unknown", remedy },
      },
    ]) as never);
    const res = await caller(MEMBER).sources({});
    expect(res.sources.find((r) => r.id === S1)!.state).toBe(state);
  });

  it("reads the old email.thread key as the one type `mail`, once", async () => {
    const res = await caller(MEMBER).sources({});
    const conn = res.sources.find((r) => r.id === S1)!;
    expect(conn.intakes).toEqual([
      {
        type: "mail",
        mode: "pull",
        state: "live",
        lastArrivalAt: "2026-12-20T10:00:00.000Z",
      },
    ]);
  });

  it("two services on one account hint are two rows, one service under two capabilities is one", async () => {
    const CAP2 = randomUUID();
    const CAP3 = randomUUID();
    const SX = randomUUID();
    const SY = randomUUID();
    await q(
      `insert into capabilities (id, created_by, name) values ($1, $3, 'Slack'), ($2, $3, 'GitHub')`,
      [CAP2, CAP3, MEMBER]
    );
    await q(
      `insert into secrets (id, user_id, name, type, capability_id, account_hint, workspace_id) values
         ($1, $3, 'conn', 'api_key', $4, 'acc-1', $5),
         ($2, $3, 'conn', 'api_key', $6, 'acc-1', $5)`,
      [SX, SY, MEMBER, CAP2, W1, CAP3]
    );
    try {
      const res = await caller(MEMBER).sources({});
      const conns = res.sources.filter((r) => r.store === "connection");
      // S1 + SY (both GitHub, hint acc-1) are ONE row; SX (Slack) is another.
      expect(conns).toHaveLength(2);
      expect(conns.map((c) => c.provider).sort()).toEqual(["github", "slack"]);
      // The merged row is findable by either of its registry ids.
      const github = conns.find((c) => c.provider === "github")!;
      expect([...github.connectionIds!].sort()).toEqual([S1, SY].sort());
    } finally {
      await q(`delete from secrets where id in ($1, $2)`, [SX, SY]);
      await q(`delete from capabilities where id in ($1, $2)`, [CAP2, CAP3]);
    }
  });

  it("names the service account from `account_label`: the owner and a signed-in admin see it, a key and another member do not", async () => {
    await q(`update secrets set account_label = $2 where id = $1`, [
      S1,
      "  me@acme.test ",
    ]);
    const accountOf = (res: Awaited<ReturnType<typeof listSources>>) =>
      res.services.flatMap((s) => s.connections).find((c) => c.id === S1)
        ?.account;
    try {
      expect(accountOf(await caller(MEMBER).sources({}))).toBe("me@acme.test");
      h.admins.add(ADMIN);
      expect(
        accountOf(await caller(ADMIN).sources({ whose: "everyone" }))
      ).toBe("me@acme.test");
      // An admin's KEY (not a signed-in person) reading `everyone`: hidden.
      expect(
        accountOf(
          await listSources({
            userId: ADMIN,
            signedInPerson: false,
            access: {} as never,
            whose: "everyone",
          })
        )
      ).toBeNull();
      // Another member never gets S1 at all, so never its label.
      expect(JSON.stringify(await caller(OTHER).sources({}))).not.toContain(
        "me@acme.test"
      );
    } finally {
      await q(`update secrets set account_label = null where id = $1`, [S1]);
    }
  });

  it("marks the account behind the asked broker connection for its owner only, and never says the id", async () => {
    const marked = (res: Awaited<ReturnType<typeof listSources>>) =>
      res.services
        .flatMap((s) => s.connections)
        .filter((c) => c.landed)
        .map((c) => c.id);
    const mine = await caller(MEMBER).sources({ landedConnectionId: "acc-1" });
    expect(marked(mine)).toEqual([S1]);
    expect(JSON.stringify(mine)).not.toContain("acc-1");
    h.admins.add(ADMIN);
    const everyone = await caller(ADMIN).sources({
      whose: "everyone",
      landedConnectionId: "acc-1",
    });
    // A pod admin sees the row, and no mark: it is not theirs.
    expect(marked(everyone)).toEqual([]);
    expect(JSON.stringify(everyone)).not.toContain("acc-1");
  });

  it("a key reading `everyone` gets the account name nowhere in the answer, rows included", async () => {
    await q(`update secrets set account_label = $2 where id = $1`, [
      S1,
      "me@acme.test",
    ]);
    try {
      h.admins.add(ADMIN);
      const res = await listSources({
        userId: ADMIN,
        signedInPerson: false,
        access: {} as never,
        whose: "everyone",
      });
      expect(res.sources.length).toBeGreaterThan(0);
      expect(JSON.stringify(res)).not.toContain("me@acme.test");
    } finally {
      await q(`update secrets set account_label = null where id = $1`, [S1]);
    }
  });

  it("a leftover connection (its capability names no service) joins the service its mirrored name came from", async () => {
    const CAP_OLD = randomUUID();
    const SL = randomUUID();
    await q(
      `insert into capabilities (id, created_by, name) values ($1, $2, 'Zq retired package')`,
      [CAP_OLD, MEMBER]
    );
    await q(
      `insert into secrets (id, user_id, name, type, capability_id, account_hint, workspace_id) values
         ($1, $2, 'google · 7b7e2d', 'api_key', $3, 'nango-conn-7b7e2d', $4)`,
      [SL, MEMBER, CAP_OLD, W1]
    );
    try {
      const res = await caller(MEMBER).sources({});
      expect(res.sources.find((r) => r.id === SL)!.provider).toBe("google");
      const google = res.services.find((e) => e.key === "google")!;
      expect(google.connections.map((c) => c.id)).toContain(SL);
      expect(res.services.some((e) => e.key === `capability:${CAP_OLD}`)).toBe(
        false
      );
    } finally {
      await q(`delete from secrets where id = $1`, [SL]);
      await q(`delete from capabilities where id = $1`, [CAP_OLD]);
    }
  });

  it("names a store whose read failed instead of listing it empty", async () => {
    await h.client!.exec(
      `alter table webhook_subscriptions rename to webhook_subscriptions_gone`
    );
    try {
      const res = await caller(MEMBER).sources({});
      expect(res.unavailable).toEqual(["webhook_subscription"]);
      expect(res.sources.map((r) => r.id).sort()).toEqual(
        [S1, TOOL, GH_MEMBER].sort()
      );
    } finally {
      await h.client!.exec(
        `alter table webhook_subscriptions_gone rename to webhook_subscriptions`
      );
    }
  });

  it("a sync door that throws reports `connection` unavailable", async () => {
    vi.mocked(getConnectionSyncStatus).mockRejectedValue(new Error("down"));
    const res = await caller(MEMBER).sources({});
    expect(res.unavailable).toEqual(["connection"]);
    expect(res.sources.map((r) => r.id).sort()).toEqual(
      [SUB_OWN, TOOL, GH_MEMBER].sort()
    );
  });
});

describe("connectors.sources — the GitHub account (code_host)", () => {
  const github = async (userId: string) =>
    (await caller(userId).sources({})).sources.filter(
      (r) => r.store === "code_host"
    );

  it("shows a verified installation as a github row bringing code activity", async () => {
    expect(await github(MEMBER)).toEqual([
      {
        id: GH_MEMBER,
        store: "code_host",
        provider: "github",
        name: "GitHub · acme",
        binding: "acme",
        workspaceId: null,
        ownerUserId: MEMBER,
        intakes: [
          {
            type: "code-activity",
            mode: "push",
            state: "live",
            lastArrivalAt: null,
          },
        ],
        state: "live",
        // The GitHub account page (slice BE5).
        href: `/sources/${encodeURIComponent(GH_MEMBER)}`,
      },
    ]);
  });

  it("is the caller's own only, `everyone` included", async () => {
    h.admins.add(ADMIN);
    const res = await caller(ADMIN).sources({ whose: "everyone" });
    expect(
      res.sources.filter((r) => r.store === "code_host").map((r) => r.binding)
    ).toEqual(["boss"]);
    expect(
      vi.mocked(readCodeHostConnections).mock.calls.map((c) => c[0].podUserId)
    ).toEqual([ADMIN]);
  });

  it("is never read for a key: the code-host doors are the person's", async () => {
    const res = await connectorsRouter
      .createCaller({
        authenticated: true,
        userId: MEMBER,
        keyType: "user",
        session: { id: "s" },
      } as unknown as Context)
      .sources({});
    expect(res.sources.filter((r) => r.store === "code_host")).toEqual([]);
    expect(res.unavailable).toEqual([]);
    expect(readCodeHostConnections).not.toHaveBeenCalled();
  });

  it.each([
    ["a refusal", new CodeHostError(403, "CODE_HOST_REFUSED", "no")],
    ["no answer", new CodeHostError(502, "CODE_HOST_FAILED", "down")],
  ])(
    "a failed Control Plane read (%s) names code_host unavailable and keeps the rest",
    async (_name, error) => {
      vi.mocked(readCodeHostConnections).mockRejectedValue(error);
      const res = await caller(MEMBER).sources({});
      expect(res.unavailable).toEqual(["code_host"]);
      expect(res.sources.map((r) => r.id).sort()).toEqual(
        [S1, SUB_OWN, TOOL].sort()
      );
    }
  );

  it.each([
    [503, "GITHUB_NO_CONTROL_PLANE"],
    [412, "GITHUB_POD_NOT_ENROLLED"],
  ] as const)(
    "a pod with no code host (%s %s) adds nothing and is not unavailable",
    async (status, code) => {
      vi.mocked(readCodeHostConnections).mockRejectedValue(
        new GithubPassError(status, code, "not configured")
      );
      const res = await caller(MEMBER).sources({});
      expect(res.unavailable).toEqual([]);
      expect(res.sources.filter((r) => r.store === "code_host")).toEqual([]);
    }
  );

  it("an ENROLLED pod that cannot sign is a failed read, not an unconfigured one", async () => {
    h.enrollment = { podId: "pod-1" };
    vi.mocked(readCodeHostConnections).mockRejectedValue(
      new GithubPassError(412, "GITHUB_POD_NOT_ENROLLED", "key")
    );
    const res = await caller(MEMBER).sources({});
    expect(res.unavailable).toEqual(["code_host"]);
  });
});

describe("connectors.sources: a key with no account hint", () => {
  // Shaped like the catalog's cal-com package: a vault key and a tool whose
  // metadata declares `booking`, arriving by push.
  const SYNCS = randomUUID(); // its tool declares sync kinds
  const LLM = randomUUID(); // its tool declares none
  const SYNC_TOOL = randomUUID();
  const LLM_TOOL = randomUUID();
  const MINE = randomUUID();
  const MINE_SECOND = randomUUID(); // the same capability's second secret
  const THEIRS = randomUUID();
  const LLM_KEY = randomUUID();

  beforeAll(async () => {
    await q(
      `insert into capabilities (id, created_by, name) values ($1, $3, 'Cal.com'), ($2, $3, 'Some LLM')`,
      [SYNCS, LLM, MEMBER]
    );
    await q(
      `insert into tools (id, name, created_by, status, metadata) values
         ($1, 'cal_com', $3, 'active', '{"sync":{"kinds":{"booking":{"arrival":"push"}}}}'::jsonb),
         ($2, 'some_llm', $3, 'active', '{}'::jsonb)`,
      [SYNC_TOOL, LLM_TOOL, MEMBER]
    );
    await q(
      `insert into links (id, created_by, from_type, from_id, to_type, to_id, link_type) values
         (gen_random_uuid(), $1, 'tool', $2, 'capability', $3, 'member_of'),
         (gen_random_uuid(), $1, 'tool', $4, 'capability', $5, 'member_of')`,
      [MEMBER, SYNC_TOOL, SYNCS, LLM_TOOL, LLM]
    );
    await q(
      `insert into secrets (id, user_id, name, type, capability_id, created_at) values
         ($1, $4, 'Client id', 'api_key', $6, '2026-12-01T00:00:00Z'),
         ($8, $4, 'Client secret', 'api_key', $6, '2026-12-02T00:00:00Z'),
         ($2, $5, 'API key', 'api_key', $6, '2026-12-01T00:00:00Z'),
         ($3, $4, 'API key', 'api_key', $7, '2026-12-01T00:00:00Z')`,
      [MINE, THEIRS, LLM_KEY, MEMBER, OTHER, SYNCS, LLM, MINE_SECOND]
    );
  });

  afterAll(async () => {
    await q(`delete from secrets where id in ($1, $2, $3, $4)`, [
      MINE,
      MINE_SECOND,
      THEIRS,
      LLM_KEY,
    ]);
    await q(`delete from links where to_id in ($1, $2)`, [SYNCS, LLM]);
    await q(`delete from tools where id in ($1, $2)`, [SYNC_TOOL, LLM_TOOL]);
    await q(`delete from capabilities where id in ($1, $2)`, [SYNCS, LLM]);
  });

  it("is one connection row of its service when its capability syncs", async () => {
    const res = await caller(MEMBER).sources({});
    const row = res.sources.find((r) => r.id === MINE);
    expect(row).toMatchObject({
      store: "connection",
      binding: null,
      ownerUserId: MEMBER,
      state: "live",
      href: `/sources/${MINE}`,
      keyOnly: true,
      provider: "calcom",
      intakes: [{ type: "booking", mode: "push", lastArrivalAt: null }],
    });
    expect(res.sources.find((r) => r.id === S1)).not.toHaveProperty("keyOnly");
  });

  const setWebhook = (ownerUserId: string, status = "active") =>
    q(
      `update tools set status = $3, metadata = metadata || $2::jsonb where id = $1`,
      [
        SYNC_TOOL,
        JSON.stringify({ calcom: { webhook: { token: "t2", ownerUserId } } }),
        status,
      ]
    );
  const clearWebhook = () =>
    q(
      `update tools set status = 'active', metadata = metadata - 'calcom' where id = $1`,
      [SYNC_TOOL]
    );
  const listed = async () => (await caller(MEMBER).sources({})).sources;

  it("is the key row alone once its tool has a webhook, in the worse state", async () => {
    await setWebhook(MEMBER, "error");
    try {
      const rows = await listed();
      expect(rows.map((r) => r.id)).not.toContain(SYNC_TOOL);
      expect(rows.filter((r) => r.id === MINE)).toMatchObject([
        {
          store: "connection",
          state: "failing",
          intakes: [{ type: "booking", mode: "push" }],
          href: `/sources/${MINE}`,
        },
      ]);
      expect(JSON.stringify(rows)).not.toContain("keyToolIds");
    } finally {
      await clearWebhook();
    }
  });

  it("still lists a webhook of an owner who holds no key, and one with no key at all", async () => {
    try {
      await setWebhook(ADMIN);
      await q(`update tools set created_by = $2 where id = $1`, [
        SYNC_TOOL,
        ADMIN,
      ]);
      h.admins.add(ADMIN);
      const all = (await caller(ADMIN).sources({ whose: "everyone" })).sources;
      expect(all.map((r) => r.id)).toEqual(
        expect.arrayContaining([MINE, SYNC_TOOL])
      );

      await q(`update tools set created_by = $2 where id = $1`, [
        SYNC_TOOL,
        MEMBER,
      ]);
      await setWebhook(MEMBER);
      await q(`update secrets set deleted_at = now() where id in ($1, $2)`, [
        MINE,
        MINE_SECOND,
      ]);
      expect((await listed()).find((r) => r.id === SYNC_TOOL)).toMatchObject({
        store: "tool_webhook",
        ownerUserId: MEMBER,
        state: "live",
      });
      // It names somebody else: its own person sees that it waits for them.
      await setWebhook(OTHER);
      expect((await listed()).find((r) => r.id === SYNC_TOOL)).toMatchObject({
        ownerUserId: MEMBER,
        state: "needs_you",
      });
      expect(
        (await caller(OTHER).sources({})).sources.map((r) => r.id)
      ).not.toContain(SYNC_TOOL);
    } finally {
      await q(`update secrets set deleted_at = null where id in ($1, $2)`, [
        MINE,
        MINE_SECOND,
      ]);
      await clearWebhook();
    }
  });

  it("arrives the way its tool declares, and by push when it does not say", async () => {
    const modeOf = async (kinds: string) => {
      await q(`update tools set metadata = $2::jsonb where id = $1`, [
        SYNC_TOOL,
        `{"sync":{"kinds":${kinds}}}`,
      ]);
      const res = await caller(MEMBER).sources({});
      return res.sources.find((r) => r.id === MINE)!.intakes[0]!.mode;
    };
    try {
      expect(await modeOf('{"booking":{"arrival":"pull"}}')).toBe("pull");
      expect(await modeOf('{"booking":{}}')).toBe("push");
    } finally {
      await modeOf('{"booking":{"arrival":"push"}}');
    }
  });

  it("is one source for the two secrets of one owner", async () => {
    const res = await caller(MEMBER).sources({});
    const ids = res.sources.map((r) => r.id);
    expect(ids).toContain(MINE);
    expect(ids).not.toContain(MINE_SECOND);
  });

  it("is not listed when its capability syncs nothing", async () => {
    const res = await caller(MEMBER).sources({});
    expect(res.sources.map((r) => r.id)).not.toContain(LLM_KEY);
  });

  it("leaves a hinted row as it was, and shows a member only their own", async () => {
    const res = await caller(MEMBER).sources({});
    const ids = res.sources
      .filter((r) => r.store === "connection")
      .map((r) => r.id);
    expect(ids.sort()).toEqual([S1, MINE].sort());
  });
});
