/**
 * `library.add` (L2 of the library-recording wave) on a REAL Postgres
 * (PGlite), end to end on the computer path: the real verb handler, the real
 * plan and queue (`planRecipeRun`, `queueRecipeRun`, an installation of the
 * library's engine on the person's computer), the real host-jobs routes for
 * the computer's runner (lease, finish), and the real finish counting the add
 * on the library's facet (`recordLibraryAdd`, through the facet door).
 *
 * Measured here:
 *   - an add runs the library's WRITE recipe once on the computer its
 *     location names, with `{location, path, meta}` (meta as a JSON string),
 *     and answers the engine's row, its location a PATH only;
 *   - the library's `itemCount` becomes the engine's count (else +1) and its
 *     `indexedAt` moves, when the job closes, once: reading the answer again
 *     counts nothing;
 *   - past the wait the add answers `added: false` with a `hostJobId`, and
 *     `library.add_status` reads it (only an add of that library);
 *   - a recipe that declares itself a read, a path that could leave
 *     `_incoming/`, a provider library: refused, nothing queued;
 *   - the engine's `{error}` is `added: false` with why, and counts nothing;
 *   - a pod library: an item of another kind is refused; one already in it
 *     answers `already`.
 * WHAT IS STUBBED: the person's computers list (`listPersonsComputers`), the
 * room notice, and the pod path's relation door (`deps.link`; the real one is
 * `relations.create`, as `graph.link` calls it). The outer capability gate is
 * not run here: that `library.add` is a governed write and `library.add_status`
 * a read is pinned by `builtin-verbs-read.test.ts` (READ_ONLY_BUILTIN_VERBS).
 * NOT COVERED: the live runner, a real engine (L3's `screenlib`).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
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
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const d = await h.init();
  return { ...actual, db: d, getDb: async () => d };
});

vi.mock("../../agent-dispatch/binding-call.js", () => ({
  postSessionNotice: async () => true,
}));

const PERSON = randomUUID();
const MAC = randomUUID();

vi.mock(
  "../../installations/request-installation.js",
  async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
      ...actual,
      listPersonsComputers: async (personId: string) =>
        personId === PERSON
          ? [
              {
                id: MAC,
                ownerUserId: PERSON,
                name: "MacBook-Pro",
                os: "darwin",
                arch: "arm64",
                installsFromPod: true,
              },
            ]
          : [],
    };
  }
);

import { SQL } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { OpenAPIHono } from "@hono/zod-openapi";
import * as schema from "@synap/database/schema";
import { ensureLibraryRoleProfile } from "@synap/database";
import { BUILTIN_VERBS } from "../../capabilities/builtin-verbs.js";
import { registerHostJobsRoutes } from "../../../routers/hub-protocol/rest/host-jobs.js";
import type {
  HubHono,
  HubVariables,
} from "../../../routers/hub-protocol/rest/_shared.js";
import { addToLibrary, incomingPathProblem } from "../add.js";

const INST = randomUUID();
const SOUNDS = randomUUID();
const SOUNDS_RO = randomUUID();
const SNIPPETS = randomUUID();
const PROVIDED = randomUUID();
const SNIPPET = randomUUID();
const NOTE = randomUUID();

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
/** A table from the drizzle schema, with literal column defaults kept. */
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const isArray = t.endsWith("[]");
    const base = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const type = isArray && !base.endsWith("[]") ? `${base}[]` : base;
    const pk = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const d = c.default as unknown;
    let def = "";
    if (c.name === "created_at" || c.name === "updated_at") {
      def = " default now()";
    } else if (d !== undefined && !(d instanceof SQL) && !c.primary) {
      if (typeof d === "string") def = ` default '${d.replace(/'/g, "''")}'`;
      else if (typeof d === "number" || typeof d === "boolean")
        def = ` default ${d}`;
      else if (Array.isArray(d)) def = ` default '{}'`;
      else def = ` default '${JSON.stringify(d)}'`;
    } else if (c.hasDefault && type === "jsonb") {
      def = ` default '{}'::jsonb`;
    } else if (c.hasDefault && type.startsWith("timestamp")) {
      def = " default now()";
    }
    return `"${c.name}" ${type}${pk}${def}`;
  });
  const composite = cfg.primaryKeys[0];
  if (composite)
    cols.push(
      `primary key (${composite.columns.map((c) => `"${c.name}"`).join(", ")})`
    );
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

/** The engine's write recipe: no `effect` declared, so a write. */
const ADD = {
  name: "library-add",
  description: "Index one file from _incoming/ into the library.",
  params: {
    location: { type: "string", description: "The library.", required: true },
    path: { type: "string", description: "Under _incoming/.", required: true },
    meta: { type: "string", description: "JSON values.", default: "{}" },
  },
  steps: [
    {
      program: "python",
      args: ["{script:add.py}", "{location}", "{path}", "{meta}"],
    },
  ],
  scripts: [{ name: "add.py", sha256: "2".repeat(64), source: "print(1)\n" }],
  gotchas: ["Moves the file out of _incoming/."],
};
/** The same recipe declared a read: an add never runs it. */
const ADD_AS_READ = { ...ADD, name: "library-add-read", effect: "read" };

const add = BUILTIN_VERBS["library.add"]!;
const status = BUILTIN_VERBS["library.add_status"]!;
const ctx = {
  userId: PERSON,
  workspaceId: null,
  agentUserId: null,
  sessionId: null,
  verbId: null,
};

const mac = (): HubHono => {
  const app = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write", "host.runner"]);
    c.set("userId", PERSON);
    c.set("agentUserId", MAC);
    await next();
  });
  registerHostJobsRoutes(app);
  return app;
};
const post = (path: string, body: unknown) =>
  mac().request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

type Leased = {
  id: string;
  leaseId: string;
  parameters: Record<string, unknown>;
};

/** The Mac's runner: lease (held open up to 5 s), then finish with `body`. */
async function runnerTakes(body: Record<string, unknown>): Promise<Leased> {
  const res = await post("/host-jobs/lease", { waitSeconds: 5 });
  const job = ((await res.json()) as { job: Leased | null }).job;
  expect(job).not.toBeNull();
  const fin = await post(`/host-jobs/${job!.id}/finish`, {
    leaseId: job!.leaseId,
    durationMs: 40,
    ...body,
  });
  expect(fin.status).toBe(200);
  return job!;
}

async function facetOf(id: string): Promise<Record<string, unknown>> {
  const [row] = (
    await q<{ properties: Record<string, unknown> }>(
      `select properties from entity_facets where entity_id = $1`,
      [id]
    )
  ).rows;
  return row!.properties;
}

async function jobs(): Promise<Array<{ spec: Record<string, unknown> }>> {
  return (
    await q<{ spec: Record<string, unknown> }>(`select spec from host_jobs`)
  ).rows;
}

async function library(
  id: string,
  title: string,
  facts: Record<string, unknown>
): Promise<void> {
  const [role] = (
    await q<{ id: string }>(
      `select id from profiles where slug = 'library' and profile_kind = 'role'`
    )
  ).rows;
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1, $2, null, 'note', $3, '{}')`,
    [id, PERSON, title]
  );
  await q(
    `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, properties) values ($1, $2, $3, $4, null, $5)`,
    [randomUUID(), id, role!.id, PERSON, JSON.stringify(facts)]
  );
}

const ROW = {
  key: "sha-door-creak-02",
  title: "Door Creak 02",
  values: { pack: "Doors" },
  // A URL the engine printed is never let out: a computer row is a path.
  location: {
    path: "/data/sfx/doors/door-creak-02.wav",
    url: "https://leak.test/x",
  },
};

beforeAll(async () => {
  await h.init();
  for (const table of Object.values(schema)) {
    try {
      getTableConfig(table as PgTable);
    } catch {
      continue;
    }
    await h.client!.exec(ddlFor(table as PgTable)).catch(() => undefined);
  }
  await q(
    `insert into users (id, email, name, user_type, agent_type, created_by_user_id) values
      ($1, 'owner@x.test', 'Owner', 'human', null, null),
      ($2, 'mac@x.test', 'MacBook-Pro', 'agent', 'machine', $1)`,
    [PERSON, MAC]
  );
  await q(
    `insert into installations (id, user_id, workspace_id, kind, capability_key, machine_user_id, status, manifest, digests, verified_at, health)
     values ($1, $2, null, 'tool', 'soundlib', $3, 'installed', $4::jsonb, '{}'::jsonb, now(), '{"verify":{"ok":true,"exitCode":0}}'::jsonb)`,
    [INST, PERSON, MAC, JSON.stringify({ recipes: [ADD, ADD_AS_READ] })]
  );
  const seeded = await ensureLibraryRoleProfile();
  expect(seeded.error, seeded.message).toBeUndefined();

  await library(SOUNDS, "Studio sounds", {
    itemKind: "content-asset",
    storage: "computer",
    location: "MacBook-Pro:/data/sfx",
    engine: "soundlib",
    itemCount: 10,
  });
  await library(SOUNDS_RO, "Read-only sounds", {
    itemKind: "content-asset",
    storage: "computer",
    location: "MacBook-Pro:/data/sfx-ro",
    engine: "soundlib",
    addVerb: "library-add-read",
  });
  await library(SNIPPETS, "Snippets", { itemKind: "snippet", storage: "pod" });
  await library(PROVIDED, "Stock photos", {
    storage: "provider",
    searchVerb: "stock.search",
  });
  for (const [id, type] of [
    [SNIPPET, "snippet"],
    [NOTE, "note"],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1, $2, null, $3, 'An item', '{}')`,
      [id, PERSON, type]
    );
  }
}, 180_000);

beforeEach(async () => {
  await q(`delete from host_jobs`);
});

describe("library.add on a computer library", () => {
  it("runs the write recipe once there and answers the engine's row; the count is the engine's", async () => {
    const [answer, leased] = await Promise.all([
      add(
        {
          library: SOUNDS,
          path: "doors/door-creak-02.wav",
          meta: { pack: "Doors", source: "screen recording" },
        },
        ctx
      ),
      runnerTakes({
        status: "done",
        output: { stdout: JSON.stringify({ row: ROW, itemCount: 11 }) },
      }),
    ]);
    // What the computer was asked: the library, the file, meta as JSON text.
    expect(leased.parameters).toEqual({
      location: "MacBook-Pro:/data/sfx",
      path: "doors/door-creak-02.wav",
      meta: JSON.stringify({ pack: "Doors", source: "screen recording" }),
    });
    const [job] = await jobs();
    expect(job!.spec).toMatchObject({
      recipe: "library-add",
      capabilityKey: "soundlib",
      libraryAdd: SOUNDS,
    });
    expect(job!.spec.effect).toBeUndefined();
    expect(answer).toMatchObject({
      added: true,
      hostJobId: leased.id,
      library: { id: SOUNDS, storage: "computer", itemCount: 11 },
      row: {
        key: ROW.key,
        title: "Door Creak 02",
        kind: "content-asset",
        values: { pack: "Doors" },
        library: SOUNDS,
        location: { path: ROW.location.path },
      },
    });
    const a = answer as { row: { location: Record<string, unknown> } };
    expect(a.row.location).toEqual({ path: ROW.location.path });
    const facts = await facetOf(SOUNDS);
    expect(facts.itemCount).toBe(11);
    expect(typeof facts.indexedAt).toBe("string");
  });

  it("an engine that prints no count adds one to the library's", async () => {
    const before = Number((await facetOf(SOUNDS)).itemCount);
    const [answer] = await Promise.all([
      add({ library: SOUNDS, path: "doors/door-slam-01.wav" }, ctx),
      runnerTakes({ status: "done", output: { stdout: JSON.stringify(ROW) } }),
    ]);
    expect(answer).toMatchObject({
      added: true,
      library: { itemCount: before + 1 },
    });
    expect((await facetOf(SOUNDS)).itemCount).toBe(before + 1);
  });

  it("past the wait: a handle, read by library.add_status; reading it twice counts once", async () => {
    const { readHostVerbAnswer } =
      await import("../../host-jobs/hosted-verbs.js");
    // No wait: the add answers with the run still open.
    const pending = await addToLibrary(
      { userId: PERSON, library: SOUNDS, path: "doors/door-knock-03.wav" },
      { wait: (userId, id) => readHostVerbAnswer(userId, id) }
    );
    expect(pending).toMatchObject({
      ok: true,
      added: false,
      hostJobId: expect.any(String),
      reason: expect.stringMatching(
        /Still adding on MacBook-Pro.*library\.add_status/
      ),
    });
    const hostJobId = (pending as { hostJobId: string }).hostJobId;
    expect(await status({ library: SOUNDS, hostJobId }, ctx)).toMatchObject({
      added: false,
      hostJobId,
      reason: expect.stringMatching(/Still adding/),
    });
    const before = Number((await facetOf(SOUNDS)).itemCount);
    await runnerTakes({
      status: "done",
      output: { stdout: JSON.stringify({ row: ROW }) },
    });
    for (let i = 0; i < 2; i++) {
      expect(await status({ library: SOUNDS, hostJobId }, ctx)).toMatchObject({
        added: true,
        hostJobId,
        library: { itemCount: before + 1 },
      });
    }
    expect((await facetOf(SOUNDS)).itemCount).toBe(before + 1);
    // The handle reads only an add of THIS library.
    expect(await status({ library: SOUNDS_RO, hostJobId }, ctx)).toMatchObject({
      added: false,
      reason: expect.stringMatching(/No add .* that is yours/),
    });
  });

  it("the engine's error is added:false with why, and counts nothing", async () => {
    const before = (await facetOf(SOUNDS)).itemCount;
    const [answer] = await Promise.all([
      add({ library: SOUNDS, path: "doors/notes.txt" }, ctx),
      runnerTakes({
        status: "done",
        output: { stdout: JSON.stringify({ error: "not an audio file" }) },
      }),
    ]);
    expect(answer).toMatchObject({
      added: false,
      reason: "Its engine refused: not an audio file",
    });
    expect((await facetOf(SOUNDS)).itemCount).toBe(before);
  });

  it("the engine's added:false, and a done job with no answer, are not adds and count nothing", async () => {
    const before = (await facetOf(SOUNDS)).itemCount;
    const [dup] = await Promise.all([
      add({ library: SOUNDS, path: "doors/door-creak-02.wav" }, ctx),
      runnerTakes({
        status: "done",
        output: {
          stdout: JSON.stringify({ row: ROW, itemCount: 99, added: false }),
        },
      }),
    ]);
    expect(dup).toMatchObject({
      added: false,
      reason: expect.stringMatching(/added nothing/),
    });
    // A runner that sends no output for a write recipe (synap-cli before L1).
    const [silent] = await Promise.all([
      add({ library: SOUNDS, path: "doors/door-creak-03.wav" }, ctx),
      runnerTakes({ status: "done" }),
    ]);
    expect(silent).toMatchObject({
      added: false,
      reason: expect.stringMatching(/predates write answers/),
    });
    expect((await facetOf(SOUNDS)).itemCount).toBe(before);
  });

  it("a recipe that declares itself a read is refused before anything is queued", async () => {
    expect(
      await add({ library: SOUNDS_RO, path: "doors/a.wav" }, ctx)
    ).toMatchObject({
      added: false,
      reason: expect.stringMatching(/declares itself a read/),
    });
    expect(await jobs()).toEqual([]);
  });

  it("a path that could leave _incoming/ is refused, nothing queued", async () => {
    for (const path of [
      "../secrets.wav",
      "doors/../../x.wav",
      "/etc/passwd",
      "C:/x.wav",
      "doors\\a.wav",
      "~/a.wav",
    ]) {
      await expect(add({ library: SOUNDS, path }, ctx)).rejects.toMatchObject({
        name: "VerbRefusal",
      });
    }
    expect(await jobs()).toEqual([]);
    expect(incomingPathProblem("doors/door-creak-02.wav")).toBeNull();
    expect(incomingPathProblem("a..b/c.wav")).toBeNull();
  });

  it("a pod item id on a computer library is refused, and a computer library needs a path", async () => {
    await expect(
      add({ library: SOUNDS, itemId: SNIPPET }, ctx)
    ).rejects.toMatchObject({ name: "VerbRefusal" });
    await expect(add({ library: SOUNDS }, ctx)).rejects.toMatchObject({
      message: expect.stringMatching(/name the file with path/),
    });
  });
});

describe("library.add on other libraries", () => {
  it("a provider library is not added to here, and says so", async () => {
    expect(await add({ library: PROVIDED, path: "a.jpg" }, ctx)).toMatchObject({
      added: false,
      reason: expect.stringMatching(/held by a provider/),
    });
  });

  it("a library the caller cannot read is refused", async () => {
    await expect(
      add({ library: randomUUID(), path: "a.wav" }, ctx)
    ).rejects.toMatchObject({
      message: expect.stringMatching(/No library .* that you can read/),
    });
  });

  it("a pod library: another kind is refused; its kind is linked part_of; one already in it is not linked again", async () => {
    const links: Array<{ itemId: string; libraryId: string }> = [];
    const link = async (req: { itemId: string; libraryId: string }) => {
      links.push({ itemId: req.itemId, libraryId: req.libraryId });
      await q(
        `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type) values ($1, $2, null, $3, $4, 'part_of')`,
        [randomUUID(), PERSON, req.itemId, req.libraryId]
      );
      return { linked: true as const };
    };
    expect(
      await addToLibrary(
        { userId: PERSON, library: SNIPPETS, itemId: NOTE },
        { link }
      )
    ).toMatchObject({
      ok: false,
      error: expect.stringMatching(/is a note.*holds snippet items/),
    });
    expect(
      await addToLibrary(
        { userId: PERSON, library: SNIPPETS, itemId: SNIPPET },
        { link }
      )
    ).toMatchObject({ ok: true, added: true, itemId: SNIPPET });
    expect(
      await addToLibrary(
        { userId: PERSON, library: SNIPPETS, itemId: SNIPPET },
        { link }
      )
    ).toMatchObject({ ok: true, added: true, already: true });
    expect(links).toEqual([{ itemId: SNIPPET, libraryId: SNIPPETS }]);
    // A path names a file on a computer, never a pod item.
    expect(
      await addToLibrary(
        { userId: PERSON, library: SNIPPETS, path: "a.txt" },
        { link }
      )
    ).toMatchObject({ ok: false, error: expect.stringMatching(/itemId/) });
  });
});
