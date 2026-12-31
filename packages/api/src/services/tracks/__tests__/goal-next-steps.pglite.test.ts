/**
 * WHAT AN AI IS TOLD TO DO NEXT IN A GOAL, through the real MCP read
 * (`synap_list_tracks`) and the session replies' own readers, on PGlite: the
 * real marks, matcher, pipeline read, read floor and write floor. Only the
 * lifecycle of the two kinds is given (a profile's field definitions).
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
    /** The kind that declares no statuses: nothing lists its records. */
    noStatuses: null as string | null,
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
  ProfileResolutionService: class extends ((
    await importOriginal<Record<string, unknown>>()
  ).ProfileResolutionService as new (db: unknown) => object) {
    async getEffectiveLifecycle(profileId: string) {
      if (profileId === h.noStatuses) return null;
      return {
        propertySlug: "stage",
        options: [
          { key: "new", category: "open" },
          { key: "won", category: "done" },
          { key: "dropped", category: "lost" },
        ],
        unclassified: [],
        initialStatus: "new",
      };
    }
  },
}));

import { runWithGrant, type KeyGrant } from "@synap/database";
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

/** A project of its own, with these records filed in it. */
async function project(
  records: Array<{ kind: "lead" | "deal"; title: string; status?: string }> = []
): Promise<{ id: string; ids: string[] }> {
  const id = randomUUID();
  await q(
    `insert into projects (id, user_id, workspace_id, name, status, created_at, updated_at) values ($1, $2, $3, 'Own', 'active', now(), now())`,
    [id, OWNER, HOME]
  );
  const ids: string[] = [];
  for (const [i, r] of records.entries()) {
    const entity = randomUUID();
    ids.push(entity);
    await q(
      `insert into entities (id, user_id, workspace_id, type, profile_id, title, status, properties, created_at) values ($1, $2, $3, $4, (select id from profiles where slug = $4), $5, $6, '{}'::jsonb, now() - ($7::int * interval '1 minute'))`,
      [entity, OWNER, HOME, r.kind, r.title, r.status ?? "new", 60 - i]
    );
    await q(
      `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type, created_at) values ($1, $2, $3, $4, $5, 'belongs_to_project', now())`,
      [randomUUID(), OWNER, HOME, entity, id]
    );
  }
  return { id, ids };
}

async function goal(
  over: {
    status?: string;
    criteria?: unknown;
    template?: string;
    projectId?: string;
  } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into project_tracks (id, project_id, user_id, name, definition_snapshot, method_version, status, criteria, params, stage_history, metadata, created_at, updated_at)
     values ($1, $2, $3, 'Goal', $4::jsonb, '1', $5, $6::jsonb, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, now(), now())`,
    [
      id,
      over.projectId ?? PROJECT,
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
  over: {
    playbookId?: string;
    status?: string;
    keys?: string[];
    subjectId?: string;
  } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, project_id, track_id, playbook_id, goal, title, status, criteria, subject_entity_id, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, 'Work', 'Work', $7, $8::jsonb, $9, now(), now())`,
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
      over.subjectId ?? null,
    ]
  );
  return id;
}

/**
 * A worker on the goal, as the rule door stamps it: the goal's own playbook
 * when it was started from a template (such a goal has no method).
 */
const worker = (
  trackId: string,
  playbookId: string,
  projectId: string = PROJECT
) =>
  q(
    `insert into skills (id, user_id, name, category, metadata) values ($1, $2, 'rule', 'rule', $3::jsonb)`,
    [
      randomUUID(),
      OWNER,
      JSON.stringify({
        rule: {
          v: 1,
          intent: "worker",
          scope: { kind: "workspace", workspaceId: HOME, projectId },
          seed: {
            template: `playbook-worker:${playbookId}`,
            key: `enters_status:review@project:${projectId}@track:${trackId}`,
            hash: "h",
          },
          behaviours: [],
        },
      }),
    ]
  );

const read = (trackId: string, userId = OWNER) => list({ trackId }, userId);

async function list(args: Record<string, unknown>, userId = OWNER) {
  const r = await trackHandlers.synap_list_tracks!({
    ...callerOf(userId),
    toolName: "synap_list_tracks",
    args,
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
  await q(`update playbooks set params = $2::jsonb where id = $1`, [
    qualify,
    JSON.stringify([
      { name: "lead", type: "entity", label: "Lead", required: true },
      { name: "tone", type: "text", label: "Tone", required: true },
    ]),
  ]);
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
    expect(nextSteps?.next).toContain("Without `launch`: YOU do the work");
    // Asked for the work, or only about it: the shared rule.
    expect(nextSteps?.next).toContain("name what fits and wait");
    expect(nextSteps?.call?.arguments).not.toHaveProperty("launch");
    // A playbook that declares no check: the start must, or it is refused.
    expect(nextSteps?.call?.arguments.criteria).toHaveLength(1);
    expect(nextSteps?.orElse).toEqual([
      // The project has no lead, and this one is refused without: said.
      `"Qualify a lead" (templateId ${qualify}, subjectEntityId <id of the lead you made first>; no lead here yet)`,
    ]);
    expect(nextSteps?.later).toHaveLength(4);
    expect(nextSteps?.later?.[0]).toContain(
      // It asks for no deal, so none is asked for.
      `"Win a deal" (templateId ${win})`
    );
  });

  it("a project's list names it for its one active goal, for several of none", async () => {
    const { id: projectId } = await project();
    const only = await goal({ projectId });
    await goal({ projectId, status: "completed" });
    const { items, nextSteps } = await list({ projectId });
    expect(items).toHaveLength(2);
    expect(nextSteps?.call?.arguments).toMatchObject({
      trackId: only,
      templateId: positioning,
    });
    // Which of two to go on with is not the pod's to say.
    await goal({ projectId });
    expect((await list({ projectId })).nextSteps).toBeUndefined();
  });

  it("five checks fit in 1,200 characters", async () => {
    const { nextSteps } = await read(await goal());
    expect(JSON.stringify(nextSteps).length).toBeLessThanOrEqual(1200);
  });

  it("one playbook that moves two checks is started for both", async () => {
    // Named for the first only, no run would ever carry the second: once every
    // deal had its session the playbook had its turn.
    const id = await goal({ criteria: CHECKS.slice(1) });
    const { nextSteps } = await read(id);
    expect(nextSteps?.next).toMatch(/^NEXT MOVE for deals-won/);
    expect(nextSteps?.call?.arguments).toMatchObject({
      templateId: win,
      // Not the person's check, nor one the goal does not give this playbook.
      goalCriterionKeys: ["deals-won", "deals-recorded"],
    });
  });

  it("the goal's own playbook is started for what no other is named for", async () => {
    const [leads, won, , words, signed] = CHECKS;
    // From a template, with a worker: the template gives the leads and the
    // deals to other playbooks, and names none for "signed".
    const keep = await playbook("Keep the quarter");
    const worked = await goal({ criteria: [signed, leads, won] });
    await worker(worked, keep);
    expect((await read(worked)).nextSteps?.call?.arguments).toMatchObject({
      templateId: keep,
      goalCriterionKeys: ["signed"],
    });
    // With a method that names none: all are its own, a person's never.
    const byMethod = await goal({ criteria: [leads, won, words, signed] });
    await q(`update project_tracks set playbook_id = $2 where id = $1`, [
      byMethod,
      positioning,
    ]);
    expect((await read(byMethod)).nextSteps?.call?.arguments).toMatchObject({
      templateId: positioning,
      goalCriterionKeys: ["leads-match", "deals-won", "signed"],
    });
  });

  it("the goal's own playbook never stands in for the ones a check names", async () => {
    // The one lead was dropped: its run is the playbook's turn.
    const own = await project([
      { kind: "lead", title: "Gone", status: "dropped" },
    ]);
    const id = await goal({
      projectId: own.id,
      criteria: CHECKS.slice(0, 1),
    });
    const keep = await playbook("Keep the season");
    await worker(id, keep, own.id);
    for (const playbookId of [positioning, qualify]) {
      await session(id, {
        playbookId,
        status: "closed",
        keys: ["leads-match"],
        subjectId: playbookId === qualify ? own.ids[0] : undefined,
      });
    }
    const { nextSteps } = await read(id);
    expect(nextSteps?.call).toBeUndefined();
    expect(JSON.stringify(nextSteps)).toContain("each playbook had its turn");
    expect(JSON.stringify(nextSteps)).not.toContain(keep);
  });

  it("each other playbook says what its own start changes in the call", async () => {
    const caption = await playbook("Draft the caption");
    await q(`update playbooks set executor = 'generate' where id = $1`, [
      caption,
    ]);
    const { nextSteps } = await read(
      await goal({
        criteria: CHECKS.slice(1),
        template: await playbook("Two ways", {
          scope: "project",
          metadata: {
            goal: {
              workKind: "project",
              movedBy: {
                "deals-won": [
                  "Win a deal",
                  "Write the positioning",
                  "Draft the caption",
                ],
                "deals-recorded": ["Win a deal"],
                signed: ["Draft the caption"],
              },
            },
          },
        }),
      })
    );
    expect(nextSteps?.call?.arguments).toMatchObject({
      templateId: win,
      goalCriterionKeys: ["deals-won", "deals-recorded"],
    });
    // Neither moves "deals-recorded": its run must not carry it.
    expect(nextSteps?.orElse).toEqual([
      `"Write the positioning" (templateId ${positioning}), with goalCriterionKeys ["deals-won"]`,
      `"Draft the caption" (templateId ${caption}), with goalCriterionKeys ["deals-won","signed"], launch true`,
    ]);
  });

  it("a key is told only of the open sessions it may read", async () => {
    const elsewhere = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id) values ($1, 'Elsewhere', $2)`,
      [elsewhere, OWNER]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
      [randomUUID(), elsewhere, OWNER]
    );
    const id = await goal();
    const here = await session(id);
    const there = await session(id);
    await q(
      `update focus_sessions set workspace_id = $2, title = 'Private talk' where id = $1`,
      [there, elsewhere]
    );
    const told = async (sessionsOf: string | null) => {
      // A goal has no space of its own: a key kept to one space reads its
      // goals through a part of its own.
      const part = (permissions: string[], workspaceIds: string[] | null) => ({
        permissions,
        workspaceIds,
        projectIds: null,
        entityIds: null,
      });
      const grant = {
        scopes: [
          part(["track.read", "project.read"], null),
          ...(sessionsOf ? [part(["session.read"], [sessionsOf])] : []),
        ],
        clientId: null,
      } as KeyGrant;
      const goalRead = await runWithGrant(grant, () => read(id));
      // The goal itself is read, so what is missing is missing by the key.
      expect(goalRead.items).toHaveLength(1);
      expect(goalRead.nextSteps?.next).toContain("NEXT MOVE");
      return goalRead;
    };
    const whole = JSON.stringify((await read(id)).nextSteps?.openSessions);
    expect(whole).toContain(here);
    expect(whole).toContain("Private talk");

    const goals = await told(null);
    expect(goals.nextSteps?.openSessions).toBeUndefined();
    expect(JSON.stringify(goals)).not.toContain("Private talk");

    const oneSpace = await told(HOME);
    expect(oneSpace.nextSteps?.openSessions).toHaveLength(1);
    expect(oneSpace.nextSteps?.openSessions?.[0]).toContain(here);
    expect(JSON.stringify(oneSpace)).not.toContain("Private talk");
  });

  it("started for two, one proven: the other stays open and says what is next", async () => {
    const grade = (sessionId: string, key: string, verdict: string) =>
      q(
        `insert into session_evaluations (id, session_id, user_id, criterion_key, attempt, verdict, evaluator_kind, evaluator_id, evidence, created_at)
         values ($1, $2, $3, $4, 1, $5, 'judge', 'model', '{}'::jsonb, now())`,
        [randomUUID(), sessionId, OWNER, key, verdict]
      );
    const worked = async (deals: string[]) => {
      const { id: projectId, ids } = await project(
        deals.map((title) => ({ kind: "deal" as const, title }))
      );
      const id = await goal({ projectId, criteria: CHECKS.slice(1, 3) });
      const s = await session(id, {
        playbookId: win,
        status: "closed",
        keys: ["deals-won", "deals-recorded"],
        subjectId: ids[0],
      });
      await grade(s, "deals-won", "pass");
      await grade(s, "deals-recorded", "fail");
      return (await read(id)).nextSteps!;
    };
    // A deal is left: the playbook again, for the open check alone.
    const again = await worked(["First", "Second"]);
    expect(again.next).toMatch(/^NEXT MOVE for deals-recorded/);
    expect(again.call?.arguments).toMatchObject({
      templateId: win,
      goalCriterionKeys: ["deals-recorded"],
    });
    // None is left: no new start, and what to do is said.
    const spent = await worked(["Only"]);
    expect(spent.call).toBeUndefined();
    expect(JSON.stringify(spent)).toContain(
      "each playbook had its turn: grade it, or ask the person what is missing"
    );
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
    const said = JSON.stringify(nextSteps);
    for (const hidden of ["Write the positioning", "Qualify a lead", win])
      expect(said).not.toContain(hidden);
    expect(said).not.toContain("Win a deal");
    // It is said to be a person's, never handed over as open work.
    expect(nextSteps?.later?.[0]).toContain(
      "leads-match: a person does this: 2 playbooks you may not start"
    );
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
    expect(steps?.next).toContain('the playbook "Qualify a lead"');
    expect(steps?.call?.arguments).toMatchObject({
      templateId: qualify,
      subjectEntityId: "<id of the lead you made first>",
    });
    expect(steps?.next).toContain("FIRST: you see no lead in this project");
  });

  it("a kind whose records cannot be listed is never called missing", async () => {
    h.noStatuses = randomUUID();
    await q(
      `insert into profiles (id, slug, display_name, workspace_id, user_id, is_active) values ($1, 'memo', 'memo', $2, $3, true)`,
      [h.noStatuses, HOME, OWNER]
    );
    const keep = await playbook("Keep a memo", { kind: "memo" });
    await q(`update playbooks set params = $2::jsonb where id = $1`, [
      keep,
      JSON.stringify([
        { name: "memo", type: "entity", label: "Memo", required: true },
      ]),
    ]);
    const template = await playbook("Memos", {
      scope: "project",
      metadata: { goal: { movedBy: { "leads-match": ["Keep a memo"] } } },
    });
    const { nextSteps } = await read(
      await goal({
        projectId: (await project()).id,
        criteria: [CHECKS[0]!],
        template,
      })
    );
    expect(nextSteps?.next).not.toContain("you see no");
    expect(nextSteps?.call?.arguments).toMatchObject({
      templateId: keep,
      subjectEntityId: "<id of one memo>",
    });
  });

  it("a run without its record was no turn, a second one is: never offered for ever", async () => {
    const own = await project();
    const template = await playbook("Leads only", {
      scope: "project",
      metadata: { goal: { movedBy: { "leads-match": ["Qualify a lead"] } } },
    });
    const id = await goal({
      projectId: own.id,
      criteria: [CHECKS[0]!],
      template,
    });
    const withoutLead = () =>
      session(id, {
        playbookId: qualify,
        status: "closed",
        keys: ["leads-match"],
      });
    await withoutLead();
    const { nextSteps } = await read(id);
    expect(nextSteps?.next).toContain("FIRST: you see no lead in this project");
    // Filed where the goal is, or the next reading would miss it again.
    expect(nextSteps?.next).toContain(`projectId ${own.id}`);
    expect(nextSteps?.call?.arguments).toMatchObject({ templateId: qualify });

    await withoutLead();
    const { nextSteps: twice } = await read(id);
    expect(twice?.call).toBeUndefined();
    expect(JSON.stringify(twice)).toContain("each playbook had its turn");
  });

  it("names the next lead with its call, until every open one was worked", async () => {
    const own = await project([
      { kind: "lead", title: "Tom" },
      { kind: "lead", title: "Mira" },
      { kind: "lead", title: "Hugo" },
      { kind: "lead", title: "Gone", status: "dropped" },
    ]);
    const [tom, mira, hugo] = own.ids;
    const id = await goal({ projectId: own.id });
    const run = (subjectId: string, status: string) =>
      session(id, {
        playbookId: qualify,
        status,
        subjectId,
        keys: ["leads-match"],
      });
    const after = async (sessionId: string) =>
      sessionGoalSteps(callerOf(OWNER), {
        id: sessionId,
        trackId: id,
        ended: true,
      });

    const first = await after(await run(tom!, "closed"));
    expect(first?.next).toContain('the playbook "Qualify a lead"');
    // What exists is listed to be checked, never handed over as the start.
    expect(first?.next).toContain("Check that each fits it");
    expect(first?.call?.arguments).toMatchObject({
      templateId: qualify,
      subjectEntityId: "<id of one lead>",
      params: { lead: "<id of one lead>", tone: "<Tone>" },
    });
    expect(first?.next).toContain("1 of 3 done.");
    expect(first?.records).toEqual([`Mira (${mira})`, `Hugo (${hugo})`]);
    expect(JSON.stringify(first)).not.toContain("Gone");

    // Mira's session waits for a person: Hugo is still next, not "taken".
    const waiting = await run(mira!, "active");
    const { nextSteps } = await read(id);
    expect(nextSteps?.next).toContain("leads-match");
    expect(nextSteps?.records).toEqual([`Hugo (${hugo})`]);

    // The run still open is named, with who it waits for.
    expect(nextSteps?.openSessions).toHaveLength(1);
    expect(nextSteps?.openSessions?.[0]).toMatch(/^"Work" \(.+\): \S/);

    // Every lead is taken, Mira's run is open: that check is under way, so
    // the next check leads.
    const underWay = await after(await run(hugo!, "closed"));
    expect(underWay?.next).toContain("NEXT MOVE for deals-won");

    // Mira's run is over too: the template's first playbook, not run yet.
    await q(`update focus_sessions set status = 'closed' where id = $1`, [
      waiting,
    ]);
    const last = (await read(id)).nextSteps;
    expect(last?.next).toContain('"Write the positioning"');
    expect(JSON.stringify(last)).not.toContain(hugo);
  });

  it("ends once every playbook had its turn: grade it or ask, no new start", async () => {
    const own = await project([{ kind: "lead", title: "Tom" }]);
    const id = await goal({ projectId: own.id, criteria: [CHECKS[0]!] });
    const done = { status: "closed", keys: ["leads-match"] };
    await session(id, { ...done, playbookId: positioning });
    await session(id, { ...done, playbookId: qualify, subjectId: own.ids[0] });
    const { nextSteps } = await read(id);
    expect(nextSteps?.call).toBeUndefined();
    expect(nextSteps?.next).toContain("No check waits for a new start by you");
    expect(nextSteps?.later?.[0]).toContain("ask the person what is missing");
  });

  it("an earlier playbook whose records are all finished was passed, not skipped", async () => {
    const own = await project([
      { kind: "deal", title: "Signed", status: "won" },
      { kind: "lead", title: "Tom" },
    ]);
    const template = await playbook(`T ${randomUUID()}`, {
      scope: "project",
      metadata: {
        goal: { movedBy: { "leads-match": ["Win a deal", "Qualify a lead"] } },
      },
    });
    const id = await goal({
      projectId: own.id,
      criteria: [CHECKS[0]!],
      template,
    });
    await session(id, {
      status: "closed",
      keys: ["leads-match"],
      playbookId: qualify,
      subjectId: own.ids[1],
    });
    const { nextSteps } = await read(id);
    expect(nextSteps?.call).toBeUndefined();
    expect(JSON.stringify(nextSteps)).not.toContain(win);
  });

  it("never sends an AI to redo what is approved while open records wait", async () => {
    const own = await project([
      { kind: "deal", title: "Signed", status: "won" },
      { kind: "lead", title: "Tom" },
    ]);
    const template = await playbook(`T ${randomUUID()}`, {
      scope: "project",
      metadata: {
        goal: { movedBy: { "leads-match": ["Win a deal", "Qualify a lead"] } },
      },
    });
    // Approved long ago: finished is finished, however old.
    await q(
      `update entities set created_at = now() - interval '200 days', updated_at = now() - interval '200 days' where id = $1`,
      [own.ids[0]]
    );
    const { nextSteps } = await read(
      await goal({ projectId: own.id, criteria: [CHECKS[0]!], template })
    );
    expect(nextSteps?.call?.arguments).toMatchObject({
      templateId: qualify,
      subjectEntityId: "<id of one lead>",
    });
    expect(nextSteps?.records).toEqual([`Tom (${own.ids[1]})`]);
    expect(JSON.stringify(nextSteps)).not.toContain(win);
  });

  describe("a record whose run was closed without being done", () => {
    const REQUIRED = [
      { key: "sourced", statement: "Sourced.", check: { kind: "judge" } },
      { key: "chosen", statement: "Chosen.", check: { kind: "human" } },
    ];
    /** A closed run of "Qualify a lead"; `reason` = an AI closed it, not done. */
    const closed = async (
      trackId: string,
      subjectId: string,
      over: { reason?: string; pass?: string[]; ago?: number } = {}
    ) => {
      const id = await session(trackId, {
        playbookId: qualify,
        status: "closed",
        subjectId,
      });
      await q(
        `update focus_sessions set criteria = $2::jsonb, verification_report = $3::jsonb, closed_at = now() - interval '1 day', created_at = now() - ($4::int * interval '1 minute') where id = $1`,
        [
          id,
          JSON.stringify(REQUIRED),
          over.reason
            ? JSON.stringify({
                closedNotDone: {
                  criteria: [{ key: "sourced" }],
                  outcomes: [],
                  owedByPerson: [],
                  unreadMessages: [],
                  reason: over.reason,
                },
              })
            : null,
          over.ago ?? 60,
        ]
      );
      for (const key of over.pass ?? []) {
        await q(
          `insert into session_evaluations (id, session_id, user_id, criterion_key, attempt, verdict, evaluator_kind, evaluator_id, evidence, created_at)
           values ($1, $2, $3, $4, 1, 'pass', 'judge', 'model', '{}'::jsonb, now())`,
          [randomUUID(), id, OWNER, key]
        );
      }
      return id;
    };
    const leads = async (...titles: string[]) => {
      const own = await project(
        titles.map((title) => ({ kind: "lead" as const, title }))
      );
      const id = await goal({
        projectId: own.id,
        criteria: CHECKS.slice(0, 1),
        template: await playbook(`T ${randomUUID()}`, {
          scope: "project",
          metadata: {
            goal: { movedBy: { "leads-match": ["Qualify a lead"] } },
          },
        }),
      });
      return { id, ids: own.ids };
    };
    const steps = async (id: string) => (await read(id)).nextSteps!;

    it("is not done: offered once more after the others, then the person is asked", async () => {
      const { id, ids } = await leads("Tom", "Mira", "Hugo");
      const [tom, mira, hugo] = ids;
      await closed(id, tom!, { pass: ["sourced"] });
      await closed(id, mira!, { reason: "No source found." });
      const first = await steps(id);
      expect(first.next).toContain(
        "1 of 3 done, 1 closed without being done, 1 left."
      );
      expect(first.records).toEqual([
        `Hugo (${hugo})`,
        `after the others, once more: Mira (${mira}), its run was closed without being done, saying "No source found."`,
      ]);

      // Nobody is left but Mira: she is the start now, still only once.
      await closed(id, hugo!, { pass: ["sourced"] });
      const again = await steps(id);
      expect(again.call?.arguments.templateId).toBe(qualify);
      expect(again.records).toEqual([
        `once more: Mira (${mira}), its run was closed without being done, saying "No source found."`,
      ]);

      await closed(id, mira!, { reason: "Still none.", ago: 5 });
      const asked = await steps(id);
      expect(asked.call).toBeUndefined();
      expect(JSON.stringify(asked)).toContain(
        "two runs on it were closed without being done, the last one saying"
      );
      expect(JSON.stringify(asked)).toContain("ask the person");
    });

    it("five of five closed with work open: none reads as done (trial run judge-1)", async () => {
      const { id, ids } = await leads("A", "B", "C", "D", "E");
      for (const lead of ids) await closed(id, lead, { reason: "Later." });
      const all = await steps(id);
      expect(all.next).toContain(
        "0 of 5 done, 5 closed without being done, 0 left."
      );
      expect(all.records).toHaveLength(5);
    });

    it("what it left open passes since: done. A check only the person makes never keeps it open", async () => {
      const { id, ids } = await leads("Tom", "Mira");
      await closed(id, ids[0]!, { reason: "Later.", pass: ["sourced"] });
      expect((await steps(id)).next).toContain("1 of 2 done.");
    });

    it("closed with checks open and no word from an AI: named, never offered by itself", async () => {
      const { id, ids } = await leads("Tom", "Mira");
      await closed(id, ids[0]!);
      expect((await steps(id)).records).toEqual([
        `Mira (${ids[1]})`,
        `not offered: Tom (${ids[0]}): its run was closed with 1 required check open`,
      ]);
    });

    it("waits for a yes the pod can see: said, and no try is spent", async () => {
      const { id, ids } = await leads("Tom", "Mira");
      const s = await closed(id, ids[0]!, { reason: "Waits for a yes." });
      const request = randomUUID();
      await q(
        `insert into proposals (id, session_id, status, proposal_type, target_type, target_id, created_by, data, created_at) values ($1, $2, 'pending', 'update', 'entity', $3, $4, '{"actsWithAccountOf":null}'::jsonb, now())`,
        [request, s, ids[0], OWNER]
      );
      expect((await steps(id)).records).toEqual([
        `Mira (${ids[1]})`,
        `not offered: Tom (${ids[0]}): its run waits for a yes to what it asked for`,
      ]);
      // Decided: the record is offered once more, its one try still there.
      await q(`update proposals set status = 'approved' where id = $1`, [
        request,
      ]);
      expect((await steps(id)).records?.[1]).toContain("once more: Tom");
    });

    it("a record in an end status is not offered again", async () => {
      const { id, ids } = await leads("Tom", "Mira");
      await closed(id, ids[0]!, { reason: "Dropped." });
      await q(`update entities set status = 'dropped' where id = $1`, [ids[0]]);
      const after = await steps(id);
      expect(after.records).toEqual([`Mira (${ids[1]})`]);
      expect(after.next).toContain("1 of 2 done.");
    });

    it("a key that may not read the session is told no reason, and no new start", async () => {
      const { id, ids } = await leads("Tom", "Mira");
      await closed(id, ids[0]!, { reason: "A private word." });
      const part = (permissions: string[]) => ({
        permissions,
        workspaceIds: null,
        projectIds: null,
        entityIds: null,
      });
      const told = await runWithGrant(
        {
          scopes: [
            part([
              "track.read",
              "project.read",
              "playbook.read",
              "entity.*.read",
            ]),
          ],
          clientId: null,
        } as KeyGrant,
        () => read(id)
      );
      expect(told.nextSteps?.records).toEqual([
        `Mira (${ids[1]})`,
        `not offered: Tom (${ids[0]}): its run was closed without being done`,
      ]);
      expect(JSON.stringify(told)).not.toContain("private word");
    });
  });

  it("the records it offers never read as all there are", async () => {
    const own = await project([
      { kind: "deal", title: "Shop refit" },
      { kind: "deal", title: "Shop sign", status: "won" },
      { kind: "deal", title: "Called off", status: "dropped" },
    ]);
    const { nextSteps } = await read(
      await goal({ projectId: own.id, criteria: [CHECKS[1]!] })
    );
    // The finished one is no start, and it is not kept quiet either.
    expect(nextSteps?.records).toEqual([
      `Shop refit (${own.ids[0]})`,
      "not offered: at least 1 already finished; if the check is about finished ones, read them",
    ]);
    expect(nextSteps?.next).toContain("not all there are");
    // One record to start on is still one session.
    expect(nextSteps?.next).not.toContain("One session for each record");
  });

  it("an open deal of the project is not the goal's start", async () => {
    const own = await project([{ kind: "deal", title: "Three bathrooms" }]);
    const id = await goal({ projectId: own.id, criteria: [CHECKS[1]!] });
    const { nextSteps } = await read(id);
    expect(nextSteps?.records).toEqual([`Three bathrooms (${own.ids[0]})`]);
    expect(JSON.stringify(nextSteps?.call)).not.toContain(own.ids[0]);
    expect(nextSteps?.next).toContain("leave out one that does not");
  });

  it("a large set is the person's to size: counted, not listed", async () => {
    const own = await project(
      Array.from({ length: 12 }, (_, i) => ({
        kind: "lead" as const,
        title: `Lead ${i}`,
      }))
    );
    const id = await goal({ projectId: own.id });
    const s = await session(id, {
      playbookId: qualify,
      status: "closed",
      subjectId: own.ids[0],
      keys: ["leads-match"],
    });
    const steps = await sessionGoalSteps(callerOf(OWNER), {
      id: s,
      trackId: id,
      ended: true,
    });
    expect(steps?.next).toContain("1 of 12 done.");
    expect(steps?.next).toContain("Do only as many as the person said");
    // Six named, five more: never all of them.
    expect(steps?.records).toHaveLength(7);
    expect(steps?.records?.[6]).toBe("5 more");
    expect(steps?.call?.arguments.subjectEntityId).toBe("<id of one lead>");
  });

  it("following a playbook on a record is told the next one in its start reply", async () => {
    const own = await project([
      { kind: "lead", title: "Tom" },
      { kind: "lead", title: "Mira" },
    ]);
    const id = await goal({ projectId: own.id });
    const s = await session(id, {
      playbookId: qualify,
      subjectId: own.ids[0],
      keys: ["leads-match"],
    });
    const [line] = await workLoopWithGoal(
      callerOf(OWNER),
      { id: s, trackId: id, playbookId: qualify },
      ["the loop"]
    );
    expect(line).toMatch(/^Do this session's own work first/);
    expect(line).toContain(own.ids[1]);
  });
});

describe("the template's playbook, whatever a person made of it", () => {
  const checks = [CHECKS[0]!];
  const templateFor = (names: string[]) =>
    playbook(`T ${randomUUID()}`, {
      scope: "project",
      metadata: { goal: { movedBy: { "leads-match": names } } },
    });
  const installedAs = (name: string) => ({
    marketSource: {
      packageSlug: "crm",
      packageVersion: "1",
      installedAt: "2026-12-01T00:00:00Z",
      baseline: { name },
    },
  });

  it("a renamed one is still the check's, shown by the person's name, before a namesake", async () => {
    const renamed = await playbook("Look at a lead", {
      metadata: installedAs("Check the fit"),
    });
    // The namesake sorts first by id: only the template's name can decide.
    const namesake = await playbook("Check the fit");
    await q(`update playbooks set id = $2 where id = $1`, [
      namesake,
      "00000000-0000-4000-8000-000000000001",
    ]);
    const { nextSteps } = await read(
      await goal({
        criteria: checks,
        template: await templateFor(["Check the fit"]),
      })
    );
    expect(nextSteps?.next).toContain('"Look at a lead"');
    expect(nextSteps?.call?.arguments.templateId).toBe(renamed);
  });

  it("one that is not here is a person's, and never a call", async () => {
    const { nextSteps } = await read(
      await goal({
        criteria: checks,
        template: await templateFor(["Write a page nobody has"]),
      })
    );
    expect(nextSteps?.call).toBeUndefined();
    expect(nextSteps?.later?.[0]).toContain(
      "a person does this: a playbook you may not start"
    );
  });

  it("one a catalog space brings names that space, until the space is here", async () => {
    const { officialCatalogUrl } =
      await import("@synap/jobs/workers/cp-catalog-sync.js");
    await q(
      `insert into cp_catalog_cache (id, source, kind, slug, name, tags) values ($1, $2, 'template', 'operations', 'Client work', $3)`,
      [
        randomUUID(),
        officialCatalogUrl(),
        // As the publish writes them: lower case, cut at 32 characters.
        [
          "work-template",
          "deliver a client engagement",
          "build a prospect list from our f",
        ],
      ]
    );
    const id = await goal({
      criteria: checks,
      template: await templateFor(["Deliver a client engagement"]),
    });
    const said = async () => (await read(id)).nextSteps?.later?.[0];
    expect(await said()).toContain(
      'comes with the space "Client work", which they can install'
    );
    const long = await goal({
      criteria: checks,
      template: await templateFor([
        "Build a prospect list from our foundation",
      ]),
    });
    expect((await read(long)).nextSteps?.later?.[0]).toContain(
      'comes with the space "Client work"'
    );
    await q(
      `insert into workspaces (id, name, owner_id, package_slug) values ($1, 'Not mine', $2, 'operations')`,
      [randomUUID(), VIEWER]
    );
    expect(await said()).toContain("a playbook you may not start");
    expect(await said()).not.toContain("Client work");
  });

  it("an archived one names its space to who belongs there", async () => {
    const id = await playbook("Shelved work");
    await q(`update playbooks set status = 'archived' where id = $1`, [id]);
    const { nextSteps } = await read(
      await goal({
        criteria: checks,
        template: await templateFor(["Shelved work"]),
      })
    );
    expect(nextSteps?.later?.[0]).toContain('archived in the space "Home"');
    expect(JSON.stringify(nextSteps)).not.toContain(id);
  });

  it("one that runs by itself waits for the person's yes", async () => {
    const id = await playbook("Write the caption");
    await q(`update playbooks set executor = 'generate' where id = $1`, [id]);
    const { nextSteps } = await read(
      await goal({
        criteria: checks,
        template: await templateFor(["Write the caption"]),
      })
    );
    expect(nextSteps?.next).toContain("It runs by itself.");
    expect(nextSteps?.next).toContain("runs by itself: after their yes");
    expect(nextSteps?.call?.arguments.launch).toBe(true);
  });
});
