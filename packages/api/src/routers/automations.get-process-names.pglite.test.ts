/**
 * `automations.get` names the processes its steps start, in ONE read
 * (automation page, wave c9674a99, 19 Dec 2026: "we don't know what it runs").
 *
 *   - a `playbook_run` step's process the caller can read comes back with its
 *     name, once however many steps start it;
 *   - a process that no longer exists, one in a space the caller is not a
 *     member of, and a
 *     malformed id come back as nothing: the page says the process is gone,
 *     never a name the caller may not see;
 *   - a flow that starts no process reads no process.
 *
 * NOT COVERED: a failed names read (`processNames: null`); the read is one
 * floored `IN (...)` query with no seam to fail it here without mocking the
 * access layer itself.
 *
 * Real: the automations router `get`, the access registry's playbook floor.
 * Tables: the whole schema (`pgliteSchemaDdl`).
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
const OTHER = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const caller = () =>
  automationsRouter.createCaller({
    authenticated: true,
    userId: PERSON,
    workspaceId: null,
  } as unknown as Context);

async function playbook(
  name: string,
  owner = PERSON,
  workspaceId: string | null = null
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into playbooks (id, workspace_id, created_by, name, goal_template, status, stages) values ($1,$2,$3,$4,'g','active','[]'::jsonb)`,
    [id, workspaceId, owner, name]
  );
  return id;
}

/** A space only OTHER is a member of: its processes are not PERSON's to read. */
async function othersSpace(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Theirs',$2,'{}'::jsonb)`,
    [id, OTHER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, 'owner')`,
    [id, OTHER]
  );
  return id;
}

async function automation(flow: unknown): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into automations (id, created_by, workspace_id, name, flow_definition) values ($1,$2,null,$3,$4::jsonb)`,
    [id, PERSON, `auto ${id}`, JSON.stringify(flow)]
  );
  return id;
}

const runs = (...playbookIds: string[]) => ({
  nodes: [
    { id: "t", type: "trigger", data: {} },
    ...playbookIds.map((playbookId, i) => ({
      id: `run-${i}`,
      type: "playbook_run",
      data: { label: "Run process", playbookId, paramsMapping: {} },
    })),
  ],
  edges: [],
});

beforeEach(async () => {
  await h.client!.exec(`drop schema public cascade; create schema public;`);
  await h.client!.exec(pgliteSchemaDdl(allSchemaTables()));
  for (const id of [PERSON, OTHER]) {
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@x.test`,
    ]);
  }
  // A person reads pod-wide rows through their seat (`podReaderWhere`).
  await q(
    `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, 'member'), (gen_random_uuid(), $2, 'member')`,
    [PERSON, OTHER]
  );
});

describe("automations.get names the processes its steps start", () => {
  it("names a readable process once; a gone one, one in a space the caller is not in, and a malformed id name nothing", async () => {
    const mine = await playbook("Collecter les soirées de Bordeaux");
    const theirs = await playbook(
      "Their private process",
      OTHER,
      await othersSpace()
    );
    const id = await automation(
      runs(mine, mine, randomUUID(), theirs, "not-a-uuid")
    );
    const row = await caller().get({ id });
    expect(row.processNames).toEqual([
      { id: mine, name: "Collecter les soirées de Bordeaux" },
    ]);
    // The row itself is still the whole row.
    expect(row.id).toBe(id);
  });

  it("a flow that starts no process reads none", async () => {
    const id = await automation({
      nodes: [{ id: "t", type: "trigger", data: {} }],
      edges: [],
    });
    expect((await caller().get({ id })).processNames).toEqual([]);
  });
});
