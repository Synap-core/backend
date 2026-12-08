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
 *   - delete removes the automation's starter rows (no FK on the soft link),
 *     never another role's.
 *
 * Real: the automations router doors (`create`, `update`, `delete`), the flow
 * validator's playbook lookup through the access registry, `insertAutomation`,
 * `syncPlaybookRunStarters`. Tables: the whole schema (`pgliteSchemaDdl`).
 */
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
import { automationsRouter } from "./automations.js";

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
  await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
    PERSON,
    `${PERSON}@x.test`,
  ]);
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
});
