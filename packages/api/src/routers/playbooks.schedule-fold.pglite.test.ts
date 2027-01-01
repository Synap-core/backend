/**
 * The write door folds a retired `schedule` input into the `schedule`
 * activator it says, and never stores the column (PGlite, the REAL
 * `playbooks.create` / `update` and loop applier). One clock: a schedule
 * input (or `null`) replaces a schedule still stored in the column, whose
 * automation is paused and unlinked. Stubbed: the gate, audit, side effects
 * and the rule compile (the activator suites').
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: {
      append: async () => ({ id: randomUUID() }),
      emitCompleted: async () => undefined,
    },
  };
});
vi.mock("../utils/permission-check.js", () => ({
  checkPermissionOrPropose: vi.fn(async () => ({ allowed: true })),
  previewPermissionDecision: vi.fn(async () => ({ decision: "allow" })),
  proposedMessageFor: vi.fn(() => "proposed"),
}));
vi.mock("../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => null }),
  dispatchOwed: async () => undefined,
}));
vi.mock(
  "../services/playbooks/playbook-activators.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    convergePlaybookActivatorsSafely: vi.fn(async () => undefined),
  })
);

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { playbooksRouter } from "./playbooks.js";
import { createLoopFromDefinition } from "../services/loops/create-from-definition.js";
import type { Context } from "../types/context.js";
import {
  AUTOMATION_DOORS,
  removeAutomations,
} from "../__tests__/remove-as-a-person.js";

const OWNER = randomUUID();
const WS = randomUUID();
const PB = randomUUID();
const DRIVER = randomUUID();

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const isArray = t.endsWith("[]");
    const base = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const type = isArray && !base.endsWith("[]") ? `${base}[]` : base;
    const pk = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const def =
      c.name === "created_at" || c.name === "updated_at"
        ? " default now()"
        : c.name === "version"
          ? " default 1"
          : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);
const CTX = {
  authenticated: true,
  userId: OWNER,
  workspaceId: WS,
  workspaceRole: "owner",
};
const caller = () => playbooksRouter.createCaller(CTX as never);

const DAILY = { cron: "0 8 * * *", enabled: true };

async function stored(id: string) {
  const { rows } = await q(
    `select schedule, subject_profile from playbooks where id = $1`,
    [id]
  );
  const row = rows[0] as {
    schedule: unknown;
    subject_profile: { activators?: Array<Record<string, unknown>> } | null;
  };
  return {
    schedule: row.schedule,
    activators: row.subject_profile?.activators ?? [],
  };
}

async function driver() {
  const { rows } = await q(`select status from automations where id = $1`, [
    DRIVER,
  ]);
  const { rows: links } = await q(
    `select role from playbook_automations where automation_id = $1`,
    [DRIVER]
  );
  return { status: (rows[0] as { status: string }).status, links };
}

/** A row the boot fold has not settled yet: its schedule still in the column, its cron automation live. */
async function seedStoredSchedule(schedule: Record<string, unknown>) {
  await q(
    `update playbooks set schedule = $2::jsonb, flow_automation_id = $3 where id = $1`,
    [PB, JSON.stringify(schedule), DRIVER]
  );
  await q(
    `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status)
     values ($1,$2,$3,'Every 15 min','cron','{"expression":"*/15 * * * *"}'::jsonb,'{"nodes":[],"edges":[]}'::jsonb,'active')`,
    [DRIVER, WS, OWNER]
  );
  await q(
    `insert into playbook_automations (playbook_id, automation_id, role) values ($1,$2,'schedule')`,
    [PB, DRIVER]
  );
}

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));
  // The key an automation's link to its playbook conflicts on.
  await h.client!.exec(
    `create unique index "idx_playbook_automations_unique" on "playbook_automations" ("playbook_id", "automation_id");`
  );
  await q(`insert into users (id, email) values ($1, 'o@x.test')`, [OWNER]);
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Ops',$2,'{}'::jsonb)`,
    [WS, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), WS, OWNER]
  );
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    `delete from playbook_automations; delete from automations; delete from playbooks;`
  );
  await q(
    `insert into playbooks (id, workspace_id, created_by, name, goal_template, params, input_strategy, channel_spec, expected_outputs, stages, criteria, status, executor, subject_profile, metadata, version)
     values ($1,$2,$3,'Weekly review','Review the week','[]'::jsonb,'{"kind":"none"}'::jsonb,'{}'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'active','is-agent',null,'{}'::jsonb,1)`,
    [PB, WS, OWNER]
  );
});

describe("the write door folds a retired schedule input", () => {
  it("create stores the schedule activator, never the column", async () => {
    const res = await caller().create({
      name: "Daily digest",
      goalTemplate: "Digest the day",
      status: "active",
      schedule: DAILY,
    });
    const row = await stored(res.playbook!.id);
    expect(row.schedule).toBeNull();
    expect(row.activators).toEqual([
      expect.objectContaining({ on: "schedule", cron: "0 8 * * *" }),
    ]);
  });

  it("update stores the schedule activator, never the column", async () => {
    await caller().update({ id: PB, schedule: DAILY });
    const row = await stored(PB);
    expect(row.schedule).toBeNull();
    expect(row.activators).toEqual([
      expect.objectContaining({ on: "schedule", cron: "0 8 * * *" }),
    ]);
  });

  it("a schedule input replaces one still in the column: one clock", async () => {
    await seedStoredSchedule({ cron: "*/15 * * * *", enabled: true });
    await caller().update({ id: PB, schedule: DAILY });
    const row = await stored(PB);
    expect(row.schedule).toBeNull();
    expect(row.activators).toEqual([
      expect.objectContaining({ on: "schedule", cron: "0 8 * * *" }),
    ]);
    expect(await driver()).toEqual({ status: "paused", links: [] });
  });

  it("schedule: null stops a schedule still in the column", async () => {
    await seedStoredSchedule({ cron: "*/15 * * * *", enabled: true });
    await caller().update({ id: PB, schedule: null });
    expect((await stored(PB)).schedule).toBeNull();
    expect(await driver()).toEqual({ status: "paused", links: [] });
  });

  it("an update without schedule leaves a stored one to the boot fold", async () => {
    await seedStoredSchedule({ cron: "*/15 * * * *", enabled: true });
    await caller().update({ id: PB, description: "Renamed" });
    expect((await stored(PB)).schedule).toEqual({
      cron: "*/15 * * * *",
      enabled: true,
    });
    expect((await driver()).status).toBe("active");
  });

  it("a loop's cron trigger reaches create as the playbook's activator", async () => {
    const result = await createLoopFromDefinition(
      {
        key: "briefing",
        name: "Briefing",
        playbooks: [
          {
            ref: "briefing",
            name: "Morning briefing",
            goalTemplate: "Brief the day",
          },
        ],
        triggers: [
          {
            name: "Daily",
            trigger: { type: "cron", cron: "0 8 * * *" },
            playbookRef: "briefing",
          },
        ],
      },
      {},
      CTX as unknown as Context
    );
    expect(result.created.triggers).toEqual([
      expect.objectContaining({ status: "folded", automationId: null }),
    ]);
    const id = result.created.playbooks[0]!.playbookId!;
    expect((await stored(id)).activators).toEqual([
      expect.objectContaining({
        on: "schedule",
        cron: "0 8 * * *",
        mode: "run",
      }),
    ]);
    const { rows } = await q(`select id from automations`);
    expect(rows).toEqual([]);
  });

  it("a loop leaves a playbook of the same name that is not its own as it is; its own it knows again", async () => {
    const loop = (grants?: Array<{ kind: "skill"; id: string }>) =>
      createLoopFromDefinition(
        {
          key: "panel",
          name: "Panel",
          playbooks: [
            {
              ref: "panel",
              name: "Expert panel",
              goalTemplate: "Ask the experts",
              ...(grants ? { grants } : {}),
            },
          ],
          triggers: [
            {
              name: "On a new record",
              trigger: { type: "event", eventType: "entity.create.completed" },
              playbookRef: "panel",
            },
          ],
        },
        {},
        CTX as unknown as Context
      );
    const mine = await caller().create({
      name: "Expert panel",
      goalTemplate: "My own way",
    });
    const id = mine.playbook!.id;
    const all = async () => ({
      playbooks: (await q(`select * from playbooks`)).rows,
      links: (await q(`select * from links`)).rows,
      automations: (await q(`select * from automations`)).rows,
    });
    const before = await all();
    const { created } = await loop([{ kind: "skill", id: randomUUID() }]);
    const reason = expect.stringMatching(/already have a playbook/);
    expect(created.playbooks).toEqual([
      expect.objectContaining({ status: "skipped", playbookId: null, reason }),
    ]);
    expect(created.triggers).toEqual([
      expect.objectContaining({ status: "skipped", reason }),
    ]);
    expect(await all()).toEqual(before);

    await q(`delete from playbooks where id = $1`, [id]);
    const first = await loop();
    const again = await loop();
    expect(again.created.playbooks).toEqual([
      expect.objectContaining({
        status: "reused",
        playbookId: first.created.playbooks[0]!.playbookId,
      }),
    ]);
  });

  it.each(AUTOMATION_DOORS)(
    "a loop's automation the person took away (%s) stays away, on a space with a record or without; a new one arrives",
    async (door) => {
      await q(`update workspaces set settings = '{}'::jsonb`);
      const loop = (...names: string[]) =>
        createLoopFromDefinition(
          {
            key: "watch",
            name: "Watch",
            playbooks: [
              { ref: "watch", name: "Watch it", goalTemplate: "Watch" },
            ],
            triggers: names.map((name) => ({
              name,
              trigger: { type: "event", eventType: "entity.create.completed" },
              playbookRef: "watch",
            })),
          },
          {},
          CTX as unknown as Context,
          "ops"
        );
      const names = async () =>
        (
          (
            await q(
              `select name from automations where status <> 'archived' order by name`
            )
          ).rows as Array<{
            name: string;
          }>
        ).map((r) => r.name);
      await loop("A record");
      expect(await names()).toEqual(["A record"]);
      await removeAutomations(OWNER, door);
      const again = await loop("A record", "B new");
      expect(await names()).toEqual(["B new"]);
      expect(again.created.triggers[0]).toMatchObject({
        status: "skipped",
        reason: expect.stringMatching(/you deleted/),
      });

      await removeAutomations(OWNER, door);
      await q(`update workspaces set settings = settings - 'templateGiven'`);
      for (const _ of [1, 2]) await loop("A record");
      expect(await names()).toEqual([]);
    }
  );
});
