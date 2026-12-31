/**
 * The relation and access-role doors OWE their fact in the write's own
 * transaction, each through its REAL door on PGlite with every
 * @synap/database table and the REAL event outbox (0502):
 *   - a committed create, update or delete owes exactly ONE fact; a create's
 *     ONE `events` row is the repository echo under that fact's id (no log row
 *     beside it), an update's or delete's log row takes it (the delivery
 *     adopts either);
 *   - a sync run's edge (`createSyncEdge`) writes the same ONE row;
 *   - an owe that fails rolls the write back: the row reads as before the
 *     call, nothing is owed, no echo is appended.
 *
 * NEGATIVE CONTROL: owe outside the door's transaction (`oweEvent(database,
 * ...)` after it) and the rollback rows go red (the write stays).
 *
 * Stubbed: the gate (granted), the audit log and the repository echo
 * (recorded), the reverse property sync, and the delivery after commit.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  /** The fact type whose owe fails now (`captureOwedFacts`'s `failType`). */
  failOwe: null as string | null,
  echoes: [] as Array<Record<string, unknown>>,
  audits: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  const append = async (e: Record<string, unknown>) => {
    h.echoes.push(e);
    return e;
  };
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: { append },
    // The role doors append their echo through a repository of their own.
    EventRepository: class {
      append = append;
    },
  };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { captureOwedFacts } = await import("../__tests__/owed-facts.js");
  return {
    ...actual,
    ...captureOwedFacts(actual, () => undefined, {
      failType: () => h.failOwe,
    }),
    getBoss: () => ({ send: async () => null }),
    // Delivered after commit on a pod; here the row stays owed to be read.
    dispatchOwed: async () => 0,
  };
});
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));
vi.mock("../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: async (opts: Record<string, unknown>) => {
    h.audits.push(opts);
    return null;
  },
}));
vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));
vi.mock("../utils/property-relation-sync.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  syncRelationToPropertyOnCreate: async () => undefined,
  syncRelationToPropertyOnDelete: async () => undefined,
}));

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { relationsRouter } from "./relations.js";
import { createSyncEdge } from "../services/event-sync/connection-sync.js";
import { getDb } from "@synap/database";
import { rolesRouter } from "./roles.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);

const USER = "11111111-1111-4111-8111-111111111111";
const SPACE = "33333333-3333-4333-8333-333333333333";
const AGENT = "22222222-2222-4222-8222-222222222222";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const ctx = {
  db: undefined,
  authenticated: true,
  userId: USER,
  workspaceId: SPACE,
} as never;

const allOwed = () =>
  q<{ id: string; type: string; subject_key: string }>(
    `select id, type, subject_key from event_outbox order by created_at`
  );

/**
 * ONE `events` row of a created edge: every append and every completed log row
 * of its type, together. Returns it.
 */
async function expectOneCreateRow(subjectId: string) {
  const type = "relation.create.completed";
  const owed = await allOwed();
  expect(owed.map((o) => [o.type, o.subject_key])).toEqual([
    [type, `relation:${subjectId}`],
  ]);
  const rows = [
    ...h.echoes.filter((e) => e.type === type),
    ...h.audits.filter(
      (a) =>
        a.subjectType === "relation" &&
        a.action === "create" &&
        a.phase === "completed"
    ),
  ];
  expect(rows.map((r) => r.id)).toEqual([owed[0]!.id]);
  return rows[0]!;
}

const count = async (table: "relations" | "roles") =>
  (await q<{ n: number }>(`select count(*)::int as n from ${table}`))[0]!.n;

/** Exactly one fact is owed, and its log row takes its id. */
async function expectOneFact(type: string, subject: string) {
  const owed = await allOwed();
  expect(owed.map((o) => [o.type, o.subject_key])).toEqual([[type, subject]]);
  const [subjectType, action] = type.split(".");
  const logs = h.audits.filter(
    (a) =>
      a.subjectType === subjectType &&
      a.action === action &&
      a.phase === "completed"
  );
  expect(logs.map((l) => l.id)).toEqual([owed[0]!.id]);
}

async function seedEntity(): Promise<string> {
  const id = randomUUID();
  const [profile] = await q<{ id: string }>(
    `select id from profiles where slug = 'note'`
  );
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties)
     values ($1, $2, $3, $4, 'note', 'Seeded', '{}'::jsonb)`,
    [id, USER, SPACE, profile!.id]
  );
  return id;
}

async function seedRelation(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type, source_kind, target_kind, metadata)
     values ($1, $2, $3, $4, $5, 'relates_to', 'entity', 'entity', '{}'::jsonb)`,
    [id, USER, SPACE, await seedEntity(), await seedEntity()]
  );
  return id;
}

async function seedRole(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into roles (id, name, workspace_id, permissions, filters, created_by)
     values ($1, 'Seeded', $2, '{}'::jsonb, '{}'::jsonb, $3)`,
    [id, SPACE, USER]
  );
  return id;
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
  await q(`insert into users (id, email) values ($1, 'owner@x.test')`, [USER]);
  await q(`insert into users (id, email) values ($1, 'agent@x.test')`, [AGENT]);
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'Space', $2, '{}'::jsonb)`,
    [SPACE, USER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
    [randomUUID(), SPACE, USER]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints)
     values (gen_random_uuid(), 'note', 'Note', 'kind', 'system', 'pod', null, true, '{}'::jsonb)`
  );
}, 120_000);

beforeEach(async () => {
  h.failOwe = null;
  h.echoes = [];
  h.audits = [];
  await q(`delete from event_outbox`);
  await q(`delete from relations`);
  await q(`delete from roles`);
});

describe("the relation doors owe their fact in the write's transaction", () => {
  const relations = () => relationsRouter.createCaller(ctx);

  it("create, update and delete each owe one fact", async () => {
    const made = (await relations().create({
      sourceEntityId: await seedEntity(),
      targetEntityId: await seedEntity(),
      type: "same_subject",
    })) as { id: string; status: string };
    expect(made.status).toBe("created");
    await expectOneCreateRow(made.id);

    await q(`delete from event_outbox`);
    await relations().update({ id: made.id, metadata: { note: "x" } });
    await expectOneFact("relation.update.completed", `relation:${made.id}`);

    await q(`delete from event_outbox`);
    await relations().delete({ id: made.id });
    await expectOneFact("relation.delete.completed", `relation:${made.id}`);
  });

  it("an agent's create keeps space, session, agent, proposal and keys on its one row", async () => {
    const [sourceEntityId, targetEntityId] = [
      await seedEntity(),
      await seedEntity(),
    ];
    const [session, proposal] = [randomUUID(), randomUUID()];
    const made = (await relationsRouter
      .createCaller({
        ...(ctx as object),
        agentUserId: AGENT,
        sessionId: session,
        governanceProposalId: proposal,
      } as never)
      .create({ sourceEntityId, targetEntityId, type: "same_subject" })) as {
      id: string;
    };
    const row = await expectOneCreateRow(made.id);
    expect(row).toMatchObject({
      workspaceId: SPACE,
      sessionId: session,
      agentUserId: AGENT,
      isAgent: true,
      proposalId: proposal,
      data: {
        type: "same_subject",
        relationType: "same_subject",
        sourceEntityId,
        targetEntityId,
        fromEntityId: sourceEntityId,
        toEntityId: targetEntityId,
      },
    });
  });

  it("a sync run's edge writes one row, sourced sync, with the run's stamp", async () => {
    const [sourceId, targetId] = [await seedEntity(), await seedEntity()];
    const id = await createSyncEdge(
      await getDb(),
      {
        connectionId: "conn-1",
        kind: "event",
        runId: "run-1",
        provider: "google",
        owner: USER,
        workspaceId: SPACE,
      } as never,
      { sourceId, targetId, type: "same_subject" }
    );
    const row = await expectOneCreateRow(id);
    expect(row).toMatchObject({
      workspaceId: SPACE,
      source: "sync",
      data: {
        source: "google",
        sync: { connectionId: "conn-1", kind: "event", runId: "run-1" },
        type: "same_subject",
        relationType: "same_subject",
        sourceEntityId: sourceId,
        targetEntityId: targetId,
        fromEntityId: sourceId,
        toEntityId: targetId,
      },
    });
  });

  it("a failed owe rolls the create back", async () => {
    const [sourceEntityId, targetEntityId] = [
      await seedEntity(),
      await seedEntity(),
    ];
    h.failOwe = "relation.create.completed";
    await expect(
      relations().create({
        sourceEntityId,
        targetEntityId,
        type: "same_subject",
      })
    ).rejects.toThrow();
    expect(await count("relations")).toBe(0);
    expect(await allOwed()).toEqual([]);
    expect(h.echoes).toEqual([]);
  });

  it("a failed owe rolls the update and the delete back", async () => {
    const id = await seedRelation();
    h.failOwe = "relation.update.completed";
    await expect(
      relations().update({ id, metadata: { note: "x" } })
    ).rejects.toThrow();
    const [row] = await q<{ metadata: unknown }>(
      `select metadata from relations where id = $1`,
      [id]
    );
    expect(row!.metadata).toEqual({});
    h.failOwe = "relation.delete.completed";
    await expect(relations().delete({ id })).rejects.toThrow();
    expect(await count("relations")).toBe(1);
    expect(await allOwed()).toEqual([]);
    expect(h.echoes).toEqual([]);
  });
});

describe("the access-role doors owe their fact in the write's transaction", () => {
  const roles = () => rolesRouter.createCaller(ctx);

  it("create, update and delete each owe one fact", async () => {
    const made = (await roles().create({
      name: "Reviewer",
      workspaceId: SPACE,
      permissions: {},
    })) as { id: string };
    await expectOneFact("role.create.completed", `role:${made.id}`);

    await q(`delete from event_outbox`);
    await roles().update({ id: made.id, name: "Editor", workspaceId: SPACE });
    await expectOneFact("role.update.completed", `role:${made.id}`);

    await q(`delete from event_outbox`);
    await roles().delete({ id: made.id, workspaceId: SPACE });
    await expectOneFact("role.delete.completed", `role:${made.id}`);
  });

  it("a failed owe rolls each write back", async () => {
    h.failOwe = "role.create.completed";
    await expect(
      roles().create({ name: "Never", workspaceId: SPACE, permissions: {} })
    ).rejects.toThrow();
    expect(await count("roles")).toBe(0);

    const id = await seedRole();
    h.failOwe = "role.update.completed";
    await expect(
      roles().update({ id, name: "Never", workspaceId: SPACE })
    ).rejects.toThrow();
    h.failOwe = "role.delete.completed";
    await expect(roles().delete({ id, workspaceId: SPACE })).rejects.toThrow();
    expect(await q(`select name from roles`)).toEqual([{ name: "Seeded" }]);
    expect(await allOwed()).toEqual([]);
    expect(h.echoes).toEqual([]);
  });
});
