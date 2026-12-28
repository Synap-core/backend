/**
 * What a reply names when part of the search did not run, read from real
 * tables: the kinds and roles that hold records this caller may read. The case
 * it is for: the work is in one space, and what it asks for is in another.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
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
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  return { ...actual, db, getDb: async () => db };
});

import { grantOfScope, runWithGrant } from "@synap/database";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { forgetWhatIsThere, whatIsThere } from "./what-is-there.js";

const ANN = "ann";
const BOB = "bob";
const [CLIENTS, STRATEGY, ELSEWHERE] = [
  randomUUID(),
  randomUUID(),
  randomUUID(),
];
const KIND = {
  person: randomUUID(),
  offer: randomUUID(),
  audience: randomUUID(),
  note: randomUUID(),
  budget: randomUUID(),
};
const LEAD = randomUUID();
// In another language than the kinds: no word of it names one.
const QUESTION = "Que vend-on, et à qui?";

const q = async <T = Record<string, unknown>>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;
const profile = (
  id: string,
  slug: string,
  workspaceId: string | null = null,
  profileKind = "kind"
) =>
  q(
    `insert into profiles (id, slug, display_name, scope, workspace_id, profile_kind, entity_scope, is_active, ui_hints) values ($1,$2,$2,$3,$4,$5,'pod',true,'{}'::jsonb)`,
    [id, slug, workspaceId ? "workspace" : "system", workspaceId, profileKind]
  );
async function records(
  kind: keyof typeof KIND | [string, string],
  n: number,
  space: string | null,
  owner = ANN
): Promise<string[]> {
  const [slug, profileId] =
    typeof kind === "string" ? [kind, KIND[kind]] : kind;
  const ids = Array.from({ length: n }, () => randomUUID());
  for (const id of ids)
    await q(
      `insert into entities (id, title, type, profile_id, workspace_id, user_id, properties) values ($1,'x',$2,$3,$4,$5,'{}'::jsonb)`,
      [id, slug, profileId, space, owner]
    );
  return ids;
}
/** The role "lead" on a record, given in a space, by a person. */
const lead = (entityId: string, space: string, by = ANN) =>
  q(
    `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id) values ($1,$2,$3,$4,$5)`,
    [randomUUID(), entityId, LEAD, by, space]
  );
const onlyClients = grantOfScope({
  permissions: ["entity.read"],
  workspaceIds: [CLIENTS],
} as never);
const say = (more: object = {}) =>
  whatIsThere(
    { userId: ANN, query: QUESTION, workspaceId: CLIENTS, ...more },
    "mcp"
  );

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  // Loaded lazily by the count; a first load takes longer than its time limit.
  await import("../discover/space-catalog.js");
  await import("../discover/usage-aggregate.js");
  await import("../health/metrics/registry.js");
}, 180_000);
beforeEach(async () => {
  forgetWhatIsThere();
  await h.client!.exec(
    `delete from entity_facets; delete from entities; delete from profiles; delete from workspace_members; delete from pod_members; delete from workspaces; delete from users;`
  );
  for (const id of [ANN, BOB])
    await q(
      `insert into users (id, email, name, user_type) values ($1,$1,$1,'human')`,
      [id]
    );
  for (const [id, name, owner] of [
    [CLIENTS, "Clients", ANN],
    [STRATEGY, "Strategy", ANN],
    [ELSEWHERE, "Bob's own", BOB],
  ] as const) {
    await q(`insert into workspaces (id, name, owner_id) values ($1,$2,$3)`, [
      id,
      name,
      owner,
    ]);
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), id, owner]
    );
  }
  for (const [slug, id] of Object.entries(KIND)) await profile(id, slug);
  await profile(LEAD, "lead", null, "role");
});

describe("work in Clients, the offers in Strategy", () => {
  /** A record of Clients that holds no role there. */
  let readable: string;
  beforeEach(async () => {
    const people = await records("person", 5, CLIENTS);
    for (const id of people.slice(0, 3)) await lead(id, CLIENTS);
    readable = people[4]!;
    await records("offer", 2, STRATEGY);
    await records("audience", 1, STRATEGY);
  });

  it("names the offers and the audience, where they are, with their numbers", async () => {
    const said = (await say())!;
    expect(said).toContain(
      `in "Strategy" (workspaceId ${STRATEGY}): offer (2), audience (1)`
    );
    expect(said).toContain("This list may be incomplete.");
    expect(said).toContain("synap_get_entities({ profileSlug, workspaceId })");
    // The space asked for comes first, and no kind is named that holds nothing.
    expect(said.indexOf("Clients")).toBeLessThan(said.indexOf("Strategy"));
    expect(said).not.toContain("budget");
  });

  it("a role is counted by its own name, and one taken off is not", async () => {
    expect(await say()).toContain("person (5), lead (3)");
    await q(`update entity_facets set deleted_at = now()`);
    forgetWhatIsThere();
    expect(await say()).not.toContain("lead");
  });

  it("a kind named in the question comes first", async () => {
    const said = (await say({ query: "which leads are quiet?" }))!;
    expect(said).toContain("lead (3), person (5)");
  });

  it("a key limited to Clients does not learn that Strategy exists", async () => {
    const said = await runWithGrant(onlyClients, () => say());
    expect(said).toContain("Clients");
    expect(said).not.toContain("Strategy");
    expect(said).not.toContain(STRATEGY);
    expect(said).not.toContain("offer");
  });

  it("a record they read has a role in a space they may not see: neither the space nor the role", async () => {
    await lead(readable, ELSEWHERE, BOB);
    const said = (await say())!;
    expect(said).toContain("person (5), lead (3)");
    expect(said).not.toContain("without a workspaceId");
    expect(said).not.toContain("Bob");
    expect(said).not.toContain(ELSEWHERE);
  });

  it("the same for a key limited to Clients, of a role in Strategy", async () => {
    await lead(readable, STRATEGY);
    expect(await say()).toContain("Strategy");
    const said = (await runWithGrant(onlyClients, () => say()))!;
    expect(said).toContain("person (5), lead (3)");
    expect(said).not.toContain("without a workspaceId");
    expect(said).not.toContain("Strategy");
    expect(said).not.toContain(STRATEGY);
  });

  it("a space open to the pod that a pod member did not join is counted, and not named", async () => {
    await q(
      `update workspaces set settings = '{"workspaceVisibility":"pod_visible"}'::jsonb where id = $1`,
      [ELSEWHERE]
    );
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1,$2,'member')`,
      [randomUUID(), ANN]
    );
    await lead(readable, ELSEWHERE, BOB);
    const said = (await say())!;
    expect(said).toContain("without a workspaceId: lead (1)");
    expect(said).not.toContain("Bob");
    expect(said).not.toContain(ELSEWHERE);
  });

  it("nothing of a space or a person they may not read, not even its name", async () => {
    await records("budget", 4, ELSEWHERE, BOB);
    await records("note", 2, null, BOB);
    const said = (await say())!;
    for (const word of ["Bob", "budget", "note"])
      expect(said).not.toContain(word);
  });
});

it("a full space leaves room: twelve kinds, the others counted, Strategy still there", async () => {
  for (let i = 0; i < 18; i++) {
    const id = randomUUID();
    await profile(id, `kind${String(i).padStart(2, "0")}`, CLIENTS);
    await records([`kind${String(i).padStart(2, "0")}`, id], 3, CLIENTS);
  }
  await records("offer", 2, STRATEGY);
  await records("audience", 1, STRATEGY);
  const said = (await say())!;
  expect(said.match(/ \(\d+\)/g)).toHaveLength(12);
  expect(said).toContain("; and 8 more.");
  expect(said).toContain("offer (2), audience (1)");
});

it("own records in no space are said without one", async () => {
  await records("note", 2, null);
  expect(await say()).toContain("without a workspaceId: note (2)");
});

it("nothing counted, or it could not be counted: undefined, never 'there is nothing'", async () => {
  expect(await say()).toBeUndefined();
  await records("offer", 2, STRATEGY);
  forgetWhatIsThere();
  await h.client!.exec(`alter table entity_facets rename to gone`);
  try {
    expect(await say()).toBeUndefined();
  } finally {
    await h.client!.exec(`alter table gone rename to entity_facets`);
  }
});

it("counted once a minute per person and key: one key never gets the other's", async () => {
  await records("offer", 2, STRATEGY);
  await records("note", 1, CLIENTS);
  expect(await say()).toContain("offer (2)");
  await records("offer", 3, STRATEGY);
  expect(await say()).toContain("offer (2)");
  const limited = await runWithGrant(onlyClients, () => say());
  expect(limited).toContain("note (1)");
  expect(limited).not.toContain("offer");
});
