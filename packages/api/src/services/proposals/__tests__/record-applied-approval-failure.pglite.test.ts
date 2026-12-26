/**
 * `recordAppliedApprovalFailure`: a request the person ALREADY approved that a
 * worker failed to apply (the materializer refusing an unsent question,
 * through the jobs slot) is recorded like every failed apply, on a real
 * Postgres (PGlite, every schema table): the real status door
 * (`transitionProposal`), the real fault record (`server_faults`); the
 * hand-back and the owner's notice are recorders (their own tests own them).
 *
 * Rows rule out: an approved request left `approved` (the silent approval),
 * the agent's advice as the person's words (it goes to the agent-only
 * detail), the payload lost or replaced (merged in SQL), no hand-back, no
 * notice, and a request no longer approved moved or announced twice.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  client: undefined as
    | undefined
    | {
        exec: (q: string) => Promise<unknown>;
        query: <T = Record<string, unknown>>(
          q: string,
          p?: unknown[]
        ) => Promise<{ rows: T[] }>;
      },
  handBack: vi.fn(async (..._a: unknown[]) => ({ status: "handed_back" })),
  notify: vi.fn(async (..._a: unknown[]) => true),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../hand-back-failure.js", () => ({
  handBackFailedApproval: (...a: unknown[]) => h.handBack(...a),
}));
vi.mock("../unseen-approval-failure.js", () => ({
  notifyUnseenApprovalFailure: (...a: unknown[]) => h.notify(...a),
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import {
  UnfiledAskDefinitionError,
  unfiledAskAfterApprovalSentence,
  unfiledAskDefinitionMessage,
} from "@synap/database";
import { recordAppliedApprovalFailure } from "../record-applied-approval-failure.js";

const PERSON = "bbbbbbbb-2222-4222-8222-222222222222";
const AGENT = "aaaaaaaa-2222-4222-8222-222222222222";
const APPROVED = "cccccccc-2222-4222-8222-000000000001";
const PENDING = "cccccccc-2222-4222-8222-000000000002";

const SENTENCE = unfiledAskAfterApprovalSentence();
const ADVICE = unfiledAskDefinitionMessage("write", "body");

type Row = {
  status: string;
  rejection_reason: string | null;
  data: Record<string, unknown>;
};
const READ =
  "select status, rejection_reason, data from proposals where id = $1";
const FAULT = "select 1 from server_faults where error_id = $1";
const PAYLOAD = JSON.stringify({ profileSlug: "note", title: "Plan" });
const SEED = [
  [APPROVED, "approved"],
  [PENDING, "pending"],
] as const;

async function row(id: string): Promise<Row> {
  const res = await h.client!.query<Row>(READ, [id]);
  return res.rows[0]!;
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.query(
    `insert into users (id, email, user_type) values ($1,'owner@example.test','human')`,
    [PERSON]
  );
  await h.client!.query(
    `insert into users (id, email, user_type, created_by_user_id) values ($1,'agent@example.test','agent',$2)`,
    [AGENT, PERSON]
  );
  for (const [id, status] of SEED) {
    await h.client!.query(
      `insert into proposals (id, created_by, status, agent_user_id, reviewed_by, data)
       values ($1, $2, $3, $2, $4, $5::jsonb)`,
      [id, AGENT, status, PERSON, PAYLOAD]
    );
  }
});

beforeEach(() => {
  h.handBack.mockClear();
  h.notify.mockClear();
});

describe("recordAppliedApprovalFailure", () => {
  it("an approved request that failed to apply: approval_failed, the person's sentence, the payload kept with the failure merged in, handed back, the owner told", async () => {
    const moved = await recordAppliedApprovalFailure({
      proposalId: APPROVED,
      err: new UnfiledAskDefinitionError(ADVICE),
      sentence: SENTENCE,
      errorClass: "validation",
    });
    expect(moved).toBe(true);
    const r = await row(APPROVED);
    expect(r.status).toBe("approval_failed");
    expect(r.rejection_reason).toBe(SENTENCE);
    expect(r.rejection_reason).not.toMatch(/Reject it|synap_/);
    const { failure, ...payload } = r.data as { failure: Row["data"] };
    expect(payload).toEqual({ profileSlug: "note", title: "Plan" });
    expect(failure.errorClass).toBe("validation");
    // The agent's own advice is kept for the agent (`detail`, agent-only).
    expect(String(failure.detail)).toContain("synap_update_document");
    // The cause sits in the owner-only fault table, under the row's errorId.
    expect(typeof failure.errorId).toBe("string");
    const faults = await h.client!.query(FAULT, [failure.errorId]);
    expect(faults.rows).toHaveLength(1);
    expect(h.handBack).toHaveBeenCalledTimes(1);
    expect(h.handBack.mock.calls[0]![0]).toBe(APPROVED);
    expect(h.notify).toHaveBeenCalledTimes(1);
    expect(h.notify.mock.calls[0]).toEqual([APPROVED, { sentence: SENTENCE }]);
  });

  it("a request that is no longer approved is left as it is, with no hand-back and no notice", async () => {
    for (const id of [PENDING, APPROVED]) {
      // PENDING was never approved; APPROVED is approval_failed after the row above.
      const before = await row(id);
      const moved = await recordAppliedApprovalFailure({
        proposalId: id,
        err: new UnfiledAskDefinitionError(ADVICE),
        sentence: SENTENCE,
        errorClass: "validation",
      });
      expect(moved).toBe(false);
      expect(await row(id)).toEqual(before);
    }
    expect(h.handBack).not.toHaveBeenCalled();
    expect(h.notify).not.toHaveBeenCalled();
  });

  it("with no class given, reads it from what was thrown", async () => {
    await h.client!.query(
      `update proposals set status = 'approved' where id = $1`,
      [PENDING]
    );
    expect(
      await recordAppliedApprovalFailure({
        proposalId: PENDING,
        err: new Error("connection reset"),
        sentence: "Not made.",
      })
    ).toBe(true);
    const { failure } = (await row(PENDING)).data as { failure: Row["data"] };
    expect(typeof failure.errorClass).toBe("string");
  });
});
