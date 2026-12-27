/**
 * A START NAMES THE GOAL CRITERION IT WORKS ON (`goalCriterionKeys`), so a pass
 * on the session moves the goal.
 *
 * Real, on PGlite: `createFocusSession`, `updateFocusSession`, the goal filing
 * and its visibility rule, THE evaluation door (`recordSessionEvaluation`),
 * the goal's runs read and derivation, the close check
 * (`loadOpenRequiredWork`). Rows are read back.
 * Stubbed: governance (grants, or proposes on demand), the lineage edge, room
 * mint, realtime emit, notifications.
 *
 * The checks that must match, the update doors, a move and the close:
 * `tracks/__tests__/goal-criterion-doors.pglite.test.ts`.
 * NOT covered here: the run door (`run-playbook.agent-draft.pglite.test.ts`),
 * and the playbook scorecard (`playbook-scorecard.pglite.test.ts`,
 * @synap/jobs).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  propose: false,
  permCalls: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return {
    ...actual,
    db,
    getDb: async () => db,
    recordSessionSpawn: async () => ({
      linked: true,
      suspendedIntentRecorded: false,
    }),
  };
});
vi.mock("../../../utils/permission-check.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    checkPermissionOrPropose: async (opts: Record<string, unknown>) => {
      h.permCalls.push(opts);
      return h.propose
        ? { proposalId: randomUUID(), proposalType: "create" }
        : { granted: true };
    },
  };
});
vi.mock("../ensure-session-channel.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, ensureSessionChannel: async () => null };
});
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, emitHubRealtimeEvent: () => undefined };
});
vi.mock("../../../notifications/NotificationService.js", () => ({
  NotificationService: { create: async () => ({ id: randomUUID() }) },
}));

import {
  linksUniqueEdgeDdl,
  pgliteAllTablesDdl,
} from "../../../__tests__/pglite-ddl.js";
import { deriveGoalCriteria } from "@synap-core/types/units";
import type { SessionCriterion } from "@synap/playbooks";
import {
  createFocusSession,
  type CreateFocusSessionParams,
} from "../create-session.js";
import { updateFocusSession } from "../update-session.js";
import { loadOpenRequiredWork } from "../close-not-done.js";
import { recordSessionEvaluation } from "../evaluations/record.js";
import {
  loadGoalRunsForRead,
  readGoalCriteria,
} from "../../tracks/goal-content.js";

/** Owner of the goal, so its judge, and of every session here. */
const USER = "11111111-1111-4111-8111-111111111111";
const AGENT = "22222222-2222-4222-8222-222222222222";
const PROJECT = randomUUID();

const PAGES = {
  key: "pages",
  statement: "All 12 pages migrated",
  check: { kind: "human" },
};
const LINKS = {
  key: "links",
  statement: "No broken links",
  check: { kind: "evidence", evidenceKey: "links" },
  checkKind: "measured",
};
const OWN: SessionCriterion = {
  key: "tests-pass",
  statement: "The tests pass",
  check: { kind: "evidence", evidenceKey: "tests" },
};

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function goal(criteria: unknown[] = [PAGES, LINKS]): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into project_tracks (id, project_id, user_id, name, definition_snapshot, method_version, status, criteria, created_at, updated_at)
     values ($1, $2, $3, 'Migrate the site', '{}'::jsonb, '1', 'active', $4::jsonb, now(), now())`,
    [id, PROJECT, USER, JSON.stringify(criteria)]
  );
  return id;
}

const start = (p: Partial<CreateFocusSessionParams>) =>
  createFocusSession({
    userId: USER,
    goal: `Work ${randomUUID()}`,
    templateId: null,
    ...p,
  });

async function started(p: Partial<CreateFocusSessionParams>) {
  const res = await start(p);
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

/** The goal's marks, through the read every goal page uses. */
async function marks(trackId: string): Promise<Record<string, string>> {
  const { rows } = await q<{ id: string; criteria: unknown }>(
    `select id, criteria from project_tracks where id = $1`,
    [trackId]
  );
  const { runsOf } = await loadGoalRunsForRead(rows as never);
  return Object.fromEntries(
    deriveGoalCriteria(
      readGoalCriteria(rows[0]!.criteria),
      runsOf.get(trackId) ?? [],
      { judgeId: USER }
    ).map((s) => [s.key, s.mark])
  );
}

const pass = (sessionId: string, criterionKey: string) =>
  recordSessionEvaluation({
    sessionId,
    userId: USER,
    criterionKey,
    verdict: "pass",
    evaluatorKind: "human",
  });

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(linksUniqueEdgeDdl());
  // A person of the pod: who a pod-wide playbook is readable to.
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'a@x.test', 'Antoine', 'human')`,
    [USER]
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
}, 120_000);

beforeEach(() => {
  h.propose = false;
  h.permCalls = [];
});

describe("a session that names a goal criterion moves the goal", () => {
  it("copies it by the same key, wording and check, then a pass makes the goal's met", async () => {
    const trackId = await goal();
    const { session } = await started({
      trackId,
      criteria: [OWN],
      goalCriterionKeys: ["pages"],
    });
    expect(await criteriaOf(session.id)).toEqual([
      OWN,
      { ...PAGES, required: false, about: "method", fromGoal: trackId },
    ]);
    expect(await marks(trackId)).toEqual({
      pages: "under_way",
      links: "not_started",
    });

    expect((await pass(session.id, "pages")).status).toBe("recorded");
    // Only the named one moved.
    expect(await marks(trackId)).toEqual({
      pages: "met",
      links: "not_started",
    });

    // One already met may still be named.
    const again = await started({ trackId, goalCriterionKeys: ["pages"] });
    expect((await criteriaOf(again.session.id)).map((c) => c.key)).toEqual([
      "pages",
    ]);
  });

  it("CONTROL: a session without the key does not, however it is graded", async () => {
    const trackId = await goal();
    const { session } = await started({ trackId, criteria: [OWN] });
    expect((await pass(session.id, "tests-pass")).status).toBe("recorded");
    expect((await pass(session.id, "pages")).status).toBe("unknown_criterion");
    expect(await marks(trackId)).toEqual({
      pages: "not_started",
      links: "not_started",
    });
  });

  it("a sub-session names criteria of the goal it inherits", async () => {
    const trackId = await goal();
    const { session: root } = await started({ trackId });
    const { session } = await started({
      parentSessionId: root.id,
      goalCriterionKeys: ["links"],
    });
    expect(session.trackId).toBe(trackId);
    expect((await criteriaOf(session.id)).map((c) => c.key)).toEqual(["links"]);
  });

  it("a live session names one later, or as it is adopted into the goal", async () => {
    const trackId = await goal();
    const { session } = await started({
      projectId: PROJECT,
      criteria: [OWN],
    });
    // In no goal yet: refused in words, nothing written.
    expect(
      await updateFocusSession({
        sessionId: session.id,
        userId: USER,
        goalCriterionKeys: ["pages"],
      })
    ).toMatchObject({
      status: "denied",
      reason: expect.stringContaining("trackId"),
    });

    const res = await updateFocusSession({
      sessionId: session.id,
      userId: USER,
      trackId,
      goalCriterionKeys: ["pages"],
    });
    expect(res.status).toBe("updated");
    // Added to what it had, never instead of it.
    expect((await criteriaOf(session.id)).map((c) => c.key)).toEqual([
      "tests-pass",
      "pages",
    ]);
    await pass(session.id, "pages");
    expect((await marks(trackId)).pages).toBe("met");
  });
});

describe("who may prove what does not change", () => {
  it("evidence posted by an agent on the run is a claim, by anyone else it is met", async () => {
    const markAfter = async (evaluatorId: string) => {
      const trackId = await goal();
      const { session } = await started({
        trackId,
        agentIds: [AGENT],
        goalCriterionKeys: ["links"],
      });
      const r = await recordSessionEvaluation({
        sessionId: session.id,
        userId: USER,
        criterionKey: "links",
        verdict: "pass",
        evaluatorKind: "evidence",
        evaluatorId,
      });
      expect(r.status).toBe("recorded");
      return (await marks(trackId)).links;
    };
    expect(await markAfter(AGENT)).toBe("claimed");
    // The person who owns the run is one of its authors too.
    expect(await markAfter(USER)).toBe("claimed");
    expect(await markAfter("ci-robot")).toBe("met");
  });
});

describe("a copied criterion never holds the run", () => {
  it("a playbook's own criterion under the same key stays as the playbook has it", async () => {
    const trackId = await goal();
    const templateId = randomUUID();
    const strict = { ...PAGES, statement: "Every page checked by a person" };
    await q(
      `insert into playbooks (id, name, created_by, workspace_id, status, executor, goal_template, version, criteria, stages, params, expected_outputs, metadata, created_at, updated_at)
       values ($1, 'Migrate a page', $2, null, 'active', 'is-agent', 'Migrate', 1, $3::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, now(), now())`,
      [templateId, USER, JSON.stringify([strict])]
    );
    const { session } = await started({
      trackId,
      templateId,
      goalCriterionKeys: ["pages", "links"],
    });
    const stored = await criteriaOf(session.id);
    // Still required, still the playbook's words; the other key is the goal's.
    expect(stored.find((c) => c.key === "pages")).toEqual(strict);
    expect(stored.find((c) => c.key === "links")).toMatchObject({
      required: false,
      fromGoal: trackId,
    });
  });

  it("open or failed, it does not refuse the close; the session's own still does", async () => {
    const trackId = await goal();
    const { session } = await started({
      trackId,
      criteria: [OWN],
      goalCriterionKeys: ["links"],
    });
    await recordSessionEvaluation({
      sessionId: session.id,
      userId: USER,
      criterionKey: "links",
      verdict: "fail",
      evaluatorKind: "evidence",
      evaluatorId: "ci-robot",
    });
    const work = await loadOpenRequiredWork({ ...session, channelId: null });
    expect(work.criteria.map((c) => c.key)).toEqual(["tests-pass"]);
  });
});

describe("what a start is refused, and told", () => {
  it("an unknown key is refused with the goal's own, before anything is filed", async () => {
    const trackId = await goal();
    await expect(
      start({ trackId, goalCriterionKeys: ["pages", "speed"] })
    ).rejects.toThrow(/speed\. Its criteria: pages, links\./);
    expect(h.permCalls).toEqual([]);
  });

  it("a key without a goal, and a key the session also declares, are refused", async () => {
    const trackId = await goal();
    await expect(
      start({ projectId: PROJECT, goalCriterionKeys: ["pages"] })
    ).rejects.toThrow(/trackId/);
    await expect(
      start({
        trackId,
        criteria: [{ ...OWN, key: "pages" }],
        goalCriterionKeys: ["pages"],
      })
    ).rejects.toThrow(/Keep one/);
  });

  it("an agent still says what done means: a goal key alone is not enough", async () => {
    const trackId = await goal();
    await expect(
      start({
        trackId,
        agentUserId: AGENT,
        requireCriteria: true,
        goalCriterionKeys: ["pages"],
      })
    ).rejects.toMatchObject({ reasonCode: "NO_CRITERIA" });
  });

  it("an AI start that names none is told the OPEN ones by key; naming one, or all met, says nothing", async () => {
    const trackId = await goal();
    const silent = await started({
      trackId,
      offerStartContext: true,
      goalCriterionKeys: ["pages"],
    });
    expect(silent.goalCriteria).toBeUndefined();
    await pass(silent.session.id, "pages");

    const told = await started({ trackId, offerStartContext: true });
    expect(told.goalCriteria).toContain("links (No broken links)");
    expect(told.goalCriteria).toContain("goalCriterionKeys");
    expect(told.goalCriteria).not.toContain("pages");
    // Told, never guessed for it.
    expect(await criteriaOf(told.session.id)).toEqual([]);
  });

  it("a twin comes back untouched and says which named key it lacks", async () => {
    const trackId = await goal();
    const same = { trackId, goal: `Twin ${randomUUID()}` };
    const { session } = await started(same);
    const res = await start({ ...same, goalCriterionKeys: ["pages"] });
    expect(res).toMatchObject({
      status: "deduped",
      goalCriteria: expect.stringContaining("pages"),
    });
    expect(await criteriaOf(session.id)).toEqual([]);
  });

  it("PROPOSED: the copies ride the proposal, beside a full list of its own", async () => {
    h.propose = true;
    const trackId = await goal();
    const own = Array.from({ length: 12 }, (_, i) => ({
      ...OWN,
      key: `c${i}`,
    }));
    const res = await start({
      trackId,
      criteria: own,
      goalCriterionKeys: ["pages", "links"],
    });
    expect(res.status).toBe("proposed");
    const sent = (h.permCalls[0]!.data as { criteria: SessionCriterion[] })
      .criteria;
    expect(sent).toHaveLength(14);
    // A kept start is replayed with that list: accepted whole.
    h.propose = false;
    const { session } = await started({ trackId, criteria: sent });
    expect(
      (await criteriaOf(session.id)).filter((c) => c.fromGoal)
    ).toHaveLength(2);
  });
});
