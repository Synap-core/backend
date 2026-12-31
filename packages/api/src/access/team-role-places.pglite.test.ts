/**
 * Somebody with roles in several places: what they READ and what they may
 * CHANGE follow the same table of cases (`team-role-places.cases.ts`), on
 * PGlite with every @synap/database table and the real 0505, 0597 and 0607
 * migrations (the default rows).
 *
 * Read: `personGrantOf` → the real clause (`personGrantReadClause`). Change:
 * the gate's own check of the stored row (`teamRoleWriteDenial`). Below both,
 * the floors decide who reads a space at all.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));
vi.mock("../utils/audit-log.js", () => ({ auditLog: vi.fn(async () => null) }));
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

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  and,
  db,
  eq,
  GrantRoleRepository,
  grantOfScope,
  inArray,
  personGrantOf,
  roleAnswerOf,
  runWithGrant,
} from "@synap/database";
import {
  documents,
  entities,
  focusSessions,
  type GrantRoleRecord,
  views,
} from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import {
  assertRoleMayRemove,
  recordDeleteAnswer,
} from "../utils/record-delete-answer.js";
import { teamRoleWriteDenial } from "../utils/team-role-write-check.js";
import { grantWriteDenial } from "../utils/grant-write-check.js";
import { grantReadPredicate, personGrantReadClause } from "./grant-read.js";
import {
  personReadsWholeStream,
  runForPerson,
  runWithPersonGrantOf,
} from "./person-grant.js";
import { giveTeamRole } from "../services/team-roles.js";
import {
  PLACE_CASES,
  PLACE_ROLES,
  type PlaceCase,
  type PlaceRole,
} from "./team-role-places.cases.js";

const AUTHOR = randomUUID();
const POD_ADMIN = randomUUID();
const SPACES = { A: randomUUID(), B: randomUUID() };
const PROJECTS = {
  P: randomUUID(),
  Q: randomUUID(),
  R: randomUUID(),
  N: randomUUID(),
};
/** A role records wear, given to no space, and one given to each space. */
const WORN = randomUUID();
const SHARED = { A: randomUUID(), B: randomUUID() };
const made = new Map<string, GrantRoleRecord>();

const migration = (file: string) =>
  readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      `../../../database/migrations/${file}`
    ),
    "utf8"
  );
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

/** The seat's role column and pointer for a role of the table. */
function seatOf(role: PlaceRole, atPod = false): [string, string | null] {
  if (role === "owner" || role === "guest" || role === "viewer")
    return [role, null];
  if (role === "copied" || role === "admin") return ["admin", null];
  if (role === "default") return [atPod ? "member" : "editor", null];
  const r = made.get(role)!;
  return [atPod && r.base !== "admin" ? "member" : r.base!, r.id];
}

/** A default row, as an owner edited it, or as it ships. */
const edited = (key: string, permissions?: readonly string[]) =>
  permissions
    ? q(
        `update grant_roles set permissions = $2::text[], edited_at = now() where system_key = $1`,
        [key, [...permissions]]
      )
    : q(`update grant_roles set edited_at = null where system_key = $1`, [key]);

/** The person of a case, seated as it says, and its record. */
async function world(c: PlaceCase) {
  await edited("viewer", c.viewer);
  const person = randomUUID();
  await q(
    `insert into users (id, email, name, user_type) values ($1, $2, 'P', 'human')`,
    [person, `${person}@x.test`]
  );
  const spaceSeat = (
    space: string,
    [role, pointer]: [string, string | null],
    invitedBy: string | null
  ) =>
    q(
      `insert into workspace_members (id, workspace_id, user_id, role, team_role_id, invited_by) values (gen_random_uuid(), $1, $2, $3, $4, $5)`,
      [space, person, role, pointer, invitedBy]
    );
  for (const key of ["A", "B"] as const) {
    const role = c.seats[key];
    if (!role) continue;
    // A copied seat is the pod admin's, and nobody invited them there.
    if (role === "copied") await spaceSeat(POD_ADMIN, ["admin", null], null);
    await spaceSeat(
      SPACES[key],
      seatOf(role),
      role === "copied" ? null : AUTHOR
    );
  }
  for (const key of ["P", "Q", "N"] as const) {
    const role = c.seats[key];
    if (!role) continue;
    await q(
      `insert into project_members (id, project_id, user_id, role, team_role_id) values (gen_random_uuid(), $1, $2, $3, $4)`,
      [PROJECTS[key], person, ...seatOf(role)]
    );
  }
  if (c.seats.pod)
    await q(
      `insert into pod_members (id, user_id, pod_role, team_role_id) values (gen_random_uuid(), $1, $2, $3)`,
      [person, ...seatOf(c.seats.pod, true)]
    );

  const id = randomUUID();
  const space = c.record.space ? SPACES[c.record.space] : null;
  if (c.record.kind === "session") {
    const [project] = c.record.filed;
    await q(
      `insert into focus_sessions (id, user_id, title, goal, workspace_id, project_id, status) values ($1, $2, 'S', 'G', $3, $4, 'active')`,
      [id, AUTHOR, space, project ? PROJECTS[project] : null]
    );
    return { person, id, space };
  }
  if (c.record.kind === "document") {
    await q(
      `insert into documents (id, user_id, title, type, workspace_id, current_version, content_revision) values ($1, $2, 'D', 'markdown', $3, 1, 1)`,
      [id, AUTHOR, space]
    );
    return { person, id, space };
  }
  if (c.record.kind === "view") {
    const [project] = c.record.filed;
    await q(
      `insert into views (id, user_id, name, type, category, workspace_id, project_id) values ($1, $2, 'V', 'table', 'structured', $3, $4)`,
      [id, AUTHOR, space, project ? PROJECTS[project] : null]
    );
    return { person, id, space };
  }
  await q(
    `insert into entities (id, user_id, title, type, workspace_id, home_workspace_id, properties, system_data) values ($1, $2, 'R', $3, $4, $5, '{}'::jsonb, '{}'::jsonb)`,
    [
      id,
      AUTHOR,
      c.record.kind,
      space,
      c.record.home ? SPACES[c.record.home] : null,
    ]
  );
  for (const p of c.record.filed)
    await q(
      `insert into relations (id, user_id, source_entity_id, target_entity_id, type, state) values (gen_random_uuid(), $1, $2, $3, 'belongs_to_project', 'active')`,
      [AUTHOR, id, PROJECTS[p]]
    );
  const wears = (profile: string, workspace: string | null) =>
    q(
      `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, properties, metadata) values (gen_random_uuid(), $1, $2, $3, $4, '{}'::jsonb, '{}'::jsonb)`,
      [id, profile, AUTHOR, workspace]
    );
  if (c.record.wearsIn) await wears(WORN, SPACES[c.record.wearsIn]);
  if (c.record.sharedWith) await wears(SHARED[c.record.sharedWith], null);
  return { person, id, space };
}

const TABLES = {
  task: entities,
  deal: entities,
  session: focusSessions,
  document: documents,
  view: views,
} as const;
const SUBJECTS = {
  task: "entity",
  deal: "entity",
  session: "focus_session",
  document: "document",
  view: "view",
} as const;

/** Does the person's own clause let the case's row through? */
async function reads(c: PlaceCase, person: string, id: string) {
  const grant = await personGrantOf(db, person);
  const table = TABLES[c.record.kind];
  const rows = await db
    .select({ id: table.id })
    .from(table)
    .where(
      and(
        eq(table.id, id),
        grant ? personGrantReadClause(table, grant, person) : undefined
      )
    );
  return rows.length === 1;
}

/**
 * Does the gate's check of their role let them change it? `named`: the space
 * the door names, which never moves where a homed record is asked.
 */
async function changes(
  c: PlaceCase,
  person: string,
  row: { id: string; space: string | null },
  named?: string
) {
  const denied = await teamRoleWriteDenial(
    person,
    TABLES[c.record.kind] !== entities
      ? {
          subjectType: SUBJECTS[c.record.kind],
          action: "update",
          workspaceId: named ?? row.space,
          data: { id: row.id },
        }
      : {
          subjectType: "entity",
          action: "update",
          ...(named ? { workspaceId: named } : {}),
          data: { id: row.id },
        }
  );
  return denied === null;
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const file of [
    "0505_grant_roles_pod_wide.sql",
    "0597_team_roles.sql",
    "0607_default_role_edits.sql",
  ])
    await h.client!.exec(migration(file));
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'a@x.test', 'A', 'human')`,
    [AUTHOR]
  );
  for (const [name, id, slug] of [
    ["A", SPACES.A, null],
    ["B", SPACES.B, null],
    ["Pod admin", POD_ADMIN, "pod-admin"],
  ])
    await q(
      `insert into workspaces (id, name, system_slug, owner_id, settings) values ($1, $2, $3, $4, '{}'::jsonb)`,
      [id, name, slug, AUTHOR]
    );
  for (const space of [SPACES.A, SPACES.B, POD_ADMIN])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, 'owner')`,
      [space, AUTHOR]
    );
  for (const [key, id] of Object.entries(PROJECTS))
    await q(
      `insert into projects (id, user_id, name, workspace_id) values ($1, $2, $3, $4)`,
      [id, AUTHOR, `Project ${key}`, key === "N" ? null : SPACES.A]
    );
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type) values (gen_random_uuid(), 'project', $1, 'workspace', $2, 'uses')`,
    [PROJECTS.P, SPACES.B]
  );
  for (const [slug, id, space] of [
    ["worn", WORN, null],
    ["shared-a", SHARED.A, SPACES.A],
    ["shared-b", SHARED.B, SPACES.B],
  ]) {
    await q(
      `insert into profiles (id, slug, display_name, profile_kind, scope) values ($1, $2, $2, 'role', 'system')`,
      [id, slug]
    );
    if (space)
      await q(
        `insert into space_access (object_type, object_id, workspace_id, granted_by, granted_at) values ('profile', $1, $2, $3, now())`,
        [id, space, AUTHOR]
      );
  }
  for (const [name, permissions] of Object.entries(PLACE_ROLES))
    made.set(
      name,
      await new GrantRoleRepository(db).create(AUTHOR, {
        name,
        permissions: [...permissions],
        forPeople: true,
      })
    );
}, 120_000);

const CASES = PLACE_CASES.map(
  (c) =>
    [
      `${c.name} (${Object.entries(c.seats)
        .map(([at, role]) => `${at}: ${role}`)
        .join(", ")}) → ${c.allowed}`,
      c,
    ] as const
);

describe("the same table answers for reading and for changing", () => {
  it("has cases on both sides", () => {
    expect(CASES.length).toBeGreaterThan(50);
    expect(PLACE_CASES.some((c) => c.allowed)).toBe(true);
    expect(PLACE_CASES.some((c) => !c.allowed)).toBe(true);
  });

  it.each(CASES)("reads: %s", async (_title, c) => {
    const { person, id } = await world(c);
    expect(await reads(c, person, id)).toBe(c.allowed);
  });

  it.each(CASES)("changes: %s", async (_title, c) => {
    const { person, ...row } = await world(c);
    // As the code answers it, not as the case says it.
    if (await changes(c, person, row))
      expect(await reads(c, person, row.id)).toBe(true);
    expect(await changes(c, person, row)).toBe(c.allowed);
    // Whatever space the door names, the stored row's place answers.
    for (const named of Object.values(SPACES))
      expect(await changes(c, person, row, named)).toBe(c.allowed);
  });
});

describe("a stored row is judged where it sits, whatever space the door names", () => {
  /** Everything named, nothing changed: whoever holds it changes nothing there. */
  const SUBJECTS_AND_ACTIONS = [
    ["entity", "update"],
    ["entity", "delete"],
    ["facet", "update"],
    ["facet", "detach"],
    ["document", "update"],
    ["document", "delete"],
    ["view", "update"],
    ["view", "delete"],
    ["focus_session", "update"],
    ["automation", "update"],
    ["playbook", "update"],
    ["project", "update"],
  ] as const;

  async function rowIn(subject: string, space: string): Promise<string> {
    const id = randomUUID();
    const insert: Record<string, [string, unknown[]]> = {
      entity: [
        `insert into entities (id, user_id, title, type, workspace_id, properties, system_data) values ($1, $2, 'R', 'deal', $3, '{}'::jsonb, '{}'::jsonb)`,
        [id, AUTHOR, space],
      ],
      document: [
        `insert into documents (id, user_id, title, type, workspace_id, current_version, content_revision) values ($1, $2, 'D', 'markdown', $3, 1, 1)`,
        [id, AUTHOR, space],
      ],
      view: [
        `insert into views (id, user_id, name, type, category, workspace_id) values ($1, $2, 'V', 'table', 'structured', $3)`,
        [id, AUTHOR, space],
      ],
      focus_session: [
        `insert into focus_sessions (id, user_id, title, goal, workspace_id, status) values ($1, $2, 'S', 'G', $3, 'active')`,
        [id, AUTHOR, space],
      ],
      automation: [
        `insert into automations (id, created_by, name, trigger_type, workspace_id) values ($1, $2, 'A', 'manual', $3)`,
        [id, AUTHOR, space],
      ],
      playbook: [
        `insert into playbooks (id, created_by, name, goal_template, workspace_id) values ($1, $2, $4, 'Do it', $3)`,
        [id, AUTHOR, space, `Playbook ${id}`],
      ],
      project: [
        `insert into projects (id, user_id, name, workspace_id) values ($1, $2, $4, $3)`,
        [id, AUTHOR, space, `Project ${id}`],
      ],
    };
    if (subject === "facet") {
      const record = await rowIn("entity", space);
      await q(
        `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, properties, metadata) values ($1, $2, $3, $4, $5, '{}'::jsonb, '{}'::jsonb)`,
        [id, record, WORN, AUTHOR, space]
      );
      return id;
    }
    await q(...insert[subject]!);
    return id;
  }
  const write = (
    subject: string,
    action: string,
    id: string,
    named: string
  ) => ({
    subjectType: subject,
    action,
    workspaceId: named,
    data: subject === "facet" ? { facetId: id } : { id },
  });

  it.each(SUBJECTS_AND_ACTIONS)(
    "%s %s: by the person's role",
    async (subject, action) => {
      const { person } = await world({
        name: "named",
        seats: { A: "nothing", B: "admin" },
        record: { kind: "task", space: "A", filed: [] },
        allowed: false,
      });
      const inA = await rowIn(subject, SPACES.A);
      const inB = await rowIn(subject, SPACES.B);
      expect(
        await teamRoleWriteDenial(person, write(subject, action, inA, SPACES.B))
      ).not.toBeNull();
      // CONTROL: a row of B, whatever is named.
      expect(
        await teamRoleWriteDenial(person, write(subject, action, inB, SPACES.A))
      ).toBeNull();
    }
  );

  // A key limited to spaces never changes an automation, wherever it sits
  // (`FENCED_KEY_NEVER_FILES`): no space to compare.
  it.each(SUBJECTS_AND_ACTIONS.filter(([subject]) => subject !== "automation"))(
    "%s %s: by a key of space B",
    async (subject, action) => {
      const key = grantOfScope({
        permissions: ["*"],
        workspaceIds: [SPACES.B],
      });
      const inA = await rowIn(subject, SPACES.A);
      const inB = await rowIn(subject, SPACES.B);
      expect(
        await grantWriteDenial(write(subject, action, inA, SPACES.B), key)
      ).not.toBeNull();
      // Nor through a door that names a space the key does not cover.
      expect(
        await grantWriteDenial(write(subject, action, inB, SPACES.A), key)
      ).not.toBeNull();
      // CONTROL: a row of B, through a door of B.
      expect(
        await grantWriteDenial(write(subject, action, inB, SPACES.B), key)
      ).toBeNull();
    }
  );

  it("running a playbook is judged where it runs, changing it where it sits", async () => {
    const id = await rowIn("playbook", SPACES.A);
    const key = (space: string) =>
      grantOfScope({ permissions: ["*"], workspaceIds: [space] });
    const run = write("playbook", "run", id, SPACES.B);
    expect(await grantWriteDenial(run, key(SPACES.B))).toBeNull();
    expect(await grantWriteDenial(run, key(SPACES.A))).not.toBeNull();
    const change = write("playbook", "update", id, SPACES.B);
    expect(await grantWriteDenial(change, key(SPACES.B))).not.toBeNull();
    expect(await grantWriteDenial(change, key(SPACES.A))).not.toBeNull();
    const there = write("playbook", "update", id, SPACES.A);
    expect(await grantWriteDenial(there, key(SPACES.A))).toBeNull();
  });

  describe("taking a project out of its parent, as the parent's editor", () => {
    const setUp = async () => {
      const parent = await rowIn("project", SPACES.B);
      const child = await rowIn("project", SPACES.A);
      await q(
        `insert into links (id, from_type, from_id, to_type, to_id, link_type) values (gen_random_uuid(), 'project', $1, 'project', $2, 'serves')`,
        [child, parent]
      );
      // Their role changes no project in A, where the child sits.
      const { person } = await world({
        name: "parent",
        seats: { A: "nothing", B: "default" },
        record: { kind: "task", space: "A", filed: [] },
        allowed: true,
      });
      const key = grantOfScope({
        permissions: ["*"],
        workspaceIds: [SPACES.B],
      });
      const may = async (
        patch: Record<string, unknown>,
        takesOutOfParent: string | undefined = parent
      ) => {
        const ask = {
          subjectType: "project",
          action: "update",
          workspaceId: SPACES.B,
          ...(takesOutOfParent ? { takesOutOfParent } : {}),
          data: { id: child, ...patch },
        };
        return {
          person: (await teamRoleWriteDenial(person, ask)) === null,
          key: (await grantWriteDenial(ask, key)) === null,
        };
      };
      return { may };
    };
    const YES = { person: true, key: true };
    const NO = { person: false, key: false };

    it("is judged where the parent sits", async () => {
      const { may } = await setUp();
      expect(await may({ parentProjectId: null })).toEqual(YES);
    });

    it("is that act alone: no rename, no move, no other parent", async () => {
      const { may } = await setUp();
      expect(await may({ name: "New" })).toEqual(NO);
      expect(await may({ parentProjectId: null, name: "New" })).toEqual(NO);
      expect(await may({ homeWorkspaceId: SPACES.B })).toEqual(NO);
      expect(
        await may({ parentProjectId: null, homeWorkspaceId: SPACES.B })
      ).toEqual(NO);
      // A project of B that is not its parent.
      const other = await rowIn("project", SPACES.B);
      expect(await may({ parentProjectId: other })).toEqual(NO);
      expect(await may({ parentProjectId: null }, other)).toEqual(NO);
    });
  });

  it("a project's new home is asked too, whatever space the door names", async () => {
    const id = await rowIn("project", SPACES.A);
    const move = (home: string | null) => ({
      subjectType: "project",
      action: "update",
      workspaceId: home ?? SPACES.A,
      data: { id, homeWorkspaceId: home },
    });
    const key = (...spaces: string[]) =>
      grantOfScope({ permissions: ["*"], workspaceIds: spaces });
    expect(
      await grantWriteDenial(move(SPACES.B), key(SPACES.A))
    ).not.toBeNull();
    expect(
      await grantWriteDenial(move(SPACES.B), key(SPACES.B))
    ).not.toBeNull();
    expect(
      await grantWriteDenial(move(SPACES.B), key(SPACES.A, SPACES.B))
    ).toBeNull();
    expect(await grantWriteDenial(move(null), key(SPACES.A))).not.toBeNull();
  });

  it("a move is judged where the row sits and where it goes", async () => {
    const id = await rowIn("entity", SPACES.A);
    const move = (movesTo: string | null) => ({
      subjectType: "entity",
      action: "update",
      movesTo,
      data: { id },
    });
    const key = (...spaces: string[]) =>
      grantOfScope({ permissions: ["*"], workspaceIds: spaces });
    expect(
      await grantWriteDenial(move(SPACES.B), key(SPACES.A))
    ).not.toBeNull();
    expect(
      await grantWriteDenial(move(SPACES.B), key(SPACES.B))
    ).not.toBeNull();
    expect(
      await grantWriteDenial(move(SPACES.B), key(SPACES.A, SPACES.B))
    ).toBeNull();
    expect(await grantWriteDenial(move(null), key(SPACES.A))).not.toBeNull();

    const seated = async (seats: PlaceCase["seats"]) =>
      (
        await world({
          name: "move",
          seats,
          record: { kind: "task", space: "A", filed: [] },
          allowed: true,
        })
      ).person;
    expect(
      await teamRoleWriteDenial(
        await seated({ A: "default", B: "nothing" }),
        move(SPACES.B)
      )
    ).not.toBeNull();
    expect(
      await teamRoleWriteDenial(
        await seated({ A: "nothing", B: "default" }),
        move(SPACES.B)
      )
    ).not.toBeNull();
    expect(
      await teamRoleWriteDenial(
        await seated({ A: "default", B: "default" }),
        move(SPACES.B)
      )
    ).toBeNull();
  });
});

describe("nobody changes what they cannot read, where another row decides", () => {
  const setUp = async (kind: "task" | "deal") => {
    const { person, id } = await world({
      name: "follows",
      seats: { A: "tasks" },
      record: { kind, space: "A", filed: [] },
      allowed: true,
    });
    const body = randomUUID();
    await q(
      `insert into documents (id, user_id, title, type, workspace_id, current_version, content_revision) values ($1, $2, 'B', 'markdown', $3, 1, 1)`,
      [body, AUTHOR, SPACES.A]
    );
    await q(`update entities set document_id = $2 where id = $1`, [id, body]);
    const facet = randomUUID();
    await q(
      `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, properties, metadata) values ($1, $2, $3, $4, $5, '{}'::jsonb, '{}'::jsonb)`,
      [facet, id, WORN, AUTHOR, SPACES.A]
    );
    const may = async (subjectType: string, action: string, data: object) =>
      (await teamRoleWriteDenial(person, {
        subjectType,
        action,
        workspaceId: SPACES.A,
        data: data as Record<string, unknown>,
      })) === null;
    return {
      body: await may("document", "update", { id: body }),
      role: await may("facet", "update", { facetId: facet }),
      added: await may("facet", "attach", { entityId: id }),
      removed: await may("facet", "detach", { facetId: facet, entityId: id }),
    };
  };

  it("a record's body, and the roles it wears, follow the record", async () => {
    expect(await setUp("deal")).toEqual({
      body: false,
      role: false,
      added: false,
      removed: false,
    });
    // CONTROL: the same rows of a record they read.
    expect(await setUp("task")).toEqual({
      body: true,
      role: true,
      added: true,
      removed: true,
    });
  });
});

describe("one request, several people, and a role that changes in it", () => {
  const TASKS_ONLY = ["task"];
  /** The kinds of A's records (one task, one deal) the person in force reads. */
  async function kindsRead(ids: string[], who: string): Promise<string[]> {
    const rows = await db
      .select({ type: entities.type })
      .from(entities)
      .where(and(inArray(entities.id, ids), grantReadPredicate(entities, who)));
    return rows.map((r) => r.type).sort();
  }
  const seated = async (role: PlaceRole, kind: "task" | "deal") => {
    const { person, id } = await world({
      name: "request",
      seats: { A: role },
      record: { kind, space: "A", filed: [] },
      allowed: true,
    });
    return { person, id };
  };

  it("each person reads by their own roles, the first one again after the second", async () => {
    const one = await seated("tasks", "task");
    const two = await seated("deals", "deal");
    const ids = [one.id, two.id];
    await runWithPersonGrantOf(one.person, async () => {
      expect(await kindsRead(ids, one.person)).toEqual(TASKS_ONLY);
      await runWithPersonGrantOf(two.person, async () => {
        expect(await kindsRead(ids, two.person)).toEqual(["deal"]);
        await runForPerson(one.person, null, async () => {
          expect(await kindsRead(ids, one.person)).toEqual(TASKS_ONLY);
        });
        expect(await kindsRead(ids, two.person)).toEqual(["deal"]);
      });
      expect(await kindsRead(ids, one.person)).toEqual(TASKS_ONLY);
    });
  });

  it("a role given in the request answers what it reads next, for its person only", async () => {
    const one = await seated("default", "task");
    const two = await seated("deals", "deal");
    const ids = [one.id, two.id];
    await runWithPersonGrantOf(one.person, async () => {
      expect(await kindsRead(ids, one.person)).toEqual(["deal", "task"]);
      // Given while another person's entry is the nearest one.
      await runWithPersonGrantOf(two.person, async () => {
        await giveTeamRole({
          actorId: AUTHOR,
          role: made.get("tasks")!,
          userId: one.person,
          at: { kind: "space", workspaceId: SPACES.A },
        });
        expect(await kindsRead(ids, two.person)).toEqual(["deal"]);
      });
      expect(await kindsRead(ids, one.person)).toEqual(TASKS_ONLY);
    });
  });
});

describe("an agent with a key acts for the person: both must allow it", () => {
  const key = (kind: string) =>
    grantOfScope({
      permissions: [`entity.${kind}.read`, `entity.${kind}.update`],
      workspaceIds: [SPACES.A],
    });

  it.each<[string, "tasks" | "default", string, "task" | "deal", boolean]>([
    ["both hold tasks", "tasks", "task", "task", true],
    ["the key holds every kind, the person tasks", "tasks", "*", "deal", false],
    ["the key holds every kind, the person tasks", "tasks", "*", "task", true],
    ["the key holds deals, the person tasks", "tasks", "deal", "deal", false],
    ["the key holds deals, the person tasks", "tasks", "deal", "task", false],
    [
      "the key holds deals, the person everything",
      "default",
      "deal",
      "deal",
      true,
    ],
    [
      "the key holds deals, the person everything",
      "default",
      "deal",
      "task",
      false,
    ],
  ])("%s (%s, %s): a %s → %s", async (_n, role, kind, record, allowed) => {
    const { person, id } = await world({
      name: "agent",
      seats: { A: role },
      record: { kind: record, space: "A", filed: [] },
      allowed,
    });
    const agent = randomUUID();
    await q(
      `insert into users (id, email, name, user_type, created_by_user_id) values ($1, $2, 'Agent', 'agent', $3)`,
      [agent, `${agent}@x.test`, person]
    );
    await runWithGrant(key(kind), () =>
      runWithPersonGrantOf(agent, async () => {
        const rows = await db
          .select({ id: entities.id })
          .from(entities)
          .where(and(eq(entities.id, id), grantReadPredicate(entities, agent)));
        expect(rows.length === 1).toBe(allowed);
        const write = {
          subjectType: "entity",
          action: "update",
          workspaceId: SPACES.A,
          data: { id },
        };
        const denied =
          (await grantWriteDenial(write)) ??
          (await teamRoleWriteDenial(agent, write));
        expect(denied === null).toBe(allowed);
      })
    );
  });
});

describe("what goes ahead without asking, on a project they own", () => {
  const answer = async (seats: PlaceCase["seats"]) => {
    const { person } = await world({
      name: "acts",
      seats,
      record: { kind: "task", space: "A", filed: ["P"] },
      allowed: true,
    });
    return (
      await roleAnswerOf(db, "record.delete", person, {
        workspaceId: SPACES.A,
        projectIds: [PROJECTS.P],
      })
    )?.answer;
  };

  it("is what the space's role allows, and never more", async () => {
    // An Editor in the space asks first, whatever they hold on the project.
    expect(await answer({ A: "default", P: "owner" })).toBe("asks_first");
    // A viewer's seat from before team roles is a Member's, who asks first.
    expect(await answer({ A: "viewer", P: "default" })).toBe("asks_first");
    // No seat in the space: the project's is the one they hold.
    expect(await answer({ P: "owner" })).toBe("goes_ahead");
    expect(await answer({ A: "tasks", P: "owner" })).toBe("asks_first");
    expect(await answer({ pod: "tasks", P: "owner" })).toBe("asks_first");
    // A role given on the project loosens it no more than a default seat.
    expect(await answer({ A: "readers", P: "deals" })).toBe("never");
  });
});

describe("deleting a record homed in a space", () => {
  it("asks the role held there, whatever space the door names", async () => {
    const { person, id } = await world({
      name: "homed",
      seats: { A: "readers", B: "default" },
      record: { kind: "task", space: null, home: "A", filed: [] },
      allowed: true,
    });
    for (const workspaceId of [null, SPACES.B])
      expect(
        (await recordDeleteAnswer(person, { workspaceId, entityId: id }))
          ?.answer
      ).toBe("never");
    await expect(
      assertRoleMayRemove(person, [{ workspaceId: null, entityId: id }])
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    // CONTROL: homed where they are an editor.
    await q(`update entities set home_workspace_id = $2 where id = $1`, [
      id,
      SPACES.B,
    ]);
    await assertRoleMayRemove(person, [{ workspaceId: null, entityId: id }]);
  });
});

describe("a space's live room carries every record of it", () => {
  const joins = async (seats: PlaceCase["seats"]) => {
    const { person } = await world({
      name: "room",
      seats,
      record: { kind: "task", space: "A", filed: [] },
      allowed: true,
    });
    return personReadsWholeStream(
      (await personGrantOf(db, person)) ?? undefined,
      SPACES.A
    );
  };

  it.each<[string, PlaceCase["seats"], boolean]>([
    ["a default seat", { A: "default" }, true],
    [
      "a role on a project that reads fewer records",
      { A: "default", P: "tasks" },
      false,
    ],
    [
      "a role on a project that names no record",
      { A: "default", P: "documents" },
      true,
    ],
    [
      "the space's owner, whatever their project role",
      { A: "owner", P: "tasks" },
      true,
    ],
    ["a limited role in the space", { A: "tasks" }, false],
  ])("%s: %j → %s", async (_name, seats, whole) => {
    expect(await joins(seats)).toBe(whole);
  });
});
