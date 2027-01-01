/**
 * An import run whose every proposal was declined closes on the decision
 * (`closeDeclinedImportRun`, called by `close-declined-import-run-effect.ts`),
 * instead of reading "Review" until the ended-run sweep's idle window.
 *
 * Through the REAL `closeDeclinedImportRun` on PGlite, and the REAL rule's
 * match, plan and apply (the rule
 * `builtin:declined-import-run-closes`; the close door is captured: its own
 * suites). Each row
 * rules a candidate rule out:
 *   - "any rejection closes": a run with one rejected and one PENDING
 *     proposal, or one APPROVED, stays open;
 *   - "nothing pending is enough": a run whose only proposal was withdrawn
 *     (none rejected) stays open;
 *   - "the stage is not read": a run still at `structure`, a corpus job still
 *     `running`, a curate run still `building` stay open;
 *   - "any session": a capture intake with a rejected proposal stays open;
 *   - over-reach the other way: rejected + withdrawn closes, and a curate run
 *     whose phase is `done` closes.
 */
import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterAll,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    close: () => Promise<void>;
  },
  closes: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client) };
});
vi.mock("../complete-session.js", () => ({
  completeFocusSession: vi.fn(async (input: Record<string, unknown>) => {
    h.closes.push(input);
    return { session: { id: input.sessionId, status: input.terminalStatus } };
  }),
}));
vi.mock("../session-path-sections.js", () => ({ attachNextMove: vi.fn() }));

import {
  closeDeclinedImportRun,
  IMPORT_RUN_DECLINED_SUMMARY,
} from "../session-lifecycle-sweep.js";
import { closeDeclinedImportRunEffect } from "../../reactions/close-declined-import-run-effect.js";
import {
  BUILT_IN_REACTIONS,
  reactionMatches,
} from "@synap/jobs/utils/reactions.js";
import { DECLINED_IMPORT_RUN_REACTION_ID } from "@synap/jobs/utils/reactions/built-ins/imports.js";
import { pgliteRecordRuleDdl } from "../../../__tests__/pglite-ddl.js";

const RULE = BUILT_IN_REACTIONS.find(
  (r) => r.id === DECLINED_IMPORT_RUN_REACTION_ID
)!;

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const IMPORT = { intake: { door: "import" } };

async function run(opts: {
  metadata?: Record<string, unknown>;
  stage?: string | null;
  status?: string;
}): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, status, origin, current_stage, metadata, expected_outputs, channel_id, updated_at)
     values ($1, $2, $3, 'human', $4, $5::jsonb, '[]'::jsonb, $6, now())`,
    [
      id,
      randomUUID(),
      opts.status ?? "active",
      opts.stage === undefined ? "review" : opts.stage,
      JSON.stringify(opts.metadata ?? IMPORT),
      randomUUID(),
    ]
  );
  return id;
}

async function proposal(sessionId: string, status: string): Promise<void> {
  await q(
    // Filed for the run's person, as every filed request names its person.
    `insert into proposals (id, session_id, status, proposal_type, target_type, target_id, created_by, subject_user_id, created_at)
     select $1::uuid, $2::uuid, $3::text, 'import.graph', 'entity', null, s.user_id, s.user_id, now()
       from focus_sessions s where s.id = $2::uuid`,
    [randomUUID(), sessionId, status]
  );
}

beforeAll(async () => {
  await import("@synap/database");
  await h.client!.exec(`
    create table messages (
      id uuid primary key, channel_id uuid, author_type text, deleted_at timestamptz, metadata jsonb);
  `);
  // The requests, as the schema declares them, and what the rule on whose a
  // request is reads (people, pod admins, who left).
  const { pgliteTableDdl } = await import("../../../__tests__/pglite-ddl.js");
  const schema = await import("@synap/database/schema");
  // The runs as the schema declares them, and the rooms their seats are read
  // from (who else may open a run: `othersMayOpenSession`).
  for (const t of [
    schema.focusSessions,
    schema.channels,
    schema.channelMembers,
    schema.proposals,
    schema.users,
    schema.workspaces,
    schema.workspaceMembers,
    schema.podMembers,
  ])
    await h.client!.exec(pgliteTableDdl(t as never));
  await h.client!.exec(pgliteRecordRuleDdl());
});

beforeEach(async () => {
  await h.client!.exec("delete from proposals; delete from focus_sessions;");
  h.closes.length = 0;
});

afterAll(async () => {
  await h.client?.close();
});

describe("closeDeclinedImportRun", () => {
  it("closes an import run at review whose every proposal was declined, and nothing else", async () => {
    const rejected = await run({});
    await proposal(rejected, "rejected");

    const rejectedAndWithdrawn = await run({});
    await proposal(rejectedAndWithdrawn, "rejected");
    await proposal(rejectedAndWithdrawn, "withdrawn");

    const curateDone = await run({
      metadata: { importCuration: { version: 1, phase: "done", groups: [] } },
    });
    await proposal(curateDone, "rejected");

    const stillPending = await run({});
    await proposal(stillPending, "rejected");
    await proposal(stillPending, "pending");

    const oneApproved = await run({});
    await proposal(oneApproved, "rejected");
    await proposal(oneApproved, "approved");

    const onlyWithdrawn = await run({});
    await proposal(onlyWithdrawn, "withdrawn");

    const structuring = await run({ stage: "structure" });
    await proposal(structuring, "rejected");

    const jobRunning = await run({
      metadata: { ...IMPORT, run: { progress: { state: "running" } } },
    });
    await proposal(jobRunning, "rejected");

    const curateBuilding = await run({
      metadata: {
        importCuration: { version: 1, phase: "building", groups: [] },
      },
    });
    await proposal(curateBuilding, "rejected");

    const notImport = await run({ metadata: { intake: { door: "capture" } } });
    await proposal(notImport, "rejected");

    const alreadyClosed = await run({ status: "closed" });
    await proposal(alreadyClosed, "rejected");

    const verdict: Record<string, boolean> = {};
    const cases = {
      rejected,
      rejectedAndWithdrawn,
      curateDone,
      stillPending,
      oneApproved,
      onlyWithdrawn,
      structuring,
      jobRunning,
      curateBuilding,
      notImport,
      alreadyClosed,
    };
    for (const [name, id] of Object.entries(cases)) {
      verdict[name] = await closeDeclinedImportRun(id);
    }

    expect(verdict).toEqual({
      rejected: true,
      rejectedAndWithdrawn: true,
      curateDone: true,
      stillPending: false,
      oneApproved: false,
      onlyWithdrawn: false,
      structuring: false,
      jobRunning: false,
      curateBuilding: false,
      notImport: false,
      alreadyClosed: false,
    });
    expect(h.closes.map((c) => c.sessionId).sort()).toEqual(
      [rejected, rejectedAndWithdrawn, curateDone].sort()
    );
    for (const c of h.closes) {
      expect(c).toMatchObject({
        terminalStatus: "closed",
        summary: IMPORT_RUN_DECLINED_SUMMARY,
        actor: { kind: "system" },
      });
    }
  });
});

describe("the declined-import rule (was importRunDeclinedReactor)", () => {
  /** A proposal's move, as the reactions job reads it off the log. */
  const transition = (to: string, sessionId: string | null) =>
    ({
      transitionId: randomUUID(),
      subjectType: "proposal",
      subjectId: randomUUID(),
      userId: randomUUID(),
      sessionId,
      to,
      category: to === "approved" ? "done" : "lost",
    }) as unknown as Parameters<typeof closeDeclinedImportRunEffect.plan>[0];

  /** Does the rule act on this move: it matches, and it plans a write? */
  const acts = async (t: ReturnType<typeof transition>) =>
    reactionMatches(RULE, t) &&
    (await closeDeclinedImportRunEffect.plan(t, RULE)).length > 0;

  it("matches a proposal's move that declines it, in a session; never an approval or a session-less proposal", async () => {
    const s = randomUUID();
    expect(await acts(transition("rejected", s))).toBe(true);
    expect(await acts(transition("withdrawn", s))).toBe(true);
    expect(await acts(transition("expired", s))).toBe(true);
    expect(await acts(transition("approved", s))).toBe(false);
    expect(await acts(transition("rejected", null))).toBe(false);
    // Not a move (the review door's `proposal.rejected` event): a rule on
    // moves never hears it.
    expect(RULE.when.on).toBeUndefined();
  });

  it("closes the run its delivery names, through the real rule", async () => {
    const s = await run({});
    await proposal(s, "rejected");
    const t = transition("rejected", s);
    for (const w of await closeDeclinedImportRunEffect.plan(t, RULE)) {
      await closeDeclinedImportRunEffect.apply(w, {
        transition: t,
        reaction: RULE,
        cause: {
          transitionId: t.transitionId,
          chainId: t.transitionId,
          depth: 1,
        },
      });
    }
    expect(h.closes.map((c) => c.sessionId)).toEqual([s]);
  });
});
