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
 *
 * RELAY THROUGH THE POD (wave d7da2a59): `source: { fileId }` queues the add
 * recipe with the pod file as its `file` param, the lease signs it for the
 * runner, and a TEMPORARY one is deleted (entity to the trash, bytes out of
 * storage) once the engine confirmed the row, kept on a refusal, and deleted
 * by the expiry sweep only after 7 days; a recipe with no `file` param, a
 * file that is not the caller's, and a full in-flight bound are refused with
 * nothing queued. Stubbed: object storage (`@synap/storage`: a signed URL
 * and a recorded delete).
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
        // postgres.js's `unsafe`, as the event store calls it, on this
        // PGlite: a relay file's permanent delete appends its events.
        sql: {
          unsafe: async (text: string, params: unknown[] = []) =>
            (await state.client!.query(text, params)).rows,
        },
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

/** Object storage: a signed GET for the lease, and every key deleted. */
const deletedKeys = vi.hoisted(() => [] as string[]);
vi.mock("@synap/storage", () => ({
  storage: {
    getSignedUrl: async (key: string) => `https://storage.test/${key}`,
    delete: async (key: string) => {
      deletedKeys.push(key);
    },
  },
}));

const PERSON = randomUUID();
const MAC = randomUUID();
/** A member of the person's space who may read its library, not edit it. */
const MEMBER = randomUUID();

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
                hostRunnerKey: true,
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
import {
  addToLibrary,
  expireLibraryRelayFiles,
  incomingPathProblem,
  LIBRARY_RELAY_MAX_FILES,
  recordLibraryAdd,
} from "../add.js";
import { libraryAddRefusalAtFiling } from "../../capabilities/builtin-verbs.js";

const INST = randomUUID();
const SOUNDS = randomUUID();
const SOUNDS_RO = randomUUID();
const SNIPPETS = randomUUID();
const PROVIDED = randomUUID();
const SNIPPET = randomUUID();
const NOTE = randomUUID();
const SPACE = randomUUID();
const SPACE_SOUNDS = randomUUID();
const UNINSTALLED = randomUUID();
const SOUNDS_SILENT = randomUUID();
/** A screen library whose add recipe takes a pod file (`file`). */
const CLIPS = randomUUID();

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
  // The runner sends what it prints back to the pod (synap-cli #135).
  answer: "json",
};
/** The add recipe of an engine fed through the pod: the clip is a pod file. */
const ADD_FILE = {
  name: "library-add-file",
  description: "Index one clip the runner downloaded into the library.",
  params: {
    location: { type: "string", description: "The library.", required: true },
    file: { type: "file", description: "The clip.", required: true },
    meta: { type: "string", description: "JSON values.", default: "{}" },
  },
  steps: [
    {
      program: "python",
      args: ["{script:add.py}", "{location}", "{file}", "{meta}"],
    },
  ],
  scripts: [{ name: "add.py", sha256: "3".repeat(64), source: "print(1)\n" }],
  gotchas: ["Moves the clip into the library."],
  answer: "json",
};
/** The same recipe declared a read: an add never runs it. */
const ADD_AS_READ = { ...ADD, name: "library-add-read", effect: "read" };
/** A write that does not send back what it prints: an add can never be confirmed. */
const { answer: _answer, ...ADD_SILENT_BASE } = ADD;
const ADD_SILENT = { ...ADD_SILENT_BASE, name: "library-add-silent" };

const add = BUILTIN_VERBS["library.add"]!;
const status = BUILTIN_VERBS["library.add_status"]!;
const ctx = {
  userId: PERSON,
  workspaceId: null,
  agentUserId: null,
  sessionId: null,
  verbId: null,
};

/** A refusal (`verb-refusal.ts`): its code and retry class. */
const refusal = (code: string, errorClass: string, sentence?: RegExp) => ({
  name: "VerbRefusal",
  code,
  errorClass,
  ...(sentence ? { message: expect.stringMatching(sentence) } : {}),
});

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
  facts: Record<string, unknown>,
  workspaceId: string | null = null
): Promise<void> {
  const [role] = (
    await q<{ id: string }>(
      `select id from profiles where slug = 'library' and profile_kind = 'role'`
    )
  ).rows;
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1, $2, $4, 'note', $3, '{}')`,
    [id, PERSON, title, workspaceId]
  );
  await q(
    `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, properties) values ($1, $2, $3, $4, $6, $5)`,
    [randomUUID(), id, role!.id, PERSON, JSON.stringify(facts), workspaceId]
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
      ($2, 'mac@x.test', 'MacBook-Pro', 'agent', 'machine', $1),
      ($3, 'member@x.test', 'Member', 'human', null, null)`,
    [PERSON, MAC, MEMBER]
  );
  await q(
    `insert into workspaces (id, owner_id, name) values ($1, $2, 'Studio')`,
    [SPACE, PERSON]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner'), ($4, $2, $5, 'viewer')`,
    [randomUUID(), SPACE, PERSON, randomUUID(), MEMBER]
  );
  await q(
    `insert into installations (id, user_id, workspace_id, kind, capability_key, machine_user_id, status, manifest, digests, verified_at, health)
     values ($1, $2, null, 'tool', 'soundlib', $3, 'installed', $4::jsonb, '{}'::jsonb, now(), '{"verify":{"ok":true,"exitCode":0}}'::jsonb)`,
    [
      INST,
      PERSON,
      MAC,
      JSON.stringify({ recipes: [ADD, ADD_AS_READ, ADD_SILENT, ADD_FILE] }),
    ]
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
  await library(
    SPACE_SOUNDS,
    "Studio space sounds",
    {
      itemKind: "content-asset",
      storage: "computer",
      location: "MacBook-Pro:/data/space-sfx",
      engine: "soundlib",
      itemCount: 5,
    },
    SPACE
  );
  await library(SOUNDS_SILENT, "Silent sounds", {
    itemKind: "content-asset",
    storage: "computer",
    location: "MacBook-Pro:/data/sfx-silent",
    engine: "soundlib",
    addVerb: "library-add-silent",
  });
  await library(UNINSTALLED, "Tape sounds", {
    storage: "computer",
    location: "MacBook-Pro:/data/tape",
    engine: "tapelib",
  });
  await library(CLIPS, "Screen library", {
    itemKind: "content-asset",
    storage: "computer",
    location: "MacBook-Pro:/data/screen-library",
    engine: "soundlib",
    addVerb: "library-add-file",
    itemCount: 0,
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
      // The runner reads it: send the printed JSON back.
      answer: "json",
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
    await expect(
      status({ library: SOUNDS_RO, hostJobId }, ctx)
    ).rejects.toMatchObject(
      refusal("NO_ADD", "target_missing", /No add .* that is yours/)
    );
  });

  it("the engine's error is a refusal with why (an approval is not spent silently), and counts nothing", async () => {
    const before = (await facetOf(SOUNDS)).itemCount;
    await expect(
      Promise.all([
        add({ library: SOUNDS, path: "doors/notes.txt" }, ctx),
        runnerTakes({
          status: "done",
          output: { stdout: JSON.stringify({ error: "not an audio file" }) },
        }),
      ])
    ).rejects.toMatchObject(
      refusal(
        "ENGINE_REFUSED",
        "provider",
        /^Its engine refused: not an audio file$/
      )
    );
    expect((await facetOf(SOUNDS)).itemCount).toBe(before);
  });

  it("a run the computer reports failed is a refusal, and counts nothing", async () => {
    const before = (await facetOf(SOUNDS)).itemCount;
    await expect(
      Promise.all([
        add({ library: SOUNDS, path: "doors/broken.wav" }, ctx),
        runnerTakes({
          status: "failed",
          steps: [{ name: "1. python", ok: false, detail: "index locked" }],
        }),
      ])
    ).rejects.toMatchObject(
      refusal("RECIPE_FAILED", "provider", /Its add failed/)
    );
    expect((await facetOf(SOUNDS)).itemCount).toBe(before);
  });

  it("a finish sent twice counts the add once", async () => {
    const before = Number((await facetOf(SOUNDS)).itemCount);
    const [, leased] = await Promise.all([
      add({ library: SOUNDS, path: "doors/door-creak-04.wav" }, ctx),
      runnerTakes({
        status: "done",
        output: { stdout: JSON.stringify({ row: ROW }) },
      }),
    ]);
    const again = await post(`/host-jobs/${leased.id}/finish`, {
      leaseId: leased.leaseId,
      durationMs: 40,
      status: "done",
      output: { stdout: JSON.stringify({ row: ROW }) },
    });
    expect(again.status).toBe(409);
    expect((await facetOf(SOUNDS)).itemCount).toBe(before + 1);
  });

  it("two adds closing together both count: the increment is one statement", async () => {
    const before = Number((await facetOf(SOUNDS)).itemCount);
    const closed = () =>
      ({
        id: randomUUID(),
        userId: PERSON,
        status: "done",
        spec: { op: "verb", libraryAdd: SOUNDS },
        evidence: { output: { stdout: JSON.stringify({ row: ROW }) } },
      }) as never;
    await Promise.all([recordLibraryAdd(closed()), recordLibraryAdd(closed())]);
    expect((await facetOf(SOUNDS)).itemCount).toBe(before + 2);
  });

  it("re-adding the same bytes answers the existing row as a success; a done job with no answer is a refusal; neither counts", async () => {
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
    // The same bytes again: the engine's existing row, as a success.
    expect(dup).toMatchObject({
      added: true,
      already: true,
      row: { key: ROW.key, location: { path: ROW.location.path } },
    });
    // added:false with no row: an answer (not a refusal), never a success.
    const [bare] = await Promise.all([
      add({ library: SOUNDS, path: "doors/door-creak-05.wav" }, ctx),
      runnerTakes({
        status: "done",
        output: { stdout: JSON.stringify({ added: false, note: "skipped" }) },
      }),
    ]);
    expect(bare).toMatchObject({
      added: false,
      reason: "Its engine added nothing: skipped",
    });
    // A runner that sends no output for a write recipe (synap-cli before L1):
    // never a success.
    await expect(
      Promise.all([
        add({ library: SOUNDS, path: "doors/door-creak-03.wav" }, ctx),
        runnerTakes({ status: "done" }),
      ])
    ).rejects.toMatchObject(
      refusal("NO_ANSWER", "provider", /predates write answers/)
    );
    expect((await facetOf(SOUNDS)).itemCount).toBe(before);
  });

  it("a recipe that declares itself a read is refused before anything is queued", async () => {
    await expect(
      add({ library: SOUNDS_RO, path: "doors/a.wav" }, ctx)
    ).rejects.toMatchObject(
      refusal("NOT_A_WRITE", "validation", /declares itself a read/)
    );
    expect(await jobs()).toEqual([]);
  });

  it("a write recipe that does not send back what it prints is refused, at the run and at filing, before anything is queued", async () => {
    await expect(
      add({ library: SOUNDS_SILENT, path: "doors/a.wav" }, ctx)
    ).rejects.toMatchObject(
      refusal("NO_JSON_ANSWER", "target_missing", /answer: "json"/)
    );
    expect(
      await libraryAddRefusalAtFiling(
        { library: SOUNDS_SILENT, path: "doors/a.wav" },
        ctx as never
      )
    ).toMatchObject({ reasonCode: "NO_JSON_ANSWER" });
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
      "-rf.wav",
      "doors/a\u0007.wav",
      "doors/a\nb.wav",
    ]) {
      await expect(add({ library: SOUNDS, path }, ctx)).rejects.toMatchObject({
        name: "VerbRefusal",
      });
    }
    expect(await jobs()).toEqual([]);
    expect(incomingPathProblem("doors/door-creak-02.wav")).toBeNull();
    expect(incomingPathProblem("a..b/c.wav")).toBeNull();
    expect(incomingPathProblem("doors/a-b.wav")).toBeNull();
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
    await expect(
      add({ library: PROVIDED, path: "a.jpg" }, ctx)
    ).rejects.toMatchObject(
      refusal("PROVIDER_LIBRARY", "validation", /held by a provider/)
    );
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

describe("the write floor, the handle's owner, the filing check", () => {
  const memberCtx = { ...ctx, userId: MEMBER };

  it("a member who can read the library but not edit it is refused at the run: nothing queued, no count moved", async () => {
    const before = (await facetOf(SPACE_SOUNDS)).itemCount;
    await expect(
      add({ library: SPACE_SOUNDS, path: "doors/a.wav" }, memberCtx)
    ).rejects.toMatchObject(
      refusal("NOT_EDITABLE", "permission", /can read .* but not add to it/)
    );
    // At filing it is not refused: a permission is the run's to decide (an
    // "Enable" link would name the wrong fix), and the run refuses it above.
    expect(
      await libraryAddRefusalAtFiling(
        { library: SPACE_SOUNDS, path: "doors/a.wav" },
        memberCtx as never
      )
    ).toBeNull();
    expect(await jobs()).toEqual([]);
    expect((await facetOf(SPACE_SOUNDS)).itemCount).toBe(before);
    // CONTROL: the space's owner adds to it.
    const [answer] = await Promise.all([
      add({ library: SPACE_SOUNDS, path: "doors/b.wav" }, ctx),
      runnerTakes({
        status: "done",
        output: { stdout: JSON.stringify({ row: ROW }) },
      }),
    ]);
    expect(answer).toMatchObject({ added: true, library: { itemCount: 6 } });
  });

  it("library.add_status of another person's add is refused, even in a library they read", async () => {
    const { readHostVerbAnswer } =
      await import("../../host-jobs/hosted-verbs.js");
    const pending = await addToLibrary(
      { userId: PERSON, library: SPACE_SOUNDS, path: "doors/c.wav" },
      { wait: (userId, id) => readHostVerbAnswer(userId, id) }
    );
    const hostJobId = (pending as { hostJobId: string }).hostJobId;
    expect(hostJobId).toEqual(expect.any(String));
    await expect(
      status({ library: SPACE_SOUNDS, hostJobId }, memberCtx)
    ).rejects.toMatchObject(refusal("NO_ADD", "target_missing"));
  });

  it("an agent cannot file an add that can only fail; one that can apply files, and nothing is queued", async () => {
    const at = (params: Record<string, unknown>) =>
      libraryAddRefusalAtFiling(params, ctx as never);
    expect(await at({ library: SOUNDS_RO, path: "a.wav" })).toMatchObject({
      reasonCode: "NOT_A_WRITE",
    });
    expect(await at({ library: UNINSTALLED, path: "a.wav" })).toMatchObject({
      reasonCode: "NOT_INSTALLED",
    });
    expect(await at({ library: PROVIDED, path: "a.wav" })).toMatchObject({
      reasonCode: "PROVIDER_LIBRARY",
    });
    expect(await at({ library: SOUNDS, path: "../a.wav" })).toMatchObject({
      reasonCode: "INVALID",
    });
    expect(await at({ library: SOUNDS, path: "doors/a.wav" })).toBeNull();
    expect(await jobs()).toEqual([]);
  });
});

// ── Relay through the pod: `source: { fileId }` ─────────────────────────────

/** A stored pod file of `owner`: a `file` entity and its document (bytes in storage). */
async function podFile(
  owner: string,
  opts: { size?: number; daysOld?: number } = {}
): Promise<{ id: string; documentId: string; key: string }> {
  const id = randomUUID();
  const documentId = randomUUID();
  const key = `uploads/${owner}/${documentId}.mp4`;
  await q(
    `insert into documents (id, user_id, title, type, storage_key, size, mime_type) values ($1, $2, 'clip.mp4', 'file', $3, $4, 'video/mp4')`,
    [documentId, owner, key, opts.size ?? 1000]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties, document_id, created_at)
     values ($1, $2, null, 'file', 'clip.mp4', '{}', $3, now() - ($4::text || ' days')::interval)`,
    [id, owner, documentId, String(opts.daysOld ?? 0)]
  );
  return { id, documentId, key };
}

async function fileState(f: {
  id: string;
  documentId: string;
}): Promise<{ gone: boolean; bytesKept: boolean }> {
  const [e] = (
    await q<{ id: string }>(`select id from entities where id = $1`, [f.id])
  ).rows;
  const [d] = (
    await q<{ id: string }>(`select id from documents where id = $1`, [
      f.documentId,
    ])
  ).rows;
  // A relay file is deleted permanently (it was only a copy in transit).
  return { gone: !e, bytesKept: !!d };
}

/** The runner: lease (its signed inputs), then finish with `body`. */
async function runnerTakesFile(
  body: Record<string, unknown>
): Promise<
  Leased & { inputs?: Record<string, Array<Record<string, unknown>>> }
> {
  const res = await post("/host-jobs/lease", { waitSeconds: 5 });
  const job = (
    (await res.json()) as {
      job: (Leased & { inputs?: Record<string, never[]> }) | null;
    }
  ).job;
  expect(job).not.toBeNull();
  const fin = await post(`/host-jobs/${job!.id}/finish`, {
    leaseId: job!.leaseId,
    durationMs: 40,
    ...body,
  });
  expect(fin.status).toBe(200);
  return job!;
}

const CLIP_ROW = {
  key: "sha-clip-1",
  title: "Mail, 7 Dec 14:02",
  values: { app: "Mail" },
  location: { path: "/data/screen-library/clips/2026/12/clip-1.mp4" },
};

describe("library.add from a pod file (relay through the pod)", () => {
  it("the recipe receives the pod file as its file param, the lease signs it, and the confirmed row deletes the temporary file", async () => {
    const clip = await podFile(PERSON);
    deletedKeys.length = 0;
    const [answer, leased] = await Promise.all([
      add(
        {
          library: CLIPS,
          source: { fileId: clip.id, temporary: true },
          meta: { startedAt: "2026-12-07T14:02:00Z" },
        },
        ctx
      ),
      runnerTakesFile({
        status: "done",
        output: { stdout: JSON.stringify({ row: CLIP_ROW, itemCount: 1 }) },
      }),
    ]);
    // What the computer was asked: the pod file in the recipe's `file` param.
    expect(leased.parameters).toEqual({
      location: "MacBook-Pro:/data/screen-library",
      file: clip.id,
      meta: JSON.stringify({ startedAt: "2026-12-07T14:02:00Z" }),
    });
    // ...which the lease hands over as a signed download.
    expect(leased.inputs?.file?.[0]).toMatchObject({
      fileEntityId: clip.id,
      url: `https://storage.test/${clip.key}`,
    });
    const [job] = await jobs();
    expect(job!.spec).toMatchObject({
      recipe: "library-add-file",
      libraryAdd: CLIPS,
      relayFile: clip.id,
    });
    expect(answer).toMatchObject({ added: true, library: { itemCount: 1 } });
    expect(await fileState(clip)).toEqual({ gone: true, bytesKept: false });
    expect(deletedKeys).toContain(clip.key);
  });

  it("the same bytes already held confirm the row too: the temporary file goes", async () => {
    const clip = await podFile(PERSON);
    await Promise.all([
      add(
        { library: CLIPS, source: { fileId: clip.id, temporary: true } },
        ctx
      ),
      runnerTakesFile({
        status: "done",
        output: {
          stdout: JSON.stringify({
            added: false,
            note: "same bytes",
            row: CLIP_ROW,
          }),
        },
      }),
    ]);
    expect(await fileState(clip)).toEqual({ gone: true, bytesKept: false });
  });

  it("a refused add keeps the file; the expiry sweep deletes it only after 7 days; a file that is not temporary is never deleted", async () => {
    const refusedClip = await podFile(PERSON);
    await expect(
      Promise.all([
        add(
          {
            library: CLIPS,
            source: { fileId: refusedClip.id, temporary: true },
          },
          ctx
        ),
        runnerTakesFile({
          status: "done",
          output: { stdout: JSON.stringify({ error: "not a video" }) },
        }),
      ])
    ).rejects.toMatchObject(refusal("ENGINE_REFUSED", "provider"));
    expect(await fileState(refusedClip)).toEqual({
      gone: false,
      bytesKept: true,
    });

    // The person's own file, added without `temporary`: kept after the add.
    const kept = await podFile(PERSON, { daysOld: 30 });
    await Promise.all([
      add({ library: CLIPS, source: { fileId: kept.id } }, ctx),
      runnerTakesFile({
        status: "done",
        output: { stdout: JSON.stringify({ row: CLIP_ROW }) },
      }),
    ]);
    expect(await fileState(kept)).toEqual({ gone: false, bytesKept: true });
    const [keptJob] = (
      await q<{ spec: Record<string, unknown> }>(
        `select spec from host_jobs where parameters ->> 'file' = $1`,
        [kept.id]
      )
    ).rows;
    expect(keptJob!.spec.relayFile).toBeUndefined();

    // Fresh: the sweep leaves it.
    expect(await expireLibraryRelayFiles()).toBe(0);
    expect((await fileState(refusedClip)).gone).toBe(false);
    // A delete whose fact cannot be owed deletes nothing: the next sweep will.
    await q(
      `alter table event_outbox add constraint refuse_delete check (type <> 'entity.delete.completed') not valid`
    );
    try {
      expect(
        await expireLibraryRelayFiles(new Date(Date.now() + 8 * 86_400_000))
      ).toBe(0);
    } finally {
      await q(`alter table event_outbox drop constraint refuse_delete`);
    }
    expect(await fileState(refusedClip)).toEqual({
      gone: false,
      bytesKept: true,
    });
    // Eight days later: deleted, and only the relay file.
    expect(
      await expireLibraryRelayFiles(new Date(Date.now() + 8 * 86_400_000))
    ).toBe(1);
    expect(await fileState(refusedClip)).toEqual({
      gone: true,
      bytesKept: false,
    });
    expect(await fileState(kept)).toEqual({ gone: false, bytesKept: true });
  });

  it("the expiry never takes a file whose add is still open, however old the file", async () => {
    const { readHostVerbAnswer } =
      await import("../../host-jobs/hosted-verbs.js");
    // Stored a month ago; its add is queued now and no computer took it yet.
    const clip = await podFile(PERSON, { daysOld: 30 });
    const pending = await addToLibrary(
      {
        userId: PERSON,
        library: CLIPS,
        source: { fileId: clip.id, temporary: true },
      },
      { wait: (userId, id) => readHostVerbAnswer(userId, id) }
    );
    expect(pending).toMatchObject({ ok: true, added: false });
    // Counted from the add, not the file: nothing is due today...
    expect(await expireLibraryRelayFiles()).toBe(0);
    // ...and an add still open is never swept, even past its expiry.
    expect(
      await expireLibraryRelayFiles(new Date(Date.now() + 8 * 86_400_000))
    ).toBe(0);
    expect(await fileState(clip)).toEqual({ gone: false, bytesKept: true });
  });

  it("a file the person's latest add kept (not temporary) is never swept", async () => {
    const clip = await podFile(PERSON);
    await expect(
      Promise.all([
        add(
          { library: CLIPS, source: { fileId: clip.id, temporary: true } },
          ctx
        ),
        runnerTakesFile({
          status: "done",
          output: { stdout: JSON.stringify({ error: "not a video" }) },
        }),
      ])
    ).rejects.toMatchObject(refusal("ENGINE_REFUSED", "provider"));
    await Promise.all([
      add({ library: CLIPS, source: { fileId: clip.id } }, ctx),
      runnerTakesFile({
        status: "done",
        output: { stdout: JSON.stringify({ row: CLIP_ROW }) },
      }),
    ]);
    expect(
      await expireLibraryRelayFiles(new Date(Date.now() + 8 * 86_400_000))
    ).toBe(0);
    expect(await fileState(clip)).toEqual({ gone: false, bytesKept: true });
  });

  it("an engine whose add recipe takes no pod file is refused, nothing queued", async () => {
    const clip = await podFile(PERSON);
    await expect(
      add({ library: SOUNDS, source: { fileId: clip.id } }, ctx)
    ).rejects.toMatchObject(
      refusal(
        "NO_FILE_PARAM",
        "target_missing",
        /takes no pod file: it needs a param "file" of type file/
      )
    );
    expect(await jobs()).toEqual([]);
  });

  it("a temporary file must be the caller's own: another person's is refused, nothing queued, nothing deleted", async () => {
    const theirs = await podFile(MEMBER);
    await expect(
      add(
        { library: CLIPS, source: { fileId: theirs.id, temporary: true } },
        ctx
      )
    ).rejects.toMatchObject(refusal("NOT_YOUR_FILE", "validation"));
    expect(await jobs()).toEqual([]);
    expect(await fileState(theirs)).toEqual({
      gone: false,
      bytesKept: true,
    });
  });

  it("the person's files in flight are bounded: one past the bound is refused, nothing queued", async () => {
    // LIBRARY_RELAY_MAX_FILES relay files still in the pod, each named by an add.
    await q(
      `with f as (
         insert into entities (id, user_id, workspace_id, type, title, properties)
         select gen_random_uuid(), $1, null, 'file', 'clip', '{}' from generate_series(1, $3::int)
         returning id
       )
       insert into host_jobs (kind, installation_id, user_id, machine_user_id, spec, parameters, status)
       select 'verb', $2, $1, $4, jsonb_build_object('op', 'verb', 'relayFile', f.id::text), '{}'::jsonb, 'failed' from f`,
      [PERSON, INST, LIBRARY_RELAY_MAX_FILES, MAC]
    );
    const clip = await podFile(PERSON);
    await expect(
      add({ library: CLIPS, source: { fileId: clip.id, temporary: true } }, ctx)
    ).rejects.toMatchObject(
      refusal("RELAY_FULL", "transient", /at most 100 files/)
    );
    expect(
      (await jobs()).filter((j) => j.spec.recipe === "library-add-file")
    ).toEqual([]);
  });

  it("names the file once: path and source together are refused", async () => {
    const clip = await podFile(PERSON);
    await expect(
      add({ library: CLIPS, path: "a.mp4", source: { fileId: clip.id } }, ctx)
    ).rejects.toMatchObject(
      refusal("INVALID", "validation", /Name the file once/)
    );
  });
});
