/**
 * Whose lead or client is it to work on? A record kept in no space is worked on
 * from the spaces that use its lead or client role (`spaceToWorkFrom`), and the
 * same for a list (`workedOnWhere`). The two are held together over every
 * person, record and act.
 *
 * Rows rule out: a seat that only reads; a space that does not use the role; a
 * role taken off; another role; a person or company without one, whatever its
 * home; an archived space; a space the calling key does not reach; anybody who
 * cannot read the record.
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

import { and, eq, runWithGrant, type KeyGrant } from "@synap/database";
import { entities } from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { entityReadVisibleWhere } from "../access/entity-read-floor.js";
import {
  spaceToWorkFrom,
  workedOnWhere,
  type WorkAct,
} from "./record-write-rule.js";

const AUTHOR = randomUUID(); // added every record; owns no seat below
const COLLEAGUE = randomUUID(); // edits in Clients
const VIEWER = randomUUID(); // reads in Clients
const BOTH = randomUUID(); // reads in Clients, edits in Client work
const EVERYWHERE = randomUUID(); // edits in Clients, Client work and Old
const ELSEWHERE = randomUUID(); // edits in Finance, which uses no such role
const SEAT_ONLY = randomUUID(); // edits in Clients, no member of the pod
const NOBODY = randomUUID(); // a pod member with no seat
const UNSEATED = randomUUID(); // owns Studio, and holds no seat in it
const PEOPLE = {
  AUTHOR,
  COLLEAGUE,
  VIEWER,
  BOTH,
  EVERYWHERE,
  ELSEWHERE,
  SEAT_ONLY,
  NOBODY,
  UNSEATED,
};

const OLD = randomUUID(); // archived; uses the role
const CLIENTS = randomUUID();
const CLIENT_WORK = randomUUID();
const FINANCE = randomUUID();
const STUDIO = randomUUID();

const PERSON = randomUUID();
const CLIENT = randomUUID(); // shared: Clients', granted to Client work, Old and Studio
const LEAD = randomUUID(); // Client work's own
const PARTNER = randomUUID(); // shared: Clients'
const OWN_CLIENT = randomUUID(); // a "client" of Finance's own

const ACTS: WorkAct[] = ["record.correct", "record.status", "role.change"];

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const record = async (over: {
  role?: string;
  roleIn?: string | null;
  off?: boolean;
  workspaceId?: string;
  home?: string;
  deleted?: boolean;
}): Promise<string> => {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, home_workspace_id, profile_id, type, title, properties, deleted_at)
     values ($1, $2, $3, $4, $5, 'person', 'Ada', '{}', $6)`,
    [
      id,
      AUTHOR,
      over.workspaceId ?? null,
      over.home ?? null,
      PERSON,
      over.deleted ? new Date() : null,
    ]
  );
  if (over.role)
    await q(
      `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, properties, metadata, deleted_at)
       values ($1, $2, $3, $4, $5, '{}', '{}', $6)`,
      [
        randomUUID(),
        id,
        over.role,
        AUTHOR,
        over.roleIn ?? null,
        over.off ? new Date() : null,
      ]
    );
  return id;
};
const RECORDS: Record<string, string> = {};

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const [name, id] of Object.entries(PEOPLE)) {
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${name}@x.test`]
    );
    if (id !== SEAT_ONLY)
      await q(
        `insert into pod_members (id, user_id, pod_role) values ($1, $2, 'member')`,
        [randomUUID(), id]
      );
  }
  for (const [id, name, made, archived, owner] of [
    [OLD, "Old", "2026-01-01", "2026-06-01", "somebody"],
    [CLIENTS, "Clients", "2026-02-01", null, "somebody"],
    [CLIENT_WORK, "Client work", "2026-03-01", null, "somebody"],
    [FINANCE, "Finance", "2026-04-01", null, "somebody"],
    [STUDIO, "Studio", "2026-05-01", null, UNSEATED],
  ])
    await q(
      `insert into workspaces (id, name, owner_id, settings, created_at, archived_at)
       values ($1, $2, $5, '{}'::jsonb, $3, $4)`,
      [id, name, made, archived, owner]
    );
  for (const [space, user, role] of [
    [CLIENTS, COLLEAGUE, "editor"],
    [CLIENTS, VIEWER, "viewer"],
    [CLIENTS, BOTH, "viewer"],
    [CLIENT_WORK, BOTH, "editor"],
    [CLIENTS, EVERYWHERE, "admin"],
    [CLIENT_WORK, EVERYWHERE, "owner"],
    [OLD, EVERYWHERE, "owner"],
    [FINANCE, ELSEWHERE, "editor"],
    [CLIENTS, SEAT_ONLY, "editor"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), space, user, role]
    );
  await q(
    `insert into profiles (id, slug, display_name, scope, profile_kind, entity_scope, workspace_id, is_active)
     values ($1, 'person', 'Person', 'system', 'kind', 'pod', null, true),
            ($2, 'client', 'Client', 'shared', 'role', 'pod', $6, true),
            ($3, 'lead', 'Lead', 'workspace', 'role', 'pod', $7, true),
            ($4, 'partner', 'Partner', 'shared', 'role', 'pod', $6, true),
            ($5, 'client', 'Client', 'workspace', 'role', 'pod', $8, true)`,
    [PERSON, CLIENT, LEAD, PARTNER, OWN_CLIENT, CLIENTS, CLIENT_WORK, FINANCE]
  );
  for (const space of [CLIENT_WORK, OLD, STUDIO])
    await q(
      `insert into space_access (object_type, object_id, workspace_id) values ('profile', $1, $2)`,
      [CLIENT, space]
    );
  Object.assign(RECORDS, {
    client: await record({ role: CLIENT }),
    lead: await record({ role: LEAD, roleIn: CLIENT_WORK }),
    former: await record({ role: CLIENT, off: true }),
    partner: await record({ role: PARTNER }),
    plain: await record({}),
    homed: await record({ home: CLIENTS }),
    trashed: await record({ role: CLIENT, deleted: true }),
    placed: await record({ role: CLIENT, workspaceId: FINANCE }),
  });
}, 120_000);

const from = (
  who: string,
  what: string,
  lookedFrom: string | null = null,
  act: WorkAct = "record.correct"
) => spaceToWorkFrom(RECORDS[what]!, who, act, lookedFrom);

describe("a lead or a client is worked on in the spaces that use it", () => {
  it.each(ACTS)(
    "%s: by whoever may edit there, and nobody else",
    async (act) => {
      expect(await from(COLLEAGUE, "client", null, act)).toBe(CLIENTS);
      expect(await from(BOTH, "client", null, act)).toBe(CLIENT_WORK);
      expect(await from(UNSEATED, "client", null, act)).toBe(STUDIO);
      for (const who of [VIEWER, ELSEWHERE, NOBODY])
        expect(await from(who, "client", null, act)).toBeNull();
    }
  );

  it("a role one space keeps itself: only there", async () => {
    expect(await from(BOTH, "lead")).toBe(CLIENT_WORK);
    expect(await from(COLLEAGUE, "lead")).toBeNull();
  });

  it("not once the role is taken off, nor for another role or none, whatever its home", async () => {
    for (const what of ["former", "partner", "plain", "homed"])
      expect([what, await from(COLLEAGUE, what)]).toEqual([what, null]);
    // They read those two, so it is the rule and not the read that refuses.
    expect(await reads(COLLEAGUE, "partner")).toBe(true);
    expect(await reads(COLLEAGUE, "homed")).toBe(true);
  });

  it("a record kept in a space is that space's gate's, and a trashed one nobody's", async () => {
    expect(await from(ELSEWHERE, "placed")).toBeNull();
    expect(await from(EVERYWHERE, "placed")).toBeNull();
    expect(await from(EVERYWHERE, "trashed")).toBeNull();
  });
});

describe("of several spaces", () => {
  it("the one they look from, else the oldest that is not archived", async () => {
    expect(await from(EVERYWHERE, "client", CLIENT_WORK)).toBe(CLIENT_WORK);
    expect(await from(EVERYWHERE, "client", CLIENTS)).toBe(CLIENTS);
    for (const elsewhere of [null, OLD, FINANCE])
      expect(await from(EVERYWHERE, "client", elsewhere)).toBe(CLIENTS);
    // Looking from where they only read does not make them a reader only.
    expect(await from(BOTH, "client", CLIENTS)).toBe(CLIENT_WORK);
  });

  it("before the oldest, one that keeps the role itself", async () => {
    const id = await record({ role: CLIENT });
    await q(
      `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, properties, metadata)
       values ($1, $2, $3, $4, $5, '{}', '{}')`,
      [randomUUID(), id, LEAD, AUTHOR, CLIENT_WORK]
    );
    expect(await spaceToWorkFrom(id, EVERYWHERE, "record.correct", null)).toBe(
      CLIENT_WORK
    );
    await q(`delete from entities where id = $1`, [id]);
  });

  it("only those the calling key reaches", async () => {
    const limited = (space: string) =>
      ({
        scopes: [
          {
            permissions: ["entity.read", "entity.update"],
            workspaceIds: [space],
            projectIds: null,
            entityIds: null,
          },
        ],
        clientId: null,
      }) as unknown as KeyGrant;
    const through = (space: string, who: string) =>
      runWithGrant(limited(space), () => from(who, "client"));
    expect(await through(CLIENT_WORK, EVERYWHERE)).toBe(CLIENT_WORK);
    expect(await through(CLIENT_WORK, COLLEAGUE)).toBeNull();
    expect(await through(FINANCE, EVERYWHERE)).toBeNull();
  });
});

const reads = async (who: string, what: string) => {
  const db = (await h.init()) as typeof import("@synap/database").db;
  const rows = await db
    .select({ id: entities.id })
    .from(entities)
    .where(and(eq(entities.id, RECORDS[what]!), entityReadVisibleWhere(who)));
  return rows.length === 1;
};

describe("over every person, record and act", () => {
  it("a list says the same, and nobody works on what they cannot read", async () => {
    const db = (await h.init()) as typeof import("@synap/database").db;
    let worked = 0;
    for (const [name, who] of Object.entries(PEOPLE))
      for (const act of ACTS) {
        const listed = new Set(
          (
            await db
              .select({ id: entities.id })
              .from(entities)
              .where(
                and(await workedOnWhere(who, act), eq(entities.type, "person"))
              )
          ).map((row) => row.id)
        );
        for (const [what, id] of Object.entries(RECORDS)) {
          const one = (await spaceToWorkFrom(id, who, act, null)) !== null;
          expect([name, act, what, listed.has(id)]).toEqual([
            name,
            act,
            what,
            one,
          ]);
          if (one) {
            expect([name, what, await reads(who, what)]).toEqual([
              name,
              what,
              true,
            ]);
            worked++;
          }
        }
      }
    expect(worked).toBeGreaterThan(0);
  });

  it("somebody with a seat and no place in the pod works on it once they read it", async () => {
    expect((await from(SEAT_ONLY, "client")) !== null).toBe(
      await reads(SEAT_ONLY, "client")
    );
  });
});
