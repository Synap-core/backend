/**
 * The writes that saved a row and only ECHOED now OWE their fact, in the
 * write's own transaction, on PGlite with every @synap/database table and the
 * REAL event outbox (0502):
 *   - a relation (`createRelationOwing`, `deleteRelationOwing`: a share's
 *     `visible_to` edge, `relations.createMany`, a capture's fallback edge, a
 *     cell's link): one `relation.<action>.completed` owed, its ONE events
 *     row the held echo appended under the owed id (never a second row);
 *   - a project seat (`addProjectMemberOwing`: a link's redeem, an invite's
 *     acceptance, `relations.grantAccess`): one `projectMember.create.completed`
 *     owed, the log row written under the owed id;
 *   - an API key (`owingKeyStore`, behind the `createAndVerify*Key` doors and
 *     the system-key door): one `apiKey.create.completed` owed, the log row under
 *     the owed id, and no key, hash or lookup hash in any payload.
 *   - a space's settings (`writeSettingsOwing`: exposure policy, delivery, icon,
 *     health ignores, intelligence service, source edges, the brief): one
 *     `workspace.update.completed` owed naming the changed KEYS, never a value;
 *     a write that changed nothing owes nothing.
 * A write whose owe fails rolls back: no row, no fact, no echo, no log row.
 *
 * NEGATIVE CONTROLS: drop the `oweEvent` from a helper and its "owes exactly
 * one fact" case goes red; owe after the commit (outside the transaction) and
 * the rollback case goes red (the row stays); drop `id`/`at` from the owed
 * fact and the "one events row" case goes red.
 *
 * Stubbed: the event repository (echoes recorded), the audit log (recorded),
 * and the delivery after commit (the row stays owed, so it can be read).
 * What this cannot see: each door's own wiring (it is covered by the
 * `echo-only-product-writes` tripwire, which refuses an echoing write that
 * owes nothing), and production Postgres constraints (PGlite has no FKs).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  failOwe: null as string | null,
  /** Every repository echo appended (after the commit). */
  echoes: [] as Array<Record<string, unknown>>,
  /** Every audit row the doors wrote. */
  audits: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  const record = async (e: Record<string, unknown>) => {
    h.echoes.push(e);
    return e;
  };
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: { append: record },
    EventRepository: class {
      append = record;
    },
  };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { captureOwedFacts } = await import("../__tests__/owed-facts.js");
  return {
    ...actual,
    ...captureOwedFacts(actual, () => undefined, {
      failType: () => h.failOwe,
    }),
    // Delivered after commit on a pod; here the row stays owed to be read.
    dispatchOwed: async () => 0,
  };
});
vi.mock("../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: async (opts: Record<string, unknown>) => {
    h.audits.push(opts);
    return null;
  },
}));

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import {
  createRelationOwing,
  deleteRelationOwing,
} from "./links/relation-writer.js";
import { addProjectMemberOwing } from "./project-member-fact.js";
import { owingKeyStore } from "./owing-key-create.js";
import { writeSettingsOwing } from "./workspace-settings-fact.js";
import { WorkspaceRepository } from "@synap/database";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);

const USER = randomUUID();
const WS = randomUUID();
const PROJECT = randomUUID();
const A = randomUUID();
const B = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const owedRows = (subjectKeyPrefix: string) =>
  q<{ id: string; type: string; payload: Record<string, unknown> }>(
    `select id, type, payload from event_outbox where subject_key like $1 order by seq`,
    [`${subjectKeyPrefix}%`]
  );

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
}, 120_000);

beforeEach(async () => {
  h.failOwe = null;
  h.echoes = [];
  h.audits = [];
  await q(`delete from event_outbox`);
});

describe("a relation is written with its fact", () => {
  const edge = () => ({
    id: randomUUID(),
    sourceEntityId: A,
    targetEntityId: B,
    type: "references",
    workspaceId: WS,
    userId: USER,
  });

  it("create owes exactly one fact, and its ONE events row is the echo under the owed id", async () => {
    const data = edge();
    const row = await createRelationOwing(data, {
      actingUserId: USER,
      origin: "sync",
    });
    const owed = await owedRows("relation:");
    expect(owed.map((o) => o.type)).toEqual(["relation.create.completed"]);
    expect(owed[0]!.payload).toMatchObject({
      data: { relationType: "references", fromEntityId: A, toEntityId: B },
      origin: "sync",
    });
    const echoes = h.echoes.filter(
      (e) => e.type === "relation.create.completed"
    );
    expect(echoes).toHaveLength(1);
    expect(echoes[0]!.id).toBe(owed[0]!.id);
    expect((echoes[0]!.data as Record<string, unknown>).relationType).toBe(
      "references"
    );
    expect(row.id).toBe(data.id);
  });

  it("a failed owe rolls the edge back: no row, no fact, no echo", async () => {
    h.failOwe = "relation.create.completed";
    const data = edge();
    await expect(
      createRelationOwing(data, { actingUserId: USER })
    ).rejects.toThrow();
    expect(
      await q(`select id from relations where id = $1`, [data.id])
    ).toEqual([]);
    expect(await owedRows("relation:")).toEqual([]);
    expect(h.echoes).toEqual([]);
  });

  it("a cell's edge names its cell, not a source entity", async () => {
    const cell = randomUUID();
    await createRelationOwing(
      {
        id: randomUUID(),
        sourceKind: "cell",
        sourceCellId: cell,
        targetKind: "entity",
        targetEntityId: B,
        type: "references",
        workspaceId: WS,
        userId: USER,
      },
      { actingUserId: USER }
    );
    const [owed] = await owedRows("relation:");
    expect(owed!.payload).toMatchObject({
      data: { relationType: "references", fromCellId: cell, toEntityId: B },
    });
    expect(
      (owed!.payload as { data: Record<string, unknown> }).data.fromEntityId
    ).toBeUndefined();
  });

  it("delete owes exactly one fact under the echo's id, and a failed owe keeps the edge", async () => {
    const data = edge();
    await createRelationOwing(data, { actingUserId: USER });
    await q(`delete from event_outbox`);
    h.echoes = [];
    const gone = {
      id: data.id,
      ownerUserId: USER,
      type: "references",
      sourceEntityId: A,
      targetEntityId: B,
      workspaceId: WS,
    };

    h.failOwe = "relation.delete.completed";
    await expect(
      deleteRelationOwing(gone, { actingUserId: USER })
    ).rejects.toThrow();
    expect(
      await q(`select id from relations where id = $1`, [data.id])
    ).toHaveLength(1);
    expect(await owedRows("relation:")).toEqual([]);
    expect(h.echoes).toEqual([]);

    h.failOwe = null;
    await deleteRelationOwing(gone, { actingUserId: USER });
    expect(
      await q(`select id from relations where id = $1`, [data.id])
    ).toEqual([]);
    const owed = await owedRows("relation:");
    expect(owed.map((o) => o.type)).toEqual(["relation.delete.completed"]);
    const echoes = h.echoes.filter(
      (e) => e.type === "relation.delete.completed"
    );
    expect(echoes).toHaveLength(1);
    expect(echoes[0]!.id).toBe(owed[0]!.id);
  });
});

describe("a project seat is written with its fact", () => {
  const seat = (userId: string) => ({
    member: { projectId: PROJECT, userId, role: "guest" as const },
    actingUserId: userId,
    workspaceId: WS,
    auditData: { projectId: PROJECT, role: "guest", inviteId: "i-1" },
  });

  it("owes exactly one fact; the log row is written under the owed id", async () => {
    const person = randomUUID();
    const row = await addProjectMemberOwing(seat(person));
    const owed = await owedRows("projectMember:");
    expect(owed.map((o) => o.type)).toEqual(["projectMember.create.completed"]);
    expect(owed[0]!.payload).toMatchObject({
      data: {
        projectId: PROJECT,
        userId: person,
        role: "guest",
        memberId: row.id,
      },
    });
    const logs = h.audits.filter(
      (a) => a.subjectType === "projectMember" && a.action === "create"
    );
    expect(logs).toHaveLength(1);
    expect(logs[0]!.id).toBe(owed[0]!.id);
    expect(logs[0]!.data).toMatchObject({ inviteId: "i-1" });
  });

  it("a failed owe rolls the seat back: no row, no fact, no log row", async () => {
    const person = randomUUID();
    h.failOwe = "projectMember.create.completed";
    await expect(addProjectMemberOwing(seat(person))).rejects.toThrow();
    expect(
      await q(`select id from project_members where user_id = $1`, [person])
    ).toEqual([]);
    expect(await owedRows("projectMember:")).toEqual([]);
    expect(h.audits).toEqual([]);
  });
});

describe("an API key is written with its fact", () => {
  const PLAIN = `synap_hub_test_${randomUUID().replace(/-/g, "")}`;
  const mint = (keyName: string) => {
    const keys = owingKeyStore(WS);
    const made = keys.store.create(
      {
        keyName,
        keyPrefix: "synap_hub_test_",
        key: PLAIN,
        scope: ["hub-protocol.read"],
        userId: USER,
        keyType: "hub_inbound",
      },
      USER
    );
    return { keys, made };
  };

  it("owes exactly one fact; the log row is under the owed id and carries no key material", async () => {
    const { keys, made } = mint("k-ok");
    const row = (await made) as { id: string };
    await keys.deliver(USER);
    const owed = await owedRows("apiKey:");
    expect(owed.map((o) => o.type)).toEqual(["apiKey.create.completed"]);
    const logs = h.audits.filter(
      (a) => a.subjectType === "apiKey" && a.action === "create"
    );
    expect(logs).toHaveLength(1);
    expect(logs[0]!.id).toBe(owed[0]!.id);
    expect(logs[0]!.subjectId).toBe(row.id);
    expect(logs[0]!.data).toEqual({
      keyName: "k-ok",
      keyPrefix: "synap_hub_test_",
      keyType: "hub_inbound",
    });
    // No key, hash or lookup hash in the fact, the log row or the echo.
    const seen = JSON.stringify([owed[0]!.payload, logs[0]!.data, h.echoes]);
    expect(seen).not.toContain(PLAIN);
    expect(seen).not.toMatch(/keyHash|keyLookupHash|\$2[aby]\$/);
    // Delivered once: a second `deliver` writes nothing more.
    await keys.deliver(USER);
    expect(h.audits.filter((a) => a.subjectType === "apiKey")).toHaveLength(1);
  });

  it("a failed owe rolls the key back: no row, no fact, no log row", async () => {
    h.failOwe = "apiKey.create.completed";
    const { keys, made } = mint("k-fail");
    await expect(made).rejects.toThrow();
    await keys.deliver(USER);
    expect(
      await q(`select id from api_keys where key_name = 'k-fail'`)
    ).toEqual([]);
    expect(await owedRows("apiKey:")).toEqual([]);
    expect(h.audits).toEqual([]);
    expect(h.echoes).toEqual([]);
  });
});

describe("a space's settings are written with their fact", () => {
  const ws = randomUUID();
  const SECRET = "https://private.example/hook-token-123";
  beforeAll(async () => {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'S',$2,'{}'::jsonb)`,
      [ws, USER]
    );
  });
  const write = (wrote = true) =>
    writeSettingsOwing({
      workspaceId: ws,
      userId: USER,
      changedKeys: ["deliveryTargets"],
      write: async (tx, events) => ({
        wrote,
        value: await new WorkspaceRepository(tx as never, events).mergeSettings(
          ws,
          { deliveryTargets: { [SECRET]: { setBy: USER } } } as never,
          USER
        ),
      }),
    });

  it("owes exactly one workspace.update naming the key, never the value", async () => {
    await write();
    const owed = await owedRows("workspace:");
    expect(owed.map((o) => o.type)).toEqual(["workspace.update.completed"]);
    expect(owed[0]!.payload).toMatchObject({
      data: { changedKeys: ["deliveryTargets"] },
    });
    expect(JSON.stringify(owed[0]!.payload)).not.toContain(SECRET);
  });

  it("a write that changed nothing owes nothing", async () => {
    await write(false);
    expect(await owedRows("workspace:")).toEqual([]);
  });

  it("a failed owe rolls the settings back", async () => {
    await q(`update workspaces set settings = '{}'::jsonb where id = $1`, [ws]);
    h.failOwe = "workspace.update.completed";
    await expect(write()).rejects.toThrow();
    const [row] = await q<{ settings: Record<string, unknown> }>(
      `select settings from workspaces where id = $1`,
      [ws]
    );
    expect(row!.settings.deliveryTargets).toBeUndefined();
    expect(await owedRows("workspace:")).toEqual([]);
  });
});
