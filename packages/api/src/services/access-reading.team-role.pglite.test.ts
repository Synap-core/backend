/**
 * The access reading ("who can do what", a person's "may do") names a member
 * by the TEAM ROLE each of their seats holds, the same role enforcement reads
 * (`rolesOfSeats` ← `roleOfSeat`), not by the seat's member role alone
 * (review #3080 M5). Through the REAL `listHolderAccess` on PGlite with every
 * @synap/database table and the real 0597 migration (its five default rows).
 *
 * Rows, each ruling out a wrong outcome:
 *  - a Field worker (editor base; records of one kind, documents to read) does
 *    NOT read as "Editor: change everything": its content area is See (its work
 *    area, which it does not name, follows its base), while a plain editor in the same space reads Change on
 *    both (NEGATIVE CONTROL: build the grants from `memberRolePermissions(role)`
 *    again, and the Field worker reads as the editor);
 *  - a plain editor (a default row) reads as its member role, as before;
 *  - the same person's two seats read each by the role it holds.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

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

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { listHolderAccess } from "./access-reading.js";

const M0597 = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../database/migrations/0597_team_roles.sql"
  ),
  "utf8"
);

const OWNER = randomUUID();
const FIELD = randomUUID();
const EDITOR = randomUUID();
const JOBS = randomUUID();
const SALES = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const levelsOf = async (userId: string, space: string) => {
  const { holders } = await listHolderAccess({
    viewerId: OWNER,
    kind: "member",
  });
  const holder = holders.find((x) => x.id === userId)!;
  return Object.fromEntries(
    holder.areas.map((a) => [
      a.area,
      // An area that holds nowhere in the space has no place there.
      a.placeLevels?.find((p) => JSON.stringify(p.place).includes(space))
        ?.level ?? "none",
    ])
  );
};

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(M0597);
  const fieldWorker = (
    await q<{ id: string }>(
      `insert into grant_roles (name, permissions, for_people, base, came_from)
       values ('Field worker', $1::text[], true, 'editor', 'person') returning id`,
      [
        [
          "entity.engagement.read",
          "entity.engagement.update",
          "document.read",
          "view.read",
          "relation.read",
          "library.read",
        ],
      ]
    )
  )[0]!.id;
  for (const id of [OWNER, FIELD, EDITOR])
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@x.test`,
    ]);
  for (const [id, name] of [
    [JOBS, "Jobs"],
    [SALES, "Sales"],
  ] as const)
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,$2,$3,'{}'::jsonb)`,
      [id, name, OWNER]
    );
  for (const [user, podRole] of [
    [OWNER, "owner"],
    [FIELD, "member"],
    [EDITOR, "member"],
  ] as const)
    await q(`insert into pod_members (user_id, pod_role) values ($1,$2)`, [
      user,
      podRole,
    ]);
  // FIELD holds the Field worker role in Jobs and a plain editor seat in Sales.
  for (const [ws, user, teamRole] of [
    [JOBS, FIELD, fieldWorker],
    [SALES, FIELD, null],
    [JOBS, EDITOR, null],
  ] as const)
    await q(
      `insert into workspace_members (workspace_id, user_id, role, team_role_id) values ($1,$2,'editor',$3)`,
      [ws, user, teamRole]
    );
}, 120_000);

describe("the access reading names the team role a seat holds", () => {
  it("a Field worker does not read as an Editor who changes everything", async () => {
    const field = await levelsOf(FIELD, JOBS);
    // An area the role does not name is not limited by it.
    expect(field.work).toBe("change");
    expect(field.content).toBe("see");
  });

  it("control: a plain editor in the same space reads Change on both", async () => {
    const editor = await levelsOf(EDITOR, JOBS);
    expect(editor.work).toBe("change");
    expect(editor.content).toBe("change");
  });

  it("the same person reads by the role each seat holds: Change in the space where they hold a plain editor seat", async () => {
    const field = await levelsOf(FIELD, SALES);
    expect(field.work).toBe("change");
    expect(field.content).toBe("change");
  });

  // Last: it edits the Editor row for the rest of the file.
  it("an edited default row reads as what it lists, as enforcement reads it", async () => {
    // An owner narrows Editor to seeing (within its seed, as the write door
    // allows): a plain editor then reads See, never Change.
    await q(
      // The edit is marked, as the write door marks it (`edited_at`).
      `update grant_roles set permissions = $1::text[], edited_at = now() where system_key = 'editor'`,
      [
        [
          "entity.*.read",
          "document.read",
          "view.read",
          "relation.read",
          "library.read",
        ],
      ]
    );
    const editor = await levelsOf(EDITOR, JOBS);
    // An area the role does not name is not limited by it.
    expect(editor.work).toBe("change");
    expect(editor.content).toBe("see");
  });
});
