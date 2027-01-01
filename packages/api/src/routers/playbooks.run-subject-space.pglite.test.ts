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
import { readFileSync } from "node:fs";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** What was put on a queue. */
    sent: [] as Array<{ queue: string; data: unknown }>,
    /** Spaces nobody here may write (the write floor is stubbed). */
    readOnly: new Set<string>(),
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
        // The event log appends through the raw client.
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
  assertWorkspaceWrite: async (
    _db: unknown,
    _user: string,
    row: { workspaceId: string | null }
  ) => {
    const { TRPCError } = await import("@trpc/server");
    if (row.workspaceId && h.readOnly.has(row.workspaceId))
      throw new TRPCError({ code: "FORBIDDEN", message: "read only" });
  },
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
  getBoss: () => ({
    send: async (queue: string, data: unknown) => {
      h.sent.push({ queue, data });
      // The job's id: null means pg-boss wrote none, which fails the run.
      return randomUUID();
    },
  }),
}));

import {
  and,
  db,
  entities,
  eq,
  runWithGrant,
  type KeyGrant,
} from "@synap/database";
import { MAX_AUTOMATION_CHAIN_DEPTH } from "@synap-core/types/automations";
import { registerPlaybookReadinessGate } from "@synap/jobs/workers/capability-dispatch.js";
import { registerReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import { handleAutomationExecute } from "@synap/jobs/workers/automation-executor.js";
import { registerSessionCloser } from "@synap/jobs/utils/session-close.js";
import { handleAutomationTriggerMatch } from "@synap/jobs/workers/automation-trigger-matcher.js";
import { handleReactions } from "@synap/jobs/workers/reactions.js";
import { executePlaybookRun } from "@synap/jobs/workers/steps/playbook-run.js";
import {
  linksUniqueEdgeDdl,
  pgliteAllTablesDdl,
} from "../__tests__/pglite-ddl.js";
import { entityReadVisibleWhere } from "../access/entity-read-floor.js";
import { REACTION_AREA_NOTICES } from "../services/reactions/areas/index.js";
import {
  notifyReactionEffect,
  registerReactionNotice,
} from "../services/reactions/notify-effect.js";
import { shareWithSpace } from "../services/move-to-space.js";
import type { Context } from "../types/context.js";
import { entitiesRouter } from "./entities.js";
import { automationsRouter } from "./automations.js";
import { entityWriteVisibleWhere } from "./entities/helpers.js";
import { playbooksRouter } from "./playbooks.js";

const ME = randomUUID();
const COLLEAGUE = randomUUID();
const STRANGER = randomUUID();
/** The playbook's space, the one the company is kept in, one of nobody here. */
const WORK = randomUUID();
const SALES = randomUUID();
const THEIRS = randomUUID();
const [COMPANY, DEAL, CLIENT] = [randomUUID(), randomUUID(), randomUUID()];
const AUDIENCE = randomUUID();
/** A kind of company that belongs to one space only. */
const BRANCH = randomUUID();
const PROSPECT = randomUUID();
const KIND_IDS: Record<string, string> = {
  company: COMPANY,
  deal: DEAL,
  audience: AUDIENCE,
  branch: BRANCH,
};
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
    /** Pod-wide, filed for this space. */
    home?: string;
  } = {}
): Promise<string> {
  const id = randomUUID();
  const kind = opts.kind ?? "company";
  const owner = opts.owner ?? ME;
  await q(
    `insert into entities (id, user_id, workspace_id, home_workspace_id, type, profile_id, title, properties) values ($1,$2,$3,$4,$5,$6,'Dupin','{}'::jsonb)`,
    [id, owner, space, opts.home ?? null, kind, KIND_IDS[kind]!]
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

const start = (
  subjectId: string,
  playbookId = ONBOARD,
  more: object = {},
  input: { workspaceId?: string } = {}
) =>
  playbooksRouter
    .createCaller({
      authenticated: true,
      userId: ME,
      workspaceId: WORK,
      ...more,
    } as unknown as Context)
    .run({ playbookId, subjectId, ...input });
/** The activator: the client role was attached, ask before starting. */
const activator = (subjectId: string, readScope?: "pod") =>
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
      automation: { id: AUTOMATION, state: {}, readScope },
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

/** Every fact a right to a record is read from, as stored. */
const RIGHTS = [
  "entities",
  "entity_facets",
  "relations",
  "workspaces",
  "workspace_members",
  "space_access",
  "pod_members",
  "project_members",
];
/** Who reads the record, who passes its write floor, and the facts behind. */
async function rightsOn(id: string) {
  const passes = async (floor: typeof entityReadVisibleWhere) => {
    const names: string[] = [];
    for (const [name, user] of [
      ["me", ME],
      ["colleague", COLLEAGUE],
      ["stranger", STRANGER],
    ] as const) {
      const rows = await db
        .select({ id: entities.id })
        .from(entities)
        .where(and(eq(entities.id, id), floor(user)));
      if (rows.length > 0) names.push(name);
    }
    return names;
  };
  const facts: Record<string, unknown> = {};
  for (const t of RIGHTS)
    facts[t] = await q(`select * from ${t} t order by t::text`);
  return {
    reads: await passes(entityReadVisibleWhere),
    writes: await passes(entityWriteVisibleWhere),
    facts,
  };
}

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(linksUniqueEdgeDdl());
  // A fire claims its event once: the baseline's own index.
  await h.client!.exec(
    readFileSync(
      new URL(
        "../../../database/migrations/0000_baseline_schema.sql",
        import.meta.url
      ),
      "utf8"
    ).match(
      /CREATE UNIQUE INDEX IF NOT EXISTS "automation_claims_workspace_namespace_key_uniq"[^;]*;/
    )![0]
  );
  registerPlaybookReadinessGate((async () => ({ ready: true })) as never);
  registerReactionEffect(notifyReactionEffect);
  // As at boot (apps/api): the rule sends nothing whose words are not listed.
  for (const n of REACTION_AREA_NOTICES)
    registerReactionNotice(n.type, n.build);
  // The automation run's own session: its end is not this suite's subject.
  registerSessionCloser((async () => undefined) as never);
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
      ($3,'client','Client','shared','role','pod',true,array['company']),
      ($4,'audience','Audience','shared','kind','pod',true,null)`,
    [COMPANY, DEAL, CLIENT, AUDIENCE]
  );
  await q(
    `insert into profiles (id, slug, display_name, scope, profile_kind, entity_scope, is_active, parent_profile_id) values ($1,'branch','Branch','system','kind','workspace',true,$2)`,
    [BRANCH, COMPANY]
  );
  await q(
    `insert into agents (id, name, agent_slug, active, owner_type) values ($1,'Meta','meta',true,'system')`,
    [randomUUID()]
  );
}, 180_000);

beforeEach(async () => {
  h.readOnly.clear();
  for (const t of [
    "focus_sessions",
    "playbook_runs",
    "playbooks",
    "channels",
    "messages",
    "links",
    "automation_step_runs",
    "automation_runs",
    "automations",
    "proposals",
    "relations",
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
    [
      PROSPECT,
      "Build a prospect list from our foundation",
      { profileSlug: "audience" },
    ],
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

describe("a run that reads the whole pod, about a client kept in another space", () => {
  it("is about it only when the pod's members read it too", async () => {
    // Everybody of the playbook's space reads it; two other pod members do not.
    const client = await thing(SALES);
    expect(await activator(client, "pod")).toMatchObject({ status: "skipped" });
    expect(await filed()).toEqual([]);
    // CONTROL: a run of the space alone is about it.
    expect(await activator(client)).toMatchObject({ status: "proposed" });
    await q(`delete from proposals`);

    await q(
      `update workspaces set settings = '{"workspaceVisibility":"pod_visible"}'::jsonb where id = $1`,
      [SALES]
    );
    expect(await activator(client, "pod")).toMatchObject({
      status: "proposed",
    });
    expect((await filed()).map((r) => r.subjectId)).toEqual([client]);
  });
});

/** The start form's list, before anything is typed. */
const listed = async (profileSlug: string, forRunHere = true, userId = ME) =>
  (
    await entitiesRouter
      .createCaller({ userId, authenticated: true } as never)
      .list({
        profileSlug,
        workspaceId: WORK,
        // As the form asks: the sub-kinds too.
        includeDescendants: true,
        includePodWide: true,
        limit: 20,
        ...(forRunHere ? { forRunHere } : {}),
      })
  ).items.map((r) => r.id);

describe("the start form's list offers the clients a run here can use", () => {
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

describe("the list and the start decide by one rule", () => {
  it("a sub-kind of one space is neither listed nor started from another", async () => {
    const branch = await thing(SALES, { kind: "branch", client: false });
    const company = await thing(SALES, { client: false });
    expect(await listed("company")).toEqual([company]);
    await expect(start(branch, REVIEW)).rejects.toThrow("can’t be used");
    await start(company, REVIEW);
    // Kept here, the sub-kind is this space's own: both take it.
    const ours = await thing(WORK, { kind: "branch", client: false });
    expect((await listed("company")).sort()).toEqual([company, ours].sort());
  });

  it("one that wears a role of ours is both listed and started, whatever its kind", async () => {
    const deal = await thing(SALES, { kind: "deal" });
    expect(await listed("deal")).toEqual([deal]);
    await start(deal, REVIEW);
    expect((await sessions()).map((s) => s.subject_entity_id)).toEqual([deal]);
  });
});

describe("the start form's list, asked by someone who is not in the space", () => {
  it("is the same whoever is in the space", async () => {
    await thing(THEIRS, { owner: STRANGER, client: false });
    expect(await listed("company", true, STRANGER)).toEqual([]);
    // Now everybody of the space reads the one it is kept in.
    await join(THEIRS, ME);
    expect(await listed("company", true, STRANGER)).toEqual([]);
  });
});

describe("a run changes nobody's right to its client", () => {
  const as = (userId: string) => ({ userId });

  it("kept in an open space: a member of the playbook's space who is not in it starts the run", async () => {
    await join(WORK, COLLEAGUE);
    await q(
      `update workspaces set settings = '{"workspaceVisibility":"pod_visible"}'::jsonb where id = $1`,
      [SALES]
    );
    const client = await thing(SALES);
    const before = await rightsOn(client);
    expect(before.reads).toEqual(["me", "colleague", "stranger"]);

    const run = await start(client, ONBOARD, as(COLLEAGUE));
    expect(run.status).toBe("running");
    expect(await sessions()).toEqual([
      { workspace_id: WORK, subject_entity_id: client },
    ]);
    expect(await rightsOn(client)).toEqual(before);
  });

  // How a company named with its space is kept today.
  it("kept in a private space, wearing the role: only who is in that space reads it, and no run opens it", async () => {
    await join(WORK, COLLEAGUE);
    const client = await thing(SALES);
    const before = await rightsOn(client);
    expect(before.reads).toEqual(["me"]);

    // The colleague cannot read it: refused, and not named.
    const theirs = start(client, ONBOARD, as(COLLEAGUE));
    await expect(theirs).rejects.toThrow(/can’t be used in this space/);
    await expect(theirs).rejects.not.toThrow(/Dupin/);
    // Its reader is told why.
    await expect(start(client)).rejects.toThrow(/not everybody in this space/);
    expect(await sessions()).toEqual([]);
    expect(await rightsOn(client)).toEqual(before);
  });

  // How a company saved FROM a private space is stored today: pod-wide, filed
  // for that space, and read where its shared role is granted.
  it("filed for a private space, wearing the role: who reads it by role starts the run, nobody else gains it", async () => {
    await join(WORK, COLLEAGUE);
    const client = await thing(null, { home: SALES });
    const before = await rightsOn(client);
    expect(before.reads).toEqual(["me", "colleague"]);
    expect(before.writes).toEqual(["me"]);

    const run = await start(client, ONBOARD, as(COLLEAGUE));
    expect(run.status).toBe("running");
    expect(await rightsOn(client)).toEqual(before);

    // Without the role in the playbook's space, the colleague does not read it.
    await q(`delete from space_access where workspace_id = $1`, [WORK]);
    const other = await thing(null, { home: SALES });
    expect((await rightsOn(other)).reads).toEqual(["me"]);
    await expect(start(other, ONBOARD, as(COLLEAGUE))).rejects.toThrow(
      /can’t be used in this space/
    );
  });
});

// The playbook is in one space, the audience it is started about in another.
describe("a prospect list for an audience kept with the foundation", () => {
  const audience = () => thing(SALES, { kind: "audience", client: false });

  it("starts in the playbook's space, about that audience", async () => {
    const id = await audience();
    expect((await start(id, PROSPECT)).status).toBe("running");
    expect(await sessions()).toEqual([
      { workspace_id: WORK, subject_entity_id: id },
    ]);
  });

  it("is refused when somebody in the playbook's space cannot read it", async () => {
    await join(WORK, COLLEAGUE);
    await expect(start(await audience(), PROSPECT)).rejects.toThrow(
      /not everybody in this space can read/
    );
    expect(await sessions()).toEqual([]);
  });
});

describe("a refusal names the space, and a next step that works", () => {
  const deal = () => thing(SALES, { kind: "deal", client: false });
  const share = () =>
    shareWithSpace({
      userId: ME,
      objectType: "playbook",
      objectId: REVIEW,
      workspaceId: SALES,
    });
  const startThere = (id: string) =>
    start(id, REVIEW, { workspaceId: SALES }, { workspaceId: SALES });

  it("share the playbook, start it there: said, and it does start", async () => {
    const id = await deal();
    await expect(start(id, REVIEW)).rejects.toThrow(
      `"Dupin" is kept in the space "Clients", so it can’t be used in this space. Share the playbook with "Clients", then start it there.`
    );
    // Not without the share: that is why the refusal names it.
    await expect(startThere(id)).rejects.toThrow(/lives in space/);
    expect(await share()).toMatchObject({ status: "shared" });
    expect((await startThere(id)).status).toBe("running");
    expect(await sessions()).toEqual([
      { workspace_id: SALES, subject_entity_id: id },
    ]);
  });

  it("a playbook of no space: started there at once", async () => {
    await q(`update playbooks set workspace_id = null where id = $1`, [REVIEW]);
    const id = await deal();
    await expect(start(id, REVIEW, {}, { workspaceId: WORK })).rejects.toThrow(
      /Start it in "Clients" instead/
    );
    expect((await startThere(id)).status).toBe("running");
  });

  it("who cannot write there is not told to: neither the share nor the start would work", async () => {
    const id = await deal();
    h.readOnly.add(SALES);
    await expect(start(id, REVIEW)).rejects.toThrow(
      /Somebody who can edit in both spaces/
    );
    await expect(share()).rejects.toThrow();
  });

  it("a space the key may not see is not named, though its person may", async () => {
    const id = await deal();
    // The key works in our space and was given this one record beside it.
    const scope = (over: object) => ({
      permissions: ["entity.read", "playbook.read", "playbook.run"],
      workspaceIds: null,
      projectIds: null,
      entityIds: null,
      ...over,
    });
    const key = {
      scopes: [scope({ workspaceIds: [WORK] }), scope({ entityIds: [id] })],
      clientId: null,
    } as unknown as KeyGrant;
    await runWithGrant(key, async () => {
      const read = await db
        .select({ id: entities.id })
        .from(entities)
        .where(and(eq(entities.id, id), entityReadVisibleWhere(ME)));
      expect(read).toHaveLength(1);
      await expect(start(id, REVIEW)).rejects.toThrow(
        "it is kept in another one, or it no longer exists"
      );
    });
    // The person, without that key, is told.
    await expect(start(id, REVIEW)).rejects.toThrow(/"Clients"/);
  });

  it("an archived space takes no start: the reason, and no step", async () => {
    const id = await deal();
    await q(`update workspaces set archived_at = now() where id = $1`, [SALES]);
    const said = await start(id, REVIEW).catch((e: Error) => e.message);
    expect(said).toBe(
      `"Dupin" is kept in the space "Clients", so it can’t be used in this space.`
    );
  });

  it("a space the person may not read is not named", async () => {
    // Read by a role given in a space of ours, kept in one that is not.
    const id = await thing(THEIRS, {
      kind: "deal",
      owner: STRANGER,
      roleIn: SALES,
    });
    expect((await rightsOn(id)).reads).toContain("me");
    const refused = start(id, REVIEW);
    await expect(refused).rejects.toThrow(/can’t be used in this space/);
    await expect(refused).rejects.not.toThrow(/Theirs/);
  });
});

describe("what stays refused, and nothing starts", () => {
  it("kept in a space a colleague of ours is not in: both say why, and no request without the client is filed", async () => {
    await join(WORK, COLLEAGUE);
    const client = await thing(SALES);
    const why =
      /"Dupin" is kept in a space that not everybody in this space can read/;
    await expect(start(client)).rejects.toThrow(why);
    // Kept on the run, which our colleague reads: the reason, never the name.
    const step = await activator(client);
    expect(step).toMatchObject({
      status: "skipped",
      reason: "subject_not_usable",
      message: expect.stringMatching(/not everybody in this space can read/),
    });
    expect(JSON.stringify(step)).not.toContain("Dupin");
    expect(await filed()).toEqual([]);
    expect(await sessions()).toEqual([]);
  });

  it("the run's history, read by a colleague who cannot read the client, says why and names nobody", async () => {
    await join(WORK, COLLEAGUE);
    const client = await thing(SALES);
    expect((await rightsOn(client)).reads).not.toContain("colleague");
    const output = JSON.stringify(await activator(client));
    // Stored as the executor stores a step: its answer, and as the run's last.
    const runId = randomUUID();
    await q(
      `insert into automations (id, workspace_id, created_by, name, status) values ($1,$2,$3,'Onboard a client','active')`,
      [AUTOMATION, WORK, ME]
    );
    await q(
      `insert into automation_runs (id, automation_id, workspace_id, status, started_at, error_message, output_summary) values ($1,$2,$3,'skipped',now(),'subject_not_usable',jsonb_build_object('lastStepOutput',$4::jsonb))`,
      [runId, AUTOMATION, WORK, output]
    );
    await q(
      `insert into automation_step_runs (id, run_id, node_id, status, output) values ($1,$2,'run','completed',$3::jsonb)`,
      [randomUUID(), runId, output]
    );
    const history = automationsRouter.createCaller({
      authenticated: true,
      userId: COLLEAGUE,
      workspaceId: WORK,
    } as unknown as Context);
    const one = JSON.stringify(await history.getRun({ runId }));
    const all = JSON.stringify(
      await history.listRuns({ automationId: AUTOMATION })
    );
    // The opened run says why; a list gives no content, only the reason's code.
    expect(one).toMatch(/not everybody in this space can read/);
    expect(all).toContain('"errorMessage":"subject_not_usable"');
    for (const read of [one, all]) expect(read).not.toContain("Dupin");
  });

  it("one the person cannot read is not named", async () => {
    const client = await thing(THEIRS, { owner: STRANGER });
    await expect(start(client)).rejects.toThrow(/can’t be used in this space/);
    await expect(start(client)).rejects.not.toThrow(/Dupin/);
    const step = await activator(client);
    expect(step).toMatchObject({
      status: "skipped",
      message: expect.stringMatching(/cannot be used in this space/),
    });
    expect(JSON.stringify(step)).not.toContain("Dupin");
    expect(await filed()).toEqual([]);
    expect(await sessions()).toEqual([]);
  });

  it("one its owner reads by no right, though it wears a role here: the space's owner holds no member row", async () => {
    await q(
      `delete from workspace_members where workspace_id = $1 and user_id = $2`,
      [WORK, ME]
    );
    const client = await thing(THEIRS, { owner: STRANGER, roleIn: WORK });
    expect((await rightsOn(client)).reads).not.toContain("me");
    const step = await activator(client);
    expect(step).toMatchObject({
      status: "skipped",
      reason: "subject_not_usable",
    });
    expect(JSON.stringify(step)).not.toContain("Dupin");
    expect(await filed()).toEqual([]);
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

describe("a run that cannot start for its record tells its owner", () => {
  type Job = { data: Record<string, any> };
  const flowOf = (subjectId?: string) => ({
    nodes: [
      { id: "t", type: "trigger", data: {} },
      {
        id: "run",
        type: "playbook_run",
        data: {
          playbookId: ONBOARD,
          playbookName: "Onboard a client",
          mode: "propose",
          worker: { key: "created", size: "per_thing" },
          ...(subjectId ? { paramsMapping: { subjectId } } : {}),
        },
      },
    ],
    edges: [{ id: "e", source: "t", target: "run" }],
  });
  const automation = (id: string, flow: object, eventPattern = "none") =>
    q(
      `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status, success_count, failure_count, run_count, version)
       values ($1,$2,$3,'Onboard a client','event',$4::jsonb,$5::jsonb,'active',0,0,0,1)`,
      [id, WORK, ME, JSON.stringify({ eventPattern }), JSON.stringify(flow)]
    );
  /** One run of an automation, by the real executor. */
  async function run(automationId: string, subjectId: string, chainDepth = 1) {
    const runId = randomUUID();
    await q(
      `insert into automation_runs (id, automation_id, workspace_id, subject_entity_id, triggered_by, trigger_payload, status, ai_dispatch_count, started_at)
       values ($1,$2,$3,$4,'system',$5::jsonb,'running',0,now())`,
      [runId, automationId, WORK, subjectId, JSON.stringify({ subjectId })]
    );
    await handleAutomationExecute({
      data: {
        runId,
        automationId,
        workspaceId: WORK,
        triggerPayload: { subjectId },
        automationContext: {
          automationRunId: runId,
          automationId,
          chainDepth,
          rootRunId: runId,
          chainAutomationIds: [automationId],
        },
      },
    } as never);
    return runId;
  }
  /** The facts owed since, each once. */
  const seen = new Set<string>();
  const newFacts = async () => {
    const rows = await q(
      `select id, type, cause, payload from event_outbox where type = 'automation_run.subject_refused.completed'`
    );
    const fresh = rows.filter((f) => !seen.has(f.id));
    fresh.forEach((f) => seen.add(f.id));
    return fresh;
  };
  /** Deliver facts to the matcher and run what it starts, until nothing is left. */
  async function settle(atMost: number) {
    let started = 0;
    for (;;) {
      const facts = await newFacts();
      if (facts.length === 0 || started >= atMost) return started;
      for (const f of facts) {
        await handleReactions({ eventId: f.id } as never);
        h.sent.length = 0;
        // As `automation-trigger-match-reactor` builds it from the owed row.
        await handleAutomationTriggerMatch({
          data: {
            eventType: f.type,
            subjectId: f.payload.subjectId,
            userId: ME,
            workspaceId: WORK,
            data: f.payload.data,
            eventId: f.id,
            durable: true,
            sessionId: null,
            producerAgentUserId: null,
            ...(f.cause ? { cause: f.cause } : {}),
          },
        } as never);
        for (const job of h.sent.splice(0)) {
          if (!(job as Job).data.runId) continue;
          started++;
          await handleAutomationExecute({ data: job.data } as never);
        }
      }
    }
  }
  const REFUSED = "automation_run.subject_refused.completed";
  beforeEach(async () => {
    for (const t of [
      "automation_claims",
      "automation_runs",
      "automations",
      "notifications",
    ])
      await q(`delete from ${t}`);
    await newFacts();
  });

  /** The activator as the pod runs it: the executor, the fact it owes, the rule. */
  async function fire(subjectId: string) {
    await automation(AUTOMATION, flowOf());
    const runId = await run(AUTOMATION, subjectId);
    const facts = await newFacts();
    // Twice: a delivery repeated tells nobody twice.
    for (const f of [...facts, ...facts])
      await handleReactions({ eventId: f.id } as never);
    const [row] = await q(
      `select status, error_message from automation_runs where id = $1`,
      [runId]
    );
    return { run: row, facts: facts.length };
  }
  const told = () =>
    q(`select user_id, title, body, source_id from notifications`);

  it("one its owner reads: told once, with its name and why", async () => {
    await join(WORK, COLLEAGUE);
    const { run, facts } = await fire(await thing(SALES));
    expect(run).toEqual({
      status: "skipped",
      error_message: "subject_not_usable",
    });
    expect(facts).toBe(1);
    expect(await told()).toEqual([
      {
        user_id: ME,
        title: '"Onboard a client" was not started for "Dupin"',
        body: expect.stringMatching(/not everybody in this space can read/),
        source_id: AUTOMATION,
      },
    ]);
  });

  it("one its owner cannot read: told, and it is not named", async () => {
    const { facts } = await fire(await thing(THEIRS, { owner: STRANGER }));
    expect(facts).toBe(1);
    expect(await told()).toMatchObject([
      { user_id: ME, title: '"Onboard a client" was not started' },
    ]);
    expect(JSON.stringify(await told())).not.toContain("Dupin");
  });

  it("one the run can use: nothing is said", async () => {
    const { run, facts } = await fire(await thing(WORK));
    expect(run!.status).not.toBe("skipped");
    expect(facts).toBe(0);
    expect(await told()).toEqual([]);
  });

  it("one the step picked itself is not taken for the run's own", async () => {
    const picked = await thing(THEIRS, { owner: STRANGER });
    const own = await thing(SALES);
    await q(`update entities set title = 'Moreau' where id = $1`, [own]);
    await automation(AUTOMATION, flowOf(picked));
    await run(AUTOMATION, own);
    await settle(1);
    expect(await told()).toMatchObject([
      { title: '"Onboard a client" was not started' },
    ]);
  });

  it("automations that answer a refusal with another refused run end at the pod's limit", async () => {
    const client = await thing(THEIRS, { owner: STRANGER });
    const ids = Array.from({ length: 4 }, () => randomUUID());
    for (const id of ids) await automation(id, flowOf(client), REFUSED);
    await run(ids[0]!, client);
    // One link: the other three. Two: the two not yet in that chain, each.
    // A third would be one deeper than the pod allows.
    expect(await settle(40)).toBe(3 + 6);
    expect(await told()).toHaveLength(4);
  });

  it("a run refused at the limit starts nothing, and its owner still hears of it", async () => {
    const client = await thing(THEIRS, { owner: STRANGER });
    await automation(AUTOMATION, flowOf());
    await automation(randomUUID(), flowOf(client), REFUSED);
    await run(AUTOMATION, client, MAX_AUTOMATION_CHAIN_DEPTH);
    expect(await settle(5)).toBe(0);
    expect(await told()).toHaveLength(1);
  });
});
