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
 *    refused; a viewer of the space changes nothing (their choice is refused in
 *    words, never filed); a stranger does not find it;
 *  - an agent's choice is a pending proposal, nothing written;
 *  - APPROVING an agent's choice replaces the Home the goal had (one, not two);
 *  - a Home the reader cannot open is SAID (never "no Home"), with nothing
 *    that names it; one whose view was deleted is no Home;
 *  - a project with NO SPACE has no role for the gate to judge: only its owner
 *    sets, replaces or clears its Home and its goals', on every door and on
 *    approval; someone who sees it, and an agent of theirs, is refused;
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
import { runWithActingAgent } from "@synap/database";
import { surfacesOfAnswer } from "@synap-core/types/cell-bridge";
import {
  applyApprovedSurfaceLink,
  HIDDEN_HOME_WARNING,
  replaceSlot,
} from "./attach.js";
import { applyCreateSurface } from "./create.js";
import {
  proposalExecRegistry,
  type ProposalExecutorArgs,
} from "../../routers/proposals/execution-registry.js";
import { registerSurfaceExecutors } from "../../routers/proposals/executors/surface.js";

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
const P_FREE = randomUUID(); // OWNER's project, in no space; GUEST views it
const GOAL_FREE = randomUUID();
const GUEST_VIEW_2 = randomUUID();
const W2 = randomUUID(); // another space of OWNER's
const ELSEWHERE = randomUUID(); // a view in it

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
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'W', $2, '{}'::jsonb), ($3, 'W2', $2, '{}'::jsonb)`,
    [W, OWNER, W2]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, 'owner')`,
    [W2, OWNER]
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
    `insert into projects (id, user_id, workspace_id, name, status, created_at, updated_at)
     values ($1, $2, null, 'Personal', 'active', now(), now())`,
    [P_FREE, OWNER]
  );
  await q(
    `insert into project_members (id, project_id, user_id, role)
     values (gen_random_uuid(), $1, $3, 'viewer'), (gen_random_uuid(), $2, $3, 'viewer')`,
    [P, P_FREE, GUEST]
  );
  await q(
    `insert into project_tracks (id, project_id, user_id, name, status) values ($1, $2, $3, 'Write the book', 'active')`,
    [GOAL_FREE, P_FREE, OWNER]
  );
  registerSurfaceExecutors();
  await q(
    `insert into project_tracks (id, project_id, user_id, name, status)
     values ($1, $3, $4, 'Landing page', 'active'), ($2, $3, $4, 'Pricing', 'active')`,
    [GOAL, GOAL_2, P, OWNER]
  );
  for (const [id, ws, owner, name] of [
    [BOARD, W, OWNER, "Board"],
    [COCKPIT, W, OWNER, "Cockpit"],
    [PINNED, W, OWNER, "Pinned"],
    [ELSEWHERE, W2, OWNER, "Elsewhere"],
    [GUEST_VIEW, null, GUEST, "Guest's own"],
    [GUEST_VIEW_2, null, GUEST, "Guest's other"],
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

  it("a viewer of the space changes nothing: their choice is refused in words, never filed", async () => {
    // A role on Viewer never changes a record (one table, 0608): refused, not
    // sent to the owner as a request.
    await expect(setHome(surfaces(VIEWER), BOARD)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("Your role may not do this here"),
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

  it("approving it replaces the Home the goal had: one, never two", async () => {
    await setHome(surfaces(OWNER), COCKPIT, GOAL_2);
    const filed = await setHome(surfaces(OWNER, AGENT), BOARD, GOAL_2);
    expect(filed).toMatchObject({ status: "proposed" });
    expect(await homeOf(GOAL_2)).toEqual([COCKPIT]);
    const { rows } = await q<Record<string, unknown>>(
      `select * from proposals where id = $1`,
      [(filed as { proposalId: string }).proposalId]
    );
    const row = rows[0]!;
    await proposalExecRegistry.resolveExact("surface/attach")!.execute({
      proposal: {
        id: row.id,
        targetType: row.target_type,
        targetId: row.target_id,
        proposalType: row.proposal_type,
        workspaceId: row.workspace_id ?? null,
        agentUserId: row.agent_user_id,
        subjectUserId: row.subject_user_id,
        sessionId: null,
        projectId: null,
        sourceMessageId: null,
        data: row.data,
      },
      payload: row.data,
      userId: OWNER,
      input: { proposalId: row.id },
      ctx: {},
      deps: { reportProposalOutcome: () => {}, emitProposalReviewed: () => {} },
    } as unknown as ProposalExecutorArgs);
    expect(await homeOf(GOAL_2)).toEqual([BOARD]);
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

describe("a Home the reader cannot open is said, never read as no Home", () => {
  const readLook = (userId: string) =>
    profilesRouter
      .createCaller({
        authenticated: true,
        userId,
        workspaceId: null,
      } as never)
      .getEffectiveRenderers({ target: { kind: "track", id: GOAL_2 } });

  it("the page's read and the find door both say so, naming nothing", async () => {
    await replaceSlot({
      anchor: { kind: "track", id: GOAL_2 },
      slot: "detail",
      surface: { type: "view", id: GUEST_VIEW },
      workspaceId: W,
      userId: GUEST,
      label: "Secret plan",
    });
    const look = (await readLook(OWNER)).attached;
    expect(look).toEqual({
      "entity-detail": { surface: null, body: "hidden", hidden: true },
      "entity-card": null,
    });
    const found = await surfaces(OWNER).forObject({
      kind: "track",
      id: GOAL_2,
    });
    expect(found.homeHidden).toBe(true);
    for (const answer of [look, found]) {
      expect(JSON.stringify(answer)).not.toContain(GUEST_VIEW);
      expect(JSON.stringify(answer)).not.toContain("Secret plan");
    }
    // The answer a frame gets, on the real read.
    expect(surfacesOfAnswer(found).homeHidden).toBe(true);
    // Its own person opens it.
    expect((await readLook(GUEST)).attached).toMatchObject({
      "entity-detail": { surface: { type: "view", id: GUEST_VIEW } },
    });
    const own = await surfaces(GUEST).forObject({ kind: "track", id: GOAL_2 });
    expect(own.homeHidden).toBeUndefined();
  });

  it("setting another says it replaces one, applied or proposed; clearing it never names its kind", async () => {
    const anchor = { kind: "track" as const, id: GOAL_2 };
    const warned = { warnings: [HIDDEN_HOME_WARNING] };
    expect(await setHome(surfaces(OWNER, AGENT), BOARD, GOAL_2)).toMatchObject({
      status: "proposed",
      ...warned,
    });
    const cleared = await setProjectHome(
      { userId: OWNER, door: "synap_set_start_page" },
      { trackId: GOAL_2, choice: null }
    );
    expect(cleared).toMatchObject({ status: "refused", httpStatus: 403 });
    expect(JSON.stringify(cleared)).not.toMatch(
      /view|document|cell|not found/i
    );
    expect(await homeOf(GOAL_2)).toEqual([GUEST_VIEW]);

    expect(await setHome(surfaces(OWNER), BOARD, GOAL_2)).toMatchObject({
      status: "attached",
      ...warned,
    });
    // One they can open is replaced without a word.
    expect(await setHome(surfaces(OWNER), COCKPIT, GOAL_2)).not.toHaveProperty(
      "warnings"
    );
    // Put the hidden one back for the next case.
    await replaceSlot({
      anchor,
      slot: "detail",
      surface: { type: "view", id: GUEST_VIEW },
      workspaceId: W,
      userId: GUEST,
    });
  });

  describe("a space's start page door (synap_set_start_page), by who calls it", () => {
    const spaceHome = async () =>
      (
        await q<{ to_id: string }>(
          `select to_id from links where from_type = 'workspace' and from_id = $1
             and link_type = 'attaches' and metadata->>'slot' = 'detail'`,
          [W2]
        )
      ).rows.map((r) => r.to_id);
    const setSpaceHome = async (agentUserId: string | null) => {
      const { setStartPageDoor } = await import("../workspace-ops-doors.js");
      return setStartPageDoor(
        {
          userId: OWNER,
          agentUserId,
          scopes: ["hub-protocol.read", "hub-protocol.write"],
        },
        { workspaceId: W2, primarySurface: { kind: "view", viewId: ELSEWHERE } }
      );
    };
    beforeAll(async () => {
      await replaceSlot({
        anchor: { kind: "workspace", id: W2 },
        slot: "detail",
        surface: { type: "view", id: GUEST_VIEW },
        workspaceId: W2,
        userId: GUEST,
      });
    });

    it("an AGENT with its key (the request names it, as every key door does): a proposal, the Home untouched, warned", async () => {
      expect(
        await runWithActingAgent(AGENT, () => setSpaceHome(AGENT))
      ).toMatchObject({ status: "proposed", warnings: [HIDDEN_HOME_WARNING] });
      expect(await spaceHome()).toEqual([GUEST_VIEW]);
    });

    it("an AGENT named by the caller alone, outside any request: still a proposal", async () => {
      expect(await setSpaceHome(AGENT)).toMatchObject({ status: "proposed" });
      expect(await spaceHome()).toEqual([GUEST_VIEW]);
    });

    it("the PERSON who owns the space: applied at once, warned", async () => {
      expect(await setSpaceHome(null)).toMatchObject({
        status: "updated",
        warnings: [HIDDEN_HOME_WARNING],
      });
      expect(await spaceHome()).toEqual([ELSEWHERE]);
    });
  });

  it("asked within one space, a Home the reader CAN open elsewhere is not called hidden", async () => {
    const anchor = { kind: "track" as const, id: GOAL };
    await setHome(surfaces(OWNER), ELSEWHERE, GOAL);
    const all = await surfaces(OWNER).forObject(anchor);
    expect(all.rows.map((r) => [r.id, r.relation])).toContainEqual([
      ELSEWHERE,
      "home",
    ]);
    const inW = await surfaces(OWNER).forObject({ ...anchor, workspaceId: W });
    expect(inW.rows.some((r) => r.relation === "home")).toBe(false);
    expect(inW.homeHidden).toBeUndefined();
    // Nor is it silently "no Home".
    expect(inW.unavailable).toEqual([
      expect.objectContaining({
        error: expect.stringMatching(/has a Home that is outside the space/),
      }),
    ]);
    await setHome(surfaces(OWNER), COCKPIT, GOAL);
  });

  it("one whose view was deleted is no Home", async () => {
    await q(`delete from views where id = $1`, [GUEST_VIEW]);
    expect((await readLook(OWNER)).attached).toEqual({
      "entity-detail": null,
      "entity-card": null,
    });
    const found = await surfaces(OWNER).forObject({
      kind: "track",
      id: GOAL_2,
    });
    expect(found.homeHidden).toBeUndefined();
  });
});

describe("a project in no space: only who can edit it changes a Home", () => {
  const view = { type: "view" as const, id: GUEST_VIEW_2 };
  const homeOfAnchor = async (kind: string, id: string) =>
    (
      await q<{ to_id: string }>(
        `select to_id from links where from_type = $1 and from_id = $2
           and link_type = 'attaches' and metadata->>'slot' = 'detail'`,
        [kind, id]
      )
    ).rows.map((r) => r.to_id);

  it.each([
    ["project", P_FREE],
    ["track", GOAL_FREE],
  ] as const)(
    "a %s: someone who only views it cannot set, make, replace or clear one, nor can their agent",
    async (kind, id) => {
      const anchor = { kind, id };
      const forbidden = { code: "FORBIDDEN" };
      // They do see it: the refusal is about writing.
      await expect(surfaces(GUEST).forObject(anchor)).resolves.toBeTruthy();
      const set = { anchor, surface: view, slot: "detail" };
      await expect(surfaces(GUEST).attach(set)).rejects.toMatchObject(
        forbidden
      );
      await expect(surfaces(GUEST, AGENT).attach(set)).rejects.toMatchObject(
        forbidden
      );
      await expect(
        surfaces(GUEST).create({
          anchor,
          body: "document",
          title: "Mine",
          spec: { content: "Hello" },
          slot: "detail",
        })
      ).rejects.toMatchObject(forbidden);
      // One that is there is not theirs to clear.
      await replaceSlot({
        anchor,
        slot: "detail",
        surface: view,
        workspaceId: null,
        userId: OWNER,
      });
      await expect(
        surfaces(GUEST).detach({ anchor, surface: view })
      ).rejects.toMatchObject(forbidden);
      expect(await homeOfAnchor(kind, id)).toEqual([view.id]);
      // A request filed before, by someone without the right, does not land.
      for (const applied of [
        await applyApprovedSurfaceLink({
          action: "detach",
          data: { anchor, surface: view },
          ownerUserId: GUEST,
          proposalId: randomUUID(),
        }),
        await applyApprovedSurfaceLink({
          action: "attach",
          data: set,
          ownerUserId: GUEST,
          proposalId: randomUUID(),
        }),
        await applyCreateSurface({
          sessionId: null,
          ownerUserId: GUEST,
          data: {
            anchor,
            body: "document",
            surfaceId: randomUUID(),
            name: "Mine",
            spec: { content: "Hello" },
            slot: "detail",
            replaceSlot: true,
          },
          proposalId: randomUUID(),
        }),
      ]) {
        expect(applied).toMatchObject({
          ok: false,
          why: expect.stringMatching(/Only someone who can edit the project/),
        });
      }
      expect(await homeOfAnchor(kind, id)).toEqual([view.id]);
      // Its owner replaces it, then clears it.
      const board = { type: "view" as const, id: BOARD };
      await expect(
        surfaces(OWNER).attach({ anchor, surface: board, slot: "detail" })
      ).resolves.toMatchObject({ status: "attached" });
      expect(await homeOfAnchor(kind, id)).toEqual([BOARD]);
      await surfaces(OWNER).detach({ anchor, surface: board });
      expect(await homeOfAnchor(kind, id)).toEqual([]);
    }
  );
});
