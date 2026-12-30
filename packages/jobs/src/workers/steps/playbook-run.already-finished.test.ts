/**
 * A `created` start leaves out a record that is already FINISHED (status
 * category `done` or `lost`), born so or moved so before the check: a paid
 * invoice added to the books files no "Bill a client". `enters_status` is a
 * different start and is not judged by it.
 *
 * SEAM: the real step (`executePlaybookRun`) with the record and the role row
 * read from a stubbed `db.query`, the runner and the propose door recorded, as
 * `playbook-run.only.test.ts`.
 *
 * NOT covered: the matcher firing the start, the compile that sets the worker
 * key, a person's manual run (it does not carry a `created` worker).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { databaseMock } from "@synap/database/testing";

const h = vi.hoisted(() => ({
  runs: [] as Array<Record<string, unknown>>,
  proposals: 0,
  subject: null as null | {
    id: string;
    workspaceId: string | null;
    properties: Record<string, unknown> | null;
    statusCategory: string | null;
  },
  facet: null as null | { statusCategory: string | null },
}));

vi.mock("../entity-query-scope.js", () => ({
  runEntityVisibilityWhere: () => undefined,
}));
vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, {
    playbookPinHolds: async () => true,
    db: {
      query: {
        entities: { findFirst: async () => h.subject },
        entityFacets: { findFirst: async () => h.facet },
      },
    },
    and: (...a: unknown[]) => a,
    eq: (...a: unknown[]) => a,
    isNull: (...a: unknown[]) => a,
    entities: { id: "id" },
    entityFacets: { id: "id" },
    events: {},
    countWorkerPendingApprovals: async () => 0,
    WORKER_HELD_OUTPUT_KEY: "__held",
  })
);
vi.mock("../capability-dispatch.js", () => ({
  getPlaybookRunner: () => async (input: Record<string, unknown>) => {
    h.runs.push(input);
    return {
      run: { id: "r-1", status: "running" },
      session: { id: "s-1", channelId: null },
    };
  },
  getSessionScheduler: () => null,
  getPlaybookReadinessGate: () => async () => ({ ready: true }),
}));
vi.mock("../../utils/automation-governance.js", () => ({
  guardProducerEffect: async () => ({ proceed: true }),
  PolicyBlockedError: class extends Error {},
  proposeRulePlaybookRun: async () => {
    h.proposals++;
    return { proposalId: "p-1", deduped: false };
  },
}));

const { executePlaybookRun } = await import("./playbook-run.js");

const FACET_ID = "11111111-1111-4111-8111-111111111111";

const CREATED_WORKER = {
  key: "created",
  size: "per_thing" as const,
  profileSlug: "invoice",
};
const ENTERS_WORKER = {
  key: "enters_status:Paid",
  size: "per_thing" as const,
  profileSlug: "invoice",
  status: "Paid",
};

const step = (
  worker: Record<string, unknown>,
  payload: unknown,
  mode: "propose" | "run" = "propose"
) =>
  executePlaybookRun(
    {
      playbookId: "pb-bill",
      playbookName: "Bill a client",
      mode,
      worker,
    } as never,
    {
      trigger: { payload, subject: "invoice-1" },
      steps: {},
    } as never,
    "ws-1",
    "owner-1",
    { automationId: "auto-1", automationRunId: "run-1" } as never
  );

const CREATE_EVENT = { eventType: "entity.create.completed", data: {} };
const ATTACH_EVENT = {
  eventType: "entity_facet.attach.completed",
  data: { facetId: FACET_ID },
};

const invoice = (statusCategory: string | null) => ({
  id: "invoice-1",
  workspaceId: "ws-1",
  properties: {},
  statusCategory,
});

beforeEach(() => {
  h.runs.length = 0;
  h.proposals = 0;
  h.subject = null;
  h.facet = null;
});

describe("a created start leaves out a record already finished", () => {
  it.each(["open", "active", "paused"])(
    "%s: files its one proposal",
    async (category) => {
      h.subject = invoice(category);
      const out = await step(CREATED_WORKER, CREATE_EVENT);
      expect(out).toMatchObject({ status: "proposed", proposalId: "p-1" });
      expect(h.proposals).toBe(1);
    }
  );

  it.each(["done", "lost"])(
    "%s: files nothing and starts nothing, skipped by name",
    async (category) => {
      h.subject = invoice(category);
      const out = await step(CREATED_WORKER, CREATE_EVENT);
      expect(out).toEqual({ status: "skipped", reason: "already_finished" });
      expect(h.proposals).toBe(0);
      expect(h.runs).toHaveLength(0);
    }
  );

  it("a run-mode created start starts nothing for a finished record", async () => {
    h.subject = invoice("done");
    await step(CREATED_WORKER, CREATE_EVENT, "run");
    expect(h.runs).toHaveLength(0);
    h.subject = invoice("open");
    await step(CREATED_WORKER, CREATE_EVENT, "run");
    expect(h.runs).toHaveLength(1);
  });

  it("a record with no lifecycle, or an unknown category, starts as before", async () => {
    h.subject = invoice(null);
    expect(await step(CREATED_WORKER, CREATE_EVENT)).toMatchObject({
      status: "proposed",
    });
    h.subject = invoice("archived");
    expect(await step(CREATED_WORKER, CREATE_EVENT)).toMatchObject({
      status: "proposed",
    });
    expect(h.proposals).toBe(2);
  });

  it("a created start with params keeps the rule (key `created#<digest>`)", async () => {
    h.subject = invoice("done");
    const out = await step(
      { ...CREATED_WORKER, key: "created#0a1b2c3d" },
      CREATE_EVENT
    );
    expect(out).toMatchObject({
      status: "skipped",
      reason: "already_finished",
    });
  });

  it("a run that is not a creation (no event) is not judged", async () => {
    h.subject = invoice("done");
    const out = await step(CREATED_WORKER, {});
    expect(out).toMatchObject({ status: "proposed" });
  });
});

describe("a role attached finished reads the role row", () => {
  it("a role attached done files nothing, even on an open record", async () => {
    h.subject = invoice("open");
    h.facet = { statusCategory: "done" };
    const out = await step(CREATED_WORKER, ATTACH_EVENT);
    expect(out).toEqual({ status: "skipped", reason: "already_finished" });
    expect(h.proposals).toBe(0);
  });

  it("a role attached open files its proposal, even on a finished record", async () => {
    h.subject = invoice("done");
    h.facet = { statusCategory: "open" };
    const out = await step(CREATED_WORKER, ATTACH_EVENT);
    expect(out).toMatchObject({ status: "proposed" });
  });

  it("a role with no lifecycle starts as before", async () => {
    h.subject = invoice("done");
    h.facet = { statusCategory: null };
    expect(await step(CREATED_WORKER, ATTACH_EVENT)).toMatchObject({
      status: "proposed",
    });
  });
});

describe("entering a status is a different start", () => {
  it("enters_status on a done record still files its proposal", async () => {
    h.subject = invoice("done");
    const out = await step(ENTERS_WORKER, {
      eventType: "entity.update.completed",
      data: {},
    });
    expect(out).toMatchObject({ status: "proposed", proposalId: "p-1" });
  });

  it("enters_status is not judged even on a creation event", async () => {
    h.subject = invoice("lost");
    const out = await step(ENTERS_WORKER, CREATE_EVENT);
    expect(out).toMatchObject({ status: "proposed" });
  });
});
