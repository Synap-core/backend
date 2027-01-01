/**
 * A `created` start leaves out a record the playbook has no work left on
 * (`workLeft`, `@synap/playbooks`, the rule the session binding asks): a
 * finished one (a paid invoice), or an open one past every status the stages
 * carry. `enters_status` is a different start and is not judged by it.
 *
 * SEAM: the real step (`executePlaybookRun`) and the real `workLeft`, with the
 * record, the role row, the playbook row and the kind's statuses stubbed, the
 * runner and the propose door recorded, as `playbook-run.only.test.ts`.
 *
 * NOT covered: the matcher firing the start, the compile that sets the worker
 * key, a person's manual run (it does not carry a `created` worker).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { databaseMock } from "@synap/database/testing";

const OPTIONS = [
  { key: "Draft", category: "open" },
  { key: "Sent", category: "active" },
  { key: "Late", category: "active" },
  { key: "Archived", category: "active" },
  { key: "Paid", category: "done" },
  { key: "Void", category: "lost" },
];
const STAGES = [
  { key: "send", name: "Send", subjectStatus: "Sent" },
  { key: "chase", name: "Chase", subjectStatus: "Late" },
];

const h = vi.hoisted(() => ({
  runs: [] as Array<Record<string, unknown>>,
  proposals: 0,
  reads: { playbook: 0, lifecycle: 0, facet: 0 },
  subject: null as null | {
    id: string;
    workspaceId: string | null;
    properties: Record<string, unknown> | null;
    status: string | null;
  },
  facet: null as null | { status: string | null },
  playbook: null as null | { subjectProfile: unknown; stages: unknown },
  lifecycle: null as null | { options: unknown[] },
}));

vi.mock("../entity-query-scope.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../entity-query-scope.js")>()),
  runEntityVisibilityWhere: () => undefined,
  runReadWhere: async () => undefined,
}));
// No run in flight on (playbook, subject): not this suite's subject.
vi.mock("../../utils/run-in-flight.js", () => ({
  findInFlightRunSession: async () => null,
}));
vi.mock("../../utils/subject-profile.js", () => ({
  readSubjectLifecycleDeclaration: async () => {
    h.reads.lifecycle++;
    return { known: true, lifecycle: h.lifecycle };
  },
}));
vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, {
    playbookPinHolds: async () => true,
    db: {
      query: {
        entities: { findFirst: async () => h.subject },
        entityFacets: {
          findFirst: async () => {
            h.reads.facet++;
            return h.facet;
          },
        },
        playbooks: {
          findFirst: async () => {
            h.reads.playbook++;
            return h.playbook;
          },
        },
      },
    },
    and: (...a: unknown[]) => a,
    eq: (...a: unknown[]) => a,
    isNull: (...a: unknown[]) => a,
    entities: { id: "id" },
    entityFacets: { id: "id" },
    playbooks: { id: "id" },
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
const PLAYBOOK_ID = "22222222-2222-4222-8222-222222222222";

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
      playbookId: PLAYBOOK_ID,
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

const invoice = (status: string | null) => ({
  id: "invoice-1",
  workspaceId: "ws-1",
  properties: {},
  status,
});

const playbookWith = (activators: unknown[] = []) => ({
  subjectProfile: { profileSlug: "invoice", activators },
  stages: STAGES,
});

beforeEach(() => {
  h.runs.length = 0;
  h.proposals = 0;
  h.reads = { playbook: 0, lifecycle: 0, facet: 0 };
  h.subject = null;
  h.facet = null;
  h.playbook = playbookWith();
  h.lifecycle = { options: OPTIONS };
});

const proposes = (out: unknown) =>
  expect(out).toMatchObject({ status: "proposed", proposalId: "p-1" });
const skipped = (out: unknown) => {
  expect(out).toEqual({ status: "skipped", reason: "no_work_left_on_it" });
  expect(h.proposals).toBe(0);
  expect(h.runs).toHaveLength(0);
};

describe("a created start leaves out a record with no work left", () => {
  it.each(["Draft", "Sent"])(
    "an open record at %s (before the last stage) still starts",
    async (status) => {
      h.subject = invoice(status);
      proposes(await step(CREATED_WORKER, CREATE_EVENT));
      expect(h.proposals).toBe(1);
    }
  );

  it("an open record past the last status the stages carry starts nothing", async () => {
    h.subject = invoice("Archived");
    skipped(await step(CREATED_WORKER, CREATE_EVENT));
  });

  it.each(["Paid", "Void"])(
    "a record already %s (done / lost) files nothing and starts nothing",
    async (status) => {
      h.subject = invoice(status);
      skipped(await step(CREATED_WORKER, CREATE_EVENT));
    }
  );

  it("a run-mode created start starts nothing for a finished record", async () => {
    h.subject = invoice("Paid");
    await step(CREATED_WORKER, CREATE_EVENT, "run");
    expect(h.runs).toHaveLength(0);
    h.subject = invoice("Draft");
    await step(CREATED_WORKER, CREATE_EVENT, "run");
    expect(h.runs).toHaveLength(1);
  });

  it("a playbook whose other start names the finished status still starts on it", async () => {
    h.playbook = playbookWith([{ on: "enters_status", status: "Paid" }]);
    h.subject = invoice("Paid");
    proposes(await step(CREATED_WORKER, CREATE_EVENT));
  });

  it("a kind with no lifecycle, or a record with no status, starts as before", async () => {
    h.subject = invoice("Paid");
    h.lifecycle = null;
    proposes(await step(CREATED_WORKER, CREATE_EVENT));
    h.lifecycle = { options: OPTIONS };
    h.subject = invoice(null);
    proposes(await step(CREATED_WORKER, CREATE_EVENT));
    expect(h.proposals).toBe(2);
  });

  it("a created start with params keeps the rule (key `created#<digest>`)", async () => {
    h.subject = invoice("Paid");
    skipped(
      await step({ ...CREATED_WORKER, key: "created#0a1b2c3d" }, CREATE_EVENT)
    );
  });

  it("a run that is not a creation (no event) is not judged, and reads nothing", async () => {
    h.subject = invoice("Paid");
    proposes(await step(CREATED_WORKER, {}));
    expect(h.reads).toEqual({ playbook: 0, lifecycle: 0, facet: 0 });
  });

  it("reads the playbook once and the kind's statuses once for a record", async () => {
    h.subject = invoice("Draft");
    await step(CREATED_WORKER, CREATE_EVENT);
    expect(h.reads).toEqual({ playbook: 1, lifecycle: 1, facet: 0 });
  });
});

describe("a role attached reads the role row's status", () => {
  it("a role past its stages files nothing, even on an open record", async () => {
    h.subject = invoice("Draft");
    h.facet = { status: "Archived" };
    skipped(await step(CREATED_WORKER, ATTACH_EVENT));
    expect(h.reads).toEqual({ playbook: 1, lifecycle: 1, facet: 1 });
  });

  it("a role attached finished files nothing", async () => {
    h.subject = invoice("Draft");
    h.facet = { status: "Paid" };
    skipped(await step(CREATED_WORKER, ATTACH_EVENT));
  });

  it("a role in the middle of its stages starts, even on a finished record", async () => {
    h.subject = invoice("Paid");
    h.facet = { status: "Sent" };
    proposes(await step(CREATED_WORKER, ATTACH_EVENT));
  });

  it("a role with no status starts as before", async () => {
    h.subject = invoice("Paid");
    h.facet = { status: null };
    proposes(await step(CREATED_WORKER, ATTACH_EVENT));
  });
});

describe("entering a status is a different start", () => {
  it("enters_status on a finished record still files its proposal", async () => {
    h.subject = invoice("Paid");
    proposes(
      await step(ENTERS_WORKER, {
        eventType: "entity.update.completed",
        data: {},
      })
    );
    expect(h.reads).toEqual({ playbook: 0, lifecycle: 0, facet: 0 });
  });

  it("enters_status is not judged even on a creation event", async () => {
    h.subject = invoice("Void");
    proposes(await step(ENTERS_WORKER, CREATE_EVENT));
  });
});
