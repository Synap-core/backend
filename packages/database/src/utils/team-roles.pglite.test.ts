/**
 * Team roles on real Postgres (PGlite, the real 0307 + 0505 + 0597
 * migrations): the read (`teamRoleOf`, `roleAnswerOf`) and the one write door
 * (`GrantRoleRepository`). Reachability, not shape: every assertion is what
 * the read answers for a person at a place after a real write.
 *
 *  - nearest seat wins: project, then space, then pod; a seat that points
 *    nowhere holds the system row of its role;
 *  - a pointer whose role no longer matches the seat's role (another door
 *    changed the seat) is not honoured: the seat holds its system row;
 *  - a role's base is derived on save;
 *  - a custom role's answer reaches only the people who hold it (NEGATIVE
 *    CONTROL below: key the answer by the seat's member role instead of the
 *    role's id and the Editor case goes red);
 *  - a default row's answer reaches everyone on it; the Owner row has none;
 *  - a change of base rewrites the holders' seats, and is refused where a
 *    seat cannot carry it;
 *  - giving a role: refused for an owner seat, a guest, the Owner row, and a
 *    change of who is a pod admin; a held role is not archived.
 */
import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import * as schema from "../schema/index.js";
import {
  GrantRoleRepository,
  TeamRoleRefusal,
} from "../repositories/grant-role-repository.js";
import { HIDDEN_FIELDS } from "@synap-core/types/grants";
import {
  fieldsHiddenByAnyRole,
  personGrantOf,
  roleAnswerOf,
  teamRoleOf,
  teamRoleWriteRefusal,
  viewerMaskOf,
} from "./team-roles.js";
import { pgliteTableDdl } from "../testing/pglite-table-ddl.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, `../../migrations/${f}`), "utf8");

let pg: PGlite;
let db: any;
let repo: GrantRoleRepository;

const ADMIN = "admin-person";
const ANA = "ana-holds-crew"; // holds the custom role
const BEN = "ben-plain-editor"; // an editor with no team role
const OLA = "ola-owner";
const GIL = "gil-guest";
const SPACE = "00000000-0000-4000-8000-0000000000a1";
const OTHER = "00000000-0000-4000-8000-0000000000a2";
const PROJECT = "00000000-0000-4000-8000-0000000000b1";

const q = (sql: string, params?: unknown[]) => pg.query(sql, params);

async function seat(
  table: "workspace_members" | "project_members",
  place: string,
  userId: string,
  role: string,
  teamRoleId: string | null = null
) {
  const col = table === "workspace_members" ? "workspace_id" : "project_id";
  await q(
    `INSERT INTO ${table} (${col}, user_id, role, team_role_id) VALUES ($1, $2, $3, $4)`,
    [place, userId, role, teamRoleId]
  );
}

const crewInput = {
  name: "Crew",
  permissions: ["entity.job.read", "entity.job.create", "entity.job.update"],
  forPeople: true,
  acts: { "record.delete": "never" as const },
};

beforeAll(async () => {
  pg = new PGlite();
  // The tables from the schema (the shared helper); grant_roles from its
  // real migrations, so its checks and indexes are the pod's.
  for (const table of [
    schema.users,
    schema.apiKeys,
    schema.grants,
    schema.workspaceMembers,
    schema.projectMembers,
    schema.podMembers,
    schema.workspaces,
    schema.projects,
  ])
    await pg.exec(pgliteTableDdl(table));
  await pg.exec(read("0307_grant_roles.sql"));
  await pg.exec(
    `ALTER TABLE "grant_roles" ADD COLUMN IF NOT EXISTS "uses" text[];`
  );
  await pg.exec(read("0505_grant_roles_pod_wide.sql"));
  await pg.exec(read("0597_team_roles.sql"));
  await pg.exec(read("0607_default_role_edits.sql"));
  for (const u of [ADMIN, ANA, BEN, OLA, GIL])
    await q(`INSERT INTO users (id) VALUES ($1)`, [u]);
  db = drizzle(pg, { schema });
  repo = new GrantRoleRepository(db);
}, 60_000);

beforeEach(async () => {
  await pg.exec(`
    DELETE FROM workspace_members; DELETE FROM project_members; DELETE FROM pod_members;
    DELETE FROM grant_roles WHERE system_key IS NULL;
    UPDATE grant_roles SET acts = '{}'::jsonb;
  `);
});

describe("a team role's base is derived on save", () => {
  it("a role that changes jobs sits on Editor; one that only reads, on Viewer", async () => {
    const crew = await repo.create(ADMIN, crewInput);
    expect(crew.base).toBe("editor");
    expect(crew.forPeople).toBe(true);
    expect(crew.cameFrom).toBe("person");
    const reader = await repo.create(ADMIN, {
      name: "Reader",
      permissions: ["entity.job.read"],
      forPeople: true,
    });
    expect(reader.base).toBe("viewer");
    const key = await repo.create(ADMIN, {
      name: "Key role",
      permissions: ["entity.job.read"],
    });
    expect(key.forPeople).toBe(false);
    expect(key.base).toBeNull();
  });

  it("acts name only an act a check reads, with a known answer; a key role has none", async () => {
    await expect(
      repo.create(ADMIN, {
        ...crewInput,
        name: "Bad act",
        acts: { "record.merge": "never" },
      })
    ).rejects.toBeInstanceOf(TeamRoleRefusal);
    await expect(
      repo.create(ADMIN, {
        ...crewInput,
        name: "Bad answer",
        acts: { "record.delete": "maybe" as never },
      })
    ).rejects.toBeInstanceOf(TeamRoleRefusal);
    await expect(
      repo.create(ADMIN, {
        name: "Key with acts",
        permissions: ["entity.job.read"],
        acts: { "record.delete": "never" },
      })
    ).rejects.toBeInstanceOf(TeamRoleRefusal);
  });
});

describe("a role never answers looser than its base can carry", () => {
  const rowOf = async (key: string) =>
    (
      await db
        .select()
        .from(schema.grantRoles)
        .where(eq(schema.grantRoles.systemKey, key))
    )[0];

  it("setActs refuses a goes-ahead deletion on the Viewer and Member rows, accepts it on Editor; interaction acts go ahead on a viewer base", async () => {
    const refused = (p: Promise<unknown>) =>
      expect(p).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await refused(
      repo.setActs((await rowOf("viewer")).id, {
        "record.delete": "goes_ahead",
      })
    );
    await refused(
      repo.setActs((await rowOf("member")).id, {
        "record.delete": "goes_ahead",
      })
    );
    // Nothing was stored.
    expect((await rowOf("viewer")).acts).toEqual({});
    // A viewer never deletes: even asking first is past its base.
    await refused(
      repo.setActs((await rowOf("viewer")).id, {
        "record.delete": "asks_first",
      })
    );
    await expect(
      repo.setActs((await rowOf("viewer")).id, {
        "record.delete": "never",
        "comment.create": "goes_ahead",
      })
    ).resolves.toMatchObject({ acts: { "comment.create": "goes_ahead" } });
    await expect(
      repo.setActs((await rowOf("editor")).id, {
        "record.delete": "goes_ahead",
      })
    ).resolves.toMatchObject({ acts: { "record.delete": "goes_ahead" } });
  });

  it("approving is yes or no: asks_first is refused, never is stored, a viewer base cannot go ahead", async () => {
    const refused = (p: Promise<unknown>) =>
      expect(p).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await refused(
      repo.setActs((await rowOf("editor")).id, {
        "proposal.approve": "asks_first",
      })
    );
    await refused(
      repo.setActs((await rowOf("viewer")).id, {
        "proposal.approve": "goes_ahead",
      })
    );
    await expect(
      repo.setActs((await rowOf("editor")).id, {
        "proposal.approve": "never",
      })
    ).resolves.toMatchObject({ acts: { "proposal.approve": "never" } });
    await repo.setActs((await rowOf("editor")).id, {
      "record.delete": "asks_first",
    });
  });

  it("create and update refuse it by the base the permissions derive", async () => {
    const reader = {
      name: "Reader",
      permissions: ["entity.job.read"],
      forPeople: true,
    };
    await expect(
      repo.create(ADMIN, { ...reader, acts: { "record.delete": "goes_ahead" } })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const made = await repo.create(ADMIN, reader);
    await expect(
      repo.update(ADMIN, made.id, {
        ...reader,
        acts: { "record.delete": "goes_ahead" },
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // The same answer on a role whose permissions sit it on Editor.
    await expect(
      repo.update(ADMIN, made.id, {
        ...crewInput,
        name: "Reader",
        acts: { "record.delete": "goes_ahead" },
      })
    ).resolves.toMatchObject({ base: "editor" });
  });
});

describe("teamRoleOf: the nearest seat wins", () => {
  it("project, then space, then pod; a seat that points nowhere holds its system row", async () => {
    const crew = await repo.create(ADMIN, crewInput);
    await seat("project_members", PROJECT, ANA, "editor", crew.id);
    await seat("workspace_members", SPACE, ANA, "viewer");
    await q(
      `INSERT INTO pod_members (user_id, pod_role) VALUES ($1, 'member')`,
      [ANA]
    );

    const inProject = await teamRoleOf(db, ANA, {
      workspaceId: SPACE,
      projectId: PROJECT,
    });
    expect(inProject).toMatchObject({ seat: "project", role: { id: crew.id } });
    const inSpace = await teamRoleOf(db, ANA, { workspaceId: SPACE });
    // A viewer seat with no role written (from before roles), held by somebody
    // who is a Member of the pod, answers as Member: the one line
    // `UNCHOSEN_VIEWERS`, at read time, no row changed.
    expect(inSpace).toMatchObject({
      seat: "space",
      seatRole: "viewer",
      role: { systemKey: "member", base: "viewer" },
    });
    const elsewhere = await teamRoleOf(db, ANA, { workspaceId: OTHER });
    expect(elsewhere).toMatchObject({
      seat: "pod",
      role: { systemKey: "member", base: "viewer" },
    });
    expect(await teamRoleOf(db, BEN, { workspaceId: SPACE })).toBeNull();
  });

  it("a pointer the seat's role no longer matches is not honoured", async () => {
    const crew = await repo.create(ADMIN, crewInput);
    // Another door made the seat a viewer and left the pointer.
    await seat("workspace_members", SPACE, ANA, "viewer", crew.id);
    expect(await teamRoleOf(db, ANA, { workspaceId: SPACE })).toMatchObject({
      role: { systemKey: "viewer" },
    });
  });
});

describe("what a role answers reaches only who holds it", () => {
  it("a custom role's never reaches its holder, never a plain Editor", async () => {
    const crew = await repo.create(ADMIN, crewInput);
    await seat("workspace_members", SPACE, ANA, "editor", crew.id);
    await seat("workspace_members", SPACE, BEN, "editor");

    expect(
      (await roleAnswerOf(db, "record.delete", ANA, { workspaceId: SPACE }))
        ?.answer
    ).toBe("never");
    // NEGATIVE CONTROL: Ben's seat says editor, like Ana's. Keyed by the
    // role's id he gets the Editor row's default; keyed by the member role he
    // would get Crew's "never".
    expect(
      await roleAnswerOf(db, "record.delete", BEN, { workspaceId: SPACE })
    ).toMatchObject({ answer: "asks_first", role: { systemKey: "editor" } });
  });

  it("a default row's answer reaches everyone on it; the Owner row has none to change", async () => {
    await seat("workspace_members", SPACE, BEN, "editor");
    await seat("workspace_members", SPACE, OLA, "owner");
    const [editor] = await db
      .select()
      .from(schema.grantRoles)
      .where(eq(schema.grantRoles.systemKey, "editor"));
    await repo.setActs(editor.id, { "record.delete": "goes_ahead" });
    expect(
      (await roleAnswerOf(db, "record.delete", BEN, { workspaceId: SPACE }))
        ?.answer
    ).toBe("goes_ahead");

    const [owner] = await db
      .select()
      .from(schema.grantRoles)
      .where(eq(schema.grantRoles.systemKey, "owner"));
    await expect(
      repo.setActs(owner.id, { "record.delete": "never" })
    ).rejects.toBeInstanceOf(TeamRoleRefusal);
    // Even a stored "never" on the Owner row does not limit an owner.
    await q(
      `UPDATE grant_roles SET acts = '{"record.delete":"never"}' WHERE system_key = 'owner'`
    );
    expect(
      (await roleAnswerOf(db, "record.delete", OLA, { workspaceId: SPACE }))
        ?.answer
    ).toBe("goes_ahead");
  });

  it("the pod's service principal (no account, no seat) is limited by no role or edited row; a person on a role is", async () => {
    // The person who holds a role that names fewer kinds reads fewer.
    const crew = await repo.create(ADMIN, crewInput);
    await seat("workspace_members", SPACE, BEN, "editor", crew.id);
    const [editor] = await db
      .select()
      .from(schema.grantRoles)
      .where(eq(schema.grantRoles.systemKey, "editor"));
    await repo.setActs(editor.id, { "record.delete": "never" });
    // Control: the person on that role holds a narrowed grant.
    expect(await personGrantOf(db, BEN)).not.toBeNull();
    // The service principal's `system` id has no seat anywhere: no grant, no mask.
    expect(await personGrantOf(db, "system")).toBeNull();
    expect(await viewerMaskOf(db, "system")).toBeNull();
  });

  it("a default row narrows within its seed (its member role; Editor's deletion too), keeps its name and base, and is never archived", async () => {
    const row = async (key: string) =>
      (
        await db
          .select()
          .from(schema.grantRoles)
          .where(eq(schema.grantRoles.systemKey, key))
      )[0];
    const editor = await row("editor");
    const narrowed = await repo.update(ADMIN, editor.id, {
      name: "Editor",
      permissions: ["entity.*.read", "entity.job.update"],
    });
    expect(narrowed).toMatchObject({
      permissions: ["entity.*.read", "entity.job.update"],
      base: "editor",
      name: "Editor",
    });
    // Its seed is its bound: Editor keeps the deletion it asks first for
    // (`systemRolePermissions`), so saving it back is no widening.
    expect(
      await repo.update(ADMIN, editor.id, {
        name: "Editor",
        permissions: ["entity.*.read", "entity.job.delete"],
      })
    ).toMatchObject({ permissions: ["entity.*.read", "entity.job.delete"] });
    // Wider than its seed, renamed, or the Owner row: refused.
    await expect(
      repo.update(ADMIN, editor.id, {
        name: "Editor",
        permissions: ["role.update"],
      })
    ).rejects.toBeInstanceOf(TeamRoleRefusal);
    await expect(
      repo.update(ADMIN, editor.id, { name: "Crew lead", permissions: [] })
    ).rejects.toBeInstanceOf(TeamRoleRefusal);
    const owner = await row("owner");
    await expect(
      repo.update(ADMIN, owner.id, { name: "Owner", permissions: ["*"] })
    ).rejects.toBeInstanceOf(TeamRoleRefusal);
    await expect(repo.archive(ADMIN, editor.id)).rejects.toBeInstanceOf(
      TeamRoleRefusal
    );
  });
});

describe("the nearest place", () => {
  it("the space's seat and the project seats: the strictest answers", async () => {
    const crew = await repo.create(ADMIN, crewInput); // never
    const loose = await repo.create(ADMIN, {
      ...crewInput,
      name: "Loose",
      acts: { "record.delete": "goes_ahead" },
    });
    const OTHER_PROJECT = "00000000-0000-4000-8000-0000000000b2";
    await seat("project_members", PROJECT, ANA, "editor", loose.id);
    await seat("project_members", OTHER_PROJECT, ANA, "editor", crew.id);
    await seat("workspace_members", SPACE, ANA, "editor");
    expect(
      (
        await roleAnswerOf(db, "record.delete", ANA, {
          workspaceId: SPACE,
          projectIds: [PROJECT],
        })
      )?.answer
    ).toBe("asks_first");
    expect(
      (
        await roleAnswerOf(db, "record.delete", ANA, {
          workspaceId: SPACE,
          projectIds: [PROJECT, OTHER_PROJECT],
        })
      )?.answer
    ).toBe("never");
    // A project the person holds no seat on: the space seat answers.
    expect(
      await roleAnswerOf(db, "record.delete", ANA, {
        workspaceId: SPACE,
        projectIds: ["00000000-0000-4000-8000-0000000000b9"],
      })
    ).toMatchObject({ seat: "space", answer: "asks_first" });
  });
});

describe("the write door keeps seats and roles together", () => {
  it("a change of base rewrites every seat that holds the role", async () => {
    const crew = await repo.create(ADMIN, crewInput);
    await seat("workspace_members", SPACE, ANA, "editor", crew.id);
    await repo.update(ADMIN, crew.id, {
      name: "Crew",
      permissions: ["entity.job.read"],
    });
    const { rows } = await q(
      `SELECT role, team_role_id FROM workspace_members WHERE user_id = $1`,
      [ANA]
    );
    expect(rows).toEqual([{ role: "viewer", team_role_id: crew.id }]);
    expect(await teamRoleOf(db, ANA, { workspaceId: SPACE })).toMatchObject({
      role: { id: crew.id, base: "viewer" },
    });
  });

  it("refuses a base a holder's seat cannot carry, and writes nothing", async () => {
    const crew = await repo.create(ADMIN, crewInput);
    await seat("project_members", PROJECT, ANA, "editor", crew.id);
    await expect(
      repo.update(ADMIN, crew.id, { name: "Crew", permissions: ["*"] })
    ).rejects.toBeInstanceOf(TeamRoleRefusal);
    const { rows } = await q(`SELECT base FROM grant_roles WHERE id = $1`, [
      crew.id,
    ]);
    expect(rows).toEqual([{ base: "editor" }]);
  });

  it("giving a role points the seat to it and writes its base", async () => {
    const crew = await repo.create(ADMIN, crewInput);
    await seat("workspace_members", SPACE, ANA, "viewer");
    expect(
      await repo.assignToSeat(
        { kind: "space", workspaceId: SPACE, userId: ANA },
        crew
      )
    ).toEqual({ seatRole: "editor" });
    expect(await teamRoleOf(db, ANA, { workspaceId: SPACE })).toMatchObject({
      role: { id: crew.id },
      seatRole: "editor",
    });
    // No seat: nothing given.
    expect(
      await repo.assignToSeat(
        { kind: "space", workspaceId: OTHER, userId: ANA },
        crew
      )
    ).toBeNull();
    // A held role is not archived.
    await expect(repo.archive(ADMIN, crew.id)).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  it("a default row is given only where a seat can hold it: at the pod, Member or Viewer, never Editor", async () => {
    const rowOf = async (key: string) =>
      (
        await db
          .select()
          .from(schema.grantRoles)
          .where(eq(schema.grantRoles.systemKey, key))
      )[0];
    await q(
      `INSERT INTO pod_members (user_id, pod_role) VALUES ($1, 'member')`,
      [BEN]
    );
    const atPod = { kind: "pod" as const, userId: BEN };
    await expect(
      repo.assignToSeat(atPod, await rowOf("editor"))
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // The seat stays a member's and says which role it holds.
    for (const key of ["viewer", "member"]) {
      expect(await repo.assignToSeat(atPod, await rowOf(key))).toEqual({
        seatRole: "member",
      });
      expect((await teamRoleOf(db, BEN, {}))?.role.systemKey).toBe(key);
    }
    // A space seat reads Editor as Editor: allowed there.
    await seat("workspace_members", SPACE, BEN, "viewer");
    expect(
      await repo.assignToSeat(
        { kind: "space", workspaceId: SPACE, userId: BEN },
        await rowOf("editor")
      )
    ).toEqual({ seatRole: "editor" });
  });

  it("refuses an owner's seat, a guest, the Owner row, and a change of pod admin", async () => {
    const crew = await repo.create(ADMIN, crewInput);
    await seat("workspace_members", SPACE, OLA, "owner");
    await seat("project_members", PROJECT, GIL, "guest");
    await q(
      `INSERT INTO pod_members (user_id, pod_role) VALUES ($1, 'admin')`,
      [ADMIN]
    );
    const refused = (p: Promise<unknown>) =>
      expect(p).rejects.toBeInstanceOf(TeamRoleRefusal);
    await refused(
      repo.assignToSeat(
        { kind: "space", workspaceId: SPACE, userId: OLA },
        crew
      )
    );
    await refused(
      repo.assignToSeat(
        { kind: "project", projectId: PROJECT, userId: GIL },
        crew
      )
    );
    await refused(repo.assignToSeat({ kind: "pod", userId: ADMIN }, crew));
    const [owner] = await db
      .select()
      .from(schema.grantRoles)
      .where(eq(schema.grantRoles.systemKey, "owner"));
    await seat("workspace_members", SPACE, BEN, "editor");
    await refused(
      repo.assignToSeat(
        { kind: "space", workspaceId: SPACE, userId: BEN },
        owner
      )
    );
  });
});

describe("an owner is never limited by a nearer seat", () => {
  // OLA owns SPACE and also holds a project seat on a role that only reads
  // jobs: the nearest seat is the project's, and it must not narrow an owner.
  async function ownerWithLimitedProjectSeat(podOwner: boolean) {
    const crew = await repo.create(ADMIN, crewInput);
    await seat("workspace_members", SPACE, podOwner ? BEN : OLA, "owner");
    if (podOwner)
      await q(
        `INSERT INTO pod_members (user_id, pod_role) VALUES ($1, 'owner')`,
        [BEN]
      );
    await seat("project_members", PROJECT, podOwner ? BEN : OLA, "viewer");
    await repo.assignToSeat(
      {
        kind: "project",
        projectId: PROJECT,
        userId: podOwner ? BEN : OLA,
      },
      crew
    );
    return podOwner ? BEN : OLA;
  }
  const place = { workspaceId: SPACE, projectId: PROJECT };

  it("the space's owner goes ahead whatever their project seat says", async () => {
    const owner = await ownerWithLimitedProjectSeat(false);
    const held = await roleAnswerOf(db, "record.delete", owner, place);
    expect(held?.answer).toBe("goes_ahead");
    expect(
      await teamRoleWriteRefusal(db, {
        personId: owner,
        requests: [
          {
            subject: "entity",
            qualifier: "note",
            action: "delete",
            workspaceId: SPACE,
            projectIds: [PROJECT],
          },
        ],
      })
    ).toBeNull();
  });

  it("the pod's owner goes ahead too, in a space they hold no seat in", async () => {
    const owner = await ownerWithLimitedProjectSeat(true);
    const held = await roleAnswerOf(db, "record.delete", owner, {
      workspaceId: OTHER,
      projectId: PROJECT,
    });
    expect(held?.answer).toBe("goes_ahead");
  });

  it("CONTROL: the same limited project seat does limit a plain editor", async () => {
    const crew = await repo.create(ADMIN, crewInput);
    await seat("workspace_members", SPACE, ANA, "editor");
    await seat("project_members", PROJECT, ANA, "editor");
    await repo.assignToSeat(
      { kind: "project", projectId: PROJECT, userId: ANA },
      crew
    );
    const held = await roleAnswerOf(db, "record.delete", ANA, place);
    expect(held?.answer).toBe("never");
  });
});

describe("hidden fields switched off", () => {
  it("what is stored stays, and no reader applies it; on, the same store answers", async () => {
    const crew = await repo.create(ADMIN, crewInput);
    await repo.setCannotSee(crew.id, ["job.salary"]);
    await seat("workspace_members", SPACE, ANA, "editor", crew.id);
    const stored = async () =>
      (await q(`SELECT cannot_see FROM grant_roles WHERE id = $1`, [crew.id]))
        .rows[0] as { cannot_see: string[] };
    expect(HIDDEN_FIELDS.enabled).toBe(false);
    expect(await viewerMaskOf(db, ANA)).toBeNull();
    expect((await fieldsHiddenByAnyRole(db)).size).toBe(0);
    expect((await stored()).cannot_see).toEqual(["job.salary"]);
    HIDDEN_FIELDS.enabled = true;
    try {
      expect((await viewerMaskOf(db, ANA))?.any).toEqual(
        new Set(["job.salary"])
      );
      expect(await fieldsHiddenByAnyRole(db)).toEqual(new Set(["job.salary"]));
    } finally {
      HIDDEN_FIELDS.enabled = false;
    }
  });
});
