/**
 * An automation whose own flow starts a playbook (a `playbook_run` node) is in
 * that playbook's process: the automation write door keeps one
 * `playbook_automations` row per playbook it starts, role `starter`, so the
 * Process read (which reads only the join table, 0425) lists it under the
 * playbook instead of "outside any process" (automation cd806df5, 8 Dec 2026).
 *
 *   - create writes a starter row per playbook the flow starts (by id; a
 *     repeated node is one row);
 *   - an update that changes the flow adds and removes ONLY starter rows: a
 *     row another writer owns (an activator's, a hand-composed member) for
 *     the same automation is kept, role and all;
 *   - an update that leaves the flow out touches nothing;
 *   - a stale (unlocked) read of the stored flow never skips the heal: the
 *     by-table delete runs whatever the previous flow was;
 *   - delete removes the automation's starter rows (no FK on the soft link),
 *     never another role's.
 *   - a by-name node is stamped with its id at save, then filed like an id;
 *   - every flow save heals by the TABLE: a stray starter row (a lost race,
 *     an overwrite that skipped the door) the new flow does not name goes;
 *   - a retry on a stable id whose name another automation holds (the insert
 *     door answers with that survivor) files nothing on the survivor.
 *
 * NOT COVERED: two concurrent saves (the update runs its flow write and the
 * sync in one transaction, so the automation row's lock orders them; no test
 * here races two connections).
 *
 * Real: the automations router doors (`create`, `update`, `delete`), the flow
 * validator's playbook lookup through the access registry, `insertAutomation`,
 * `syncPlaybookRunStarters`. Tables: the whole schema (`pgliteSchemaDdl`).
 */
// No compiled start owns the automation under test: this file is not about the
// process-owns-starts guard (`automations.compiled-start-guard.pglite.test.ts`).
vi.mock("../services/playbooks/playbook-automation-links.js", async (orig) => ({
  ...(await orig<
    typeof import("../services/playbooks/playbook-automation-links.js")
  >()),
  readCompiledStartOwner: async () => null,
}));

import { beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});

vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});

vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

import type { Context } from "../types/context.js";
import { allSchemaTables, pgliteSchemaDdl } from "../__tests__/pglite-ddl.js";
import {
  automationsRouter,
  materializeAutomationForPrincipal,
} from "./automations.js";
import * as database from "@synap/database";

const PERSON = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const caller = () =>
  automationsRouter.createCaller({
    authenticated: true,
    userId: PERSON,
    workspaceId: null,
  } as unknown as Context);

async function playbook(name: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into playbooks (id, workspace_id, created_by, name, goal_template, status, stages) values ($1,null,$2,$3,'g','active','[]'::jsonb)`,
    [id, PERSON, name]
  );
  return id;
}

const runs = (...playbookIds: string[]) => ({
  nodes: playbookIds.map((playbookId, i) => ({
    id: `run-${i}`,
    type: "playbook_run",
    data: { playbookId },
  })),
  edges: [],
});

/** The automation's join rows, as `playbook id → role`. */
async function joinRows(automationId: string): Promise<Record<string, string>> {
  const { rows } = await q<{ playbook_id: string; role: string | null }>(
    `select playbook_id, role from playbook_automations where automation_id = $1`,
    [automationId]
  );
  return Object.fromEntries(
    rows.map((r) => [r.playbook_id, r.role ?? "(none)"])
  );
}

let P1 = "";
let P2 = "";
let P3 = "";
let P4 = "";

beforeEach(async () => {
  await h.client!.exec(`drop schema public cascade; create schema public;`);
  await h.client!.exec(pgliteSchemaDdl(allSchemaTables()));
  // The DDL helper emits no index; the door's ON CONFLICT needs this one.
  await h.client!.exec(
    `create unique index "idx_playbook_automations_unique" on "playbook_automations" ("playbook_id", "automation_id");`
  );
  // 0230's name index: a taken name makes the insert return the survivor.
  await h.client!.exec(
    `create unique index "automations_workspace_name_active_uq" on "automations" (coalesce(workspace_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name)) where status <> 'archived';`
  );
  await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
    PERSON,
    `${PERSON}@x.test`,
  ]);
  // A person reads pod-wide rows through their seat (`podReaderWhere`).
  await q(
    `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, 'member')`,
    [PERSON]
  );
  P1 = await playbook("Collecter les soirées");
  P2 = await playbook("Relancer");
  P3 = await playbook("Trier");
  P4 = await playbook("Publier");
});

async function create(flow: ReturnType<typeof runs>): Promise<string> {
  const out = await caller().create({
    name: `Starts ${randomUUID()}`,
    triggerType: "manual",
    triggerConfig: {},
    flowDefinition: flow,
  });
  expect(out).toMatchObject({ status: "created" });
  return (out as { id: string }).id;
}

describe("the automation write door keeps its starter rows", () => {
  it("create writes one starter row per playbook its flow starts", async () => {
    const id = await create(runs(P1, P2, P1));
    expect(await joinRows(id)).toEqual({ [P1]: "starter", [P2]: "starter" });
  });

  it("an update follows the flow, touching only starter rows", async () => {
    const id = await create(runs(P1, P2));
    // Other writers' rows for the same automation: an activator's and a
    // hand-composed member's.
    await q(
      `insert into playbook_automations (playbook_id, automation_id, role) values ($1,$3,'activator'), ($2,$3,null)`,
      [P3, P4, id]
    );

    await caller().update({ id, flowDefinition: runs(P1, P3) });

    expect(await joinRows(id)).toEqual({
      [P1]: "starter",
      [P3]: "activator",
      [P4]: "(none)",
    });

    // An update that leaves the flow out changes no row.
    await caller().update({ id, name: "Renamed" });
    expect(await joinRows(id)).toEqual({
      [P1]: "starter",
      [P3]: "activator",
      [P4]: "(none)",
    });
  });

  it("delete removes its starter rows and keeps another role's", async () => {
    const id = await create(runs(P1, P2));
    await q(
      `insert into playbook_automations (playbook_id, automation_id, role) values ($1,$2,'activator')`,
      [P3, id]
    );
    expect(await joinRows(id)).toEqual({
      [P1]: "starter",
      [P2]: "starter",
      [P3]: "activator",
    });

    await caller().delete({ id });

    expect(await joinRows(id)).toEqual({ [P3]: "activator" });
  });
  it("a by-name node is stamped with its id at save and gets its row", async () => {
    const out = await caller().create({
      name: "By name",
      triggerType: "manual",
      triggerConfig: {},
      flowDefinition: {
        nodes: [
          { id: "n", type: "playbook_run", data: { playbookName: "Relancer" } },
        ],
        edges: [],
      },
    });
    expect(await joinRows((out as { id: string }).id)).toEqual({
      [P2]: "starter",
    });
  });

  it("every save heals by the table: a stray starter row the flow does not name goes", async () => {
    const id = await create(runs(P1));
    // A row left by a write that skipped this door (a lost race, an
    // overwrite): the flow never named P4.
    await q(
      `insert into playbook_automations (playbook_id, automation_id, role) values ($1,$2,'starter')`,
      [P4, id]
    );
    await caller().update({ id, flowDefinition: runs(P1, P3) });
    expect(await joinRows(id)).toEqual({ [P1]: "starter", [P3]: "starter" });

    // A flow that starts no playbook any more takes every starter row away.
    await caller().update({ id, flowDefinition: runs() });
    expect(await joinRows(id)).toEqual({});
  });

  // The door reads the stored flow WITHOUT a lock, so "neither flow starts a
  // playbook" can be a stale read: a concurrent save may have added a starter
  // row after it. The by-table delete must still run in every case.
  describe("a stale `previous` still heals (review of #1746)", () => {
    const stray = (id: string) =>
      q(
        `insert into playbook_automations (playbook_id, automation_id, role) values ($1,$2,'starter')`,
        [P4, id]
      );

    it("the sync deletes a stray row when neither the new nor the previous flow starts a playbook", async () => {
      const id = await create(runs());
      await stray(id);
      await database.syncPlaybookRunStarters(
        await database.getDb(),
        id,
        runs(),
        runs()
      );
      expect(await joinRows(id)).toEqual({});
    });

    it("delete removes a stray starter row though the stored flow starts no playbook", async () => {
      const id = await create(runs());
      await stray(id);
      await caller().delete({ id });
      expect(await joinRows(id)).toEqual({});
    });

    it("an update of a flow that starts no playbook removes a stray starter row", async () => {
      const id = await create(runs());
      await stray(id);
      await caller().update({
        id,
        // A different flow that still starts no playbook (an extra key the
        // door keeps), so the update writes the flow.
        flowDefinition: {
          ...runs(),
          viewport: { x: 1, y: 1 },
        } as unknown as ReturnType<typeof runs>,
      });
      expect(await joinRows(id)).toEqual({});
    });
  });

  it("a retry on a stable id whose name is taken writes no row on the OTHER automation", async () => {
    const other = await create(runs());
    const { rows } = await q<{ name: string }>(
      `select name from automations where id = $1`,
      [other]
    );
    const mine = randomUUID();
    const got = await materializeAutomationForPrincipal({
      database: (await database.getDb()) as never,
      createdBy: PERSON,
      personApproved: true,
      approvedBy: PERSON,
      stableId: mine,
      definition: {
        name: rows[0]!.name,
        triggerType: "manual",
        triggerConfig: {},
        flowDefinition: runs(P1),
        source: "user",
      },
    });
    // The insert door answers with the survivor of the taken name...
    expect(got).toBe(other);
    // ...and this flow's playbook is not filed on it, nor on the id never written.
    expect(await joinRows(other)).toEqual({});
    expect(await joinRows(mine)).toEqual({});
  });
});
