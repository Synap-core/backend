/**
 * What runs by itself acts for the person who switched it on: the stored
 * answers of THEIR roles decide its writes on a record, read when it runs.
 * Every role and every governed act answers as the fixed table did; a changed
 * answer holds for the next run.
 *
 * Real: `decideAutomationWrite`, `verifyPermission`, the stored rows. Stubbed:
 * the agent ladder (it lets everything through), so what refuses is the role.
 */
import { describe, it, expect, vi, beforeAll, afterEach } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: (sql: string, params?: unknown[]) => Promise<unknown>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client, { schema }) };
});
vi.mock("@synap/database/agent-governance", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveAgentGovernanceDecision: async () => ({ decision: "not-agent" }),
}));

import { hasRolePermission, seatActOf, type UserRole } from "@synap/database";
import * as schema from "@synap/database/schema";
import {
  GATE_WRITE_DOORS,
  requiredPermissionFor,
} from "@synap/governance-policy";
import { pgliteTableDdl } from "@synap/database/testing/pglite-table-ddl";
import { decideAutomationWrite } from "../automation-governance.js";

const SPACE = randomUUID();
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);
const OWNERS = {} as Record<UserRole, string>;
const ROLES: UserRole[] = ["owner", "admin", "editor", "viewer"];

beforeAll(async () => {
  for (const table of [
    schema.users,
    schema.apiKeys,
    schema.workspaces,
    schema.workspaceMembers,
    schema.podMembers,
    schema.grantRoles,
  ])
    await h.client!.exec(pgliteTableDdl(table));
  // The built-in roles, as the migration writes them.
  const migration = readFileSync(
    new URL(
      "../../../../database/migrations/0585_role_answers.sql",
      import.meta.url
    ),
    "utf8"
  );
  await h.client!.exec(
    /INSERT INTO "grant_roles"[\s\S]*?;/.exec(migration)![0]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'Space', 'o', '{}')`,
    [SPACE]
  );
  for (const role of ROLES) {
    const id = randomUUID();
    OWNERS[role] = id;
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@x.test`]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), SPACE, id, role]
    );
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1, $2, 'member')`,
      [randomUUID(), id]
    );
  }
}, 120_000);

const decide = async (role: UserRole, subjectType: string, action: string) =>
  (
    await decideAutomationWrite({
      ownerId: OWNERS[role],
      workspaceId: SPACE,
      subjectType,
      action,
      data: {},
    } as Parameters<typeof decideAutomationWrite>[0])
  ).verdict;

const WRITES = Object.keys(GATE_WRITE_DOORS)
  .map((key) => key.split("/") as [string, string])
  .filter(([subjectType, action]) => seatActOf({ subjectType, action }));

describe("a run writes on a record as the role of the person it runs for", () => {
  afterEach(async () => {
    await q(
      `update grant_roles set answers = '{}' where held_as = 'pod:teammate'`
    );
  });

  it.each(ROLES)("%s: every act as before", async (role) => {
    expect(WRITES.length).toBeGreaterThan(5);
    for (const [subjectType, action] of WRITES)
      expect(
        (await decide(role, subjectType, action)) === "denied",
        `${subjectType}/${action}`
      ).toBe(!hasRolePermission(role, requiredPermissionFor(action)));
  });

  it("an answer changed for the pod holds for the next run", async () => {
    expect(await decide("editor", "entity", "update")).toBe("granted");
    await q(
      `update grant_roles set answers = '{"record.change": "never"}' where held_as = 'pod:teammate'`
    );
    expect(await decide("editor", "entity", "update")).toBe("denied");
    expect(await decide("editor", "entity", "create")).toBe("granted");
  });

  it("an answer that asks first is refused too: a run files no request yet", async () => {
    await q(
      `update grant_roles set answers = '{"record.change": "asks_first"}' where held_as = 'pod:teammate'`
    );
    expect(await decide("editor", "entity", "update")).toBe("denied");
  });
});
