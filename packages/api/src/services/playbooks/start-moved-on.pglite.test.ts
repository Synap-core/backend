/**
 * A rule's request to start a playbook on a record that MOVED ON, on PGlite.
 *
 * Before: the approval replayed the run with no look at the record, so a
 * request approved weeks later started work on a record that had left the
 * status, or was finished. Each "starts nothing" row fails without the check
 * (the run door is called); each "still starts" row rules out a wrong check.
 *
 * Real: PGlite with every table, the check, the registered `playbook/run`
 * executor, the status door, the withdrawing effect and its write.
 * Replaced: the run door (records what it is asked to start), notifications.
 *
 * NOT covered: the reactions job delivering the move; the approval door around
 * the executor; a kind whose status is a property (the run gate's own suite,
 * `run-playbook.worker.pglite.test.ts`, holds that half of the check).
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 60_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  started: [] as string[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema: schema as never });
  return {
    ...actual,
    db,
    getDb: async () => db,
    getWorkspaceMembership: async () => ({ role: "owner" }),
    pinAutomationPlaybooks: async () => undefined,
    retireProposalsSatisfiedBy: (
      fact: Parameters<typeof actual.retireProposalsSatisfiedBy>[0]
    ) => actual.retireProposalsSatisfiedBy(fact, db as never),
  };
});
vi.mock("../../routers/playbooks.js", () => ({
  playbooksRouter: {
    createCaller: () => ({
      run: async (args: { subjectId: string }) => {
        h.started.push(args.subjectId);
        return {
          status: "running",
          session: { id: `session-${args.subjectId}` },
          run: { id: `run-${args.subjectId}` },
        };
      },
    }),
  },
}));
vi.mock(
  "../../notifications/mark-proposal-notifications-actioned.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    markProposalNotificationsActioned: vi.fn(),
  })
);

import { proposalEnded } from "@synap-core/types/proposals/ended";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { proposalExecRegistry } from "../../routers/proposals/execution-registry.js";
import { registerPlaybookExecutors } from "../../routers/proposals/executors/playbook.js";
import { requestsAboutQuery } from "./start-moved-on.js";
import { retireMootReactionEffect } from "../reactions/retire-moot-effect.js";

registerPlaybookExecutors();
const executor = proposalExecRegistry.resolveExact("playbook/run")!;

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const USER = randomUUID();
const WS = randomUUID();
const DEAL = randomUUID();
const LEAD = randomUUID();
const PB = randomUUID();

const ENTERS = {
  key: "enters_status:review",
  size: "per_thing",
  profileSlug: "deal",
  status: "review",
};
const CREATED = { key: "created", size: "per_thing", profileSlug: "deal" };

async function deal(
  status: string,
  category: string,
  title = "Acme",
  owner = USER
) {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, type, profile_id, title, status, status_category, properties, created_at, updated_at)
     values ($1, $2, $3, 'deal', $4, $5, $6, $7, '{}'::jsonb, now(), now())`,
    [id, owner, owner === USER ? WS : null, DEAL, title, status, category]
  );
  return id;
}
const move = (id: string, status: string, category: string) =>
  q(`update entities set status = $2, status_category = $3 where id = $1`, [
    id,
    status,
    category,
  ]);

/** A rule whose one node starts the playbook as `worker`. */
async function rule(worker: unknown) {
  const id = randomUUID();
  await q(
    `insert into automations (id, name, workspace_id, created_by, trigger_type, flow_definition, status)
     values ($1, 'r', $2, $3, 'event', $4::jsonb, 'active')`,
    [
      id,
      WS,
      USER,
      JSON.stringify({
        nodes: [{ id: "n", type: "playbook_run", data: { worker } }],
        edges: [],
      }),
    ]
  );
  return id;
}

/** Another playbook on deals, with these stages or starts. */
async function playbook(over: {
  kind?: string;
  stages?: unknown[];
  activators?: unknown[];
}) {
  const id = randomUUID();
  await q(
    `insert into playbooks (id, workspace_id, created_by, name, goal_template, params, input_strategy, subject_profile, stages, version, executor, status, created_at, updated_at)
     values ($1, $2, $3, 'p', 'Do it', '[]'::jsonb, '{"kind":"none"}'::jsonb, $4::jsonb, $5::jsonb, 1, 'is-agent', 'active', now(), now())`,
    [
      id,
      WS,
      USER,
      JSON.stringify({
        profileSlug: over.kind ?? "deal",
        activators: over.activators ?? [],
      }),
      JSON.stringify(over.stages ?? []),
    ]
  );
  return id;
}

/** The request a rule files for these records. */
async function request(
  subjects: string[],
  worker: unknown,
  outer: Record<string, unknown> = {}
) {
  const id = randomUUID();
  const data = {
    source: "automation",
    automationId: randomUUID(),
    ...(worker ? { worker } : {}),
    data: {
      playbookId: PB,
      params: {},
      subjectId: subjects[0],
      ...(subjects.length > 1 ? { subjectIds: subjects } : {}),
    },
    ...outer,
  };
  await q(
    `insert into proposals (id, status, proposal_type, target_type, target_id, data, comments, revision_history, workspace_id, created_by, created_at, updated_at)
     values ($1, 'pending', 'run', 'playbook', $2, $3::jsonb, '[]'::jsonb, '[]'::jsonb, $4, $5, now(), now())`,
    [id, data.data.playbookId, JSON.stringify(data), WS, USER]
  );
  return id;
}
const row = async (id: string) =>
  (
    await q<{ status: string; data: Record<string, any> }>(
      `select status, data from proposals where id = $1`,
      [id]
    )
  ).rows[0]!;

async function approve(id: string, approver: string = USER) {
  const { data } = await row(id);
  return executor.execute({
    proposal: {
      id,
      workspaceId: WS,
      targetType: "playbook",
      proposalType: "run",
      agentUserId: null,
      // Asked for whoever approves it here.
      subjectUserId: approver,
      sourceMessageId: null,
      data,
    },
    userId: approver,
    input: { proposalId: id },
    deps: { reportProposalOutcome: vi.fn(), emitProposalReviewed: vi.fn() },
  } as never) as Promise<Record<string, any>>;
}

/** Hand the withdrawing rule this record's move, as the reactions job does. */
async function moved(
  entityId: string,
  to: string,
  role: { slug: string; facetId: string } | null = null
) {
  const transition = {
    transitionId: randomUUID(),
    subjectType: "entity",
    subjectId: entityId,
    facetId: role?.facetId ?? null,
    role: role?.slug ?? null,
    to,
    userId: USER,
    proposalId: null,
  };
  return retireMootReactionEffect.apply(
    {} as never,
    { transition, reaction: {}, cause: {} } as never
  );
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(`insert into users (id, email) values ($1, 'u@example.test')`, [
    USER,
  ]);
  await q(
    `insert into workspaces (id, name, owner_id) values ($1, 'Sales', $2)`,
    [WS, USER]
  );
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner')`,
    [WS, USER]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, entity_scope) values
      ($1, 'deal', 'Deal', 'kind', 'workspace'), ($2, 'lead', 'Lead', 'role', 'workspace')`,
    [DEAL, LEAD]
  );
  const def = randomUUID();
  await q(
    `insert into property_defs (id, slug, value_type, constraints) values ($1, 'stage', 'string', $2::jsonb)`,
    [
      def,
      JSON.stringify({
        enumOptions: [
          { key: "draft", category: "open" },
          { key: "review", category: "active" },
          { key: "won", category: "done" },
          { key: "dropped", category: "lost" },
        ],
      }),
    ]
  );
  await q(
    `insert into profile_properties (profile_id, property_def_id, is_lifecycle) values ($1, $3, true), ($2, $3, true)`,
    [DEAL, LEAD, def]
  );
  await q(
    `insert into playbooks (id, workspace_id, created_by, name, goal_template, params, input_strategy, subject_profile, version, executor, status, created_at, updated_at)
     values ($1, $2, $3, 'Review a deal', 'Do it', '[]'::jsonb, '{"kind":"none"}'::jsonb, '{"profileSlug":"deal"}'::jsonb, 1, 'is-agent', 'active', now(), now())`,
    [PB, WS, USER]
  );
}, 120_000);

beforeEach(() => {
  h.started.length = 0;
});

describe("approving a rule's request", () => {
  it("a record that left the status: nothing starts, the request ends as no longer needed, and it says why", async () => {
    const d = await deal("review", "active");
    const id = await request([d], ENTERS);
    await move(d, "draft", "open");
    const out = await approve(id);
    expect(h.started).toEqual([]);
    expect(out).toEqual({
      success: false,
      effect: {
        applied: "none",
        reason:
          '"Acme" has moved to another status since this was asked, so nothing was started.',
      },
    });
    const after = await row(id);
    expect(after.status).toBe("expired");
    expect(proposalEnded(after)?.reason).toBe("lifecycle_move");
  });

  // The titles went out with no read floor: whoever approved read the name.
  it("an approver who may not read the record is told why, and no name", async () => {
    const outsider = randomUUID();
    const d = await deal("draft", "open");
    expect(
      (await approve(await request([d], ENTERS), outsider)).effect.reason
    ).toBe(
      "This record has moved to another status since this was asked, so nothing was started."
    );
    const won = await deal("won", "done");
    expect(
      (await approve(await request([won], CREATED), outsider)).effect.reason
    ).toBe(
      "This playbook has nothing left to do on this record, so nothing was started."
    );
  });

  it("of several left out, only those the approver may read are named", async () => {
    const reader = randomUUID();
    const still = await deal("review", "active");
    const hidden = await deal("draft", "open", "Secret");
    const own = await deal("draft", "open", "Mine", reader);
    const refusals = async (approver: string) =>
      (await approve(await request([still, hidden, own], ENTERS), approver))
        .refusals;
    expect(await refusals(reader)).toEqual([
      "2 records were left out because they have moved on since this was asked: Mine and 1 more.",
    ]);
    expect(await refusals(randomUUID())).toEqual([
      "2 records were left out because they have moved on since this was asked.",
    ]);
  });

  it("a record still in the status starts", async () => {
    const d = await deal("review", "active");
    const id = await request([d], ENTERS);
    expect((await approve(id)).success).toBe(true);
    expect(h.started).toEqual([d]);
    expect((await row(id)).status).toBe("approved");
  });

  it("a count start is judged on the record its request names", async () => {
    const d = await deal("draft", "open");
    const id = await request([d], {
      ...ENTERS,
      key: "count:review",
      size: "per_moment",
    });
    expect((await approve(id)).success).toBe(false);
    expect(h.started).toEqual([]);
  });

  it.each(["won", "dropped"])(
    "a created start whose record is finished (%s) starts nothing",
    async (status) => {
      const d = await deal(status, "done");
      const id = await request([d], { ...CREATED, key: "created#0a1b2c3d" });
      expect((await approve(id)).effect.reason).toBe(
        'This playbook has nothing left to do on "Acme", so nothing was started.'
      );
      expect(h.started).toEqual([]);
      expect((await row(id)).status).toBe("expired");
    }
  );

  // Rules out "moved on = finished": an open record can be past the playbook,
  // and a finished one can be exactly where the playbook starts.
  it("a created start is judged by the work the playbook has left, not by finished", async () => {
    const drafts = await playbook({
      stages: [{ key: "draft", name: "Draft", subjectStatus: "draft" }],
    });
    const past = await deal("review", "active");
    const still = await deal("draft", "open");
    const at = (playbookId: string, d: string) =>
      request([d], CREATED, { data: { playbookId, params: {}, subjectId: d } });
    expect((await approve(await at(drafts, past))).success).toBe(false);
    expect((await approve(await at(drafts, still))).success).toBe(true);
    const onWon = await playbook({
      activators: [{ on: "enters_status", status: "won" }],
    });
    const won = await deal("won", "done");
    expect((await approve(await at(onWon, won))).success).toBe(true);
    expect(h.started).toEqual([still, won]);
  });

  it("a created start whose record only moved still starts", async () => {
    const d = await deal("review", "active");
    expect((await approve(await request([d], CREATED))).success).toBe(true);
    expect(h.started).toEqual([d]);
  });

  it("a created start on a role reads the role, not the record", async () => {
    const role = { ...CREATED, profileSlug: "lead" };
    const onLead = await playbook({ kind: "lead" });
    const ask = (d: string) =>
      request([d], role, {
        data: { playbookId: onLead, params: {}, subjectId: d },
      });
    const attach = async (entityId: string, status: string) =>
      q(
        `insert into entity_facets (id, entity_id, profile_id, user_id, status) values ($1, $2, $3, $4, $5)`,
        [randomUUID(), entityId, LEAD, USER, status]
      );
    const open = await deal("won", "done");
    await attach(open, "draft");
    const finished = await deal("draft", "open");
    await attach(finished, "dropped");
    expect((await approve(await ask(open))).success).toBe(true);
    expect((await approve(await ask(finished))).success).toBe(false);
    expect(h.started).toEqual([open]);
  });

  it("a batch starts the records still concerned and says which was left out", async () => {
    const a = await deal("review", "active", "Acme");
    const b = await deal("draft", "open", "Bolt");
    const c = await deal("review", "active", "Core");
    const id = await request([a, b, c], ENTERS);
    const out = await approve(id);
    expect([...h.started].sort()).toEqual([a, c].sort());
    expect(out.success).toBe(true);
    expect(out.refusals).toEqual([
      "1 record was left out because it has moved on since this was asked: Bolt.",
    ]);
    const after = await row(id);
    expect(after.status).toBe("approved");
    expect(after.data.runResult.skipped).toEqual([
      { subjectId: b, reason: "moved_on" },
    ]);
  });

  it("a request filed before the start was kept on it reads the rule's node", async () => {
    const d = await deal("draft", "open");
    const automationId = await rule(ENTERS);
    const id = await request([d], null, { automationId });
    expect((await approve(id)).success).toBe(false);
    expect(h.started).toEqual([]);
  });

  it("a run no rule asked for, and a rule a person ran by hand, always start", async () => {
    const d = await deal("won", "done");
    await approve(await request([d], CREATED, { source: "intelligence" }));
    const automationId = await rule(CREATED);
    const automationRunId = randomUUID();
    await q(
      `insert into automation_runs (id, automation_id, triggered_by, status) values ($1, $2, $3, 'completed')`,
      [automationRunId, automationId, USER]
    );
    await approve(
      await request([d], CREATED, { automationId, automationRunId })
    );
    expect(h.started).toEqual([d, d]);
    // The same run, but an event's: the name is who made the change.
    await q(`update automation_runs set trigger_event_id = $2 where id = $1`, [
      automationRunId,
      randomUUID(),
    ]);
    await approve(
      await request([d], CREATED, { automationId, automationRunId })
    );
    expect(h.started).toEqual([d, d]);
  });
});

describe("the request is withdrawn when the record moves on", () => {
  it("leaves nothing waiting on the person", async () => {
    const d = await deal("review", "active");
    const id = await request([d], ENTERS);
    await move(d, "draft", "open");
    await moved(d, "draft");
    const after = await row(id);
    expect(after.status).toBe("expired");
    expect(proposalEnded(after)?.reason).toBe("lifecycle_move");
  });

  it("a created start stays through a move and ends when the record is finished", async () => {
    const d = await deal("draft", "open");
    const id = await request([d], CREATED);
    await move(d, "review", "active");
    await moved(d, "review");
    expect((await row(id)).status).toBe("pending");
    await move(d, "won", "done");
    await moved(d, "won");
    expect((await row(id)).status).toBe("expired");
  });

  it("a role's move ends the request of a start on that role", async () => {
    const d = await deal("draft", "open");
    const facetId = randomUUID();
    await q(
      `insert into entity_facets (id, entity_id, profile_id, user_id, status) values ($1, $2, $3, $4, 'won')`,
      [facetId, d, LEAD, USER]
    );
    const onLead = await playbook({ kind: "lead" });
    const id = await request(
      [d],
      { ...CREATED, profileSlug: "lead" },
      { data: { playbookId: onLead, params: {}, subjectId: d } }
    );
    await moved(d, "won", { slug: "lead", facetId });
    expect((await row(id)).status).toBe("expired");
  });

  // It runs on every record's move, so a pod's other requests must cost nothing.
  it("reads the requests of this kind's playbooks through the target index", async () => {
    await q(
      `insert into proposals (id, status, proposal_type, target_type, target_id, data, created_at, updated_at)
       select gen_random_uuid(), 'pending', 'run', 'playbook', gen_random_uuid()::text, '{"source":"automation","data":{}}'::jsonb, now(), now()
         from generate_series(1, 5000)`
    );
    await h.client!.exec(
      `create index idx_proposals_target on proposals (target_type, target_id); analyze proposals; analyze playbooks;`
    );
    const { sql, params } = requestsAboutQuery(randomUUID(), ["deal"]).toSQL();
    const plan = (
      await q<Record<string, string>>(`explain ${sql}`, params)
    ).rows
      .map((r) => r["QUERY PLAN"])
      .join("\n");
    expect(plan).toContain("idx_proposals_target");
    expect(plan).not.toMatch(/Seq Scan on proposals/);
  });

  it("a request two rules asked for ends once both have had the record move on", async () => {
    const d = await deal("review", "active");
    const id = await request([d], ENTERS, {
      alsoAskedBy: [
        { automationId: randomUUID(), subjectId: d, worker: CREATED },
      ],
    });
    await move(d, "draft", "open");
    await moved(d, "draft");
    expect((await row(id)).status).toBe("pending");
    await move(d, "won", "done");
    await moved(d, "won");
    expect((await row(id)).status).toBe("expired");
  });

  it("a batch stays while one record is still concerned", async () => {
    const a = await deal("review", "active");
    const b = await deal("draft", "open");
    const id = await request([a, b], ENTERS);
    await moved(b, "draft");
    expect((await row(id)).status).toBe("pending");
    await move(a, "draft", "open");
    await moved(a, "draft");
    expect((await row(id)).status).toBe("expired");
  });

  it("stays: a late delivery, an approval starting its run, one a person revised", async () => {
    const d = await deal("draft", "open");
    const id = await request([d], ENTERS);
    // The record has since left the status this move reached.
    await moved(d, "won");
    expect((await row(id)).status).toBe("pending");
    await q(
      `update proposals set external_dispatched_at = now() where id = $1`,
      [id]
    );
    await moved(d, "draft");
    expect((await row(id)).status).toBe("pending");
    await q(
      `update proposals set external_dispatched_at = null, revision_history = $2::jsonb where id = $1`,
      [id, JSON.stringify([{ by: USER }])]
    );
    await moved(d, "draft");
    expect((await row(id)).status).toBe("pending");
  });
});
