/**
 * RUN CONTENT FOLLOWS THE READER'S RIGHTS (`run-content.ts`), through the doors
 * that return it, with runs written straight to the tables: the rule holds on
 * reading, so for every run stored before it.
 *
 * Three people: the OWNER of the rule; a READER, who reads the private space
 * too and is not the owner, so what they get is PROVEN readable; a COLLEAGUE,
 * who does not.
 *
 * Real: `automations.listRuns` / `getRun`, `runs.list` / `runs.get`, the
 * diagnosis, the page frame reads, the activity list, the access registry and
 * the key grant, on PGlite. That every door is one of these is the tripwire
 * `run-content-one-door`.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as null | { select: (...a: unknown[]) => unknown },
}));
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  h.db = db as unknown as typeof h.db;
  return { ...actual, db, getDb: async () => db };
});
// A start by hand is queued for a worker; this suite plays the worker.
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../../middleware/read-only-guard.js", async () => {
  const { t } = await import("../../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../../middleware/audit-log.js", async () => {
  const { t } = await import("../../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

import { grantOfScope, runWithGrant } from "@synap/database";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { AccessContext } from "../../access/index.js";
import { automationsRouter } from "../../routers/automations.js";
import { runsRouter } from "../../routers/runs.js";
import type { Context } from "../../types/context.js";
import { listActivity } from "../activity/list-activity.js";
import { diagnoseRouter } from "../diagnose/index.js";
import { runFrameReadOp } from "../surfaces/frame-read-ops.js";
import {
  CONTENT_NOT_SHOWN,
  OPEN_THE_RUN,
  readRunContent,
  RUN_CONTENT_MAX,
  ASK_THE_OWNER,
  MAY_QUOTE,
} from "./run-content.js";

const OWNER = randomUUID();
const READER = randomUUID();
const COLLEAGUE = randomUUID();
/** The rule's space, and one the colleague is not in. */
const TEAM = randomUUID();
const PRIVATE = randomUUID();
const RULE = randomUUID();

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

async function record(
  space: string,
  title: string,
  owner = OWNER
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1,$2,$3,'company',$4,'{}'::jsonb)`,
    [id, owner, space, title]
  );
  return id;
}

interface Step {
  /** The step's kind; its place in the flow is its node id (`n0`, `n1`, …). */
  type: string;
  data?: object;
  inputs?: object;
  output?: object;
  error?: string;
}
/** A finished run of the flow made of `steps`, one second apart. */
async function run(
  payload: object,
  steps: Step[] = [],
  more: { subject?: string; error?: string; by?: string; body?: Step[] } = {}
): Promise<{ id: string; steps: string[] }> {
  const id = randomUUID();
  const last = steps.at(-1)?.output;
  const node = (prefix: string) => (s: Step, i: number) => ({
    id: `${prefix}${i}`,
    type: s.type,
    data: s.data ?? {},
  });
  const nodes = [...steps.map(node("n")), ...(more.body ?? []).map(node("b"))];
  await q(
    `insert into automation_runs (id, automation_id, workspace_id, subject_entity_id, triggered_by, trigger_payload, status, error_message, output_summary, definition_snapshot, started_at, completed_at)
     values ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9::jsonb,$10::jsonb,now(),now())`,
    [
      id,
      RULE,
      TEAM,
      more.subject ?? null,
      more.by ?? OWNER,
      JSON.stringify(payload),
      more.error ? "failed" : "completed",
      more.error ?? null,
      last ? JSON.stringify({ lastStepOutput: last, stepsCompleted: 1 }) : null,
      JSON.stringify({ version: 1, flowDefinition: { nodes, edges: [] } }),
    ]
  );
  const ids: string[] = [];
  for (const [i, s] of steps.entries()) {
    const step = randomUUID();
    ids.push(step);
    await q(
      `insert into automation_step_runs (id, run_id, node_id, status, resolved_inputs, output, error_message, started_at)
       values ($1,$2,$3,'completed',$4::jsonb,$5::jsonb,$6, now() + ($7 || ' seconds')::interval)`,
      [
        step,
        id,
        `n${i}`,
        JSON.stringify(s.inputs ?? {}),
        JSON.stringify(s.output ?? {}),
        s.error ?? null,
        String(i),
      ]
    );
  }
  return { id, steps: ids };
}
/** A role given to `entityId`, as its event is stored. */
const roleGiven = (entityId: string, title = "Dupin") => ({
  eventType: "entity_facet.attach.completed",
  subjectId: randomUUID(),
  data: { entityId, entityTitle: title, profileSlug: "client" },
});
const CRON = { type: "cron", expression: "0 9 * * *" };

const ctxOf = (userId: string) =>
  ({
    authenticated: true,
    userId,
    workspaceId: TEAM,
  }) as unknown as Context;
const getRun = (userId: string, runId: string) =>
  automationsRouter.createCaller(ctxOf(userId)).getRun({ runId });
/** What `who` is given of a run, as text. */
const read = async (who: string, runId: string) =>
  JSON.stringify(await getRun(who, runId));

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const [id, name] of [
    [OWNER, "Owner"],
    [READER, "Reader"],
    [COLLEAGUE, "Colleague"],
  ]) {
    await q(
      `insert into users (id, email, name, user_type) values ($1,$1 || '@x.test',$2,'human')`,
      [id, name]
    );
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1,$2,'member')`,
      [randomUUID(), id]
    );
  }
  for (const [id, name] of [
    [TEAM, "Team"],
    [PRIVATE, "Private"],
  ])
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,$2,$3,'{"workspaceVisibility":"private"}'::jsonb)`,
      [id, name, OWNER]
    );
  for (const [space, user] of [
    [TEAM, OWNER],
    [TEAM, READER],
    [TEAM, COLLEAGUE],
    [PRIVATE, OWNER],
    [PRIVATE, READER],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'editor')`,
      [randomUUID(), space, user]
    );
  await q(
    `insert into automations (id, workspace_id, created_by, name, status, trigger_type, trigger_config, flow_definition) values ($1,$2,$3,'A rule','active','event','{}'::jsonb,'{"nodes":[],"edges":[]}'::jsonb)`,
    [RULE, TEAM, OWNER]
  );
}, 180_000);

beforeEach(async () => {
  for (const t of [
    "automation_step_runs",
    "automation_runs",
    "entities",
    "channels",
    "proposals",
    "focus_sessions",
  ])
    await q(`delete from ${t}`);
});

/** A failed run about a private record, its title everywhere it can be. */
async function aboutDupin() {
  const company = await record(PRIVATE, "Dupin");
  return run(
    roleGiven(company),
    [
      {
        type: "guard",
        inputs: { body: "Welcome Dupin" },
        output: { result: "Dupin" },
        error: "Dupin has no address",
      },
    ],
    { subject: company, error: "Dupin has no address" }
  );
}

describe("ONE run: its content is for who may read all of it", () => {
  it.each<[string, (userId: string, runId: string) => Promise<unknown>]>([
    ["automations.getRun", getRun],
    [
      "runs.get",
      (u, id) =>
        runsRouter.createCaller(ctxOf(u)).get({ flowType: "automation", id }),
    ],
    [
      "the diagnosis",
      (u, id) =>
        diagnoseRouter({
          userId: u,
          flowType: "automation",
          runId: id,
        } as never),
    ],
  ])("%s", async (_door, door) => {
    const { id } = await aboutDupin();
    const theirs = JSON.stringify(await door(COLLEAGUE, id));
    // Everybody of the space sees that it ran, and how it went.
    expect(theirs).toContain(id);
    expect(theirs).toContain("failed");
    expect(theirs).toContain(CONTENT_NOT_SHOWN);
    expect(theirs).not.toContain("Dupin");
    for (const who of [OWNER, READER]) {
      const all = JSON.stringify(await door(who, id));
      expect(all).toContain('"entityTitle":"Dupin"');
      expect(all).toContain("Dupin has no address");
      expect(all).not.toContain(CONTENT_NOT_SHOWN);
    }
  });
});

describe("a LIST gives no content, to anybody", () => {
  it.each<[string, (userId: string) => Promise<unknown>]>([
    [
      "automations.listRuns",
      (u) =>
        automationsRouter
          .createCaller(ctxOf(u))
          .listRuns({ automationId: RULE }),
    ],
    [
      "runs.list",
      (u) =>
        runsRouter
          .createCaller(ctxOf(u))
          .list({ flowType: "automation", scope: { workspaceId: TEAM } }),
    ],
    [
      "a page's automation",
      (u) =>
        runFrameReadOp(
          ctxOf(u),
          "automations.get" as never,
          { id: RULE } as never,
          TEAM
        ),
    ],
    [
      "the activity list",
      (u) =>
        listActivity({
          access: AccessContext.operator({ userId: u }).withLens(TEAM),
          workspaceLens: TEAM,
          roster: false,
          actor: { kind: "all" },
          source: "run",
          limit: 20,
        } as never),
    ],
  ])("%s", async (_door, door) => {
    const { id } = await aboutDupin();
    for (const who of [OWNER, COLLEAGUE]) {
      const list = JSON.stringify(await door(who));
      expect(list).toContain(id);
      expect(list).toContain("failed");
      expect(list).toContain(OPEN_THE_RUN);
      expect(list).not.toContain("Dupin");
    }
  });

  it("nor what somebody typed where the kind goes", async () => {
    const { id } = await run({ type: "Dupin", eventType: "Dupin" });
    const list = JSON.stringify(
      await automationsRouter
        .createCaller(ctxOf(OWNER))
        .listRuns({ automationId: RULE })
    );
    expect(list).toContain(id);
    expect(list).not.toContain("Dupin");
  });

  it("keeps a stable reason", async () => {
    await run(CRON, [], { error: "daily_cap_reached" });
    const { runs } = await automationsRouter
      .createCaller(ctxOf(COLLEAGUE))
      .listRuns({ automationId: RULE });
    expect(runs.map((r) => r.errorMessage)).toEqual(["daily_cap_reached"]);
  });
});

describe("what started it", () => {
  it("a changed value goes with the title", async () => {
    const company = await record(PRIVATE, "Dupin");
    const { id } = await run({
      eventType: "entity.update.completed",
      subjectId: company,
      data: { budget: "90000", "previous.budget": "70000" },
    });
    expect(await read(COLLEAGUE, id)).not.toMatch(/[79]0000/);
    expect(await read(READER, id)).toMatch(/90000/);
  });

  it("a record that is gone is shown to nobody, and nothing fails", async () => {
    const company = await record(PRIVATE, "Dupin");
    const { id } = await run(roleGiven(company));
    for (const gone of [
      `update entities set deleted_at = now() where id = $1`,
      `delete from entities where id = $1`,
    ]) {
      await q(gone, [company]);
      expect(await read(OWNER, id)).toContain(CONTENT_NOT_SHOWN);
      expect(await read(OWNER, id)).not.toContain("Dupin");
    }
  });

  it.each([
    [
      "an event nobody declared",
      { eventType: "something_new.made.completed", data: { text: "Dupin" } },
    ],
    [
      "a typed command",
      { eventType: "command.execute.completed", data: { command: "Dupin" } },
    ],
    ["an outside call", { type: "webhook", body: { text: "Dupin" } }],
    [
      "a start by hand with something typed in",
      { type: "manual", triggeredBy: "x", timestamp: "t", text: "Dupin" },
    ],
    ["a payload that says no kind", { text: "Dupin" }],
    ["a word typed where the kind goes", { type: "Dupin", eventType: "Dupin" }],
  ])("%s: only the person whose rights the run used", async (_n, payload) => {
    const { id } = await run(payload);
    for (const who of [READER, COLLEAGUE])
      expect(await read(who, id)).not.toContain("Dupin");
    expect(await read(OWNER, id)).toContain("Dupin");
    // Another person's act, another run or the system started it: it may carry
    // somebody else's words, so not the owner either.
    for (const by of [COLLEAGUE, "automation", "system"]) {
      const theirs = await run(payload, [], { by });
      expect(await read(OWNER, theirs.id), by).not.toContain("Dupin");
    }
  });

  it("a clock and a plain start by hand hold nothing to hide", async () => {
    for (const payload of [
      CRON,
      { type: "manual", triggeredBy: OWNER, timestamp: "t" },
    ])
      expect((await getRun(COLLEAGUE, (await run(payload)).id)).run).toEqual(
        expect.objectContaining({ triggerPayload: payload })
      );
  });
});

describe("a step", () => {
  it("shows until one names a record the reader may not read, and nothing after it", async () => {
    const open = await record(TEAM, "Open company");
    const kept = await record(PRIVATE, "Dupin");
    const { id, steps } = await run(CRON, [
      {
        type: "query",
        output: { entities: [{ id: open, title: "Open company" }], count: 1 },
      },
      // Two records, one of them not readable.
      {
        type: "query",
        output: {
          entities: [
            { id: open, title: "Open company" },
            { id: kept, title: "Dupin" },
          ],
          count: 2,
        },
      },
      // Written from the step before: it names no id.
      { type: "transform", output: { result: "Open company and Dupin" } },
    ]);
    const theirs = await getRun(COLLEAGUE, id);
    const output = (step: string) =>
      JSON.stringify(theirs.steps.find((s) => s.id === step)!.output);
    expect(output(steps[0]!)).toContain("Open company");
    for (const s of steps.slice(1))
      expect(output(s)).toBe(JSON.stringify({ note: CONTENT_NOT_SHOWN }));
    expect(JSON.stringify(theirs)).not.toContain("Dupin");
    expect(await read(READER, id)).toContain("Open company and Dupin");
  });

  it.each<[string, Step, Step[]?]>([
    ["an AI's words", { type: "command", output: { text: "Dupin" } }],
    ["a tool", { type: "capability", output: { text: "Dupin" } }],
    ["a page from outside", { type: "fetch", output: { body: "Dupin" } }],
    [
      "another run's result",
      { type: "sub_automation", output: { result: "Dupin" } },
    ],
    [
      "a list whose items say no id",
      { type: "query", output: { entities: [{ title: "Dupin" }] } },
    ],
    ...[
      "{{automation.state.last}}",
      "{{\tautomation.state.last}}",
      "{{\nautomation.state.last }}",
      '{{automation["state"].last}}',
      "{{automation['state'].last}}",
      "{{automation}}",
      "{{ automation }}",
      "{{steps.a.output | default: automation.state.last}}",
      "automation.state.last == 'x'",
    ].map((expression): [string, Step] => [
      `what earlier runs saved, by ${expression}`,
      {
        type: "transform",
        data: { expression },
        output: { result: "Dupin" },
      },
    ]),
    [
      "an answer that is a bare number",
      { type: "skill", output: 90000 as never },
    ],
    [
      "an answer that is a bare word",
      { type: "skill", output: "Dupin" as never },
    ],
    [
      "the error of a step that acts: it can quote a record it never named",
      {
        type: "output",
        data: { outputType: "facet_update" },
        error: 'moved meanwhile, now "Dupin"',
      },
    ],
    [
      "the error of a step that reads",
      { type: "query", error: "Dupin could not be read" },
    ],
    [
      "error texts a runs query stored before",
      {
        type: "runs_query",
        output: { runs: [{ id: RULE, error: "Dupin has no address" }] },
      },
    ],
    [
      "a loop with one of them in it",
      {
        type: "loop",
        output: { results: [{ nodeId: "b0", output: { text: "Dupin" } }] },
      },
      [{ type: "skill" }],
    ],
    ["a kind nobody declared", { type: "new_kind", output: { x: "Dupin" } }],
  ])(
    "%s cannot be proven: only the person whose rights the run used",
    async (_n, step, body) => {
      const { id } = await run(CRON, [step], { body });
      for (const who of [READER, COLLEAGUE])
        expect(await read(who, id)).not.toMatch(/Dupin|90000/);
      expect(await read(OWNER, id)).toMatch(/Dupin|90000/);
    }
  );

  it("its own words about an automation are not its saved state", async () => {
    const { id } = await run(CRON, [
      {
        type: "output",
        data: {
          label: "Tell the automation. Then stop",
          outputType: "notification",
          config: { body: "Run {{automation.id}} of the automation. Fine" },
        },
        output: { status: "sent", title: "Fine" },
      },
    ]);
    expect(await read(COLLEAGUE, id)).toContain("Fine");
  });

  it("one that never ran hides nothing, whatever its kind can touch", async () => {
    const { id } = await run(CRON, [
      { type: "command" },
      { type: "transform", output: { result: "Fine" } },
    ]);
    expect(await read(COLLEAGUE, id)).toContain("Fine");
  });

  it("a loop of proven steps shows", async () => {
    const open = await record(TEAM, "Open company");
    const { id } = await run(
      CRON,
      [
        {
          type: "loop",
          output: {
            results: [
              {
                nodeId: "b0",
                output: { entity: { id: open, title: "Open company" } },
              },
            ],
          },
        },
      ],
      { body: [{ type: "entity_read" }] }
    );
    expect(await read(COLLEAGUE, id)).toContain("Open company");
  });

  it("a conversation, a request and a session count like a thing", async () => {
    const [channel, request, session] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    await q(
      `insert into channels (id, user_id, workspace_id, channel_type, title) values ($1,$2,null,'personal','Mine')`,
      [channel, OWNER]
    );
    await q(
      `insert into proposals (id, workspace_id, target_type, proposal_type, status, data) values ($1,$2,'entity','update','pending','{}'::jsonb)`,
      [request, PRIVATE]
    );
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, goal, status) values ($1,$2,$3,'Mine','active')`,
      [session, OWNER, TEAM]
    );
    for (const step of [
      {
        type: "messages_query",
        output: { channelId: channel, messages: [{ content: "Dupin" }] },
      },
      {
        type: "proposals_query",
        output: { proposals: [{ id: request, summary: "Dupin" }] },
      },
      {
        type: "playbook_run",
        output: { sessionId: session, status: "running", goal: "Dupin" },
      },
    ]) {
      const { id } = await run(CRON, [step]);
      expect(await read(COLLEAGUE, id), step.type).not.toContain("Dupin");
      expect(await read(OWNER, id), step.type).toContain("Dupin");
    }
  });

  it("how many conversations a read left out is its person's to know", async () => {
    const note = "3 conversations left out: not shared with this space.";
    const { id } = await run(CRON, [
      {
        type: "messages_query",
        output: {
          leftOut: { conversations: 3, note },
          messages: [],
          channelId: null,
          count: 0,
        },
      },
    ]);
    expect(await read(OWNER, id)).toContain(note);
    expect(await read(COLLEAGUE, id)).not.toContain("left out");
  });

  it("a stable reason stays, and the sentence that says why a record was not usable", async () => {
    const company = await record(PRIVATE, "Dupin");
    const why = "This record is kept in a space that not everybody can read.";
    const { id } = await run(roleGiven(company), [
      {
        type: "playbook_run",
        output: {
          status: "skipped",
          reason: "subject_not_usable",
          message: why,
        },
      },
    ]);
    expect((await getRun(COLLEAGUE, id)).steps[0]!.output).toEqual({
      status: "skipped",
      reason: "subject_not_usable",
      message: why,
      note: CONTENT_NOT_SHOWN,
    });
  });
});

describe("why it stopped, for the rule's owner", () => {
  /** What an outside system sent: nobody can say whose words these are. */
  const WEBHOOK = {
    type: "webhook",
    webhookSubscriptionId: "sub",
    body: { note: "from outside" },
  };
  const failed = (start: object, error: string, by = "system") =>
    run(start as never, [{ type: "command", output: { text: "x" }, error }], {
      error,
      by,
    });

  it("is theirs to read whatever started it, the error only; a colleague is told whom to ask", async () => {
    const { id } = await failed(WEBHOOK, "The mailbox refused the message");
    const mine = await getRun(OWNER, id);
    expect(mine.run.errorMessage).toBe("The mailbox refused the message");
    expect(mine.steps[0]!.errorMessage).toBe("The mailbox refused the message");
    expect(mine.steps[0]!.output).toEqual({ note: CONTENT_NOT_SHOWN });
    expect(mine.steps[0]!.resolvedInputs).toEqual({ note: CONTENT_NOT_SHOWN });
    expect(JSON.stringify(mine)).not.toContain("from outside");
    const theirs = await getRun(COLLEAGUE, id);
    for (const said of [theirs.run.errorMessage, theirs.steps[0]!.errorMessage])
      expect(said).toBe(ASK_THE_OWNER);
  });

  it("not when the run names a record they may not read, or one that is gone", async () => {
    await q(
      `delete from workspace_members where user_id = $1 and workspace_id = $2`,
      [OWNER, PRIVATE]
    );
    await q(`update workspaces set owner_id = $1 where id = $2`, [
      READER,
      PRIVATE,
    ]);
    try {
      const hidden = await record(PRIVATE, "Dupin", READER);
      for (const entityId of [hidden, randomUUID()]) {
        const { id } = await failed(
          { ...WEBHOOK, body: { entityId } },
          "Dupin has no address"
        );
        const mine = await getRun(OWNER, id);
        expect(mine.run.errorMessage).toBe(MAY_QUOTE);
        expect(JSON.stringify(mine)).not.toContain("Dupin");
      }
    } finally {
      await q(`update workspaces set owner_id = $1 where id = $2`, [
        OWNER,
        PRIVATE,
      ]);
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'editor')`,
        [randomUUID(), PRIVATE, OWNER]
      );
    }
  });

  // An error can repeat a name nobody gave an id for.
  it("not when the start holds words of somebody else on the pod", async () => {
    const typed = { triggeredBy: COLLEAGUE, note: "Dupin" };
    for (const [start, by] of [
      [{ type: "manual", ...typed }, COLLEAGUE],
      // Typed so that it looks like it came from outside.
      [{ ...WEBHOOK, ...typed }, COLLEAGUE],
      // Another automation passed it on.
      [{ ...WEBHOOK, note: "Dupin" }, "automation"],
      [{ note: "Dupin" }, "automation"],
      [{ eventType: "command.run.completed", note: "Dupin" }, "system"],
      // A fact anybody on the pod can write, by key or by an automation.
      [{ eventType: "dev.note", data: { text: "Dupin" } }, COLLEAGUE],
      [{ eventType: "ci.run_failed", data: { job: "Dupin" } }, "system"],
    ] as const) {
      const { id } = await failed(start, "Dupin has no address", by);
      const mine = await getRun(OWNER, id);
      expect(mine.run.errorMessage, JSON.stringify(start)).toBe(MAY_QUOTE);
      expect(JSON.stringify(mine)).not.toContain("Dupin");
    }
    // Their own words, their own fact and an outside delivery are no such thing.
    for (const [start, by] of [
      [{ type: "manual", triggeredBy: OWNER, note: "mine" }, OWNER],
      [{ eventType: "dev.note", data: { text: "mine" } }, OWNER],
      [{ eventType: "external_webhook.received.completed" }, "system"],
    ] as const) {
      const { id } = await failed(start, "The mailbox refused it", by);
      expect((await getRun(OWNER, id)).run.errorMessage).toBe(
        "The mailbox refused it"
      );
    }
  });

  it("a start by hand keeps who started it, whatever they typed", async () => {
    // Only the owner gives a hand-started run its input (`owner-rule.ts`):
    // a colleague's typed start is refused before any run exists.
    await expect(
      automationsRouter
        .createCaller({
          ...ctxOf(COLLEAGUE),
          workspaceRole: "editor",
        } as unknown as Context)
        .trigger({
          id: RULE,
          payload: { ...WEBHOOK, triggeredBy: OWNER, note: "Dupin" },
        })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    // A colleague may still start it on a record they read: one of their
    // own the owner cannot open, so its error may quote what the owner
    // cannot read (the start's typed words are no longer theirs to give).
    const theirRecord = randomUUID();
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1,$2,null,'company','Dupin','{}'::jsonb)`,
      [theirRecord, COLLEAGUE]
    );
    const { runId: theirs } = await automationsRouter
      .createCaller({
        ...ctxOf(COLLEAGUE),
        workspaceRole: "editor",
      } as unknown as Context)
      .trigger({ id: RULE, subjectEntityId: theirRecord });
    const { rows: started } = await q(
      `update automation_runs set status = 'failed', error_message = 'Dupin has no address'
        where id = $1 returning trigger_payload ->> 'triggeredBy' as by, trigger_payload ->> 'type' as type`,
      [theirs]
    );
    expect(started).toEqual([{ by: COLLEAGUE, type: "manual" }]);
    const told = await getRun(OWNER, theirs!);
    expect(told.run.errorMessage).toBe(MAY_QUOTE);
    expect(JSON.stringify(told)).not.toContain("Dupin");
    for (const triggeredBy of [undefined, COLLEAGUE]) {
      const { runId } = await automationsRouter
        .createCaller(ctxOf(OWNER))
        .trigger({
          id: RULE,
          payload: { ...WEBHOOK, triggeredBy, note: "Dupin" },
        });
      const { rows } = await q(
        `update automation_runs set status = 'failed', error_message = 'Dupin has no address'
          where id = $1 returning trigger_payload ->> 'triggeredBy' as by, trigger_payload ->> 'type' as type`,
        [runId]
      );
      // The rest is as typed: it does look like a webhook's delivery.
      expect(rows).toEqual([{ by: OWNER, type: "webhook" }]);
      // Their own words, said back to them.
      const mine = await getRun(OWNER, runId!);
      expect(mine.run.errorMessage).toBe("Dupin has no address");
    }
  });

  it("short, on one line, and with nothing a page could turn into a link", async () => {
    const { id } = await failed(
      WEBHOOK,
      `Refused:\n  see https://elsewhere.example/pay ${"x".repeat(400)}`
    );
    const said = (await getRun(OWNER, id)).run.errorMessage!;
    expect(said).toMatch(/^Refused: see elsewhere\.example\/pay x+…$/);
    expect(said.length).toBe(300);
  });

  it("a limited key is not the owner", async () => {
    const { id } = await failed(WEBHOOK, "The mailbox refused the message");
    const said = await runWithGrant(
      grantOfScope({
        permissions: ["entity.read", "automation.read"],
        workspaceIds: [TEAM],
      }),
      () => read(OWNER, id)
    );
    expect(said).not.toContain("mailbox");
  });
});

describe("the reader is the person and the key", () => {
  const under = (workspaceIds: string[], runId: string) =>
    runWithGrant(
      grantOfScope({
        permissions: ["entity.read", "automation.read"],
        workspaceIds,
      }),
      () => read(OWNER, runId)
    );

  it("a key that does not reach the record's space gets no more than it may", async () => {
    const { id } = await run(roleGiven(await record(PRIVATE, "Dupin")));
    expect(await under([TEAM, PRIVATE], id)).toContain("Dupin");
    expect(await under([TEAM], id)).not.toContain("Dupin");
  });

  it("a limited key is not the owner: what cannot be proven is not shown to it", async () => {
    const { id } = await run(CRON, [
      { type: "command", output: { text: "Dupin" } },
    ]);
    expect(await under([TEAM, PRIVATE], id)).not.toContain("Dupin");
  });
});

describe("what is not looked through is not shown", () => {
  it("a run too large, to its owner too, and the read does not fail", async () => {
    const { id } = await run(CRON, [
      {
        type: "transform",
        output: { result: "x".repeat(RUN_CONTENT_MAX + 1) },
        error: "It took too long",
      },
    ]);
    const { steps } = await getRun(OWNER, id);
    expect(steps[0]!.output).toEqual({ note: CONTENT_NOT_SHOWN });
    // Not judged: nobody is sent to the owner, who may be the reader.
    expect(steps[0]!.errorMessage).toBe(CONTENT_NOT_SHOWN);
  });

  it("a lookup that fails", async () => {
    const { id } = await run(roleGiven(await record(PRIVATE, "Dupin")));
    const real = h.db!.select.bind(h.db);
    let calls = 0;
    // The run is read (its size, its steps' size, it, its steps); then nothing.
    const spy = vi.spyOn(h.db!, "select").mockImplementation((...a) => {
      if (++calls > 4) throw new Error("down");
      return real(...a);
    });
    try {
      const got = JSON.stringify(
        await readRunContent(AccessContext.operator({ userId: OWNER }), id)
      );
      expect(calls).toBeGreaterThan(4);
      expect(got).toContain(CONTENT_NOT_SHOWN);
      expect(got).not.toContain("Dupin");
    } finally {
      spy.mockRestore();
    }
  });
});
