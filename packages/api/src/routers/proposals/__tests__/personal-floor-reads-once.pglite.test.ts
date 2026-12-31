/**
 * The personal rule of the lists (`personalRequestVisibleWhere`,
 * @synap/database) reads the users table a fixed number of times, however
 * many personal requests the inbox page or its count walks: the viewer and
 * their agents, and who has no person, are each a set read once, never one
 * lookup per row.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@synap/database", async (importOriginal) => {
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  const db = drizzle(client, { schema });
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    db,
    getDb: async () => db,
    pglite: client,
  };
});

import * as database from "@synap/database";
import {
  count,
  db,
  desc,
  personalRequestVisibleWhere,
  proposals,
} from "@synap/database";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";

const client = (
  database as unknown as {
    pglite: {
      exec: (sql: string) => Promise<unknown>;
      query: (
        sql: string,
        params?: unknown[]
      ) => Promise<{ rows: Array<Record<string, unknown>> }>;
    };
  }
).pglite;
const q = (sql: string, params?: unknown[]) => client.query(sql, params);

const ADMIN = randomUUID();
const MEMBER = randomUUID();
const PEOPLE = Array.from({ length: 10 }, () => randomUUID());
const AGENTS = PEOPLE.map(() => randomUUID());

type PlanNode = {
  "Relation Name"?: string;
  "Actual Loops"?: number;
  Plans?: PlanNode[];
};

/** How many times the plan read the users table, over all its nodes. */
function usersLoops(node: PlanNode): number {
  const own =
    node["Relation Name"] === "users" ? (node["Actual Loops"] ?? 0) : 0;
  return own + (node.Plans ?? []).reduce((n, p) => n + usersLoops(p), 0);
}

async function loopsOf(query: {
  toSQL: () => { sql: string; params: unknown[] };
}): Promise<number> {
  const { sql, params } = query.toSQL();
  const { rows } = await q(`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`, params);
  const plan = (rows[0]!["QUERY PLAN"] as Array<{ Plan: PlanNode }>)[0]!.Plan;
  return usersLoops(plan);
}

/** `n` personal requests, named for the people and their agents in turn. */
async function file(n: number) {
  await q(`delete from proposals`);
  await q(
    `insert into proposals (id, status, proposal_type, target_type, target_id, workspace_id, data, created_by, subject_user_id)
     select gen_random_uuid(), 'pending', 'update', 'entity', gen_random_uuid()::text, null,
       jsonb_build_object('actsWithAccountOf', case when g % 2 = 0 then p.person else p.agent end),
       p.person, p.person
     from generate_series(1, $1::int) g
     join (select row_number() over () - 1 as n, person, agent
           from unnest($2::text[], $3::text[]) as t(person, agent)) p
       on p.n = g % 10`,
    [n, PEOPLE, AGENTS]
  );
}

const page = (viewer: string) =>
  db
    .select({ id: proposals.id })
    .from(proposals)
    .where(personalRequestVisibleWhere(viewer))
    .orderBy(desc(proposals.createdAt))
    .limit(50);
const total = (viewer: string) =>
  db
    .select({ n: count() })
    .from(proposals)
    .where(personalRequestVisibleWhere(viewer));

beforeAll(async () => {
  await client.exec(pgliteAllTablesDdl());
  for (const id of [ADMIN, MEMBER, ...PEOPLE])
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@x.test`,
    ]);
  for (const [n, agent] of AGENTS.entries())
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1,$2,'agent',$3)`,
      [agent, `${agent}@x.test`, PEOPLE[n]]
    );
  const POD_ADMIN = randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, system_slug) values ($1,'Pod admin',$2,'pod-admin')`,
    [POD_ADMIN, ADMIN]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), POD_ADMIN, ADMIN]
  );
});

describe("the personal rule of the inbox reads the people once", () => {
  it.each([
    ["a person whose requests they are", () => PEOPLE[0]!],
    ["a member who has none", () => MEMBER],
    ["a pod admin", () => ADMIN],
  ])(
    "for %s, the page and its count read users as often over 400 requests as over 40",
    async (_who, viewer) => {
      const at: Record<number, number[]> = {};
      for (const n of [40, 400]) {
        await file(n);
        at[n] = [await loopsOf(page(viewer())), await loopsOf(total(viewer()))];
      }
      // The plan reads users at all (else the comparison proves nothing).
      expect(at[40]![0]! + at[40]![1]!).toBeGreaterThan(0);
      expect(at[400]).toEqual(at[40]);
      // The viewer's own (and their agents') are still theirs.
      if (viewer() === PEOPLE[0]) {
        const [{ n }] = (await total(viewer())) as Array<{ n: number }>;
        expect(Number(n)).toBe(40);
      }
    }
  );
});
