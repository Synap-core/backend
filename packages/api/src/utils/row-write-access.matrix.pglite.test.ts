/**
 * The identity match's "may change directly" (`mayWriteRow`, @synap/database)
 * answers what the api's write floor (`assertWorkspaceWrite`) answers, for
 * every seat a person can hold and every owner a pod-wide row can have. The
 * day the floor answers differently (a team role, a new seat), this goes red
 * and the verdict follows it.
 *
 * NEGATIVE CONTROL: let `rowWriteRefusal` admit a viewer and the viewer row
 * fails.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});

import { mayWriteRow, db as pgDb } from "@synap/database";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { assertWorkspaceWrite } from "./workspace-write-access.js";

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const ANA = randomUUID();
const BEN = randomUUID();
const ANAS_AGENT = randomUUID();
const SEATS = ["owner", "admin", "editor", "member", "viewer"] as const;
const spaceOf = new Map<string, string>();
const UNSEATED_OWN = randomUUID();
const UNSEATED_OTHER = randomUUID();

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, user_type) values ($1, 'a@x.test', 'human'), ($2, 'b@x.test', 'human')`,
    [ANA, BEN]
  );
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1, 'agent@x.test', 'agent', $2)`,
    [ANAS_AGENT, ANA]
  );
  for (const role of SEATS) {
    const id = randomUUID();
    spaceOf.set(role, id);
    await q(`insert into workspaces (id, name, owner_id) values ($1, $2, $3)`, [
      id,
      role,
      BEN,
    ]);
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, $3)`,
      [id, ANA, role]
    );
  }
  await q(
    `insert into workspaces (id, name, owner_id) values ($1, 'mine', $2), ($3, 'theirs', $4)`,
    [UNSEATED_OWN, ANA, UNSEATED_OTHER, BEN]
  );
}, 120_000);

const floorSays = (row: Parameters<typeof mayWriteRow>[2]) =>
  assertWorkspaceWrite(pgDb, ANA, row).then(
    () => true,
    () => false
  );

describe("may change directly = the api's write floor", () => {
  it.each(SEATS)("a %s seat in the record's space", async (role) => {
    const row = { workspaceId: spaceOf.get(role)!, ownerId: BEN };
    expect(await mayWriteRow(pgDb, ANA, row)).toBe(await floorSays(row));
  });

  it.each([
    ["no seat, her space", () => UNSEATED_OWN],
    ["no seat, another's space", () => UNSEATED_OTHER],
  ])("%s", async (_name, space) => {
    const row = { workspaceId: space(), ownerId: BEN };
    expect(await mayWriteRow(pgDb, ANA, row)).toBe(await floorSays(row));
  });

  it.each([
    ["her own", () => ANA],
    ["another's", () => BEN],
    ["her agent's", () => ANAS_AGENT],
    ["nobody's", () => null],
  ])("a record in no space, %s", async (_name, owner) => {
    const row = { workspaceId: null, ownerId: owner() };
    expect(await mayWriteRow(pgDb, ANA, row)).toBe(await floorSays(row));
  });

  it("a system-managed row", async () => {
    const row = { workspaceId: null };
    expect(await mayWriteRow(pgDb, ANA, row)).toBe(await floorSays(row));
  });

  it("the matrix is not vacuous: some rows are writable, some are not", async () => {
    const answers = await Promise.all(
      SEATS.map((role) =>
        mayWriteRow(pgDb, ANA, {
          workspaceId: spaceOf.get(role)!,
          ownerId: BEN,
        })
      )
    );
    expect(answers).toContain(true);
    expect(answers).toContain(false);
  });
});
