/**
 * A cron automation that names no zone runs in its owner's (decision 4dd3094e,
 * finding 717a983d): the zone a schedule activator defaults to,
 * `personTimeZone`. A zone it names wins, and an edit that leaves the zone out
 * keeps the one the row has, so no stored automation moves its hour.
 *
 * Real: the automations router doors (`create`, `update`), `insertAutomation`,
 * `withCronTimezone`, `personTimeZone`, the cron clock.
 * Tables: `users` (with the person's zone), `automations`, `pod_members`.
 */
// No compiled start owns the automation under test: this file is not about the
// process-owns-starts guard (`automations.compiled-start-guard.pglite.test.ts`).
vi.mock("../services/playbooks/playbook-automation-links.js", async (orig) => ({
  ...(await orig<
    typeof import("../services/playbooks/playbook-automation-links.js")
  >()),
  readCompiledStartOwner: async () => null,
}));

import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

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
  h.db = drizzle(client, {
    schema: {
      automations: actual.automations as never,
      users: actual.users as never,
    },
  });
  return { ...actual, db: h.db, getDb: async () => h.db };
});

vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});

vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

import {
  getTableConfig,
  type PgTable,
  PgTable as PgTableClass,
} from "drizzle-orm/pg-core";
import { is } from "drizzle-orm";
import * as database from "@synap/database";
import {
  automationsRouter,
  materializeAutomationForPrincipal,
} from "./automations.js";
import type { Context } from "../types/context.js";

// Asia/Kolkata: a zone no dev box or CI runner sits in, so the process clock
// cannot pass by luck. 06:50 there is 01:20 UTC.
const PERSON = "11111111-1111-4111-8111-111111111111";
// The person's agent: agent users are created in UTC.
const AGENT = "33333333-3333-4333-8333-333333333333";
const STORED = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const NOW = new Date("2026-01-15T00:00:00Z");
const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

const FLOW = {
  nodes: [
    {
      id: "n1",
      type: "trigger",
      position: { x: 0, y: 0 },
      data: { triggerType: "manual", label: "Manual", config: {} },
    },
  ],
  edges: [],
};

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = t.endsWith("[]") ? t : BASIC.test(t) ? t : "text";
    const def =
      c.name === "id" && type === "uuid"
        ? " default gen_random_uuid()"
        : c.name === "created_at" || c.name === "updated_at"
          ? " default now()"
          : c.name === "version"
            ? " default 1"
            : "";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const caller = () =>
  automationsRouter.createCaller({
    authenticated: true,
    userId: PERSON,
    workspaceId: null,
  } as unknown as Context);

async function rowNamed(name: string) {
  const { rows } = await h.client!.query<{
    trigger_config: Record<string, unknown>;
    next_run_at: Date | null;
  }>(`select trigger_config, next_run_at from automations where name = $1`, [
    name,
  ]);
  return rows[0]!;
}

beforeAll(async () => {
  for (const table of [
    database.users,
    database.automations,
    database.podMembers,
  ]) {
    if (is(table, PgTableClass)) await h.client!.exec(ddlFor(table));
  }
  await h.client!.query(
    `insert into users (id, email, user_type, timezone) values ($1, $2, 'human', 'Asia/Kolkata')`,
    [PERSON, `${PERSON}@pod.test`]
  );
  await h.client!.query(
    `insert into users (id, email, user_type, created_by_user_id, timezone) values ($1, $2, 'agent', $3, 'UTC')`,
    [AGENT, `${AGENT}@pod.test`, PERSON]
  );
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  await h.client!.exec(`delete from automations;`);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a cron automation's zone", () => {
  it("a new one that names no zone runs in its owner's", async () => {
    await caller().create({
      name: "Morning brief",
      triggerType: "cron",
      triggerConfig: { expression: "50 6 * * *" },
      flowDefinition: FLOW,
      status: "active",
    });

    const row = await rowNamed("Morning brief");
    expect(row.trigger_config.timezone).toBe("Asia/Kolkata");
    expect(new Date(row.next_run_at!).toISOString()).toBe(
      "2026-01-15T01:20:00.000Z"
    );
  });

  it("a zone it names wins over its owner's", async () => {
    await caller().create({
      name: "Morning brief, UTC",
      triggerType: "cron",
      triggerConfig: { expression: "50 6 * * *", timezone: "UTC" },
      flowDefinition: FLOW,
      status: "active",
    });

    const row = await rowNamed("Morning brief, UTC");
    expect(row.trigger_config.timezone).toBe("UTC");
    expect(new Date(row.next_run_at!).toISOString()).toBe(
      "2026-01-15T06:50:00.000Z"
    );
  });

  it("an agent's automation runs in its person's zone, not the agent's", async () => {
    // An approved agent create: the person owns it, the agent is its actor.
    await materializeAutomationForPrincipal({
      database: h.db as never,
      createdBy: AGENT,
      agentUserId: AGENT,
      personApproved: true,
      definition: {
        name: "Agent's morning brief",
        triggerType: "cron",
        triggerConfig: { expression: "50 6 * * *" },
        flowDefinition: FLOW,
        status: "active",
        source: "user",
      },
    });

    const row = await rowNamed("Agent's morning brief");
    expect(row.trigger_config.timezone).toBe("Asia/Kolkata");
    expect(new Date(row.next_run_at!).toISOString()).toBe(
      "2026-01-15T01:20:00.000Z"
    );
  });

  it("an edit that leaves the zone out keeps the row's", async () => {
    await h.client!.query(
      `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status, state, metadata, version)
       values ($1, null, $2, 'Stored brief', 'cron', '{"expression":"50 6 * * *","timezone":"UTC"}', $3, 'active', '{}', '{}', 1)`,
      [STORED, PERSON, JSON.stringify(FLOW)]
    );

    await caller().update({
      id: STORED,
      triggerConfig: { expression: "50 7 * * *" },
    });

    const row = await rowNamed("Stored brief");
    expect(row.trigger_config).toEqual({
      expression: "50 7 * * *",
      timezone: "UTC",
    });
    expect(new Date(row.next_run_at!).toISOString()).toBe(
      "2026-01-15T07:50:00.000Z"
    );
  });
});
