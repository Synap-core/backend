/**
 * A role GIVEN and the same role EDITED at the same moment: one comes before
 * the other, never between its check and its write. Two real connections, so
 * it needs a real PostgreSQL (PGlite is one connection, and cannot show it):
 * it runs where DATABASE_URL answers, in a database of its own, and is skipped
 * elsewhere.
 *
 * The case has no valid outcome in which both succeed: the giver holds a
 * narrow role (they may not give the wide one), and the editor does not manage
 * the space it is given in (they may not widen it once it is held there).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const h = await vi.hoisted(async () => {
  const { default: postgres } = await import("postgres");
  const base = process.env.DATABASE_URL!;
  const name = `team_roles_${process.pid}_${Date.now()}`;
  const admin = postgres(base, { max: 1, connect_timeout: 3, onnotice() {} });
  const reachable = await admin
    .unsafe(`create database ${name}`)
    .then(() => true)
    .catch(() => false);
  if (!reachable) await admin.end({ timeout: 1 });
  const url = new URL(base);
  url.pathname = `/${name}`;
  const client = reachable
    ? postgres(url.toString(), { max: 8, onnotice() {} })
    : null;
  return { admin, client, name, reachable };
});
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  if (!h.client) return actual;
  const schema = await import("@synap/database/schema");
  const { drizzle } = await import("drizzle-orm/postgres-js");
  const db = drizzle(h.client, { schema });
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../utils/audit-log.js", () => ({ auditLog: vi.fn(async () => null) }));
vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn(async () => false),
}));

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { grantRolesRouter } from "../routers/grant-roles.js";

const OWNER = randomUUID();
const EDITOR = randomUUID(); // a pod admin with no seat in SPACE
const GIVER = randomUUID(); // an admin of SPACE on a narrow role
const POD_ADMIN = randomUUID();
const SPACE = randomUUID();
const NARROW = ["entity.job.read", "document.read", "document.delete"];
const ROUNDS = 25;

const q = (text: string, params: unknown[] = []) =>
  h.client!.unsafe(text, params as never[]);
const as = (userId: string) =>
  grantRolesRouter.createCaller({
    authenticated: true,
    userId,
    session: { id: "s" },
  } as never);

describe.skipIf(!h.reachable)("a role given and edited at once", () => {
  beforeAll(async () => {
    await h.client!.unsafe(pgliteAllTablesDdl());
    for (const id of [OWNER, EDITOR, GIVER])
      await q(
        `insert into users (id, email, name, user_type) values ($1, $2, 'P', 'human')`,
        [id, `${id}@x.test`]
      );
    for (const [id, slug] of [
      [POD_ADMIN, "pod-admin"],
      [SPACE, null],
    ])
      await q(
        `insert into workspaces (id, name, system_slug, owner_id, settings) values ($1, $1::text, $2, $3, '{}'::jsonb)`,
        [id, slug, OWNER]
      );
    for (const [space, who, role] of [
      [POD_ADMIN, OWNER, "owner"],
      [POD_ADMIN, EDITOR, "admin"],
      [SPACE, OWNER, "owner"],
    ])
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, $3)`,
        [space!, who!, role!]
      );
    const lead = await as(OWNER).create({
      name: "Lead",
      grant: { permissions: NARROW },
      forPeople: true,
    });
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role, team_role_id, invited_by) values (gen_random_uuid(), $1, $2, $3, $4, $5)`,
      [SPACE, GIVER, lead.base!, lead.id, OWNER]
    );
  });
  afterAll(async () => {
    await h.client!.end();
    await h.admin.unsafe(`drop database if exists ${h.name}`);
    await h.admin.end();
  });

  it("exactly one of the two goes through, every time", async () => {
    const outcomes: string[] = [];
    for (let i = 0; i < ROUNDS; i++) {
      const { id } = await as(OWNER).create({
        name: `Crew ${i}`,
        grant: { permissions: NARROW },
        forPeople: true,
      });
      const target = randomUUID();
      await q(
        `insert into users (id, email, name, user_type) values ($1, $2, 'T', 'human')`,
        [target, `${target}@x.test`]
      );
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role, invited_by) values (gen_random_uuid(), $1, $2, 'viewer', $3)`,
        [SPACE, target, OWNER]
      );
      const [given, edited] = await Promise.allSettled([
        as(GIVER).give({
          roleId: id,
          userId: target,
          at: { kind: "space", workspaceId: SPACE },
        }),
        as(EDITOR).update({
          id,
          name: `Crew ${i}`,
          grant: { permissions: [...NARROW, "entity.deal.read"] },
        }),
      ]);
      outcomes.push(`${given.status}/${edited.status}`);
      // A refusal is the check's own, never a broken write.
      for (const r of [given, edited])
        if (r.status === "rejected")
          expect(r.reason).toMatchObject({ code: "FORBIDDEN" });
    }
    expect(outcomes.filter((o) => o === "fulfilled/fulfilled")).toEqual([]);
    expect(outcomes.filter((o) => o === "rejected/rejected")).toEqual([]);
    expect(outcomes).toHaveLength(ROUNDS);
  });
});
