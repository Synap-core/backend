/**
 * The configuration doors OWE their fact in the write's own transaction
 * (durable events W-d2): templates, tools, skills, a space, a project and an
 * API key, each through its REAL door on PGlite with every @synap/database
 * table and the REAL event outbox (0502).
 *
 * For each door, one row of the table below:
 *   - a successful call leaves exactly ONE `event_outbox` row of the door's
 *     type for its subject (the fact, owed with the write);
 *   - an owe that fails (`captureOwedFacts` `failType`) rolls the write back:
 *     the state the door changes reads as it did before the call, and no row
 *     is owed. Negative control: owe after the commit (as the older emit did)
 *     and the write stays.
 *
 * And a repository's echo (its `events` row, and on the shared repository
 * the SSE / Socket.IO / peer-sync push) waits for the commit (`holdEchoes`,
 * review of #2032): a rolled-back write appends none; a committed one
 * appends its echo, a project's under the owed fact's id.
 *
 * Stubbed: the gate (granted), the audit log, the repositories' echo append
 * (recorded, never written), and the delivery after commit (the row stays
 * owed, so it can be read).
 * Not covered here (costly setup, covered by their own suites): skill
 * create/update, view create/update/delete, the space's other setters, key
 * rotate, the grant replace, the project create/update.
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
  db: null as unknown,
  /** The fact type whose owe fails now (`captureOwedFacts`'s `failType`). */
  failOwe: null as string | null,
  /** Every echo a repository appended (the row it writes, the push it fires). */
  echoes: [] as Array<{ id: string; type: string }>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  // The repositories' echo append: recorded, never written.
  const append = async (e: { id: string; type: string }) => {
    h.echoes.push({ id: e.id, type: e.type });
  };
  class EventRepository {
    constructor() {
      return new Proxy(this, {
        get: (_t, key) => (key === "append" ? append : async () => undefined),
      });
    }
  }
  return {
    ...actual,
    db: h.db,
    getDb: async () => h.db,
    EventRepository,
    eventRepository: { append },
  };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { captureOwedFacts } = await import("./owed-facts.js");
  return {
    ...actual,
    ...captureOwedFacts(actual, () => undefined, {
      failType: () => h.failOwe,
    }),
    emitSideEffects: async () => undefined,
    // Delivered after commit on a pod; here the row stays owed to be read.
    dispatchOwed: async () => 0,
  };
});
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));
vi.mock("../utils/audit-log.js", () => ({ auditLog: async () => null }));
vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));

import { pgliteAllTablesDdl } from "./pglite-ddl.js";
import { templatesRouter } from "../routers/templates.js";
import { toolsRouter } from "../routers/tools.js";
import { skillsRouter } from "../routers/skills.js";
import { workspacesRouter } from "../routers/workspaces.js";
import { apiKeysRouter } from "../routers/api-keys.js";
import { deleteProjectGoverned } from "../services/projects/delete-project.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);

const USER = "11111111-1111-4111-8111-111111111111";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const ctx = () =>
  ({
    db: h.db,
    authenticated: true,
    userId: USER,
    workspaceId: null,
  }) as never;

/** One value of a row's column (`null` when the row is gone). */
const cell = async (table: string, column: string, id: string) =>
  (
    await q<Record<string, unknown>>(
      `select ${column} as v from ${table} where id = $1`,
      [id]
    )
  )[0]?.v ?? null;

const countWhere = async (table: string, column: string, value: string) =>
  (
    await q<{ n: number }>(
      `select count(*)::int as n from ${table} where ${column} = $1`,
      [value]
    )
  )[0]!.n;

interface Door {
  name: string;
  /** The fact's type (`<subjectType>.<action>.completed`). */
  type: string;
  subjectType: string;
  /** Seeds what the door needs; `id` is the subject's, or a name for a create. */
  seed: () => Promise<string>;
  /** Calls the door; returns the subject id. */
  run: (seeded: string) => Promise<string>;
  /** The state the door changes, read before and after a failed owe. */
  state: (seeded: string) => Promise<unknown>;
}

async function seedTemplate(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entity_templates (id, user_id, name, target_type, entity_type, config, is_default, is_public, version)
     values ($1, $2, 'Seeded', 'entity', 'task', '{}'::jsonb, false, false, 1)`,
    [id, USER]
  );
  return id;
}

const DOORS: Door[] = [
  {
    name: "templates.create",
    type: "template.create.completed",
    subjectType: "template",
    seed: async () => `Template ${randomUUID()}`,
    run: async (name) =>
      (
        await templatesRouter.createCaller(ctx()).create({
          name,
          targetType: "entity" as never,
          entityType: "task",
          config: {} as never,
        })
      ).templateId,
    state: (name) => countWhere("entity_templates", "name", name),
  },
  {
    name: "templates.update",
    type: "template.update.completed",
    subjectType: "template",
    seed: seedTemplate,
    run: async (id) => {
      await templatesRouter.createCaller(ctx()).update({ id, name: "Renamed" });
      return id;
    },
    state: (id) => cell("entity_templates", "name", id),
  },
  {
    name: "templates.delete",
    type: "template.delete.completed",
    subjectType: "template",
    seed: seedTemplate,
    run: async (id) => {
      await templatesRouter.createCaller(ctx()).delete({ id });
      return id;
    },
    state: (id) => cell("entity_templates", "name", id),
  },
  {
    name: "tools.create",
    type: "tool.create.completed",
    subjectType: "tool",
    seed: async () => `tool_${randomUUID().slice(0, 8)}`,
    run: async (name) =>
      (
        await toolsRouter
          .createCaller(ctx())
          .create({ name, kind: "api", executor: "is-agent" })
      ).tool!.id,
    state: (name) => countWhere("tools", "name", name),
  },
  {
    name: "tools.delete",
    type: "tool.delete.completed",
    subjectType: "tool",
    seed: async () => {
      const id = randomUUID();
      await q(
        `insert into tools (id, created_by, name, kind, executor, input_schema, config, metadata)
         values ($1, $2, 'seeded_tool', 'api', 'is-agent', '{}'::jsonb, '{}'::jsonb, '{}'::jsonb)`,
        [id, USER]
      );
      return id;
    },
    run: async (id) => {
      await toolsRouter.createCaller(ctx()).delete({ id });
      return id;
    },
    state: (id) => cell("tools", "name", id),
  },
  {
    name: "skills.delete",
    type: "skill.delete.completed",
    subjectType: "skill",
    seed: async () => {
      const id = randomUUID();
      await q(
        `insert into skills (id, user_id, name, kind, scope, status, body, parameters, metadata)
         values ($1, $2, 'Seeded skill', 'instruction', 'user', 'active', 'Be brief.', '{}'::jsonb, '{}'::jsonb)`,
        [id, USER]
      );
      return id;
    },
    run: async (id) => {
      await skillsRouter.createCaller(ctx()).delete({ id });
      return id;
    },
    state: (id) => cell("skills", "name", id),
  },
  {
    name: "workspaces.update (rename)",
    type: "workspace.update.completed",
    subjectType: "workspace",
    seed: async () => {
      const id = randomUUID();
      await q(
        `insert into workspaces (id, name, owner_id, settings, created_at, updated_at)
         values ($1, $2, $3, '{}'::jsonb, now(), now())`,
        [id, `Space ${id.slice(0, 8)}`, USER]
      );
      await q(
        `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner')`,
        [id, USER]
      );
      return id;
    },
    run: async (id) => {
      await workspacesRouter
        .createCaller(ctx())
        .update({ id, name: `Renamed ${id.slice(0, 8)}` });
      return id;
    },
    state: (id) => cell("workspaces", "name", id),
  },
  {
    name: "projects delete (deleteProjectGoverned)",
    type: "project.delete.completed",
    subjectType: "project",
    seed: async () => {
      const id = randomUUID();
      await q(
        `insert into projects (id, user_id, name, status, settings, metadata, created_at, updated_at)
         values ($1, $2, $3, 'active', '{}'::jsonb, '{}'::jsonb, now(), now())`,
        [id, USER, `Project ${id.slice(0, 8)}`]
      );
      return id;
    },
    run: async (id) => {
      await deleteProjectGoverned({ id, userId: USER });
      return id;
    },
    state: (id) => cell("projects", "name", id),
  },
  {
    name: "apiKeys.revoke",
    type: "apiKey.revoke.completed",
    subjectType: "apiKey",
    seed: async () => {
      const id = randomUUID();
      await q(
        `insert into api_keys
           (id, user_id, key_name, key_prefix, key_hash, key_type, scope, is_active, usage_count, created_at)
         values ($1, $2, 'Seeded key', 'synap_user_', $3, 'user_pat', '{hub-protocol.read}', true, 0, now())`,
        [id, USER, `hash-${id}`]
      );
      return id;
    },
    run: async (id) => {
      await apiKeysRouter.createCaller(ctx()).revoke({ keyId: id });
      return id;
    },
    state: (id) => cell("api_keys", "is_active", id),
  },
];

const owedTypes = async (subjectKey: string) =>
  (
    await q<{ type: string }>(
      `select type from event_outbox where subject_key = $1`,
      [subjectKey]
    )
  ).map((r) => r.type);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'a@x.test', 'Antoine', 'human')`,
    [USER]
  );
}, 120_000);

beforeEach(() => {
  h.failOwe = null;
  h.echoes = [];
});

describe("configuration doors owe their fact with the write (W-d2)", () => {
  it.each(DOORS.map((d) => [d.name, d] as const))(
    "%s: the write and ONE owed fact, together",
    async (_name, door) => {
      const seeded = await door.seed();
      const subjectId = await door.run(seeded);
      expect(await owedTypes(`${door.subjectType}:${subjectId}`)).toEqual([
        door.type,
      ]);
    }
  );

  it.each(DOORS.map((d) => [d.name, d] as const))(
    "%s: an owe that fails rolls the write back",
    async (_name, door) => {
      const seeded = await door.seed();
      const before = await door.state(seeded);
      const owedBefore = (
        await q<{ n: number }>(
          `select count(*)::int as n from event_outbox where type = $1`,
          [door.type]
        )
      )[0]!.n;
      h.failOwe = door.type;
      await expect(door.run(seeded)).rejects.toThrow(/owe failed/);
      expect(await door.state(seeded)).toEqual(before);
      expect(
        (
          await q<{ n: number }>(
            `select count(*)::int as n from event_outbox where type = $1`,
            [door.type]
          )
        )[0]!.n
      ).toBe(owedBefore);
    }
  );
});

// THE ECHO WAITS FOR THE COMMIT (review of #2032). A repository built on the
// door's transaction used to append its echo on its own pool connection: the
// row committed before the write did, the shared repository pushed it to SSE,
// Socket.IO and peer sync, and a rolled-back write left both behind. Negative
// control: `holdEchoes` appending at once (the old path) and the rolled-back
// door still records its echo.
describe("a repository's echo is appended only after its write commits", () => {
  const ECHOING = DOORS.filter((d) =>
    [
      "workspaces.update (rename)",
      "projects delete (deleteProjectGoverned)",
    ].includes(d.name)
  );

  it.each(ECHOING.map((d) => [d.name, d] as const))(
    "%s: a rolled-back write appends no echo (no events row, no push)",
    async (_name, door) => {
      const seeded = await door.seed();
      h.failOwe = door.type;
      await expect(door.run(seeded)).rejects.toThrow(/owe failed/);
      expect(h.echoes).toEqual([]);
    }
  );

  it.each(ECHOING.map((d) => [d.name, d] as const))(
    "%s: a committed write appends its echo",
    async (_name, door) => {
      const seeded = await door.seed();
      await door.run(seeded);
      expect(h.echoes.length).toBeGreaterThan(0);
    }
  );

  it("a project's echo carries the owed fact's id: the delivery adopts it as the ONE row", async () => {
    const door = DOORS.find(
      (d) => d.name === "projects delete (deleteProjectGoverned)"
    )!;
    const seeded = await door.seed();
    const subjectId = await door.run(seeded);
    const [owed] = await q<{ id: string }>(
      `select id from event_outbox where subject_key = $1`,
      [`project:${subjectId}`]
    );
    expect(h.echoes.map((e) => e.id)).toContain(owed!.id);
  });
});
