/**
 * A CLIENT SAVED IN ONE SPACE, ONBOARDED IN ANOTHER. "Onboard a client" lives
 * in the space of the work; the company was saved while the sales space was
 * named, so it is kept there. A run is about it all the same, by a person's
 * Start and by the playbook's own activator, when everybody of the playbook's
 * space reads it where it is kept.
 *
 * Real: `playbooksRouter.run` and its spine, the activator's step
 * (`executePlaybookRun`, propose mode) and the proposal it files, on PGlite.
 * The approval is the run its executor makes (`governanceProposalId`, the
 * proposal's own arguments). Stubbed: the executor registry, governance
 * (allows), the skill preflight, the write floor, the middlewares, realtime.
 * Not covered: the matcher that fires the step
 * (`automation-trigger-matcher.shared-role-attach.pglite.test.ts`, @synap/jobs).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** What the playbook's owner was told. */
    told: [] as Array<{
      userId: string;
      data: { title: string; body: string };
    }>,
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
vi.mock("../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: await h.init(),
  getDb: async () => h.init(),
}));
vi.mock("../services/playbooks/executors/registry.js", () => ({
  resolveExecutor: (ref: string) => ({
    ref,
    run: async () => ({ status: "running" }),
  }),
}));
vi.mock("../utils/trigger-auto-respond.js", () => ({
  triggerAutoRespond: async () => true,
}));
vi.mock("../services/focus-sessions/notify-needs-you.js", () => ({
  notifySessionNeedsYou: async () => undefined,
}));
vi.mock("../services/focus-sessions/session-recall.js", () => ({
  enqueueSessionRecall: async () => undefined,
}));
vi.mock("../utils/domain-event-bridge.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, emitHubRealtimeEvent: () => undefined };
});
vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../utils/workspace-write-access.js", () => ({
  assertWorkspaceWrite: async () => undefined,
}));
vi.mock("../services/playbooks/playbook-skill-preflight.js", () => ({
  findUnenabledPlaybookSkills: async () => [],
}));
vi.mock("../utils/permission-check.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    checkPermissionOrPropose: async () => ({ granted: true }),
  };
});

vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: async () => undefined,
  getBoss: () => ({ send: async () => null }),
}));

import { registerNotificationCreator } from "@synap/jobs/utils/notification-creator.js";
import { registerPlaybookReadinessGate } from "@synap/jobs/workers/capability-dispatch.js";
import { executePlaybookRun } from "@synap/jobs/workers/steps/playbook-run.js";
import {
  linksUniqueEdgeDdl,
  pgliteAllTablesDdl,
} from "../__tests__/pglite-ddl.js";
import type { Context } from "../types/context.js";
import { entitiesRouter } from "./entities.js";
import { playbooksRouter } from "./playbooks.js";

const ME = randomUUID();
const COLLEAGUE = randomUUID();
const STRANGER = randomUUID();
/** The playbook's space, the one the company is kept in, one of nobody here. */
const WORK = randomUUID();
const SALES = randomUUID();
const THEIRS = randomUUID();
const [COMPANY, DEAL, CLIENT] = [randomUUID(), randomUUID(), randomUUID()];
const ONBOARD = randomUUID();
const REVIEW = randomUUID();
const AUTOMATION = randomUUID();

const q = async <T = Record<string, any>>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;

/** A thing kept in `space`, wearing the client role (pod-wide) or not. */
async function thing(
  space: string | null,
  opts: {
    kind?: string;
    client?: boolean;
    roleIn?: string;
    owner?: string;
  } = {}
): Promise<string> {
  const id = randomUUID();
  const kind = opts.kind ?? "company";
  const owner = opts.owner ?? ME;
  await q(
    `insert into entities (id, user_id, workspace_id, type, profile_id, title, properties) values ($1,$2,$3,$4,$5,'Dupin','{}'::jsonb)`,
    [id, owner, space, kind, kind === "deal" ? DEAL : COMPANY]
  );
  if (opts.client !== false)
    await q(
      `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, properties, created_at, updated_at) values ($1,$2,$3,$4,$5,'{}'::jsonb,now(),now())`,
      [randomUUID(), id, CLIENT, owner, opts.roleIn ?? null]
    );
  return id;
}
const join = (space: string, user: string, role = "editor") =>
  q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
    [randomUUID(), space, user, role]
  );

const start = (subjectId: string, playbookId = ONBOARD, more: object = {}) =>
  playbooksRouter
    .createCaller({
      authenticated: true,
      userId: ME,
      workspaceId: WORK,
      ...more,
    } as unknown as Context)
    .run({ playbookId, subjectId });
/** The activator: the client role was attached, ask before starting. */
const activator = (subjectId: string) =>
  executePlaybookRun(
    {
      playbookId: ONBOARD,
      playbookName: "Onboard a client",
      mode: "propose",
      worker: { key: "created", size: "per_thing" } as never,
    },
    {
      trigger: { payload: {}, subject: subjectId },
      steps: {},
      automation: { id: AUTOMATION, state: {} },
    } as never,
    WORK,
    ME,
    {
      automationRunId: randomUUID(),
      automationId: AUTOMATION,
      chainDepth: 1,
    } as never
  );
const filed = async () =>
  (
    await q(
      `select id, data->'data' as inner from proposals where status = 'pending'`
    )
  ).map((r) => ({ id: r.id as string, subjectId: r.inner.subjectId }));
const sessions = () =>
  q(`select workspace_id, subject_entity_id from focus_sessions`);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(linksUniqueEdgeDdl());
  registerNotificationCreator((async (n: (typeof h.told)[number]) => {
    h.told.push(n);
    return randomUUID();
  }) as never);
  registerPlaybookReadinessGate((async () => ({ ready: true })) as never);
  await q(
    `insert into users (id, email, name, user_type) values ($1,'a@x.test','Me','human'), ($2,'b@x.test','Colleague','human'), ($3,'c@x.test','Stranger','human')`,
    [ME, COLLEAGUE, STRANGER]
  );
  for (const u of [ME, COLLEAGUE, STRANGER])
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1,$2,'member')`,
      [randomUUID(), u]
    );
  await q(
    `insert into profiles (id, slug, display_name, scope, profile_kind, entity_scope, is_active, applicable_kinds) values
      ($1,'company','Company','system','kind','pod',true,null),
      ($2,'deal','Deal','system','kind','workspace',true,null),
      ($3,'client','Client','shared','role','pod',true,array['company'])`,
    [COMPANY, DEAL, CLIENT]
  );
  await q(
    `insert into agents (id, name, agent_slug, active, owner_type) values ($1,'Meta','meta',true,'system')`,
    [randomUUID()]
  );
}, 180_000);

beforeEach(async () => {
  h.told.length = 0;
  for (const t of [
    "focus_sessions",
    "playbook_runs",
    "playbooks",
    "channels",
    "messages",
    "links",
    "proposals",
    "entity_facets",
    "entities",
    "space_access",
    "workspace_members",
    "workspaces",
  ])
    await q(`delete from ${t}`);
  for (const [id, name, owner] of [
    [WORK, "Client work", ME],
    [SALES, "Clients", ME],
    [THEIRS, "Theirs", STRANGER],
  ] as const) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,$2,$3,'{"workspaceVisibility":"private"}'::jsonb)`,
      [id, name, owner]
    );
    await join(id, owner, "owner");
  }
  for (const space of [WORK, SALES])
    await q(
      `insert into space_access (object_type, object_id, workspace_id) values ('profile',$1,$2)`,
      [CLIENT, space]
    );
  for (const [id, name, subject] of [
    [ONBOARD, "Onboard a client", { profileSlug: "client" }],
    [REVIEW, "Review", null],
  ] as const)
    await q(
      `insert into playbooks (id, workspace_id, created_by, name, goal_template, executor, status, subject_profile, metadata, params, input_strategy, channel_spec, expected_outputs, stages, criteria, requires, version)
       values ($1,$2,$3,$4,'Work on it','is-agent','active',$5::jsonb,'{}'::jsonb,'[]'::jsonb,'{"kind":"none"}'::jsonb,'{}'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,1)`,
      [id, WORK, ME, name, subject ? JSON.stringify(subject) : null]
    );
});

/** Where the client may be kept, and what makes it readable to all of WORK. */
const RUNS: Array<[string, () => Promise<string>]> = [
  ["in no space", () => thing(null)],
  ["in the playbook's space", () => thing(WORK)],
  ["in another space, all of ours in it", () => thing(SALES)],
  [
    "in another space, a colleague of ours in both",
    async () => {
      await join(WORK, COLLEAGUE);
      await join(SALES, COLLEAGUE);
      return thing(SALES);
    },
  ],
  [
    "in another space the whole pod reads",
    async () => {
      await join(WORK, COLLEAGUE);
      await q(
        `update workspaces set settings = '{"workspaceVisibility":"pod_visible"}'::jsonb where id = $1`,
        [SALES]
      );
      return thing(SALES);
    },
  ],
  [
    "in another space, its role given in the playbook's space",
    async () => {
      await join(WORK, COLLEAGUE);
      return thing(SALES, { roleIn: WORK });
    },
  ],
];

describe("onboard a client, wherever the client is kept", () => {
  it.each(RUNS)("a person starts it: %s", async (_where, make) => {
    const client = await make();
    const run = await start(client);
    expect(run.status).toBe("running");
    // The run is the playbook's space's, about that client.
    expect(await sessions()).toEqual([
      { workspace_id: WORK, subject_entity_id: client },
    ]);
  });

  it.each(RUNS)(
    "the activator asks, and the yes starts it: %s",
    async (_where, make) => {
      const client = await make();
      expect(await activator(client)).toMatchObject({ status: "proposed" });
      const [request, ...others] = await filed();
      expect(others).toEqual([]);
      expect(request!.subjectId).toBe(client);
      const run = await start(request!.subjectId, ONBOARD, {
        governanceProposalId: request!.id,
      });
      expect(run.status).toBe("running");
      expect(await sessions()).toEqual([
        { workspace_id: WORK, subject_entity_id: client },
      ]);
    }
  );
});

/** The start form's list, before anything is typed. */
const listed = async (profileSlug: string, forRunHere = true) =>
  (
    await entitiesRouter
      .createCaller({ userId: ME, authenticated: true } as never)
      .list({
        profileSlug,
        workspaceId: WORK,
        includePodWide: true,
        limit: 20,
        ...(forRunHere ? { forRunHere } : {}),
      })
  ).items.map((r) => r.id);

describe("the start form's list offers exactly what a run here can use", () => {
  it.each(RUNS)("a client kept %s", async (_where, make) => {
    const client = await make();
    expect(await listed("client")).toEqual([client]);
  });

  it("not one some of ours cannot read, nor another space's own kind, nor without being asked", async () => {
    const client = await thing(SALES);
    await thing(SALES, { kind: "deal", client: false });
    expect(await listed("deal")).toEqual([]);
    expect(await listed("client", false)).toEqual([]);
    expect(await listed("client")).toEqual([client]);
    await join(WORK, COLLEAGUE);
    expect(await listed("client")).toEqual([]);
  });
});

describe("what stays refused, and nothing starts", () => {
  it("kept in a space a colleague of ours is not in: both say why, and no request without the client is filed", async () => {
    await join(WORK, COLLEAGUE);
    const client = await thing(SALES);
    const why =
      /"Dupin" is kept in a space that not everybody in this space can read/;
    await expect(start(client)).rejects.toThrow(why);
    expect(await activator(client)).toMatchObject({
      status: "skipped",
      reason: "subject_not_usable",
    });
    expect(h.told).toMatchObject([
      {
        userId: ME,
        data: {
          title: '"Onboard a client" was not started',
          body: expect.stringMatching(why),
        },
      },
    ]);
    expect(await filed()).toEqual([]);
    expect(await sessions()).toEqual([]);
  });

  it("one the person cannot read is not named", async () => {
    const client = await thing(THEIRS, { owner: STRANGER });
    await expect(start(client)).rejects.toThrow(/can’t be used in this space/);
    await expect(start(client)).rejects.not.toThrow(/Dupin/);
    expect(await activator(client)).toMatchObject({ status: "skipped" });
    expect(h.told).toHaveLength(1);
    expect(JSON.stringify(h.told)).not.toContain("Dupin");
    expect(await filed()).toEqual([]);
    expect(await sessions()).toEqual([]);
  });

  it("a thing of the other space's own kind", async () => {
    const deal = await thing(SALES, { kind: "deal", client: false });
    await expect(start(deal, REVIEW)).rejects.toThrow(
      /can’t be used in this space/
    );
    expect(await sessions()).toEqual([]);
  });

  it("a company that is no client", async () => {
    const company = await thing(SALES, { client: false });
    await expect(start(company)).rejects.toThrow(/runs on a client/);
    expect(await sessions()).toEqual([]);
  });
});
