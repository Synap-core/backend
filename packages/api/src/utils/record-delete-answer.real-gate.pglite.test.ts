/**
 * Deleting a record in a space, through the REAL gate (`checkPermissionOrPropose`),
 * with what the person's role answers in the one table for answers
 * (`place_answers`). On PGlite with every @synap/database table; only the event
 * append and side effects are stubbed.
 *
 * Rows, each ruling out a wrong outcome:
 *  - with nothing stored, an editor's deletion asks first, as before: rules out
 *    "the table changed somebody's rights on the day it lands";
 *  - the pod says editors go ahead: it goes through, nothing is filed; rules out
 *    "the gate does not read the table";
 *  - a space says never: refused in words, nothing filed; the other space, which
 *    says nothing, still asks: rules out "a space's answer leaks to another";
 *  - the pod locks "asks first" and the space says "goes ahead": it asks; rules
 *    out "a lock is only a default";
 *  - an answer for editors does not reach a viewer: rules out "any row of the
 *    act counts for every role";
 *  - an AI acting for an editor who goes ahead still asks, and one acting for
 *    an editor who may never is refused: rules out "an AI gets more than its
 *    person", both ways;
 *  - the space's owner is not asked: a "never" for admins leaves them as they
 *    are; rules out "an owner can be locked out";
 *  - a purge: "never" refuses it, "goes ahead" does not let it through; rules
 *    out "deleting for good escapes the answer" and "goes ahead loosens it";
 *  - the check of the other removing doors (merge, undo of a creation, a pod
 *    admin's removal): "never" refuses in words, a space that says nothing and
 *    a record in no space pass, "asks first" leaves them their own way;
 *  - the table cannot be read: refused, nothing filed; rules out "a failed read
 *    falls back to a default".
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

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "../__tests__/pglite-ddl.js";
import { checkPermissionOrPropose } from "./permission-check.js";
import {
  assertRoleMayRemove,
  ROLE_NEVER_DELETES,
} from "./record-delete-answer.js";

const OWNER = randomUUID();
const ADMIN = randomUUID();
const EDITOR = randomUUID();
const VIEWER = randomUUID();
const AGENT = randomUUID();
const SPACE = randomUUID();
const OTHER_SPACE = randomUUID();
let PROFILE = "";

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

/** An answer as the writer stores it. */
async function answer(
  question: string,
  said: string,
  where: { workspaceId?: string; locked?: boolean } = {}
) {
  await q(
    `insert into place_answers (place, workspace_id, question, answer, locked_by, changed_by)
     values ($1, $2, $3, $4, $5, $6)`,
    [
      where.workspaceId ? "space" : "pod",
      where.workspaceId ?? null,
      question,
      said,
      where.locked ? "owner" : null,
      OWNER,
    ]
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
  for (const [id, email] of [
    [OWNER, "owner@x.test"],
    [ADMIN, "admin@x.test"],
    [EDITOR, "editor@x.test"],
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
      [VIEWER, "viewer"],
    ] as const)
      await q(
        `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, $3)`,
        [id, userId, role]
      );
  }
  const { rows } = await q<{ id: string }>(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints)
     values (gen_random_uuid(),'note','Note','kind','system','workspace',null,true,'{}'::jsonb) returning id`
  );
  PROFILE = rows[0]!.id;
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(`delete from proposals; delete from place_answers;`);
});

describe("deleting a record asks the person's role in the one table for answers", () => {
  it("with nothing stored, an editor's deletion asks first, as before", async () => {
    const perm = await deleteAs(EDITOR);
    expect(perm).toMatchObject({
      granted: false,
      proposalId: expect.any(String),
    });
    expect(await filed()).toBe(1);
  });

  it("the pod says editors go ahead: it goes through and nothing is filed", async () => {
    await answer("space:editor/record.delete", "goes_ahead");
    expect(await deleteAs(EDITOR)).toEqual({ granted: true });
    expect(await filed()).toBe(0);
  });

  it("a space says never: refused in words there; the other space still asks", async () => {
    await answer("space:editor/record.delete", "never", { workspaceId: SPACE });
    expect(await deleteAs(EDITOR)).toEqual({
      denied: true,
      reason: ROLE_NEVER_DELETES,
    });
    expect(await filed()).toBe(0);
    expect(await deleteAs(EDITOR, OTHER_SPACE)).toMatchObject({
      granted: false,
      proposalId: expect.any(String),
    });
  });

  it("the pod's lock holds over a space that says goes ahead", async () => {
    await answer("space:editor/record.delete", "asks_first", { locked: true });
    await answer("space:editor/record.delete", "goes_ahead", {
      workspaceId: SPACE,
    });
    expect(await deleteAs(EDITOR)).toMatchObject({
      granted: false,
      proposalId: expect.any(String),
    });
  });

  it("an answer for editors does not reach a viewer", async () => {
    await answer("space:editor/record.delete", "goes_ahead");
    expect(await deleteAs(VIEWER)).toMatchObject({
      granted: false,
      proposalId: expect.any(String),
    });
  });

  it("an AI acting for an editor gets no more than the editor", async () => {
    await answer("space:editor/record.delete", "goes_ahead");
    expect(await deleteAs(EDITOR, SPACE, AGENT)).not.toEqual({ granted: true });
    await h.client!.exec(`delete from place_answers;`);
    await answer("space:editor/record.delete", "never");
    expect(await deleteAs(EDITOR, SPACE, AGENT)).toEqual({
      denied: true,
      reason: ROLE_NEVER_DELETES,
    });
  });

  it("the space's owner is not asked", async () => {
    await answer("space:admin/record.delete", "never");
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
    await answer("space:editor/record.delete", "goes_ahead");
    expect(await purge()).not.toEqual({ granted: true });
    await h.client!.exec(`delete from place_answers; delete from proposals;`);
    await answer("space:editor/record.delete", "never");
    expect(await purge()).toEqual({ denied: true, reason: ROLE_NEVER_DELETES });
    expect(await filed()).toBe(0);
  });

  it("the other removing doors' check: never refuses in words; elsewhere and in no space it passes", async () => {
    await answer("space:editor/record.delete", "never", { workspaceId: SPACE });
    await expect(assertRoleMayRemove(EDITOR, [SPACE])).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: ROLE_NEVER_DELETES,
    });
    await expect(
      assertRoleMayRemove(EDITOR, [OTHER_SPACE, null])
    ).resolves.toBeUndefined();
    // "Asks first" is the deletion door's own: a merge or an undo keeps its way.
    await h.client!.exec(`delete from place_answers;`);
    await answer("space:editor/record.delete", "asks_first");
    await expect(assertRoleMayRemove(EDITOR, [SPACE])).resolves.toBeUndefined();
  });

  it("the table cannot be read: refused, nothing filed", async () => {
    await h.client!.exec(
      `alter table place_answers rename to place_answers_gone;`
    );
    try {
      const perm = await deleteAs(EDITOR);
      expect(perm).toMatchObject({ denied: true });
      expect(await filed()).toBe(0);
    } finally {
      await h.client!.exec(
        `alter table place_answers_gone rename to place_answers;`
      );
    }
  });
});
