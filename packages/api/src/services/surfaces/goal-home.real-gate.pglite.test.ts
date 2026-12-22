/**
 * A GOAL's Home (founder, 22 Dec 2026, concept 3adcbe61), through the REAL
 * tRPC doors and the REAL gate (`checkPermissionOrPropose`, every rung, on
 * PGlite with every table). Only delivery side effects are stubbed.
 *
 *   W   owned by OWNER, VIEWER reads it. Project P in W, goals in P.
 *   GUEST is a member of the project, with no seat in W.
 *
 * Each row rules out a wrong outcome:
 *  - a second Home on a goal leaves exactly ONE look in its `detail` slot
 *    (rules out two concurrent Homes), and the first view still exists;
 *  - an attachment with no slot is never the Home, and is kept;
 *  - someone who sees the goal but holds no seat in its project's space is
 *    refused; a viewer of the space changes nothing (their request is filed
 *    for the owner, as for a project's Home); a stranger does not find it;
 *  - an agent's choice is a pending proposal, nothing written;
 *  - the Home is read BY TARGET: an entity of a kind whose slug is `track`
 *    (the Music template's) is never taken for a goal.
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
        // ONE connection: a transaction body runs on the same handle (as
        // entity.purge.real-gate.pglite.test.ts does).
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

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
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
  dispatchOwed: vi.fn(async () => 0),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("@synap/storage", () => ({ storage: {} }));
vi.mock("../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../utils/domain-mutation.js", () => ({
  recordDomainMutation: vi.fn(async () => undefined),
}));
vi.mock("../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import {
  accessRequestsUniqueIndexDdl,
  pgliteAllTablesDdl,
} from "../../__tests__/pglite-ddl.js";
import { surfacesRouter } from "../../routers/surfaces.js";
import { profilesRouter } from "../../routers/profiles.js";
import { setProjectHome } from "./project-home.js";

const OWNER = randomUUID();
const VIEWER = randomUUID();
const GUEST = randomUUID();
const STRANGER = randomUUID();
const AGENT = randomUUID();
const W = randomUUID();
const P = randomUUID();
const GOAL = randomUUID();
const GOAL_2 = randomUUID();
const BOARD = randomUUID();
const COCKPIT = randomUUID();
const PINNED = randomUUID();
const GUEST_VIEW = randomUUID();
const SONG = randomUUID();

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const surfaces = (userId: string, agentUserId?: string) =>
  surfacesRouter.createCaller({
    authenticated: true,
    userId,
    workspaceId: null,
    ...(agentUserId ? { agentUserId } : {}),
  } as never);

const homeOf = async (goalId: string) =>
  (
    await q<{ to_id: string }>(
      `select to_id from links where from_type = 'track' and from_id = $1
         and link_type = 'attaches' and metadata->>'slot' = 'detail'`,
      [goalId]
    )
  ).rows.map((r) => r.to_id);

const setHome = (
  who: ReturnType<typeof surfaces>,
  viewId: string,
  goalId = GOAL
) =>
  who.attach({
    anchor: { kind: "track", id: goalId },
    surface: { type: "view", id: viewId },
    slot: "detail",
  });

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(accessRequestsUniqueIndexDdl());
  await h.client!.exec(
    `create unique index if not exists idx_links_unique_edge on links (from_type, from_id, to_type, to_id, link_type)`
  );
  for (const [id, name] of [
    [OWNER, "owner"],
    [VIEWER, "viewer"],
    [GUEST, "guest"],
    [STRANGER, "stranger"],
  ]) {
    await q(
      `insert into users (id, email, name, user_type) values ($1, $2, $3, 'human')`,
      [id, `${name}@x.test`, name]
    );
  }
  await q(
    `insert into users (id, email, user_type, created_by_user_id, agent_type)
     values ($1, 'agent@x.test', 'agent', $2, 'claude-code')`,
    [AGENT, OWNER]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'W', $2, '{}'::jsonb)`,
    [W, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role)
     values (gen_random_uuid(), $1, $2, 'owner'), (gen_random_uuid(), $1, $3, 'viewer')`,
    [W, OWNER, VIEWER]
  );
  await q(
    `insert into projects (id, user_id, workspace_id, name, status, created_at, updated_at)
     values ($1, $2, $3, 'Launch', 'active', now(), now())`,
    [P, OWNER, W]
  );
  await q(
    `insert into project_members (id, project_id, user_id, role) values (gen_random_uuid(), $1, $2, 'viewer')`,
    [P, GUEST]
  );
  await q(
    `insert into project_tracks (id, project_id, user_id, name, status)
     values ($1, $3, $4, 'Landing page', 'active'), ($2, $3, $4, 'Pricing', 'active')`,
    [GOAL, GOAL_2, P, OWNER]
  );
  for (const [id, ws, owner, name] of [
    [BOARD, W, OWNER, "Board"],
    [COCKPIT, W, OWNER, "Cockpit"],
    [PINNED, W, OWNER, "Pinned"],
    [GUEST_VIEW, null, GUEST, "Guest's own"],
  ] as const) {
    await q(
      `insert into views (id, workspace_id, user_id, name, type, category) values ($1, $2, $3, $4, 'bento', 'structured')`,
      [id, ws, owner, name]
    );
  }
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1, $2, $3, 'track', 'A song', '{}'::jsonb)`,
    [SONG, OWNER, W]
  );
}, 120_000);

describe("a goal owns ONE Home (its detail slot), on the real gate", () => {
  it("a second Home replaces the first; what hangs on the goal without a slot stays", async () => {
    await surfaces(OWNER).attach({
      anchor: { kind: "track", id: GOAL },
      surface: { type: "view", id: PINNED },
    });
    expect(await homeOf(GOAL)).toEqual([]);

    expect(await setHome(surfaces(OWNER), BOARD)).toMatchObject({
      status: "attached",
    });
    expect(await homeOf(GOAL)).toEqual([BOARD]);
    await setHome(surfaces(OWNER), COCKPIT);
    expect(await homeOf(GOAL)).toEqual([COCKPIT]);

    // Taking a Home away never deletes the view.
    expect(
      (await q(`select id from views where id = $1`, [BOARD])).rows
    ).toHaveLength(1);
    const { rows } = await surfaces(OWNER).forObject({
      kind: "track",
      id: GOAL,
    });
    expect(rows.map((r) => [r.id, r.relation]).sort()).toEqual(
      [
        [COCKPIT, "home"],
        [PINNED, "attached"],
      ].sort()
    );
  });

  it("someone with no seat in the project's space is refused, and nothing changes", async () => {
    // They do see the goal: the refusal is about writing, not about finding.
    await expect(
      surfaces(GUEST).forObject({ kind: "track", id: GOAL })
    ).resolves.toBeTruthy();
    await expect(setHome(surfaces(GUEST), GUEST_VIEW)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(setHome(surfaces(STRANGER), GUEST_VIEW)).rejects.toMatchObject(
      { code: "NOT_FOUND" }
    );
    expect(await homeOf(GOAL)).toEqual([COCKPIT]);
  });

  it("a viewer of the space changes nothing: their choice waits for the owner", async () => {
    expect(await setHome(surfaces(VIEWER), BOARD)).toMatchObject({
      status: "proposed",
    });
    expect(await homeOf(GOAL)).toEqual([COCKPIT]);
  });

  it("an agent's choice is a pending proposal, through synap_set_start_page's write", async () => {
    const outcome = await setProjectHome(
      {
        userId: OWNER,
        agentUserId: AGENT,
        door: "synap_set_start_page",
        reasoning: "The board shows what it makes",
      },
      { trackId: GOAL_2, choice: { kind: "view", viewId: BOARD } }
    );
    expect(outcome).toMatchObject({ status: "proposed" });
    const { rows } = await q<Record<string, unknown>>(
      `select status, agent_user_id, target_type, proposal_type from proposals where id = $1`,
      [(outcome as { proposalId: string }).proposalId]
    );
    expect(rows).toEqual([
      {
        status: "pending",
        agent_user_id: AGENT,
        target_type: "surface",
        proposal_type: "attach",
      },
    ]);
    expect(await homeOf(GOAL_2)).toEqual([]);
  });

  it("clearing takes the Home off", async () => {
    await setHome(surfaces(OWNER), BOARD, GOAL_2);
    const outcome = await setProjectHome(
      { userId: OWNER, door: "synap_set_start_page" },
      { trackId: GOAL_2, choice: null }
    );
    expect(outcome).toMatchObject({ status: "cleared" });
    expect(await homeOf(GOAL_2)).toEqual([]);
  });
});

describe("the Home is read by target, never by the slug `track`", () => {
  const read = (input: Record<string, unknown>) =>
    profilesRouter
      .createCaller({
        authenticated: true,
        userId: OWNER,
        workspaceId: null,
      } as never)
      .getEffectiveRenderers(input as never);

  it("answers the goal's Home as `attached`, and none for a goal without one", async () => {
    expect(
      (await read({ target: { kind: "track", id: GOAL } })).attached
    ).toMatchObject({
      "entity-detail": { surface: { type: "view", id: COCKPIT } },
    });
    expect(
      (await read({ target: { kind: "track", id: GOAL_2 } })).attached
    ).toEqual({ "entity-detail": null, "entity-card": null });
  });

  it("a record of the entity kind `track` keeps its own look", async () => {
    await surfaces(OWNER).attach({
      anchor: { kind: "entity", id: SONG },
      surface: { type: "view", id: BOARD },
      slot: "detail",
    });
    expect(
      (await read({ profileSlug: "track", subjectId: SONG })).attached
    ).toMatchObject({
      "entity-detail": { surface: { type: "view", id: BOARD } },
    });
  });
});
