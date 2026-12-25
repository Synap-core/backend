/**
 * WHO ALREADY HAS A NAME, through the real door (`entities.named`) on PGlite:
 * the real duplicate finder, the real read floor and the run's own rule of
 * what a record is.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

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
vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: await h.init(),
  getDb: async () => h.init(),
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { entities, isNull } from "@synap/database";
import { entitiesRouter } from "../../routers/entities.js";
import { findDuplicateCandidates } from "./find-duplicate-candidates.js";

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const HERE = randomUUID();
const ELSEWHERE = randomUUID();
const THEIRS = randomUUID();
const PERSON = randomUUID();
const COMPANY = randomUUID();
const LEAD = randomUUID();

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);
const named = (title: string, profileSlug = "lead", userId = OWNER) =>
  entitiesRouter
    .createCaller({ userId, authenticated: true } as never)
    .named({ title, profileSlug, workspaceId: HERE });

async function record(
  title: string,
  over: { type?: string; space?: string | null; owner?: string } = {}
): Promise<string> {
  const id = randomUUID();
  const type = over.type ?? "person";
  await q(
    `insert into entities (id, user_id, workspace_id, type, profile_id, title, properties) values ($1, $2, $3, $4, $5, $6, '{}'::jsonb)`,
    [
      id,
      over.owner ?? OWNER,
      over.space ?? null,
      type,
      type === "company" ? COMPANY : PERSON,
      title,
    ]
  );
  return id;
}

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'a@x.test', 'Owner', 'human'), ($2, 'b@x.test', 'Other', 'human')`,
    [OWNER, OTHER]
  );
  for (const [id, owner] of [
    [HERE, OWNER],
    [ELSEWHERE, OWNER],
    [THEIRS, OTHER],
  ]) {
    await q(`insert into workspaces (id, name, owner_id) values ($1, $2, $3)`, [
      id,
      id!.slice(0, 6),
      owner,
    ]);
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
      [randomUUID(), id, owner]
    );
  }
  await q(
    `insert into profiles (id, slug, display_name, scope, profile_kind, entity_scope, is_active, applicable_kinds) values
       ($1, 'person', 'Person', 'system', 'kind', 'pod', true, null),
       ($2, 'company', 'Company', 'system', 'kind', 'pod', true, null),
       ($3, 'lead', 'Lead', 'system', 'role', 'pod', true, array['person', 'company'])`,
    [PERSON, COMPANY, LEAD]
  );
}, 180_000);

describe("entities.named", () => {
  it("finds the name on every kind the role can sit on, and says who still needs the role", async () => {
    const person = await record("Ada Lovelace");
    const company = await record("Ada Lovelace", { type: "company" });
    const lead = await record("ada lovelace");
    await q(
      `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, properties, created_at, updated_at) values ($1, $2, $3, $4, null, '{}'::jsonb, now(), now())`,
      [randomUUID(), lead, LEAD, OWNER]
    );
    for (let i = 0; i < 6; i++) await record(`Ada Lovelace ${i}`);
    const found = await named("Ada Lovelace");
    expect(found.status).toBe("possible");
    expect(
      Object.fromEntries(
        found.records.map((r) => [r.id, [r.kind, r.fit, r.near]])
      )
    ).toEqual({
      [person]: ["person", "needs_role", false],
      [company]: ["company", "needs_role", false],
      [lead]: ["person", "ready", false],
    });
  });

  it("the same name with other accents is a question, either way round, and never taken for the name", async () => {
    const helene = await record("Hélène Boucher");
    const zoe = await record("Zoe Martin");
    await record("Helena Boucher");
    expect((await named("Helene Boucher")).records).toEqual([
      {
        id: helene,
        title: "Hélène Boucher",
        kind: "person",
        fit: "needs_role",
        near: true,
      },
    ]);
    expect(
      (await named("zoé MARTIN")).records.map((r) => [r.id, r.near])
    ).toEqual([[zoe, true]]);
    // Her own name is hers, not a question.
    expect(
      (await named("hélène boucher")).records.map((r) => [r.id, r.near])
    ).toEqual([[helene, false]]);
  });

  it("what agents and imports ask still answers nobody for other accents", async () => {
    await record("Amélie Rey");
    const { check } = await findDuplicateCandidates(h.db as never, {
      subject: "entity",
      userId: OWNER,
      profileSlug: "person",
      title: "Amelie Rey",
      signals: [],
      recordScope: isNull(entities.deletedAt),
    });
    expect(check.candidates).toEqual([]);
  });

  it("one kept in another space: a pod-wide kind everybody here reads is usable; one not everybody here reads, or of that space's own kind, is said as such; one the reader cannot see is never named", async () => {
    const shared = await record("Grace Hopper", { space: ELSEWHERE });
    await record("Grace Hopper", { space: THEIRS, owner: OTHER });
    const fits = async () =>
      (await named("Grace Hopper", "person")).records.map((r) => [r.id, r.fit]);
    expect(await fits()).toEqual([[shared, "ready"]]);
    // Somebody joins this space who is not in the other one.
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
      [randomUUID(), HERE, OTHER]
    );
    expect(await fits()).toEqual([[shared, "other_space"]]);
    await q(
      `delete from workspace_members where workspace_id = $1 and user_id = $2`,
      [HERE, OTHER]
    );
    await q(
      `update profiles set entity_scope = 'workspace' where slug = 'person'`
    );
    expect(await fits()).toEqual([[shared, "other_space"]]);
    await q(`update profiles set entity_scope = 'pod' where slug = 'person'`);
  });

  it("asked by someone who is not in the space: the same answer whoever is in it", async () => {
    const theirs = await record("Mary Shelley", {
      space: THEIRS,
      owner: OTHER,
    });
    const answer = async () =>
      (await named("Mary Shelley", "person", OTHER)).records.map((r) => [
        r.id,
        r.fit,
      ]);
    expect(await answer()).toEqual([[theirs, "other_space"]]);
    // Now everybody of the space reads the one it is kept in.
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
      [randomUUID(), THEIRS, OWNER]
    );
    expect(await answer()).toEqual([[theirs, "other_space"]]);
    await q(
      `delete from workspace_members where workspace_id = $1 and user_id = $2`,
      [THEIRS, OWNER]
    );
  });

  it("nobody has it: clear", async () => {
    expect(await named("Nobody At All")).toEqual({
      status: "clear",
      records: [],
      waiting: false,
    });
  });
});
