/**
 * A start a playbook's activator compiled is written on the PROCESS (process
 * owns its starts, step 1): the automation doors refuse to edit it and name
 * the playbook; a status move (pause, activate) stays open. tRPC
 * `automations.update` is the ONE door
 * under Hub REST PATCH, `synap_update_automation` and the CLI (each calls this
 * router), so one guard covers them. The compile pass writes through the same
 * router as `governedByParentWrite: "rule.update"` and must still pass.
 *
 * Real: the automations router doors, `readCompiledStartOwner`. Tables:
 * derived DDL of users, automations, playbooks, playbook_automations.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, {
    schema: {
      automations: actual.automations as never,
      users: actual.users as never,
      playbooks: actual.playbooks as never,
      playbookAutomations: actual.playbookAutomations as never,
    },
  });
  return { ...actual, db: h.db, getDb: async () => h.db };
});

vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});

vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

import * as database from "@synap/database";
import { pgliteSchemaDdl } from "../__tests__/pglite-ddl.js";
import { automationsRouter } from "./automations.js";
import type { Context } from "../types/context.js";

const PERSON = "11111111-1111-4111-8111-111111111111";
const PLAYBOOK = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const AUTOMATION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
function caller(userId: string) {
  return automationsRouter.createCaller({
    authenticated: true,
    userId,
    workspaceId: null,
  } as unknown as Context);
}

async function automationRow(): Promise<{ status: string; name: string }> {
  const { rows } = await h.client!.query<{ status: string; name: string }>(
    `select status, name from automations where id = $1`,
    [AUTOMATION]
  );
  return rows[0]!;
}

beforeAll(async () => {
  await h.client!.exec(
    pgliteSchemaDdl([
      database.users,
      database.automations,
      database.podMembers,
      database.playbooks,
      database.playbookAutomations,
      database.waits,
      database.events,
      database.eventOutbox,
    ])
  );
  await h.client!.query(
    `insert into users (id, email, user_type) values ($1, $2, 'human')`,
    [PERSON, `${PERSON}@pod.test`]
  );
  await h.client!.query(
    `insert into playbooks (id, name, created_by) values ($1, 'Weekly review', $2)`,
    [PLAYBOOK, PERSON]
  );
});

async function seed(role: string | null, status = "active") {
  await h.client!.exec(
    `delete from automations; delete from playbook_automations;`
  );
  await h.client!.query(
    `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status, state, metadata)
     values ($1, null, $2, 'Start weekly', 'manual', '{}', '{"nodes":[],"edges":[]}', $3, '{}', '{}')`,
    [AUTOMATION, PERSON, status]
  );
  if (role) {
    await h.client!.query(
      `insert into playbook_automations (playbook_id, automation_id, role) values ($1, $2, $3)`,
      [PLAYBOOK, AUTOMATION, role]
    );
  }
}

const refused = (p: Promise<unknown>) =>
  expect(p).rejects.toMatchObject({
    code: "PRECONDITION_FAILED",
    message: expect.stringContaining("Weekly review"),
  });

describe("a schedule's Wait follows the router's doors", () => {
  const waiting = async () =>
    (
      await h.client!.query<{ slot: string }>(
        `select "then"->'params'->>'slot' as slot from waits where subject_id = $1 and state = 'waiting'`,
        [AUTOMATION]
      )
    ).rows.map((w) => w.slot);
  const slot = async () =>
    (
      await h.client!.query<{ next_run_at: Date | null }>(
        `select next_run_at from automations where id = $1`,
        [AUTOMATION]
      )
    ).rows[0]!.next_run_at?.toISOString();

  it("activate and update arm the next slot, an edit moves it, pause and archive leave nothing", async () => {
    await seed(null, "paused");
    await h.client!.exec(
      `update automations set trigger_type = 'cron', trigger_config = '{"expression":"0 9 * * *","timezone":"UTC"}'`
    );
    const me = caller(PERSON);

    await me.activate({ id: AUTOMATION });
    const first = await slot();
    expect(await waiting()).toEqual([first]);

    await me.update({
      id: AUTOMATION,
      triggerConfig: { expression: "30 17 * * *", timezone: "UTC" },
    });
    const edited = await slot();
    expect(edited).toMatch(/T17:30:00/);
    expect(await waiting()).toEqual([edited]);

    await me.pause({ id: AUTOMATION });
    expect(await waiting()).toEqual([]);

    await me.update({ id: AUTOMATION, status: "active" });
    expect(await waiting()).toEqual([edited]);

    // Paused past its slot: an update restarts it as activate does.
    await me.pause({ id: AUTOMATION });
    await h.client!.exec(
      `update automations set next_run_at = '2026-01-05T17:30:00Z'`
    );
    await me.update({ id: AUTOMATION, status: "active" });
    expect(await waiting()).toEqual([edited]);

    await me.archive({ id: AUTOMATION });
    expect(await waiting()).toEqual([]);
  });
});

describe("an automation a playbook activator compiled is edited on the process", () => {
  for (const role of ["activator", "link"]) {
    it(`refuses a content edit of a "${role}" start, naming the process`, async () => {
      await seed(role, "active");
      for (const change of [
        { name: "Renamed" },
        { description: "x" },
        { triggerType: "manual" as const },
        { triggerConfig: {} },
        { flowDefinition: { nodes: [], edges: [] } },
        { metadata: { a: 1 } },
      ]) {
        await refused(caller(PERSON).update({ id: AUTOMATION, ...change }));
      }
      expect(await automationRow()).toEqual({
        status: "active",
        name: "Start weekly",
      });
    });

    it(`still lets "${role}" start be paused and turned on`, async () => {
      await seed(role, "active");
      await caller(PERSON).pause({ id: AUTOMATION });
      expect((await automationRow()).status).toBe("paused");
      await caller(PERSON).activate({ id: AUTOMATION });
      expect((await automationRow()).status).toBe("active");
      await caller(PERSON).update({ id: AUTOMATION, status: "paused" });
      expect((await automationRow()).status).toBe("paused");
    });
  }

  it("the compile pass (governedByParentWrite rule.update) still writes it", async () => {
    await seed("activator");
    const compile = automationsRouter.createCaller({
      authenticated: true,
      userId: PERSON,
      workspaceId: null,
      governedByParentWrite: "rule.update",
    } as unknown as Context);
    await compile.update({ id: AUTOMATION, name: "Compiled name" });
    expect((await automationRow()).name).toBe("Compiled name");
  });

  it("leaves a hand-written starter, a flow and an unlinked automation editable", async () => {
    for (const role of ["starter", "flow", null]) {
      await seed(role, "active");
      await caller(PERSON).update({ id: AUTOMATION, name: "Edited" });
      await caller(PERSON).pause({ id: AUTOMATION });
      const row = await automationRow();
      expect(row).toEqual({ status: "paused", name: "Edited" });
    }
  });
});
