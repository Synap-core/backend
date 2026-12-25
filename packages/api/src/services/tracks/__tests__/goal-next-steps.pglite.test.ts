/**
 * WHAT AN AI IS TOLD TO DO NEXT IN A GOAL, through the real MCP read
 * (`synap_list_tracks`) and the session replies' own readers, on PGlite: the
 * real marks, matcher, read floor and write floor. Nothing is stubbed.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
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
        state.db = drizzle(client, { schema });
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
vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: await h.init(),
  getDb: async () => h.init(),
}));

import {
  linksUniqueEdgeDdl,
  pgliteAllTablesDdl,
} from "../../../__tests__/pglite-ddl.js";
import { trackHandlers } from "../../../routers/mcp/handlers/track.js";
import type { McpToolContext } from "../../../routers/mcp/handlers/shared.js";
import {
  sessionGoalSteps,
  workLoopWithGoal,
} from "../../../routers/mcp/goal-steps.js";
import type { GoalNextSteps } from "../goal-next-steps.js";

const OWNER = "11111111-1111-4111-8111-111111111111";
const VIEWER = "22222222-2222-4222-8222-222222222222";
const HOME = randomUUID();
const PROJECT = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const callerOf = (userId: string) => ({
  userId,
  apiKeyScopes: ["mcp.read", "mcp.write"],
  agentUserId: undefined,
  keyType: null,
  keyWorkspaceId: null,
});

async function playbook(
  name: string,
  over: {
    kind?: string;
    metadata?: unknown;
    scope?: string;
    criteria?: unknown;
  } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into playbooks (id, name, created_by, workspace_id, status, scope, executor, goal_template, version, criteria, stages, params, expected_outputs, subject_profile, metadata, created_at, updated_at)
     values ($1, $2, $3, $4, 'active', $5, 'is-agent', 'Do it', 1, $6::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, $7::jsonb, $8::jsonb, now(), now())`,
    [
      id,
      name,
      OWNER,
      HOME,
      over.scope ?? "session",
      JSON.stringify(over.criteria ?? []),
      over.kind ? JSON.stringify({ profileSlug: over.kind }) : null,
      JSON.stringify(over.metadata ?? {}),
    ]
  );
  return id;
}

const CHECKS = [
  {
    key: "leads-match",
    statement: "The leads match the offer.",
    check: { kind: "judge" },
  },
  {
    key: "deals-won",
    statement: "Three deals are won.",
    check: { kind: "judge" },
  },
  {
    key: "deals-recorded",
    statement: "Each won deal has its price.",
    check: { kind: "judge" },
  },
  {
    key: "own-words",
    statement: "Each reason is in their words.",
    check: { kind: "human" },
  },
  {
    key: "signed",
    statement: "The contract is signed.",
    check: { kind: "judge" },
  },
];

async function goal(
  over: { status?: string; criteria?: unknown; template?: string } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into project_tracks (id, project_id, user_id, name, definition_snapshot, method_version, status, criteria, params, stage_history, metadata, created_at, updated_at)
     values ($1, $2, $3, 'Goal', $4::jsonb, '1', $5, $6::jsonb, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, now(), now())`,
    [
      id,
      PROJECT,
      OWNER,
      JSON.stringify({
        playbookId: over.template ?? template,
      }),
      over.status ?? "active",
      JSON.stringify(over.criteria ?? CHECKS),
    ]
  );
  return id;
}

async function session(
  trackId: string,
  over: { playbookId?: string; status?: string; keys?: string[] } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, project_id, track_id, playbook_id, goal, title, status, criteria, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, 'Work', 'Work', $7, $8::jsonb, now(), now())`,
    [
      id,
      OWNER,
      HOME,
      PROJECT,
      trackId,
      over.playbookId ?? null,
      over.status ?? "active",
      JSON.stringify(
        CHECKS.filter((c) => over.keys?.includes(c.key)).map((c) => ({
          ...c,
          required: false,
          about: "method",
          fromGoal: trackId,
        }))
      ),
    ]
  );
  return id;
}

async function read(trackId: string, userId = OWNER) {
  const r = await trackHandlers.synap_list_tracks!({
    ...callerOf(userId),
    toolName: "synap_list_tracks",
    args: { trackId },
  } as unknown as McpToolContext);
  return JSON.parse((r.content[0] as { text: string }).text) as {
    items: unknown[];
    nextSteps?: GoalNextSteps;
  };
}

let positioning: string;
let qualify: string;
let win: string;
let template: string;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(linksUniqueEdgeDdl());
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'a@x.test', 'Owner', 'human'), ($2, 'b@x.test', 'Viewer', 'human')`,
    [OWNER, VIEWER]
  );
  await q(
    `insert into workspaces (id, name, owner_id) values ($1, 'Home', $2)`,
    [HOME, OWNER]
  );
  for (const [userId, role] of [
    [OWNER, "owner"],
    [VIEWER, "viewer"],
  ]) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), HOME, userId, role]
    );
  }
  await q(
    `insert into projects (id, user_id, workspace_id, name, status, created_at, updated_at) values ($1, $2, $3, 'Shop', 'active', now(), now())`,
    [PROJECT, OWNER, HOME]
  );
  for (const slug of ["lead", "deal"]) {
    await q(
      `insert into profiles (id, slug, display_name, workspace_id, user_id, is_active) values ($1, $2, $2, $3, $4, true)`,
      [randomUUID(), slug, HOME, OWNER]
    );
  }
  positioning = await playbook("Write the positioning");
  qualify = await playbook("Qualify a lead", { kind: "lead" });
  win = await playbook("Win a deal", {
    kind: "deal",
    criteria: [{ key: "won", statement: "Won.", check: { kind: "judge" } }],
  });
  template = await playbook("Sign the first clients", {
    scope: "project",
    metadata: {
      goal: {
        workKind: "project",
        movedBy: {
          "leads-match": ["Write the positioning", "Qualify a lead"],
          "deals-won": ["Win a deal"],
          "deals-recorded": ["Win a deal"],
          "own-words": ["Win a deal"],
        },
      },
    },
  });
}, 120_000);

describe("reading an open goal names its next step", () => {
  it("marks the first check an AI can move, with the call that starts its playbook", async () => {
    const id = await goal();
    const { nextSteps } = await read(id);
    expect(nextSteps?.next).toMatch(
      /^NEXT MOVE for leads-match, nobody on it:/
    );
    expect(nextSteps?.next).toContain('"Write the positioning"');
    expect(nextSteps?.call).toMatchObject({
      tool: "synap_start_session",
      arguments: {
        trackId: id,
        goalCriterionKeys: ["leads-match"],
        templateId: positioning,
      },
    });
    // The AI works it: a launch would leave a draft nobody works.
    expect(nextSteps?.next).toContain("without `launch`: YOU do the work");
    expect(nextSteps?.call?.arguments).not.toHaveProperty("launch");
    // A playbook that declares no check: the start must, or it is refused.
    expect(nextSteps?.call?.arguments.criteria).toHaveLength(1);
    expect(nextSteps?.orElse).toEqual([
      `"Qualify a lead" (templateId ${qualify}, subjectEntityId <id of one lead>)`,
    ]);
    expect(nextSteps?.later).toHaveLength(4);
    expect(nextSteps?.later?.[0]).toContain(
      `"Win a deal" (templateId ${win}, subjectEntityId <id of one deal>)`
    );
  });

  it("five checks fit in 1,200 characters", async () => {
    const { nextSteps } = await read(await goal());
    expect(JSON.stringify(nextSteps).length).toBeLessThanOrEqual(1200);
  });

  it("a check a person proves is never the next move", async () => {
    const human = CHECKS.filter((c) => c.check.kind === "human");
    const { nextSteps } = await read(await goal({ criteria: human }));
    expect(nextSteps?.next).toContain("No check waits for a new start by you");
    expect(nextSteps?.call).toBeUndefined();
    expect(nextSteps?.later?.[0]).toContain("a person proves this, not you");
  });

  it("who may not run a playbook is not named it", async () => {
    const { nextSteps } = await read(await goal(), VIEWER);
    expect(JSON.stringify(nextSteps)).not.toContain("Write the positioning");
    expect(JSON.stringify(nextSteps)).not.toContain(win);
  });

  it("a check a session works on is that session's; the next one leads", async () => {
    const id = await goal();
    const s = await session(id, { keys: ["leads-match"] });
    const { nextSteps } = await read(id);
    expect(nextSteps?.next).toContain("deals-won");
    expect(nextSteps?.later?.[0]).toContain(s);
  });

  it("a goal that is not active says nothing", async () => {
    expect((await read(await goal({ status: "paused" }))).nextSteps).toBe(
      undefined
    );
  });
});

describe("a session in a goal", () => {
  it("is told the goal's next move first in its work loop", async () => {
    const id = await goal();
    const own = await session(id, { keys: ["leads-match"] });
    const loop = await workLoopWithGoal(
      callerOf(OWNER),
      { id: own, trackId: id, playbookId: null },
      ["the loop"]
    );
    // Its own open session is not "someone on it".
    expect(loop[0]).toContain("NEXT MOVE for leads-match");
    expect(loop[0]).toContain(positioning);
    expect(loop[1]).toBe("the loop");
  });

  it("with no goal keeps the loop as it is", async () => {
    const loop = ["the loop"];
    expect(
      await workLoopWithGoal(callerOf(OWNER), { id: randomUUID() }, loop)
    ).toBe(loop);
  });

  it("after a run of a playbook ends, the next playbook leads", async () => {
    const id = await goal();
    const done = await session(id, {
      playbookId: positioning,
      status: "closed",
      keys: ["leads-match"],
    });
    const steps = await sessionGoalSteps(callerOf(OWNER), {
      id: done,
      trackId: id,
      ended: true,
    });
    expect(steps?.next).toContain('start the playbook "Qualify a lead"');
    expect(steps?.call?.arguments).toMatchObject({
      templateId: qualify,
      subjectEntityId: "<id of one lead>",
    });
  });

  it("a later playbook worked here leads again, never the one it passed over", async () => {
    const id = await goal();
    const done = await session(id, {
      playbookId: qualify,
      status: "closed",
      keys: ["leads-match"],
    });
    const steps = await sessionGoalSteps(callerOf(OWNER), {
      id: done,
      trackId: id,
      ended: true,
    });
    expect(steps?.next).toContain('start the playbook "Qualify a lead" again');
    expect(steps?.orElse).toEqual([
      expect.stringContaining('"Write the positioning"'),
    ]);
  });

  it("following a playbook on a record is told the other records take their own", async () => {
    const id = await goal();
    const run = (subjectEntityId: string | null) =>
      workLoopWithGoal(
        callerOf(OWNER),
        { id: randomUUID(), trackId: id, playbookId: qualify, subjectEntityId },
        ["the loop"]
      );
    expect((await run(randomUUID()))[0]).toContain("takes its own session");
    expect((await run(null))[0]).not.toContain("takes its own session");
  });
});
