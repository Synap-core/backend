/**
 * grantRoles — TEAM roles (0597) through the REAL procedures on PGlite (every
 * @synap/database table, then the real 0505 and 0597 migrations: the five
 * default rows, the checks, the pointer keys). The pod-admin gate and the
 * space manager guard are not stubbed (a real `pod-admin` space and seats).
 * Stubbed: the db handle, the event append, the audit log.
 *
 * Pinned:
 *  - one Roles list: the five default rows and a made role, for people;
 *  - a pod admin makes a team role, its base derived; a member and an agent
 *    key never do;
 *  - nobody makes a role that answers more loosely than their own (an admin
 *    may not let a role delete without asking; the owner may);
 *  - a space manager gives a role on a member's seat: the seat points to it;
 *  - nobody GIVES a role wider than their own there (a permission theirs does
 *    not cover), an editor gives none, an agent key gives none, and no role
 *    is given in the pod-admin space.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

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
  };
});
vi.mock("../utils/audit-log.js", () => ({ auditLog: vi.fn(async () => null) }));

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "../__tests__/pglite-ddl.js";
import { personGrantOf, teamRoleOf } from "@synap/database";
import { grantRolesRouter } from "./grant-roles.js";

const ALICE = "alice-owner"; // the pod's owner
const ADA = "ada-pod-admin"; // a pod admin
const LEO = "leo-space-admin"; // admin of SPACE, holding the "Lead" role
const ED = "ed-editor"; // an editor of SPACE
const BOB = "bob-member";
const AGENT = "agent-of-alice";
const POD_ADMIN_SPACE = "00000000-0000-4000-8000-0000000000ad";
const SPACE = "00000000-0000-4000-8000-0000000000a1";

const migration = (file: string) =>
  readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      `../../../database/migrations/${file}`
    ),
    "utf8"
  );

const roles = (userId: string, agentUserId?: string) =>
  grantRolesRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId,
    ...(agentUserId ? { agentUserId, apiKeyId: "k" } : {}),
  } as never);

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const JOBS = ["entity.job.read", "entity.job.create", "entity.job.update"];
let LEAD = "";

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));
  await h.client!.exec(migration("0505_grant_roles_pod_wide.sql"));
  await h.client!.exec(migration("0597_team_roles.sql"));
  await h.client!.exec(`
    insert into users (id, name, user_type) values
      ('${ALICE}', 'Alice', 'human'), ('${ADA}', 'Ada', 'human'),
      ('${LEO}', 'Leo', 'human'), ('${ED}', 'Ed', 'human'),
      ('${BOB}', 'Bob', 'human'), ('${AGENT}', 'Scout', 'agent');
    insert into workspaces (id, name, system_slug, owner_id, settings) values
      ('${POD_ADMIN_SPACE}', 'Pod admin', 'pod-admin', '${ALICE}', '{}'::jsonb),
      ('${SPACE}', 'Jobs', null, '${ALICE}', '{}'::jsonb);
    insert into workspace_members (workspace_id, user_id, role) values
      ('${POD_ADMIN_SPACE}', '${ALICE}', 'owner'),
      ('${POD_ADMIN_SPACE}', '${ADA}', 'admin'),
      ('${POD_ADMIN_SPACE}', '${BOB}', 'viewer'),
      ('${SPACE}', '${ALICE}', 'owner'),
      ('${SPACE}', '${ED}', 'editor');
    insert into pod_members (user_id, pod_role) values
      ('${ALICE}', 'owner'), ('${ADA}', 'admin'), ('${BOB}', 'member');
  `);
  // Leo administers the space under a narrower role: jobs, deleting included,
  // and reading and deleting documents (deleting them is what sits it on
  // Admin: deleting a record alone sits on Editor, which asks first for it).
  const lead = await roles(ALICE).create({
    name: "Lead",
    grant: {
      permissions: [
        ...JOBS,
        "entity.job.delete",
        "document.read",
        "document.delete",
      ],
    },
    forPeople: true,
  });
  LEAD = lead.id;
  await q(
    `insert into workspace_members (workspace_id, user_id, role, team_role_id) values ($1, $2, 'admin', $3)`,
    [SPACE, LEO, LEAD]
  );
}, 120_000);

describe("team roles — one Roles list", () => {
  it("lists the five default rows beside the roles a person made", async () => {
    const listed = await roles(BOB).list();
    const people = listed.filter((r) => r.forPeople);
    expect(
      people
        .filter((r) => r.systemKey)
        .map((r) => [r.systemKey, r.base])
        .sort()
    ).toEqual([
      ["admin", "admin"],
      ["editor", "editor"],
      ["member", "viewer"],
      ["owner", "owner"],
      ["viewer", "viewer"],
    ]);
    expect(people.find((r) => r.id === LEAD)).toMatchObject({
      name: "Lead",
      base: "admin",
      cameFrom: "person",
      systemKey: null,
    });
  });
});

describe("team roles — making one", () => {
  it("a pod admin makes a role; its base is derived from what it may do", async () => {
    const crew = await roles(ADA).create({
      name: "Crew",
      grant: { permissions: JOBS },
      forPeople: true,
      acts: { "record.delete": "never" },
    });
    expect(crew).toMatchObject({
      forPeople: true,
      base: "editor",
      acts: { "record.delete": "never" },
    });
  });

  it("a member and an agent key never make one", async () => {
    const input = {
      name: "Nope",
      grant: { permissions: JOBS },
      forPeople: true,
    };
    await expect(roles(BOB).create(input)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(roles(ALICE, AGENT).create(input)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("nobody makes a role that answers more loosely than their own; the owner is never limited", async () => {
    const input = {
      name: "Cleaner",
      grant: { permissions: JOBS },
      forPeople: true,
      acts: { "record.delete": "goes_ahead" as const },
    };
    // An admin's own role deletes only after asking.
    await expect(roles(ADA).create(input)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(roles(ALICE).create(input)).resolves.toMatchObject({
      acts: { "record.delete": "goes_ahead" },
    });
  });

  it("a viewer base never approves: setActs refuses goes_ahead for proposal.approve, and asks_first anywhere", async () => {
    const member = (await roles(ALICE).list()).find(
      (r) => r.systemKey === "member"
    )!;
    expect(member.base).toBe("viewer");
    await expect(
      roles(ALICE).setActs({
        id: member.id,
        acts: { "proposal.approve": "goes_ahead" },
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const editor = (await roles(ALICE).list()).find(
      (r) => r.systemKey === "editor"
    )!;
    await expect(
      roles(ALICE).setActs({
        id: editor.id,
        acts: { "proposal.approve": "asks_first" },
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("a role for people says what, never where or for how long", async () => {
    await expect(
      roles(ALICE).create({
        name: "Pinned",
        grant: { permissions: JOBS, workspaceIds: [SPACE] },
        forPeople: true,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("team roles — giving one", () => {
  it("a space manager gives a role within their own: the seat points to it", async () => {
    const crew = await roles(ALICE).create({
      name: "Crew B",
      // Documents named: what a role does not name follows its base.
      grant: { permissions: [...JOBS, "document.read"] },
      forPeople: true,
    });
    await expect(
      roles(LEO).give({
        roleId: crew.id,
        userId: ED,
        at: { kind: "space", workspaceId: SPACE },
      })
    ).resolves.toEqual({ given: true, seatRole: "editor" });
    const { rows } = await q<{ role: string; team_role_id: string }>(
      `select role, team_role_id from workspace_members where workspace_id = $1 and user_id = $2`,
      [SPACE, ED]
    );
    expect(rows).toEqual([{ role: "editor", team_role_id: crew.id }]);
  });

  it("a role that leaves a resource to its base is as wide as that base there", async () => {
    // Editor writes documents; Leo's role reads and deletes them only.
    const open = await roles(ALICE).create({
      name: "Crew, documents left out",
      grant: { permissions: JOBS },
      forPeople: true,
    });
    const give = (actor: string) =>
      roles(actor).give({
        roleId: open.id,
        userId: ED,
        at: { kind: "space", workspaceId: SPACE },
      });
    await expect(give(LEO)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("document.create"),
      cause: { reasonCode: "ROLE_WIDER_THAN_GIVER" },
    });
    const { rows } = await q<{ team_role_id: string }>(
      `select team_role_id from workspace_members where workspace_id = $1 and user_id = $2`,
      [SPACE, ED]
    );
    expect(rows[0]!.team_role_id).not.toBe(open.id);
    // CONTROL: the space's owner gives the same role.
    await expect(give(ALICE)).resolves.toMatchObject({ given: true });
  });

  it("nobody gives a role wider than their own there", async () => {
    const wide = await roles(ALICE).create({
      name: "Clients reader",
      grant: { permissions: ["entity.client.read"] },
      forPeople: true,
    });
    // Leo's Lead covers jobs only.
    await expect(
      roles(LEO).give({
        roleId: wide.id,
        userId: ED,
        at: { kind: "space", workspaceId: SPACE },
      })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("entity.client.read"),
      // The machine code the pod-admin picker matches on (never the words).
      cause: { reasonCode: "ROLE_WIDER_THAN_GIVER" },
    });
    // The space's owner is never limited.
    await expect(
      roles(ALICE).give({
        roleId: wide.id,
        userId: ED,
        at: { kind: "space", workspaceId: SPACE },
      })
    ).resolves.toMatchObject({ given: true, seatRole: "viewer" });
  });

  it("an editor, an agent key, and the pod-admin space give none", async () => {
    const crew = await roles(ALICE).create({
      name: "Crew C",
      grant: { permissions: JOBS },
      forPeople: true,
    });
    await expect(
      roles(ED).give({
        roleId: crew.id,
        userId: LEO,
        at: { kind: "space", workspaceId: SPACE },
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      roles(ALICE, AGENT).give({
        roleId: crew.id,
        userId: ED,
        at: { kind: "space", workspaceId: SPACE },
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      roles(ALICE).give({
        roleId: crew.id,
        userId: BOB,
        at: { kind: "space", workspaceId: POD_ADMIN_SPACE },
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("a held role cannot be deleted", async () => {
    await expect(roles(ALICE).archive({ id: LEAD })).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });
});

describe("team roles — a pod admin copied into a space", () => {
  it("the role given at the pod answers and reads there; an invited seat answers for itself", async () => {
    await expect(
      roles(ALICE).give({ roleId: LEAD, userId: ADA, at: { kind: "pod" } })
    ).resolves.toEqual({ given: true, seatRole: "admin" });
    // As materializePodAdminsIntoWorkspace copies a pod admin: no inviter.
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'admin')`,
      [SPACE, ADA]
    );
    expect(await teamRoleOf(h.db, ADA, { workspaceId: SPACE })).toMatchObject({
      seat: "pod",
      role: { id: LEAD },
    });
    // What they READ there follows the same seat: the pod's role, never the
    // copied seat's "everything".
    const readsIn = async (space: string) =>
      (await personGrantOf(h.db, ADA))?.grant.scopes.find((s) =>
        s.workspaceIds?.includes(space)
      )?.permissions;
    const {
      rows: [lead],
    } = await q<{ permissions: string[] }>(
      `select permissions from grant_roles where id = $1`,
      [LEAD]
    );
    expect(lead.permissions).not.toContain("*");
    expect(await readsIn(SPACE)).toEqual(lead.permissions);
    await q(
      `update workspace_members set invited_by = $1 where workspace_id = $2 and user_id = $3`,
      [ALICE, SPACE, ADA]
    );
    expect(await teamRoleOf(h.db, ADA, { workspaceId: SPACE })).toMatchObject({
      seat: "space",
      role: { systemKey: "admin" },
    });
    expect(await readsIn(SPACE)).toEqual(["*"]);
  });

  // The seat was made for this one test: the reads after it are of a pod admin
  // who is NOT in the space (a name is shown only to who may open the place).
  afterAll(async () => {
    await q(
      `delete from workspace_members where workspace_id = $1 and user_id = $2`,
      [SPACE, ADA]
    );
  });
});

describe("team roles — the reads of the Roles page", () => {
  it("who holds a role: the whole pod for a pod admin, only their own for anyone else", async () => {
    const all = await roles(ALICE).teamRoleHolders({ roleId: LEAD });
    expect(all.map((h) => [h.userId, h.at.kind]).sort()).toEqual([
      [ADA, "pod"],
      [LEO, "space"],
    ]);
    // Ada administers the pod and is not in the space: she reads that Leo holds
    // the role there, not the space's name. Its owner reads the name.
    const placeOfLeo = async (reader: string) =>
      (await roles(reader).teamRoleHolders({ roleId: LEAD })).find(
        (h) => h.userId === LEO
      )?.at;
    expect(await placeOfLeo(ADA)).toEqual({
      kind: "space",
      workspaceId: SPACE,
      name: null,
    });
    expect(await placeOfLeo(ALICE)).toMatchObject({ name: "Jobs" });
    expect(await roles(ED).teamRoleHolders({ roleId: LEAD })).toEqual([]);
    expect((await roles(LEO).teamRoleHolders()).map((h) => h.userId)).toEqual([
      LEO,
    ]);
  });

  it("what a pod or project seat holds, and a person's project seats", async () => {
    expect(
      await roles(ALICE).seatTeamRole({ userId: ADA, at: { kind: "pod" } })
    ).toMatchObject({
      seatRole: "admin",
      teamRoleId: LEAD,
      role: { id: LEAD },
    });
    expect(
      await roles(BOB).seatTeamRole({ userId: BOB, at: { kind: "pod" } })
    ).toMatchObject({
      seatRole: "member",
      teamRoleId: null,
      role: { systemKey: "member" },
    });
    await expect(
      roles(ED).seatTeamRole({ userId: ADA, at: { kind: "pod" } })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    const PROJECT = "00000000-0000-4000-8000-0000000000b1";
    await q(
      `insert into projects (id, user_id, workspace_id, name) values ($1, $2, $3, 'Site A')`,
      [PROJECT, ALICE, SPACE]
    );
    await q(
      `insert into project_members (project_id, user_id, role) values ($1, $2, 'viewer')`,
      [PROJECT, ED]
    );
    expect(await roles(ED).projectSeats({ userId: ED })).toEqual([
      {
        projectId: PROJECT,
        projectName: "Site A",
        workspaceId: SPACE,
        seatRole: "viewer",
        teamRoleId: null,
      },
    ]);
    // A pod admin who may not open the project reads the seat, not its name.
    expect(await roles(ADA).projectSeats({ userId: ED })).toEqual([
      expect.objectContaining({ projectId: PROJECT, projectName: null }),
    ]);
    expect(
      await roles(LEO).seatTeamRole({
        userId: ED,
        at: { kind: "project", projectId: PROJECT },
      })
    ).toMatchObject({ seatRole: "viewer", role: { systemKey: "viewer" } });
    await expect(roles(BOB).projectSeats({ userId: ED })).rejects.toMatchObject(
      { code: "FORBIDDEN" }
    );
  });
});

describe("team roles — giving one on a project", () => {
  const SAM = "sam-space-admin"; // admin of SPACE, no project seat, member of the pod
  const SITE_B = "00000000-0000-4000-8000-0000000000b2";
  let crew = "";

  beforeAll(async () => {
    await q(
      `insert into users (id, name, user_type) values ($1, 'Sam', 'human')`,
      [SAM]
    );
    await q(
      `insert into pod_members (user_id, pod_role) values ($1, 'member')`,
      [SAM]
    );
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'admin')`,
      [SPACE, SAM]
    );
    await q(
      `insert into projects (id, user_id, workspace_id, name) values ($1, $2, $3, 'Site B')`,
      [SITE_B, ALICE, SPACE]
    );
    await q(
      `insert into project_members (project_id, user_id, role) values ($1, $2, 'viewer')`,
      [SITE_B, BOB]
    );
    crew = (
      await roles(ALICE).create({
        name: "Crew P",
        grant: { permissions: JOBS },
        forPeople: true,
      })
    ).id;
  });

  it("a space admin with no project seat gives an editor-based role on a project of their space", async () => {
    await expect(
      roles(SAM).give({
        roleId: crew,
        userId: BOB,
        at: { kind: "project", projectId: SITE_B },
      })
    ).resolves.toEqual({ given: true, seatRole: "editor" });
    const { rows } = await q<{ role: string; team_role_id: string }>(
      `select role, team_role_id from project_members where project_id = $1 and user_id = $2`,
      [SITE_B, BOB]
    );
    expect(rows).toEqual([{ role: "editor", team_role_id: crew }]);
  });

  it("control: an editor of the space still gives none there", async () => {
    await expect(
      roles(ED).give({
        roleId: crew,
        userId: BOB,
        at: { kind: "project", projectId: SITE_B },
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
