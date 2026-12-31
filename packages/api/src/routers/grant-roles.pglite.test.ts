/**
 * grantRoles — the pod's reusable permission lists (pod-wide since 0505), the
 * lineage a key minted from one carries, and who holds each role.
 *
 * Through the REAL procedures on PGlite (every @synap/database table, then
 * the real 0505 migration on top: its constraints and unique name index).
 * The pod-admin gate is NOT stubbed (a real `pod-admin` space and
 * membership). Stubbed: the db handle, the key event spine, and the
 * governance gate (a human minting their own key is granted; the gate ladder
 * is pinned elsewhere).
 *
 * Pinned: CRUD round-trips the `GrantRole` shape (lifetime: days / never /
 * none) with scope and maker; every member sees the pod's roles, only a pod
 * admin writes them, an AGENT key never does (not even an admin's); a
 * malformed pattern stores nothing; same name = CONFLICT; a remaining
 * `person` role stays its owner's; a key minted with `roleId` records the
 * lineage; editing a role never changes a key made from it (copy-on-apply);
 * `holders` finds stored-role holders by lineage and preset holders by value,
 * live only, the whole pod for an admin and only their own for a member.
 */

import { describe, it, expect, beforeAll, vi } from "vitest";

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
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return {
    ...actual,
    db: h.db,
    getDb: async () => h.db,
    eventRepository: { append: async () => undefined },
    EventRepository: class {
      async append() {
        return undefined;
      }
    },
  };
});

vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: vi.fn(async () => ({ granted: true })),
}));

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { grantRolesRouter } from "./grant-roles.js";
import { apiKeysRouter } from "./api-keys.js";

const ALICE = "alice-roles"; // a pod admin
const BOB = "bob-roles"; // a member
const AGENT = "agent-of-bob";
const POD_ADMIN_SPACE = "00000000-0000-4000-8000-0000000000ad";

const MIGRATION_0505 = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../database/migrations/0505_grant_roles_pod_wide.sql"
  ),
  "utf8"
);

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = t.endsWith("[]")
      ? t
      : BASIC.test(t)
        ? t.replace(/\(.*\)/, "")
        : "text";
    const key = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const def =
      c.name === "usage_count"
        ? " default 0"
        : c.name === "created_at" || c.name === "updated_at"
          ? " default now()"
          : c.name === "is_active"
            ? " default true"
            : c.name === "never_expires"
              ? " default false"
              : c.name === "description" && cfg.name === "grant_roles"
                ? " default ''"
                : "";
    return `"${c.name}" ${type}${key}${def}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const roles = (userId: string, agentUserId?: string) =>
  grantRolesRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId,
    ...(agentUserId ? { agentUserId, apiKeyId: "k" } : {}),
  } as never);

const keys = (userId: string) =>
  apiKeysRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId,
  } as never);

const grantOf = async (keyId: string) =>
  (
    await h.client!.query<{ permissions: string[]; role_id: string | null }>(
      `select permissions, role_id from grants where api_key_id = $1`,
      [keyId]
    )
  ).rows;

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value));
  }
  // The real migration over the table: scope / owner checks, the name index.
  await h.client!.exec(MIGRATION_0505);
  await h.client!.exec(`
    insert into users (id, name, user_type) values
      ('${ALICE}', 'Alice', 'human'), ('${BOB}', 'Bob', 'human'),
      ('${AGENT}', 'Scout', 'agent');
    insert into workspaces (id, name, system_slug)
      values ('${POD_ADMIN_SPACE}', 'Pod admin', 'pod-admin');
    insert into workspace_members (workspace_id, user_id, role)
      values ('${POD_ADMIN_SPACE}', '${ALICE}', 'owner');
    -- The pod's roles are for its people: an account with no seat reads none.
    insert into pod_members (id, user_id, pod_role)
      values (gen_random_uuid(), '${ALICE}', 'owner'),
             (gen_random_uuid(), '${BOB}', 'member');
  `);
}, 120_000);

describe("grantRoles — the pod's roles", () => {
  it("a pod admin creates, lists and updates a role in the GrantRole shape", async () => {
    const made = await roles(ALICE).create({
      name: "Portfolio site",
      description: "Reads portfolio items",
      grant: { permissions: ["entity.portfolio.read"], expiresInDays: 30 },
    });
    expect(made).toMatchObject({
      name: "Portfolio site",
      stored: true,
      scope: "pod",
      createdBy: { id: ALICE, name: "Alice" },
      grant: { permissions: ["entity.portfolio.read"], expiresInDays: 30 },
    });

    const never = await roles(ALICE).create({
      name: "Forever reader",
      grant: { permissions: ["entity.*.read"], expiresInDays: null },
    });
    expect(
      (never.grant as { expiresInDays?: number | null }).expiresInDays
    ).toBeNull();
    const none = await roles(ALICE).create({
      name: "No lifetime",
      grant: { permissions: ["document.read"] },
    });
    expect("expiresInDays" in none.grant).toBe(false);

    const updated = await roles(ALICE).update({
      id: made.id,
      name: "Portfolio site",
      grant: { permissions: ["entity.portfolio.read", "document.read"] },
    });
    expect(updated.grant.permissions).toEqual([
      "entity.portfolio.read",
      "document.read",
    ]);
    expect((await roles(ALICE).list()).map((r) => r.name)).toEqual([
      "Forever reader",
      "No lifetime",
      "Portfolio site",
    ]);
  });

  it("every member sees the pod's roles", async () => {
    expect((await roles(BOB).list()).map((r) => r.name)).toEqual([
      "Forever reader",
      "No lifetime",
      "Portfolio site",
    ]);
  });

  it("only a pod admin creates, changes or archives one", async () => {
    // Read straight from the table: this test must not lean on `list`.
    const snapshot = async () =>
      (
        await h.client!.query<{
          id: string;
          name: string;
          permissions: string[];
          archived_at: unknown;
        }>(
          `select id, name, permissions, archived_at from grant_roles order by id`
        )
      ).rows;
    const before = await snapshot();
    const first = before[0]!;
    await expect(
      roles(BOB).create({ name: "mine", grant: { permissions: ["*"] } })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      roles(BOB).update({
        id: first.id,
        name: "hijack",
        grant: { permissions: ["*"] },
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(roles(BOB).archive({ id: first.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await snapshot()).toEqual(before);
  });

  it("an agent key reads the roles but writes none, even an admin's agent", async () => {
    const agent = roles(ALICE, "agent-of-alice");
    expect((await agent.list()).length).toBeGreaterThan(0);
    const [first] = await agent.list();
    await expect(
      agent.create({ name: "x", grant: { permissions: ["*"] } })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      agent.update({ id: first.id, name: "x", grant: { permissions: ["*"] } })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(agent.archive({ id: first.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("refuses a malformed pattern and stores nothing", async () => {
    const before = (await roles(ALICE).list()).length;
    await expect(
      roles(ALICE).create({
        name: "bad",
        grant: { permissions: ["Entity..read"] },
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await roles(ALICE).list()).length).toBe(before);
  });

  it("two active roles never share a name (case and spaces ignored)", async () => {
    await expect(
      roles(ALICE).create({
        name: "  portfolio SITE ",
        grant: { permissions: ["view.read"] },
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const [forever] = (await roles(ALICE).list()).filter(
      (r) => r.name === "Forever reader"
    );
    await expect(
      roles(ALICE).update({
        id: forever.id,
        name: "No lifetime",
        grant: { permissions: ["entity.*.read"] },
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("archives a role; its name is free again", async () => {
    const r = await roles(ALICE).create({
      name: "Temp",
      grant: { permissions: ["view.read"] },
    });
    await roles(ALICE).archive({ id: r.id });
    expect((await roles(BOB).list()).some((x) => x.id === r.id)).toBe(false);
    const again = await roles(ALICE).create({
      name: "Temp",
      grant: { permissions: ["view.read"] },
    });
    expect(again.id).not.toBe(r.id);
  });

  it("a remaining person role (pre-0505 shape) is seen by its owner only", async () => {
    const { rows } = await h.client!.query<{ id: string }>(
      `insert into grant_roles (scope, user_id, created_by, name, permissions)
       values ('person', '${BOB}', '${BOB}', 'Bob private', '{view.read}')
       returning id`
    );
    const id = rows[0]!.id;
    expect((await roles(BOB).list()).find((r) => r.id === id)).toMatchObject({
      scope: "person",
      createdBy: { id: BOB, name: "Bob" },
    });
    expect((await roles(ALICE).list()).some((r) => r.id === id)).toBe(false);
    // An admin cannot change a role they cannot see.
    await expect(
      roles(ALICE).update({ id, name: "x", grant: { permissions: ["*"] } })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("a key minted from a role records its lineage", () => {
  it("a member mints from a pod role and the key records grants.role_id", async () => {
    const role = await roles(ALICE).create({
      name: "Card site",
      grant: { permissions: ["entity.person.read"] },
    });
    const key = await keys(BOB).create({
      keyName: "card",
      scope: ["hub-protocol.read"],
      grant: { permissions: ["entity.person.read"], roleId: role.id },
    });
    expect(await grantOf(key.id)).toEqual([
      { permissions: ["entity.person.read"], role_id: role.id },
    ]);
  });

  it("someone else's private role id leaves no usable key", async () => {
    const bobs = (await roles(BOB).list()).find((r) => r.scope === "person")!;
    const before = (
      await h.client!.query<{ id: string }>(`select id from api_keys`)
    ).rows.map((r) => r.id);
    await expect(
      keys(ALICE).create({
        keyName: "borrowed",
        scope: ["hub-protocol.read"],
        grant: { permissions: ["view.read"], roleId: bobs.id },
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const fresh = (
      await h.client!.query<{ id: string; is_active: boolean }>(
        `select id, is_active from api_keys`
      )
    ).rows.filter((r) => !before.includes(r.id));
    expect(fresh.every((r) => r.is_active === false)).toBe(true);
  });

  it("editing a role never widens a key made from it (copy-on-apply)", async () => {
    const role = await roles(ALICE).create({
      name: "Narrow reader",
      grant: { permissions: ["document.read"] },
    });
    const key = await keys(BOB).create({
      keyName: "narrow",
      scope: ["hub-protocol.read"],
      grant: { permissions: ["document.read"], roleId: role.id },
    });
    const widened = await roles(ALICE).update({
      id: role.id,
      name: "Narrow reader",
      grant: { permissions: ["*"] },
    });
    expect(widened.grant.permissions).toEqual(["*"]);
    // The key keeps the copy it was minted with, and its lineage.
    expect(await grantOf(key.id)).toEqual([
      { permissions: ["document.read"], role_id: role.id },
    ]);
    // Archiving the role leaves the key's grant as it was, too.
    await roles(ALICE).archive({ id: role.id });
    expect(await grantOf(key.id)).toEqual([
      { permissions: ["document.read"], role_id: role.id },
    ]);
  });
});

describe("grantRoles.holders — who holds each role", () => {
  let cardRoleId: string;
  let bobPresetKey: string;
  let aliceKey: string;
  let aliceCardKey: string;

  beforeAll(async () => {
    cardRoleId = (await roles(ALICE).list()).find(
      (r) => r.name === "Card site"
    )!.id;
    // Bob's key with exactly the "Read-only site" preset's permissions.
    bobPresetKey = (
      await keys(BOB).create({
        keyName: "bob site",
        scope: ["hub-protocol.read"],
        grant: { permissions: ["entity.*.read", "document.read", "view.read"] },
      })
    ).id;
    // Alice's key with the same preset.
    aliceKey = (
      await keys(ALICE).create({
        keyName: "alice site",
        scope: ["hub-protocol.read"],
        grant: { permissions: ["view.read", "document.read", "entity.*.read"] },
      })
    ).id;
    // Alice's own key made from "Card site".
    aliceCardKey = (
      await keys(ALICE).create({
        keyName: "alice card",
        scope: ["hub-protocol.read"],
        grant: { permissions: ["entity.person.read"], roleId: cardRoleId },
      })
    ).id;
    // Bob's agent holds "Card site" through its own key (two keys, one holder).
    await h.client!.exec(`
      insert into api_keys (id, user_id, key_name, is_active, linked_user_id) values
        ('00000000-0000-4000-8000-00000000a001', '${AGENT}', 'scout 1', true, '${BOB}'),
        ('00000000-0000-4000-8000-00000000a002', '${AGENT}', 'scout 2', true, '${BOB}');
      insert into grants (api_key_id, principal_user_id, on_behalf_of, permissions, role_id, created_by) values
        ('00000000-0000-4000-8000-00000000a001', '${AGENT}', '${BOB}', '{entity.person.read}', '${cardRoleId}', '${BOB}'),
        ('00000000-0000-4000-8000-00000000a002', '${AGENT}', '${BOB}', '{entity.person.read}', '${cardRoleId}', '${BOB}');
    `);
  });

  const holdersOf = (
    res: Awaited<ReturnType<ReturnType<typeof roles>["holders"]>>,
    roleId: string
  ) => res.roles.find((r) => r.roleId === roleId)!;

  it("a stored role's holders come from lineage: the agent once, and the key", async () => {
    const res = await roles(ALICE).holders();
    const card = holdersOf(res, cardRoleId);
    expect(card.match).toBe("lineage");
    expect(card.stored).toBe(true);
    const agent = card.holders.find((x) => x.kind === "agent")!;
    expect(agent).toMatchObject({ id: AGENT, name: "Scout", onBehalfOf: BOB });
    expect([...agent.keyIds].sort()).toEqual([
      "00000000-0000-4000-8000-00000000a001",
      "00000000-0000-4000-8000-00000000a002",
    ]);
    expect(card.holders.filter((x) => x.kind === "agent")).toHaveLength(1);
    expect(
      card.holders.some((x) => x.kind === "key" && x.name === "card")
    ).toBe(true);
  });

  it("a preset's holders are matched by value, whatever the order of permissions", async () => {
    const site = holdersOf(await roles(ALICE).holders(), "read-only-site");
    expect(site).toMatchObject({ stored: false, match: "value" });
    expect(site.holders.map((x) => x.id).sort()).toEqual(
      [aliceKey, bobPresetKey].sort()
    );
  });

  it("a key minted from a stored role counts for that role only, even when it equals a preset", async () => {
    const twin = await roles(ALICE).create({
      name: "Site twin",
      grant: { permissions: ["entity.*.read", "document.read", "view.read"] },
    });
    const key = await keys(BOB).create({
      keyName: "twin key",
      scope: ["hub-protocol.read"],
      grant: {
        permissions: ["entity.*.read", "document.read", "view.read"],
        roleId: twin.id,
      },
    });
    const res = await roles(ALICE).holders();
    expect(holdersOf(res, twin.id).holders.map((x) => x.id)).toEqual([key.id]);
    expect(
      holdersOf(res, "read-only-site").holders.some((x) => x.id === key.id)
    ).toBe(false);
  });

  it("only live grants count: a revoked one leaves the list", async () => {
    await h.client!.query(
      `update grants set revoked_at = now() where api_key_id = '00000000-0000-4000-8000-00000000a002'`
    );
    const card = holdersOf(await roles(ALICE).holders(), cardRoleId);
    expect(card.holders.find((x) => x.kind === "agent")!.keyIds).toEqual([
      "00000000-0000-4000-8000-00000000a001",
    ]);
  });

  it("a pod admin sees the pod; a member sees only holders acting for them", async () => {
    const admin = await roles(ALICE).holders();
    expect(admin).toMatchObject({ canManage: true, scope: "pod" });
    expect(
      holdersOf(admin, cardRoleId).holders.some((x) => x.id === aliceCardKey)
    ).toBe(true);
    const member = await roles(BOB).holders();
    expect(member).toMatchObject({ canManage: false, scope: "mine" });
    // Alice's key holds the role, but Bob does not see it.
    const bobsCard = holdersOf(member, cardRoleId).holders;
    expect(bobsCard.length).toBeGreaterThan(0);
    expect(bobsCard.some((x) => x.id === aliceCardKey)).toBe(false);
    expect(
      member.roles.flatMap((r) => r.holders).every((x) => x.onBehalfOf === BOB)
    ).toBe(true);
    // An admin's agent key never manages roles.
    expect((await roles(ALICE, "agent-of-alice").holders()).canManage).toBe(
      false
    );
  });

  it("one role on request; presets first, then stored roles", async () => {
    const res = await roles(ALICE).holders({ roleId: cardRoleId });
    expect(res.roles.map((r) => r.roleId)).toEqual([cardRoleId]);
    const all = await roles(ALICE).holders();
    expect(all.roles.slice(0, 3).map((r) => r.stored)).toEqual([
      false,
      false,
      false,
    ]);
  });
});
