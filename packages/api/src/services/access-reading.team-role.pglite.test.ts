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
  db: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  h.db = db;
  return { ...actual, db, getDb: async () => db };
});

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { and, eq, personGrantOf, type db as database } from "@synap/database";
import { entities } from "@synap/database/schema";
import { personGrantReadClause } from "../access/grant-read.js";
import { listHolderAccess, loadHolderAccess } from "./access-reading.js";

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

  it("a role on a project that reads less there is said: only some of the records", async () => {
    const person = randomUUID();
    const project = randomUUID();
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      person,
      `${person}@x.test`,
    ]);
    await q(
      `insert into pod_members (user_id, pod_role) values ($1,'member')`,
      [person]
    );
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1,$2,'editor')`,
      [JOBS, person]
    );
    await q(
      `insert into projects (id, user_id, name, workspace_id) values ($1,$2,'Site',$3)`,
      [project, OWNER, JOBS]
    );
    const read = async () => {
      const { holders } = await listHolderAccess({
        viewerId: OWNER,
        kind: "member",
      });
      const listed = holders.find((x) => x.id === person)!;
      // Their own page says the same.
      const own = (
        await loadHolderAccess({ kind: "member", id: person }, person)
      ).reading;
      expect(own.sentence).toBe(listed.sentence);
      expect(own.areas).toEqual(listed.areas);
      return {
        sentence: listed.sentence,
        partial: Object.fromEntries(
          listed.areas.map((a) => [a.area, a.partial])
        ),
      };
    };
    const before = await read();
    expect(before.partial.records).toBe(false);

    const [role] = await q<{ id: string }>(
      `select id from grant_roles where name = 'Field worker'`
    );
    await q(
      `insert into project_members (id, project_id, user_id, role, team_role_id) values (gen_random_uuid(),$1,$2,'editor',$3)`,
      [project, person, role!.id]
    );
    const after = await read();
    expect(after.partial.records).toBe(true);
    // A project role does not answer for documents: their space's does.
    expect(after.partial.content).toBe(before.partial.content);
    expect(after.sentence).toContain("Less on some projects");
    // The server: a deal filed there is one they do not read.
    const grant = await personGrantOf(h.db as never, person);
    const deal = randomUUID();
    await q(
      `insert into entities (id, user_id, title, type, workspace_id, properties, system_data) values ($1,$2,'D','deal',$3,'{}'::jsonb,'{}'::jsonb)`,
      [deal, OWNER, JOBS]
    );
    const reads = async () =>
      (
        await (h.db as typeof database)
          .select({ id: entities.id })
          .from(entities)
          .where(
            and(
              eq(entities.id, deal),
              personGrantReadClause(entities, grant!, person)
            )
          )
      ).length;
    expect(await reads()).toBe(1);
    await q(
      `insert into relations (id, user_id, source_entity_id, target_entity_id, type, state) values (gen_random_uuid(),$1,$2,$3,'belongs_to_project','active')`,
      [OWNER, deal, project]
    );
    expect(await reads()).toBe(0);
  });

  describe("a limited role held at the pod", () => {
    const POD_ADMIN = randomUUID();
    const reading = async (
      podRole: "admin" | "member",
      permissions: string[]
    ) => {
      const person = randomUUID();
      const name = `Pod ${person}`;
      await q(
        `insert into users (id, email, user_type) values ($1,$2,'human')`,
        [person, `${person}@x.test`]
      );
      const [role] = await q<{ id: string }>(
        `insert into grant_roles (name, permissions, for_people, base, came_from)
         values ($1, $2::text[], true, $3, 'person') returning id`,
        [name, permissions, podRole === "admin" ? "admin" : "editor"]
      );
      await q(
        `insert into pod_members (user_id, pod_role, team_role_id) values ($1,$2,$3)`,
        [person, podRole, role!.id]
      );
      if (podRole === "admin")
        await q(
          `insert into workspace_members (workspace_id, user_id, role) values ($1,$2,'admin')`,
          [POD_ADMIN, person]
        );
      else
        await q(
          `insert into workspace_members (workspace_id, user_id, role) values ($1,$2,'editor')`,
          [JOBS, person]
        );
      const { holders } = await listHolderAccess({
        viewerId: OWNER,
        kind: "member",
      });
      const listed = holders.find((x) => x.id === person)!;
      const own = (
        await loadHolderAccess({ kind: "member", id: person }, person)
      ).reading;
      expect(own.sentence).toBe(listed.sentence);
      return {
        name,
        sentence: listed.sentence,
        records: listed.areas.find((a) => a.area === "records")!.level,
      };
    };
    beforeAll(async () => {
      await q(
        `insert into workspaces (id, name, system_slug, owner_id, settings) values ($1,'Pod admin','pod-admin',$2,'{}'::jsonb)`,
        [POD_ADMIN, OWNER]
      );
    });

    it("an admin reads as what it lists, never as Full", async () => {
      const admin = await reading("admin", [
        "entity.task.read",
        "facet.read",
        "document.delete",
      ]);
      expect(admin.records).toBe("see");
      // CONTROL: an admin whose role lists everything.
      expect((await reading("admin", ["*"])).records).toBe("full");
    });

    it("a member's page names it, and what it limits", async () => {
      const member = await reading("member", ["entity.task.read", "view.read"]);
      expect(member.sentence).toContain(
        `At the pod: ${member.name}, which limits`
      );
      expect(member.sentence).toMatch(/limits [^.]*views/);
      expect(member.sentence).not.toMatch(/limits [^.]*documents/);
      // Their seat in the space is still the space's.
      expect(member.records).toBe("change");
    });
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
