/**
 * A trigger's `record` clause: "when this happens AND the record matches".
 *
 * Real, on PGlite: the entity list (`entities.list`), the live matcher
 * (`handleAutomationTriggerMatch`), the playbook-start step up to its runner, the
 * find step, the automation dry run, the capture
 * suggestions' matcher, the automations router's create and update doors, the
 * one filter compiler. Stubbed: the pg-boss transport, the router's guard and
 * audit middlewares, the compiled-start lookup.
 *
 * Cannot see: production Postgres, the property index path (no index trigger
 * here: fields are read off the record, as an unindexed field is live).
 */
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    sent: [] as string[],
    queries: [] as string[],
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const logger = { logQuery: (s: string) => void state.queries.push(s) };
        state.db = drizzle(client, { schema, logger });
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
vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: await h.init(),
  getDb: async () => h.init(),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({
    send: async (queue: string, payload: { automationId: string }) => {
      if (queue === "automation-execute") h.sent.push(payload.automationId);
      return "job-id";
    },
  }),
}));
vi.mock("../playbooks/playbook-automation-links.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readCompiledStartOwner: async () => null,
}));
vi.mock("../../middleware/read-only-guard.js", async () => {
  const { t } = await import("../../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../../middleware/audit-log.js", async () => {
  const { t } = await import("../../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

import {
  VIEW_FILTER_OPERATORS,
  type FilterOperator,
} from "@synap-core/types/views";
import { registerRecordClauseCompiler } from "@synap/jobs/utils/record-clause.js";
import { handleAutomationTriggerMatch } from "@synap/jobs/workers/automation-trigger-matcher.js";
import { registerPlaybookRunner } from "@synap/jobs/workers/capability-dispatch.js";
import { executePlaybookRun } from "@synap/jobs/workers/steps/playbook-run.js";
import { executeQueryStep } from "@synap/jobs/workers/steps/query.js";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { automationsRouter } from "../../routers/automations.js";
import { entitiesRouter } from "../../routers/entities.js";
import { assertPlaybookDefinitionWritable } from "../../routers/playbooks.js";
import { playbookActivatorSchema } from "../../schemas/playbook-process.js";
import { recordClauseWhere } from "../../utils/record-clause-where.js";
import { matchProposeRulesForEntity } from "../routing/match-rules-for-entity.js";
import { subjectFilterVerdicts } from "../playbooks/subject-filter.js";
import { runAutomationDryRun } from "./dry-run.js";

const [WS, PERSON, OTHER] = [randomUUID(), randomUUID(), randomUUID()] as const;
const [DEAL, COMPANY, CLIENT] = [
  randomUUID(),
  randomUUID(),
  randomUUID(),
] as const;
const UPDATED = "entity.update.completed";
const FLOW = {
  nodes: [{ id: "t", type: "trigger", position: { x: 0, y: 0 }, data: {} }],
  edges: [],
};

type Filter = { field: string; operator: string; value?: unknown };
const big: Filter = {
  field: "properties.amount",
  operator: "greater_than",
  value: 1000,
};
const soon: Filter = {
  field: "createdAt",
  operator: "greater_than",
  value: "soon",
};
const deals = (...filters: Filter[]) => ({ profileSlug: "deal", filters });

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function record(
  properties: Record<string, unknown>,
  o: {
    title?: string;
    type?: "deal" | "company";
    space?: string | null;
    status?: string;
    deleted?: boolean;
  } = {}
): Promise<string> {
  const id = randomUUID();
  const type = o.type ?? "deal";
  await q(
    `insert into entities (id, user_id, workspace_id, type, profile_id, title, status, properties, system_data, deleted_at, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, '{}'::jsonb, $9, now(), now())`,
    [
      id,
      PERSON,
      o.space === undefined ? WS : o.space,
      type,
      type === "deal" ? DEAL : COMPANY,
      o.title ?? "t",
      o.status ?? null,
      JSON.stringify(properties),
      o.deleted ? new Date().toISOString() : null,
    ]
  );
  return id;
}

async function automation(
  clause: unknown,
  o: { createdBy?: string; config?: Record<string, unknown> } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status, success_count, failure_count, run_count, version, metadata, state)
     values ($1::uuid, $2, $3, $1::text, 'event', $4::jsonb, $5::jsonb, 'active', 0, 0, 0, 1, '{}'::jsonb, '{}'::jsonb)`,
    [
      id,
      WS,
      o.createdBy ?? PERSON,
      JSON.stringify({ eventPattern: UPDATED, record: clause, ...o.config }),
      JSON.stringify(FLOW),
    ]
  );
  return id;
}

/** The fact that a record changed, a new one per call. */
async function changed(subjectId: string, eventType = UPDATED) {
  h.queries.length = 0;
  await handleAutomationTriggerMatch({
    data: {
      eventType,
      subjectId,
      userId: PERSON,
      workspaceId: WS,
      data: { profileSlug: "deal", changedKeys: ["note"], nonce: randomUUID() },
    } as never,
  });
}

const fired = (id: string) => h.sent.filter((s) => s === id).length;
/** The clause reads: one select over the record, one column per automation. */
const clauseReads = () =>
  h.queries.filter((s) => s.startsWith('select "id", coalesce((')).length;

const listed = async (profileSlug: string, filters: Filter[]) => {
  const caller = entitiesRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId: PERSON,
    workspaceId: WS,
  } as never);
  const page = (await caller.list({
    profileSlug,
    filters,
    workspaceId: WS,
    limit: 100,
  } as never)) as unknown as { entities: { id: string }[] };
  return page.entities.map((e) => e.id).sort();
};

const door = () =>
  automationsRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId: PERSON,
    workspaceId: WS,
  } as never);
const create = (
  triggerConfig: Record<string, unknown>,
  triggerType = "event"
) =>
  door().create({
    workspaceId: WS,
    name: `A ${randomUUID()}`,
    triggerType,
    triggerConfig,
    flowDefinition: FLOW,
    status: "draft",
  } as never);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(
    "create unique index automation_claims_uniq on automation_claims (coalesce(workspace_id, '00000000-0000-0000-0000-000000000000'::uuid), namespace, claim_key)"
  );
  await h.client!.exec(
    "create unique index event_outbox_dedupe on event_outbox (dedupe_key) where dedupe_key is not null"
  );
  await q(
    `insert into users (id, email, user_type) values ($1, 'p@x.test', 'human'), ($2, 'o@x.test', 'human')`,
    [PERSON, OTHER]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'Sales', $2, '{}'::jsonb)`,
    [WS, PERSON]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $3, $4, 'owner'), ($2, $3, $5, 'editor')`,
    [randomUUID(), randomUUID(), WS, PERSON, OTHER]
  );
  for (const [id, slug, kind] of [
    [DEAL, "deal", "kind"],
    [COMPANY, "company", "kind"],
    [CLIENT, "client", "role"],
  ] as const) {
    await q(
      `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id)
       values ($1, $2, $2, $3, 'system', 'workspace', true, '{}'::jsonb, null)`,
      [id, slug, kind]
    );
  }
  for (const [slug, type] of [
    ["stage", "string"],
    ["amount", "number"],
    ["due", "date"],
    ["tags", "array"],
    ["pin", "secret"],
  ] as const) {
    const def = randomUUID();
    await q(
      `insert into property_defs (id, slug, value_type, constraints) values ($1, $2, $3, '{}'::jsonb)`,
      [def, slug, type]
    );
    await q(
      `insert into profile_properties (profile_id, property_def_id) values ($1, $2)`,
      [DEAL, def]
    );
  }
}, 180_000);

beforeEach(async () => {
  registerRecordClauseCompiler(recordClauseWhere);
  h.sent.length = 0;
  await h.client!.exec(
    "delete from automations; delete from entities; delete from entity_facets; delete from events; delete from event_outbox; delete from automation_runs; delete from automation_claims;"
  );
});

/** Every operator, on a field it means something for. A new one: a type error. */
const BY_OPERATOR: Record<FilterOperator, Filter[]> = {
  equals: [
    { field: "properties.stage", operator: "equals", value: "won" },
    { field: "status", operator: "equals", value: "open" },
    { field: "properties.due", operator: "equals", value: "2026-05-02" },
  ],
  not_equals: [
    { field: "properties.stage", operator: "not_equals", value: "won" },
  ],
  contains: [
    { field: "title", operator: "contains", value: "cme" },
    { field: "properties.tags", operator: "contains", value: "vip" },
  ],
  not_contains: [{ field: "title", operator: "not_contains", value: "cme" }],
  starts_with: [{ field: "title", operator: "starts_with", value: "Ac" }],
  in: [{ field: "properties.stage", operator: "in", value: ["won", "lost"] }],
  not_in: [
    { field: "properties.stage", operator: "not_in", value: ["won", "lost"] },
  ],
  greater_than: [big],
  greater_than_or_equal: [{ ...big, operator: "greater_than_or_equal" }],
  less_than: [{ ...big, operator: "less_than" }],
  less_than_or_equal: [{ ...big, operator: "less_than_or_equal" }],
  is_empty: [{ field: "properties.stage", operator: "is_empty" }],
  is_not_empty: [{ field: "properties.tags", operator: "is_not_empty" }],
};

const NO_RUN = {
  trigger: { payload: {}, subject: null },
  steps: {},
  automation: { id: "", state: {} },
};
/** What a find step returns, for the person, in the space. */
const found = async (
  data: Partial<Parameters<typeof executeQueryStep>[0]>
): Promise<string[]> => {
  const out = await executeQueryStep(
    { profileSlug: "deal", limit: 100, ...data },
    NO_RUN as never,
    WS,
    PERSON
  );
  return (out.entities as { id: string }[]).map((e) => e.id).sort();
};

/** A playbook start on this record: what the step answered, and whether it ran. */
async function start(subjectId: string, worker: Record<string, unknown>) {
  const ran: unknown[] = [];
  registerPlaybookRunner((async (input: { subjectId?: string }) => {
    ran.push(input.subjectId);
    return { run: null, session: null, skipped: "test" };
  }) as never);
  const out = await executePlaybookRun(
    {
      playbookId: randomUUID(),
      worker: {
        key: "enters_status:x",
        size: "per_thing",
        profileSlug: "deal",
        ...worker,
      },
    } as never,
    { ...NO_RUN, trigger: { payload: {}, subject: subjectId } } as never,
    WS,
    PERSON
  );
  return { out, ran: ran.length === 1 };
}

describe("the same filter picks the same records: a list, a trigger, a playbook start, a find step", () => {
  it.each(
    VIEW_FILTER_OPERATORS.flatMap((op) =>
      BY_OPERATOR[op].map((f) => [`${op} on ${f.field}`, f] as const)
    )
  )("%s", async (_name, filter) => {
    const won = {
      stage: "won",
      amount: 5000,
      due: "2026-05-02",
      tags: ["vip"],
    };
    const all = [
      await record(won, { title: "Acme", status: "open" }),
      await record({ stage: "lost", amount: 1000 }, { title: "Bolt" }),
      await record(
        { stage: "new", amount: 10, due: "2026-06-01", tags: [] },
        { title: "Acme two", status: "closed" }
      ),
      await record({}, { title: "Empty" }),
      // Another kind, which must never count as a deal.
      await record(won, { title: "Acme", status: "open", type: "company" }),
    ];
    const auto = await automation(deals(filter));
    const started: string[] = [];
    for (const id of all) {
      h.sent.length = 0;
      await changed(id);
      if (fired(auto) === 1) started.push(id);
    }
    const inList = await listed("deal", [filter]);
    expect(started.sort()).toEqual(inList);
    const byStart: string[] = [];
    for (const id of all) {
      if ((await start(id, { record: { filters: [filter] } })).ran)
        byStart.push(id);
    }
    expect(byStart.sort()).toEqual(inList);
    expect(await found({ filters: [filter] })).toEqual(inList);
    // Neither side is trivially empty or trivially everything.
    expect(inList.length).toBeGreaterThan(0);
    expect(inList.length).toBeLessThan(4);
  });

  it("a role's status is its facet's, in both", async () => {
    const [yes, no] = [
      await record({}, { type: "company", status: "lost" }),
      await record({}, { type: "company", status: "active" }),
    ];
    for (const [id, status] of [
      [yes, "active"],
      [no, "lost"],
    ] as const) {
      await q(
        `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, status, properties, metadata)
         values ($1, $2, $3, $4, $5, $6, '{}'::jsonb, '{}'::jsonb)`,
        [randomUUID(), id, CLIENT, PERSON, WS, status]
      );
    }
    const filter = { field: "status", operator: "equals", value: "active" };
    const auto = await automation({ profileSlug: "client", filters: [filter] });
    await changed(no);
    expect(fired(auto)).toBe(0);
    await changed(yes);
    expect(fired(auto)).toBe(1);
    expect(await listed("client", [filter])).toEqual([yes]);
  });
});

describe("the older words keep their meaning, through the same compiler", () => {
  const seed = async () => ({
    won: await record({ stage: "won", due: "2026-05-02", amount: 5 }),
    lost: await record({
      stage: "lost",
      due: "2026-05-02T10:00:00Z",
      amount: 50,
    }),
    blank: await record({ stage: "", tags: [] }),
    none: await record({ extra: "x" }),
  });
  type Name = keyof Awaited<ReturnType<typeof seed>>;
  const ALL: Name[] = ["won", "lost", "blank", "none"];

  it.each<[string, unknown, Name[]]>([
    ["a value", { stage: "won" }, ["won"]],
    ["JSON text", '{"properties.stage": "won"}', ["won"]],
    // It never held for a record without the field; "" is a value.
    ["$ne", { stage: { $ne: "won" } }, ["lost", "blank"]],
    ["$ne on a day", { due: { $ne: "2026-05-02" } }, ["lost"]],
    ["a day, as text", { due: "2026-05-02" }, ["won"]],
    ["a range", { amount: { $gte: 5, $lt: 50 } }, ["won"]],
    ["$in: it filters now", { stage: { $in: ["won", "x"] } }, ["won"]],
    ["a field no kind declares", { extra: "x" }, ["none"]],
    // A reference that came back empty: blank text, never the whole kind.
    ["an empty text", '{"stage": "{{loop.item.id}}"}', ["blank"]],
    ["an empty text no record holds", { extra: "" }, []],
    ["$in of nothing", { stage: { $in: [] } }, []],
    ["$in of an empty text", { stage: { $in: [""] } }, ["blank"]],
    ["an empty date: no limit", { updatedAt: { $gte: "" } }, ALL],
    ["a date", { updatedAt: { $gte: "2999-01-01" } }, []],
    ["another date", { createdAt: { $lt: "2999-01-01" } }, ALL],
  ])("%s", async (_name, filter, names) => {
    const ids = await seed();
    expect(await found({ filter: filter as never })).toEqual(
      names.map((n) => ids[n]).sort()
    );
  });

  it("an operator, a date, a secret or a range it cannot read fails the step", async () => {
    await seed();
    for (const [filter, why] of [
      [{ stage: { $like: "w" } }, /not an operator/],
      [{ updatedAt: { $gte: "last week" } }, /is not a date/],
      [{ pin: "1" }, /secret/],
      [{ stage: null }, /compared with nothing/],
      [{ amount: { $gte: "many" } }, /requires a number/],
    ] as const) {
      await expect(found({ filter: filter as never })).rejects.toThrow(why);
    }
  });

  it("a start's only and unless, each with its own reason", async () => {
    const ids = await seed();
    const only = { only: { property: "stage", in: ["won"] } };
    expect((await start(ids.won, only)).ran).toBe(true);
    expect(await start(ids.lost, only)).toEqual({
      ran: false,
      out: { status: "skipped", reason: "only_values", property: "stage" },
    });
    expect((await start(ids.none, only)).ran).toBe(false);
    const ranFor = async (values: string[]) => {
      const ran: string[] = [];
      for (const [name, id] of Object.entries(ids)) {
        const one = await start(id, {
          only: { property: "stage", in: values },
        });
        if (one.ran) ran.push(name);
      }
      return ran;
    };
    expect(await ranFor([])).toEqual([]);
    expect(await ranFor([""])).toEqual(["blank"]);
    const unless = { unless: { property: "stage", present: true } };
    expect(await start(ids.won, unless)).toEqual({
      ran: false,
      out: { status: "skipped", reason: "unless_property", property: "stage" },
    });
    // Filled means a value: "" is blank, as before.
    expect((await start(ids.blank, unless)).ran).toBe(true);
    expect((await start(ids.none, unless)).ran).toBe(true);
  });

  it("a start's record says why it left a thing out, and fails when it cannot be read", async () => {
    const ids = await seed();
    expect(await start(ids.won, { record: { filters: [big] } })).toEqual({
      ran: false,
      out: { status: "skipped", reason: "record_not_matched" },
    });
    const gone = { ...big, field: "properties.gone" };
    await expect(
      start(ids.won, { record: { filters: [gone] } })
    ).rejects.toThrow(/cannot be read.*Unknown property "gone"/);
  });

  it("a playbook's own filter offers it on the records its runs would take", async () => {
    const ids = await seed();
    const on = (id: string, filter?: unknown) => ({
      id,
      subjectProfile: { profileSlug: "deal", filter },
    });
    const verdicts = await subjectFilterVerdicts({
      recordId: ids.won,
      userId: PERSON,
      playbooks: [
        on("won", '{"stage":"won"}'),
        on("lost", { stage: "lost" }),
        on("odd", "stage = won"),
        on("all"),
      ],
    });
    expect(Object.fromEntries(verdicts)).toEqual({
      won: "pass",
      lost: "fail",
      odd: "unreadable",
      all: "pass",
    });
  });
});

describe("the live matcher", () => {
  it("reads the record once for several automations, and not at all when none asks", async () => {
    const id = await record({ amount: 5000 });
    const plain = await automation(undefined);
    await changed(id);
    expect([fired(plain), clauseReads()]).toEqual([1, 0]);

    const a = await automation(deals(big));
    const b = await automation(deals({ ...big, operator: "less_than" }));
    // Its event filter already rules it out.
    await automation(deals(big), { config: { filters: { nope: 1 } } });
    await changed(id);
    expect([fired(a), fired(b), clauseReads()]).toEqual([1, 0, 1]);
  });

  it("starts in a space only on a record everybody there reads", async () => {
    const mine = await automation(deals(big));
    const theirs = await automation(deals(big), { createdBy: OTHER });
    await changed(await record({ amount: 5000 }));
    expect([fired(mine), fired(theirs)]).toEqual([1, 1]);
    // Kept for its person (no space), announced in the space.
    h.sent.length = 0;
    await changed(await record({ amount: 5000 }, { space: null }));
    expect([fired(mine), fired(theirs)]).toEqual([0, 0]);
  });

  it("a message on a private record that meets the clause starts nothing in a space two people share, and nothing says why", async () => {
    const mine = await automation(deals(big), {
      config: { eventPattern: "external_message.received.completed" },
    });
    const room = randomUUID();
    await q(
      `insert into channels (id, user_id, workspace_id, title, channel_type, status, metadata)
       values ($1, $2, $3, 'c', 'group', 'active', '{}'::jsonb)`,
      [room, PERSON, WS]
    );
    const arrivesOn = (entityId: string) =>
      handleAutomationTriggerMatch({
        data: {
          eventType: "external_message.received.completed",
          subjectId: entityId,
          userId: PERSON,
          workspaceId: WS,
          eventId: randomUUID(),
          data: { entityId, channelId: room, content: "hello" },
        } as never,
      });
    await arrivesOn(await record({ amount: 5000 }, { space: null }));
    expect(fired(mine)).toBe(0);
    const { rows } = await q<{ runs: number; status: string; error: unknown }>(
      `select (select count(*)::int from automation_runs) as runs, status, error_message as error from automations where id = $1`,
      [mine]
    );
    expect(rows).toEqual([{ runs: 0, status: "active", error: null }]);
    // CONTROL: the same message on a record everybody there reads starts it.
    await arrivesOn(await record({ amount: 5000 }));
    expect(fired(mine)).toBe(1);
  });

  it("a line starts only the triggers about its record", async () => {
    const LINE = "channel_message.created.completed";
    const about = await record({ amount: 5000 });
    const other = await record({ amount: 10 });
    const byClause = await automation(deals(big), {
      config: { eventPattern: LINE },
    });
    const byId = await automation(undefined, {
      config: { eventPattern: LINE, filters: { entityId: about } },
    });
    const line = (entityId?: string) =>
      handleAutomationTriggerMatch({
        data: {
          eventType: LINE,
          subjectId: randomUUID(),
          userId: PERSON,
          workspaceId: WS,
          data: {
            channelId: randomUUID(),
            messageRole: "user",
            ...(entityId ? { entityId, profileSlug: "deal" } : {}),
          },
        } as never,
      });
    await line(other);
    await line();
    expect([fired(byClause), fired(byId)]).toEqual([0, 0]);
    await line(about);
    expect([fired(byClause), fired(byId)]).toEqual([1, 1]);
  });

  it("a line on a record its automation's person cannot read starts nothing of theirs", async () => {
    // In no space: PERSON's alone, the space is only where it was typed.
    const mine = await record({ amount: 5000 }, { space: null });
    const theirs = await automation(undefined, {
      createdBy: OTHER,
      config: { eventPattern: "channel_message.created.completed" },
    });
    await handleAutomationTriggerMatch({
      data: {
        eventType: "channel_message.created.completed",
        subjectId: randomUUID(),
        userId: PERSON,
        workspaceId: WS,
        data: {
          channelId: randomUUID(),
          messageRole: "user",
          entityId: mine,
        },
      } as never,
    });
    expect(fired(theirs)).toBe(0);
  });

  it("does not start on a deleted or absent record, nor on a deletion", async () => {
    const auto = await automation(deals(big));
    const wide = await automation(deals(big), {
      config: { eventPattern: "entity.*" },
    });
    const plain = await automation(undefined);
    await changed(await record({ amount: 5000 }, { deleted: true }));
    expect([fired(auto), fired(plain)]).toEqual([0, 1]);
    // Absent: nobody in the space reads it, so even one with no clause waits.
    await changed(randomUUID());
    expect([fired(auto), fired(plain)]).toEqual([0, 1]);
    await changed(await record({ amount: 5000 }), "entity.delete.completed");
    expect(fired(wide)).toBe(0);
  });

  it("a clause that cannot be read any more does not stop the others", async () => {
    const broken = [
      await automation({ profileSlug: "retired", filters: [big] }),
      await automation(deals({ ...big, field: "properties.gone" })),
      await automation({ filters: "amount > 3" }),
      await automation(deals(soon)),
    ];
    const good = await automation(deals(big));
    await changed(await record({ amount: 5000 }));
    expect(broken.map(fired)).toEqual([0, 0, 0, 0]);
    expect(fired(good)).toBe(1);
  });

  it("a clause a newer version wrote turns its automation off, saying why", async () => {
    const newer = [
      await automation({
        profileSlug: "deal",
        filters: [
          { field: "a_field_of_a_newer_version", operator: "is_empty" },
        ],
      }),
      // Dropping the key would leave "amount > 1000" alone: a wider clause.
      await automation({
        profileSlug: "deal",
        filters: [{ ...big, unlessNewer: true }],
      }),
      await automation(deals({ ...big, operator: "sounds_like" })),
    ];
    const good = await automation(deals(big));
    const id = await record({ amount: 5000, due: "2026-05-02" });
    await changed(id);
    await changed(id);
    expect(newer.map(fired)).toEqual([0, 0, 0]);
    expect(fired(good)).toBe(2);
    // Recorded, and told, once over the two events.
    const told = await q<{ subject_id: string }>(
      "select payload->>'subjectId' as subject_id from event_outbox where type = 'automation.turned_off.completed'"
    );
    expect(told.rows.map((r) => r.subject_id).sort()).toEqual(
      [...newer].sort()
    );
    const { rows } = await q<{ id: string; status: string; why: string }>(
      "select id, status, error_message as why from automations"
    );
    const row = (rowId: string) => rows.find((r) => r.id === rowId)!;
    expect(newer.map((a) => row(a).status)).toEqual(Array(3).fill("error"));
    expect(row(newer[0]!).why).toMatch(/cannot be read.*filters\.0\.field/);
    expect(row(newer[1]!).why).toMatch(/"unlessNewer".*does not understand/);
    expect(row(newer[2]!).why).toMatch(/filters\.0\.operator/);
    expect(row(good)).toMatchObject({ status: "active", why: null });
  });

  it("a link filter starts only on a record that has the link, as the list reads it", async () => {
    const linkedTo = (direction: "in" | "out") => [
      {
        field: "relation",
        operator: "is_not_empty",
        relation: { type: "works_at", direction, kind: "company" },
      },
    ];
    const [has, inverse] = [linkedTo("out"), linkedTo("in")];
    const linked = await record({ amount: 1 });
    const alone = await record({ amount: 1 });
    const company = await record({}, { type: "company" });
    await q(
      `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, source_kind, target_kind, type)
       values ($1, $2, $3, $4, $5, 'entity', 'entity', 'works_at')`,
      [randomUUID(), PERSON, WS, linked, company]
    );
    const auto = await automation({ profileSlug: "deal", filters: has });
    const other = await automation({ profileSlug: "deal", filters: inverse });
    expect(await listed("deal", has)).toEqual([linked]);
    await changed(alone);
    expect(fired(auto)).toBe(0);
    await changed(linked);
    expect([fired(auto), fired(other)]).toEqual([1, 0]);
  });

  it("a failed read throws before anything starts, so the event is retried", async () => {
    const auto = await automation(deals(big));
    const plain = await automation(undefined);
    const id = await record({ amount: 5000 });
    await h.client!.exec("alter table property_defs rename to property_defs_x");
    try {
      await expect(changed(id)).rejects.toThrow();
    } finally {
      await h.client!.exec(
        "alter table property_defs_x rename to property_defs"
      );
    }
    registerRecordClauseCompiler(null);
    await expect(changed(id)).rejects.toThrow(/no compiler/);
    expect([fired(auto), fired(plain)]).toEqual([0, 0]);
    registerRecordClauseCompiler(recordClauseWhere);
    await changed(id);
    expect([fired(auto), fired(plain)]).toEqual([1, 1]);
  });
});

describe("the dry run and the suggestions answer as the live run", () => {
  it("the dry run previews exactly the events that would start it", async () => {
    const [yes, no, gone] = [
      await record({ amount: 5000 }),
      await record({ amount: 5 }),
      await record({ amount: 5000 }, { deleted: true }),
    ];
    const auto = await automation(deals(big));
    const live: string[] = [];
    const eventOf = new Map<string, string>();
    for (const id of [yes, no, gone]) {
      const eventId = randomUUID();
      await q(
        `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id, workspace_id, source)
         values ($1, now(), $2, $3, 'entity', '{"profileSlug":"deal"}'::jsonb, $4, $5, 'api')`,
        [eventId, UPDATED, id, PERSON, WS]
      );
      eventOf.set(id, eventId);
      h.sent.length = 0;
      await changed(id);
      if (fired(auto)) live.push(id);
    }
    // No slot needed: the api hands its own compiler over.
    registerRecordClauseCompiler(null);
    h.queries.length = 0;
    const stored = (await door().get({
      id: auto,
      workspaceId: WS,
    } as never)) as never;
    const r = await runAutomationDryRun({ userId: PERSON, automation: stored });
    if (r.status !== "ok") throw new Error(r.reason);
    expect(live).toEqual([yes]);
    // One read for every row of the replay (and one trying the clause first).
    expect(clauseReads()).toBe(2);
    expect(r.runs.map((x) => x.eventId)).toEqual([eventOf.get(yes)]);
    expect(r.runs[0]!.outcome).not.toBe("not_started");
  });

  it("a capture suggests only the rules whose clause the record meets", async () => {
    const row = {
      id: randomUUID(),
      name: "r",
      description: null,
      createdBy: PERSON,
      workspaceId: WS,
      triggerConfig: {
        eventPattern: "entity.create.completed",
        record: deals(big),
      },
      flowDefinition: {
        nodes: [
          {
            id: "p",
            type: "playbook_run",
            data: { playbookId: randomUUID(), mode: "propose" },
          },
        ],
        edges: [],
      },
    };
    const suggested = async (entityId?: string) =>
      (
        await matchProposeRulesForEntity({
          rows: [row],
          profileSlug: "deal",
          workspaceId: WS,
          ...(entityId ? { entityId } : {}),
        })
      ).matches.length;
    expect(await suggested(await record({ amount: 5000 }))).toBe(1);
    expect(await suggested(await record({ amount: 5 }))).toBe(0);
    expect(await suggested()).toBe(0);
  });
});

describe("the save doors", () => {
  const stored = async (id: string) =>
    (
      await q<{ trigger_config: Record<string, unknown> }>(
        "select trigger_config from automations where id = $1",
        [id]
      )
    ).rows[0]!.trigger_config;

  it.each<[string, unknown, string, RegExp]>([
    [
      "a secret",
      deals({ ...big, field: "properties.pin" }),
      UPDATED,
      /is a secret/,
    ],
    [
      "an unknown field",
      deals({ ...big, field: "properties.x" }),
      UPDATED,
      /Unknown property "x"/,
    ],
    [
      "an unknown kind",
      { profileSlug: "nope", filters: [big] },
      UPDATED,
      /Unknown profile/,
    ],
    ["a field with no kind", { filters: [big] }, UPDATED, /needs profileSlug/],
    [
      "too many",
      deals(...Array.from({ length: 11 }, () => big)),
      UPDATED,
      /At most 10/,
    ],
    [
      "an unknown operator",
      deals({ ...big, operator: "like" }),
      UPDATED,
      /filters\.0\.operator/,
    ],
    ["no filter", deals(), UPDATED, /at least one filter/],
    [
      "a value its field cannot take",
      deals(soon),
      UPDATED,
      /triggerConfig\.record/,
    ],
    [
      "an event with no record",
      deals(big),
      "proposal.approved.completed",
      /has none to read/,
    ],
    ["a deletion", deals(big), "entity.delete.completed", /has none to read/],
  ])("refuses %s, saying why", async (_name, clause, eventPattern, why) => {
    await expect(create({ eventPattern, record: clause })).rejects.toThrow(why);
  });

  it("refuses a clause on a schedule", async () => {
    await expect(
      create({ expression: "0 9 * * *", record: deals(big) }, "cron")
    ).rejects.toThrow(/a cron trigger has none/);
  });

  it("an edit that does not name the clause keeps it; null removes it", async () => {
    const id = await automation(deals(big));
    const update = (triggerConfig: Record<string, unknown>) =>
      door().update({ id, triggerConfig } as never);

    await update({ eventPattern: "entity.create.completed" });
    expect(await stored(id)).toEqual({
      eventPattern: "entity.create.completed",
      record: deals(big),
    });
    // Sent with an event that has no record to read: refused.
    const noRecord = { eventPattern: "proposal.approved.completed" };
    await expect(update({ ...noRecord, record: deals(big) })).rejects.toThrow(
      /record: null/
    );
    await update({ eventPattern: UPDATED, record: null });
    expect(await stored(id)).toEqual({ eventPattern: UPDATED });
  });

  it("a screen that does not know the clause can move to an event with no record", async () => {
    const id = await automation(deals(big));
    const next = { eventPattern: "proposal.approved.completed" };
    await door().update({ id, triggerConfig: next } as never);
    expect(await stored(id)).toEqual(next);
  });

  const saveFlow = (data: Record<string, unknown>) =>
    door().create({
      workspaceId: WS,
      name: `F ${randomUUID()}`,
      triggerType: "manual",
      triggerConfig: {},
      flowDefinition: {
        nodes: [
          ...FLOW.nodes,
          {
            id: "find",
            type: "query",
            position: { x: 0, y: 1 },
            data: { label: "Find", profileSlug: "deal", limit: 5, ...data },
          },
        ],
        edges: [{ id: "e", source: "t", target: "find" }],
      },
      status: "draft",
    } as never);

  it("a find step: refuses filters it could not read, saying why", async () => {
    for (const [data, why] of [
      [{ filters: [{ ...big, field: "properties.pin" }] }, /is a secret/],
      [
        { filters: [{ ...big, field: "properties.x" }] },
        /Unknown property "x"/,
      ],
      [{ filters: [{ ...big, operator: "like" }] }, /filters\.0\.operator/],
      [{ filter: { stage: { $like: "w" } } }, /not an operator/],
      [{ filter: { stage: null } }, /compared with nothing/],
      [{ filter: '{"updatedAt": {"$gte": "last week"}}' }, /is not a date/],
    ] as const) {
      await expect(saveFlow(data)).rejects.toThrow(why);
    }
    // What only a run knows is left to it.
    await saveFlow({
      filter: '{"amount": {"$lte": {{steps.t.output.n}}}, "stage": "{{a.b}}"}',
    });
    await saveFlow({ filters: [{ ...big, value: "{{steps.t.output.n}}" }] });
  });

  it("a playbook start: its record is checked on its kind", async () => {
    const save = (record: unknown) =>
      assertPlaybookDefinitionWritable(
        h.db as never,
        {
          subjectProfile: {
            profileSlug: "deal",
            activators: [{ on: "created", mode: "run", record }],
          },
        },
        undefined,
        { userId: PERSON }
      );
    await expect(save({ filters: [big] })).resolves.toBeUndefined();
    await expect(
      save({ filters: [{ ...big, field: "properties.pin" }] })
    ).rejects.toThrow(/activators\.record: .*is a secret/);
    expect(
      playbookActivatorSchema.safeParse({
        on: "created",
        mode: "run",
        record: { filters: [{ ...big, operator: "like" }] },
      }).success
    ).toBe(false);
  });
});
