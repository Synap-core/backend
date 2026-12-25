/**
 * RUN CONTENT FOLLOWS THE READER'S RIGHTS (`run-content.ts`), through the doors
 * that return it, with runs written straight to the tables: the rule holds on
 * reading, so for every run stored before it.
 *
 * Real: `automations.listRuns` / `getRun`, `runs.list` / `runs.get`, the
 * diagnosis, the page frame reads, the activity list, the access registry and
 * the key grant, on PGlite. Not covered here: `subscriptions.eventFanout`
 * (only runs its reader started); that every door calls the function is the
 * tripwire `run-content-one-door`.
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
import { CONTENT_NOT_SHOWN, runContentFor } from "./run-content.js";

/** Both in TEAM; only OWNER is in PRIVATE. */
const OWNER = randomUUID();
const COLLEAGUE = randomUUID();
const TEAM = randomUUID();
const PRIVATE = randomUUID();
const RULE = randomUUID();

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

async function record(space: string, title: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1,$2,$3,'company',$4,'{}'::jsonb)`,
    [id, OWNER, space, title]
  );
  return id;
}

interface Step {
  inputs?: object;
  output?: object;
  error?: string;
}
/** A finished run, its steps one second apart. */
async function run(
  payload: object,
  steps: Step[] = [],
  more: { subject?: string; error?: string; by?: string } = {}
): Promise<{ id: string; steps: string[] }> {
  const id = randomUUID();
  const last = steps.at(-1)?.output;
  await q(
    `insert into automation_runs (id, automation_id, workspace_id, subject_entity_id, triggered_by, trigger_payload, status, error_message, output_summary, started_at, completed_at)
     values ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9::jsonb,now(),now())`,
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
const roleGiven = (entityId: string, title: string) => ({
  eventType: "entity_facet.attach.completed",
  subjectId: randomUUID(),
  data: { entityId, entityTitle: title, profileSlug: "client" },
});

const ctxOf = (userId: string) =>
  ({
    authenticated: true,
    userId,
    workspaceId: TEAM,
  }) as unknown as Context;
const getRun = (userId: string, runId: string) =>
  automationsRouter.createCaller(ctxOf(userId)).getRun({ runId });

/** Every door, as the text its reader receives. `content`: it returns more than the error. */
const DOORS: Array<
  [string, (userId: string, runId: string) => Promise<unknown>, boolean]
> = [
  ["automations.getRun", getRun, true],
  [
    "automations.listRuns",
    (u) =>
      automationsRouter.createCaller(ctxOf(u)).listRuns({ automationId: RULE }),
    true,
  ],
  [
    "runs.get",
    (u, id) =>
      runsRouter.createCaller(ctxOf(u)).get({ flowType: "automation", id }),
    true,
  ],
  [
    "runs.list",
    (u) =>
      runsRouter
        .createCaller(ctxOf(u))
        .list({ flowType: "automation", scope: { workspaceId: TEAM } }),
    false,
  ],
  [
    "the diagnosis",
    (u, id) =>
      diagnoseRouter({ userId: u, flowType: "automation", runId: id } as never),
    true,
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
    false,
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
    false,
  ],
];

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, name, user_type) values ($1,'a@x.test','Owner','human'), ($2,'b@x.test','Colleague','human')`,
    [OWNER, COLLEAGUE]
  );
  for (const u of [OWNER, COLLEAGUE])
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1,$2,'member')`,
      [randomUUID(), u]
    );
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
    [TEAM, COLLEAGUE],
    [PRIVATE, OWNER],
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
  for (const t of ["automation_step_runs", "automation_runs", "entities"])
    await q(`delete from ${t}`);
});

describe("a run about a record", () => {
  it.each(DOORS)(
    "%s: its content is for who reads the record; everybody of the space sees that it ran",
    async (_door, read, content) => {
      const company = await record(PRIVATE, "Dupin");
      const { id } = await run(
        roleGiven(company, "Dupin"),
        [
          {
            inputs: { text: "Welcome Dupin" },
            output: { summary: "Told Dupin" },
            error: "Dupin has no address",
          },
        ],
        { subject: company, error: "Dupin has no address" }
      );

      const theirs = JSON.stringify(await read(COLLEAGUE, id));
      expect(theirs).toContain(id);
      expect(theirs).toContain("failed");
      expect(theirs).toContain(CONTENT_NOT_SHOWN);
      expect(theirs).not.toContain("Dupin");

      const mine = JSON.stringify(await read(OWNER, id));
      expect(mine).toContain("Dupin has no address");
      if (content) expect(mine).toContain('"entityTitle":"Dupin"');
      expect(mine).not.toContain(CONTENT_NOT_SHOWN);
    }
  );

  it("a changed value goes with the title", async () => {
    const company = await record(PRIVATE, "Dupin");
    const { id } = await run({
      eventType: "entity.update.completed",
      subjectId: company,
      data: { budget: "90000", "previous.budget": "70000" },
    });
    expect(JSON.stringify(await getRun(COLLEAGUE, id))).not.toMatch(/0000"/);
    expect(JSON.stringify(await getRun(OWNER, id))).toMatch(/90000/);
  });

  it("a record that is gone is shown to nobody, and nothing fails", async () => {
    const company = await record(PRIVATE, "Dupin");
    const { id } = await run(roleGiven(company, "Dupin"), [
      { output: { summary: "Told Dupin" } },
    ]);
    for (const gone of [
      `update entities set deleted_at = now() where id = $1`,
      `delete from entities where id = $1`,
    ]) {
      await q(gone, [company]);
      const read = JSON.stringify(await getRun(OWNER, id));
      expect(read).toContain(CONTENT_NOT_SHOWN);
      expect(read).not.toContain("Dupin");
    }
  });

  it.each([
    "something_new.made.completed",
    "external_webhook.received.completed",
    "command.execute.completed",
  ])("%s: shown to who started the run only", async (eventType) => {
    const { id } = await run({ eventType, data: { text: "Dupin" } });
    expect(JSON.stringify(await getRun(COLLEAGUE, id))).not.toContain("Dupin");
    expect(JSON.stringify(await getRun(OWNER, id))).toContain("Dupin");
  });
});

describe("a run about no record", () => {
  it("shows its steps until one names a record the reader may not read, and nothing after it", async () => {
    const open = await record(TEAM, "Open company");
    const kept = await record(PRIVATE, "Dupin");
    const { id, steps } = await run({ type: "cron" }, [
      { output: { items: [{ id: open, title: "Open company" }] } },
      // Two records, one of them not readable.
      {
        output: {
          items: [
            { id: open, title: "Open company" },
            { id: kept, title: "Dupin" },
          ],
        },
      },
      // Written from the step before: it names no id.
      { output: { summary: "Open company and Dupin" } },
    ]);
    const theirs = await getRun(COLLEAGUE, id);
    const output = (step: string) =>
      JSON.stringify(theirs.steps.find((s) => s.id === step)!.output);
    expect(output(steps[0]!)).toContain("Open company");
    for (const s of steps.slice(1))
      expect(output(s)).toBe(JSON.stringify({ note: CONTENT_NOT_SHOWN }));
    expect(JSON.stringify(theirs)).not.toContain("Dupin");
    expect(theirs.run.triggerPayload).toEqual({ type: "cron" });
    expect(JSON.stringify(await getRun(OWNER, id))).toContain(
      "Open company and Dupin"
    );
  });
});

describe("every kind of record counts, not things and documents only", () => {
  it("a conversation, a request and a session a step read for its owner", async () => {
    const [channel, request, session] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    // The owner's own conversation and session, a request of their space.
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
    for (const output of [
      { channelId: channel, messages: [{ content: "Dupin" }] },
      { proposals: [{ id: request, summary: "Dupin" }] },
      { sessionId: session, summary: "Dupin" },
    ]) {
      const { id } = await run({ type: "cron" }, [{ output }]);
      expect(
        JSON.stringify(await getRun(COLLEAGUE, id)),
        JSON.stringify(output)
      ).not.toContain("Dupin");
      expect(
        JSON.stringify(await getRun(OWNER, id)),
        JSON.stringify(output)
      ).toContain("Dupin");
    }
  });
});

describe("what stays visible to everybody of the space", () => {
  it("a stable reason, and the sentence that says why a record was not usable", async () => {
    const company = await record(PRIVATE, "Dupin");
    const why = "This record is kept in a space that not everybody can read.";
    const { id } = await run(roleGiven(company, "Dupin"), [
      {
        output: {
          status: "skipped",
          reason: "subject_not_usable",
          message: why,
        },
      },
    ]);
    const capped = await run(roleGiven(company, "Dupin"), [], {
      error: "daily_cap_reached",
    });
    expect((await getRun(COLLEAGUE, id)).steps[0]!.output).toEqual({
      status: "skipped",
      reason: "subject_not_usable",
      message: why,
      note: CONTENT_NOT_SHOWN,
    });
    expect((await getRun(COLLEAGUE, capped.id)).run.errorMessage).toBe(
      "daily_cap_reached"
    );
  });
});

describe("the reader is the person and the key", () => {
  it("a key that does not reach the record's space gets no more than it may", async () => {
    const company = await record(PRIVATE, "Dupin");
    const { id } = await run(roleGiven(company, "Dupin"));
    const under = (workspaceIds: string[]) =>
      runWithGrant(
        grantOfScope({
          permissions: ["entity.read", "automation.read"],
          workspaceIds,
        }),
        () => getRun(OWNER, id)
      );
    expect(JSON.stringify(await under([TEAM, PRIVATE]))).toContain("Dupin");
    expect(JSON.stringify(await under([TEAM]))).not.toContain("Dupin");
  });

  it("a lookup that fails hides the content and does not throw", async () => {
    const company = await record(PRIVATE, "Dupin");
    const { id } = await run(roleGiven(company, "Dupin"));
    const spy = vi.spyOn(h.db!, "select").mockImplementation(() => {
      throw new Error("down");
    });
    try {
      const content = await runContentFor(
        AccessContext.operator({ userId: OWNER }),
        [id]
      );
      expect(content.run({ id, errorMessage: "Dupin" }).errorMessage).toBe(
        CONTENT_NOT_SHOWN
      );
    } finally {
      spy.mockRestore();
    }
  });

  it("a content too long to look through is not shown", async () => {
    const { id } = await run({ type: "cron" }, [
      { output: { text: "x".repeat(2_000_001) } },
    ]);
    expect((await getRun(OWNER, id)).steps[0]!.output).toEqual({
      note: CONTENT_NOT_SHOWN,
    });
  });

  it("a run that was not asked about is hidden", async () => {
    const content = await runContentFor(
      AccessContext.operator({ userId: OWNER }),
      []
    );
    expect(
      content.run({ id: randomUUID(), errorMessage: "Dupin" }).errorMessage
    ).toBe(CONTENT_NOT_SHOWN);
  });
});
