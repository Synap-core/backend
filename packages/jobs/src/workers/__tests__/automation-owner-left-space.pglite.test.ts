/**
 * Audit F9 (2026-10-28): offboarding offboards. A space automation runs FOR a
 * person; once that person is no longer a member of the space, its reads and
 * outbound steps (which never consult the owner's role) must stop.
 *
 * Proved through the REAL `handleAutomationExecute` on PGlite, and the real
 * `pauseAutomationsOfRemovedMember` the member-removal door calls:
 *   1. a run whose owner left the space is refused before any step runs, the
 *      run reads `blocked_by_policy` with the reason, the automation is paused;
 *   2. a legacy agent-owned automation (a row 0443 could not move) stops when
 *      the agent's PERSON left;
 *   3. CONTROL: a member's automation runs its step;
 *   4. removal pauses exactly the removed person's active automations in that
 *      space, the ones their agents authored included (owner = the person).
 *
 * Stubbed (seams with their own suites): the IS command transport, session
 * open/close, narration.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  commandCalls: 0,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return {
    ...actual,
    db: drizzle(client, {
      schema: {
        automations: actual.automations as never,
        automationRuns: actual.automationRuns as never,
      },
    }),
    openRunSession: async () => ({ sessionId: randomUUID(), reused: false }),
  };
});
vi.mock("../../utils/post-run-summary.js", () => ({
  postRunSummary: async () => undefined,
  resolveRunChannel: async () => null,
}));
vi.mock("../../utils/session-close.js", () => ({
  closeSessionViaDoor: async () => null,
}));
vi.mock("../steps/command-skill-capability.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    executeCommandStep: async () => {
      h.commandCalls += 1;
      return { ok: true };
    },
  };
});

import { is, SQL } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  db,
  pauseAutomationsOfRemovedMember,
  AUTOMATION_OWNER_LEFT_POD,
  AUTOMATION_OWNER_LEFT_SPACE,
  AUTOMATION_OWNER_OUT,
} from "@synap/database";
import { handleAutomationExecute } from "../automation-executor.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function sqlDefault(d: unknown): string {
  if (is(d, SQL)) {
    return (d as SQL).queryChunks
      .map((c) => {
        const v = (c as { value?: unknown }).value;
        return Array.isArray(v) ? v.join("") : "";
      })
      .join("");
  }
  if (typeof d === "string") return `'${d.replace(/'/g, "''")}'`;
  if (typeof d === "number" || typeof d === "boolean") return String(d);
  if (d && typeof d === "object") return `'${JSON.stringify(d)}'::jsonb`;
  return "";
}

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = t.endsWith("[]")
      ? t
      : BASIC.test(t)
        ? t.replace(/\(.*\)/, "")
        : "text";
    const def =
      !c.hasDefault ||
      (c.default !== null &&
        typeof c.default === "object" &&
        !is(c.default, SQL) &&
        !/^json/.test(type))
        ? ""
        : sqlDefault(c.default);
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def ? ` default ${def}` : ""}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const WS = "22222222-2222-4222-8222-222222222222";
const MEMBER = "33333333-3333-4333-8333-333333333333";
const LEFT = "44444444-4444-4444-8444-444444444444";
const LEFT_AGENT = "55555555-5555-4555-8555-555555555555";

const SINGLE_COMMAND = {
  nodes: [
    { id: "t", type: "trigger", data: {} },
    { id: "cmd", type: "command", data: { label: "c", commandId: "x" } },
  ],
  edges: [{ id: "e1", source: "t", target: "cmd" }],
};

async function automation(
  owner: string,
  actor: string | null = null,
  workspaceId: string | null = WS
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into automations (id, workspace_id, created_by, agent_user_id, name, trigger_type, trigger_config, flow_definition, status, success_count, failure_count, run_count, version)
     values ($1, $2, $3, $4, $5, 'cron', '{}'::jsonb, $6::jsonb, 'active', 0, 0, 0, 1)`,
    [
      id,
      workspaceId,
      owner,
      actor,
      `rule-${id}`,
      JSON.stringify(SINGLE_COMMAND),
    ]
  );
  return id;
}

async function run(automationId: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into automation_runs (id, automation_id, workspace_id, triggered_by, trigger_payload, status, ai_dispatch_count, started_at)
     values ($1, $2, $3, 'system', '{}'::jsonb, 'running', 0, now())`,
    [id, automationId, WS]
  );
  return id;
}

const execute = (automationId: string, runId: string) =>
  handleAutomationExecute({
    data: {
      runId,
      automationId,
      workspaceId: WS,
      automationContext: {
        automationRunId: runId,
        automationId,
        chainDepth: 0,
      },
    } as never,
  });

const runRow = async (id: string) =>
  (
    await q<{ status: string; error_message: string | null }>(
      "select status, error_message from automation_runs where id = $1",
      [id]
    )
  ).rows[0]!;

const automationRow = async (id: string) =>
  (
    await q<{ status: string; error_message: string | null }>(
      "select status, error_message from automations where id = $1",
      [id]
    )
  ).rows[0]!;

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value as PgTable));
  }
}, 120_000);

beforeEach(async () => {
  h.commandCalls = 0;
  await h.client!.exec(
    "delete from events; delete from workspaces; delete from automations; delete from automation_runs; delete from automation_step_runs; delete from users; delete from workspace_members; delete from pod_members; delete from api_key_external_users; delete from api_keys;"
  );
  await q(
    `insert into users (id, email, user_type) values ($1, 'm@x.test', 'human'), ($2, 'l@x.test', 'human')`,
    [MEMBER, LEFT]
  );
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1, 'a@x.test', 'agent', $2)`,
    [LEFT_AGENT, LEFT]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'W', 'someone', '{}'::jsonb)`,
    [WS]
  );
  // MEMBER is in the space; LEFT was removed from it (no row).
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
    [randomUUID(), WS, MEMBER]
  );
});

describe("a run whose person left the space is refused (audit F9)", () => {
  it("the removed owner's automation runs no step; the run is blocked and the automation paused", async () => {
    const a = await automation(LEFT);
    const r = await run(a);

    await execute(a, r);

    expect(h.commandCalls).toBe(0);
    expect(await runRow(r)).toMatchObject({
      status: "blocked_by_policy",
      error_message: AUTOMATION_OWNER_LEFT_SPACE,
    });
    expect(await automationRow(a)).toMatchObject({
      status: "paused",
      error_message: AUTOMATION_OWNER_LEFT_SPACE,
    });
  });

  it("an agent-owned automation stops when the agent's person left", async () => {
    const a = await automation(LEFT_AGENT);
    const r = await run(a);

    await execute(a, r);

    expect(h.commandCalls).toBe(0);
    expect((await runRow(r)).status).toBe("blocked_by_policy");
  });

  it("CONTROL: a member's automation runs its step", async () => {
    const a = await automation(MEMBER);
    const r = await run(a);

    await execute(a, r);

    expect(h.commandCalls).toBe(1);
    expect((await runRow(r)).status).not.toBe("blocked_by_policy");
    expect((await automationRow(a)).status).toBe("active");
  });
});

/** What the removal door logs. */
const removed = (person: string) =>
  q(
    `insert into events (id, subject_type, subject_id, type, "timestamp", user_id, data)
       values ($1, 'workspaceMember', $2, 'workspaceMember.removeFromPod.completed', now(), 'an-admin', '{"errors":[]}')`,
    [randomUUID(), person]
  );

describe("an automation in no space runs while its person holds a place on the pod", () => {
  it.each([
    ["the person's", LEFT],
    ["their agent's", LEFT_AGENT],
  ])(
    "%s is paused with a reason once they were removed",
    async (_whose, owner) => {
      await removed(LEFT);
      const a = await automation(owner, null, null);
      const r = await run(a);

      await execute(a, r);

      expect(h.commandCalls).toBe(0);
      expect(await runRow(r)).toMatchObject({
        status: "blocked_by_policy",
        error_message: AUTOMATION_OWNER_LEFT_POD,
      });
      expect(await automationRow(a)).toMatchObject({
        status: "paused",
        error_message: AUTOMATION_OWNER_LEFT_POD,
      });
    }
  );

  it.each([
    ["between two seats", ""],
    [
      "a row stamped with no removal logged",
      `insert into pod_members (id, user_id, pod_role, removed_at) values (gen_random_uuid(), '${LEFT}', 'member', now());`,
    ],
    [
      "a guest of a project",
      `insert into projects (id, name, status) values ('66666666-6666-4666-8666-666666666666', 'P', 'active');
       insert into project_members (id, project_id, user_id, role) values (gen_random_uuid(), '66666666-6666-4666-8666-666666666666', '${LEFT}', 'guest');`,
    ],
  ])(
    "no place and no removal (%s): the run is skipped, and it starts again by itself",
    async (_why, state) => {
      await h.client!.exec(
        `delete from projects; delete from project_members; ${state}`
      );
      const a = await automation(LEFT, null, null);
      const r = await run(a);

      await execute(a, r);

      expect(h.commandCalls).toBe(0);
      expect(await runRow(r)).toMatchObject({
        status: "skipped",
        error_message: AUTOMATION_OWNER_OUT,
      });
      expect(await automationRow(a)).toEqual({
        status: "active",
        error_message: null,
      });

      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'viewer')`,
        [randomUUID(), WS, LEFT]
      );
      await execute(a, await run(a));
      expect(h.commandCalls).toBe(1);
    }
  );

  it("CONTROL: a member's runs its step", async () => {
    const a = await automation(MEMBER, null, null);
    const r = await run(a);

    await execute(a, r);

    expect(h.commandCalls).toBe(1);
    expect((await automationRow(a)).status).toBe("active");
  });
});

describe("a place that is no seat", () => {
  const holds = async (a: string) => {
    await execute(a, await run(a));
    return (await automationRow(a)).status === "active";
  };

  it("a space's named owner with no seat, until they are removed from the pod", async () => {
    const theirs = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, 'Theirs', $2, '{}'::jsonb)`,
      [theirs, LEFT]
    );
    const a = await automation(LEFT, null, theirs);
    expect(await holds(a)).toBe(true);
    // The name stays on a space nobody else owns; the removal is recorded.
    await q(
      `insert into pod_members (id, user_id, pod_role, removed_at) values ($1, $2, 'member', now())`,
      [randomUUID(), LEFT]
    );
    await removed(LEFT);
    expect(await holds(a)).toBe(false);
    expect(h.commandCalls).toBe(1);
  });

  it("an outside user of somebody's integration, in no space, while that person is in", async () => {
    const key = randomUUID();
    await q(
      `insert into api_keys (id, user_id, key_name, is_active) values ($1, $2, 'k', true)`,
      [key, MEMBER]
    );
    await q(
      `insert into api_key_external_users (id, parent_api_key_id, external_user_id, synap_user_id, metadata) values ($1, $2, 'x', $3, '{}')`,
      [randomUUID(), key, LEFT]
    );
    const a = await automation(LEFT, null, null);
    expect(await holds(a)).toBe(true);
    await q(`delete from workspace_members where user_id = $1`, [MEMBER]);
    // It does not run, and stays on: nobody removed the outside user.
    expect(await holds(a)).toBe(true);
    expect(h.commandCalls).toBe(1);
  });
});

describe("nothing is paused when nobody can tell", () => {
  it("a read that fails once is asked again in the same run", async () => {
    const a = await automation(MEMBER, null, null);
    const r = await run(a);
    await q(`alter table pod_members rename to pod_members_away`);
    const back = new Promise<void>((done, failed) =>
      setTimeout(
        () =>
          q(`alter table pod_members_away rename to pod_members`).then(
            () => done(),
            failed
          ),
        100
      )
    );
    await execute(a, r);
    await back;
    expect(h.commandCalls).toBe(1);
  });

  it.each([
    ["in no space", null, "pod_members"],
    ["in no space, the person unread", null, "users"],
    ["in a space", WS, "workspace_members"],
    ["in a space, the person unread", WS, "users"],
  ])(
    "%s: a failed read runs no step and pauses nothing",
    async (_where, workspaceId, table) => {
      const a = await automation(LEFT, null, workspaceId);
      const r = await run(a);
      await q(`alter table ${table} rename to ${table}_away`);
      try {
        await expect(execute(a, r)).rejects.toThrow();
      } finally {
        await q(`alter table ${table}_away rename to ${table}`);
      }
      expect(h.commandCalls).toBe(0);
      expect(await automationRow(a)).toEqual({
        status: "active",
        error_message: null,
      });
      // CONTROL: read again, the answer is a real no.
      await removed(LEFT);
      await execute(a, r);
      expect((await automationRow(a)).status).toBe("paused");
    }
  );

  it.each([
    ["an agent nobody owns", "nobodys-agent"],
    ["an owner who is no person of the pod", "system"],
  ])("%s stays on", async (_who, owner) => {
    await q(
      `insert into users (id, email, user_type) values ('nobodys-agent', 'n@x.test', 'agent')`
    );
    for (const workspaceId of [null, WS]) {
      const a = await automation(owner, null, workspaceId);
      await execute(a, await run(a));
      expect((await automationRow(a)).status).toBe("active");
    }
  });
});

describe("removing a member pauses what runs for them in that space", () => {
  it("pauses the person's active automations, their agents' included (owned by the person, the agent as actor), and nobody else's", async () => {
    const own = await automation(LEFT);
    const agents = await automation(LEFT, LEFT_AGENT);
    const others = await automation(MEMBER);

    const paused = await pauseAutomationsOfRemovedMember(db, {
      workspaceId: WS,
      userId: LEFT,
    });

    expect(paused).toBe(2);
    expect((await automationRow(own)).status).toBe("paused");
    expect((await automationRow(agents)).status).toBe("paused");
    expect((await automationRow(others)).status).toBe("active");
  });

  it("pauses what an agent acting for the person wrote, even when someone else owns it", async () => {
    // An agent MEMBER provisioned for LEFT: its key acts for LEFT.
    const forLeft = randomUUID();
    const forMember = randomUUID();
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1, 'f@x.test', 'agent', $3), ($2, 'g@x.test', 'agent', $3)`,
      [forLeft, forMember, MEMBER]
    );
    await q(
      `insert into api_keys (id, user_id, linked_user_id) values ($1, $2, $3), ($4, $5, $6)`,
      [randomUUID(), forLeft, LEFT, randomUUID(), forMember, MEMBER]
    );
    const written = await automation(MEMBER, forLeft);
    const untouched = await automation(MEMBER, forMember);

    await pauseAutomationsOfRemovedMember(db, {
      workspaceId: WS,
      userId: LEFT,
    });

    expect((await automationRow(written)).status).toBe("paused");
    expect((await automationRow(untouched)).status).toBe("active");
  });
});
