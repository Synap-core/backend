/**
 * R1: a role ATTACH owes its fact (`entity_facet.attach`, the event a role's
 * `created` activator compiles to) and its entity's refresh from EVERY path,
 * once, in the insert's own transaction: the facet door
 * (`FacetRepository.attach`) owes them for each NEW row through the door wired
 * at boot (`registerRoleAttachFacts`). Driven on PGlite through the real doors,
 * reading the `event_outbox` rows; only their delivery is stubbed.
 *
 * Paths: the router create AS a role (its adapter attaches in the create's
 * transaction), the router's `attachFacet`, capture/sync's
 * `EntityUpsertService`, the merge, the team bridge and a direct door call (the
 * materializer's). Discriminating rows: each path owes EXACTLY one (a caller
 * that owed beside the door would double it); an idempotent re-attach owes
 * nothing; a sync upsert's attach carries `origin: "sync"` (or a first sync of
 * 200 contacts would start 200 processes); a refused fact leaves no role.
 *
 * Revert that turns them red: in `insertOwingAttach`, drop the `owe` call.
 */

import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const holder = vi.hoisted(() => ({
  db: undefined as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const mocked = {
    ...actual,
    registerIdentitySignals: async () => undefined,
    getDb: async () => holder.db,
    // Hookless: the realtime fan-out is not under test.
    eventRepository: { append: async () => undefined },
  };
  Object.defineProperty(mocked, "db", {
    get: () => holder.db,
    enumerable: true,
  });
  return mocked;
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchOwed: vi.fn(async () => 0),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: vi.fn(async () => ({ granted: true })),
}));
vi.mock("../proposals/review-authority.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  computeCanReviewApproval: vi.fn(async () => ({ allowed: true })),
}));
vi.mock("../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logRequested: vi.fn(async () => undefined),
}));
vi.mock("../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));
vi.mock("../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => undefined),
}));
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn(async () => false),
  getSyncGenerationState: vi.fn(async () => ({
    role: "primary",
    splitBrainDetected: false,
    generation: 1,
    lastPeerGeneration: 0,
    lastPeerContact: null,
  })),
}));
vi.mock("../../utils/property-relation-sync.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  syncRelationToPropertyOnDelete: vi.fn(async () => undefined),
  syncPropertyToRelations: vi.fn(async () => undefined),
}));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { SQL } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { type db as DatabaseHandle } from "@synap/database";
import { dispatchOwed } from "@synap/events";
import { auditLog } from "../../utils/audit-log.js";

const USER = "user-1";
type Database = typeof DatabaseHandle;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const columns = cfg.columns.map((c) => {
    let type = c.getSQLType();
    if (/vector/.test(type) || c.columnType === "PgEnumColumn") type = "text";
    let def = "";
    const d = c.default as unknown;
    if (d !== undefined && !(d instanceof SQL)) {
      if (typeof d === "string") def = ` default '${d.replace(/'/g, "''")}'`;
      else if (typeof d === "number" || typeof d === "boolean")
        def = ` default ${d}`;
      else if (type.endsWith("[]")) def = ` default '{}'`;
      else def = ` default '${JSON.stringify(d).replace(/'/g, "''")}'::jsonb`;
    } else if (type.startsWith("timestamp") && c.hasDefault) {
      def = " default now()";
    } else if (c.primary && type === "uuid") {
      def = " default gen_random_uuid()";
    }
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def}`;
  });
  return `create table "${cfg.name}" (${columns.join(", ")});`;
}

async function freshDb() {
  const client = new PGlite();
  const tables = (Object.values(schema) as unknown[]).filter(
    (t): t is PgTable => {
      try {
        return !!getTableConfig(t as PgTable).name;
      } catch {
        return false;
      }
    }
  );
  for (const table of tables) {
    try {
      await client.exec(ddlFor(table));
    } catch {
      // a duplicate / unsupported table definition is not under test
    }
  }
  await client.exec(
    `insert into users (id, email) values ('${USER}', '${USER}@example.test')`
  );
  const database = drizzle(client, { schema }) as unknown as Database;
  holder.db = database;
  current = client;
  return { client, database };
}

interface Owed {
  subjectType: string;
  action: string;
  data: Record<string, unknown>;
  origin?: string;
  podWideSubject?: true;
  workspaceId: string | null;
}
/** The database of the running suite. */
let current: PGlite;
/** Everything owed since the last `forget`, in owe order. */
const owed = async (): Promise<Owed[]> =>
  (
    await current.query<{ payload: Owed; workspace_id: string | null }>(
      `select payload, workspace_id from event_outbox order by seq`
    )
  ).rows.map((row) => ({ ...row.payload, workspaceId: row.workspace_id }));
const attaches = async () =>
  (await owed()).filter(
    (f) => f.subjectType === "entity_facet" && f.action === "attach"
  );
const forget = async () => {
  await current.exec(`delete from event_outbox`);
  vi.mocked(dispatchOwed).mockClear();
};

describe("a role attach owes its fact once, from every path (R1)", () => {
  let client: PGlite;
  let database: Database;
  let personProfileId: string;

  beforeAll(async () => {
    ({ client, database } = await freshDb());
    personProfileId = randomUUID();
    const leadId = randomUUID();
    await client.query(
      `insert into profiles (id, slug, display_name, profile_kind, entity_scope, user_id, scope)
       values ($1, 'person', 'Person', 'kind', 'pod', $3, 'system'),
              ($2, 'lead', 'Lead', 'role', 'pod', $3, 'system')`,
      [personProfileId, leadId, USER]
    );
    await client.query(
      `update profiles set applicable_kinds = '{person}' where id = $1`,
      [leadId]
    );
    // The live-row unique index (migration 0174) is what makes a re-attach
    // idempotent; the drizzle-derived DDL above carries no indexes.
    await client.exec(
      `create unique index entity_facets_entity_profile_ctx_ws_uniq
         on entity_facets (entity_id, profile_id,
           coalesce(context_entity_id, '00000000-0000-0000-0000-000000000000'::uuid),
           coalesce(workspace_id, '00000000-0000-0000-0000-000000000000'::uuid))
         where deleted_at is null`
    );
    const { registerRoleAttachFacts } = await import("./helpers.js");
    registerRoleAttachFacts();
    // Every schema table on PGlite: ~3s alone, ~30s on a loaded machine.
  }, 120_000);

  beforeEach(forget);

  it("router: entities.create AS a lead owes the attach EXACTLY once", async () => {
    const { entitiesRouter } = await import("../entities.js");
    const caller = entitiesRouter.createCaller({
      db: database,
      authenticated: true,
      userId: USER,
      workspaceId: null,
    } as never);
    const res = (await caller.create({
      profileSlug: "lead",
      title: "Ada Lovelace",
    } as never)) as { status: string; id: string };
    expect(res.status).toBe("created");
    expect(await attaches()).toHaveLength(1);
    expect((await attaches())[0]!.data).toMatchObject({
      entityId: res.id,
      profileSlug: "lead",
    });
  }, 60_000);

  it("router: attachFacet owes it once, under the id its log row takes", async () => {
    const { entitiesRouter } = await import("../entities.js");
    const personId = randomUUID();
    await client.query(
      `insert into entities (id, user_id, type, title, profile_id, properties)
       values ($1, $2, 'person', 'Annie Easley', $3, '{}'::jsonb)`,
      [personId, USER, personProfileId]
    );
    vi.mocked(auditLog).mockClear();
    const res = (await entitiesRouter
      .createCaller({
        db: database,
        authenticated: true,
        userId: USER,
        workspaceId: null,
      } as never)
      .attachFacet({ entityId: personId, profileSlug: "lead" } as never)) as {
      status: string;
    };
    expect(res.status).toBe("attached");
    const { rows } = await client.query<{ id: string }>(
      `select id from event_outbox where type = 'entity_facet.attach.completed'`
    );
    expect(rows).toHaveLength(1);
    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "attach", id: rows[0]!.id })
    );
    expect(dispatchOwed).toHaveBeenCalledTimes(1);
  }, 60_000);

  it("capture/sync upsert of a lead owes it; a SYNC upsert says so", async () => {
    const { EntityUpsertService } = await import("@synap/database");
    const svc = new EntityUpsertService(
      database as never,
      { append: async () => undefined } as never
    );
    const res = await svc.upsert({
      profileSlug: "lead",
      title: "Grace Hopper",
      properties: {},
      source: "contacts",
      externalId: `ext-${randomUUID()}`,
      signals: [],
      matchGuard: async () => "own" as const,
      workspaceId: null,
      userId: USER,
      provenance: { createdByKind: "system", createdByUserId: USER },
    } as never);
    expect(await attaches()).toHaveLength(1);
    expect((await attaches())[0]!.data).toMatchObject({
      entityId: res.entity.id,
      profileSlug: "lead",
    });
    expect((await attaches())[0]!.origin).toBeUndefined();

    await forget();
    await svc.upsert({
      profileSlug: "lead",
      title: "Katherine Johnson",
      properties: {},
      source: "contacts",
      externalId: `ext-${randomUUID()}`,
      signals: [],
      matchGuard: async () => "own" as const,
      workspaceId: null,
      userId: USER,
      provenance: { createdByKind: "system", createdByUserId: USER },
      origin: "sync",
    } as never);
    expect(await attaches()).toHaveLength(1);
    expect((await attaches())[0]!.origin).toBe("sync");
  }, 60_000);

  it("a direct door attach (the materializer's) owes it, then delivers it; a re-attach does not", async () => {
    const { FacetRepository } = await import("@synap/database");
    const personId = randomUUID();
    await client.query(
      `insert into entities (id, user_id, type, title, profile_id, properties)
       values ($1, $2, 'person', 'Mary Jackson', $3, '{}'::jsonb)`,
      [personId, USER, personProfileId]
    );
    const repo = new FacetRepository(
      database as never,
      { append: async () => undefined } as never
    );
    await repo.attach(
      { entityId: personId, profileSlug: "lead", userId: USER },
      USER
    );
    expect(await attaches()).toHaveLength(1);
    expect((await attaches())[0]!.data).toMatchObject({
      entityId: personId,
      profileSlug: "lead",
    });
    expect(dispatchOwed).toHaveBeenCalledTimes(1);
    await repo.attach(
      { entityId: personId, profileSlug: "lead", userId: USER },
      USER
    );
    expect(await attaches()).toHaveLength(1);
  }, 60_000);

  // « Lead → client » W1: a SHARED role (pod-wide facet) attached from a
  // space keeps that space as the event's lens (webhooks, the parent refresh)
  // and says the subject is pod-wide, so the matcher also reaches the other
  // spaces' rules — the Operations « Onboard a client » activator on a client
  // attached from the CRM. A space-bound facet says nothing: its space only.
  it("a pod-wide role attached from a space is owed as a pod-wide subject; a space-bound one is not", async () => {
    const { insertOwingAttach } = await import("@synap/database");
    const CRM = randomUUID();
    const attach = (workspaceId: string | null, profileSlug: string) =>
      insertOwingAttach(database, async () => ({
        facet: {
          id: randomUUID(),
          entityId: randomUUID(),
          workspaceId,
          status: null,
        } as never,
        profileSlug,
        userId: USER,
        context: { fallbackWorkspaceId: CRM },
      }));

    await attach(null, "client");
    expect(await attaches()).toHaveLength(1);
    expect((await attaches())[0]).toMatchObject({
      workspaceId: CRM,
      podWideSubject: true,
    });
    // The parent refresh is the entity's own update: not flagged.
    const refresh = (await owed()).find((f) => f.subjectType === "entity")!;
    expect(refresh).toMatchObject({ workspaceId: CRM });
    expect(refresh).not.toHaveProperty("podWideSubject");

    await forget();
    await attach(CRM, "deal-owner");
    expect(await attaches()).toHaveLength(1);
    expect((await attaches())[0]).toMatchObject({ workspaceId: CRM });
    expect((await attaches())[0]).not.toHaveProperty("podWideSubject");
  }, 60_000);

  it("a refused fact leaves no role; a caller's transaction survives a re-attach", async () => {
    const { FacetRepository, registerFacetFactDoor } =
      await import("@synap/database");
    const personId = randomUUID();
    await client.query(
      `insert into entities (id, user_id, type, title, profile_id, properties)
       values ($1, $2, 'person', 'Dorothy Vaughan', $3, '{}'::jsonb)`,
      [personId, USER, personProfileId]
    );
    const silent = { append: async () => undefined } as never;
    const lead = { entityId: personId, profileSlug: "lead", userId: USER };
    const roles = async () =>
      (
        await client.query(
          `select id from entity_facets where entity_id = $1`,
          [personId]
        )
      ).rows.length;
    registerFacetFactDoor({
      owe: async () => {
        throw new Error("no outbox");
      },
      dispatch: async () => undefined,
    });
    await expect(
      new FacetRepository(database as never, silent).attach(lead, USER)
    ).rejects.toThrow("no outbox");
    expect(await roles()).toBe(0);

    const { registerRoleAttachFacts } = await import("./helpers.js");
    registerRoleAttachFacts();
    await database.transaction(async (tx) => {
      const repo = new FacetRepository(tx as never, silent);
      const first = await repo.attach(lead, USER);
      const again = await repo.attach(lead, USER);
      expect(again.id).toBe(first.id);
    });
    expect(await roles()).toBe(1);
    expect(await attaches()).toHaveLength(1);
    // Inside a caller's open transaction the outbox listener delivers it.
    expect(dispatchOwed).not.toHaveBeenCalled();
  }, 60_000);

  // A role MOVED by a merge is not a new role. Its fact is still owed
  // (listeners see the role arrive), marked `origin: "merge"`; the
  // activator a role's `created` compiles to does not fire on it — so merging
  // two duplicate people, one of them a lead, files no "Qualify a lead".
  it("merge: a lead moved onto the survivor is owed as merge, and the activator does not fire", async () => {
    const { mergeEntities } = await import("@synap/database");
    const { automationTriggerMatches } =
      await import("@synap/jobs/workers/automation-trigger-matcher.js");
    const { playbookActivatorSentence, toBackendTrigger } =
      await import("@synap-core/types/automations");
    const winnerId = randomUUID();
    const loserId = randomUUID();
    for (const [id, title] of [
      [winnerId, "Ada Lovelace"],
      [loserId, "Ada Lovelace (dup)"],
    ] as const) {
      await client.query(
        `insert into entities (id, user_id, type, title, profile_id, properties)
         values ($1, $2, 'person', $3, $4, '{}'::jsonb)`,
        [id, USER, title, personProfileId]
      );
    }
    const { FacetRepository } = await import("@synap/database");
    const repo = new FacetRepository(
      database as never,
      { append: async () => undefined } as never
    );
    await repo.attach(
      { entityId: loserId, profileSlug: "lead", userId: USER },
      USER
    );
    await forget();

    await mergeEntities(
      database as never,
      {
        winnerId,
        loserId,
        userId: USER,
      } as never
    );

    const moved = await attaches();
    expect(moved).toHaveLength(1);
    expect(moved[0]!.data).toMatchObject({
      entityId: winnerId,
      profileSlug: "lead",
    });
    expect(moved[0]!.origin).toBe("merge");

    // The rule "Qualify a lead" compiles to, against that exact event.
    const sentence = playbookActivatorSentence({
      playbookId: randomUUID(),
      profileSlug: "lead",
      on: "created",
      profileKind: "role",
      mode: "propose",
    });
    const { triggerConfig } = toBackendTrigger(
      sentence.trigger!,
      sentence.conditions
    );
    const fires = (config: Record<string, unknown>) =>
      automationTriggerMatches({
        eventType: "entity_facet.attach.completed",
        data: moved[0]!.data,
        config: config as never,
        messageEnvelope: undefined,
        scopeFacts: { entityId: winnerId, projectIds: null },
        origin: moved[0]!.origin as never,
      });
    expect(fires(triggerConfig)).toBe(false);
    // Opting in is the ONE way back — the same table that holds sync.
    expect(fires({ ...triggerConfig, includeMergeOrigin: true })).toBe(true);
  }, 60_000);
});

/**
 * BOOT WEDGE (fresh desktop pod, 2026-10-16). The startup backfill attaches
 * `team-member` INSIDE `ensureTeamPersonForMember`'s transaction. A
 * single-session database (the desktop pod's pglite-socket, in-process PGlite
 * here) never serves another connection while a transaction is open, so
 * anything the attach awaited on the GLOBAL `db` hung boot forever. So the owe
 * writes in the attach's transaction, reads nothing, and nothing is delivered
 * inside it (`dispatchOwed` claims on the global `db`).
 *
 * Cannot see: the socket shim itself, a postgres.js pool, or the
 * CONNECT_TIMEOUT cascade new connections hit once the shim is wedged.
 */
describe("the boot team-person backfill completes on a single-session engine", () => {
  let client: PGlite;
  let database: Database;
  const OWNER = "owner-boot";
  const WS = randomUUID();

  beforeAll(async () => {
    ({ client, database } = await freshDb());
    await client.query(
      `insert into users (id, email, name, user_type) values ($1, 'owner@boot.test', 'Owner Boot', 'human')`,
      [OWNER]
    );
    await client.query(
      `insert into workspaces (id, name, owner_id) values ($1, 'Personal', $2)`,
      [WS, OWNER]
    );
    await client.query(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
      [randomUUID(), WS, OWNER]
    );
    await client.query(
      `insert into profiles (id, slug, display_name, profile_kind, entity_scope, user_id, scope, applicable_kinds)
       values ($1, 'person', 'Person', 'kind', 'pod', $3, 'system', '{}'),
              ($2, 'team-member', 'Team member', 'role', 'workspace', $3, 'system', '{person}')`,
      [randomUUID(), randomUUID(), OWNER]
    );
    const { registerRoleAttachFacts } = await import("./helpers.js");
    registerRoleAttachFacts();
  }, 120_000);

  beforeEach(forget);

  it("attaches team-member inside the bridge transaction and owes it, without wedging", async () => {
    const { backfillTeamPersonBridge } = await import("@synap/database");
    const WEDGED = Symbol("wedged");
    // A deadlock never resolves; any bound discriminates. Generous for a
    // loaded machine — the healthy run takes well under a second.
    const outcome = await Promise.race([
      backfillTeamPersonBridge(database as never, {
        workspaceId: WS,
        ownerUserId: OWNER,
      }),
      new Promise<typeof WEDGED>((r) => setTimeout(() => r(WEDGED), 20_000)),
    ]);
    expect(outcome).not.toBe(WEDGED);
    expect(outcome).toMatchObject({ created: 1, errors: 0 });
    expect(await attaches()).toHaveLength(1);
    expect((await attaches())[0]!.data).toMatchObject({
      profileSlug: "team-member",
    });
    expect(dispatchOwed).not.toHaveBeenCalled();
  }, 60_000);
});
