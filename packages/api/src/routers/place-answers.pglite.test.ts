/**
 * `placeAnswers.*` — the doors of the Permissions page over the one table for
 * answers, through the REAL procedures on PGlite (every @synap/database table).
 * Stubbed: the db handle and the event append.
 *
 * Rows, each ruling out a wrong outcome:
 *  - a key, and an AI, may not change an answer, and nothing is written:
 *    rules out "whoever holds a key of the owner changes what roles may do";
 *  - an editor may not change their space's answer (the writer's sentence):
 *    rules out "the door decides who may, and the writer is never asked";
 *  - a setting nothing reads is refused: rules out "the page can store an
 *    answer that changes nothing";
 *  - what a reader sees: the pod's answer to everybody; a space's own only
 *    where they are an owner or admin; the lock only for an owner;
 *  - who changed it is named only to somebody who works with them; else the
 *    date alone: rules out "the page names anybody to anybody";
 *  - before the pod's answer changes: the spaces it holds in and those keeping
 *    their own, by name where the reader has a seat, the others as a number;
 *  - every change is in the history, from what to what.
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

// The reads inside @synap/database (the pod role among them) take `db` from
// its own client module, not from the package entry: route both onto PGlite.
vi.mock("../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../utils/audit-log.js", () => ({ auditLog: async () => null }));

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "../__tests__/pglite-ddl.js";
import { placeAnswersRouter } from "./place-answers.js";

const OWNER = randomUUID();
const ADMIN = randomUUID();
const EDITOR = randomUUID();
const STRANGER = randomUUID();
const AGENT = randomUUID();
const POD_ADMIN_SPACE = randomUUID();
const CLIENTS = randomUUID();
const RESEARCH = randomUUID();
const FINANCE = randomUUID();
const Q = "space:editor/record.delete";

const as = (userId: string, extra: Record<string, unknown> = {}) =>
  placeAnswersRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId,
    session: { identity: { id: userId } },
    ...extra,
  } as never);

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const stored = async () =>
  (await q<{ n: number }>(`select count(*)::int as n from place_answers`))
    .rows[0]!.n;

beforeAll(async () => {
  // One table per name: the schema exports some tables twice.
  const tables = new Map(
    (Object.values(schema) as unknown[])
      .filter((value): value is PgTable => is(value, PgTable))
      .map((table) => [getTableConfig(table).name, table])
  );
  for (const table of tables.values())
    await h.client!.exec(pgliteTableDdl(table));
  for (const [id, name] of [
    [OWNER, "Camille"],
    [ADMIN, "Noor"],
    [EDITOR, "Tomas"],
    [STRANGER, "Ines"],
  ] as const)
    await q(
      `insert into users (id, email, name, user_type) values ($1, $2, $3, 'human')`,
      [id, `${id}@x.test`, name]
    );
  await q(
    `insert into users (id, email, user_type, created_by_user_id, agent_type)
     values ($1, 'agent@x.test', 'agent', $2, 'claude-code')`,
    [AGENT, OWNER]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings, system_slug)
     values ($1, 'Pod Admin', $2, '{}'::jsonb, 'pod-admin')`,
    [POD_ADMIN_SPACE, OWNER]
  );
  for (const [id, name] of [
    [CLIENTS, "Clients"],
    [RESEARCH, "Research"],
    [FINANCE, "Finance"],
  ] as const)
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, $2, $3, '{}'::jsonb)`,
      [id, name, OWNER]
    );
  for (const [workspaceId, userId, role] of [
    [POD_ADMIN_SPACE, OWNER, "owner"],
    [CLIENTS, OWNER, "owner"],
    [CLIENTS, ADMIN, "admin"],
    [CLIENTS, EDITOR, "editor"],
    [RESEARCH, OWNER, "owner"],
    [RESEARCH, ADMIN, "editor"],
    [FINANCE, OWNER, "owner"],
    [FINANCE, STRANGER, "editor"],
  ] as const)
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, $3)`,
      [workspaceId, userId, role]
    );
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    `delete from place_answers; delete from place_answer_changes;`
  );
});

describe("placeAnswers.change", () => {
  it("a key and an AI are refused, and nothing is written", async () => {
    const change = {
      question: Q,
      workspaceId: null,
      answer: "goes_ahead",
    };
    await expect(
      as(OWNER, { keyType: "user_pat" }).change(change)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      as(OWNER, { agentUserId: AGENT }).change(change)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await stored()).toBe(0);
  });

  it("an editor may not change their space's answer; its admin may", async () => {
    const change = { question: Q, workspaceId: CLIENTS, answer: "never" };
    await expect(as(EDITOR).change(change)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Only the space's owners and admins can change this.",
    });
    expect(await stored()).toBe(0);
    await expect(as(ADMIN).change(change)).resolves.toEqual({
      answer: "never",
      lockedBy: null,
    });
  });

  it("a setting nothing reads is refused", async () => {
    await expect(
      as(OWNER).change({
        question: "space:editor/record.change",
        workspaceId: null,
        answer: "never",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await stored()).toBe(0);
  });
});

describe("placeAnswers.forRole", () => {
  it("the pod's answer to everybody; a space's own only to its owners and admins", async () => {
    await as(OWNER).change({
      question: Q,
      workspaceId: null,
      answer: "goes_ahead",
    });
    await as(ADMIN).change({
      question: Q,
      workspaceId: CLIENTS,
      answer: "never",
    });

    const editor = await as(EDITOR).forRole({ role: "space:editor" });
    expect(editor.pod).toEqual({
      mayChange: false,
      mayLock: false,
      isOwner: false,
    });
    expect(editor.spaces).toEqual([]);
    expect(editor.acts).toHaveLength(1);
    expect(editor.acts[0]).toMatchObject({
      act: "record.delete",
      default: "asks_first",
      pod: { answer: "goes_ahead", lockedBy: null },
      spaces: [],
    });

    const admin = await as(ADMIN).forRole({ role: "space:editor" });
    expect(admin.spaces).toEqual([
      { id: CLIENTS, name: "Clients", mayChange: true, mayLock: false },
    ]);
    expect(admin.acts[0]!.spaces).toEqual([
      { id: CLIENTS, own: expect.objectContaining({ answer: "never" }) },
    ]);

    const owner = await as(OWNER).forRole({ role: "space:editor" });
    expect(owner.pod).toEqual({
      mayChange: true,
      mayLock: true,
      isOwner: true,
    });
    expect(owner.spaces.map((s) => [s.name, s.mayLock])).toEqual([
      ["Clients", true],
      ["Finance", true],
      ["Research", true],
    ]);
  });

  it("who changed it is named only to somebody who works with them", async () => {
    await as(ADMIN).change({
      question: Q,
      workspaceId: CLIENTS,
      answer: "never",
    });
    await as(OWNER).change({
      question: Q,
      workspaceId: null,
      answer: "goes_ahead",
    });

    const owner = await as(OWNER).forRole({ role: "space:editor" });
    expect(owner.acts[0]!.pod?.changedBy).toBe("Camille");
    const clients = owner.acts[0]!.spaces.find((s) => s.id === CLIENTS);
    expect(clients?.own?.changedBy).toBe("Noor");

    // Ines shares a space with Camille (Finance): named.
    const ines = await as(STRANGER).forRole({ role: "space:editor" });
    expect(ines.acts[0]!.pod?.changedBy).toBe("Camille");

    // Somebody who shares no space with the pod's owner: the date alone.
    await q(
      `delete from workspace_members where workspace_id = $1 and user_id = $2`,
      [FINANCE, OWNER]
    );
    try {
      const alone = await as(STRANGER).forRole({ role: "space:editor" });
      expect(alone.acts[0]!.pod?.changedBy).toBeNull();
      expect(alone.acts[0]!.pod?.changedAt).toBeInstanceOf(Date);
    } finally {
      await q(
        `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner')`,
        [FINANCE, OWNER]
      );
    }
  });
});

describe("placeAnswers.preview", () => {
  it("names the spaces the reader can open, the rest as a number", async () => {
    await as(ADMIN).change({
      question: Q,
      workspaceId: CLIENTS,
      answer: "never",
    });
    const admin = await as(ADMIN).preview({ question: Q });
    expect(admin).toEqual({
      holdsIn: [{ id: RESEARCH, name: "Research" }],
      keepsOwn: [{ id: CLIENTS, name: "Clients", answer: "never" }],
      notOpened: 1,
    });
  });
});

describe("placeAnswers.history", () => {
  it("every change, from what to what, newest first", async () => {
    await as(OWNER).change({
      question: Q,
      workspaceId: null,
      answer: "goes_ahead",
    });
    await as(OWNER).change({ question: Q, workspaceId: null, answer: null });
    const rows = await as(OWNER).history({
      role: "space:editor",
      act: "record.delete",
    });
    expect(
      rows.map((r) => [r.place, r.answerBefore, r.answerAfter, r.changedBy])
    ).toEqual([
      ["pod", "goes_ahead", null, "Camille"],
      ["pod", null, "goes_ahead", "Camille"],
    ]);
  });
});
