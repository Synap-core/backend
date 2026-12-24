/**
 * `profiles.adminKindsOverview` — every kind as pod admin's Kinds grid and a
 * kind's page read it (decision 8ec6b558), through the REAL router on PGlite
 * (every @synap/database table; only the db handle and the pod-admin check
 * stubbed).
 *
 * Pinned, each as a VALUE that arrives:
 *   - the declared lifecycle, in order, with its authored label (or null) and
 *     category; a kind inherits its parent's; a kind with none reads null;
 *   - links from both sides (out on the source, in on the target), with the
 *     relation's slug and name; a kind linked to itself is said once;
 *   - the spaces holding a record of the kind follow THE listing rule: a
 *     soft-deleted row and a demo row (filed into a sample project) do not
 *     make a space "use" a kind, nor does a pod-wide row (no space);
 *   - the processes that work it: playbooks whose subject is its slug, an
 *     archived one and one about another kind left out;
 *   - the processes that make it: those whose own or stage outputs name it,
 *     whatever their subject; a subject alone makes nothing;
 *   - a member is refused (FORBIDDEN);
 *   - the number of queries does not grow with the number of kinds.
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  admins: new Set<string>(),
  queries: 0,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  // Count every statement drizzle sends (the N+1 check reads it).
  const query = client.query.bind(client);
  (client as unknown as { query: typeof query }).query = ((
    ...args: Parameters<typeof query>
  ) => {
    h.queries += 1;
    return query(...args);
  }) as typeof query;
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return { ...actual, db: h.db, getDb: async () => h.db };
});
vi.mock("../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async (userId: string) => h.admins.has(userId),
}));

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { profilesRouter } from "./profiles.js";

const ADMIN = "human-admin";
const MEMBER = "human-member";
const WS_SALES = randomUUID();
const WS_BRAND = randomUUID();
const P_PERSON = randomUUID();
const P_COMPANY = randomUUID();
const P_TASK = randomUUID();
const P_LEAD = randomUUID(); // a child of person: inherits its lifecycle
const P_NOTE = randomUUID();
const PB_QUALIFY = randomUUID();
const PB_SWEEP = randomUUID();

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t)
      ? t.replace(/\(.*\)/, "")
      : t.endsWith("[]")
        ? t
        : "text";
    const key = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const def =
      c.name === "created_at" || c.name === "updated_at"
        ? " default now()"
        : c.default !== undefined && typeof c.default !== "object"
          ? ` default ${typeof c.default === "string" ? `'${c.default}'` : String(c.default)}`
          : "";
    return `"${c.name}" ${type}${key}${def}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(text: string, params?: unknown[]) =>
  h.client!.query<T>(text, params).then((r) => r.rows);

const caller = (userId: string) =>
  profilesRouter.createCaller({
    authenticated: true,
    userId,
    session: { id: "s" },
  } as never);

async function addProfile(
  id: string,
  slug: string,
  displayName: string,
  parentProfileId: string | null = null
) {
  await q(
    `insert into profiles (id, slug, display_name, scope, parent_profile_id)
     values ($1, $2, $3, 'system', $4)`,
    [id, slug, displayName, parentProfileId]
  );
}
async function addLifecycle(
  profileId: string,
  options: Array<{ key: string; category: string; label?: string }>
) {
  const defId = randomUUID();
  await q(
    `insert into property_defs (id, slug, value_type, constraints)
     values ($1, 'status', 'enum', $2::jsonb)`,
    [defId, JSON.stringify({ enumOptions: options })]
  );
  await q(
    `insert into profile_properties (profile_id, property_def_id, is_lifecycle)
     values ($1, $2, true)`,
    [profileId, defId]
  );
}
async function addRelation(
  source: string,
  target: string,
  slug: string,
  name: string,
  displayOrder: number
) {
  const defId = randomUUID();
  await q(
    `insert into relation_defs (id, slug, display_name, user_id) values ($1, $2, $3, $4)`,
    [defId, slug, name, ADMIN]
  );
  await q(
    `insert into profile_relations (source_profile_id, target_profile_id, relation_def_id, display_order)
     values ($1, $2, $3, $4)`,
    [source, target, defId, displayOrder]
  );
}
async function addEntity(
  workspaceId: string | null,
  type: string,
  deletedAt: string | null = null,
  id = randomUUID()
) {
  await q(
    `insert into entities (id, workspace_id, user_id, type, title, deleted_at)
     values ($1, $2, $3, $4, 'x', $5)`,
    [id, workspaceId, MEMBER, type, deletedAt]
  );
  return id;
}
async function addPlaybook(
  id: string,
  name: string,
  status: string,
  subject: unknown,
  outputs: { own?: string; stage?: string } = {}
) {
  const slots = (kind?: string) => (kind ? [{ kind }] : []);
  await q(
    `insert into playbooks (id, created_by, name, goal_template, status, subject_profile, expected_outputs, stages)
     values ($1, $2, $3, 'g', $4, $5::jsonb, $6::jsonb, $7::jsonb)`,
    [
      id,
      ADMIN,
      name,
      status,
      subject === null ? null : JSON.stringify(subject),
      JSON.stringify(slots(outputs.own)),
      JSON.stringify([{ expectedOutputs: slots(outputs.stage) }]),
    ]
  );
}

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value));
  }
  h.admins.add(ADMIN);

  await addProfile(P_PERSON, "person", "Person");
  await addProfile(P_COMPANY, "company", "Company");
  await addProfile(P_TASK, "task", "Task");
  await addProfile(P_LEAD, "lead", "Lead", P_PERSON);
  await addProfile(P_NOTE, "note", "Note");

  await addLifecycle(P_PERSON, [
    { key: "new", category: "open" },
    { key: "active", category: "active", label: "Working with" },
    { key: "dormant", category: "done" },
  ]);
  await addLifecycle(P_TASK, [
    { key: "todo", category: "open" },
    { key: "done", category: "done" },
  ]);

  await addRelation(P_PERSON, P_COMPANY, "works_at", "Works at", 0);
  await addRelation(P_TASK, P_TASK, "blocks", "Blocks", 1);

  // person: Sales and Brand. company: Sales only. note: nothing listable.
  await addEntity(WS_SALES, "person");
  await addEntity(WS_SALES, "person");
  await addEntity(WS_BRAND, "person");
  await addEntity(WS_SALES, "company");
  await addEntity(null, "company"); // pod-wide: no space uses it
  await addEntity(WS_BRAND, "company", "2026-12-06T00:00:00Z"); // deleted
  const demo = await addEntity(WS_BRAND, "note");
  await q(
    `insert into projects (id, user_id, name, status, sample) values ($1, $2, 'Demo', 'active', true)`,
    [randomUUID(), MEMBER]
  );
  const [demoProject] = await q<{ id: string }>(
    `select id from projects where name = 'Demo'`
  );
  await q(
    `insert into relations (id, user_id, source_entity_id, target_entity_id, type)
     values ($1, $2, $3, $4, 'belongs_to_project')`,
    [randomUUID(), MEMBER, demo, demoProject!.id]
  );

  await addPlaybook(PB_QUALIFY, "Qualify a lead", "active", {
    profileSlug: "person",
  });
  await addPlaybook(PB_SWEEP, "Stale sweep", "draft", {
    profileSlug: "person",
  });
  await addPlaybook(randomUUID(), "Old way", "archived", {
    profileSlug: "person",
  });
  await addPlaybook(
    randomUUID(),
    "Close a task",
    "active",
    { profileSlug: "task" },
    { stage: "note" }
  );
  await addPlaybook(randomUUID(), "No subject", "active", null, {
    own: "note",
  });
  await addPlaybook(randomUUID(), "Old notes", "archived", null, {
    own: "note",
  });
});

describe("profiles.adminKindsOverview", () => {
  it("reads each kind's lifecycle, links, spaces and processes", async () => {
    const list = await caller(ADMIN).adminKindsOverview();
    const of = (id: string) => list.find((k) => k.profileId === id)!;

    expect(of(P_PERSON)).toMatchObject({
      slug: "person",
      lifecycle: [
        { key: "new", label: null, category: "open" },
        { key: "active", label: "Working with", category: "active" },
        { key: "dormant", label: null, category: "done" },
      ],
      links: [
        {
          relationSlug: "works_at",
          relationName: "Works at",
          direction: "out",
          otherProfileId: P_COMPANY,
          otherSlug: "company",
          otherName: "Company",
        },
      ],
      processes: [
        { id: PB_QUALIFY, name: "Qualify a lead", status: "active" },
        { id: PB_SWEEP, name: "Stale sweep", status: "draft" },
      ],
    });
    expect([...of(P_PERSON).spaceIds].sort()).toEqual(
      [WS_SALES, WS_BRAND].sort()
    );

    // The target side reads the same link, inbound.
    expect(of(P_COMPANY)).toMatchObject({
      lifecycle: null,
      links: [
        {
          relationSlug: "works_at",
          direction: "in",
          otherProfileId: P_PERSON,
          otherSlug: "person",
        },
      ],
      spaceIds: [WS_SALES],
      processes: [],
    });

    // A kind linked to itself is said once.
    expect(of(P_TASK).links).toEqual([
      expect.objectContaining({ relationSlug: "blocks", direction: "out" }),
    ]);
    expect(of(P_TASK).processes.map((p) => p.name)).toEqual(["Close a task"]);

    // A child kind inherits its parent's lifecycle.
    expect(of(P_LEAD).lifecycle?.map((s) => s.key)).toEqual([
      "new",
      "active",
      "dormant",
    ]);

    // A demo row does not make a space use a kind.
    expect(of(P_NOTE)).toMatchObject({
      lifecycle: null,
      links: [],
      spaceIds: [],
      processes: [],
    });
  });

  it("made by is what a process DECLARES it outputs, never its subject", async () => {
    const list = await caller(ADMIN).adminKindsOverview();
    const madeBy = (id: string) =>
      list.find((k) => k.profileId === id)!.madeBy.map((p) => p.name);
    expect(madeBy(P_NOTE)).toEqual(["Close a task", "No subject"]);
    expect(madeBy(P_TASK)).toEqual([]);
    expect(madeBy(P_PERSON)).toEqual([]);
  });

  it("a member is refused", async () => {
    await expect(caller(MEMBER).adminKindsOverview()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("the number of queries does not grow with the number of kinds", async () => {
    h.queries = 0;
    await caller(ADMIN).adminKindsOverview();
    const before = h.queries;
    expect(before).toBeGreaterThan(0);

    for (let i = 0; i < 3; i++) {
      const id = randomUUID();
      await addProfile(id, `extra-${i}`, `Extra ${i}`);
      await addLifecycle(id, [{ key: "open", category: "open" }]);
      await addRelation(id, P_PERSON, `rel-${i}`, `Rel ${i}`, i);
      await addEntity(WS_SALES, `extra-${i}`);
      await addPlaybook(randomUUID(), `Work ${i}`, "active", {
        profileSlug: `extra-${i}`,
      });
    }

    h.queries = 0;
    const list = await caller(ADMIN).adminKindsOverview();
    expect(list).toHaveLength(8);
    expect(h.queries).toBe(before);
    expect(
      list
        .find((k) => k.profileId === P_PERSON)
        ?.links.filter((l) => l.direction === "in")
    ).toHaveLength(3);
  });
});
