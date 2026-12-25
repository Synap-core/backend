/**
 * What the check before an install says of a type that stands in the way: how
 * many records it holds, and what names it, by name only what the reader may
 * see. It writes nothing. Real reads and the real access rules, on PGlite.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async clientPgModule() {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return {
        db: state.db,
        sql: {
          unsafe: async (text: string, params?: unknown[]) =>
            (await state.client!.query(text, params ?? [])).rows,
        },
        getDb: async () => state.db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});
vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { runWithGrant } from "@synap/database";
import { kindsInTheWaySay } from "./kinds-in-the-way.js";

const q = async <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
) => (await h.client!.query<T>(sql, params)).rows;
const [ANA, BOB, SPACE_A, SPACE_B, TYPE] = Array.from({ length: 5 }, () =>
  randomUUID()
);
const CONFLICT = {
  slug: "contact",
  existingKind: "kind",
  declaredKind: "role",
};

const automation = (
  space: string,
  by: string,
  name: string,
  on: string,
  status = "active"
) =>
  q(
    `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, status)
     values ($1, $2, $3, $4, 'event', $5, $6)`,
    [randomUUID(), space, by, name, on, status]
  );

beforeAll(async () => {
  await h.clientPgModule();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const [user, space] of [
    [ANA, SPACE_A],
    [BOB, SPACE_B],
  ]) {
    await q(`insert into users (id, email) values ($1, $2)`, [
      user,
      `${user}@x.test`,
    ]);
    await q(`insert into workspaces (id, owner_id, name) values ($1, $2, $3)`, [
      space,
      user,
      `Space of ${user}`,
    ]);
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
      [randomUUID(), space, user]
    );
  }
  await q(
    `insert into profiles (id, slug, display_name, scope, profile_kind, entity_scope, is_active)
     values ($1, 'contact', 'Contact', 'system', 'kind', 'pod', true)`,
    [TYPE]
  );
  for (const deleted of [null, null, new Date()])
    await q(
      `insert into entities (id, user_id, profile_id, type, title, deleted_at)
       values ($1, $2, $3, 'contact', 'Someone', $4)`,
      [randomUUID(), ANA, TYPE, deleted]
    );
}, 120_000);

describe("a type in the way of an install", () => {
  it("nothing names it: says so, with its live records", async () => {
    const [says] = await kindsInTheWaySay([CONFLICT], ANA!);
    expect(says).toContain('On this pod "contact" is a type of its own');
    expect(says).toContain("The type holds 2 records.");
    expect(says).toContain("No automation, playbook or view names it.");
  });

  it("lists what names it, and only counts what the reader cannot see", async () => {
    await automation(
      SPACE_A!,
      ANA!,
      "Welcome",
      '{"eventPattern":"entity.create.completed","profileSlug":"contact"}'
    );
    await automation(SPACE_A!, ANA!, "Other", '{"profileSlug":"deal"}');
    await automation(
      SPACE_B!,
      BOB!,
      "Private one",
      '{"profileSlug":"contact"}'
    );
    await q(
      `insert into views (id, workspace_id, user_id, name, type, category, scope_profile_ids)
       values ($1, $2, $3, 'My people', 'table', 'structured', array[$4::uuid])`,
      [randomUUID(), SPACE_A, ANA, TYPE]
    );
    await q(
      `insert into playbooks (id, workspace_id, created_by, name, goal_template)
       values ($1, $2, $3, 'Outreach', 'Find a contact at the company')`,
      [randomUUID(), SPACE_A, ANA]
    );
    const before = await q(`select * from profiles`);
    const [says] = await kindsInTheWaySay([CONFLICT], ANA!);
    expect(says).toContain(
      'automation "Welcome"; view "My people"; 1 more that you cannot see.'
    );
    for (const hidden of ["Private one", "Other", "Outreach"])
      expect(says).not.toContain(hidden);
    expect(await q(`select * from profiles`)).toEqual(before);
  });

  it("an archived automation or playbook never runs: it is not listed", async () => {
    const before = await kindsInTheWaySay([CONFLICT], ANA!);
    await automation(
      SPACE_A!,
      ANA!,
      "Old welcome",
      '{"profileSlug":"contact"}',
      "archived"
    );
    await q(
      `insert into playbooks (id, workspace_id, created_by, name, goal_template, subject_profile, status)
       values ($1, $2, $3, 'Old calls', 'Call', '{"slug":"contact"}', 'archived')`,
      [randomUUID(), SPACE_A, ANA]
    );
    expect(await kindsInTheWaySay([CONFLICT], ANA!)).toEqual(before);
  });

  it("another space's own type of the same slug is not the one in the way", async () => {
    const own = randomUUID();
    await q(
      `insert into profiles (id, slug, display_name, scope, workspace_id, user_id, profile_kind, entity_scope, is_active)
       values ($1, 'contact', 'Contact', 'workspace', $2, $3, 'kind', 'workspace', true)`,
      [own, SPACE_B, BOB]
    );
    for (let i = 0; i < 4; i++)
      await q(
        `insert into entities (id, user_id, workspace_id, profile_id, type, title)
         values ($1, $2, $3, $4, 'contact', 'Bob knows them')`,
        [randomUUID(), BOB, SPACE_B, own]
      );
    const [says] = await kindsInTheWaySay([CONFLICT], ANA!);
    expect(says).toContain("The type holds 2 records.");
    // Bob's automation says "contact" in his space: his own type, not this one.
    expect(says).toContain('automation "Welcome"; view "My people".');
    expect(says).not.toContain("cannot see");
  });

  it("a key that may not read the pod's part gets the sentence alone", async () => {
    const [says] = await runWithGrant(
      { scopes: [] } as unknown as Parameters<typeof runWithGrant>[0],
      () => kindsInTheWaySay([CONFLICT], ANA!)
    );
    expect(says).toContain('On this pod "contact" is a type of its own');
    expect(says).not.toContain("holds");
  });

  it("a read that fails is said, and the refusal stays", async () => {
    const [says] = await kindsInTheWaySay(
      [{ ...CONFLICT, slug: "nothing-here" }],
      ANA!
    );
    expect(says).toContain('On this pod "nothing-here" is a type of its own');
    expect(says).toContain("What the type holds could not be read.");
  });

  it("a type that was removed is said to be removed, not to be there", async () => {
    const [says] = await kindsInTheWaySay(
      [{ ...CONFLICT, retired: { at: "2026-12-25" } }],
      ANA!
    );
    expect(says).toBe(
      '"contact" was removed on this pod, and this package needs it. Nothing was installed.'
    );
  });
});
