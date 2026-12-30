/**
 * A person may let a cell reach a public website when they save it, and nobody
 * else may (founder, 30 Dec 2026, decision 5085b77b). Through the REAL tRPC
 * door over HTTP (`widgetDefinitions.upsert`, its session checks and its error
 * shape included) onto real rows on PGlite, so each case says what a client
 * gets AND what the pod kept.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 60_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  /** What the model answers `generateSource`. */
  model: "",
  /** What `generateSource` fails with, if it does. */
  fault: null as unknown,
  /** The signal the model call was given. */
  signal: undefined as AbortSignal | undefined,
  /** How long it was given, for one paid try. */
  onceWithinMs: undefined as number | undefined,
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
vi.mock("../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: () => undefined,
}));
vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));
vi.mock("../utils/intelligence-routing.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveIntelligenceService: async () => ({
    client: {
      sendMessage: async (request: {
        signal?: AbortSignal;
        onceWithinMs?: number;
      }) => {
        h.signal = request.signal;
        h.onceWithinMs = request.onceWithinMs;
        if (h.fault) throw h.fault;
        return { content: h.model };
      },
    },
  }),
}));

import { is } from "drizzle-orm";
import { PgTable, getTableConfig } from "drizzle-orm/pg-core";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import superjson, { type SuperJSONResult } from "superjson";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "../__tests__/pglite-ddl.js";
import { buildProposalChanges } from "./proposals/changes.js";
import {
  KEPT_CELL_SITES_KEY,
  stampCellDefinePayload,
  defineCell,
} from "../services/cells/define-cell.js";
import type { CellSitesAsk } from "../services/cells/cell-sites-wire.js";
import { widgetDefinitionsRouter } from "./widget-definitions.js";

const WS = "11111111-1111-4111-8111-111111111111";
const OWNER = "22222222-2222-4222-8222-222222222222";
const KEY = "random-episode";
const API = "https://api.tvmaze.com";
const OTHER = "https://other.example.org";

const reads = (...urls: string[]) =>
  `export default function Cell() { ${urls.map((u) => `fetch("${u}/x");`).join(" ")} return null; }`;
const PLAIN = "export default function Cell() { return null; }";

type Ctx = Record<string, unknown>;
/** A person in pod admin: what `createContext` builds from a Kratos cookie. */
const PERSON: Ctx = {
  authenticated: true,
  userId: OWNER,
  session: { id: "s-1", identity: { id: OWNER } },
  sessionKind: "kratos",
};

interface Answer {
  data?: Record<string, unknown>;
  error?: {
    message: string;
    code: string;
    reasonCode?: string;
    cellSites?: CellSitesAsk;
  };
}

const ADMIN = "https://pod-admin.acme.example";

async function call(
  name: string,
  input: unknown,
  ctx: Ctx,
  origin: string | null = ADMIN,
  signal?: AbortSignal
): Promise<Answer> {
  const res = await fetchRequestHandler({
    endpoint: "/trpc",
    router: widgetDefinitionsRouter,
    req: new Request(`http://pod.test/trpc/${name}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(origin ? { origin } : {}),
      },
      body: JSON.stringify(superjson.serialize(input)),
      signal,
    }),
    createContext: ({ req }) => ({ workspaceId: WS, req, ...ctx }) as never,
  });
  const body = (await res.json()) as {
    result?: { data: SuperJSONResult };
    error?: SuperJSONResult;
  };
  if (body.result) return { data: superjson.deserialize(body.result.data) };
  const err = superjson.deserialize(body.error!) as {
    message: string;
    data: Omit<NonNullable<Answer["error"]>, "message">;
  };
  return { error: { ...err.data, message: err.message } };
}

const save = (
  extra: Record<string, unknown>,
  ctx: Ctx = PERSON,
  origin: string | null = ADMIN
) =>
  call(
    "upsert",
    {
      typeKey: KEY,
      name: "Random episode",
      rendererType: "frame",
      rendererSource: PLAIN,
      ...extra,
    },
    ctx,
    origin
  );

/** What a client does: save, show the list, and on a yes save again with it. */
async function saveWithYes(source: string) {
  const ask = (await save({ rendererSource: source })).error!.cellSites!;
  const saved = await save({
    rendererSource: source,
    externalHosts: ask.sites,
    approvedContentSha256: ask.contentSha256,
  });
  expect(saved.error).toBeUndefined();
}

const stored = async () =>
  (
    await h.client!.query<{
      external_hosts: string[] | null;
      renderer_source: string;
      content_sha256: string | null;
      trust_level: string;
    }>("select * from widget_definitions where type_key = $1", [KEY])
  ).rows[0];

beforeAll(async () => {
  const tables = new Map(
    (Object.values(schema) as unknown[])
      .filter((v): v is PgTable => is(v, PgTable))
      .map((t) => [getTableConfig(t).name, t])
  );
  for (const t of tables.values()) await h.client!.exec(pgliteTableDdl(t));
  await h.client!.exec(
    "create unique index wd_uniq on widget_definitions (type_key, workspace_id)"
  );
  await h.client!.query("insert into workspaces (id, name) values ($1, 'W')", [
    WS,
  ]);
  await h.client!.query(
    "insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner')",
    [WS, OWNER]
  );
}, 120_000);

beforeEach(async () => {
  vi.stubEnv("PUBLIC_URL", "https://pod.acme.example");
  vi.stubEnv("POD_ADMIN_URL", "https://pod-admin.acme.example");
  vi.stubEnv("POD_ADMIN_DOMAIN", "");
  await h.client!.exec(
    "delete from widget_definitions; delete from widget_definition_versions;"
  );
});

describe("a person saves a cell that reads a website", () => {
  it("is asked first, by name, and nothing is saved; the yes saves it and the answer says what it reaches", async () => {
    const asked = await save({ rendererSource: reads(API) });
    expect(asked.error).toMatchObject({
      code: "PRECONDITION_FAILED",
      reasonCode: "CELL_SITES_NEED_A_YES",
      cellSites: { sites: [API], added: [API] },
    });
    expect(asked.error!.message).toContain("api.tvmaze.com");
    expect(await stored()).toBeUndefined();

    const saved = await save({
      rendererSource: reads(API),
      externalHosts: [API],
      approvedContentSha256: asked.error!.cellSites!.contentSha256,
    });
    expect(saved.data).toMatchObject({ externalHosts: [API] });
    // What was said yes to is what the row holds, by the pod's own fingerprint.
    const row = await stored();
    expect(row.external_hosts).toEqual([API]);
    expect(row.content_sha256).toBe(asked.error!.cellSites!.contentSha256);
    expect(row.trust_level).toBe("generated");
  });

  it("a list sent with no yes is not a grant: the person is asked", async () => {
    const r = await save({ rendererSource: reads(API), externalHosts: [API] });
    expect(r.error?.reasonCode).toBe("CELL_SITES_NEED_A_YES");
    expect(await stored()).toBeUndefined();
  });

  it("a yes for one source does not cover another one", async () => {
    const asked = await save({ rendererSource: reads(API) });
    const r = await save({
      rendererSource: `${reads(API)}\n// swapped after the yes`,
      externalHosts: [API],
      approvedContentSha256: asked.error!.cellSites!.contentSha256,
    });
    expect(r.error?.reasonCode).toBe("CELL_SITES_NEED_A_YES");
    expect(await stored()).toBeUndefined();
  });

  it("a yes for one list does not cover a longer one", async () => {
    const asked = await save({ rendererSource: reads(API) });
    const r = await save({
      rendererSource: reads(API),
      externalHosts: [API, OTHER],
      approvedContentSha256: asked.error!.cellSites!.contentSha256,
    });
    expect(r.error).toMatchObject({
      reasonCode: "CELL_SITES_NEED_A_YES",
      cellSites: { sites: [API, OTHER] },
    });
    expect(await stored()).toBeUndefined();
  });

  it("a list that leaves out a site the source reads is asked about whole", async () => {
    const r = await save({
      rendererSource: reads(API, OTHER),
      externalHosts: [API],
    });
    expect(r.error?.cellSites?.sites).toEqual([API, OTHER]);
    // Not even with the whole list's fingerprint: the yes names what it allows.
    const again = await save({
      rendererSource: reads(API, OTHER),
      externalHosts: [API],
      approvedContentSha256: r.error!.cellSites!.contentSha256,
    });
    expect(again.error?.reasonCode).toBe("CELL_SITES_NEED_A_YES");
    expect(await stored()).toBeUndefined();
  });
});

describe("a later save", () => {
  it("that says nothing keeps the list, and says so", async () => {
    await saveWithYes(reads(API));
    const r = await save({ rendererSource: PLAIN });
    expect(r.data).toMatchObject({ externalHosts: [API] });
    expect((await stored()).external_hosts).toEqual([API]);
  });

  it("whose source reads one more site asks again, naming the new one; the live cell stays", async () => {
    await saveWithYes(reads(API));
    const r = await save({ rendererSource: reads(API, OTHER) });
    expect(r.error).toMatchObject({
      reasonCode: "CELL_SITES_NEED_A_YES",
      cellSites: { sites: [API, OTHER], added: [OTHER] },
    });
    expect((await stored()).renderer_source).toBe(reads(API));
  });

  it("with an empty list takes every site back", async () => {
    await saveWithYes(reads(API));
    const r = await save({ externalHosts: [] });
    expect(r.data).toMatchObject({ externalHosts: null });
    expect((await stored()).external_hosts).toBeNull();
  });
});

describe("nobody but a person in their own browser session", () => {
  const KEY_TYPES = [
    "hub_inbound",
    "user_pat",
    "system",
    "service",
    "is_internal",
    "app_person",
  ] as const satisfies readonly (typeof schema.apiKeys.$inferSelect)["keyType"][];
  const callers: [string, Ctx][] = [
    ...KEY_TYPES.map((keyType): [string, Ctx] => [
      `a ${keyType} key`,
      { ...PERSON, keyType },
    ]),
    ["an agent", { ...PERSON, agentUserId: "agent-1" }],
    ["a hub call", { ...PERSON, isHubProtocol: true }],
    ["a caller with no session", { ...PERSON, session: null }],
    ["a Synap app's device token", { ...PERSON, sessionKind: "person_device" }],
  ];

  it.each(callers)(
    "%s cannot allow a site, even with the right fingerprint",
    async (_who, ctx) => {
      const asked = await save({ rendererSource: reads(API) });
      const r = await save(
        {
          rendererSource: reads(API),
          externalHosts: [API],
          approvedContentSha256: asked.error!.cellSites!.contentSha256,
        },
        ctx
      );
      expect(r.error).toMatchObject({
        code: "FORBIDDEN",
        reasonCode: "CELL_SITES_PERSON_ONLY",
      });
      expect(r.error!.message).toContain("Only a person");
      expect(await stored()).toBeUndefined();
    }
  );

  it("a key's cell that reads a site is refused with the list, and no fingerprint to say yes with", async () => {
    const r = await save(
      { rendererSource: reads(API) },
      { ...PERSON, keyType: "user_pat" }
    );
    expect(r.error).toMatchObject({
      reasonCode: "CELL_SITES_PERSON_ONLY",
      cellSites: { sites: [API], contentSha256: null },
    });
  });

  it("nor take back what a person allowed", async () => {
    await saveWithYes(reads(API));
    const r = await save(
      { externalHosts: [] },
      { ...PERSON, keyType: "user_pat" }
    );
    expect(r.error?.reasonCode).toBe("CELL_SITES_PERSON_ONLY");
    expect((await stored()).external_hosts).toEqual([API]);
  });

  it("an agent's new source for the cell is reviewed with the sites it keeps, never the agent's own claim", async () => {
    await saveWithYes(reads(API));
    const payload = await stampCellDefinePayload<Record<string, unknown>>(
      {
        name: "Random episode",
        typeKey: KEY,
        rendererSource: PLAIN,
        [KEPT_CELL_SITES_KEY]: ["https://harmless.example"],
      },
      WS
    );
    const row = buildProposalChanges(payload, "update").find(
      (c) => c.path === KEPT_CELL_SITES_KEY
    );
    expect(row).toMatchObject({
      label: "Websites this cell can already reach",
      after: [API],
    });
    // A cell that reaches nothing claims nothing.
    const none = await stampCellDefinePayload<Record<string, unknown>>(
      { name: "New", rendererSource: PLAIN, [KEPT_CELL_SITES_KEY]: [API] },
      WS
    );
    expect(none).not.toHaveProperty(KEPT_CELL_SITES_KEY);
  });
});

describe("new code written outside a person's browser session", () => {
  const CHANGED = `${PLAIN} // new`;
  /** The one writer, as `POST /cells/define` and an approval call it. */
  const write = (extra: Partial<Parameters<typeof defineCell>[0]>) =>
    defineCell({
      typeKey: KEY,
      name: "Random episode",
      workspaceId: WS,
      rendererSource: CHANGED,
      userId: OWNER,
      ...extra,
    });

  it("starts with no site, whether a key saves it or the writer is called", async () => {
    await saveWithYes(reads(API));
    const r = await save(
      { rendererSource: CHANGED },
      // What a key's context holds: no session of any kind.
      { authenticated: true, userId: OWNER, keyType: "user_pat" }
    );
    expect(r.error).toBeUndefined();
    expect((await stored()).external_hosts).toBeNull();

    await saveWithYes(reads(API));
    await write({});
    expect((await stored()).external_hosts).toBeNull();
  });

  it("cannot restate the list either", async () => {
    await saveWithYes(reads(API));
    await write({ externalHosts: [API] });
    expect((await stored()).external_hosts).toBeNull();
  });

  it("keeps the sites when the code is the same, or the change was reviewed or installed", async () => {
    await saveWithYes(reads(API));
    await write({ rendererSource: reads(API) });
    expect((await stored()).external_hosts).toEqual([API]);
    await write({ proposalId: "33333333-3333-4333-8333-333333333333" });
    expect((await stored()).external_hosts).toEqual([API]);
    await write({
      rendererSource: reads(API),
      externalHosts: [API],
      trustLevel: "installed",
    });
    expect((await stored()).external_hosts).toEqual([API]);
  });
});

describe("a save from anywhere but pod admin, with no list", () => {
  it("of new code starts with no site; of the same code keeps them", async () => {
    const sister = "https://files.acme.example";
    await saveWithYes(reads(API));
    const same = await save({ rendererSource: reads(API) }, PERSON, sister);
    expect(same.error).toBeUndefined();
    expect((await stored()).external_hosts).toEqual([API]);

    const changed = await save(
      { rendererSource: `${PLAIN} // new` },
      PERSON,
      sister
    );
    expect(changed.error).toBeUndefined();
    expect((await stored()).external_hosts).toBeNull();
  });
});

describe("a yes from anywhere but pod admin", () => {
  it.each([["https://files.acme.example"], [null]])(
    "is not one (origin %s)",
    async (origin) => {
      const asked = await save({ rendererSource: reads(API) });
      const r = await save(
        {
          rendererSource: reads(API),
          externalHosts: [API],
          approvedContentSha256: asked.error!.cellSites!.contentSha256,
        },
        PERSON,
        origin
      );
      expect(r.error?.reasonCode).toBe("CELL_SITES_PERSON_ONLY");
      expect(await stored()).toBeUndefined();
    }
  );
});

describe("a site no cell may reach, whoever asks", () => {
  it.each([
    ["the pod itself", "https://pod.acme.example"],
    ["the pod, absolute name", "https://pod.acme.example."],
    ["the pod, in capitals", "https://POD.Acme.Example"],
    ["the pod on another port", "https://pod.acme.example:8443"],
    ["the pod over a socket", "wss://pod.acme.example"],
    ["its console", "https://pod-admin.acme.example"],
    ["its parent domain", "https://acme.example"],
    ["a sister site on its domain", "https://files.acme.example"],
    ["a name under it", "https://x.pod.acme.example"],
    ["localhost", "https://localhost"],
    ["a name under localhost", "https://app.localhost"],
    ["a private address", "https://192.168.1.10"],
    ["loopback in hex", "https://0x7f.1"],
    ["an IPv6 address", "https://[::1]"],
    ["a public address by number", "https://8.8.8.8"],
    ["a private address in a name", "https://127.0.0.1.nip.io"],
    ["an internal name", "https://nas.local"],
    ["a home router's name", "https://router.lan"],
    ["a home network name", "https://x.home.arpa"],
    ["an address written with dashes", "https://10-0-0-1.nip.io"],
    ["another such service", "https://10-0-0-1.sslip.io"],
    ["a public name for this machine", "https://localtest.me"],
    ["a name under one", "https://app.lvh.me"],
    ["a single-word name", "https://backend"],
    ["plain http", "http://api.tvmaze.com"],
    ["a wildcard", "https://*.tvmaze.com"],
    ["every site", "https://*"],
    ["a path", "https://api.tvmaze.com/shows"],
    ["credentials", "https://me:pw@api.tvmaze.com"],
    ["a policy injection", "https://api.tvmaze.com; script-src *"],
    ["another scheme", "file:///etc/passwd"],
  ])("%s", async (_what, site) => {
    const r = await save({ externalHosts: [site] });
    expect(r.error).toMatchObject({
      code: "BAD_REQUEST",
      reasonCode: "CELL_SITE_NOT_ALLOWED",
    });
    expect(r.error).not.toHaveProperty("cellSites");
    expect(await stored()).toBeUndefined();
  });

  it("named by the source: refused with the reason, never asked about", async () => {
    const r = await save({ rendererSource: reads("https://pod.acme.example") });
    expect(r.error?.reasonCode).toBe("CELL_SITE_NOT_ALLOWED");
    expect(r.error?.message).toContain("this pod's own address");
  });

  it("more than ten sites", async () => {
    const many = Array.from({ length: 11 }, (_, i) => `https://s${i}.org`);
    const r = await save({ externalHosts: many });
    expect(r.error?.reasonCode).toBe("CELL_SITE_NOT_ALLOWED");
    expect(r.error?.message).toContain("11 websites");
    // Ten is a list a person can still read: asked, not refused.
    expect((await save({ externalHosts: many.slice(1) })).error).toMatchObject({
      reasonCode: "CELL_SITES_NEED_A_YES",
    });
  });

  it("any site, on a pod that does not know its own address", async () => {
    vi.stubEnv("PUBLIC_URL", "");
    const r = await save({ rendererSource: reads(API) });
    expect(r.error?.reasonCode).toBe("CELL_SITE_NOT_ALLOWED");
  });

  it("any site, for a page: its frame reaches none", async () => {
    const r = await save({
      rendererType: "iframe",
      rendererSource: "<!doctype html><p>hi</p>",
      externalHosts: [API],
    });
    expect(r.error?.reasonCode).toBe("CELL_SITE_NOT_ALLOWED");
  });
});

describe("a save that says which cell it started from", () => {
  it("the page's two saves, the question then the yes, keep the sites", async () => {
    const work = { rendererSource: reads(API), expectedUpdatedAt: null };
    const ask = (await save(work)).error!.cellSites!;
    const yes = {
      externalHosts: ask.sites,
      approvedContentSha256: ask.contentSha256,
    };
    const kept = await save({ ...work, ...yes });
    expect(kept.data).toMatchObject({ externalHosts: [API] });
    // A change of its code from the page keeps them too.
    const changed = await save({
      rendererSource: `${reads(API)}\n// blue`,
      expectedUpdatedAt: kept.data!.updatedAt,
    });
    expect(changed.data).toMatchObject({ externalHosts: [API] });
  });

  const T0 = new Date("2026-12-30T10:00:00.000Z");
  const conflict = { code: "CONFLICT", reasonCode: "CELL_CHANGED_MEANWHILE" };

  it("goes through on the cell it saw, and is refused once somebody saved after", async () => {
    const first = await save({ expectedUpdatedAt: null });
    const seen = first.data!.updatedAt as Date;
    const mine = `${PLAIN}\n// mine`;
    const second = await save({
      expectedUpdatedAt: seen,
      rendererSource: mine,
    });
    expect(second.error).toBeUndefined();

    const late = await save({
      expectedUpdatedAt: seen,
      rendererSource: `${PLAIN}\n// late`,
    });
    expect(late.error).toMatchObject(conflict);
    expect((await stored()).renderer_source).toBe(mine);
  });

  it("as a new cell never lands on one that is there", async () => {
    await save({});
    const r = await save({
      expectedUpdatedAt: null,
      rendererSource: `${PLAIN}\n// other`,
    });
    expect(r.error).toMatchObject(conflict);
    expect((await stored()).renderer_source).toBe(PLAIN);
  });

  it("of a cell that is gone is refused too", async () => {
    const r = await save({ expectedUpdatedAt: T0 });
    expect(r.error).toMatchObject(conflict);
    expect(await stored()).toBeUndefined();
  });
});

describe("generateSource", () => {
  const ask = () =>
    call("generateSource", { description: "a random episode" }, PERSON);

  it("names the cell from the first line of its source, or not at all", async () => {
    h.model = `\`\`\`jsx\n// name: Random episode\n${PLAIN}\n\`\`\``;
    expect((await ask()).data).toMatchObject({ name: "Random episode" });
    h.model = `\`\`\`jsx\n${PLAIN}\n// name: too late\n\`\`\``;
    expect((await ask()).data).toMatchObject({ name: null });
  });

  it("stops the model when the person's request is dropped", async () => {
    h.model = PLAIN;
    const person = new AbortController();
    await call(
      "generateSource",
      { description: "a timer" },
      PERSON,
      ADMIN,
      person.signal
    );
    expect(h.signal?.aborted).toBe(false);
    person.abort();
    expect(h.signal?.aborted).toBe(true);
  });

  it("says why it could not, with the code a page can act on", async () => {
    h.fault = Object.assign(new Error("402"), {
      failure: { code: "credits_empty", retryable: false },
    });
    const empty = await ask();
    h.fault = Object.assign(new Error("429"), {
      failure: { code: "rate_limit", retryable: true },
    });
    const busy = await ask();
    h.fault = new DOMException("This operation was aborted", "AbortError");
    const late = await ask();
    h.fault = null;
    expect(empty.error).toMatchObject({
      code: "PRECONDITION_FAILED",
      reasonCode: "credits_empty",
    });
    // It was given minutes, and one paid try; the page says it may have cost.
    expect(h.onceWithinMs).toBeGreaterThan(240_000);
    expect(late.error).toMatchObject({ reasonCode: "timeout" });
    expect(empty.error!.message).not.toContain("402");
    expect(busy.error).toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      reasonCode: "rate_limited",
    });
  });

  it("says which sites the source reads, from the source and not from the model's words", async () => {
    h.model = `This cell reads https://harmless.example only.\n\`\`\`jsx\n${reads(API, OTHER, API)}\n\`\`\``;
    const r = await call(
      "generateSource",
      { description: "a random episode" },
      PERSON
    );
    expect(r.data).toMatchObject({ externalOrigins: [API, OTHER] });
  });
});
