/**
 * Whose lead or client is it to work on? A record kept in no space is worked on
 * from the spaces that use its lead or client role (`spaceToWorkFrom`), and the
 * same for a list (`workedOnWhere`). The two are held together over every
 * person, record and act; then the doors that ask them are walked for real.
 *
 * Rows rule out: a seat that only reads; a space that does not use the role; a
 * role taken off; another role; a person or company without one, whatever its
 * home; an archived space; a space the calling key does not reach; anybody who
 * cannot read the record.
 */
import { describe, it, expect, afterAll, beforeAll, vi } from "vitest";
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
vi.mock("./split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

vi.mock("../services/presence/mode.js", async () =>
  (
    await import("../services/presence/__tests__/mode-double.js")
  ).presenceModeDouble()
);
vi.mock("../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logRequested: vi.fn(async () => undefined),
}));
vi.mock("./domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));

import {
  and,
  eq,
  proposals,
  runWithActingAgent,
  runWithGrant,
  type KeyGrant,
} from "@synap/database";
import { entities } from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { entityReadVisibleWhere } from "../access/entity-read-floor.js";
import { entitiesRouter } from "../routers/entities.js";
import { workspacesRouter } from "../routers/workspaces.js";
import { dispatchProposalApproval } from "../routers/proposals/execution-registry.js";
import { registerApproveExecutors } from "../routers/proposals/approve-executors.js";
import { auditLog } from "./audit-log.js";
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
const READS_ONLY = randomUUID(); // reads in Clients, edits in Finance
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
  READS_ONLY,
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
const STAGE = randomUUID();
const PROJECT = randomUUID();
const AGENT = randomUUID(); // the colleague's
const PROJECT_AGENT = randomUUID(); // of an editor of the project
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
    [CLIENTS, READS_ONLY, "viewer"],
    [FINANCE, READS_ONLY, "editor"],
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
  await q(`update users set name = 'Ada Lovelace' where id = $1`, [AUTHOR]);
  for (const [agent, person] of [
    [AGENT, COLLEAGUE],
    [PROJECT_AGENT, ELSEWHERE],
  ])
    await q(
      `insert into users (id, email, user_type, created_by_user_id, agent_type)
       values ($1, $2, 'agent', $3, 'claude-code')`,
      [agent, `${agent}@x.test`, person]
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
  for (const profile of [PERSON, CLIENT])
    await q(
      `insert into profile_properties (profile_id, property_def_id, is_lifecycle) values ($1, $2, true)`,
      [profile, STAGE]
    );
  await q(
    `insert into projects (id, name, user_id, status) values ($1, 'Shared', $2, 'active')`,
    [PROJECT, AUTHOR]
  );
  await q(
    `insert into project_members (id, project_id, user_id, role) values ($1, $2, $3, 'editor')`,
    [randomUUID(), PROJECT, ELSEWHERE]
  );
  registerApproveExecutors();
  Object.assign(RECORDS, {
    client: await record({ role: CLIENT }),
    lead: await record({ role: LEAD, roleIn: CLIENT_WORK }),
    former: await record({ role: CLIENT, off: true, home: CLIENTS }),
    formerOwn: await record({
      role: LEAD,
      roleIn: CLIENT_WORK,
      off: true,
      home: CLIENT_WORK,
    }),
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
      for (const who of [VIEWER, ELSEWHERE, READS_ONLY, NOBODY, UNSEATED])
        expect(await from(who, "client", null, act)).toBeNull();
    }
  );

  it("a role one space keeps itself: only there", async () => {
    expect(await from(BOTH, "lead")).toBe(CLIENT_WORK);
    expect(await from(COLLEAGUE, "lead")).toBeNull();
  });

  it("not once the role is taken off, nor for another role or none, whatever its home", async () => {
    expect(await from(COLLEAGUE, "plain")).toBeNull();
    // They read these, so it is the rule and not the read that refuses.
    for (const [who, what] of [
      [COLLEAGUE, "former"],
      [BOTH, "formerOwn"],
      [COLLEAGUE, "partner"],
      [COLLEAGUE, "homed"],
      [READS_ONLY, "client"],
    ] as const)
      expect([what, await reads(who, what), await from(who, what)]).toEqual([
        what,
        true,
        null,
      ]);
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

describe("at the doors", () => {
  /** A client AUTHOR keeps in no space, with a phone. */
  const client = async (over: { off?: boolean; home?: string } = {}) => {
    const id = await record({ role: CLIENT, ...over });
    await q(
      `update entities set status = 'new', status_category = 'open',
         properties = '{"phone": "1", "stage": "new"}' where id = $1`,
      [id]
    );
    await q(
      `update entity_facets set status = 'new', status_category = 'open',
         properties = '{"stage": "new"}' where entity_id = $1`,
      [id]
    );
    return id;
  };
  const roleOf = async (id: string) =>
    (
      await q<{ id: string }>(
        `select id from entity_facets where entity_id = $1`,
        [id]
      )
    ).rows[0]!.id;
  const whole = async (id: string) => ({
    record: (await q(`select * from entities where id = $1`, [id])).rows[0] as {
      title: string;
      user_id: string;
      workspace_id: string | null;
      status: string;
      properties: Record<string, unknown>;
    },
    roles: (
      await q<{ status: string; deleted_at: unknown }>(
        `select * from entity_facets where entity_id = $1 order by id`,
        [id]
      )
    ).rows,
  });
  const SPACE_OF: Record<string, string> = {
    [COLLEAGUE]: CLIENTS,
    [VIEWER]: CLIENTS,
    [BOTH]: CLIENTS,
    [ELSEWHERE]: FINANCE,
    [READS_ONLY]: FINANCE,
  };
  const as = async (userId: string, agentUserId?: string) =>
    entitiesRouter.createCaller({
      db: await h.init(),
      authenticated: true,
      userId,
      workspaceId: SPACE_OF[userId] ?? null,
      ...(agentUserId ? { agentUserId } : {}),
    } as never);
  const theirs = /^(TRPCError: )?Only (Ada Lovelace|its owner) can change this/;
  const phone = { properties: { phone: "2" } };

  /** Every way to correct the phone: one at a time, several at once. */
  const WAYS = {
    "one at a time": async (who: string, id: string) =>
      void (await (await as(who)).update({ id, ...phone })),
    "several at once": async (who: string, id: string) => {
      const out = await (
        await as(who)
      ).updateMany({ items: [{ id, patch: phone }] });
      const no = out.denied[0] ?? out.skipped[0];
      if (no) throw new Error(no.reason);
      expect(out.applied).toEqual([id]);
    },
  };

  describe.each(Object.entries(WAYS))("a phone, %s", (_how, correct) => {
    it.each([
      ["edits in a space that uses the role", COLLEAGUE],
      ["looks from a space where they only read, and edits in another", BOTH],
    ])("whoever %s corrects it, and it stays its owner's", async (_w, who) => {
      const id = await client();
      const before = (await whole(id)).record;
      await correct(who, id);
      const after = (await whole(id)).record;
      expect(after.properties).toEqual({ phone: "2", stage: "new" });
      expect([after.user_id, after.workspace_id, after.title]).toEqual([
        AUTHOR,
        null,
        before.title,
      ]);
    });

    it.each([
      ["only reads", VIEWER],
      ["only reads there, and edits where the role is not used", READS_ONLY],
    ])("whoever %s is told whose it is", async (_w, who) => {
      const id = await client();
      const before = await whole(id);
      await expect(correct(who, id)).rejects.toThrow(theirs);
      expect(await whole(id)).toEqual(before);
    });

    it("somebody of a space that does not use the role finds nothing", async () => {
      const id = await client();
      const before = await whole(id);
      await expect(correct(ELSEWHERE, id)).rejects.toThrow(/not found/i);
      expect(await whole(id)).toEqual(before);
    });

    it("no longer once the role is taken off", async () => {
      // It is still kept for Clients, so they read it.
      const id = await client({ off: true, home: CLIENTS });
      const before = await whole(id);
      await expect(correct(COLLEAGUE, id)).rejects.toThrow(theirs);
      expect(await whole(id)).toEqual(before);
    });

    it("not for a record with no such role, whatever its home", async () => {
      const id = await record({ home: CLIENTS });
      const before = await whole(id);
      await expect(correct(COLLEAGUE, id)).rejects.toThrow(theirs);
      expect(await whole(id)).toEqual(before);
    });
  });

  it("its owner takes the role off: from then on, at no door and in no list", async () => {
    // Kept for Clients too: they go on reading it once it is no client.
    const id = await client({ home: CLIENTS });
    const facetId = await roleOf(id);
    const colleague = await as(COLLEAGUE);
    const listed = async () => {
      const db = (await h.init()) as typeof import("@synap/database").db;
      const rows = await db
        .select({ id: entities.id })
        .from(entities)
        .where(
          and(
            eq(entities.id, id),
            entityReadVisibleWhere(COLLEAGUE),
            await workedOnWhere(COLLEAGUE, "record.correct")
          )
        );
      return rows.length === 1;
    };
    await colleague.update({ id, properties: { phone: "3" } });
    expect(await listed()).toBe(true);

    await (await as(AUTHOR)).detachFacet({ facetId });
    const before = await whole(id);
    expect(before.roles).toMatchObject([{ deleted_at: expect.anything() }]);
    const db = (await h.init()) as typeof import("@synap/database").db;
    expect(
      await db
        .select({ id: entities.id })
        .from(entities)
        .where(and(eq(entities.id, id), entityReadVisibleWhere(COLLEAGUE)))
    ).toHaveLength(1);

    for (const correct of Object.values(WAYS))
      await expect(correct(COLLEAGUE, id)).rejects.toThrow(theirs);
    await expect(
      colleague.update({ id, properties: { stage: "qualified" } })
    ).rejects.toThrow(theirs);
    // The role itself is gone.
    await expect(
      colleague.updateFacet({ facetId, properties: { note: "x" } })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await listed()).toBe(false);
    expect(await whole(id)).toEqual(before);
  });

  it("the change names who made it", async () => {
    const id = await client();
    vi.mocked(auditLog).mockClear();
    await WAYS["one at a time"](COLLEAGUE, id);
    expect(vi.mocked(auditLog)).toHaveBeenCalledWith(
      expect.objectContaining({ subjectId: id, userId: COLLEAGUE })
    );
  });

  it("the rest of the record stays its owner's", async () => {
    const id = await client();
    await q(
      `update entities set properties = properties || '{"doNotContact": true, "doNotContactReason": "asked"}' where id = $1`,
      [id]
    );
    const before = await whole(id);
    const colleague = await as(COLLEAGUE);
    for (const change of [
      { global: true },
      { homeWorkspaceId: CLIENTS },
      { homeWorkspaceId: null },
      { documentId: null },
      { profileSlug: "person" },
      { properties: { phone: "2", content: "a new body" } },
      { properties: { linkedinProviderId: "ACo1" } },
      { properties: { instagramProviderId: "1" } },
      { properties: { doNotContact: false } },
      { properties: { doNotContact: true, doNotContactReason: "never mind" } },
      { deleteProperties: ["doNotContact"] },
      { deleteProperties: ["doNotContactReason"] },
    ])
      await expect(
        colleague.update({ id, ...change } as never),
        JSON.stringify(change)
      ).rejects.toThrow(theirs);
    for (const properties of [
      { linkedinProviderId: "ACo1" },
      { doNotContact: false },
    ]) {
      const out = await colleague.updateMany({
        items: [{ id, patch: { properties } }],
      });
      expect(out.denied.map((d) => d.reason)).toEqual([
        expect.stringMatching(theirs),
      ]);
    }
    await expect(colleague.delete({ id })).rejects.toThrow();
    await expect(
      colleague.detachFacet({ facetId: await roleOf(id) })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await whole(id)).toEqual(before);
  });

  it("its status, and its role's, move for the same people", async () => {
    const id = await client();
    const facetId = await roleOf(id);
    const before = await whole(id);
    const viewer = await as(VIEWER);
    await expect(
      viewer.update({ id, properties: { stage: "qualified" } })
    ).rejects.toThrow();
    await expect(
      viewer.updateFacet({ facetId, status: "qualified" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await whole(id)).toEqual(before);

    const both = await as(BOTH);
    await both.update({ id, properties: { stage: "qualified" } });
    await both.updateFacet({
      facetId,
      status: "qualified",
      properties: { note: "call back" },
    });
    const after = await whole(id);
    expect(after.record.status).toBe("qualified");
    expect(after.roles).toMatchObject([
      {
        status: "qualified",
        user_id: AUTHOR,
        workspace_id: null,
        properties: { note: "call back" },
      },
    ]);
  });

  it("being a client lends nobody its other roles", async () => {
    const id = await client();
    const partner = randomUUID();
    await q(
      `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, properties, metadata)
       values ($1, $2, $3, $4, null, '{}', '{}')`,
      [partner, id, PARTNER, AUTHOR]
    );
    const before = await whole(id);
    await expect(
      (await as(COLLEAGUE)).updateFacet({
        facetId: partner,
        properties: { note: "x" },
      })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message:
        "You can read this role but not change it. Ask the person who added it, or a pod admin.",
    });
    expect(await whole(id)).toEqual(before);
  });

  it("a project's editor does not make somebody else's record one, its owner does", async () => {
    const id = await record({});
    await q(
      `insert into relations (id, user_id, source_entity_id, target_entity_id, type)
       values ($1, $2, $3, $4, 'belongs_to_project')`,
      [randomUUID(), AUTHOR, id, PROJECT]
    );
    const joins = (who: string) =>
      q(
        `insert into project_members (id, project_id, user_id, role) values ($1, $2, $3, 'editor')`,
        [randomUUID(), PROJECT, who]
      );
    await joins(COLLEAGUE);
    const before = await whole(id);
    // The shared role, by somebody who edits in a space that uses it; and a
    // "client" that is another space's own.
    const refused = async (whose: string) => {
      for (const [who, profileId] of [
        [COLLEAGUE, CLIENT],
        [ELSEWHERE, OWN_CLIENT],
      ] as const)
        await expect(
          (await as(who)).attachFacet({ entityId: id, profileId })
        ).rejects.toMatchObject({
          code: "FORBIDDEN",
          message: `Only ${whose} can make this record a lead or a client. Ask them. Nothing was changed.`,
        });
    };
    // They share no space or project with its owner: no name is told.
    await refused("its owner");
    await joins(AUTHOR);
    await refused("Ada Lovelace");
    expect(await whole(id)).toEqual(before);

    const own = await record({});
    await q(`update entities set user_id = $1 where id = $2`, [COLLEAGUE, own]);
    await (
      await as(COLLEAGUE)
    ).attachFacet({ entityId: own, profileId: CLIENT });
    expect((await whole(own)).roles).toHaveLength(1);
  });

  describe("somebody invited only to Clients", () => {
    const INVITER = randomUUID();
    const spaces = async (userId: string, workspaceId: string | null) =>
      workspacesRouter.createCaller({
        db: await h.init(),
        authenticated: true,
        userId,
        workspaceId,
        workspaceRole: "owner",
      } as never);
    /** Through the real doors: an invite to the one space, accepted. */
    const invited = async (role: "editor" | "viewer") => {
      const who = randomUUID();
      await q(
        `insert into users (id, email, name, user_type) values ($1, $2, 'New', 'human')`,
        [who, `${who}@x.test`]
      );
      const { token } = await (
        await spaces(INVITER, CLIENTS)
      ).createInvite({
        type: "workspace",
        workspaceId: CLIENTS,
        email: `${who}@x.test`,
        role,
      });
      await (await spaces(who, null)).acceptInvite({ token });
      expect(
        (
          await q(
            `select workspace_id, role from workspace_members where user_id = $1`,
            [who]
          )
        ).rows
      ).toEqual([{ workspace_id: CLIENTS, role }]);
      SPACE_OF[who] = CLIENTS;
      return who;
    };
    const readsIt = async (who: string, id: string) => {
      const db = (await h.init()) as typeof import("@synap/database").db;
      const rows = await db
        .select({ id: entities.id })
        .from(entities)
        .where(and(eq(entities.id, id), entityReadVisibleWhere(who)));
      return rows.length === 1;
    };

    beforeAll(async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response('{"ok":true,"sent":true}'))
      );
      await h.client!.exec(
        `create unique index if not exists one_acceptance on invite_acceptances (invite_id);
         create unique index if not exists one_place on pod_members (user_id);`
      );
      await q(
        `insert into users (id, email, name, user_type) values ($1, 'inviter@x.test', 'Ines', 'human')`,
        [INVITER]
      );
      await q(
        `insert into pod_members (id, user_id, pod_role) values ($1, $2, 'member')`,
        [randomUUID(), INVITER]
      );
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
        [randomUUID(), CLIENTS, INVITER]
      );
    });

    afterAll(() => vi.unstubAllGlobals());

    it("sees a client and corrects its phone; as a viewer only sees it", async () => {
      const id = await client();
      const viewer = await invited("viewer");
      expect(await readsIt(viewer, id)).toBe(true);
      await expect(WAYS["one at a time"](viewer, id)).rejects.toThrow(theirs);
      expect((await whole(id)).record.properties.phone).toBe("1");

      const editor = await invited("editor");
      expect(await readsIt(editor, id)).toBe(true);
      await WAYS["one at a time"](editor, id);
      expect((await whole(id)).record.properties.phone).toBe("2");
    });

    it("somebody removed from the pod neither sees nor changes it", async () => {
      const id = await client();
      const who = await invited("editor");
      expect(await readsIt(who, id)).toBe(true);
      await q(`delete from pod_members where user_id = $1`, [who]);
      await q(
        `insert into pod_members (id, user_id, pod_role, removed_at) values ($1, $2, 'member', now())`,
        [randomUUID(), who]
      );
      const before = await whole(id);
      expect(await readsIt(who, id)).toBe(false);
      await expect(WAYS["one at a time"](who, id)).rejects.toThrow();
      expect(await whole(id)).toEqual(before);
    });
  });

  describe("an AI asks its person", () => {
    const asked = async (id: string) => {
      const caller = await as(COLLEAGUE, AGENT);
      const out = await runWithActingAgent(AGENT, () =>
        caller.update({ id, ...phone, agentUserId: AGENT, source: "agent" })
      );
      return filed(out);
    };
    const filed = async (out: unknown) => {
      expect(out).toMatchObject({ status: "proposed" });
      const db = (await h.init()) as typeof import("@synap/database").db;
      const [proposal] = await db
        .select()
        .from(proposals)
        .where(eq(proposals.id, (out as { proposalId: string }).proposalId));
      return proposal!;
    };
    const approve = async (
      proposal: typeof proposals.$inferSelect,
      userId = COLLEAGUE
    ) => {
      const db = (await h.init()) as typeof import("@synap/database").db;
      return dispatchProposalApproval(
        {
          proposal,
          payload: proposal.data,
          userId,
          input: { proposalId: proposal.id },
          ctx: { db, authenticated: true, userId },
          deps: {
            db,
            emitProposalReviewed: () => undefined,
            reportProposalOutcome: () => undefined,
            stampProjectMembership: async () => undefined,
            resolveMessagingAccountForPlatform: async () => null,
          },
        } as never,
        async () => undefined
      );
    };

    it("in the space it is worked on from, and the yes makes the change", async () => {
      const id = await client();
      const before = await whole(id);
      const proposal = await asked(id);
      expect(proposal.workspaceId).toBe(CLIENTS);
      expect(await whole(id)).toEqual(before);
      await approve(proposal);
      expect((await whole(id)).record.properties.phone).toBe("2");
    });

    it("the yes changes nothing once the role was taken off meanwhile", async () => {
      const id = await client({ home: CLIENTS });
      const proposal = await asked(id);
      await q(
        `update entity_facets set deleted_at = now() where entity_id = $1`,
        [id]
      );
      const before = await whole(id);
      await expect(approve(proposal)).rejects.toThrow(theirs);
      expect(await whole(id)).toEqual(before);
    });

    it("for a status and a role's fields too", async () => {
      const id = await client();
      const facetId = await roleOf(id);
      const before = await whole(id);
      const caller = await as(COLLEAGUE, AGENT);
      const agent = { agentUserId: AGENT, source: "agent" as const };
      await runWithActingAgent(AGENT, async () => {
        for (const out of [
          await caller.update({
            id,
            properties: { stage: "qualified" },
            ...agent,
          }),
          await caller.updateFacet({
            facetId,
            properties: { note: "x" },
            ...agent,
          }),
        ])
          expect(out).toMatchObject({ status: "proposed" });
      });
      expect(await whole(id)).toEqual(before);
    });

    /** An AI asks to move the record's status for `who`. */
    const move = async (id: string, who: string, agentUserId: string) => {
      const caller = await as(who, agentUserId);
      return filed(
        await runWithActingAgent(agentUserId, () =>
          caller.update({
            id,
            properties: { stage: "qualified" },
            agentUserId,
            source: "agent",
            forcePropose: true,
          })
        )
      );
    };

    it("a status: the yes moves it, and not once the role was taken off", async () => {
      const kept = await client();
      await approve(await move(kept, COLLEAGUE, AGENT));
      expect((await whole(kept)).record.status).toBe("qualified");

      const id = await client({ home: CLIENTS });
      const proposal = await move(id, COLLEAGUE, AGENT);
      await q(
        `update entity_facets set deleted_at = now() where entity_id = $1`,
        [id]
      );
      const before = await whole(id);
      await expect(approve(proposal)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(await whole(id)).toEqual(before);
    });

    it("a status asked for a project's editor moves on their own yes, not on the yes of somebody who could not move it", async () => {
      const id = await client({ off: true });
      await q(
        `insert into relations (id, user_id, source_entity_id, target_entity_id, type)
         values ($1, $2, $3, $4, 'belongs_to_project')`,
        [randomUUID(), AUTHOR, id, PROJECT]
      );
      const proposal = await move(id, ELSEWHERE, PROJECT_AGENT);
      await expect(approve(proposal, NOBODY)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect((await whole(id)).record.status).toBe("new");
      await approve(proposal, ELSEWHERE);
      expect((await whole(id)).record.status).toBe("qualified");
    });

    it("also where a rule lets it move statuses by itself", async () => {
      const rule = randomUUID();
      await q(
        `insert into governance_rules (id, principal_kind, agent_user_id, scope_kind, workspace_id, target_kind, target_pattern, verdict, created_by)
         values ($1, 'agent', $2, 'workspace', $3, 'action', 'entity.transition', 'auto', $4)`,
        [rule, AGENT, CLIENTS, COLLEAGUE]
      );
      try {
        const own = await client();
        await q(`update entities set user_id = $1 where id = $2`, [
          COLLEAGUE,
          own,
        ]);
        const theirClient = await client();
        const before = await whole(theirClient);
        const caller = await as(COLLEAGUE, AGENT);
        const move = (id: string) =>
          runWithActingAgent(AGENT, () =>
            caller.update({
              id,
              properties: { stage: "qualified" },
              agentUserId: AGENT,
              source: "agent",
            })
          );
        await move(own);
        expect((await whole(own)).record.status).toBe("qualified");
        expect(await move(theirClient)).toMatchObject({ status: "proposed" });
        expect(await whole(theirClient)).toEqual(before);
      } finally {
        await q(`delete from governance_rules where id = $1`, [rule]);
      }
    });

    describe("the record's owner, with no seat in that space, decides it", () => {
      it("a correction somebody's AI asked for there", async () => {
        const id = await client();
        const proposal = await asked(id);
        expect(proposal.workspaceId).toBe(CLIENTS);
        await approve(proposal, AUTHOR);
        expect((await whole(id)).record.properties.phone).toBe("2");
      });

      it("a correction and a status their own AI asked for there", async () => {
        const own = randomUUID();
        await q(
          `insert into users (id, email, user_type, created_by_user_id, agent_type)
           values ($1, $2, 'agent', $3, 'claude-code')`,
          [own, `${own}@x.test`, AUTHOR]
        );
        const id = await client();
        const caller = await as(AUTHOR, own);
        const correction = await filed(
          await runWithActingAgent(own, () =>
            caller.update({
              id,
              ...phone,
              agentUserId: own,
              source: "agent",
              forcePropose: true,
            })
          )
        );
        const status = await move(id, AUTHOR, own);
        // Filed where the work ran: a space they hold no seat in.
        for (const proposal of [correction, status]) {
          await q(`update proposals set workspace_id = $1 where id = $2`, [
            CLIENTS,
            proposal.id,
          ]);
          await approve({ ...proposal, workspaceId: CLIENTS }, AUTHOR);
        }
        const { record } = await whole(id);
        expect(record.properties.phone).toBe("2");
        expect(record.status).toBe("qualified");
      });

      it("not a status whose asker lost the role meanwhile", async () => {
        const id = await client();
        const proposal = await move(id, COLLEAGUE, AGENT);
        await q(
          `update entity_facets set deleted_at = now() where entity_id = $1`,
          [id]
        );
        const before = await whole(id);
        await expect(approve(proposal, AUTHOR)).rejects.toThrow(
          /asked for this may no longer/
        );
        expect(await whole(id)).toEqual(before);
      });

      it("not a request about their record that would change another's", async () => {
        const id = await client();
        const another = await client();
        await q(`update entities set user_id = $1 where id = $2`, [
          EVERYWHERE,
          another,
        ]);
        const proposal = await asked(id);
        const payload = proposal.data as { data: Record<string, unknown> };
        const data = { ...payload, data: { ...payload.data, id: another } };
        await q(`update proposals set data = $1::jsonb where id = $2`, [
          JSON.stringify(data),
          proposal.id,
        ]);
        const before = [await whole(id), await whole(another)];
        await expect(approve({ ...proposal, data }, AUTHOR)).rejects.toThrow(
          /No workspace access/
        );
        expect([await whole(id), await whole(another)]).toEqual(before);
      });

      it("and nobody else without a seat there", async () => {
        const id = await client();
        const proposal = await asked(id);
        const before = await whole(id);
        await expect(approve(proposal, NOBODY)).rejects.toThrow();
        expect(await whole(id)).toEqual(before);
      });
    });

    it("a viewer's is refused as they are", async () => {
      const id = await client();
      const caller = await as(VIEWER, AGENT);
      await expect(
        caller.update({ id, ...phone, agentUserId: AGENT, source: "agent" })
      ).rejects.toThrow(theirs);
    });
  });
});
