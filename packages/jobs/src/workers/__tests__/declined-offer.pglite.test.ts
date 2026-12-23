/**
 * A DECLINED CARD IS NOT OFFERED AGAIN until its thing changes, through the
 * REAL executor, step and filing check on PGlite.
 *
 * A clock rule loops over leads and proposes "Qualify a lead" for each. A
 * person's no holds for that rule, that playbook and that lead until the lead
 * (or a role it wears) changes; its place goes to the next lead. Rows that must
 * still be offered: another playbook, another rule, a card nobody declined, an
 * event's rule, one fixed thing, a run with no thing.
 *
 * Stubbed: the session open/close, narration, realtime, and the output step
 * (its one write here is a plain SQL update, as the rule's own).
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  writes: 0,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema: schema as never });
  h.db = db;
  // Reads through the package's own client: the same count, here.
  return {
    ...actual,
    db,
    countWorkerPendingApprovals: async (automationId: string) =>
      Number(
        (
          await client.query<{ n: number }>(
            `select count(*) as n from proposals where status = 'pending' and data->>'automationId' = $1`,
            [automationId]
          )
        ).rows[0]!.n
      ),
    openRunSession: async () => ({ sessionId: randomUUID(), reused: false }),
  };
});
vi.mock("../../utils/post-run-summary.js", () => ({
  postRunSummary: async () => undefined,
  resolveRunChannel: async () => null,
}));
vi.mock("../../utils/session-close.js", () => ({
  closeSessionViaDoor: async () => null,
}));
vi.mock("../../utils/realtime-broadcast.js", () => ({
  broadcastNotification: async () => undefined,
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: async () => undefined,
}));
vi.mock("../steps/output.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  executeOutputStep: async (
    _data: unknown,
    context: { loop?: { item: string } }
  ) => {
    h.writes += 1;
    await h.client!.query(
      `update entities set properties = properties || jsonb_build_object('lastSeen', $2::int), updated_at = now() where id = $1`,
      [context.loop!.item, h.writes]
    );
    return { status: "updated" };
  },
}));

import { is, SQL, eq } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { declinedStateSet, transitionProposal } from "@synap/database";
import { handleAutomationExecute } from "../automation-executor.js";
import { registerPlaybookReadinessGate } from "../capability-dispatch.js";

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
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const OWNER = randomUUID();
const WS = randomUUID();
const LEAD_ROLE = randomUUID();

/** Leads, each a person wearing the lead role at `new`. */
async function leads(n: number): Promise<string[]> {
  const ids = Array.from({ length: n }, () => randomUUID());
  for (const id of ids) {
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties, created_at, updated_at)
       values ($1, $2, $3, 'person', 'Lead', '{}'::jsonb, now(), now())`,
      [id, OWNER, WS]
    );
    await q(
      `insert into entity_facets (id, entity_id, profile_id, user_id, status, properties, updated_at)
       values (gen_random_uuid(), $1, $2, $3, 'new', '{"icpScore": 3}'::jsonb, now())`,
      [id, LEAD_ROLE, OWNER]
    );
  }
  return ids;
}

type Offer = Record<string, unknown>;
const offer = (over: Offer = {}) => ({
  playbookName: "Qualify a lead",
  mode: "propose",
  paramsMapping: { subjectId: "{{loop.item}}" },
  ...over,
});

/** loop over the items → (the rule's own write) → offer. */
const sweep = (data: Offer, opts: { writes?: boolean } = {}) => {
  const body = [
    ...(opts.writes
      ? [{ id: "mark", type: "output", data: { outputType: "entity_update" } }]
      : []),
    { id: "offer", type: "playbook_run", data },
  ];
  const chain = ["t", "loop", ...body.map((b) => b.id)];
  return {
    nodes: [
      { id: "t", type: "trigger", data: {} },
      {
        id: "loop",
        type: "loop",
        data: {
          iteratorExpression: "trigger.payload.items",
          itemVariable: "lead",
        },
      },
      ...body,
    ],
    edges: chain
      .slice(1)
      .map((id, i) => ({ id: `e${i}`, source: chain[i], target: id })),
  };
};

async function rule(flow: unknown, triggerType = "cron"): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into automations (id, created_by, name, trigger_type, trigger_config, flow_definition, status, success_count, failure_count, run_count, version)
     values ($1, $2, 'rule', $3, '{}'::jsonb, $4::jsonb, 'active', 0, 0, 0, 1)`,
    [id, OWNER, triggerType, JSON.stringify(flow)]
  );
  return id;
}

/** One tick. Answers the things a NEW card was filed about ("" = no thing). */
async function tick(
  automationId: string,
  items: string[] = []
): Promise<string[]> {
  const before = new Set((await cards(automationId)).map((c) => c.id));
  const runId = randomUUID();
  await q(
    `insert into automation_runs (id, automation_id, workspace_id, triggered_by, trigger_payload, status, ai_dispatch_count, started_at)
     values ($1, $2, $3, 'system', $4::jsonb, 'running', 0, now())`,
    [runId, automationId, WS, JSON.stringify({ items })]
  );
  await handleAutomationExecute({
    data: {
      runId,
      automationId,
      workspaceId: WS,
      automationContext: {
        automationRunId: runId,
        automationId,
        chainDepth: 0,
      },
    } as never,
  });
  return (await cards(automationId))
    .filter((c) => !before.has(c.id))
    .map((c) => c.subject ?? "");
}
const cards = async (automationId: string) =>
  (
    await q<{ id: string; subject: string | null; status: string }>(
      `select id, status, data->'data'->>'subjectId' as subject from proposals
        where data->>'automationId' = $1 order by created_at, id`,
      [automationId]
    )
  ).rows;

/** End the waiting card about `subject`; a decline goes as the reject doors do it. */
async function end(
  automationId: string,
  subject: string,
  to: "rejected" | "withdrawn" | "expired" | "approved" = "rejected",
  opts: { by?: string | null; stamp?: boolean } = {}
) {
  const card = (await cards(automationId)).find(
    (c) => c.status === "pending" && (c.subject ?? "") === subject
  )!;
  const [row] = (
    await q<{ data: unknown }>(`select data from proposals where id = $1`, [
      card.id,
    ])
  ).rows;
  const decided = to === "rejected" || to === "approved";
  await transitionProposal(h.db as never, {
    to,
    where: eq(schema.proposals.id, card.id),
    set: {
      reviewedBy: decided ? (opts.by === undefined ? OWNER : opts.by) : null,
      reviewedAt: decided ? new Date() : null,
      ...(to === "rejected" && opts.stamp !== false
        ? declinedStateSet({
            targetType: "playbook",
            proposalType: "run",
            data: row!.data,
          })
        : {}),
    },
  });
}

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value as PgTable));
  }
  await q(
    `insert into users (id, email, user_type) values ($1, 'o@example.test', 'human')`,
    [OWNER]
  );
  registerPlaybookReadinessGate(async () => ({ ready: true }));
}, 120_000);

beforeEach(async () => {
  h.writes = 0;
  await h.client!.exec("delete from proposals; delete from entity_facets;");
});

describe("a declined thing is skipped, and the next one takes its place", () => {
  it("five waiting at most: two declined → the sixth and seventh are offered", async () => {
    const all = await leads(8);
    const r = await rule(sweep(offer({ worker: { maxPendingApprovals: 5 } })));
    expect(await tick(r, all)).toEqual(all.slice(0, 5));
    await end(r, all[0]!);
    await end(r, all[1]!);
    expect((await tick(r, all)).sort()).toEqual([all[5]!, all[6]!].sort());
    // The step says why.
    const { rows } = await q<{ output: unknown }>(
      `select output from automation_step_runs where output::text like '%declined_and_unchanged%'`
    );
    expect(rows).toHaveLength(1);
  });
});

describe("what counts as a change", () => {
  const declined = async () => {
    const [lead] = await leads(1);
    const r = await rule(sweep(offer()));
    expect(await tick(r, [lead!])).toEqual([lead]);
    return { r, lead: lead! };
  };
  it.each([
    [
      "the role's status",
      `update entity_facets set status = 'researching' where entity_id = $1`,
    ],
    [
      "the role's score",
      `update entity_facets set properties = '{"icpScore": 5}' where entity_id = $1`,
    ],
    [
      "its own field",
      `update entities set properties = '{"industry": "x"}' where id = $1`,
    ],
  ])("%s → offered again", async (_name, sql) => {
    const { r, lead } = await declined();
    await end(r, lead);
    expect(await tick(r, [lead])).toEqual([]);
    await q(sql, [lead]);
    expect(await tick(r, [lead])).toEqual([lead]);
  });
  it("a write that changes no value → still declined", async () => {
    const { r, lead } = await declined();
    await end(r, lead);
    await q(
      `update entities set updated_at = now() + interval '1 day' where id = $1`,
      [lead]
    );
    await q(
      `update entity_facets set updated_at = now() + interval '1 day' where entity_id = $1`,
      [lead]
    );
    expect(await tick(r, [lead])).toEqual([]);
  });
  it("a change made BEFORE the no was seen by the person → still declined", async () => {
    const { r, lead } = await declined();
    await q(
      `update entity_facets set status = 'researching' where entity_id = $1`,
      [lead]
    );
    await end(r, lead);
    expect(await tick(r, [lead])).toEqual([]);
  });
  it("the rule's own write, before its offer in the same run → still declined, run after run", async () => {
    const [lead] = await leads(1);
    const r = await rule(sweep(offer(), { writes: true }));
    expect(await tick(r, [lead!])).toEqual([lead]);
    await end(r, lead!);
    expect(await tick(r, [lead!])).toEqual([]);
    expect(await tick(r, [lead!])).toEqual([]);
    expect(h.writes).toBe(3);
    // A person's change still reopens it.
    await q(
      `update entity_facets set status = 'researching' where entity_id = $1`,
      [lead]
    );
    expect(await tick(r, [lead!])).toEqual([lead]);
  });
  it("a card declined before the stamp existed answers by the clock", async () => {
    const { r, lead } = await declined();
    await end(r, lead, "rejected", { stamp: false });
    expect(await tick(r, [lead])).toEqual([]);
    await q(
      `update entity_facets set updated_at = now() + interval '1 minute' where entity_id = $1`,
      [lead]
    );
    expect(await tick(r, [lead])).toEqual([lead]);
  });
});

describe("what a no does not cover", () => {
  it("another playbook of the same rule, and another rule", async () => {
    const [lead] = await leads(1);
    const r = await rule(sweep(offer()));
    await tick(r, [lead!]);
    await end(r, lead!);
    await q(
      `update automations set flow_definition = $2::jsonb where id = $1`,
      [
        r,
        JSON.stringify(sweep(offer({ playbookName: "Draft a first message" }))),
      ]
    );
    expect(await tick(r, [lead!])).toEqual([lead]);
    expect(await tick(await rule(sweep(offer())), [lead!])).toEqual([lead]);
  });
  it.each([
    ["expired", "expired", undefined],
    ["withdrawn or replaced", "withdrawn", undefined],
    ["approved", "approved", undefined],
    ["rejected by an agent", "rejected", null],
  ] as const)("a card that was %s", async (_name, to, by) => {
    const [lead] = await leads(1);
    const r = await rule(sweep(offer()));
    await tick(r, [lead!]);
    await end(r, lead!, to, { by });
    expect(await tick(r, [lead!])).toEqual([lead]);
  });
  it("a rule an event starts: a new event is a new occasion", async () => {
    const [lead] = await leads(1);
    const r = await rule(sweep(offer()), "event");
    await tick(r, [lead!]);
    await end(r, lead!);
    expect(await tick(r, [lead!])).toEqual([lead]);
  });
  it("one fixed thing, or no thing: the weekly check repeats", async () => {
    const [thing] = await leads(1);
    const alone = (mapping?: Record<string, string>) => ({
      nodes: [
        {
          id: "p",
          type: "playbook_run",
          data: offer({ paramsMapping: mapping }),
        },
      ],
      edges: [],
    });
    const fixed = await rule(alone({ subjectId: thing! }));
    expect(await tick(fixed)).toEqual([thing]);
    await end(fixed, thing!);
    expect(await tick(fixed)).toEqual([thing]);

    const none = await rule(alone());
    expect(await tick(none)).toEqual([""]);
    await end(none, "");
    expect(await tick(none)).toEqual([""]);
  });
});
