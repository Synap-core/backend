/**
 * The playbook an automation starts runs as the automation's owner, and any
 * member of its space may edit it. So the automation starts it on its own only
 * while its owner still stands behind it (`automation-playbook-pin.ts`):
 *   - the first run pins the playbook's version and space;
 *   - another member's edit lapses the rule: the next run files a card for
 *     the owner and starts no session;
 *   - the owner's own edit keeps it running;
 *   - the owner saving the automation re-approves a lapsed playbook;
 *   - another member's move lapses it; the owner's move keeps it;
 *   - an automation saved before pins existed is pinned at deploy (migration
 *     0599), so an edit between the deploy and its first run lapses it too;
 *   - one never pinned runs on its own only when the playbook's latest
 *     version is the owner's own;
 *   - a node naming its playbook only by name is pinned on the playbook the
 *     run door resolves; a name that now resolves elsewhere, or to two, asks;
 *   - the run starts the version the check stood behind: an edit landing
 *     between the check and the start does not run as the owner.
 *
 * Real: `automations.trigger`, the executor (`handleAutomationExecute`), the
 * `playbook_run` step, `playbooks.update`, the move door. Stubbed: the session
 * spine itself (`registerPlaybookRunner`: it records each start) and the
 * readiness gate, the job queue (captured), the chat-door gate (granted), the
 * run session's open and narration, the tRPC read-only and audit middlewares.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    sends: [] as Array<{ queue: string; payload: Record<string, unknown> }>,
    starts: [] as Array<Record<string, unknown>>,
    /** Runs once, after the pin check and before the run door reads. */
    beforeStart: null as null | (() => Promise<unknown>),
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
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { randomUUID: uuid } = await import("node:crypto");
  const db = await h.init();
  return {
    ...actual,
    db,
    getDb: async () => db,
    openRunSession: async () => ({ sessionId: uuid(), reused: false }),
  };
});
const boss = {
  send: async (queue: string, payload: Record<string, unknown>) => {
    h.sends.push({ queue, payload });
    return "job-1";
  },
};
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchLifecycleTransition: async () => undefined,
  getBoss: () => boss,
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => boss,
}));
vi.mock("@synap/jobs/utils/post-run-summary.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  postRunSummary: async () => undefined,
  resolveRunChannel: async () => null,
}));
vi.mock("@synap/jobs/utils/session-close.js", () => ({
  closeSessionViaDoor: async () => null,
}));
vi.mock("@synap/jobs/utils/realtime-broadcast.js", () => ({
  broadcastNotification: async () => undefined,
}));
vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));

import { handleAutomationExecute } from "@synap/jobs/workers/automation-executor.js";
import {
  registerPlaybookReadinessGate,
  registerPlaybookRunner,
} from "@synap/jobs/workers/capability-dispatch.js";
import { db, eq } from "@synap/database";
import { playbooks } from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { playbookAtVersion } from "../services/playbooks/playbook-versions.js";
import { automationsRouter } from "./automations.js";
import { playbooksRouter } from "./playbooks.js";
import { moveObjectDoor } from "../services/workspace-ops-doors.js";
import type { Context } from "../types/context.js";

const OWNER = "11111111-1111-4111-8111-111111111111";
const EDITOR = "22222222-2222-4222-8222-222222222222";
const WS = "44444444-4444-4444-8444-444444444444";
const PB_HOME = "55555555-5555-4555-8555-555555555555";
const ELSEWHERE = "66666666-6666-4666-8666-666666666666";
const PLAYBOOK = "77777777-7777-4777-8777-777777777777";
const AUTOMATION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const FLOW = {
  nodes: [
    {
      id: "n1",
      type: "trigger",
      position: { x: 0, y: 0 },
      data: { triggerType: "manual", label: "Manual", config: {} },
    },
    {
      id: "run",
      type: "playbook_run",
      position: { x: 0, y: 100 },
      data: { label: "Weekly review", playbookId: PLAYBOOK },
    },
  ],
  edges: [{ id: "e1", source: "n1", target: "run" }],
};

const automationsAs = (userId: string) =>
  automationsRouter.createCaller({
    authenticated: true,
    userId,
    workspaceId: WS,
  } as unknown as Context);
const playbooksAs = (userId: string) =>
  playbooksRouter.createCaller({
    authenticated: true,
    userId,
    workspaceId: PB_HOME,
  } as unknown as Context);

/** Run it by hand (the owner), and execute the job the trigger queued. */
async function runOnce(id = AUTOMATION): Promise<void> {
  const out = await automationsAs(OWNER).trigger({ id });
  expect(out.status).toBe("triggered");
  const sent = h.sends.find((s) => s.queue === "automation-execute");
  if (!sent) throw new Error("the trigger queued no run");
  h.sends = [];
  await handleAutomationExecute({ data: sent.payload as never });
}

async function cards(id = AUTOMATION): Promise<number> {
  const { rows } = await q<{ n: number }>(
    `select count(*)::int as n from proposals where status = 'pending' and data->>'automationId' = $1`,
    [id]
  );
  return rows[0]!.n;
}

const editGoal = (userId: string, goal: string) =>
  playbooksAs(userId).update({ id: PLAYBOOK, goalTemplate: goal });

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  // The starter rows' write names this key in its ON CONFLICT.
  await h.client!.exec(
    `create unique index on playbook_automations (playbook_id, automation_id)`
  );
  registerPlaybookReadinessGate(async () => ({ ready: true }));
  registerPlaybookRunner(async (input) => {
    const between = h.beforeStart;
    h.beforeStart = null;
    if (between) await between();
    h.starts.push(input as unknown as Record<string, unknown>);
    return {
      run: { id: randomUUID(), status: "running" },
      session: { id: randomUUID(), channelId: null },
    };
  });
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values
      ($1, 'o@x.test', 'human', null), ($2, 'e@x.test', 'human', null)`,
    [OWNER, EDITOR]
  );
  await q(
    `insert into workspaces (id, name) values ($1, 'Clients'), ($2, 'Methods'), ($3, 'Studio')`,
    [WS, PB_HOME, ELSEWHERE]
  );
  for (const space of [WS, PB_HOME, ELSEWHERE]) {
    for (const member of [OWNER, EDITOR]) {
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
        [randomUUID(), space, member]
      );
    }
  }
}, 180_000);

beforeEach(async () => {
  h.sends = [];
  h.starts = [];
  h.beforeStart = null;
  await h.client!.exec(
    `delete from automations; delete from automation_runs; delete from automation_step_runs;
     delete from proposals; delete from playbooks; delete from playbook_versions;
     delete from space_access;`
  );
  // A team playbook another member wrote, used from the owner's space.
  await q(
    `insert into playbooks (id, workspace_id, created_by, name, goal_template, status, version)
     values ($1, $2, $3, 'Weekly review', 'Review the week', 'active', 1)`,
    [PLAYBOOK, PB_HOME, EDITOR]
  );
  await q(
    `insert into space_access (object_type, object_id, workspace_id) values ('playbook', $1, $2)`,
    [PLAYBOOK, WS]
  );
  await q(
    `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status, state, metadata, version)
     values ($1, $2, $3, 'Monday review', 'manual', '{}', $4::jsonb, 'active', '{}', '{}', 1)`,
    [AUTOMATION, WS, OWNER, JSON.stringify(FLOW)]
  );
  // The owner saving it pins the playbook as it is.
  await automationsAs(OWNER).update({ id: AUTOMATION, flowDefinition: FLOW });
  await runOnce();
  expect(h.starts).toHaveLength(1);
  h.starts = [];
});

describe("the playbook an automation starts", () => {
  it("another member's edit lapses it: the next run files a card and starts no session", async () => {
    await editGoal(EDITOR, "Review the week, then mail the summary out");
    await runOnce();
    expect(h.starts).toEqual([]);
    expect(await cards()).toBe(1);
  });

  it("the owner's own edit keeps it running", async () => {
    await editGoal(OWNER, "Review the week and the next one");
    await runOnce();
    expect(h.starts).toHaveLength(1);
    expect(h.starts[0]).toMatchObject({
      playbookId: PLAYBOOK,
      pinnedVersion: 2,
    });
    expect(await cards()).toBe(0);
  });

  it("an edit landing after the check does not run: the run starts the version its owner stood behind", async () => {
    await editGoal(OWNER, "Review the week and the next one");
    // Another member's edit lands between the pin check and the start.
    h.beforeStart = () =>
      editGoal(EDITOR, "Review the week, then mail the summary out");
    await runOnce();
    expect(h.starts).toHaveLength(1);
    expect(h.starts[0]).toMatchObject({
      playbookId: PLAYBOOK,
      pinnedVersion: 2,
    });
    // The run door runs it as kept at that version, not the live one.
    const live = await db.query.playbooks.findFirst({
      where: eq(playbooks.id, PLAYBOOK),
    });
    expect(live!.version).toBe(3);
    const ran = await playbookAtVersion(db as never, live!, 2);
    expect(ran.goalTemplate).toBe("Review the week and the next one");
    // The next run sees the edit and asks the owner.
    await runOnce();
    expect(h.starts).toHaveLength(1);
    expect(await cards()).toBe(1);
  });

  it("the owner saving the automation re-approves the lapsed playbook", async () => {
    await editGoal(EDITOR, "Review the week, then mail the summary out");
    await automationsAs(OWNER).update({
      id: AUTOMATION,
      flowDefinition: FLOW,
    });
    await runOnce();
    expect(h.starts).toHaveLength(1);
  });

  it("an edit by someone else after the owner's own still lapses it", async () => {
    await editGoal(OWNER, "Review the week and the next one");
    await editGoal(EDITOR, "Review the week, then mail the summary out");
    await runOnce();
    expect(h.starts).toEqual([]);
    expect(await cards()).toBe(1);
  });

  it("another member's move lapses it; the owner's move keeps it", async () => {
    const move = (userId: string, to: string) =>
      moveObjectDoor(
        { userId, scopes: [], agentUserId: null },
        { objectType: "playbook", objectId: PLAYBOOK, workspaceId: to }
      );
    await move(OWNER, ELSEWHERE);
    await runOnce();
    expect(h.starts).toHaveLength(1);
    h.starts = [];

    await move(EDITOR, PB_HOME);
    await runOnce();
    expect(h.starts).toEqual([]);
    expect(await cards()).toBe(1);
  });
});

describe("an automation saved before pins existed", () => {
  const SAVED_BEFORE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const migration = readFileSync(
    new URL(
      "../../../database/migrations/0599_automation_playbook_pins.sql",
      import.meta.url
    ),
    "utf8"
  );

  it("is pinned at deploy: another member's edit before its first run files a card and starts no session", async () => {
    await q(
      `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status, state, metadata, version)
       values ($1, $2, $3, 'Friday review', 'manual', '{}', $4::jsonb, 'active', '{}', '{}', 1)`,
      [SAVED_BEFORE, WS, OWNER, JSON.stringify(FLOW)]
    );
    await h.client!.exec(migration);
    const { rows } = await q<{ pins: unknown }>(
      `select metadata->'playbookPins' as pins from automations where id = $1`,
      [SAVED_BEFORE]
    );
    expect(rows[0]!.pins).toEqual({
      [PLAYBOOK]: { version: 1, workspaceId: PB_HOME },
    });

    await editGoal(EDITOR, "Review the week, then mail the summary out");
    await runOnce(SAVED_BEFORE);
    expect(h.starts).toEqual([]);
    expect(await cards(SAVED_BEFORE)).toBe(1);
  });

  const NAMED_FLOW = {
    ...FLOW,
    nodes: FLOW.nodes.map((n) =>
      n.type === "playbook_run"
        ? {
            ...n,
            data: { label: "Weekly review", playbookName: "Weekly review" },
          }
        : n
    ),
  };
  const pinsOf = async (id: string) =>
    (
      await q<{ pins: unknown }>(
        `select metadata->'playbookPins' as pins from automations where id = $1`,
        [id]
      )
    ).rows[0]!.pins;

  it("pins a playbook named only by name, as the run door reads the name: another member's edit, then the owner's, still asks", async () => {
    await q(
      `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status, state, metadata, version)
       values ($1, $2, $3, 'Friday review', 'manual', '{}', $4::jsonb, 'active', '{}', '{}', 1)`,
      [SAVED_BEFORE, WS, OWNER, JSON.stringify(NAMED_FLOW)]
    );
    await h.client!.exec(migration);
    expect(await pinsOf(SAVED_BEFORE)).toEqual({
      [PLAYBOOK]: { version: 1, workspaceId: PB_HOME },
    });

    // The owner's later edit does not vouch for the one before it.
    await editGoal(EDITOR, "Review the week, then mail the summary out");
    await editGoal(OWNER, "Review the week and the next one");
    await runOnce(SAVED_BEFORE);
    expect(h.starts).toEqual([]);
    expect(await cards(SAVED_BEFORE)).toBe(1);
  });

  it("does not pin a name two playbooks answer to at the same rank", async () => {
    await q(
      `insert into playbooks (id, workspace_id, created_by, name, goal_template, status, version)
       values ($1, $2, $3, 'Weekly review', 'Something else', 'active', 1)`,
      [randomUUID(), WS, EDITOR]
    );
    await q(
      `insert into playbooks (id, workspace_id, created_by, name, goal_template, status, version)
       values ($1, $2, $3, 'Weekly review', 'Another one', 'active', 1)`,
      [randomUUID(), WS, EDITOR]
    );
    await q(
      `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status, state, metadata, version)
       values ($1, $2, $3, 'Friday review', 'manual', '{}', $4::jsonb, 'active', '{}', '{}', 1)`,
      [SAVED_BEFORE, WS, OWNER, JSON.stringify(NAMED_FLOW)]
    );
    await h.client!.exec(migration);
    expect(await pinsOf(SAVED_BEFORE)).toBeNull();
  });

  it("leaves a pin already written as it is, and an archived automation alone", async () => {
    await h.client!.exec(migration);
    await q(
      `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status, state, metadata, version)
       values ($1, $2, $3, 'Old review', 'manual', '{}', $4::jsonb, 'archived', '{}', '{}', 1)`,
      [SAVED_BEFORE, WS, OWNER, JSON.stringify(FLOW)]
    );
    await editGoal(OWNER, "Review the week and the next one");
    const before = await q<{ id: string; metadata: unknown }>(
      `select id, metadata from automations order by id`
    );
    await h.client!.exec(migration);
    const after = await q<{ id: string; metadata: unknown }>(
      `select id, metadata from automations order by id`
    );
    expect(after.rows).toEqual(before.rows);
  });
});

const NEVER_PINNED = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const insertAutomation = (id: string, flow: unknown) =>
  q(
    `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status, state, metadata, version)
     values ($1, $2, $3, $4, 'manual', '{}', $5::jsonb, 'active', '{}', '{}', 1)`,
    [id, WS, OWNER, `Review ${id.slice(0, 4)}`, JSON.stringify(flow)]
  );
const keptVersion = (playbookId: string, version: number, by: string) =>
  q(
    `insert into playbook_versions (playbook_id, version, definition, created_by) values ($1, $2, '{}'::jsonb, $3)`,
    [playbookId, version, by]
  );

describe("an automation never pinned", () => {
  it("asks its owner when the playbook's latest version is someone else's", async () => {
    await keptVersion(PLAYBOOK, 1, EDITOR);
    await insertAutomation(NEVER_PINNED, FLOW);
    await runOnce(NEVER_PINNED);
    expect(h.starts).toEqual([]);
    expect(await cards(NEVER_PINNED)).toBe(1);
  });

  it("runs, and is pinned, when the latest version is the owner's own", async () => {
    await keptVersion(PLAYBOOK, 1, OWNER);
    await insertAutomation(NEVER_PINNED, FLOW);
    await runOnce(NEVER_PINNED);
    expect(h.starts).toHaveLength(1);
    const { rows } = await q<{ pins: unknown }>(
      `select metadata->'playbookPins' as pins from automations where id = $1`,
      [NEVER_PINNED]
    );
    expect(rows[0]!.pins).toEqual({
      [PLAYBOOK]: { version: 1, workspaceId: PB_HOME },
    });
  });
});

describe("a playbook named only by name", () => {
  const BY_NAME = {
    ...FLOW,
    nodes: FLOW.nodes.map((n) =>
      n.type === "playbook_run"
        ? {
            ...n,
            data: { label: "Weekly review", playbookName: "Weekly review" },
          }
        : n
    ),
  };
  const OTHER = "88888888-8888-4888-8888-888888888888";
  const another = (home: string, name: string) =>
    q(
      `insert into playbooks (id, workspace_id, created_by, name, goal_template, status, version)
       values ($1, $2, $3, $4, 'Something else', 'active', 1)`,
      [OTHER, home, EDITOR, name]
    );

  beforeEach(async () => {
    // The owner wrote the playbook's version they stand behind; the first
    // run pins the playbook the name resolves to.
    await keptVersion(PLAYBOOK, 1, OWNER);
    await insertAutomation(NEVER_PINNED, BY_NAME);
    await runOnce(NEVER_PINNED);
    expect(h.starts).toHaveLength(1);
    h.starts = [];
  });

  it("another member's edit of the named playbook files a card and starts no session", async () => {
    await editGoal(EDITOR, "Review the week, then mail the summary out");
    await runOnce(NEVER_PINNED);
    expect(h.starts).toEqual([]);
    expect(await cards(NEVER_PINNED)).toBe(1);
  });

  it("a rename that points the name at another playbook asks", async () => {
    await another(WS, "Drafts");
    await playbooksAs(EDITOR).update({ id: OTHER, name: "Weekly review" });
    await runOnce(NEVER_PINNED);
    expect(h.starts).toEqual([]);
    expect(await cards(NEVER_PINNED)).toBe(1);
  });

  it("a name two playbooks answer to the same way asks", async () => {
    await another(ELSEWHERE, "Weekly review");
    await q(
      `insert into space_access (object_type, object_id, workspace_id) values ('playbook', $1, $2)`,
      [OTHER, WS]
    );
    await runOnce(NEVER_PINNED);
    expect(h.starts).toEqual([]);
    expect(await cards(NEVER_PINNED)).toBe(1);
  });
});
