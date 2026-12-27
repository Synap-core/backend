/**
 * `connectors.intakeOffers` through the real procedure on real Postgres
 * (PGlite): the catalog copy, installed capabilities and the broker's
 * providers become ONE ordered list per intake type.
 *
 * Stubbed: the connection broker (one declared `google` integration) and a
 * switch that makes the person's catalog read fail.
 * NOT COVERED: a third-party marketplace source, the agent catalog floor.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  // The catalog rows below are seeded under the official source.
  process.env.CONTROL_PLANE_URL = "https://cp.test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: (sql: string, params?: unknown[]) => Promise<unknown>;
    },
    db: null as unknown,
    catalogFails: false,
    brokerFails: false,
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
  const db = await h.init();
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../connectors/index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isControlPlaneBrokered: () => false,
  resolveBroker: async () => ({
    ok: true,
    broker: {
      listIntegrationsResult: async () =>
        h.brokerFails
          ? { ok: false, reason: "unreachable", error: "down" }
          : {
              ok: true,
              integrations: [
                {
                  uniqueKey: "google",
                  provider: "google",
                  displayName: "Google",
                },
              ],
            },
      listConnectionsResult: async () => ({ ok: true, connections: [] }),
    },
  }),
}));
vi.mock(
  "../services/capabilities/catalog-cache-query.js",
  async (importOriginal) => {
    const actual = await importOriginal<{
      queryCatalogCache: (o?: { sources?: string[] }) => Promise<unknown>;
    }>();
    return {
      ...actual,
      // Only the offers read names its sources.
      queryCatalogCache: async (o?: { sources?: string[] }) => {
        if (h.catalogFails && o?.sources) throw new Error("catalog down");
        return actual.queryCatalogCache(o);
      },
    };
  }
);
vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

import { connectorsRouter } from "./connectors-trpc.js";
import { listIntakeOffers } from "../services/sources/intake-offers.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import type { Context } from "../types/context.js";

const q = (text: string, params?: unknown[]) => h.client!.query(text, params);

const MEMBER = randomUUID();
const OTHER = randomUUID();
const W_OTHER = randomUUID();

const offersOf = (intake?: string, userId = MEMBER) =>
  connectorsRouter
    .createCaller({ authenticated: true, userId } as unknown as Context)
    .intakeOffers(intake === undefined ? {} : { intake });

const catalogRow = (slug: string, name: string, definition: unknown) =>
  q(
    `insert into cp_catalog_cache (source, kind, slug, name, definition)
     values ('https://cp.test','capability',$1,$2,$3::jsonb)`,
    [slug, name, definition === null ? null : JSON.stringify(definition)]
  );

/** An installed capability with one tool, optionally holding a stored key. */
async function install(input: {
  name: string;
  templateKey: string;
  tool: string;
  kinds: Record<string, unknown> | null;
  keyOf?: string;
  /** A broker credential (`nango://<integration>`) instead of a stored key. */
  brokerRef?: string;
  workspaceId?: string;
}) {
  const [cap, tool, secret] = [randomUUID(), randomUUID(), randomUUID()];
  if (input.keyOf) {
    await q(
      `insert into secrets (id, user_id, name, type) values ($1, $2, 'k', 'api_key')`,
      [secret, input.keyOf]
    );
  }
  await q(
    `insert into capabilities (id, created_by, workspace_id, name, metadata)
     values ($1, $2, $3, $4, $5::jsonb)`,
    [
      cap,
      input.workspaceId ? OTHER : MEMBER,
      input.workspaceId ?? null,
      input.name,
      JSON.stringify({ templateKey: input.templateKey }),
    ]
  );
  await q(
    `insert into tools (id, name, created_by, credential_ref, metadata)
     values ($1, $2, $3, $4, $5::jsonb)`,
    [
      tool,
      input.tool,
      MEMBER,
      input.brokerRef ?? `vault://${secret}`,
      JSON.stringify(input.kinds ? { sync: { kinds: input.kinds } } : {}),
    ]
  );
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type)
     values (gen_random_uuid(), 'tool', $1, 'capability', $2, 'member_of')`,
    [tool, cap]
  );
  return cap;
}

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const u of [MEMBER, OTHER]) {
    await q(`insert into users (id, email) values ($1, $1 || '@x.test')`, [u]);
  }
  // A person reads pod-wide rows through their seat (`podReaderWhere`).
  await q(
    `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, 'member'), (gen_random_uuid(), $2, 'member')`,
    [MEMBER, OTHER]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'O', $2, '{}'::jsonb)`,
    [W_OTHER, OTHER]
  );
  await catalogRow("cal-com", "Cal.com Scheduling", {
    key: "cal-com",
    vault: [{ ref: "calApiKeySecret" }],
    tools: [
      {
        name: "cal_com",
        credentialRef: "calApiKeySecret",
        metadata: { sync: { kinds: { booking: { arrival: "push" } } } },
      },
    ],
  });
  await catalogRow("nango-google", "Google Workspace", {
    key: "nango-google",
    tools: [
      {
        name: "google",
        credentialRef: "nango://google",
        metadata: {
          sync: {
            enabled: true,
            kinds: { "email.thread": { enabled: true, arrival: "pull" } },
          },
        },
      },
    ],
  });
  await catalogRow("ghost", "Ghost Bookings", null);
});

beforeEach(async () => {
  h.catalogFails = false;
  h.brokerFails = false;
  await q(`delete from capabilities`);
  await q(`delete from tools`);
  await q(`delete from links`);
});

describe("connectors.intakeOffers", () => {
  it("offers a catalog package that declares the intake as installable", async () => {
    const res = await offersOf("booking");
    expect(res.unavailable).toEqual([]);
    expect(res.offers).toEqual([
      expect.objectContaining({
        packageSlug: "cal-com",
        state: "installable",
        connect: "vault",
        arrival: "push",
      }),
    ]);
  });

  it("reads an `email.thread` declaration as mail (broker and catalog, once)", async () => {
    const res = await offersOf("mail");
    expect(res.unavailable).toEqual([]);
    expect(res.offers).toEqual([
      expect.objectContaining({
        providerId: "google",
        packageSlug: "nango-google",
        state: "installed",
        connect: "broker",
        arrival: "pull",
      }),
    ]);
    expect((await offersOf("email.thread")).intake).toBe("mail");
  });

  it("puts a connected service first", async () => {
    // Sorts after "Cal.com" by name: only its state can put it first.
    const cap = await install({
      name: "Zed Bookings",
      templateKey: "zed",
      tool: "zed_book",
      kinds: { booking: { arrival: "push" } },
      keyOf: MEMBER,
    });
    const res = await offersOf("booking");
    expect(res.offers.map((o) => [o.packageSlug, o.state])).toEqual([
      ["zed", "connected"],
      ["cal-com", "installable"],
    ]);
    expect(res.offers[0]).toMatchObject({
      capabilityId: cap,
      connect: "vault",
    });
  });

  it("never offers an installed package as installable, whatever its tools declare", async () => {
    const cap = await install({
      name: "Cal.com Scheduling",
      templateKey: "cal-com",
      tool: "cal_com",
      kinds: null,
    });
    const res = await offersOf("booking");
    expect(res.offers).toEqual([
      expect.objectContaining({
        packageSlug: "cal-com",
        capabilityId: cap,
        state: "installed",
      }),
    ]);
  });

  it("leaves out a capability in a space the caller cannot see", async () => {
    await install({
      name: "Theirs",
      templateKey: "theirs",
      tool: "theirs_book",
      kinds: { booking: { arrival: "push" } },
      workspaceId: W_OTHER,
    });
    const res = await offersOf("booking");
    expect(res.offers.map((o) => o.packageSlug)).toEqual(["cal-com"]);
  });

  it("names a failed catalog read and keeps the other offers", async () => {
    await install({
      name: "Zed Bookings",
      templateKey: "zed",
      tool: "zed_book",
      kinds: { booking: { arrival: "push" } },
    });
    h.catalogFails = true;
    const res = await offersOf("booking");
    expect(res.unavailable).toEqual(["catalog"]);
    expect(res.offers.map((o) => o.packageSlug)).toEqual(["zed"]);
  });

  it("names a broker fault instead of reading it as no provider", async () => {
    h.brokerFails = true;
    const res = await offersOf("mail");
    expect(res.unavailable).toEqual(["providers"]);
    expect(res.offers.map((o) => o.packageSlug)).toEqual(["nango-google"]);
  });

  describe("a broker package the broker has no integration for", () => {
    const installBroker = (name: string, ref: string) =>
      install({
        name,
        templateKey: name.toLowerCase(),
        tool: name.toLowerCase(),
        kinds: { booking: { arrival: "pull" } },
        brokerRef: ref,
      });

    it("is not_offered, a pod admin acting, when the broker lists no such integration", async () => {
      await installBroker("Spotify", "nango://spotify");
      const res = await offersOf("booking");
      expect(res.unavailable).toEqual([]);
      expect(res.offers.find((o) => o.packageSlug === "spotify")).toMatchObject(
        { state: "not_offered", connect: "broker", setupBy: "pod_admin" }
      );
    });

    it("stays installed (to connect) when the broker lists the integration", async () => {
      await installBroker("Google", "nango://google");
      const res = await offersOf("booking");
      const google = res.offers.find((o) => o.packageSlug === "google");
      expect(google).toMatchObject({ state: "installed", connect: "broker" });
      expect(google).not.toHaveProperty("setupBy");
    });

    it("is never called not_offered when the broker could not be read", async () => {
      await installBroker("Spotify", "nango://spotify");
      h.brokerFails = true;
      const res = await offersOf("booking");
      expect(res.unavailable).toEqual(["providers"]);
      expect(res.offers.find((o) => o.packageSlug === "spotify")).toMatchObject(
        { state: "installed" }
      );
    });
  });

  it("does not list a catalog row with no definition", async () => {
    const res = await offersOf("booking");
    expect(res.unavailable).toEqual([]);
    expect(res.offers.map((o) => o.packageSlug)).not.toContain("ghost");
  });

  it("with no intake, lists every type's offers once, each naming what it brings", async () => {
    const res = await offersOf();
    expect(res.intake).toBeNull();
    expect(res.unavailable).toEqual([]);
    expect(res.offers.map((o) => [o.packageSlug, o.state, o.intakes])).toEqual([
      ["nango-google", "installed", ["mail"]],
      ["cal-com", "installable", ["booking"]],
    ]);
  });

  it("with no intake, one service that brings two types is ONE offer naming both", async () => {
    await install({
      name: "Zed",
      templateKey: "zed",
      tool: "zed_book",
      kinds: { booking: { arrival: "push" }, "email.thread": {} },
    });
    const res = await offersOf();
    const zed = res.offers.filter((o) => o.packageSlug === "zed");
    expect(zed).toHaveLength(1);
    expect(zed[0]!.intakes).toEqual(["mail", "booking"]);
    // The same service still answers a single type, naming all it brings.
    expect(
      (await offersOf("booking")).offers.find((o) => o.packageSlug === "zed")
        ?.intakes
    ).toEqual(["mail", "booking"]);
  });

  it("with no intake, still leaves out a space the caller cannot see and names a failed read", async () => {
    await install({
      name: "Theirs",
      templateKey: "theirs",
      tool: "theirs_book",
      kinds: { booking: { arrival: "push" } },
      workspaceId: W_OTHER,
    });
    h.catalogFails = true;
    const res = await offersOf();
    expect(res.unavailable).toEqual(["catalog"]);
    expect(res.offers.map((o) => o.packageSlug)).not.toContain("theirs");
  });

  it("refuses an intake type that does not exist", async () => {
    await expect(offersOf("fax")).rejects.toThrow(/Unknown intake type/);
  });

  it("names a connected broker account by its registry row id, the one the source page opens", async () => {
    const registryId = randomUUID();
    const brokerId = `conn-${randomUUID()}`;
    expect(registryId).not.toBe(brokerId);
    await q(
      `insert into secrets (id, user_id, name, type, account_hint)
       values ($1, $2, 'g', 'oauth', $3), ($4, $5, 'theirs', 'oauth', $6)`,
      [registryId, MEMBER, brokerId, randomUUID(), OTHER, "conn-other"]
    );
    const answer = (connectionId: string) => async () => ({
      nangoStatus: "ok" as const,
      providers: [
        {
          id: "google",
          connected: true,
          connectionId,
          sourceName: "Google",
          syncKinds: [{ kind: "email.thread" }],
        },
      ],
    });
    const read = (connectionId: string) =>
      listIntakeOffers({
        userId: MEMBER,
        caller: {},
        intake: "mail",
        readProviders: answer(connectionId),
      });
    const mine = await read(brokerId);
    expect(mine.offers.find((o) => o.providerId === "google")).toMatchObject({
      state: "connected",
      connectionId: registryId,
    });
    // Another person's connection is never named to this caller.
    const theirs = await read("conn-other");
    expect(
      theirs.offers.find((o) => o.providerId === "google")?.connectionId
    ).toBeUndefined();
  });

  describe("GitHub, offered by name for code activity", () => {
    const noBroker = async () => ({
      nangoStatus: "ok" as const,
      providers: [],
    });
    const read = (
      readCodeHost: (() => Promise<{ connected: boolean }>) | undefined,
      intake?: string
    ) =>
      listIntakeOffers({
        userId: MEMBER,
        caller: {},
        ...(intake ? { intake } : {}),
        readProviders: noBroker,
        ...(readCodeHost ? { readCodeHost } : {}),
      });

    it("is a tile with no broker, ready to connect, brought in as code activity", async () => {
      const res = await read(async () => ({ connected: false }));
      expect(res.offers.find((o) => o.providerId === "github")).toMatchObject({
        key: "github",
        name: "GitHub",
        state: "installed",
        connect: "broker",
        intakes: ["code-activity"],
      });
      const only = await read(
        async () => ({ connected: false }),
        "code-activity"
      );
      expect(only.offers.map((o) => o.providerId)).toContain("github");
    });

    it("is connected when the code host lists an installation", async () => {
      const res = await read(async () => ({ connected: true }));
      expect(res.offers.find((o) => o.key === "github")?.state).toBe(
        "connected"
      );
      expect(res.unavailable).toEqual([]);
    });

    it("is left out of another type's list, and when the caller cannot read the connection", async () => {
      expect(
        (await read(async () => ({ connected: true }), "mail")).offers.map(
          (o) => o.key
        )
      ).not.toContain("github");
      expect((await read(undefined)).offers.map((o) => o.key)).not.toContain(
        "github"
      );
    });

    it("a failed read still offers it, and names the place that failed", async () => {
      const res = await read(async () => {
        throw new Error("cp down");
      });
      expect(res.offers.find((o) => o.key === "github")?.state).toBe(
        "installed"
      );
      expect(res.unavailable).toContain("providers");
    });
  });
});

describe("connectors.intakeOffers, record kinds", () => {
  const tunes = () =>
    install({
      name: "Tunes",
      templateKey: "tunes",
      tool: "tunes",
      kinds: {
        "record.playlist": {},
        "record.track": { enabled: false },
        "record.album": { enabled: true },
      },
    });
  const books = () =>
    install({
      name: "Books",
      templateKey: "books",
      tool: "books",
      kinds: { "record.book": {} },
    });

  it("each offer carries the kinds its enabled record keys declare", async () => {
    await tunes();
    const res = await offersOf("record");
    // jsonb keeps no key order: compared sorted.
    expect(
      res.offers.find((o) => o.packageSlug === "tunes")?.recordKinds.sort()
    ).toEqual(["album", "playlist"]);
    const all = await offersOf();
    expect(
      all.offers.find((o) => o.packageSlug === "cal-com")?.recordKinds
    ).toEqual([]);
  });

  it("record.<kind> returns only the offers that bring that kind", async () => {
    await tunes();
    await books();
    const res = await offersOf("record.playlist");
    expect(res.intake).toBe("record");
    expect(res.offers.map((o) => o.packageSlug)).toEqual(["tunes"]);
    // A switched-off key brings nothing.
    expect((await offersOf("record.track")).offers).toEqual([]);
  });
});
