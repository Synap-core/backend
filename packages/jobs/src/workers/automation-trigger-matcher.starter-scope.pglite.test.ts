/**
 * A playbook's run widens the trigger matcher to the automations COMPOSED into
 * the playbook (`playbook_automations`): they also fire on that run's events.
 * A `starter` row (an automation whose own flow starts the playbook, written by
 * the automation write door for the Process read) is not composed into its
 * runs: it must not widen, or an automation that starts a playbook would fire
 * again, and start it again, from inside a run in a space it does not watch.
 *
 * Real: `composedIntoPlaybookWhere` run on PGlite over the real table shape.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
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
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client);
  return { ...actual, db: h.db };
});

vi.mock("@synap/events", () => ({ getBoss: () => ({}) }));

import { playbookAutomations } from "@synap/database";
import { composedIntoPlaybookWhere } from "./automation-trigger-matcher.js";

const PB = randomUUID();
const OTHER_PB = randomUUID();
const ACTIVATOR = randomUUID();
const MEMBER = randomUUID();
const STARTER = randomUUID();
const ELSEWHERE = randomUUID();

beforeAll(async () => {
  await h.client!.exec(`
    CREATE TABLE "playbook_automations" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "playbook_id" uuid NOT NULL,
      "automation_id" uuid NOT NULL,
      "role" text,
      "sort_order" integer,
      "created_at" timestamptz NOT NULL DEFAULT now(),
      "updated_at" timestamptz NOT NULL DEFAULT now()
    );
  `);
  await h.client!.query(
    `INSERT INTO playbook_automations (playbook_id, automation_id, role) VALUES
      ($1, $3, 'activator'), ($1, $4, NULL), ($1, $5, 'starter'), ($2, $6, 'activator')`,
    [PB, OTHER_PB, ACTIVATOR, MEMBER, STARTER, ELSEWHERE]
  );
});

describe("the automations composed into a playbook's runs", () => {
  it("are its rows of every role, a NULL role included, but never a starter", async () => {
    const db = h.db as {
      select: (f: unknown) => {
        from: (t: unknown) => {
          where: (w: unknown) => Promise<Array<{ automationId: string }>>;
        };
      };
    };
    const rows = await db
      .select({ automationId: playbookAutomations.automationId })
      .from(playbookAutomations)
      .where(composedIntoPlaybookWhere(PB));
    expect(rows.map((r) => r.automationId).sort()).toEqual(
      [ACTIVATOR, MEMBER].sort()
    );
  });
});
