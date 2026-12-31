/**
 * Deleting a record in a space, through the REAL gate (`checkPermissionOrPropose`),
 * with what the person's TEAM ROLE answers (0597): the role their seat points
 * to, else the default row of their seat's role. On PGlite with every
 * @synap/database table and the real 0597 migration (its five default rows);
 * only the event append and side effects are stubbed. Adapted from the role
 * settings test of PR #2968, whose per-place answers team roles replace.
 *
 * Rows, each ruling out a wrong outcome:
 *  - with no role given and no answer changed, an editor's deletion asks
 *    first, as before: rules out "team roles changed somebody's rights on the
 *    day they land";
 *  - the Editor row says go ahead: it goes through, nothing is filed; rules
 *    out "the gate does not read the role";
 *  - a custom role that never deletes, held by one editor in one space:
 *    refused in words there; the same person in another space (no role
 *    given there) still asks; ANOTHER editor in the same space still asks
 *    (NEGATIVE CONTROL: rules out "an answer is keyed by the member role, so
 *    it reaches every editor");
 *  - an answer for the Editor row does not reach a viewer; a "goes ahead" for
 *    deleting on the Viewer row is refused when stored and, stored by hand,
 *    still lets a plain viewer delete nothing (a role never goes beyond its
 *    base);
 *  - an AI acting for an editor who goes ahead still asks, and one acting for
 *    an editor who may never is refused: rules out "an AI gets more than its
 *    person", both ways;
 *  - the space's owner is not asked: a "never" on the Admin row leaves them
 *    as they are; rules out "an owner can be locked out";
 *  - a purge: "never" refuses it, "goes ahead" does not let it through;
 *  - the check of the other removing doors (merge, undo of a creation, a pod
 *    admin's removal): "never" refuses in words, a space where the role is
 *    not held and a record in no space pass, "asks first" leaves them their
 *    own way;
 *  - the roles cannot be read: refused, nothing filed; rules out "a failed
 *    read falls back to a default".
 *
 * Writing (the old table's "write", now the act `record.change`), one table:
 *  - an editor writes by default, and an Editor row that never changes
 *    refuses them in words: rules out "the gate keeps a table of its own
 *    beside the row";
 *  - a viewer's write is refused in words and nothing is filed ("viewer can
 *    only view"), also when the Viewer row says go ahead (CONTROL: the same
 *    answer on the Editor row lets an editor through): rules out "a viewer's
 *    write is filed as a request" and "an edited row makes a viewer a writer";
 *  - an AI acting for an editor whose row never changes is refused, and
 *    without that answer it is not (CONTROL): rules out "an AI is judged on
 *    the editor table, not its person's role".
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
        // PGlite is ONE connection: run a transaction body on the same handle.
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: globalThis.crypto.randomUUID() }) }
  );
  const db = await h.init();
  return { ...actual, db, getDb: async () => db, eventRepository };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("./audit-log.js", () => ({ auditLog: vi.fn(async () => null) }));
vi.mock("./domain-mutation.js", () => ({
  recordDomainMutation: vi.fn(async () => undefined),
}));
vi.mock("./split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "../__tests__/pglite-ddl.js";
import { GrantRoleRepository } from "@synap/database";
import {
  checkPermissionOrPropose,
  ROLE_NEVER_DOES,
} from "./permission-check.js";
import {
  assertRoleMayRemove,
  ROLE_NEVER_DELETES,
} from "./record-delete-answer.js";

const OWNER = randomUUID();
const ADMIN = randomUUID();
const EDITOR = randomUUID();
const EDITOR_TWO = randomUUID();
const VIEWER = randomUUID();
const AGENT = randomUUID();
const SPACE = randomUUID();
const OTHER_SPACE = randomUUID();
let PROFILE = "";
let CREW = "";

const MIGRATION_0597 = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../database/migrations/0597_team_roles.sql"
  ),
  "utf8"
);

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function seedRecord(workspaceId: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties)
     values ($1, $2, $3, $4, 'note', 'A note', '{}'::jsonb)`,
    [id, OWNER, workspaceId, PROFILE]
  );
  return id;
}

/** A default row's answer, as the write door stores it. */
async function rowSays(systemKey: string, said: string) {
  await q(
    `update grant_roles set acts = jsonb_build_object('record.delete', $2::text) where system_key = $1`,
    [systemKey, said]
  );
}

/** A custom role's answer. */
async function crewSays(said: string) {
  await q(
    `update grant_roles set acts = jsonb_build_object('record.delete', $1::text) where id = $2`,
    [said, CREW]
  );
}

async function deleteAs(
  person: string,
  workspaceId = SPACE,
  agentUserId?: string
) {
  const id = await seedRecord(workspaceId);
  return checkPermissionOrPropose({
    userId: person,
    ...(agentUserId ? { agentUserId } : {}),
    workspaceId,
    subjectType: "entity",
    action: "delete",
    source: agentUserId ? "intelligence" : "user",
    data: { id },
  });
}

const filed = async () =>
  (await q<{ n: number }>(`select count(*)::int as n from proposals`)).rows[0]!
    .n;

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));
  // The real migration: its five default rows, checks and pointer keys.
  await h.client!.exec(MIGRATION_0597);
  const { rows: crew } = await q<{ id: string }>(
    `insert into grant_roles (name, permissions, for_people, base, came_from)
     values ('Crew', array['entity.*.read','entity.*.create','entity.*.update','entity.*.delete'], true, 'editor', 'person')
     returning id`
  );
  CREW = crew[0]!.id;
  const [viewerRow] = (
    await q<{ id: string }>(
      `select id from grant_roles where system_key = 'viewer'`
    )
  ).rows;
  for (const [id, email] of [
    [OWNER, "owner@x.test"],
    [ADMIN, "admin@x.test"],
    [EDITOR, "editor@x.test"],
    [EDITOR_TWO, "editor2@x.test"],
    [VIEWER, "viewer@x.test"],
  ] as const)
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, email]
    );
  await q(
    `insert into users (id, email, user_type, created_by_user_id, agent_type)
     values ($1, 'agent@x.test', 'agent', $2, 'claude-code')`,
    [AGENT, EDITOR]
  );
  for (const [id, name] of [
    [SPACE, "Clients"],
    [OTHER_SPACE, "Research"],
  ] as const) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, $2, $3, '{}'::jsonb)`,
      [id, name, OWNER]
    );
    for (const [userId, role] of [
      [OWNER, "owner"],
      [ADMIN, "admin"],
      [EDITOR, "editor"],
      [EDITOR_TWO, "editor"],
      [VIEWER, "viewer"],
    ] as const)
      await q(
        `insert into workspace_members (workspace_id, user_id, role, team_role_id) values ($1, $2, $3, $4)`,
        // Only EDITOR, only in SPACE, holds the custom role. The viewer was
        // chosen: one from before team roles is a Member.
        [
          id,
          userId,
          role,
          userId === EDITOR && id === SPACE
            ? CREW
            : userId === VIEWER
              ? viewerRow!.id
              : null,
        ]
      );
  }
  const { rows } = await q<{ id: string }>(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints)
     values (gen_random_uuid(),'note','Note','kind','system','workspace',null,true,'{}'::jsonb) returning id`
  );
  PROFILE = rows[0]!.id;
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    `delete from proposals; update grant_roles set acts = '{}'::jsonb;`
  );
});

describe("deleting a record asks the person's team role", () => {
  it("with no answer changed, an editor's deletion asks first, as before", async () => {
    for (const person of [EDITOR, EDITOR_TWO]) {
      const perm = await deleteAs(person);
      expect(perm).toMatchObject({
        granted: false,
        proposalId: expect.any(String),
      });
    }
    expect(await filed()).toBe(2);
  });

  it("the Editor row says go ahead: a plain editor's deletion goes through, nothing filed", async () => {
    await rowSays("editor", "goes_ahead");
    expect(await deleteAs(EDITOR_TWO)).toEqual({ granted: true });
    expect(await filed()).toBe(0);
  });

  it("a custom role's never reaches its holder there, and no other editor", async () => {
    await crewSays("never");
    expect(await deleteAs(EDITOR)).toEqual({
      denied: true,
      reason: ROLE_NEVER_DELETES,
    });
    expect(await filed()).toBe(0);
    // The same person where the role is not given.
    expect(await deleteAs(EDITOR, OTHER_SPACE)).toMatchObject({
      granted: false,
      proposalId: expect.any(String),
    });
    // NEGATIVE CONTROL: another editor of the same space.
    expect(await deleteAs(EDITOR_TWO)).toMatchObject({
      granted: false,
      proposalId: expect.any(String),
    });
  });

  it("an answer for the Editor row does not reach a viewer, who never deletes", async () => {
    await rowSays("editor", "goes_ahead");
    expect(await deleteAs(VIEWER)).toEqual({
      denied: true,
      reason: ROLE_NEVER_DELETES,
    });
    expect(await filed()).toBe(0);
  });

  it("a viewer is never let delete, whatever the Viewer row stores: refused to store, and read as never", async () => {
    const viewerRow = (
      await q<{ id: string }>(
        `select id from grant_roles where system_key = 'viewer'`
      )
    ).rows[0]!;
    // The write door refuses it.
    await expect(
      new GrantRoleRepository(h.db as never).setActs(viewerRow.id, {
        "record.delete": "goes_ahead",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // Stored by hand (an older release, a raw write), it still lets nobody delete.
    await rowSays("viewer", "goes_ahead");
    expect(await deleteAs(VIEWER)).toEqual({
      denied: true,
      reason: ROLE_NEVER_DELETES,
    });
    expect(await filed()).toBe(0);
  });

  it("an AI acting for an editor gets no more than the editor", async () => {
    await crewSays("goes_ahead");
    expect(await deleteAs(EDITOR, SPACE, AGENT)).not.toEqual({ granted: true });
    await crewSays("never");
    expect(await deleteAs(EDITOR, SPACE, AGENT)).toEqual({
      denied: true,
      reason: ROLE_NEVER_DELETES,
    });
  });

  it("the space's owner is not asked", async () => {
    await rowSays("admin", "never");
    expect(await deleteAs(OWNER)).toEqual({ granted: true });
    expect(await deleteAs(ADMIN)).toEqual({
      denied: true,
      reason: ROLE_NEVER_DELETES,
    });
  });

  it("a purge is refused where deleting is never, and never let through by goes ahead", async () => {
    const purge = async () =>
      checkPermissionOrPropose({
        userId: EDITOR,
        workspaceId: SPACE,
        subjectType: "entity",
        action: "purge",
        source: "user",
        data: { id: await seedRecord(SPACE) },
      });
    await crewSays("goes_ahead");
    expect(await purge()).not.toEqual({ granted: true });
    await h.client!.exec(`delete from proposals;`);
    await crewSays("never");
    expect(await purge()).toEqual({ denied: true, reason: ROLE_NEVER_DELETES });
    expect(await filed()).toBe(0);
  });

  it("the other removing doors' check: never refuses in words; elsewhere and in no space it passes", async () => {
    await crewSays("never");
    await expect(
      assertRoleMayRemove(EDITOR, [{ workspaceId: SPACE }])
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: ROLE_NEVER_DELETES,
    });
    await expect(
      assertRoleMayRemove(EDITOR, [
        { workspaceId: OTHER_SPACE },
        { workspaceId: null },
      ])
    ).resolves.toBeUndefined();
    await expect(
      assertRoleMayRemove(EDITOR_TWO, [{ workspaceId: SPACE }])
    ).resolves.toBeUndefined();
    // "Asks first" is the deletion door's own: a merge or an undo keeps its way.
    await crewSays("asks_first");
    await expect(
      assertRoleMayRemove(EDITOR, [{ workspaceId: SPACE }])
    ).resolves.toBeUndefined();
  });

  it("a record in a project is asked at its project seat, the nearest place", async () => {
    // EDITOR_TWO holds Crew on the project only; their space seat is a plain
    // Editor. Crew never deletes.
    const project = randomUUID();
    await q(
      `insert into projects (id, user_id, workspace_id, name) values ($1, $2, $3, 'Site A')`,
      [project, OWNER, SPACE]
    );
    await q(
      `insert into project_members (project_id, user_id, role, team_role_id) values ($1, $2, 'editor', $3)`,
      [project, EDITOR_TWO, CREW]
    );
    await crewSays("never");
    const inProject = await seedRecord(SPACE);
    await q(
      `insert into relations (user_id, workspace_id, source_entity_id, target_entity_id, type)
       values ($1, $2, $3, $4, 'belongs_to_project')`,
      [OWNER, SPACE, inProject, project]
    );
    const deleteRecord = (id: string) =>
      checkPermissionOrPropose({
        userId: EDITOR_TWO,
        workspaceId: SPACE,
        subjectType: "entity",
        action: "delete",
        source: "user",
        data: { id },
      });
    expect(await deleteRecord(inProject)).toEqual({
      denied: true,
      reason: ROLE_NEVER_DELETES,
    });
    // A record of the same space in no project: the space seat answers.
    expect(await deleteRecord(await seedRecord(SPACE))).toMatchObject({
      granted: false,
      proposalId: expect.any(String),
    });
    await expect(
      assertRoleMayRemove(EDITOR_TWO, [
        { workspaceId: SPACE, entityId: inProject },
      ])
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("the roles cannot be read: refused, nothing filed", async () => {
    await h.client!.exec(`alter table grant_roles rename to grant_roles_gone;`);
    try {
      const perm = await deleteAs(EDITOR_TWO);
      expect(perm).toMatchObject({ denied: true });
      expect(await filed()).toBe(0);
    } finally {
      await h.client!.exec(
        `alter table grant_roles_gone rename to grant_roles;`
      );
    }
  });
});

describe("writing asks the person's team role, the one table", () => {
  /** A default row's answer for one act. */
  const rowSaysFor = (systemKey: string, act: string, said: string) =>
    q(
      `update grant_roles set acts = jsonb_build_object($2::text, $3::text) where system_key = $1`,
      [systemKey, act, said]
    );
  const createAs = (
    person: string,
    workspaceId = OTHER_SPACE,
    agentUserId?: string
  ) =>
    checkPermissionOrPropose({
      userId: person,
      ...(agentUserId ? { agentUserId } : {}),
      workspaceId,
      subjectType: "entity",
      action: "create",
      source: agentUserId ? "intelligence" : "user",
      data: { type: "note", title: "A new note" },
    });

  it("an editor writes by default; an Editor row that never changes refuses them", async () => {
    expect(await createAs(EDITOR_TWO)).toEqual({ granted: true });
    await rowSaysFor("editor", "record.change", "never");
    expect(await createAs(EDITOR_TWO)).toEqual({
      denied: true,
      reason: ROLE_NEVER_DOES,
    });
    expect(await filed()).toBe(0);
  });

  it("a viewer's write is refused in words, never filed, even when the Viewer row says go ahead", async () => {
    // "Viewer can only view": the default Viewer row never changes things.
    expect(await createAs(VIEWER)).toEqual({
      denied: true,
      reason: ROLE_NEVER_DOES,
    });
    await rowSaysFor("viewer", "record.change", "goes_ahead");
    expect(await createAs(VIEWER)).toEqual({
      denied: true,
      reason: ROLE_NEVER_DOES,
    });
    expect(await filed()).toBe(0);
    // CONTROL: the same answer is honoured on a row above Viewer.
    await rowSaysFor("editor", "record.change", "goes_ahead");
    expect(await createAs(EDITOR_TWO)).toEqual({ granted: true });
  });

  it("an AI acting for an editor goes no further than the editor's row", async () => {
    // CONTROL: the default Editor row changes things, so the AI is not refused.
    expect(await createAs(EDITOR, OTHER_SPACE, AGENT)).not.toMatchObject({
      denied: true,
    });
    await rowSaysFor("editor", "record.change", "never");
    expect(await createAs(EDITOR, OTHER_SPACE, AGENT)).toEqual({
      denied: true,
      reason: ROLE_NEVER_DOES,
    });
  });
});
