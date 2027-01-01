/**
 * TEAM ROLES, step 3 — a person's team role narrows what they READ, the way a
 * key's grant narrows what the key reads (design: pod document 0c7c93e2).
 *
 * A "Field worker" role reads only `engagement` records. Its holder, an editor
 * seat in space W pointing to the role, must not read the deal in W through
 * any door: entities.list / get / search, views.execute, relations, the graph,
 * events, MCP `synap_get_entity`, the recall lane of `synap_ask` (`retrieve`)
 * and raw search hits (Typesense's page, bounded by the DB).
 *
 * THE CONTROL, per door: a colleague with the SAME editor seat and no role of
 * their own (a system row) reads the deal through that door. So each refusal
 * below is the role at work, not the floor. A person holding only system
 * roles gets NO person grant at all (no behaviour change).
 *
 * WHAT IS REAL: every router, its middlewares and the entry door
 * (`protectedProcedure` → `runPersonGrantIfServed` for a request marked
 * served, as `createContext` marks it), `personGrantOf` on PGlite,
 * `grantReadPredicate`, the floors. STUBBED: the search index (returns both
 * records, as a live index ranks everything the seat once read), the IS (no
 * embeddings), the graph signal and rank strategy of `retrieve`, event
 * appends, audit log, the job queue.
 *
 * THE ROLE IS MADE AS POD ADMIN MAKES IT, not hand-built: `grantRoles.create`
 * with `["entity.*.read"]` (what "New role" sends), then `grantRoles.update`
 * with what the kinds grid leaves when every kind but the engagement is
 * turned off (`setKindCell`: `entity.engagement.*` lines only). Such a role
 * names records ONLY, so the second half of this file pins that it narrows
 * along records alone: the holder still reads documents, views, channels and
 * events in the space (a role narrows only what it names, as for writes).
 *
 * The timeline's events read ANDs the person clause (`timelineEventsWhere`);
 * realtime room joins run in the room check (`room-authz`).
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  indexHits: [] as string[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  // The event reads run raw SQL through the repository (`readVisibleEvents`).
  const Repo = actual.EventRepository as new (sql: unknown) => unknown;
  const repo = new Repo({
    unsafe: async (sql: string, params: unknown[]) =>
      (await client.query(sql, params)).rows,
  });
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: repo,
    getEventRepository: () => repo,
  };
});
vi.mock("../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("@synap/search", () => ({
  searchService: {
    search: async () => ({
      results: h.indexHits.map((id) => ({
        collection: "entities",
        document: { id },
      })),
    }),
  },
}));
vi.mock("../utils/intelligence-routing.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getDefaultActiveService: async () => {
    throw new Error("no IS in this test");
  },
}));
vi.mock("../services/retrieval/graph-signal.js", () => ({
  graphExpand: async () => [],
}));
vi.mock("../services/retrieval/rank-strategy.js", () => ({
  resolveRankStrategy: async () => "baseline",
}));

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { grantRolesRouter } from "../routers/grant-roles.js";
import { getRequestPersonGrant } from "@synap/database";
import { markServedRequest } from "./guest-containment.js";
import { runWithPersonGrantOf } from "./person-grant.js";
import { entitiesRouter } from "../routers/entities.js";
import { viewsRouter } from "../routers/views.js";
import { relationsRouter } from "../routers/relations.js";
import { graphRouter } from "../routers/graph.js";
import { eventsRouter } from "../routers/events.js";
import { readHandlers } from "../routers/mcp/handlers/read.js";
import { retrieve } from "../services/retrieval/retrieve.js";
import { withinGrantSearchHits } from "../services/retrieval/grant-bounded-search-hits.js";
import {
  loadReadableDocument,
  resolveDocumentRoomAccess,
} from "../utils/document-edit-access.js";
import { executeQueryStep } from "@synap/jobs/workers/steps/query.js";
import {
  executeEntityReadStep,
  executeRelatedEntitiesStep,
} from "@synap/jobs/workers/steps/entity-lookup.js";
import { eq } from "drizzle-orm";
import {
  channels,
  documents,
  entities,
  events,
  focusSessions,
  notifications,
  personalities,
  views,
} from "@synap/database/schema";
import { runForPerson } from "./person-grant.js";
import { personGrantReadPredicate } from "./grant-read.js";
import { canJoinRoom, userPrincipal } from "./door.js";
import { AccessContext, scopedDb } from "./index.js";

const OWNER = "pg-owner";
const FW = "pg-field-worker";
const ED = "pg-editor"; // the control: the same seat, a system row
const W = randomUUID();
const ENGAGEMENT = randomUUID();
const DEAL = randomUUID();
const POD_ADMIN_SPACE = randomUUID();
const PODW = "pg-pod-field-worker"; // the same role, held at the POD seat
let FIELD_ROLE = "";
const PLAIN_DOC = randomUUID(); // a document that is no record's body
const FW_CHANNEL = randomUUID(); // the Field worker's own conversation in W
const NOTE_EVENT = randomUUID(); // an event about no record
const ENG = randomUUID();
const DEAL1 = randomUUID();
const DEAL_BODY = randomUUID(); // the deal's body document
const VDEAL = randomUUID();
/** A deal each reader owns, titled like the others (the recall's own rows). */
const OWN_DEAL: Record<string, string> = {
  [FW]: randomUUID(),
  [ED]: randomUUID(),
};
const SECRET = "Big deal secret";

/**
 * What a Field worker may do, as the kinds grid leaves it: it started as
 * `entity.*.read`, and every kind but the engagement was turned off.
 */
const FIELD_PERMISSIONS = [
  "entity.engagement.read",
  "entity.engagement.create",
  "entity.engagement.update",
];

const migration = (file: string) =>
  readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      `../../../database/migrations/${file}`
    ),
    "utf8"
  );

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

type Caller = Record<string, (input?: unknown) => Promise<unknown>>;
/** A request as `createContext` builds it: marked served, so the door enters. */
function served(userId: string) {
  const req = new Request("http://pod.test/trpc/x");
  markServedRequest(req);
  return { authenticated: true, userId, workspaceId: null, req } as never;
}
const caller = (
  router: { createCaller: (ctx: never) => unknown },
  userId: string
) => router.createCaller(served(userId)) as unknown as Caller;

const text = (v: unknown) => JSON.stringify(v ?? null);
/** Does the answer carry the deal (its id or its title)? */
const carriesDeal = (v: unknown) =>
  text(v).includes(DEAL1) || text(v).includes(SECRET);
/** A refused read (not found) carries no value either. */
async function answer(read: () => Promise<unknown>): Promise<unknown> {
  try {
    return await read();
  } catch (err) {
    // Logged, never returned: a refusal's words may name the id asked for.
    console.warn("refused:", err, (err as { cause?: unknown }).cause);
    return { refused: true };
  }
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(migration("0505_grant_roles_pod_wide.sql"));
  await h.client!.exec(migration("0597_team_roles.sql"));
  for (const id of [OWNER, FW, ED, PODW])
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@example.test`]
    );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Field',$2,'{}'::jsonb)`,
    [W, OWNER]
  );
  // Pod admin is a real space with the owner seated, as the gate reads it.
  await q(
    `insert into workspaces (id, name, system_slug, owner_id, settings) values ($1,'Pod admin','pod-admin',$2,'{}'::jsonb)`,
    [POD_ADMIN_SPACE, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), POD_ADMIN_SPACE, OWNER]
  );
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1,$4,'owner'), ($2,$5,'member'), ($3,$6,'member')`,
    [randomUUID(), randomUUID(), randomUUID(), OWNER, FW, ED]
  );
  // The role, through the door pod admin uses: made from "New role"'s
  // `entity.*.read`, then edited to the engagement kind only.
  const admin = grantRolesRouter.createCaller({
    authenticated: true,
    userId: OWNER,
  } as never);
  const made = await admin.create({
    name: "Field worker",
    grant: { permissions: ["entity.*.read"] },
    forPeople: true,
  });
  FIELD_ROLE = made.id;
  await admin.update({
    id: made.id,
    name: "Field worker",
    grant: { permissions: FIELD_PERMISSIONS },
    forPeople: true,
  });
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role, team_role_id) values
       ($1,$4,$5,'owner',null), ($2,$4,$6,'editor',$8), ($3,$4,$7,'editor',null)`,
    [randomUUID(), randomUUID(), randomUUID(), W, OWNER, FW, ED, FIELD_ROLE]
  );
  await q(
    `insert into pod_members (id, user_id, pod_role, team_role_id) values ($1,$2,'member',$3)`,
    [randomUUID(), PODW, FIELD_ROLE]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id, origin) values
       ($1,'engagement','Engagement','kind','system','workspace',true,'{}'::jsonb,null,'user'),
       ($2,'deal','Deal','kind','system','workspace',true,'{}'::jsonb,null,'user')`,
    [ENGAGEMENT, DEAL]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data) values
       ($1,$5,$6,$3,'engagement','Site visit','{}'::jsonb,'{}'::jsonb),
       ($2,$5,$6,$4,'deal',$7,'{}'::jsonb,'{}'::jsonb)`,
    [ENG, DEAL1, ENGAGEMENT, DEAL, OWNER, W, SECRET]
  );
  for (const [owner, id] of Object.entries(OWN_DEAL))
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data)
       values ($1,$2,$3,$4,'deal',$5,'{}'::jsonb,'{}'::jsonb)`,
      [id, owner, W, DEAL, SECRET]
    );
  await q(
    `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type)
     values ($1,$2,$3,$4,$5,'related_to')`,
    [randomUUID(), OWNER, W, ENG, DEAL1]
  );
  for (const [subject, title] of [
    [ENG, "Site visit"],
    [DEAL1, SECRET],
  ] as const)
    await q(
      `insert into events (id, type, subject_id, subject_type, user_id, workspace_id, data, source)
       values ($1,'entities.create.completed',$2,'entity',$3,$4,$5::jsonb,'api')`,
      [randomUUID(), subject, OWNER, W, JSON.stringify({ title })]
    );
  // The deal's body: a document whose record is the deal.
  await q(
    `insert into documents (id, user_id, workspace_id, title) values ($1,$2,$3,$4)`,
    [DEAL_BODY, OWNER, W, SECRET]
  );
  await q(`update entities set document_id = $1 where id = $2`, [
    DEAL_BODY,
    DEAL1,
  ]);
  await q(
    `insert into views (id, user_id, workspace_id, type, name, scope_profile_ids, query, config)
     values ($1,$2,$3,'table','Deals',ARRAY[$4]::uuid[],'{}'::jsonb,'{}'::jsonb)`,
    [VDEAL, OWNER, W, DEAL]
  );
  await q(
    `insert into documents (id, user_id, workspace_id, title) values ($1,$2,$3,'Site notes')`,
    [PLAIN_DOC, OWNER, W]
  );
  await q(
    `insert into channels (id, user_id, workspace_id, title) values ($1,$2,$3,'My conversation')`,
    [FW_CHANNEL, FW, W]
  );
  await q(
    `insert into events (id, type, subject_id, subject_type, user_id, workspace_id, data, source)
     values ($1,'documents.create.completed',$2,'document',$3,$4,'{}'::jsonb,'api')`,
    [NOTE_EVENT, PLAIN_DOC, OWNER, W]
  );
}, 120_000);

/** Each door, as the person reads it. */
const DOORS: Record<string, (userId: string) => Promise<unknown>> = {
  "entities.list": (u) => caller(entitiesRouter, u).list!({ limit: 50 }),
  "entities.get": (u) => caller(entitiesRouter, u).get!({ id: DEAL1 }),
  "entities.search": (u) =>
    caller(entitiesRouter, u).search!({ query: "deal", limit: 50 }),
  "views.execute": (u) => caller(viewsRouter, u).execute!({ id: VDEAL }),
  "relations.getConnections": (u) =>
    caller(relationsRouter, u).getConnections!({ entityId: ENG }),
  "graph.getSubgraph": (u) =>
    caller(graphRouter, u).getSubgraph!({ entityIds: [ENG, DEAL1] }),
  "events.search": (u) =>
    caller(eventsRouter, u).search!({ subjectIds: [ENG, DEAL1] }),
  // The doors below are entered as their HTTP door enters them (MCP: the
  // handler; Hub REST: the middleware after auth): `runWithPersonGrantOf`.
  "MCP synap_get_entity": (u) =>
    runWithPersonGrantOf(u, () =>
      readHandlers.synap_get_entity!({
        toolName: "synap_get_entity",
        args: { entityId: DEAL1, detail: "full" },
        userId: u,
        apiKeyScopes: ["mcp.read"],
      } as never)
    ),
  "synap_ask recall (retrieve)": (u) =>
    runWithPersonGrantOf(u, () => {
      // Not "deal": a kind's name makes the recall keep hits typed as it.
      // The recall answers with the reader's OWN records only
      // (`fetchOrdered`): each reader owns a deal of the same title.
      h.indexHits = [ENG, OWN_DEAL[u]!];
      return retrieve({ query: "secret", userId: u, catalog: [], limit: 10 });
    }),
  "a record's body (documents, read floor)": (u) =>
    runWithPersonGrantOf(u, () => loadReadableDocument(u, DEAL_BODY)),
  // A background run acting for a person (an automation's query step, in
  // the jobs worker), entered as the run enters it: the owner's roles.
  "automation query step (jobs)": (u) =>
    runWithPersonGrantOf(u, () =>
      executeQueryStep(
        { profileSlug: "deal", limit: 20 },
        { payload: {}, steps: {} } as never,
        W,
        u
      )
    ),
  // The automation's lookup of the deal (`entity_read`): the Field
  // worker's run finds nothing ("not visible"), the control's finds it.
  "automation entity_read (jobs)": (u) =>
    runWithPersonGrantOf(u, () =>
      executeEntityReadStep(
        { entityId: DEAL1 },
        { payload: {}, steps: {} } as never,
        W,
        u
      )
    ),
  // Its neighbours (`related_entities`): the deal linked to the engagement.
  "automation related_entities (jobs)": (u) =>
    runWithPersonGrantOf(u, () =>
      executeRelatedEntitiesStep(
        { entityId: ENG },
        { payload: {}, steps: {} } as never,
        W,
        u
      )
    ),
  // A run outside a request under a key's grant (a replayed write, an
  // import…): `runForPerson`, here around a scoped read.
  "a run for a person (runForPerson)": (u) =>
    runForPerson(u, null, () =>
      scopedDb(AccessContext.operator({ userId: u })).findMany(entities, {
        where: eq(entities.id, DEAL1),
      })
    ),
  "raw search hits (Hub /search)": (u) =>
    runWithPersonGrantOf(u, () =>
      withinGrantSearchHits(
        {
          results: [ENG, DEAL1].map((id) => ({
            id,
            collection: "entities",
            document: { id, title: id === DEAL1 ? SECRET : "Site visit" },
          })),
          found: 2,
        },
        u
      )
    ),
};

describe("a team role narrows what its holder reads", () => {
  it("only system roles: no person grant is entered", async () => {
    expect(
      await runWithPersonGrantOf(ED, async () => getRequestPersonGrant())
    ).toBeUndefined();
    expect(
      await runWithPersonGrantOf(OWNER, async () => getRequestPersonGrant())
    ).toBeUndefined();
  });

  it("the Field worker's grant: their role in W, and in no space the same role (the pod seat holds none)", async () => {
    const grant = await runWithPersonGrantOf(FW, async () =>
      getRequestPersonGrant()
    );
    expect(grant?.personId).toBe(FW);
    const inW = grant!.grant.scopes.find((s) => s.workspaceIds?.includes(W));
    expect(inW?.permissions).toEqual(FIELD_PERMISSIONS);
    // A member's pod seat is a system row that chose no role: a record in no
    // space follows the narrowest of the roles chosen on their other seats.
    expect(grant!.podPermissions).toEqual(["*"]);
    expect([...grant!.noSpacePermissions!].sort()).toEqual(
      [...FIELD_PERMISSIONS].sort()
    );
    expect(grant!.podFollowsSeats?.length).toBe(1);
  });

  for (const [door, read] of Object.entries(DOORS)) {
    // A run in a space reads what everybody there reads: while the Field
    // worker is seated in W, no run of W reads the deal, whoever it is for.
    if (door.endsWith("(jobs)")) {
      it(`${door}: nobody's run reads the deal while a seat in the space cannot; the control reads it once that seat is gone`, async () => {
        for (const who of [ED, FW]) {
          const out = await answer(() => read(who));
          expect(carriesDeal(out), `${door} for ${who}: ${text(out)}`).toBe(
            false
          );
        }
        const seat = (await q(
          `delete from workspace_members where workspace_id = $1 and user_id = $2 returning id, role, team_role_id`,
          [W, FW]
        )) as { rows: Array<{ id: string }> };
        try {
          const control = await answer(() => read(ED));
          expect(
            carriesDeal(control),
            `control saw no deal: ${text(control)}`
          ).toBe(true);
        } finally {
          await q(
            `insert into workspace_members (id, workspace_id, user_id, role, team_role_id) values ($1,$2,$3,'editor',$4)`,
            [seat.rows[0]!.id, W, FW, FIELD_ROLE]
          );
        }
      });
      continue;
    }
    it(`${door}: the control reads the deal, the Field worker does not`, async () => {
      const control = await answer(() => read(ED));
      expect(
        carriesDeal(control),
        `control saw no deal: ${text(control)}`
      ).toBe(true);
      const worker = await answer(() => read(FW));
      expect(
        carriesDeal(worker),
        `${door} carried the value: ${text(worker)}`
      ).toBe(false);
    });
  }

  it("realtime: the space's room is refused to a role that reads less there; the control joins", async () => {
    const room = `workspace:${W}`;
    expect(await canJoinRoom(userPrincipal(ED), room)).toBe(true);
    expect(await canJoinRoom(userPrincipal(FW), room)).toBe(false);
    // Their own stream stays: their pod seat is a system row.
    expect(await canJoinRoom(userPrincipal(FW), `user:${FW}`)).toBe(true);
  });

  it("realtime: a role held at the POD seat keeps its person's own room (the realtime server joins it unasked)", async () => {
    // The door must say what the server does: `user:<id>` is not narrowed by
    // a team role (needs-you and conversation events ride on it).
    expect(await canJoinRoom(userPrincipal(PODW), `user:${PODW}`)).toBe(true);
    // Never somebody else's.
    expect(await canJoinRoom(userPrincipal(PODW), `user:${FW}`)).toBe(false);
  });

  it("realtime: the deal's body opens no document room for the Field worker", async () => {
    expect(await resolveDocumentRoomAccess(ED, DEAL_BODY)).not.toBe("none");
    expect(await resolveDocumentRoomAccess(FW, DEAL_BODY)).toBe("none");
  });

  it("the Field worker still reads the engagement (narrowed, not blinded)", async () => {
    const list = await caller(entitiesRouter, FW).list!({ limit: 50 });
    expect(text(list)).toContain(ENG);
  });

  it("a role that names only records narrows only records: documents, views, channels and events in the space still read", async () => {
    // Through the real doors, as the Field worker.
    expect(
      await runWithPersonGrantOf(FW, () => loadReadableDocument(FW, PLAIN_DOC))
    ).toBeTruthy();
    const view = await caller(viewsRouter, FW).get!({ id: VDEAL });
    expect(text(view)).toContain(VDEAL);
    const seen = await runWithPersonGrantOf(FW, async () => {
      const read = scopedDb(AccessContext.operator({ userId: FW }));
      return {
        channel: (
          await read.findMany(channels, { where: eq(channels.id, FW_CHANNEL) })
        ).length,
        event: (
          await read.findMany(events, { where: eq(events.id, NOTE_EVENT) })
        ).length,
      };
    });
    expect(seen).toEqual({ channel: 1, event: 1 });
    // The same role still narrows the records: not the deal.
    const list = await caller(entitiesRouter, FW).list!({ limit: 50 });
    expect(carriesDeal(list)).toBe(false);
  });

  it("no clause comes from a subject the role does not name; the one it names narrows", async () => {
    const clauseOf = (userId: string, table: object) =>
      runWithPersonGrantOf(userId, async () =>
        personGrantReadPredicate(table, userId)
      );
    for (const table of [
      channels,
      views,
      focusSessions,
      notifications,
      personalities,
    ])
      expect(await clauseOf(FW, table)).toBeUndefined();
    expect(await clauseOf(FW, entities)).toBeDefined();
  });

  it("held at the POD seat: the pod place (no space) reads its own rows too", async () => {
    // Personalities have no place column: the pod seat's permissions decide
    // them. A role naming records only must not cut them off.
    const pod = await runWithPersonGrantOf(PODW, async () =>
      personGrantReadPredicate(personalities, PODW)
    );
    expect(pod).toBeUndefined();
    const docs = await runWithPersonGrantOf(PODW, async () =>
      personGrantReadPredicate(documents, PODW)
    );
    expect(docs).toBeDefined(); // the record-body rule still applies
  });
});
