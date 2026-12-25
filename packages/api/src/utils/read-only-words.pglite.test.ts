/**
 * What somebody is told when they may read a role or a record but not change
 * it, through the real `entities.updateFacet` / `detachFacet` and the real
 * `moveStatus`, on PGlite. It said "not found" to people looking at it; a
 * playbook step that could not move its subject gave that as its reason.
 *
 * Rows rule out: a reader told "not found"; somebody who cannot read it told
 * anything else; any write by either.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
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
        // PGlite is ONE connection: run a transaction body on the same handle
        // (atomicity is not under test).
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
      }
      return state.db;
    },
    // The gate's reads inside @synap/database import `db` from its client
    // module, not from the package entry: route that onto the same PGlite.
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        // The event store reads through the raw client, not through Drizzle.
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
  emitSideEffects: vi.fn(async () => undefined),
  // A door owes its fact for real (`event_outbox`); the after-commit
  // delivery is not run.
  dispatchOwed: async () => 0,
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("@synap/storage", () => ({ storage: {} }));
vi.mock("./chat-realtime-broadcast.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitChatEvent: () => undefined,
}));
vi.mock("./audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => null),
}));
vi.mock("./domain-mutation.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  recordDomainMutation: vi.fn(async () => undefined),
}));
vi.mock("./split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { entitiesRouter } from "../routers/entities.js";
import { moveStatus } from "../services/lifecycle/move-status.js";

const AUTHOR = randomUUID();
const COLLEAGUE = randomUUID(); // edits in CRM
const VIEWER = randomUUID(); // only reads in CRM
const OUTSIDER = randomUUID(); // a pod member, not in CRM
const CRM = randomUUID();
const PERSON_KIND = randomUUID();
const LEAD = randomUUID(); // shared, granted to CRM: its role names no space
const VIP = randomUUID(); // CRM's own role
const STAGE = randomUUID();

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

let person = "";
let lead = "";
let vip = "";

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [AUTHOR, COLLEAGUE, VIEWER, OUTSIDER]) {
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@x.test`]
    );
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1, $2, 'member')`,
      [randomUUID(), id]
    );
  }
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'CRM', $2, '{}'::jsonb)`,
    [CRM, AUTHOR]
  );
  for (const [user, role] of [
    [AUTHOR, "owner"],
    [COLLEAGUE, "editor"],
    [VIEWER, "viewer"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), CRM, user, role]
    );
  await q(
    `insert into profiles (id, slug, display_name, scope, profile_kind, entity_scope, workspace_id, is_active)
     values ($1, 'person', 'Person', 'system', 'kind', 'pod', null, true),
            ($2, 'lead', 'Lead', 'shared', 'role', 'pod', $4, true),
            ($3, 'vip', 'VIP', 'workspace', 'role', 'pod', $4, true)`,
    [PERSON_KIND, LEAD, VIP, CRM]
  );
  await q(
    `insert into property_defs (id, slug, value_type, constraints) values ($1, 'stage', 'enum', $2::jsonb)`,
    [
      STAGE,
      JSON.stringify({
        enumOptions: [
          { key: "new", label: "New", category: "open" },
          { key: "qualified", label: "Qualified", category: "active" },
        ],
      }),
    ]
  );
  for (const profile of [PERSON_KIND, LEAD, VIP])
    await q(
      `insert into profile_properties (profile_id, property_def_id, is_lifecycle) values ($1, $2, true)`,
      [profile, STAGE]
    );
  person = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, status, status_category, properties)
     values ($1, $2, null, $3, 'person', 'Ada', 'new', 'open', '{"stage":"new"}')`,
    [person, AUTHOR, PERSON_KIND]
  );
  lead = randomUUID();
  vip = randomUUID();
  await q(
    `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, status, status_category, properties, metadata)
     values ($1, $3, $4, $6, null, 'new', 'open', '{"stage":"new"}', '{}'),
            ($2, $3, $5, $6, $7, 'new', 'open', '{"stage":"new"}', '{}')`,
    [lead, vip, person, LEAD, VIP, AUTHOR, CRM]
  );
}, 120_000);

const as = async (userId: string) =>
  entitiesRouter.createCaller({
    db: await h.init(),
    authenticated: true,
    userId,
    // The door refuses a space one is not in: they ask from no space.
    workspaceId: userId === OUTSIDER ? null : CRM,
  } as never);
const rows = async () => ({
  facets: (
    await q(
      `select id, status, properties, deleted_at from entity_facets order by id`
    )
  ).rows,
  person: (await q(`select status from entities where id = $1`, [person])).rows,
});

const READ_ONLY_LEAD =
  "You can read this role but not change it. Ask the person who added it, or somebody who can edit in a space that uses it.";

describe("a role somebody can read but not change", () => {
  it.each([
    ["its fields", { properties: { note: "x" } }],
    ["its status", { status: "qualified" }],
  ])("a viewer changing %s is told so", async (_what, change) => {
    const before = await rows();
    await expect(
      (await as(VIEWER)).updateFacet({ facetId: lead, ...change })
    ).rejects.toMatchObject({ code: "FORBIDDEN", message: READ_ONLY_LEAD });
    expect(await rows()).toEqual(before);
  });

  it("a colleague taking it off is told so", async () => {
    const before = await rows();
    await expect(
      (await as(COLLEAGUE)).detachFacet({ facetId: lead })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("not take it off"),
    });
    expect(await rows()).toEqual(before);
  });

  it("a viewer of a space's own role is sent to who can edit there", async () => {
    await expect(
      (await as(VIEWER)).updateFacet({ facetId: vip, status: "qualified" })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("somebody who can edit in its space"),
    });
  });

  it.each([
    ["shared", () => lead],
    ["a space's own", () => vip],
  ])(
    "somebody who cannot read it still finds nothing (%s role)",
    async (_which, facet) => {
      const before = await rows();
      for (const act of [
        async () =>
          (await as(OUTSIDER)).updateFacet({
            facetId: facet(),
            status: "qualified",
          }),
        async () => (await as(OUTSIDER)).detachFacet({ facetId: facet() }),
      ])
        await expect(act()).rejects.toMatchObject({
          code: "NOT_FOUND",
          message: `Facet not found: ${facet()}`,
        });
      expect(await rows()).toEqual(before);
    }
  );
});

describe("the status door, which a playbook step goes through", () => {
  const move = (userId: string, role: boolean) =>
    moveStatus({
      entityId: person,
      ...(role ? { facetId: lead } : {}),
      to: "qualified",
      actor: { kind: "human", userId },
    });

  it("gives a reader the reason, for a role and for the record itself", async () => {
    const before = await rows();
    expect(await move(VIEWER, true)).toEqual({
      status: "refused",
      code: "READ_ONLY",
      reason: READ_ONLY_LEAD,
    });
    // The role shares the record with them: they read it, they do not own it.
    expect(await move(COLLEAGUE, false)).toEqual({
      status: "refused",
      code: "READ_ONLY",
      reason:
        "You can read this record but not change its status. Ask the person it belongs to.",
    });
    expect(await rows()).toEqual(before);
  });

  it("tells somebody who cannot read it nothing", async () => {
    for (const role of [true, false])
      expect(await move(OUTSIDER, role)).toEqual({
        status: "refused",
        code: "NOT_FOUND",
        reason: "Entity not found",
      });
  });

  it("still moves it for the person who added it", async () => {
    expect(await move(AUTHOR, true)).toMatchObject({ status: "moved" });
  });
});
