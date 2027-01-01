/**
 * An automation runs as its owner, with their rights and accounts, so only
 * its owner changes what it does (`assertOwnerChangesAutomation`).
 *
 * Through the real doors (`automations.update`, `activate`, `pause`,
 * `create`, the `automation/update` approval executor), on PGlite tables
 * derived from the Drizzle schema:
 *   - an editor of the space who is not the owner is refused on update (flow,
 *     trigger, trigger config, metadata, run state, a status other than a
 *     pause) and on activate, and the row is left as it was;
 *   - that editor may pause it (and rename it);
 *   - the owner, and an agent working for the owner, may update it;
 *   - an approved change replays as its approver: only the owner applies it;
 *   - a pod admin who is not the owner is refused like any editor, but for
 *     what its runs read (`triggerConfig.readScope`), which they may set;
 *   - a copy the editor makes is theirs and runs as them;
 *   - `trigger`: the editor runs it as it stands, on a record they can
 *     read; a payload of their own, or a record only the owner reads, is
 *     refused and nothing starts; the owner gives any input;
 *   - `trigger` of a flow that works with the owner's accounts (a saved key,
 *     a playbook step): only the owner, or their agent, starts it; the editor,
 *     their agent's approved run and a pod admin are refused by name and
 *     nothing starts;
 *   - a channel re-run (`signal.channelRerun`) composes its run's input
 *     itself: the editor re-runs an automation that fires for a channel they
 *     read; params of their own, or an automation that does not fire for
 *     that channel, are refused and nothing starts;
 *   - `move`: only the owner moves it, alone or carried by a playbook;
 *   - a flow that starts another automation names only its own person's:
 *     the editor's create naming the owner's automation is refused, the
 *     owner's is not.
 *
 * Stubbed: the chat-door gate (`checkPermissionOrPropose`: the agent's rules
 * let it through), the tRPC read-only and audit middlewares.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    sends: [] as Array<{ queue: string; payload: Record<string, unknown> }>,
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
  const db = await h.init();
  return { ...actual, db, getDb: async () => db };
});
const boss = {
  send: async (queue: string, payload: Record<string, unknown>) => {
    h.sends.push({ queue, payload });
    return "job-1";
  },
};
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => boss,
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => boss,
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

import {
  db,
  eq,
  resolveAutomationPrincipal,
  runWithActingAgent,
  SUB_AUTOMATION_OTHER_OWNER,
} from "@synap/database";
import * as schema from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { proposalExecRegistry } from "./proposals/execution-registry.js";
import { registerAutomationExecutors } from "./proposals/executors/automation.js";
import { automationsRouter } from "./automations.js";
import { signalRouter } from "./signal.js";
import {
  OWNER_CHANGES_AUTOMATION_MESSAGE,
  OWNER_GIVES_RUN_INPUT_MESSAGE,
  ownerStartsAutomationMessage,
} from "../services/automations/owner-rule.js";
import { moveObjectDoor } from "../services/workspace-ops-doors.js";
import type { Context } from "../types/context.js";

const OWNER = "11111111-1111-4111-8111-111111111111";
const EDITOR = "22222222-2222-4222-8222-222222222222";
const OWNER_AGENT = "33333333-3333-4333-8333-333333333333";
const EDITOR_AGENT = "44444444-4444-4444-8444-444444444444";
const POD_ADMIN = "55555555-5555-4555-8555-555555555555";
const WS = "66666666-6666-4666-8666-666666666666";
const AUTOMATION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WS2 = "77777777-7777-4777-8777-777777777777";
const SHARED_RECORD = "88888888-8888-4888-8888-888888888888";
const OWNERS_PRIVATE_RECORD = "99999999-9999-4999-8999-999999999999";
const PLAYBOOK = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const POD_ADMIN_SPACE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

function flow(label = "Note it") {
  return {
    nodes: [
      {
        id: "n1",
        type: "trigger",
        position: { x: 0, y: 0 },
        data: { triggerType: "manual", label: "Manual", config: {} },
      },
      {
        id: "out",
        type: "output",
        position: { x: 0, y: 100 },
        data: {
          label,
          outputType: "entity_update",
          config: { entityId: randomUUID(), properties: { note: label } },
        },
      },
    ],
    edges: [{ id: "e1", source: "n1", target: "out" }],
  };
}

function caller(userId: string, extra: Partial<Context> = {}) {
  return automationsRouter.createCaller({
    authenticated: true,
    userId,
    workspaceId: WS,
    ...extra,
  } as unknown as Context);
}

type Row = {
  name: string;
  status: string;
  version: number;
  flow_definition: unknown;
  trigger_type: string;
  trigger_config: unknown;
  metadata: unknown;
  state: unknown;
};
async function row(id = AUTOMATION): Promise<Row> {
  const { rows } = await q<Row>(
    `select name, status, version, flow_definition, trigger_type, trigger_config, metadata, state
       from automations where id = $1`,
    [id]
  );
  return rows[0]!;
}

/** Runs `fn`, expects the owner refusal, and that the row did not move. */
async function refusedAndUnchanged(fn: () => Promise<unknown>): Promise<void> {
  const before = await row();
  await expect(fn()).rejects.toMatchObject({
    code: "FORBIDDEN",
    message: OWNER_CHANGES_AUTOMATION_MESSAGE,
  });
  expect(await row()).toEqual(before);
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  registerAutomationExecutors();
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values
      ($1, 'o@x.test', 'human', null),
      ($2, 'e@x.test', 'human', null),
      ($3, 'oa@x.test', 'agent', $1),
      ($4, 'ea@x.test', 'agent', $2),
      ($5, 'pa@x.test', 'human', null)`,
    [OWNER, EDITOR, OWNER_AGENT, EDITOR_AGENT, POD_ADMIN]
  );
  await q(
    `insert into workspaces (id, name) values ($1, 'Clients'), ($2, 'Studio')`,
    [WS, WS2]
  );
  // A record of the space, and one of the owner's in no space.
  await q(
    `insert into entities (id, user_id, workspace_id, type, title) values
      ($1, $3, $4, 'note', 'Shared brief'),
      ($2, $3, null, 'note', 'Private note')`,
    [SHARED_RECORD, OWNERS_PRIVATE_RECORD, OWNER, WS]
  );
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1, $2, 'admin')`,
    [randomUUID(), POD_ADMIN]
  );
  // A pod admin is an admin seat in the Pod Admin space (`isPodAdmin`).
  await q(
    `insert into workspaces (id, name, owner_id, system_slug, settings)
     values ($1, 'Pod admin', $2, 'pod-admin', '{}'::jsonb)`,
    [POD_ADMIN_SPACE, POD_ADMIN]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'admin')`,
    [randomUUID(), POD_ADMIN_SPACE, POD_ADMIN]
  );
  for (const [space, member] of [
    [WS, OWNER],
    [WS, EDITOR],
    [WS, POD_ADMIN],
    [WS2, OWNER],
    [WS2, EDITOR],
  ]) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
      [randomUUID(), space, member]
    );
  }
}, 180_000);

beforeEach(async () => {
  await h.client!.exec(
    `delete from automations; delete from proposals; delete from playbook_automations;
     delete from playbooks; delete from automation_runs;`
  );
  h.sends = [];
  await q(
    `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status, state, metadata, version)
     values ($1, $2, $3, 'Weekly digest', 'manual', '{}', $4::jsonb, 'active', '{}', '{}', 1)`,
    [AUTOMATION, WS, OWNER, JSON.stringify(flow())]
  );
});

describe("an editor who is not the owner cannot change what it does", () => {
  it("is refused on update, field by field, and nothing changes", async () => {
    const editor = caller(EDITOR);
    await refusedAndUnchanged(() =>
      editor.update({ id: AUTOMATION, flowDefinition: flow("Other step") })
    );
    await refusedAndUnchanged(() =>
      editor.update({ id: AUTOMATION, triggerType: "cron" })
    );
    await refusedAndUnchanged(() =>
      editor.update({ id: AUTOMATION, triggerConfig: { note: "x" } })
    );
    await refusedAndUnchanged(() =>
      editor.update({ id: AUTOMATION, metadata: { label: "x" } })
    );
    await refusedAndUnchanged(() =>
      editor.update({ id: AUTOMATION, state: { cursor: "x" } })
    );
    // A rename riding with a change is refused whole.
    await refusedAndUnchanged(() =>
      editor.update({
        id: AUTOMATION,
        name: "Renamed",
        flowDefinition: flow("Other step"),
      })
    );
  });

  it("is refused on activate and on an update that switches it on", async () => {
    await q(`update automations set status = 'paused' where id = $1`, [
      AUTOMATION,
    ]);
    await refusedAndUnchanged(() =>
      caller(EDITOR).activate({ id: AUTOMATION })
    );
    await refusedAndUnchanged(() =>
      caller(EDITOR).update({ id: AUTOMATION, status: "active" })
    );
    await refusedAndUnchanged(() =>
      caller(EDITOR).update({ id: AUTOMATION, status: "draft" })
    );
  });

  it("the editor's agent is refused as the editor is", async () => {
    await refusedAndUnchanged(() =>
      runWithActingAgent(EDITOR_AGENT, () =>
        caller(EDITOR, {
          agentUserId: EDITOR_AGENT,
        } as Partial<Context>).update({
          id: AUTOMATION,
          flowDefinition: flow("Other step"),
        })
      )
    );
  });

  it("a pod admin who is not the owner is refused like any editor", async () => {
    await refusedAndUnchanged(() =>
      caller(POD_ADMIN).update({
        id: AUTOMATION,
        flowDefinition: flow("Other step"),
      })
    );
  });

  it("an approved change replays as its approver: an editor approving applies nothing", async () => {
    const proposalId = randomUUID();
    const data = {
      targetType: "automation",
      changeType: "update",
      data: {
        automationId: AUTOMATION,
        update: { flowDefinition: flow("Other step") },
      },
    };
    await q(
      `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, status, created_by, agent_user_id, subject_user_id, data)
       values ($1, $2, 'automation', $3, 'update', 'pending', $4, $4, $5, $6::jsonb)`,
      [proposalId, WS, AUTOMATION, EDITOR_AGENT, EDITOR, JSON.stringify(data)]
    );
    const exec = proposalExecRegistry.resolve("automation/update");
    if (!exec) throw new Error("no automation/update executor");
    const apply = (approver: string) =>
      exec.execute({
        proposal: {
          id: proposalId,
          targetType: "automation",
          targetId: AUTOMATION,
          proposalType: "update",
          workspaceId: WS,
          sessionId: null,
          projectId: null,
          agentUserId: EDITOR_AGENT,
          createdBy: EDITOR_AGENT,
          subjectUserId: EDITOR,
          sourceMessageId: null,
          data,
        },
        payload: data.data,
        userId: approver,
        input: { proposalId },
        ctx: {} as never,
        deps: {
          reportProposalOutcome: () => undefined,
          emitProposalReviewed: () => undefined,
        },
      } as never);

    await refusedAndUnchanged(() => apply(EDITOR));
    // The owner approving it applies it.
    await apply(OWNER);
    expect((await row()).flow_definition).toMatchObject({
      nodes: [{ id: "n1" }, { data: { label: "Other step" } }],
    });
  });
});

describe("what its runs read (triggerConfig.readScope)", () => {
  it("a pod admin who is not the owner sets it, and nothing else changes", async () => {
    const before = await row();
    await caller(POD_ADMIN).update({
      id: AUTOMATION,
      triggerConfig: { readScope: "pod" },
    });
    const after = await row();
    expect(after.trigger_config).toEqual({ readScope: "pod" });
    expect(after.flow_definition).toEqual(before.flow_definition);
    expect(after.status).toBe(before.status);
  });

  it("an editor who is not the owner is refused, and so is a pod admin changing more with it", async () => {
    await refusedAndUnchanged(() =>
      caller(EDITOR).update({
        id: AUTOMATION,
        triggerConfig: { readScope: "pod" },
      })
    );
    await refusedAndUnchanged(() =>
      caller(POD_ADMIN).update({
        id: AUTOMATION,
        triggerConfig: { readScope: "pod", note: "x" },
      })
    );
  });

  it("refuses a value its runs would not read", async () => {
    await expect(
      caller(OWNER).update({
        id: AUTOMATION,
        triggerConfig: { readScope: "everyone" },
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("what a run left out, said to its owner only", () => {
  it("the owner reads how many records it left out; another member of the space reads nothing of it", async () => {
    const runId = randomUUID();
    await q(
      `insert into automation_runs (id, automation_id, workspace_id, status, started_at, triggered_by)
       values ($1, $2, $3, 'completed', now(), $4)`,
      [runId, AUTOMATION, WS, OWNER]
    );
    await q(
      `insert into automation_step_runs (id, run_id, node_id, status, resolved_inputs)
       values ($1, $2, 'list', 'completed', '{"__notShared": 2}'::jsonb)`,
      [randomUUID(), runId]
    );
    const said =
      "2 records left out: not everybody in this space can read them.";
    const page = async (userId: string) =>
      JSON.stringify(await caller(userId).getRun({ runId }));
    const list = async (userId: string) =>
      JSON.stringify(
        await caller(userId).listRuns({ automationId: AUTOMATION })
      );

    expect(await page(OWNER)).toContain(said);
    for (const read of [await page(EDITOR), await list(EDITOR)]) {
      expect(read).not.toContain("left out");
      expect(read).not.toContain("__notShared");
    }
    // The list carries no step content, for the owner either.
    expect(await list(OWNER)).not.toContain("left out");
  });
});

describe("what a member who is not the owner may still do", () => {
  it("pauses it, through pause and through update, and renames it", async () => {
    await caller(EDITOR).pause({ id: AUTOMATION });
    expect((await row()).status).toBe("paused");

    await q(`update automations set status = 'active' where id = $1`, [
      AUTOMATION,
    ]);
    await caller(EDITOR).update({ id: AUTOMATION, status: "paused" });
    expect((await row()).status).toBe("paused");

    await caller(EDITOR).update({ id: AUTOMATION, name: "Digest (Mondays)" });
    expect((await row()).name).toBe("Digest (Mondays)");
  });

  it("makes a copy that is theirs and runs as them", async () => {
    const original = await row();
    const out = await caller(EDITOR).create({
      workspaceId: WS,
      name: "My copy of Weekly digest",
      triggerType: "manual",
      triggerConfig: {},
      flowDefinition: original.flow_definition as ReturnType<typeof flow>,
      status: "draft",
    });
    expect(out.status).toBe("created");
    const copyId = out.id!;

    const copy = await (
      db as unknown as {
        query: {
          automations: {
            findFirst: (q: unknown) => Promise<Record<string, unknown>>;
          };
        };
      }
    ).query.automations.findFirst({
      where: eq(schema.automations.id, copyId),
    });
    expect(copy.createdBy).toBe(EDITOR);
    const principal = await resolveAutomationPrincipal(db, {
      automation: copy as never,
      flowDefinition: copy.flowDefinition,
    });
    expect(principal.ownerId).toBe(EDITOR);

    // Theirs to change.
    await caller(EDITOR).update({
      id: copyId,
      flowDefinition: flow("My own step"),
    });
  });
});

describe("the owner changes it", () => {
  it("updates its flow and switches it on", async () => {
    await caller(OWNER).update({
      id: AUTOMATION,
      flowDefinition: flow("Owner's step"),
      triggerConfig: { note: "owner" },
    });
    const after = await row();
    expect(after.flow_definition).toMatchObject({
      nodes: [{ id: "n1" }, { data: { label: "Owner's step" } }],
    });
    expect(after.version).toBe(2);

    await caller(OWNER).pause({ id: AUTOMATION });
    const out = await caller(OWNER).activate({ id: AUTOMATION });
    expect(out.status).toBe("activated");
  });

  it("an agent working for the owner counts as the owner", async () => {
    await runWithActingAgent(OWNER_AGENT, () =>
      caller(OWNER, { agentUserId: OWNER_AGENT } as Partial<Context>).update({
        id: AUTOMATION,
        flowDefinition: flow("Agent's step"),
      })
    );
    expect((await row()).flow_definition).toMatchObject({
      nodes: [{ id: "n1" }, { data: { label: "Agent's step" } }],
    });
  });

  it("the person behind an agent that owns the automation counts as its owner", async () => {
    await q(`update automations set created_by = $2 where id = $1`, [
      AUTOMATION,
      OWNER_AGENT,
    ]);
    await caller(OWNER).update({
      id: AUTOMATION,
      flowDefinition: flow("Person's step"),
    });
    expect((await row()).flow_definition).toMatchObject({
      nodes: [{ id: "n1" }, { data: { label: "Person's step" } }],
    });
    await refusedAndUnchanged(() =>
      caller(EDITOR).update({ id: AUTOMATION, triggerConfig: { note: "x" } })
    );
  });
});

describe("a run started by someone who is not the owner", () => {
  const runs = async () =>
    (await q<{ id: string }>(`select id from automation_runs`)).rows.length;

  it("runs it as it stands, on a record they can read", async () => {
    const out = await caller(EDITOR).trigger({ id: AUTOMATION });
    expect(out.status).toBe("triggered");
    const onRecord = await caller(EDITOR).trigger({
      id: AUTOMATION,
      subjectEntityId: SHARED_RECORD,
    });
    expect(onRecord.status).toBe("triggered");
    const onPayloadRecord = await caller(EDITOR).trigger({
      id: AUTOMATION,
      payload: { entityId: SHARED_RECORD },
    });
    expect(onPayloadRecord.status).toBe("triggered");
    expect(await runs()).toBe(3);
  });

  it("is refused with input of their own, or on a record only the owner reads, and nothing starts", async () => {
    const refused = {
      code: "FORBIDDEN",
      message: OWNER_GIVES_RUN_INPUT_MESSAGE,
    };
    await expect(
      caller(EDITOR).trigger({ id: AUTOMATION, payload: { query: "x" } })
    ).rejects.toMatchObject(refused);
    await expect(
      caller(EDITOR).trigger({
        id: AUTOMATION,
        subjectEntityId: OWNERS_PRIVATE_RECORD,
      })
    ).rejects.toMatchObject(refused);
    await expect(
      caller(EDITOR).trigger({
        id: AUTOMATION,
        payload: { entityId: OWNERS_PRIVATE_RECORD },
      })
    ).rejects.toMatchObject(refused);
    expect(await runs()).toBe(0);
    expect(h.sends).toEqual([]);
  });

  it("the owner gives it any input", async () => {
    const out = await caller(OWNER).trigger({
      id: AUTOMATION,
      subjectEntityId: OWNERS_PRIVATE_RECORD,
      payload: { query: "x" },
    });
    expect(out.status).toBe("triggered");
    expect(await runs()).toBe(1);
  });
});

describe("a flow that works with the owner's accounts", () => {
  const runs = async () =>
    (await q<{ id: string }>(`select id from automation_runs`)).rows.length;
  const refused = {
    code: "FORBIDDEN",
    message: ownerStartsAutomationMessage("Olivia"),
  };
  const trigger = {
    id: "n1",
    type: "trigger",
    position: { x: 0, y: 0 },
    data: { triggerType: "manual", label: "Manual", config: {} },
  };
  /** A webhook that signs with one of the owner's saved keys. */
  const withSavedKey = {
    nodes: [
      trigger,
      {
        id: "out",
        type: "output",
        position: { x: 0, y: 100 },
        data: {
          label: "Post it",
          outputType: "webhook",
          config: {
            url: "https://hooks.example.test/in",
            headers: { Authorization: `vault://${randomUUID()}` },
          },
        },
      },
    ],
    edges: [{ id: "e1", source: "n1", target: "out" }],
  };
  /** A playbook step: it runs on whatever the owner can reach. */
  const withPlaybook = {
    nodes: [
      trigger,
      {
        id: "pb",
        type: "playbook_run",
        position: { x: 0, y: 100 },
        data: { label: "Run it", playbookId: randomUUID() },
      },
    ],
    edges: [{ id: "e1", source: "n1", target: "pb" }],
  };
  const useFlow = (f: unknown) =>
    q(`update automations set flow_definition = $2::jsonb where id = $1`, [
      AUTOMATION,
      JSON.stringify(f),
    ]);

  beforeEach(async () => {
    await q(`update users set name = 'Olivia' where id = $1`, [OWNER]);
  });

  it("the editor is refused by the owner's name, for each such flow, and nothing starts", async () => {
    for (const f of [withSavedKey, withPlaybook]) {
      await useFlow(f);
      await expect(
        caller(EDITOR).trigger({ id: AUTOMATION })
      ).rejects.toMatchObject(refused);
    }
    expect(await runs()).toBe(0);
    expect(h.sends).toEqual([]);
  });

  it("a pod admin who is not the owner is refused like the editor", async () => {
    await useFlow(withSavedKey);
    await expect(
      caller(POD_ADMIN).trigger({ id: AUTOMATION })
    ).rejects.toMatchObject(refused);
    expect(await runs()).toBe(0);
  });

  it("the editor's agent is refused before anything is proposed", async () => {
    await useFlow(withSavedKey);
    await expect(
      runWithActingAgent(EDITOR_AGENT, () =>
        caller(EDITOR, {
          agentUserId: EDITOR_AGENT,
        } as Partial<Context>).trigger({ id: AUTOMATION })
      )
    ).rejects.toMatchObject(refused);
    expect((await q<{ id: string }>(`select id from proposals`)).rows).toEqual(
      []
    );
    expect(await runs()).toBe(0);
  });

  it("an approved run replays as its approver: the editor approving starts nothing", async () => {
    await useFlow(withSavedKey);
    const exec = proposalExecRegistry.resolve("automation/execute");
    if (!exec) throw new Error("no automation/execute executor");
    const proposalId = randomUUID();
    const data = {
      targetType: "automation",
      changeType: "execute",
      data: { automationId: AUTOMATION },
    };
    await q(
      `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, status, created_by, agent_user_id, subject_user_id, data)
       values ($1, $2, 'automation', $3, 'execute', 'pending', $4, $4, $5, $6::jsonb)`,
      [proposalId, WS, AUTOMATION, EDITOR_AGENT, EDITOR, JSON.stringify(data)]
    );
    await expect(
      exec.execute({
        proposal: {
          id: proposalId,
          targetType: "automation",
          targetId: AUTOMATION,
          proposalType: "execute",
          workspaceId: WS,
          sessionId: null,
          projectId: null,
          agentUserId: EDITOR_AGENT,
          createdBy: EDITOR_AGENT,
          subjectUserId: EDITOR,
          sourceMessageId: null,
          data,
        },
        payload: data.data,
        userId: EDITOR,
        input: { proposalId },
        ctx: {} as never,
        deps: {
          reportProposalOutcome: () => undefined,
          emitProposalReviewed: () => undefined,
        },
      } as never)
    ).rejects.toMatchObject(refused);
    expect(await runs()).toBe(0);
  });

  it("the owner, and an agent working for the owner, start it", async () => {
    await useFlow(withSavedKey);
    expect((await caller(OWNER).trigger({ id: AUTOMATION })).status).toBe(
      "triggered"
    );
    await useFlow(withPlaybook);
    const byAgent = await runWithActingAgent(OWNER_AGENT, () =>
      caller(OWNER, { agentUserId: OWNER_AGENT } as Partial<Context>).trigger({
        id: AUTOMATION,
      })
    );
    // The owner's agent keeps its governed path (stubbed gate: granted).
    expect(byAgent.status).toBe("triggered");
    expect(await runs()).toBe(2);
  });
});

describe("a channel re-run by someone who is not the owner", () => {
  const CHANNEL = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const BOUND = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const rerun = (
    input: Parameters<
      ReturnType<typeof signalRouter.createCaller>["channelRerun"]
    >[0]
  ) =>
    signalRouter
      .createCaller({
        authenticated: true,
        userId: EDITOR,
        workspaceId: WS,
      } as unknown as Context)
      .channelRerun(input);
  const sweeps = async () =>
    (
      await q<{ type: string; channel: string }>(
        `select trigger_payload->>'type' as type, trigger_payload->>'channelId' as channel
           from automation_runs where automation_id = $1`,
        [BOUND]
      )
    ).rows;

  beforeEach(async () => {
    await q(`delete from channels where id = $1`, [CHANNEL]);
    // The editor's channel in the space, about the shared brief.
    await q(
      `insert into channels (id, user_id, workspace_id, context_object_type, context_object_id)
       values ($1, $2, $3, 'entity', $4)`,
      [CHANNEL, EDITOR, WS, SHARED_RECORD]
    );
    // The owner's extraction automation, which fires for that channel.
    await q(
      `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status, state, metadata, version)
       values ($1, $2, $3, 'Extract leads', 'event', $4::jsonb, $5::jsonb, 'active', '{}', '{}', 1)`,
      [
        BOUND,
        WS,
        OWNER,
        JSON.stringify({
          eventPattern: "channel_message.created.completed",
          channelId: CHANNEL,
        }),
        JSON.stringify(flow()),
      ]
    );
  });

  it("re-runs an automation that fires for a channel they read", async () => {
    const out = await rerun({ channelId: CHANNEL });
    expect(out.status).toBe("started");
    expect(await sweeps()).toEqual([
      { type: "channel_rerun", channel: CHANNEL },
    ]);
  });

  it("is refused with params of their own, or an automation that does not fire for the channel, and nothing starts", async () => {
    const refused = {
      code: "FORBIDDEN",
      message: OWNER_GIVES_RUN_INPUT_MESSAGE,
    };
    await expect(
      rerun({ channelId: CHANNEL, params: { query: "x" } })
    ).rejects.toMatchObject(refused);
    await expect(
      rerun({ channelId: CHANNEL, automationId: AUTOMATION })
    ).rejects.toMatchObject(refused);
    expect(
      (await q<{ id: string }>(`select id from automation_runs`)).rows
    ).toEqual([]);
  });
});

describe("a flow that starts another automation", () => {
  const starting = (childId: string) => ({
    nodes: [
      {
        id: "n1",
        type: "trigger",
        position: { x: 0, y: 0 },
        data: { triggerType: "manual", label: "Manual", config: {} },
      },
      {
        id: "sub",
        type: "sub_automation",
        position: { x: 0, y: 100 },
        data: { label: "Then", automationId: childId },
      },
    ],
    edges: [{ id: "e1", source: "n1", target: "sub" }],
  });
  const create = (userId: string) =>
    caller(userId).create({
      workspaceId: WS,
      name: "Chain",
      triggerType: "manual",
      triggerConfig: {},
      flowDefinition: starting(AUTOMATION),
      status: "draft",
    });

  it("the editor's flow may not start the owner's automation, and nothing is saved", async () => {
    await expect(create(EDITOR)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: SUB_AUTOMATION_OTHER_OWNER,
    });
    expect(
      (
        await q<{ id: string }>(
          `select id from automations where name = 'Chain'`
        )
      ).rows
    ).toEqual([]);
  });

  it("the owner's flow starts the owner's automation", async () => {
    const out = await create(OWNER);
    expect(out.status).toBe("created");
  });
});

describe("moving an automation to another space", () => {
  const move = (
    userId: string,
    objectType: "automation" | "playbook",
    objectId: string
  ) =>
    moveObjectDoor(
      { userId, scopes: [], agentUserId: null },
      { objectType, objectId, workspaceId: WS2 }
    );
  const home = async () =>
    (
      await q<{ workspace_id: string }>(
        `select workspace_id from automations where id = $1`,
        [AUTOMATION]
      )
    ).rows[0]!.workspace_id;

  it("is refused to a member who is not the owner, and nothing moves", async () => {
    await expect(move(EDITOR, "automation", AUTOMATION)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("Only the owner"),
    });
    expect(await home()).toBe(WS);
  });

  it("is refused when a playbook would carry it for a member who is not the owner", async () => {
    await q(
      `insert into playbooks (id, workspace_id, created_by, name, goal_template, status)
       values ($1, $2, $3, 'Weekly review', 'Review the week', 'active')`,
      [PLAYBOOK, WS, EDITOR]
    );
    await q(
      `insert into playbook_automations (id, playbook_id, automation_id) values ($1, $2, $3)`,
      [randomUUID(), PLAYBOOK, AUTOMATION]
    );
    await expect(move(EDITOR, "playbook", PLAYBOOK)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("only that automation's owner moves it"),
    });
    expect(await home()).toBe(WS);
  });

  it("the owner moves it", async () => {
    const out = await move(OWNER, "automation", AUTOMATION);
    expect(out).toMatchObject({ status: "moved" });
    expect(await home()).toBe(WS2);
  });
});
