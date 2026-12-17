/**
 * `move_named` (founder decision a74280cf): an automation moves the records a
 * text names on its `<lineKey>:` lines, through THE automation status door, and
 * appends a line once through THE governed field write.
 *
 * Real Postgres (PGlite): the uuid-range resolution, the visibility floor
 * (`runEntityVisibilityWhere`), the polymorphic kind read, the listing rule,
 * the real target resolution and compare-and-set of `moveStatusFromAutomation`,
 * the repository write. Only the governance gate (its ladder is tested where
 * it lives: here we pin that its verdict is obeyed) and event delivery are
 * replaced.
 *
 * Rows that rule out a wrong rule: a record in `from` (moves), one already at
 * `to` (append only), one in a status outside `from` (untouched), another
 * person's pod-personal record (not found), a record of another kind (not
 * found), two records sharing a prefix (ambiguous, neither moves), a text
 * naming more than `max` (nothing moves).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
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
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
  };
  return state;
});

const gate = vi.hoisted(() => ({
  fn: null as null | ((o: Record<string, unknown>) => unknown),
  calls: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, db: await h.init() };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    dispatchLifecycleTransition: async () => undefined,
    emitSideEffects: async () => undefined,
  };
});
vi.mock("../../utils/automation-governance.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    checkAutomationWriteOrPropose: async (o: Record<string, unknown>) => {
      gate.calls.push(o);
      return gate.fn!(o);
    },
  };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { buildStoredConstraints, declareLifecycle } from "@synap/database";
import { executeOutputStep } from "./output.js";
import type { StepContext } from "../automation-executor-types.js";

const OWNER = randomUUID();
const STRANGER = randomUUID();
const SPACE = randomUUID();
const KIND = randomUUID();
const OTHER_KIND = randomUUID();

const OPEN = randomUUID();
const ACTIVE = randomUUID();
const DONE = randomUUID();
const DROPPED = randomUUID();
const THEIRS = randomUUID();
const OTHER = randomUUID();
const TWIN_A = "abcdef12-0000-4000-8000-000000000001";
const TWIN_B = "abcdef12-0000-4000-8000-000000000002";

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
    let def = "";
    if (c.name === "created_at" || c.name === "updated_at")
      def = " default now()";
    else if (
      c.hasDefault &&
      c.default !== undefined &&
      typeof c.default !== "object"
    ) {
      const d = c.default as unknown;
      def =
        typeof d === "string"
          ? ` default '${d.replace(/'/g, "''")}'`
          : ` default ${String(d)}`;
    } else if (c.hasDefault && type === "jsonb") def = ` default '{}'::jsonb`;
    else if (c.hasDefault && type.endsWith("[]")) def = ` default '{}'`;
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const ctx = {
  trigger: { payload: {}, subject: null },
  steps: {},
  automation: { id: "a1", state: {} },
} as unknown as StepContext;

const automationContext = {
  automationRunId: "run-1",
  automationId: "auto-1",
  chainDepth: 0,
  rootRunId: "run-1",
  chainAutomationIds: [] as string[],
};

const LINE = "Closed by run-1.";
const config = (text: string, extra: Record<string, unknown> = {}) => ({
  text,
  lineKey: "Closes-thing",
  kinds: ["thing"],
  from: ["open", "doing"],
  to: "closed",
  appendProperty: "notes",
  appendLine: LINE,
  ...extra,
});
const run = (c: Record<string, unknown>) =>
  executeOutputStep(
    { outputType: "move_named", config: c },
    ctx,
    SPACE,
    automationContext,
    OWNER,
    OWNER,
    { nodeId: "node-1", stepRunId: "sr-1" }
  );

async function row(id: string) {
  const { rows } = await h.client!.query<{
    status: string;
    properties: Record<string, unknown>;
  }>(`select status, properties from entities where id = $1`, [id]);
  return rows[0]!;
}

async function seedThing(
  id: string,
  status: string,
  category: string,
  owner = OWNER,
  workspaceId: string | null = SPACE,
  kind = "thing",
  profileId = KIND
) {
  await h.client!.query(
    `insert into entities (id, user_id, workspace_id, type, profile_id, title, status, status_category, properties)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
    [
      id,
      owner,
      workspaceId,
      kind,
      profileId,
      `Thing ${id.slice(0, 8)}`,
      status,
      category,
      JSON.stringify({ thingStatus: status, notes: "seen once" }),
    ]
  );
}

beforeAll(async () => {
  await h.init();
  const tables = (Object.values(schema) as unknown[]).filter(
    (t): t is PgTable => {
      try {
        getTableConfig(t as PgTable);
        return true;
      } catch {
        return false;
      }
    }
  );
  for (const t of new Map(
    tables.map((t) => [getTableConfig(t).name, t])
  ).values())
    await h.client!.exec(ddlFor(t));
  await h.client!.exec(`
    insert into profiles (id, slug, display_name, profile_kind, is_active, workspace_id) values
      ('${KIND}', 'thing', 'Thing', 'kind', true, null),
      ('${OTHER_KIND}', 'other', 'Other', 'kind', true, null);
  `);
  const db = (await h.init()) as any;
  const defId = randomUUID();
  await db.insert(schema.propertyDefs).values({
    id: defId,
    slug: "thingStatus",
    valueType: "string",
    profileId: KIND,
    constraints: buildStoredConstraints({
      enumOptions: [
        { key: "open", category: "open" },
        { key: "doing", category: "active" },
        { key: "closed", category: "done" },
        { key: "dropped", category: "lost", humanOnly: true },
      ] as never,
    }),
  });
  await db
    .insert(schema.profileProperties)
    .values({ profileId: KIND, propertyDefId: defId });
  await declareLifecycle(db, { profileId: KIND, propertySlug: "thingStatus" });
}, 120_000);

beforeEach(async () => {
  gate.calls = [];
  gate.fn = () => ({ granted: true });
  await h.client!.exec(`delete from entities;`);
  await seedThing(OPEN, "open", "open");
  await seedThing(ACTIVE, "doing", "active", OWNER, null);
  await seedThing(DONE, "closed", "done");
  await seedThing(DROPPED, "dropped", "lost");
  await seedThing(THEIRS, "open", "open", STRANGER, null);
  await seedThing(OTHER, "open", "open", OWNER, SPACE, "other", OTHER_KIND);
  await seedThing(TWIN_A, "open", "open");
  await seedThing(TWIN_B, "open", "open");
});

describe("move_named", () => {
  it("moves what is in `from`, appends once, leaves the rest as it is", async () => {
    const out = (await run(
      config(
        `Notes.\nCloses-thing: ${OPEN.slice(0, 8)}, ${ACTIVE}\n- closes-thing: ${DONE} ${DROPPED}\n`
      )
    )) as {
      status: string;
      moved: number;
      outcomes: Array<Record<string, unknown>>;
    };
    expect(out.status).toBe("applied");
    expect(out.moved).toBe(2);
    expect(out.outcomes.map((o) => [o.entityId, o.result, o.appended])).toEqual(
      [
        [DROPPED, "not_in_from", undefined],
        [OPEN, "moved", true],
        [ACTIVE, "moved", true],
        [DONE, "not_in_from", true],
      ]
    );
    expect((await row(OPEN)).status).toBe("closed");
    expect((await row(ACTIVE)).status).toBe("closed");
    expect((await row(DROPPED)).status).toBe("dropped");
    expect((await row(OPEN)).properties.notes).toBe(`seen once\n${LINE}`);
    expect((await row(DONE)).properties.notes).toBe(`seen once\n${LINE}`);
    expect((await row(DROPPED)).properties.notes).toBe("seen once");
    // Governed: a transition per move, a field write per append.
    expect(
      gate.calls
        .filter((c) => c.action === "transition")
        .map((c) => (c.data as Record<string, unknown>).entityId)
    ).toEqual([OPEN, ACTIVE]);
  });

  it("a replay moves nothing and appends nothing twice", async () => {
    const text = `Closes-thing: ${OPEN}`;
    await run(config(text));
    gate.calls = [];
    const again = (await run(config(text))) as {
      moved: number;
      outcomes: Array<Record<string, unknown>>;
    };
    expect(again.moved).toBe(0);
    expect(again.outcomes).toEqual([
      expect.objectContaining({
        entityId: OPEN,
        result: "not_in_from",
        appended: false,
      }),
    ]);
    expect(gate.calls).toEqual([]);
    expect((await row(OPEN)).properties.notes).toBe(`seen once\n${LINE}`);
  });

  it("more records to move than max moves none and says too_many", async () => {
    const out = await run(
      config(`Closes-thing: ${OPEN} ${ACTIVE}`, { max: 1 })
    );
    expect(out).toMatchObject({
      status: "too_many",
      moved: 0,
      count: 2,
      max: 1,
    });
    expect((await row(OPEN)).status).toBe("open");
    expect((await row(ACTIVE)).status).toBe("doing");
    expect(gate.calls).toEqual([]);
  });

  it("another person's record, another kind, or a shared prefix moves nothing", async () => {
    const out = (await run(
      config(`Closes-thing: ${THEIRS}, ${OTHER}, abcdef12`)
    )) as { moved: number; outcomes: Array<Record<string, unknown>> };
    expect(out.moved).toBe(0);
    expect(out.outcomes.map((o) => [o.named, o.result])).toEqual([
      [THEIRS, "not_found"],
      [OTHER, "not_found"],
      ["abcdef12", "ambiguous"],
    ]);
    expect((await row(THEIRS)).status).toBe("open");
    expect((await row(TWIN_A)).status).toBe("open");
    expect((await row(TWIN_B)).status).toBe("open");
  });

  it("obeys a proposal verdict: nothing is written, the step says proposed", async () => {
    gate.fn = (o) =>
      o.action === "transition"
        ? { proposed: true, proposalId: "p-move" }
        : { proposed: true, proposalId: "p-append" };
    const out = (await run(config(`Closes-thing: ${OPEN}`))) as {
      outcomes: Array<Record<string, unknown>>;
    };
    expect(out.outcomes).toEqual([
      expect.objectContaining({
        entityId: OPEN,
        result: "proposed",
        proposalId: "p-move",
        appended: "proposed",
      }),
    ]);
    expect((await row(OPEN)).status).toBe("open");
    expect((await row(OPEN)).properties.notes).toBe("seen once");
  });

  it("a text naming nothing does nothing; an unreadable config throws", async () => {
    expect(await run(config("no line here"))).toMatchObject({
      status: "nothing_named",
      moved: 0,
    });
    await expect(run(config("x", { max: 0 }))).rejects.toThrow(/max/);
    await expect(run(config("x", { lineKey: "a b" }))).rejects.toThrow(
      /lineKey/
    );
  });
});
