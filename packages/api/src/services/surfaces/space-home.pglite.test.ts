/**
 * A space's HOME as the host that opens it reads it (`readSpaceHome`, tRPC
 * `surfaces.spaceHome`): the declared start page, the main thing derived from
 * the contract when none is declared, and the projects that may filter the
 * space. Real SQL on PGlite; one seam, the contract read (`readSpaceStart`,
 * covered by its own tests), which a case can make fail.
 *
 *  - projects: the ones homed in the space and the ones using it, each once,
 *    by name; a project of another space the caller does not use, and a
 *    project the caller cannot see, are not listed (rules out "every project
 *    of the pod" and "a hidden project's name leaks");
 *  - a declared cell start page is the row the find door reads, and no
 *    fallback is derived beside it;
 *  - no start page: the main thing the contract derives; a space with no
 *    lifecycle says `none`, a failed contract read says `unavailable` (never
 *    folded into `none`);
 *  - a space the caller does not read: FORBIDDEN, no name or project in it.
 */
import { describe, it, expect, beforeAll, afterEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** A space whose reads fail (the one seam). */
    failSpace: null as string | null,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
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

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: globalThis.crypto.randomUUID() }) }
  );
  const db = await h.init();
  return { ...actual, db, getDb: async () => db, eventRepository };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => randomUUID() }),
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => undefined }),
}));
vi.mock("@synap/storage", () => ({ storage: {} }));
vi.mock("../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

// The one seam: the contract read behind the main thing.
const startSeam = vi.hoisted(() => ({
  read: (async () => ({})) as () => Promise<unknown>,
}));
vi.mock("../space-contract/space-start-read.js", () => ({
  readSpaceStart: () => startSeam.read(),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "../../__tests__/pglite-ddl.js";
import { AccessContext } from "../../access/index.js";
import { readSpaceHome } from "./space-home.js";

const A = randomUUID();
const B = randomUUID();
const WA = randomUUID(); // A's space, with a declared start page
const WB = randomUUID(); // B's space
const WC = randomUUID(); // A's space, declares none
const P_HOME = randomUUID(); // A's, homed in WA
const P_USES = randomUUID(); // A's, homed in WC, uses WA
const P_OTHER = randomUUID(); // A's, homed in WC, uses nothing
const P_B = randomUUID(); // B's, homed in WB, uses WA (A cannot see it)

const start = (path: unknown) => ({ path }) as never;

const ctxOf = (user = A) => ({
  userId: user,
  access: AccessContext.operator({ userId: user }),
});

beforeAll(async () => {
  await h.init();
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));
  const q = h.client!.query.bind(h.client!);
  await q(
    `insert into users (id, email, user_type) values ($1,$2,'human'),($3,$4,'human')`,
    [A, `${A}@x.test`, B, `${B}@x.test`]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values
       ($1,'A space',$2,$6::jsonb), ($3,'B space',$4,'{}'::jsonb), ($5,'C space',$2,'{}'::jsonb)`,
    [
      WA,
      A,
      WB,
      B,
      WC,
      JSON.stringify({
        layout: {
          primarySurface: {
            kind: "cell",
            cellKey: "cell:pkg:home",
            title: "Space home",
          },
        },
      }),
    ]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values
       (gen_random_uuid(), $1, $2, 'owner'), (gen_random_uuid(), $3, $4, 'owner'),
       (gen_random_uuid(), $5, $2, 'owner')`,
    [WA, A, WB, B, WC]
  );
  await q(
    `insert into projects (id, user_id, workspace_id, name) values
       ($1,$2,$3,'Zeta home'), ($4,$2,$5,'Alpha uses'), ($6,$2,$5,'Other'), ($7,$8,$9,'B secret')`,
    [P_HOME, A, WA, P_USES, WC, P_OTHER, P_B, B, WB]
  );
  for (const p of [P_USES, P_B]) {
    await q(
      `insert into links (workspace_id, from_type, from_id, to_type, to_id, link_type)
       values ($1,'project',$2,'workspace',$1,'uses')`,
      [WA, p]
    );
  }
}, 120_000);

describe("readSpaceHome", () => {
  it("lists the projects homed in the space or using it, by name, once each; nothing else", async () => {
    startSeam.read = async () => start({ status: "missing", reason: "none" });
    const home = await readSpaceHome(ctxOf(), WA);
    expect(home.projects).toEqual([
      { id: P_USES, name: "Alpha uses", relation: "uses" },
      { id: P_HOME, name: "Zeta home", relation: "home" },
    ]);
    expect(home.projectsUnavailable).toBeNull();
    const wire = JSON.stringify(home);
    expect(wire).not.toContain(P_OTHER);
    expect(wire).not.toContain(P_B);
    expect(wire).not.toContain("B secret");
  });

  it("a declared cell start page is the find door's row, with no fallback beside it", async () => {
    startSeam.read = async () => {
      throw new Error("the contract must not be read for a declared page");
    };
    const home = await readSpaceHome(ctxOf(), WA);
    expect(home.startPage).toMatchObject({
      body: "cell",
      cellKey: "cell:pkg:home",
      source: "start-page",
    });
    expect(home.fallback).toBeNull();
    expect(home.startPageUnavailable).toBeNull();
  });

  it("no start page: the main thing the contract derives", async () => {
    startSeam.read = async () =>
      start({
        status: "derived",
        from: [],
        value: { main: "deal", mainNoun: "Deal", steps: [], stepsTotal: 0 },
      });
    const home = await readSpaceHome(ctxOf(), WC);
    expect(home.startPage).toBeNull();
    expect(home.fallback).toEqual({
      status: "derived",
      kind: "deal",
      noun: "Deal",
    });
  });

  it("a space with no lifecycle says none; a failed contract read says unavailable, never none", async () => {
    startSeam.read = async () => start({ status: "missing", reason: "x" });
    expect((await readSpaceHome(ctxOf(), WC)).fallback).toEqual({
      status: "none",
    });
    startSeam.read = async () => {
      throw new Error("contract read failed");
    };
    expect((await readSpaceHome(ctxOf(), WC)).fallback).toEqual({
      status: "unavailable",
      error: "contract read failed",
    });
  });

  it("a space the caller does not read is FORBIDDEN, and holds nothing of it", async () => {
    startSeam.read = async () => start({ status: "missing", reason: "x" });
    await expect(readSpaceHome(ctxOf(A), WB)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
});
