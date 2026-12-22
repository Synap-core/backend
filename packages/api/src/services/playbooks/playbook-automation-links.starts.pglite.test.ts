/**
 * `readStartsProcessFor`: which process each automation of a page starts, in
 * ONE grouped read. Real SQL (pglite); tables from derived DDL.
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

import * as database from "@synap/database";
import { pgliteSchemaDdl } from "../../__tests__/pglite-ddl.js";
import { readStartsProcessFor } from "./playbook-automation-links.js";

const PERSON = "11111111-1111-4111-8111-111111111111";
const PB_A = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PB_B = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const id = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-00000000000${n}`;
// 1 activator, 2 link, 3 starter, 4 flow (not a start), 5 plain, 6 starter+activator
const AUTOMATIONS = [1, 2, 3, 4, 5, 6].map(id);

beforeAll(async () => {
  await h.client!.exec(
    pgliteSchemaDdl([
      database.users,
      database.automations,
      database.playbooks,
      database.playbookAutomations,
    ])
  );
  await h.client!.query(
    `insert into users (id, email, user_type) values ($1, $2, 'human')`,
    [PERSON, `${PERSON}@pod.test`]
  );
  for (const [pb, name] of [
    [PB_A, "Weekly review"],
    [PB_B, "Collecter"],
  ]) {
    await h.client!.query(
      `insert into playbooks (id, name, created_by) values ($1, $2, $3)`,
      [pb, name, PERSON]
    );
  }
  for (const a of AUTOMATIONS) {
    await h.client!.query(
      `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status, state, metadata)
       values ($1, null, $2, 'x', 'manual', '{}', '{"nodes":[],"edges":[]}', 'active', '{}', '{}')`,
      [a, PERSON]
    );
  }
  const link = (a: number, pb: string, role: string) =>
    h.client!.query(
      `insert into playbook_automations (playbook_id, automation_id, role) values ($1, $2, $3)`,
      [pb, id(a), role]
    );
  await link(1, PB_A, "activator");
  await link(2, PB_B, "link");
  await link(3, PB_A, "starter");
  await link(4, PB_A, "flow");
  // a hand-written starter of B on an automation that A also compiled
  await link(6, PB_B, "starter");
  await link(6, PB_A, "activator");
});

describe("readStartsProcessFor", () => {
  it("answers every start in ONE select, with its role", async () => {
    let selects = 0;
    const counting = {
      select: (...a: unknown[]) => {
        selects++;
        return (h.db as { select: (...x: unknown[]) => unknown }).select(...a);
      },
    };
    const got = await readStartsProcessFor(counting as never, AUTOMATIONS);
    expect(selects).toBe(1);
    expect(got.get(id(1))).toEqual({
      playbookId: PB_A,
      playbookName: "Weekly review",
      role: "activator",
    });
    expect(got.get(id(2))).toMatchObject({
      playbookName: "Collecter",
      role: "link",
    });
    expect(got.get(id(3))).toMatchObject({ role: "starter" });
  });

  it("has no entry for a flow link or a plain automation", async () => {
    const got = await readStartsProcessFor(h.db as never, AUTOMATIONS);
    expect(got.has(id(4))).toBe(false);
    expect(got.has(id(5))).toBe(false);
  });

  it("a compiled start outranks a hand-written starter", async () => {
    const got = await readStartsProcessFor(h.db as never, AUTOMATIONS);
    expect(got.get(id(6))).toMatchObject({
      playbookId: PB_A,
      role: "activator",
    });
  });

  it("reads nothing for no ids", async () => {
    const select = vi.fn();
    expect((await readStartsProcessFor({ select } as never, [])).size).toBe(0);
    expect(select).not.toHaveBeenCalled();
  });
});
