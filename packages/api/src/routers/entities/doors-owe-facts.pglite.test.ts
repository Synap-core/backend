/**
 * The entity doors OWE their fact in the write's own transaction (durable
 * events E-gamma), each through its REAL door on PGlite with every
 * @synap/database table and the REAL event outbox (0502):
 *   - `entities.create` and `entities.update`: one `event_outbox` row of the
 *     door's type, and ONE `events` row for the fact: the repository's echo,
 *     appended under the owed fact's id and time (the delivery adopts it),
 *     never a second audit row beside it;
 *   - `entities.delete` and `entities.restore`: one owed row, and the audit
 *     row written under its id (they have no repository echo);
 *   - an owe that fails (`captureOwedFacts` `failType`) rolls the write
 *     back: the row reads as before the call, nothing is owed, and NO echo is
 *     appended or pushed (a rollback owes and echoes nothing).
 *
 * NEGATIVE CONTROLS: owe after the commit (outside `commitEntityWrite` /
 * the door's transaction) and the rollback rows go red (the write stays);
 * append the echo at once instead of holding it (`holdEchoes`) and the
 * "echoes nothing" rows go red; drop the receipt from the repository call
 * and the one-row rows go red (the echo takes its own id).
 *
 * Stubbed: the gate (granted), the audit log (recorded), the shared event
 * repository's append (recorded: the row it writes, the push it fires), and
 * the delivery after commit (the row stays owed, so it can be read).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

interface Echo {
  id: string;
  type: string;
  timestamp?: Date;
  proposalId?: string;
  isAgent?: boolean;
  data?: Record<string, unknown>;
}

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  /** The fact type whose owe fails now (`captureOwedFacts`'s `failType`). */
  failOwe: null as string | null,
  /** Every append on the shared repository (the row, and its push). */
  echoes: [] as Echo[],
  /** Every audit row the doors wrote. */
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
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: {
      append: async (e: Echo) => {
        h.echoes.push(e);
        return e;
      },
    },
  };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { captureOwedFacts } = await import("../../__tests__/owed-facts.js");
  return {
    ...actual,
    ...captureOwedFacts(actual, () => undefined, {
      failType: () => h.failOwe,
    }),
    emitSideEffects: async () => undefined,
    getBoss: () => ({ send: async () => null }),
    // Delivered after commit on a pod; here the row stays owed to be read.
    dispatchOwed: async () => 0,
  };
});
vi.mock("../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));
vi.mock("../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: async (opts: Record<string, unknown>) => {
    h.audits.push(opts);
    return null;
  },
}));
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));
vi.mock("../../utils/property-relation-sync.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  syncPropertyToRelations: async () => undefined,
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { entitiesRouter } from "../entities.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);

const USER = "11111111-1111-4111-8111-111111111111";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const caller = () =>
  entitiesRouter.createCaller({
    db: undefined,
    authenticated: true,
    userId: USER,
    workspaceId: null,
  } as never);

/** The owed rows of one subject: `{ id, type }`. */
const owedOf = (subjectId: string) =>
  q<{ id: string; type: string; created_at: Date }>(
    `select id, type, created_at from event_outbox where subject_key = $1 order by created_at`,
    [`entity:${subjectId}`]
  );

const echoesOf = (type: string) => h.echoes.filter((e) => e.type === type);
/** The `.completed` audit rows of one entity action (`.requested` is the gate's). */
const completedAudits = (action: string) =>
  h.audits.filter(
    (a) =>
      a.subjectType === "entity" &&
      a.action === action &&
      a.phase === "completed"
  );

async function seedEntity(deleted = false): Promise<string> {
  const [profile] = await q<{ id: string }>(
    `select id from profiles where slug = 'note'`
  );
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, deleted_at)
     values ($1, $2, null, $3, 'note', 'Seeded', '{}'::jsonb, $4)`,
    [id, USER, profile!.id, deleted ? new Date() : null]
  );
  return id;
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
  await q(`insert into users (id, email) values ($1, 'owner@x.test')`, [USER]);
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints)
     values (gen_random_uuid(),'note','Note','kind','system','pod',null,true,'{}'::jsonb)`
  );
}, 120_000);

beforeEach(() => {
  h.failOwe = null;
  h.echoes = [];
  h.audits = [];
});

describe("entities.create owes its fact in the create's transaction", () => {
  it("one owed row, and its ONE events row is the echo under the owed id", async () => {
    const title = `Owed ${randomUUID()}`;
    const res = (await caller().create({
      profileSlug: "note",
      title,
    } as never)) as { id: string };
    const owed = await owedOf(res.id);
    expect(owed.map((o) => o.type)).toEqual(["entity.create.completed"]);
    const echoes = echoesOf("entity.create.completed");
    expect(echoes).toHaveLength(1);
    expect(echoes[0]!.id).toBe(owed[0]!.id);
    expect(new Date(echoes[0]!.timestamp!).getTime()).toBe(
      new Date(owed[0]!.created_at).getTime()
    );
    // It carries what the audit row did (`profileSlug`), and the record.
    expect(echoes[0]!.data).toMatchObject({ profileSlug: "note", title });
    // No second row of the fact.
    expect(completedAudits("create")).toEqual([]);
  });

  it("a failed owe rolls the create back: no row, nothing owed, NO echo", async () => {
    const title = `Rolled back ${randomUUID()}`;
    h.failOwe = "entity.create.completed";
    await expect(
      caller().create({ profileSlug: "note", title } as never)
    ).rejects.toThrow();
    const [n] = await q<{ n: number }>(
      `select count(*)::int as n from entities where title = $1`,
      [title]
    );
    expect(n!.n).toBe(0);
    expect(h.echoes).toEqual([]);
  });
});

describe("entities.update owes its fact in the update's transaction", () => {
  it("one owed row, and its ONE events row is the echo under the owed id", async () => {
    const id = await seedEntity();
    await caller().update({ id, title: "Renamed" } as never);
    const owed = await owedOf(id);
    expect(owed.map((o) => o.type)).toEqual(["entity.update.completed"]);
    const echoes = echoesOf("entity.update.completed");
    expect(echoes).toHaveLength(1);
    expect(echoes[0]!.id).toBe(owed[0]!.id);
    expect(completedAudits("update")).toEqual([]);
  });

  it("a failed owe rolls the update back: the title stays, NO echo", async () => {
    const id = await seedEntity();
    h.failOwe = "entity.update.completed";
    await expect(
      caller().update({ id, title: "Never" } as never)
    ).rejects.toThrow();
    const [row] = await q<{ title: string }>(
      `select title from entities where id = $1`,
      [id]
    );
    expect(row!.title).toBe("Seeded");
    expect(await owedOf(id)).toEqual([]);
    expect(h.echoes).toEqual([]);
  });
});

describe("entities.delete and entities.restore owe their fact in the write's transaction", () => {
  it("delete: one owed row, its audit row under the owed id", async () => {
    const id = await seedEntity();
    await caller().delete({ id } as never);
    const owed = await owedOf(id);
    expect(owed.map((o) => o.type)).toEqual(["entity.delete.completed"]);
    const audits = completedAudits("delete");
    expect(audits).toHaveLength(1);
    expect(audits[0]!.id).toBe(owed[0]!.id);
  });

  it("delete: a failed owe leaves the row live, nothing owed or logged", async () => {
    const id = await seedEntity();
    h.failOwe = "entity.delete.completed";
    await expect(caller().delete({ id } as never)).rejects.toThrow();
    const [row] = await q<{ deleted_at: Date | null }>(
      `select deleted_at from entities where id = $1`,
      [id]
    );
    expect(row!.deleted_at).toBeNull();
    expect(await owedOf(id)).toEqual([]);
    expect(completedAudits("delete")).toEqual([]);
  });

  it("restore: one owed row, its audit row under the owed id", async () => {
    const id = await seedEntity(true);
    await caller().restore({ id } as never);
    const owed = await owedOf(id);
    expect(owed.map((o) => o.type)).toEqual(["entity.restore.completed"]);
    const audits = completedAudits("restore");
    expect(audits).toHaveLength(1);
    expect(audits[0]!.id).toBe(owed[0]!.id);
  });

  it("restore: a failed owe leaves the row deleted, nothing owed or logged", async () => {
    const id = await seedEntity(true);
    h.failOwe = "entity.restore.completed";
    await expect(caller().restore({ id } as never)).rejects.toThrow();
    const [row] = await q<{ deleted_at: Date | null }>(
      `select deleted_at from entities where id = $1`,
      [id]
    );
    expect(row!.deleted_at).not.toBeNull();
    expect(await owedOf(id)).toEqual([]);
    expect(completedAudits("restore")).toEqual([]);
  });

  it("restore of a live row owes nothing (refused, as before)", async () => {
    const id = await seedEntity();
    await expect(caller().restore({ id } as never)).rejects.toThrow(
      /not deleted/
    );
    expect(await owedOf(id)).toEqual([]);
  });
});
