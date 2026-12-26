/**
 * The withdraw door settles an import's run (finding 9ac8772b, live 18 Dec):
 * an edited re-run withdrew run 02d41d41's proposal as superseded, and the
 * run stayed `active` and "working" with nothing to review. And only an
 * import's own run (finding 4ae61a6e): an assistant that took back a request
 * it had filed in a playbook's run closed that whole run at its first step.
 *
 * Real: `withdrawOwnProposal` (the ONE withdraw door) → the proposal's
 * transition (PGlite) → `settleImportRunOfEndedProposal` with its real reads
 * → `markRunReplaced` writing `metadata.run.replacedBy`. Stubbed: the close
 * door (its own suites), events and audit.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  close: vi.fn(async (_p: { sessionId: string; summary?: string }) => null),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: {
      append: async () => ({ id: randomUUID() }),
      emitCompleted: async () => undefined,
    },
  };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: async () => {},
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => ({ id: randomUUID() })),
}));
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
// The ONE close door has its own suites: here it records what it was asked.
vi.mock("./focus-sessions/complete-session.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  completeFocusSession: h.close,
}));

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { withdrawOwnProposal } from "../routers/proposals.js";

const OWNER = randomUUID();
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(`insert into users (id, email) values ($1, 'owner@x.test')`, [OWNER]);
}, 120_000);

beforeEach(() => h.close.mockClear());

/** What `ensureIntakeSession` writes on the room it opens for an import. */
const IMPORT_ROOM = {
  intake: { door: "import", mintedAt: "2026-12-18T10:00:00.000Z" },
};

/** A session of the owner: by default a run an import opened for itself. */
async function run(metadata: object = IMPORT_ROOM): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, status, metadata) values ($1, $2, 'A run', 'active', $3::jsonb)`,
    [id, OWNER, JSON.stringify(metadata)]
  );
  return id;
}

/** A pending proposal of the owner, in `sessionId`. */
async function proposal(
  sessionId: string,
  proposalType = "import.graph"
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, data, status, created_by, subject_user_id, session_id, comments, revision_history, created_at, updated_at)
     values ($1, null, 'import', $2, $3, '{}'::jsonb, 'pending', $4, $5, $6, '[]'::jsonb, '[]'::jsonb, now(), now())`,
    // One parameter per column: PGlite refuses a $n deduced as two types
    // (uuid id, text target_id).
    [id, id, proposalType, OWNER, OWNER, sessionId]
  );
  return id;
}

const replacedByOf = async (sessionId: string) =>
  (
    await q<{ r: unknown }>(
      `select metadata -> 'run' -> 'replacedBy' as r from focus_sessions where id = $1`,
      [sessionId]
    )
  ).rows[0]?.r ?? null;

describe("the withdraw door settles an import's run", () => {
  it("a run superseded by a re-run records the new run and closes, naming it", async () => {
    const oldRun = await run();
    const newRun = await run();
    const oldP = await proposal(oldRun);
    const newP = await proposal(newRun);

    await withdrawOwnProposal({ userId: OWNER }, oldP, {
      reason: "superseded",
      supersededBy: newP,
    });

    expect(await replacedByOf(oldRun)).toEqual({
      sessionId: newRun,
      reason: "superseded",
    });
    expect(h.close).toHaveBeenCalledTimes(1);
    expect(h.close.mock.calls[0]![0]).toMatchObject({
      sessionId: oldRun,
      userId: OWNER,
      summary: expect.stringContaining(`new proposal in run ${newRun}`),
    });
    // The new run is untouched.
    expect(await replacedByOf(newRun)).toBeNull();
  });

  it("a run still holding an undecided proposal stays open; its last one taken back closes it", async () => {
    const r = await run();
    const a = await proposal(r);
    const b = await proposal(r);

    await withdrawOwnProposal({ userId: OWNER }, a, { reason: "author" });
    expect(h.close).not.toHaveBeenCalled();

    await withdrawOwnProposal({ userId: OWNER }, b, { reason: "author" });
    expect(h.close).toHaveBeenCalledTimes(1);
    expect(h.close.mock.calls[0]![0]).toMatchObject({
      sessionId: r,
      summary: expect.stringContaining("Import withdrawn"),
    });
    expect(await replacedByOf(r)).toBeNull();
  });

  it("the room a capture opened for itself closes too", async () => {
    const r = await run({ intake: { door: "capture" } });
    await withdrawOwnProposal({ userId: OWNER }, await proposal(r), {
      reason: "author",
    });
    expect(h.close).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a playbook's run", { source: "playbook" }],
    [
      "a session that only remembers a question about a capture",
      { intake: { clarification: { round: 1 } } },
    ],
  ])(
    "%s goes on when a request filed in it is taken back",
    async (_what, metadata) => {
      const r = await run(metadata);
      await withdrawOwnProposal({ userId: OWNER }, await proposal(r), {
        reason: "author",
      });
      expect(h.close).not.toHaveBeenCalled();
    }
  );

  it("a playbook's run goes on when a request filed in it is replaced from another run", async () => {
    const working = await run({ source: "playbook" });
    const newP = await proposal(await run());
    await withdrawOwnProposal({ userId: OWNER }, await proposal(working), {
      reason: "superseded",
      supersededBy: newP,
    });
    expect(h.close).not.toHaveBeenCalled();
    expect(await replacedByOf(working)).toBeNull();
  });

  it("a withdrawn proposal that is not an import leaves its session alone", async () => {
    const r = await run();
    const p = await proposal(r, "capture.graph");
    await withdrawOwnProposal({ userId: OWNER }, p, { reason: "author" });
    expect(h.close).not.toHaveBeenCalled();
  });
});
