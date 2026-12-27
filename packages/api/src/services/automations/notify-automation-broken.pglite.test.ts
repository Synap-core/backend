/**
 * An automation the pod turned off is announced, by the built-in rule on its
 * `automation.turned_off` fact: a space's to the space's members, one that
 * applies to ALL spaces to its owner (lane 6bd2af5c, 2026-11-30: 3640f738 was
 * never announced to anyone), once per breakage.
 *
 * On PGlite through the rule's real effect, the real read of the row and of
 * what was already told, and the real `personOfOwner`; the notification door is
 * a recorder that leaves its row (it has its own suites). Rows that rule out a
 * wrong rule: a space's is not told to its owner; an agent-owned pod-wide one
 * tells the agent's PERSON; a failed person read throws (the job retries), it
 * is not "no person". That the move owes the fact: jobs
 * `ai-dispatch-guardrails.pglite`.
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
  /** The row the notification door leaves, which the next delivery reads. */
  leaveRow: async (_sourceId: unknown): Promise<void> => undefined,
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
      await h.leaveRow(input.sourceId);
      return "n1";
    },
    createForWorkspace: async (input: Record<string, unknown>) => {
      h.toSpace.push(input);
      await h.leaveRow(input.sourceId);
      return ["n1"];
    },
  },
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { automations, notifications, users } from "@synap/database/schema";
import {
  BUILT_IN_REACTIONS,
  factReactionMatches,
  type ReactionFact,
} from "@synap/jobs/utils/reactions.js";
import { tellAutomationBrokenReactionEffect } from "../reactions/tell-automation-broken-effect.js";
import { announceUntoldBrokenAutomations } from "./notify-automation-broken.js";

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
}): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into automations (id, workspace_id, created_by, name, status, error_message)
     values ($1, $2, $3, $4, 'error', 'Turned off automatically after 10 failed runs and no successes.')`,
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
  h.leaveRow = async (sourceId) => {
    await q(
      `insert into notifications (id, type, source_id, created_at) values ($1, 'automation.broken', $2, now())`,
      [randomUUID(), sourceId]
    );
  };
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

const FACT = "automation.turned_off.completed";

/** The rule's effect on the fact, as the reactions job runs it: was anybody told? */
async function deliver(
  automationId: string,
  occurredAt = new Date(Date.now() - 60 * 60_000)
): Promise<boolean> {
  const rules = BUILT_IN_REACTIONS.filter((r) =>
    factReactionMatches(r, { type: FACT })
  );
  expect(rules.map((r) => r.do.effect)).toEqual(["tell_automation_broken"]);
  const fact = {
    subjectId: automationId,
    userId: PERSON,
    occurredAt: occurredAt.toISOString(),
  } as ReactionFact;
  let told = false;
  for (const w of await tellAutomationBrokenReactionEffect.planFact!(
    fact,
    rules[0]!
  )) {
    const r = await tellAutomationBrokenReactionEffect.apply(w, {} as never);
    told ||= r.status === "applied";
  }
  return told;
}

describe("an automation the pod turned off is announced", () => {
  it("one that applies to all spaces is told to its owner", async () => {
    const a = await brokenRule({ workspaceId: null, owner: PERSON });
    expect(await deliver(a)).toBe(true);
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

  it("a space's is told to its space, not its owner", async () => {
    const a = await brokenRule({ workspaceId: WS, owner: PERSON });
    expect(await deliver(a)).toBe(true);
    expect(h.toUser).toEqual([]);
    expect(h.toSpace).toHaveLength(1);
    expect(h.toSpace[0]).toMatchObject({ sourceId: a, workspaceId: WS });
  });

  it("an agent-owned one tells the agent's person, not the agent", async () => {
    await deliver(await brokenRule({ workspaceId: null, owner: AGENT }));
    expect(h.toUser.map((n) => n.userId)).toEqual([PERSON]);
  });

  it("a redelivered fact tells nobody again", async () => {
    for (const workspaceId of [null, WS]) {
      const a = await brokenRule({ workspaceId, owner: PERSON });
      expect(await deliver(a)).toBe(true);
      expect(await deliver(a)).toBe(false);
    }
    expect(h.toUser).toHaveLength(1);
    expect(h.toSpace).toHaveLength(1);
  });

  it("is told again when it recovered and broke again (a newer breakage)", async () => {
    const a = await brokenRule({ workspaceId: null, owner: PERSON });
    await q(
      `insert into notifications (id, type, source_id, user_id, created_at) values ($1, 'automation.broken', $2, $3, now() - interval '9 days')`,
      [randomUUID(), a, PERSON]
    );
    expect(await deliver(a)).toBe(true);
  });

  it("switched back on before the fact arrived: nothing to say", async () => {
    const a = await brokenRule({ workspaceId: null, owner: PERSON });
    await q("update automations set status = 'active' where id = $1", [a]);
    expect(await deliver(a)).toBe(false);
    expect(h.toUser).toEqual([]);
  });

  it("no person behind it tells nobody; a person read that FAILS throws, so the job retries", async () => {
    const orphan = await brokenRule({ workspaceId: null, owner: randomUUID() });
    expect(await deliver(orphan)).toBe(false);
    h.failOwner = randomUUID();
    const unread = await brokenRule({ workspaceId: null, owner: h.failOwner });
    await expect(deliver(unread)).rejects.toThrow(/connection dropped/);
    expect(h.toUser).toEqual([]);
  });
});

/**
 * Reverts that turn it red: drop the `updatedAt` bound of
 * `announceUntoldBrokenAutomations` (the old one is told), or call the
 * notification door instead of `notifyAutomationBroken` (told twice).
 */
describe("at boot, the ones an older version turned off and never announced", () => {
  const brokeAgo = async (ago: string) => {
    const id = await brokenRule({ workspaceId: null, owner: PERSON });
    await q(
      `update automations set updated_at = now() - $2::interval where id = $1`,
      [id, ago]
    );
    return id;
  };

  it("each recent one is told once, whatever the number of boots; an old one never", async () => {
    const recent = await brokeAgo("2 hours");
    await brokeAgo("8 days");
    const told = await brokeAgo("1 day");
    await h.leaveRow(told);
    expect(await announceUntoldBrokenAutomations()).toBe(1);
    expect(await announceUntoldBrokenAutomations()).toBe(0);
    expect(h.toUser.map((n) => n.sourceId)).toEqual([recent]);
  });

  it("one that cannot be told does not stop the next, and is told at the next boot", async () => {
    h.failOwner = randomUUID();
    const unread = await brokenRule({ workspaceId: null, owner: h.failOwner });
    await q(`update automations set updated_at = now() where id = $1`, [
      unread,
    ]);
    const fine = await brokeAgo("1 hour");
    expect(await announceUntoldBrokenAutomations()).toBe(1);
    expect(h.toUser.map((n) => n.sourceId)).toEqual([fine]);
  });
});
