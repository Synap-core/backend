/**
 * A CHECK MET BY A FACT THE POD RECORDED CLOSES BY ITSELF, and nothing an
 * agent types can do the same (plan 54c5b2d0 §1). One PGlite, end to end: the
 * REAL observation door under a REAL key grant, the REAL outbox delivery and
 * sweep reactor, the job it queues run by the REAL `runDevLoopObservation`,
 * the REAL readers and the REAL grading door. Stubbed: only pg-boss (the job
 * is captured, then run) and the session room's posts.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    sent: [] as Array<{ name: string; data: any }>,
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

vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  const EventRepository = actual.EventRepository as new (
    sql: unknown
  ) => unknown;
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: new EventRepository({
      unsafe: async (text: string, params: unknown[]) =>
        (await h.client!.query(text, params)).rows,
    }),
  };
});
vi.mock("../../messaging/post-message.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  postChannelMessage: async () => ({ messageId: "m-1", ackState: "acked" }),
}));

import { runWithGrant } from "@synap/database";
import {
  recordObservation,
  registerObservationReactors,
} from "../../observations/record-observation.js";
import { runDevLoopObservation } from "../../dev-loop/run-observation.js";
import { evaluateSession } from "../evaluations/evaluate.js";
import {
  passesOnPodFact,
  recordSessionEvaluation,
} from "../evaluations/record.js";
import { sessionCriterionSchema } from "../../../schemas/session-criteria.js";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);

const USER = "user-facts";
const REPO = "Synap-core/backend";
const sha = (c: string) => c.repeat(40);

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

/** The devbox's and the CI's key: it may only post events. */
const PRODUCER = {
  scopes: [{ permissions: ["event.create"] }],
  clientId: null,
};
/** An agent's own key: it may write, so it may post a `ci.finished` too. */
const AGENT_KEY = {
  scopes: [{ permissions: ["event.create", "session.update"] }],
  clientId: null,
};
const AGENT = "agent-worker";

let clock = 0;
beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
  (globalThis as Record<string, unknown>).__synap_pg_boss__ = {
    send: async (name: string, data: unknown) => {
      h.sent.push({ name, data });
      return "job";
    },
  };
  registerObservationReactors();
}, 180_000);

beforeEach(async () => {
  h.sent.length = 0;
  clock = Date.now() - 60 * 60_000;
  await h.client!.exec(
    "delete from events; delete from session_evaluations; delete from focus_sessions; delete from observation_keys;"
  );
});

const PR_SLOT = (n: number) => ({
  key: `pr-backend-${n}`,
  kind: "pull_request",
  label: `backend#${n}`,
  status: "pending",
  ref: { url: `https://github.com/${REPO}/pull/${n}` },
});

const factCheck = (params: Record<string, unknown>, extra = {}) => ({
  key: "proof",
  statement: "The gate ran green",
  check: { kind: "capability", capability: "session.facts", params },
  ...extra,
});

async function seed(criteria: unknown[], outputs: unknown[] = []) {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, status, expected_outputs, agent_ids, metadata, criteria, created_at, updated_at, started_at)
     values ($1, $2, 'Ship it', 'active', $3::jsonb, $4, '{}'::jsonb, $5::jsonb, now(), now(), now())`,
    [id, USER, JSON.stringify(outputs), [AGENT], JSON.stringify(criteria)]
  );
  return id;
}

/** Record a fact through the door, then run the jobs it queued. */
async function post(
  type: string,
  data: Record<string, unknown>,
  opts: { grant?: unknown; agentUserId?: string; trust?: "system" } = {}
): Promise<number> {
  h.sent.length = 0;
  clock += 60_000;
  await runWithGrant((opts.grant ?? PRODUCER) as never, () =>
    recordObservation({
      type,
      subjectRef: `${REPO}@${String(data.sha ?? data.number)}`,
      subjectType: "observation",
      data: { repo: REPO, ...data },
      userId: USER,
      occurredAt: new Date(clock),
      ...(opts.agentUserId ? { agentUserId: opts.agentUserId } : {}),
      ...(opts.trust ? { trust: opts.trust } : {}),
    })
  );
  const jobs = h.sent.filter((s) => s.name === "dev-loop-observation");
  for (const j of jobs) await runDevLoopObservation(j.data);
  return jobs.length;
}

const job = (
  sessionId: string,
  name: string,
  status: "success" | "failure",
  commit: string,
  gate: string = status === "success" ? "green" : "red"
) => ({
  sessionId,
  workflow: `devbox ${name}`,
  status,
  sha: commit,
  gates: [{ id: "be-file", status: gate }],
});

const ci = (
  pr: number,
  commit: string,
  verdict: string,
  workflow = "CI"
): Record<string, unknown> => ({
  pr,
  sha: commit,
  workflow,
  status: verdict === "red" ? "failure" : "success",
  requiredChecks: { verdict },
});

const grades = (id: string) =>
  q<{ verdict: string; evaluator_kind: string }>(
    `select verdict, evaluator_kind from session_evaluations where session_id = $1 order by attempt`,
    [id]
  ).then((r) => r.map((x) => x.verdict));

const cards = (id: string) =>
  q<{ expected_outputs: Array<Record<string, unknown>> }>(
    `select expected_outputs from focus_sessions where id = $1`,
    [id]
  ).then((r) => r[0]!.expected_outputs.filter((o) => o.kind === "criterion"));

const evaluate = (id: string, evidence?: Record<string, { passed: boolean }>) =>
  evaluateSession({
    sessionId: id,
    userId: USER,
    agentUserId: AGENT,
    escalate: true,
    ...(evidence ? { evidence } : {}),
  });

/** Two red gates graded at `evaluate_session`: the tries are spent, a card is filed. */
async function spentOnRed(criteria = [factCheck({ fact: "gate" })]) {
  const id = await seed(criteria);
  await post("ci.finished", job(id, "lane", "failure", sha("a")));
  await evaluate(id);
  await evaluate(id);
  expect(await grades(id)).toEqual(["fail", "fail"]);
  const [card] = await cards(id);
  expect(card).toMatchObject({ owner: "human", criterionKey: "proof" });
  expect(card!.retiredAt).toBeUndefined();
  return id;
}

describe("a pod-recorded fact after the two tries", () => {
  it("a green gate passes by itself and closes the card", async () => {
    const id = await spentOnRed();
    expect(
      await post("ci.finished", job(id, "lane", "success", sha("b")))
    ).toBe(1);
    expect(await grades(id)).toEqual(["fail", "fail", "pass"]);
    const [card] = await cards(id);
    expect(card).toMatchObject({ retiredReason: "resolved" });
    expect(card!.retiredAt).toBeTruthy();
    // Closed by the pod: never stamped as the person's own word.
    expect(card!.attestedBy).toBeUndefined();
    expect(card!.status).not.toBe("done");
  });

  it("a red run never closes the card, and an event never spends a try", async () => {
    const id = await spentOnRed();
    await post("ci.finished", job(id, "lane", "failure", sha("b")));
    expect(await grades(id)).toEqual(["fail", "fail"]);
    expect((await cards(id))[0]!.retiredAt).toBeUndefined();

    const fresh = await seed([factCheck({ fact: "gate" })]);
    for (const c of ["c", "d", "e"])
      await post("ci.finished", job(fresh, "other", "failure", sha(c)));
    expect(await grades(fresh)).toEqual([]);
  });

  it("one red job on the commit holds it, whatever else is green there", async () => {
    const id = await seed([factCheck({ fact: "gate" })]);
    await post("ci.finished", job(id, "lane-a", "failure", sha("a")));
    await post("ci.finished", job(id, "lane-b", "success", sha("a")));
    expect(await grades(id)).toEqual([]);
  });

  it("no report is not a failure: nothing is recorded, no try is spent", async () => {
    const id = await seed([factCheck({ fact: "gate" })]);
    for (let i = 0; i < 3; i++) {
      const out = await evaluate(id);
      expect(out).toMatchObject({
        results: [{ key: "proof", status: "skipped" }],
      });
    }
    expect(await grades(id)).toEqual([]);
    expect(await cards(id)).toEqual([]);
  });
});

describe("what an agent types never passes the bound", () => {
  it("a green run posted with an agent's own key is recorded but grades nothing", async () => {
    const id = await spentOnRed();
    const forged = {
      ...job(id, "lane", "success", sha("b")),
      producerKey: true,
      trust: "system",
    };
    expect(
      await post("ci.finished", forged, {
        grant: AGENT_KEY,
        agentUserId: AGENT,
      })
    ).toBe(0);
    // The door kept the fact, and dropped what the payload claimed of itself.
    const [row] = await q<{ data: Record<string, unknown> }>(
      `select data from events where data->>'sha' = $1`,
      [sha("b")]
    );
    expect(row!.data).toMatchObject({ trust: "keyed", status: "success" });
    expect(row!.data).not.toHaveProperty("producerKey");
    await evaluate(id);
    expect(await grades(id)).toEqual(["fail", "fail"]);
    expect((await cards(id))[0]!.retiredAt).toBeUndefined();
  });

  it("posted evidence after the bound is still refused, even with the internal mark", async () => {
    const id = await seed([
      {
        key: "proof",
        statement: "The gate ran green",
        check: { kind: "evidence", evidenceKey: "gate" },
      },
    ]);
    await evaluate(id, { gate: { passed: false } });
    await evaluate(id, { gate: { passed: false } });
    expect(await cards(id)).toHaveLength(1);
    await evaluate(id, { gate: { passed: true } });
    for (const evaluatorKind of ["evidence", "capability"] as const) {
      expect(
        await recordSessionEvaluation({
          sessionId: id,
          userId: USER,
          agentUserId: AGENT,
          criterionKey: "proof",
          verdict: "pass",
          evaluatorKind,
          podRecorded: true,
        })
      ).toMatchObject({ status: "attempts_exhausted" });
    }
    expect(await grades(id)).toEqual(["fail", "fail"]);
    expect((await cards(id))[0]!.retiredAt).toBeUndefined();
  });

  it("a spent criterion re-declared as an easier fact stays spent", async () => {
    const id = await seed([
      {
        key: "proof",
        statement: "Someone else reviewed it",
        check: { kind: "judge" },
      },
    ]);
    for (let i = 0; i < 2; i++)
      await recordSessionEvaluation({
        sessionId: id,
        userId: USER,
        agentUserId: AGENT,
        criterionKey: "proof",
        verdict: "fail",
        evaluatorKind: "judge",
        evaluatorId: "judge-model",
      });
    await q(`update focus_sessions set criteria = $2::jsonb where id = $1`, [
      id,
      JSON.stringify([
        factCheck({ fact: "gate" }, { statement: "Someone else reviewed it" }),
      ]),
    ]);
    await post("ci.finished", job(id, "lane", "success", sha("b")));
    expect(await grades(id)).toEqual(["fail", "fail"]);
  });

  it("child sessions are the agent's own act: they never pass the bound", () => {
    const of = (fact: string) =>
      ({
        key: "k",
        statement: "s",
        check: {
          kind: "capability",
          capability: "session.facts",
          params: { fact },
        },
      }) as never;
    expect(passesOnPodFact(of("links"), [])).toBe(false);
    expect(passesOnPodFact(of("gate"), [])).toBe(true);
  });
});

describe("the other facts", () => {
  it("negative control: red beside its green job passes; same commit or no red gate does not", async () => {
    const check = [factCheck({ fact: "negative_control" })];
    const id = await seed(check);
    await post("ci.finished", job(id, "lane", "success", sha("a")));
    await post("ci.finished", job(id, "lane-neg", "failure", sha("a")));
    expect(await grades(id)).toEqual([]);
    await post(
      "ci.finished",
      job(id, "lane-neg", "failure", sha("b"), "red-uncounted")
    );
    expect(await grades(id)).toEqual([]);
    await post("ci.finished", job(id, "lane-neg", "failure", sha("c")));
    expect(await grades(id)).toEqual(["pass"]);

    const green = await seed(check);
    await post("ci.finished", job(green, "lane", "success", sha("d")));
    await post("ci.finished", job(green, "lane-neg", "success", sha("e")));
    expect(await grades(green)).toEqual([]);
    await evaluate(green);
    expect(await grades(green)).toEqual(["fail"]);
  });

  it("checks count on the newest commit only", async () => {
    const id = await seed([factCheck({ fact: "checks" })], [PR_SLOT(7)]);
    await post("ci.finished", ci(7, sha("a"), "pending"));
    await post("ci.finished", ci(7, sha("a"), "green", "Depends-On"));
    expect(await grades(id)).toEqual([]);
    // Green on `a`, but a run on `b` has begun: nothing says `b` is green.
    await post("ci.started", { pr: 7, sha: sha("b"), workflow: "CI" });
    await post("ci.finished", ci(7, sha("b"), "red"));
    expect(await grades(id)).toEqual([]);
    await post("ci.finished", ci(7, sha("c"), "green"));
    expect(await grades(id)).toEqual(["pass"]);
  });

  it("a gate on an older commit than the pull request's newest does not count", async () => {
    const id = await seed(
      [factCheck({ fact: "gate", job: "lane" })],
      [PR_SLOT(8)]
    );
    await post("ci.finished", ci(8, sha("b"), "pending"));
    await post("ci.finished", job(id, "lane", "success", sha("a")));
    expect(await grades(id)).toEqual([]);
    await post("ci.finished", {
      ...job(id, "lane", "success", sha("b")),
    });
    expect(await grades(id)).toEqual(["pass"]);
  });

  it("a stacked merge into another branch does not count; a merge into main does, and a deploy makes it live", async () => {
    const id = await seed(
      [
        factCheck({ fact: "merged" }),
        factCheck({ fact: "live" }, { key: "live" }),
      ],
      [PR_SLOT(9)]
    );
    const merge = (intoDefault: boolean, base: string) => ({
      number: 9,
      url: `https://github.com/${REPO}/pull/9`,
      sha: sha("a"),
      base,
      intoDefault,
    });
    await post("dev.pr_merged", merge(false, "feat/parent"));
    expect(await grades(id)).toEqual([]);
    await post("dev.pr_merged", merge(true, "main"));
    expect(await grades(id)).toEqual(["pass"]);
    await post(
      "dev.deployed",
      { target: "pod", sha: sha("a") },
      { trust: "system" }
    );
    const passed = await q<{ criterion_key: string }>(
      `select criterion_key from session_evaluations where session_id = $1 and verdict = 'pass' order by criterion_key`,
      [id]
    );
    expect(passed.map((r) => r.criterion_key)).toEqual(["live", "proof"]);
  });

  it("links: a child session counts, one that was called off does not", async () => {
    const id = await seed([factCheck({ fact: "links" })]);
    const child = await seed([]);
    await q(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata, state, created_at)
       values ($1, 'session', $2, 'session', $3, 'spawned_from', '{}'::jsonb, 'active', now())`,
      [randomUUID(), child, id]
    );
    await q(`update focus_sessions set status = 'cancelled' where id = $1`, [
      child,
    ]);
    await evaluate(id);
    expect(await grades(id)).toEqual([]);
    await q(`update focus_sessions set status = 'active' where id = $1`, [
      child,
    ]);
    await evaluate(id);
    expect(await grades(id)).toEqual(["pass"]);
  });

  it("the write door refuses a misspelled fact", () => {
    const parse = (params: Record<string, unknown>) =>
      sessionCriterionSchema.safeParse(factCheck(params)).success;
    expect(parse({ fact: "gate", job: "lane" })).toBe(true);
    expect(parse({ fact: "gates" })).toBe(false);
    expect(parse({})).toBe(false);
    expect(parse({ fact: "merged", job: "lane" })).toBe(false);
  });
});
