/**
 * A broken rule that applies to ALL spaces is announced to its owner
 * (lane 6bd2af5c, 2026-11-30). `scanBrokenAutomations` used to select only
 * rules with a space (`workspace_id IS NOT NULL`), so a pod-wide rule the
 * breaker turned off (live: 3640f738, 10/10 failures, `status: error`) was
 * never announced to anyone.
 *
 * On PGlite through the real scan (its real SELECT and cooldown read) and the
 * real `personOfOwner`; the notification door is a recorder (it has its own
 * suites). Rows that rule out a wrong rule: a space rule still fans out to its
 * space (not to the owner); an agent-owned pod-wide rule tells the agent's
 * PERSON (not the agent); a pod-wide rule alerted inside the cooldown is not
 * alerted again; a rule with no person tells nobody and does not throw; a
 * rule whose person read FAILS is skipped and logged while the others are
 * still told (a failed read is not "no person", and it is not the scan's end).
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  toUser: [] as Array<Record<string, unknown>>,
  toSpace: [] as Array<Record<string, unknown>>,
  /** An owner whose person read FAILS (a dropped connection, say). */
  failOwner: null as string | null,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const personOfOwner = actual.personOfOwner as (
    db: unknown,
    id: string
  ) => Promise<string | null>;
  return {
    ...actual,
    db: drizzle(client),
    personOfOwner: async (db: unknown, id: string) => {
      if (id === h.failOwner) throw new Error("connection dropped");
      return personOfOwner(db, id);
    },
  };
});
vi.mock("../../notifications/NotificationService.js", () => ({
  NotificationService: {
    create: async (input: Record<string, unknown>) => {
      h.toUser.push(input);
      return "n1";
    },
    createForWorkspace: async (input: Record<string, unknown>) => {
      h.toSpace.push(input);
      return ["n1"];
    },
  },
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { automations, notifications, users } from "@synap/database/schema";
import { scanBrokenAutomations } from "./scan-broken-automations.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const WS = "22222222-2222-4222-8222-222222222222";
const PERSON = "33333333-3333-4333-8333-333333333333";
const AGENT = "55555555-5555-4555-8555-555555555555";

async function brokenRule(opts: {
  workspaceId: string | null;
  owner: string;
  /** When it moved to `error` (the writer stamps `updated_at`). Default 2 days ago. */
  brokeAt?: string;
}): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into automations (id, workspace_id, created_by, name, status, error_message, updated_at)
     values ($1, $2, $3, $4, 'error', 'Turned off automatically after 10 failed runs and no successes.', ${opts.brokeAt ?? "now() - interval '2 days'"})`,
    [id, opts.workspaceId, opts.owner, `rule-${id}`]
  );
  return id;
}

beforeAll(async () => {
  for (const t of [automations, notifications, users]) {
    await h.client!.exec(ddlFor(t as PgTable));
  }
}, 60_000);

beforeEach(async () => {
  h.failOwner = null;
  h.toUser.length = 0;
  h.toSpace.length = 0;
  await h.client!.exec(
    "delete from automations; delete from notifications; delete from users;"
  );
  await q(
    `insert into users (id, email, user_type) values ($1, 'p@x.test', 'human')`,
    [PERSON]
  );
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1, 'a@x.test', 'agent', $2)`,
    [AGENT, PERSON]
  );
});

describe("scanBrokenAutomations: rules for all spaces", () => {
  it("tells the owner of a broken rule that applies to all spaces", async () => {
    const a = await brokenRule({ workspaceId: null, owner: PERSON });
    const out = await scanBrokenAutomations();
    expect(out).toEqual({ scanned: 1, notified: 1 });
    expect(h.toSpace).toEqual([]);
    expect(h.toUser).toHaveLength(1);
    expect(h.toUser[0]).toMatchObject({
      type: "automation.broken",
      sourceId: a,
      userId: PERSON,
      workspaceId: null,
      data: { automationId: a, automationName: `rule-${a}` },
    });
  });

  it("an agent-owned rule tells the agent's person, not the agent", async () => {
    await brokenRule({ workspaceId: null, owner: AGENT });
    await scanBrokenAutomations();
    expect(h.toUser.map((n) => n.userId)).toEqual([PERSON]);
  });

  it("is told once per breakage: not again days later while it stays broken", async () => {
    const a = await brokenRule({
      workspaceId: null,
      owner: PERSON,
      brokeAt: "now() - interval '10 days'",
    });
    await q(
      `insert into notifications (id, type, source_id, user_id, created_at) values ($1, 'automation.broken', $2, $3, now() - interval '9 days')`,
      [randomUUID(), a, PERSON]
    );
    const out = await scanBrokenAutomations();
    expect(out).toEqual({ scanned: 1, notified: 0 });
    expect(h.toUser).toEqual([]);
  });

  it("is told again when it recovered and broke again (a newer breakage)", async () => {
    const a = await brokenRule({
      workspaceId: null,
      owner: PERSON,
      brokeAt: "now() - interval '1 hour'",
    });
    await q(
      `insert into notifications (id, type, source_id, user_id, created_at) values ($1, 'automation.broken', $2, $3, now() - interval '9 days')`,
      [randomUUID(), a, PERSON]
    );
    const out = await scanBrokenAutomations();
    expect(out).toEqual({ scanned: 1, notified: 1 });
    expect(h.toUser[0]).toMatchObject({ sourceId: a });
  });

  it("is not told twice inside the cooldown", async () => {
    const a = await brokenRule({ workspaceId: null, owner: PERSON });
    await q(
      `insert into notifications (id, type, source_id, user_id, created_at) values ($1, 'automation.broken', $2, $3, now() - interval '1 hour')`,
      [randomUUID(), a, PERSON]
    );
    const out = await scanBrokenAutomations();
    expect(out).toEqual({ scanned: 1, notified: 0 });
    expect(h.toUser).toEqual([]);
  });

  it("a rule with no person behind it tells nobody, and the scan goes on", async () => {
    await brokenRule({ workspaceId: null, owner: randomUUID() });
    const told = await brokenRule({ workspaceId: null, owner: PERSON });
    const out = await scanBrokenAutomations();
    expect(out).toEqual({ scanned: 2, notified: 1 });
    expect(h.toUser.map((n) => n.sourceId)).toEqual([told]);
  });

  it("a rule whose owner read FAILS is skipped, and the scan still tells the others", async () => {
    // Order-free: whichever row the scan reads first, an uncaught throw
    // rejects the whole scan.
    h.failOwner = randomUUID();
    await brokenRule({ workspaceId: null, owner: h.failOwner });
    const told = await brokenRule({ workspaceId: null, owner: PERSON });
    const space = await brokenRule({ workspaceId: WS, owner: PERSON });
    const out = await scanBrokenAutomations();
    expect(out).toEqual({ scanned: 3, notified: 2 });
    expect(h.toUser.map((n) => n.sourceId)).toEqual([told]);
    expect(h.toSpace.map((n) => n.sourceId)).toEqual([space]);
  });

  it("CONTROL: a space rule still fans out to its space", async () => {
    const a = await brokenRule({ workspaceId: WS, owner: PERSON });
    await scanBrokenAutomations();
    expect(h.toUser).toEqual([]);
    expect(h.toSpace).toHaveLength(1);
    expect(h.toSpace[0]).toMatchObject({ sourceId: a, workspaceId: WS });
  });
});
