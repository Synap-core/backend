/**
 * A SESSION AND THE GOAL'S CRITERION, round 2 (review of #2476): a pass meets
 * the goal by itself only against the check the goal asks NOW, a goal check
 * that did not pass is said at the close, and every door that names, moves or
 * adopts says what it did.
 *
 * Real, on PGlite (rows read back): `createFocusSession`,
 * `updateFocusSession`, the tRPC `focusSessions.update`, the Hub
 * `PATCH /focus-sessions/:id`, the `focus_session/update` approval executor,
 * `recordSessionEvaluation`, BOTH goal run reads (the list's and the loop's),
 * `runGoalLoop`, `completeFocusSession`.
 * Stubbed: governance (grants, or proposes on demand), room mint, realtime,
 * notifications, event delivery.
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
    propose: false,
    permCalls: [] as Array<Record<string, unknown>>,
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
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: await h.init(),
  getDb: async () => h.init(),
  EventRepository: class {
    async append() {}
  },
}));
vi.mock("../../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async (opts: Record<string, unknown>) => {
    h.permCalls.push(opts);
    return h.propose || opts.forcePropose
      ? { granted: false, proposalId: randomUUID(), proposalType: "update" }
      : { granted: true };
  },
}));
vi.mock("../../focus-sessions/ensure-session-channel.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  ensureSessionChannel: async () => null,
}));
vi.mock("../../../utils/domain-event-bridge.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  emitHubRealtimeEvent: () => undefined,
}));
vi.mock("../../../notifications/NotificationService.js", () => ({
  NotificationService: { create: async () => ({ id: randomUUID() }) },
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: async () => undefined,
  dispatchOwed: async () => 0,
  oweAndDispatch: async () => null,
}));

import { OpenAPIHono } from "@hono/zod-openapi";
import { deriveGoalCriteria } from "@synap-core/types/units";
import type { SessionCriterion } from "@synap/playbooks";
import {
  linksUniqueEdgeDdl,
  pgliteAllTablesDdl,
} from "../../../__tests__/pglite-ddl.js";
import {
  createFocusSession,
  type CreateFocusSessionParams,
} from "../../focus-sessions/create-session.js";
import { updateFocusSession } from "../../focus-sessions/update-session.js";
import { completeFocusSession } from "../../focus-sessions/complete-session.js";
import { recordSessionEvaluation } from "../../focus-sessions/evaluations/record.js";
import { focusSessionsRouter } from "../../../routers/focus-sessions.js";
import { tracksRouter } from "../../../routers/tracks.js";
import { registerTracksRoutes } from "../../../routers/hub-protocol/rest/tracks.js";
import { registerFocusSessionsRoutes } from "../../../routers/hub-protocol/rest/focus-sessions.js";
import type {
  HubHono,
  HubVariables,
} from "../../../routers/hub-protocol/rest/_shared.js";
import { registerFocusSessionExecutors } from "../../../routers/proposals/executors/focus-session.js";
import { proposalExecRegistry } from "../../../routers/proposals/execution-registry.js";
import {
  loadGoalRuns,
  loadGoalRunsForRead,
  loadTrackGoalFacts,
  readAskedCriteria,
} from "../goal-content.js";
import { runGoalLoop } from "../goal-loop.js";
import { acceptGoalCriterion, setTrackDirection } from "../tracks-service.js";
import { trackHandlers } from "../../../routers/mcp/handlers/track.js";

/** Owner of the goals (so their judge) and of every session here. */
const USER = "11111111-1111-4111-8111-111111111111";
const AGENT = "22222222-2222-4222-8222-222222222222";
const PROJECT = randomUUID();

const cov = (threshold: number) => ({
  key: "cov",
  statement: "Enough companies",
  check: {
    kind: "capability",
    capability: "measure.check",
    params: {
      op: "entities.list",
      params: { profileSlug: "company" },
      threshold,
    },
  },
});
const DOCS = {
  key: "docs",
  statement: "It is documented",
  check: { kind: "human" },
};

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function goal(
  criteria: unknown[] = [cov(90), DOCS],
  extra: { playbookId?: string; loop?: unknown; workKind?: string } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into project_tracks (id, project_id, user_id, name, definition_snapshot, method_version, status, criteria, playbook_id, loop, work_kind, params, stage_history, metadata, created_at, updated_at)
     values ($1, $2, $3, $4, '{}'::jsonb, '1', 'active', $5::jsonb, $6, $7::jsonb, $8, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, now(), now())`,
    [
      id,
      PROJECT,
      USER,
      `Goal ${id.slice(0, 6)}`,
      JSON.stringify(criteria),
      extra.playbookId ?? null,
      extra.loop ? JSON.stringify(extra.loop) : null,
      extra.workKind ?? null,
    ]
  );
  return id;
}
const askNow = (trackId: string, criteria: unknown[]) =>
  q(`update project_tracks set criteria = $2::jsonb where id = $1`, [
    trackId,
    JSON.stringify(criteria),
  ]);

async function playbook(criteria: unknown[]): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into playbooks (id, name, created_by, workspace_id, status, executor, goal_template, version, criteria, stages, params, expected_outputs, metadata, created_at, updated_at)
     values ($1, $2, $3, null, 'active', 'is-agent', 'Do it', 1, $4::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, now(), now())`,
    [id, `Playbook ${id.slice(0, 6)}`, USER, JSON.stringify(criteria)]
  );
  return id;
}

async function start(p: Partial<CreateFocusSessionParams>) {
  const res = await createFocusSession({
    userId: USER,
    goal: `Work ${randomUUID()}`,
    templateId: null,
    ...p,
  });
  if (res.status !== "created") throw new Error(`not created: ${res.status}`);
  return res;
}

const criteriaOf = async (id: string) =>
  (
    await q<{ criteria: SessionCriterion[] }>(
      `select criteria from focus_sessions where id = $1`,
      [id]
    )
  ).rows[0]!.criteria;
const criterionOf = async (id: string, key: string) =>
  (await criteriaOf(id)).find((c) => c.key === key);

/** The goal as its page reads it. */
const viewOf = async (trackId: string) =>
  (
    await loadTrackGoalFacts(
      (
        await q(
          `select id, user_id as "userId", criteria, work_kind as "workKind" from project_tracks where id = $1`,
          [trackId]
        )
      ).rows as never,
      USER
    )
  ).get(trackId)!;

const accept = (trackId: string) =>
  acceptGoalCriterion({
    trackId,
    criterionKey: "cov",
    decision: "accepted",
    actor: { userId: USER },
  });

/** Every grade and decision so far, moved a week back. */
const aWeekLater = async (trackId: string) => {
  await q(
    `update session_evaluations set created_at = created_at - interval '7 days' where session_id in (select id from focus_sessions where track_id = $1)`,
    [trackId]
  );
  const { rows } = await q<{ criteria: Array<Record<string, unknown>> }>(
    `select criteria from project_tracks where id = $1`,
    [trackId]
  );
  await askNow(
    trackId,
    rows[0]!.criteria.map((c) => {
      const a = c.acceptance as { at: string } | undefined;
      return a
        ? {
            ...c,
            acceptance: {
              ...a,
              at: new Date(Date.parse(a.at) - 7 * 86_400_000).toISOString(),
            },
          }
        : c;
    })
  );
};

/** The marks by BOTH reads (the list's bounded one, the loop's whole one). */
async function marks(trackId: string): Promise<Record<string, string>> {
  const { rows } = await q<{ id: string; criteria: unknown }>(
    `select id, criteria from project_tracks where id = $1`,
    [trackId]
  );
  const read = async (load: typeof loadGoalRuns | typeof loadGoalRunsForRead) =>
    Object.fromEntries(
      deriveGoalCriteria(
        readAskedCriteria(rows[0]!.criteria),
        (await load(rows as never)).runsOf.get(trackId) ?? [],
        { judgeId: USER }
      ).map((s) => [s.key, s.mark])
    );
  const listed = await read(loadGoalRunsForRead);
  expect(await read(loadGoalRuns)).toEqual(listed);
  return listed;
}

const grade = async (
  sessionId: string,
  verdict: "pass" | "fail",
  criterionKey = "cov"
) => {
  const r = await recordSessionEvaluation({
    sessionId,
    userId: USER,
    criterionKey,
    verdict,
    evaluatorKind: "capability",
    evaluatorId: "measure.check",
  });
  expect(r.status).toBe("recorded");
};

/** The one Hub PATCH an agent key sends. */
async function hubPatch(id: string, body: unknown) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("/*", async (c, next) => {
    c.set("userId", USER);
    c.set("agentUserId", AGENT);
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    await next();
  });
  registerFocusSessionsRoutes(app);
  const res = await app.request(`/focus-sessions/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return {
    status: res.status,
    body: (await res.json()) as {
      error?: string;
      warnings?: string[];
      goalCriteria?: string;
    },
  };
}

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(linksUniqueEdgeDdl());
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'a@x.test', 'Antoine', 'human'), ($2, 'b@x.test', 'Agent', 'agent')`,
    [USER, AGENT]
  );
  // A person reads pod-wide rows through their seat (`podReaderWhere`).
  await q(
    `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, 'member')`,
    [USER]
  );
  await q(
    `insert into projects (id, user_id, workspace_id, name, status, created_at, updated_at)
     values ($1, $2, null, 'Website', 'active', now(), now())`,
    [PROJECT, USER]
  );
  registerFocusSessionExecutors();
}, 180_000);

beforeEach(() => {
  h.propose = false;
  h.permCalls = [];
});

describe("a pass meets the goal by itself only against the goal's own check", () => {
  it("the playbook's easier check under the same key: a claim, and the start says so", async () => {
    const trackId = await goal();
    const run = await start({
      trackId,
      templateId: await playbook([cov(50)]),
      goalCriterionKeys: ["cov"],
    });
    expect((await criterionOf(run.session.id, "cov"))!.check).toEqual(
      cov(50).check
    );
    expect(run.goalCriteria).toMatch(/^cov: checked here differently/);
    await grade(run.session.id, "pass");
    expect((await marks(trackId)).cov).toBe("claimed");
    // The judge is told what was checked instead.
    const view = await viewOf(trackId);
    expect(view.criteria.find((c) => c.key === "cov")!.claim).toMatchObject({
      sameCheck: false,
      checkedAs: "threshold 50",
      askedAs: "threshold 90",
    });
    // ...and may accept it all the same: met, by their word.
    expect((await accept(trackId)).status).toBe("updated");
    expect((await marks(trackId)).cov).toBe("met");

    // CONTROL: the same check as the goal's meets it.
    const other = await goal();
    const same = await start({
      trackId: other,
      templateId: await playbook([cov(90)]),
    });
    expect(same.goalCriteria).toBeUndefined();
    await grade(same.session.id, "pass");
    expect((await marks(other)).cov).toBe("met");
  });

  it("a session's OWN easier criterion under that key does not either", async () => {
    const trackId = await goal();
    const run = await start({
      trackId,
      criteria: [cov(50) as SessionCriterion],
    });
    expect(run.goalCriteria).toMatch(/^cov: checked here differently/);
    await grade(run.session.id, "pass");
    expect((await marks(trackId)).cov).toBe("claimed");
  });

  it("the goal's bar raised mid-run: the pass of the old one is a claim, before or after it", async () => {
    const trackId = await goal([cov(50)]);
    const { session } = await start({ trackId, goalCriterionKeys: ["cov"] });
    await grade(session.id, "pass");
    expect((await marks(trackId)).cov).toBe("met");
    await askNow(trackId, [cov(90)]);
    expect((await marks(trackId)).cov).toBe("claimed");

    // Naming it again brings the copy up to the goal's check; the pass it had
    // stays a pass of the old one.
    const res = await updateFocusSession({
      sessionId: session.id,
      userId: USER,
      goalCriterionKeys: ["cov"],
    });
    expect(res).toMatchObject({
      status: "updated",
      warnings: [expect.stringContaining("cov: now checked as the goal asks")],
    });
    expect((await criterionOf(session.id, "cov"))!.check).toEqual(
      cov(90).check
    );
    expect((await marks(trackId)).cov).toBe("claimed");
    await grade(session.id, "pass");
    expect((await marks(trackId)).cov).toBe("met");
  });

  it("a goal met by a grade older than the record stays met, whatever its words were changed to before", async () => {
    const trackId = await goal([cov(50)]);
    const { session } = await start({ trackId, goalCriterionKeys: ["cov"] });
    await grade(session.id, "pass");
    // As a pod is at the upgrade: the grade kept nothing, and the goal's words
    // had been changed since, when nothing recorded that either.
    await q(
      `update session_evaluations set criterion = null where session_id = $1`,
      [session.id]
    );
    await askNow(trackId, [{ ...cov(90), statement: "Enough big companies" }]);
    expect((await marks(trackId)).cov).toBe("met");

    // Changed from now on, the old grade is of the former criterion.
    await setTrackDirection({
      trackId,
      criteria: [cov(95), DOCS],
      actor: { userId: USER },
    });
    expect((await marks(trackId)).cov).toBe("claimed");
    // Nor does taking the key off and adding it back harder.
    const edit = (criteria: unknown[]) =>
      setTrackDirection({ trackId, criteria, actor: { userId: USER } });
    await edit([DOCS, { ...DOCS, key: "legal" }]);
    await edit([cov(99), DOCS]);
    expect((await marks(trackId)).cov).toBe("claimed");
    // The stamp is the pod's own: no view hands it to a client to send back.
    expect((await viewOf(trackId)).criteria[0]).not.toHaveProperty(
      "askedSince"
    );
  });
});

describe("a person's own check is answered in person", () => {
  const YES = { decision: "accepted" as const, note: "Her mail" };
  /** The page's door, as this caller. */
  const byPage = (id: string, ctx: object) =>
    tracksRouter
      .createCaller({ userId: USER, authenticated: true, ...ctx } as never)
      .acceptCriterion({ id, criterionKey: "docs", ...YES });
  /** The Hub's, with the person's key or an agent's. */
  const byHub = async (id: string, agentUserId?: string) => {
    const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
    app.use("/*", async (c, next) => {
      c.set("userId", USER);
      if (agentUserId) c.set("agentUserId", agentUserId);
      c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
      await next();
    });
    registerTracksRoutes(app);
    const res = await app.request(`/tracks/${id}/criteria/docs/acceptance`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(YES),
    });
    return { status: res.status, said: JSON.stringify(await res.json()) };
  };
  const docs = async (id: string) =>
    (await viewOf(id)).criteria.find((c) => c.key === "docs")!;

  it("a key of theirs is told where, by both doors, and changes nothing", async () => {
    const id = await goal();
    const where = /Nothing claims this criterion yet.+on the goal's page/;
    for (const ctx of [
      { session: {}, keyType: "user_pat" },
      { session: {}, isHubProtocol: true },
      {},
    ])
      await expect(byPage(id, ctx)).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: expect.stringMatching(where),
      });
    const hub = await byHub(id);
    expect(hub.status).toBe(400);
    expect(hub.said).toMatch(where);
    expect((await byHub(id, AGENT)).status).toBe(403);
    await expect(
      byPage(id, { session: {}, agentUserId: AGENT })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await docs(id)).toMatchObject({
      mark: "not_started",
      acceptance: null,
    });
  });

  it("the person signed in answers it on the page", async () => {
    const id = await goal();
    await byPage(id, { session: {} });
    expect(await docs(id)).toMatchObject({
      mark: "met",
      acceptance: { decision: "accepted", by: USER, note: "Her mail" },
    });
  });
});

describe("an operation is judged again every week", () => {
  it("another check counts once its judge accepts it, this week and the next", async () => {
    const trackId = await goal([cov(90)], { workKind: "operation" });
    const week = async () => {
      const v = await viewOf(trackId);
      return [v.periodReading!.mark, v.criteria[0]!.mark];
    };
    const run = async () => {
      const { session, goalCriteria } = await start({
        trackId,
        criteria: [cov(50) as SessionCriterion],
        forceCreate: true,
      });
      // What the start promises is what then happens.
      expect(goalCriteria).toMatch(/a claim the goal's judge decides/);
      await grade(session.id, "pass");
    };
    await run();
    expect(await week()).toEqual(["unmeasured", "claimed"]);
    expect((await accept(trackId)).status).toBe("updated");
    expect(await week()).toEqual(["met", "met"]);
    // Nothing waits: the same yes again changes nothing.
    expect((await accept(trackId)).status).toBe("unchanged");

    await aWeekLater(trackId);
    expect(await week()).toEqual(["unmeasured", "met"]);
    await run();
    expect(await week()).toEqual(["unmeasured", "claimed"]);
    // Not answered that week, it still waits the next one: the older yes was
    // not about it. The late yes is that week's, never the new one's.
    await aWeekLater(trackId);
    expect(await week()).toEqual(["unmeasured", "claimed"]);
    expect((await accept(trackId)).status).toBe("updated");
    expect(await week()).toEqual(["unmeasured", "met"]);
    // A new pass of the same check does not borrow it.
    await run();
    expect(await week()).toEqual(["unmeasured", "claimed"]);
    expect((await accept(trackId)).status).toBe("updated");
    expect(await week()).toEqual(["met", "met"]);
  });
});

describe("a session moved to another goal", () => {
  it("its copy counts for the goal it came from only, until it names the new one's", async () => {
    const from = await goal();
    const to = await goal([cov(90)]);
    const { session } = await start({
      trackId: from,
      goalCriterionKeys: ["cov"],
    });
    await grade(session.id, "pass");
    await updateFocusSession({
      sessionId: session.id,
      userId: USER,
      trackId: to,
    });
    expect((await marks(to)).cov).toBe("not_started");
    // ...nor for who works it.
    const facts = async () => (await viewOf(to)).criteria[0]!;
    expect((await facts()).servedBy).toEqual([]);

    await updateFocusSession({
      sessionId: session.id,
      userId: USER,
      goalCriterionKeys: ["cov"],
    });
    expect((await criterionOf(session.id, "cov"))!.fromGoal).toBe(to);
    expect((await facts()).servedBy).toHaveLength(1);
  });

  it("an agent that adopts one by trackId alone is told the goal's open criteria", async () => {
    const trackId = await goal();
    const { session } = await start({ projectId: PROJECT });
    const res = await updateFocusSession({
      sessionId: session.id,
      userId: USER,
      agentUserId: AGENT,
      trackId,
    });
    expect(res).toMatchObject({
      status: "proposed",
      goalCriteria: expect.stringMatching(
        /cov \(Enough companies\).*docs \(It is documented\).*once the filing is approved/
      ),
    });
    const hub = await hubPatch(session.id, { trackId });
    expect(hub.body.goalCriteria).toContain("cov (Enough companies)");
  });
});

describe("every update door names, refuses and says the same", () => {
  const doors: Record<
    string,
    (
      id: string,
      goalCriterionKeys: string[]
    ) => Promise<{ error?: string; warnings?: string[] }>
  > = {
    "tRPC focusSessions.update": async (id, goalCriterionKeys) => {
      try {
        const row = await focusSessionsRouter
          .createCaller({ userId: USER, authenticated: true } as never)
          .update({ id, goalCriterionKeys });
        // Beside the row, like `follow`: the door's inferred type is the row.
        return { warnings: (row as { warnings?: string[] }).warnings };
      } catch (err) {
        return { error: (err as Error).message };
      }
    },
    "Hub PATCH /focus-sessions/:id": async (id, goalCriterionKeys) =>
      (await hubPatch(id, { goalCriterionKeys })).body,
  };
  for (const [name, update] of Object.entries(doors)) {
    it(`${name}: adds the copy, refuses an unknown key, keeps and says a different check`, async () => {
      const trackId = await goal();
      const { session } = await start({
        trackId,
        criteria: [cov(50) as SessionCriterion],
      });
      expect((await update(session.id, ["speed"])).error).toContain(
        "Its criteria: cov, docs."
      );
      expect(await criteriaOf(session.id)).toHaveLength(1);

      const res = await update(session.id, ["cov", "docs"]);
      expect(res.error).toBeUndefined();
      expect(res.warnings).toEqual([
        expect.stringMatching(/^cov: checked here differently/),
      ]);
      expect(await criterionOf(session.id, "docs")).toMatchObject({
        required: false,
        fromGoal: trackId,
      });
      expect((await criterionOf(session.id, "cov"))!.check).toEqual(
        cov(50).check
      );
    });
  }

  it("an AGENT's update waits, and its approval writes the copy", async () => {
    const trackId = await goal();
    const { session } = await start({ trackId });
    h.propose = true;
    const res = await updateFocusSession({
      sessionId: session.id,
      userId: USER,
      agentUserId: AGENT,
      goalCriterionKeys: ["cov"],
    });
    expect(res.status).toBe("proposed");
    expect(await criteriaOf(session.id)).toEqual([]);
    const gate = h.permCalls.at(-1)!.data as Record<string, unknown>;

    h.propose = false;
    await proposalExecRegistry.resolveExact("focus_session/update")!.execute({
      proposal: {
        id: randomUUID(),
        targetId: session.id,
        workspaceId: null,
        projectId: null,
        subjectUserId: USER,
        agentUserId: AGENT,
        data: { data: gate },
        targetType: "focus_session",
        proposalType: "update",
      },
      payload: null,
      userId: USER,
      input: { proposalId: randomUUID() },
      deps: {
        reportProposalOutcome: () => undefined,
        emitProposalReviewed: () => undefined,
        emitSideEffects: () => undefined,
        notify: async () => undefined,
      },
    } as never);
    expect(await criteriaOf(session.id)).toEqual([
      { ...cov(90), required: false, about: "method", fromGoal: trackId },
    ]);
    await grade(session.id, "pass");
    expect((await marks(trackId)).cov).toBe("met");
  });

  it("the stage door, which cannot name one, says so and lists the open ones", async () => {
    const trackId = await goal();
    const res = await trackHandlers.synap_start_stage_session({
      toolName: "synap_start_stage_session",
      args: { trackId },
      userId: USER,
      agentUserId: AGENT,
      apiKeyScopes: ["mcp.read", "mcp.write"],
    } as never);
    const reply = JSON.parse((res.content[0] as { text: string }).text) as {
      status: string;
      goalCriteria?: string;
    };
    expect(reply.status).toBe("created");
    expect(reply.goalCriteria).toMatch(
      /^This tool cannot name a goal criterion at the start\. .*cov \(Enough companies\)/
    );
  });

  it("a retry with the same correlationId says which named keys it ignored", async () => {
    const trackId = await goal();
    const correlationId = randomUUID();
    const first = await start({ trackId, correlationId });
    const again = await start({
      trackId,
      correlationId,
      goalCriterionKeys: ["cov"],
    });
    expect(again.session.id).toBe(first.session.id);
    expect(again.goalCriteria).toMatch(/does not carry cov yet/);
    expect(await criteriaOf(first.session.id)).toEqual([]);
  });
});

describe("a goal check that did not pass is not closed in silence", () => {
  it("the close says it, failed or never checked, and the goal reads Not met", async () => {
    const trackId = await goal();
    const { session } = await start({
      trackId,
      goalCriterionKeys: ["cov", "docs"],
    });
    await grade(session.id, "fail");
    const closed = await completeFocusSession({
      sessionId: session.id,
      userId: USER,
    });
    // Optional here, so nothing "required" is said to be missing.
    expect(closed!.verdict!.requiredUnmet).toBe(0);
    expect(closed!.warnings).toEqual([
      `The goal's criteria this session was started for did not pass: "Enough companies" (failed); "It is documented" (not checked).`,
    ]);
    expect(await marks(trackId)).toEqual({ cov: "not_met", docs: "not_met" });
  });

  it("tRPC update that also closes keeps the criteria it sends, and says what did not pass", async () => {
    const trackId = await goal();
    const { session } = await start({ trackId });
    const row = (await focusSessionsRouter
      .createCaller({ userId: USER, authenticated: true } as never)
      .update({
        id: session.id,
        status: "closed",
        goalCriterionKeys: ["cov"],
      })) as { status: string; warnings?: string[] };
    expect(row.status).toBe("closed");
    expect(await criterionOf(session.id, "cov")).toMatchObject({
      fromGoal: trackId,
    });
    expect(row.warnings).toEqual([
      `The goal's criterion this session was started for did not pass: "Enough companies" (not checked).`,
    ]);
  });

  it("CONTROL: passed, the close says nothing", async () => {
    const trackId = await goal([cov(90)]);
    const { session } = await start({ trackId, goalCriterionKeys: ["cov"] });
    await grade(session.id, "pass");
    const closed = await completeFocusSession({
      sessionId: session.id,
      userId: USER,
    });
    expect(closed!.warnings).toEqual([]);
  });
});

describe("the goal's loop, with a playbook", () => {
  it("its copies stay required, so an agent cannot close past one, and failed twice stops it", async () => {
    const trackId = await goal([cov(90)], {
      playbookId: await playbook([DOCS]),
      loop: { on: true, perWeek: 5 },
    });
    h.propose = true;
    expect((await runGoalLoop(trackId)).status).toBe("proposed");
    h.propose = false;
    const sent = (
      h.permCalls.find((c) => c.action === "create")!.data as {
        criteria: SessionCriterion[];
      }
    ).criteria;
    expect(sent.find((c) => c.key === "cov")).toMatchObject({
      required: true,
      fromGoal: trackId,
    });

    for (let i = 0; i < 2; i++) {
      const { session } = await start({
        trackId,
        criteria: sent,
        forceCreate: true,
        agentIds: [],
      });
      await expect(
        completeFocusSession({
          sessionId: session.id,
          userId: USER,
          agentUserId: AGENT,
          terminalStatus: "closed",
        })
      ).rejects.toThrow();
      await grade(session.id, "fail");
      await q(`update focus_sessions set status = 'closed' where id = $1`, [
        session.id,
      ]);
    }
    expect(await runGoalLoop(trackId)).toMatchObject({
      status: "held",
      hold: "stopped",
      stoppedOn: [{ key: "cov" }],
    });
  });
});
