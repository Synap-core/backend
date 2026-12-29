/**
 * What a person's TEAM ROLE lets them write, per kind (0595, design step 4),
 * through the REAL gate (`checkPermissionOrPropose`) and the REAL record
 * doors (`entities.create` / `entities.update`). On PGlite with every
 * @synap/database table and the real 0595 migration (its five default rows);
 * only the event append and side effects are stubbed.
 *
 * Rows, each ruling out a wrong outcome:
 *  - a "Field worker" (update engagements only) changes an engagement: rules
 *    out "a custom role refuses everything";
 *  - it may not create a deal, change an invoice, move an invoice's status,
 *    or turn an engagement into a deal: refused in words, the person AND the
 *    AI acting for them, nothing filed, nothing written (NEGATIVE CONTROL:
 *    drop the check from `evaluatePermission` and these go red);
 *  - the same person where the role is not given (a plain editor seat)
 *    creates a deal: rules out "the role reaches beyond its seat";
 *  - an "Office" role creates and changes every kind, and never deletes,
 *    the AI acting for them neither;
 *  - a plain editor (a system row) writes exactly as before: creates a
 *    deal, changes an invoice, and a deletion still asks first.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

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
        const db = drizzle(client, { schema });
        // PGlite is ONE connection: run a transaction body on the same handle.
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

vi.mock("../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../database/src/client-pg.js", () => h.clientPgModule());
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
  ...(await import("../__tests__/owed-facts.js")).stubOwedFacts(),
  emitSideEffects: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("./audit-log.js", () => ({ auditLog: vi.fn(async () => null) }));
vi.mock("./domain-mutation.js", () => ({
  recordDomainMutation: vi.fn(async () => undefined),
}));
vi.mock("./split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "../__tests__/pglite-ddl.js";
import { checkPermissionOrPropose } from "./permission-check.js";
import { roleRefusal } from "./team-role-write-check.js";
import { entitiesRouter } from "../routers/entities.js";

const OWNER = randomUUID();
const FIELD = randomUUID();
const OFFICE = randomUUID();
const EDITOR = randomUUID();
const FIELD_AGENT = randomUUID();
const OFFICE_AGENT = randomUUID();
const SPACE = randomUUID();
const OTHER_SPACE = randomUUID();
const KIND_IDS: Record<string, string> = {};

const MIGRATION_0595 = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../database/migrations/0595_team_roles.sql"
  ),
  "utf8"
);

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function seed(kind: string, workspaceId = SPACE): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties)
     values ($1, $2, $3, $4, $5, $6, '{}'::jsonb)`,
    [id, OWNER, workspaceId, KIND_IDS[kind], kind, `A ${kind}`]
  );
  return id;
}

type Write = {
  person: string;
  agent?: string;
  action: "create" | "update" | "transition" | "delete";
  kind: string;
  /** For an update: the kind it converts to. */
  to?: string;
  workspaceId?: string;
};

/** One write through the real gate, as the record doors ask it. */
async function gate(w: Write) {
  const workspaceId = w.workspaceId ?? SPACE;
  const data =
    w.action === "create"
      ? { id: randomUUID(), profileSlug: w.kind, title: `New ${w.kind}` }
      : {
          id: await seed(w.kind, workspaceId),
          ...(w.to ? { profileSlug: w.to } : {}),
        };
  return checkPermissionOrPropose({
    userId: w.person,
    ...(w.agent ? { agentUserId: w.agent } : {}),
    workspaceId,
    subjectType: "entity",
    action: w.action,
    source: w.agent ? "intelligence" : "user",
    data,
  });
}

const filed = async () =>
  (await q<{ n: number }>(`select count(*)::int as n from proposals`)).rows[0]!
    .n;
const countOf = async (kind: string) =>
  (
    await q<{ n: number }>(
      `select count(*)::int as n from entities where type = $1`,
      [kind]
    )
  ).rows[0]!.n;

const doors = (person: string) =>
  entitiesRouter.createCaller({
    authenticated: true,
    userId: person,
    workspaceId: SPACE,
  } as never);

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));
  await h.client!.exec(MIGRATION_0595);
  const role = async (name: string, permissions: string[]) =>
    (
      await q<{ id: string }>(
        `insert into grant_roles (name, permissions, for_people, base, came_from)
         values ($1, $2::text[], true, 'editor', 'person') returning id`,
        [name, permissions]
      )
    ).rows[0]!.id;
  const fieldWorker = await role("Field worker", [
    "entity.engagement.read",
    "entity.engagement.update",
    "entity.deal.read",
    "entity.invoice.read",
  ]);
  const office = await role("Office", [
    "entity.*.read",
    "entity.*.create",
    "entity.*.update",
  ]);
  for (const [id, email] of [
    [OWNER, "owner@x.test"],
    [FIELD, "field@x.test"],
    [OFFICE, "office@x.test"],
    [EDITOR, "editor@x.test"],
  ] as const)
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, email]
    );
  for (const [id, person] of [
    [FIELD_AGENT, FIELD],
    [OFFICE_AGENT, OFFICE],
  ] as const)
    await q(
      `insert into users (id, email, user_type, created_by_user_id, agent_type)
       values ($1, $2, 'agent', $3, 'claude-code')`,
      [id, `agent-${id}@x.test`, person]
    );
  for (const [id, name] of [
    [SPACE, "Jobs"],
    [OTHER_SPACE, "Sales"],
  ] as const) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, $2, $3, '{}'::jsonb)`,
      [id, name, OWNER]
    );
    for (const [userId, seat, teamRole] of [
      [OWNER, "owner", null],
      [FIELD, "editor", id === SPACE ? fieldWorker : null],
      [OFFICE, "editor", id === SPACE ? office : null],
      [EDITOR, "editor", null],
    ] as const)
      await q(
        `insert into workspace_members (workspace_id, user_id, role, team_role_id) values ($1, $2, $3, $4)`,
        [id, userId, seat, teamRole]
      );
  }
  for (const slug of ["engagement", "deal", "invoice"]) {
    const { rows } = await q<{ id: string }>(
      `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints)
       values (gen_random_uuid(), $1, $1, 'kind', 'system', 'workspace', null, true, '{}'::jsonb) returning id`,
      [slug]
    );
    KIND_IDS[slug] = rows[0]!.id;
  }
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(`delete from proposals;`);
});

describe("a Field worker writes only what its role allows", () => {
  it("changes an engagement", async () => {
    expect(
      await gate({ person: FIELD, action: "update", kind: "engagement" })
    ).toEqual({ granted: true });
    expect(
      await gate({ person: FIELD, action: "transition", kind: "engagement" })
    ).toEqual({ granted: true });
  });

  it("creates no deal, changes no invoice: the person and their AI, nothing filed", async () => {
    for (const agent of [undefined, FIELD_AGENT]) {
      expect(
        await gate({ person: FIELD, agent, action: "create", kind: "deal" })
      ).toEqual({
        denied: true,
        reason: roleRefusal("Field worker", "entity.deal.create"),
      });
      expect(
        await gate({ person: FIELD, agent, action: "update", kind: "invoice" })
      ).toEqual({
        denied: true,
        reason: roleRefusal("Field worker", "entity.invoice.update"),
      });
      expect(
        await gate({
          person: FIELD,
          agent,
          action: "transition",
          kind: "invoice",
        })
      ).toEqual({
        denied: true,
        reason: roleRefusal("Field worker", "entity.invoice.update"),
      });
      // A convert must be allowed on the kind it becomes too.
      expect(
        await gate({
          person: FIELD,
          agent,
          action: "update",
          kind: "engagement",
          to: "deal",
        })
      ).toEqual({
        denied: true,
        reason: roleRefusal("Field worker", "entity.deal.update"),
      });
    }
    expect(await filed()).toBe(0);
  });

  it("the real doors refuse and write nothing", async () => {
    const deals = await countOf("deal");
    for (const agentUserId of [undefined, FIELD_AGENT])
      await expect(
        doors(FIELD).create({
          profileSlug: "deal",
          title: "Big deal",
          ...(agentUserId ? { agentUserId, source: "intelligence" } : {}),
        } as never)
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: roleRefusal("Field worker", "entity.deal.create"),
      });
    expect(await countOf("deal")).toBe(deals);

    const invoice = await seed("invoice");
    for (const agentUserId of [undefined, FIELD_AGENT])
      await expect(
        doors(FIELD).update({
          id: invoice,
          title: "Paid in full",
          ...(agentUserId ? { agentUserId, source: "intelligence" } : {}),
        } as never)
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: roleRefusal("Field worker", "entity.invoice.update"),
      });
    const { rows } = await q<{ title: string }>(
      `select title from entities where id = $1`,
      [invoice]
    );
    expect(rows[0]!.title).toBe("A invoice");
    expect(await filed()).toBe(0);
  });

  it("where the role is not given, the same person writes as an editor", async () => {
    expect(
      await gate({
        person: FIELD,
        action: "create",
        kind: "deal",
        workspaceId: OTHER_SPACE,
      })
    ).toEqual({ granted: true });
  });
});

describe("an Office role creates and changes everything, and never deletes", () => {
  it("creates and changes every kind", async () => {
    for (const kind of ["engagement", "deal", "invoice"]) {
      expect(await gate({ person: OFFICE, action: "create", kind })).toEqual({
        granted: true,
      });
      expect(await gate({ person: OFFICE, action: "update", kind })).toEqual({
        granted: true,
      });
    }
  });

  it("deletes nothing, nor does the AI acting for them", async () => {
    for (const agent of [undefined, OFFICE_AGENT])
      expect(
        await gate({ person: OFFICE, agent, action: "delete", kind: "invoice" })
      ).toEqual({
        denied: true,
        reason: roleRefusal("Office", "entity.invoice.delete"),
      });
    expect(await filed()).toBe(0);
  });
});

describe("a system role writes exactly as before", () => {
  it("a plain editor creates, changes, and asks before deleting", async () => {
    expect(
      await gate({ person: EDITOR, action: "create", kind: "deal" })
    ).toEqual({ granted: true });
    expect(
      await gate({ person: EDITOR, action: "update", kind: "invoice" })
    ).toEqual({ granted: true });
    expect(
      await gate({ person: EDITOR, action: "delete", kind: "invoice" })
    ).toMatchObject({ granted: false, proposalId: expect.any(String) });
  });
});
