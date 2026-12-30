/**
 * The AUTOMATION dry run (`runAutomationDryRun`), end to end on PGlite (every
 * @synap/database table): real stored events, the rule dry run's own replay,
 * THE dispatcher, THE executor in its dry mode.
 *
 *   - it previews the N LATEST matching events, newest first, each with the
 *     trigger payload the live matcher would hand the run (templates resolve
 *     against the stored event);
 *   - a record from a SYNC starts nothing unless the automation opts in
 *     (`includeSyncOrigin`): left out, counted, said in a caveat; opted in,
 *     previewed. The rule dry run's count follows the same gate;
 *   - a creation filtered on a field is judged on the record, as live;
 *   - it changes no row in any table;
 *   - a scheduled automation is previewed once, as a run now.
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
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client, { schema }) };
});

import { is, SQL } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  runAutomationDryRun,
  runRuleDryRun,
  type AutomationDryRunResult,
  type RuleDryRunMatch,
} from "./dry-run.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function sqlDefault(d: unknown): string {
  if (is(d, SQL)) {
    return (d as SQL).queryChunks
      .map((c) => {
        const v = (c as { value?: unknown }).value;
        return Array.isArray(v) ? v.join("") : "";
      })
      .join("");
  }
  if (typeof d === "string") return `'${d.replace(/'/g, "''")}'`;
  if (typeof d === "number" || typeof d === "boolean") return String(d);
  if (d && typeof d === "object") return `'${JSON.stringify(d)}'::jsonb`;
  return "";
}

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = t.endsWith("[]")
      ? t
      : BASIC.test(t)
        ? t.replace(/\(.*\)/, "")
        : "text";
    const def =
      !c.hasDefault ||
      (c.default !== null &&
        typeof c.default === "object" &&
        !is(c.default, SQL) &&
        !/^json/.test(type))
        ? ""
        : sqlDefault(c.default);
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def ? ` default ${def}` : ""}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const TABLES: string[] = [
  ...new Set(
    Object.values(schema)
      .filter((v) => is(v, PgTable))
      .map((t) => getTableConfig(t as PgTable).name)
  ),
].sort();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function fingerprint(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const name of TABLES) {
    const r = await q<{ n: number; h: string | null }>(
      `select count(*)::int as n, md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as h from "${name}" t`
    );
    out[name] = `${r.rows[0]!.n}:${r.rows[0]!.h}`;
  }
  return out;
}

const WS = "22222222-2222-4222-8222-222222222222";
const PERSON = "44444444-4444-4444-8444-444444444444";

/** A stored `entity.create.completed` fact, `minutesAgo` old. */
async function created(
  name: string,
  minutesAgo: number,
  source: "api" | "sync" = "api"
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id, workspace_id, source)
     values ($1, now() - ($2 || ' minutes')::interval, 'entity.create.completed', $3, 'entity', $4::jsonb, $5, $6, $7)`,
    [
      id,
      String(minutesAgo),
      randomUUID(),
      JSON.stringify({ profileSlug: "contact", title: name }),
      PERSON,
      WS,
      source,
    ]
  );
  return id;
}

function automation(
  triggerConfig: Record<string, unknown>,
  triggerType: "event" | "cron" = "event"
) {
  const now = new Date();
  return {
    id: randomUUID(),
    workspaceId: WS,
    createdBy: PERSON,
    agentUserId: null,
    name: "Greet new contacts",
    description: null,
    triggerType,
    triggerConfig,
    flowDefinition: {
      nodes: [
        { id: "t", type: "trigger", data: {} },
        {
          id: "s",
          type: "output",
          data: {
            outputType: "set_state",
            config: { last: "{{trigger.payload.data.title}}" },
          },
        },
      ],
      edges: [{ id: "e", source: "t", target: "s" }],
    },
    status: "active",
    errorMessage: null,
    version: 1,
    approvedByUserId: null,
    approvedDefinitionHash: null,
    lastRunAt: null,
    nextRunAt: null,
    runCount: 0,
    successCount: 0,
    failureCount: 0,
    state: {},
    metadata: {},
    createdAt: now,
    updatedAt: now,
  } as unknown as Parameters<typeof runAutomationDryRun>[0]["automation"];
}

const ON_CREATE = { eventPattern: "entity.create.completed" };

const ok = (r: AutomationDryRunResult) => {
  if (r.status !== "ok") throw new Error(`not ok: ${r.reason}`);
  return r;
};

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value as PgTable));
  }
}, 180_000);

beforeEach(async () => {
  await h.client!.exec(
    "delete from events; delete from users; delete from workspace_members; delete from entities;"
  );
  await q(
    `insert into users (id, email, user_type) values ($1, 'p@x.test', 'human')`,
    [PERSON]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
    [randomUUID(), WS, PERSON]
  );
});

describe("the automation dry run walks the latest matching events", () => {
  it("previews the N latest, newest first, with the payload the run would get", async () => {
    const oldest = await created("Ada", 30);
    const middle = await created("Bob", 20);
    const newest = await created("Cy", 10);

    const r = ok(
      await runAutomationDryRun({
        userId: PERSON,
        automation: automation(ON_CREATE),
        eventCount: 2,
      })
    );

    expect(r.matchingEventCount).toBe(3);
    expect(r.runs.map((x) => x.eventId)).toEqual([newest, middle]);
    expect(r.runs.map((x) => x.eventId)).not.toContain(oldest);
    // `{{trigger.payload.data.title}}` resolved against the stored event.
    expect(r.runs[0]!.steps[0]).toMatchObject({
      nodeId: "s",
      status: "would_do",
      write: { kind: "state", after: { last: "Cy" } },
    });
    expect(r.runs[0]!.outcome).toBe("completed");
    expect(r.wroteNothing).toBe(true);
  });

  it("defaults to the 5 latest", async () => {
    for (let i = 0; i < 7; i++) await created(`n${i}`, 60 - i);
    const r = ok(
      await runAutomationDryRun({
        userId: PERSON,
        automation: automation(ON_CREATE),
      })
    );
    expect(r.matchingEventCount).toBe(7);
    expect(r.runs).toHaveLength(5);
  });

  it("changes no row in any table", async () => {
    await created("Ada", 10);
    const before = await fingerprint();
    ok(
      await runAutomationDryRun({
        userId: PERSON,
        automation: automation(ON_CREATE),
      })
    );
    expect(await fingerprint()).toEqual(before);
  });
});

describe("a record from a sync starts nothing unless the automation opts in", () => {
  it("leaves a sync's records out, counts them and says so", async () => {
    await created("Synced", 5, "sync");
    const real = await created("Typed", 10);

    const r = ok(
      await runAutomationDryRun({
        userId: PERSON,
        automation: automation(ON_CREATE),
      })
    );

    expect(r.runs.map((x) => x.eventId)).toEqual([real]);
    expect(r.originSkippedCount).toBe(1);
    expect(r.caveats.join(" ")).toMatch(/from a sync/);
  });

  it("previews them when the automation opts in", async () => {
    const synced = await created("Synced", 5, "sync");
    const real = await created("Typed", 10);

    const r = ok(
      await runAutomationDryRun({
        userId: PERSON,
        automation: automation({ ...ON_CREATE, includeSyncOrigin: true }),
      })
    );

    expect(r.runs.map((x) => x.eventId)).toEqual([synced, real]);
    expect(r.originSkippedCount).toBe(0);
  });

  it("the rule dry run's count follows the same gate", async () => {
    await created("Synced", 5, "sync");
    await created("Typed", 10);

    const r = (await runRuleDryRun({
      userId: PERSON,
      triggerType: "event",
      triggerConfig: ON_CREATE,
      windowDays: 7,
    })) as RuleDryRunMatch;

    expect(r.matchingEventCount).toBe(1);
    expect(r.caveats.join(" ")).toMatch(/from a sync/);
  });
});

describe("a creation filtered on a field its fact does not carry", () => {
  /** A stored creation fact with its record, holding `properties`. */
  async function createdWith(
    properties: Record<string, unknown>,
    minutesAgo: number
  ) {
    const eventId = await created("Task", minutesAgo);
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties)
       select subject_id::uuid, user_id, workspace_id::uuid, 'contact', 'Task', $2::jsonb from events where id = $1`,
      [eventId, JSON.stringify(properties)]
    );
    return eventId;
  }
  const config = { ...ON_CREATE, filters: { priority: "high" } };

  it("is judged on the record, and the run gets the fact as emitted", async () => {
    const high = await createdWith({ priority: "high" }, 10);
    await createdWith({ priority: "low" }, 9);
    await createdWith({}, 8);
    const r = ok(
      await runAutomationDryRun({
        userId: PERSON,
        automation: automation(config),
      })
    );
    expect(r.matchingEventCount).toBe(1);
    expect(r.runs.map((x) => x.eventId)).toEqual([high]);
    // `{{trigger.payload.data.title}}` still reads the fact.
    expect(r.runs[0]!.steps[0]).toMatchObject({
      write: { kind: "state", after: { last: "Task" } },
    });

    const rule = (await runRuleDryRun({
      userId: PERSON,
      triggerType: "event",
      triggerConfig: config,
      windowDays: 7,
    })) as RuleDryRunMatch;
    expect(rule.matchingEventCount).toBe(1);
    expect(rule.caveats.join(" ")).toMatch(/as they are today/);
  });
});

describe("a scheduled automation", () => {
  it("is previewed once, as a run now", async () => {
    const r = ok(
      await runAutomationDryRun({
        userId: PERSON,
        automation: automation({ expression: "0 9 * * 1" }, "cron"),
      })
    );
    expect(r.triggerType).toBe("cron");
    expect(r.runs).toHaveLength(1);
    expect(r.runs[0]!.eventId).toBeNull();
    expect(r.runs[0]!.outcome).toBe("completed");
  });
});
