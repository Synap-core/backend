/**
 * The matcher's SEAM for a durable event (durable-events plan E2): a job
 * marked `durable` claims its automation under the fact's own id
 * (`event:<eventId>`), so the door's older emit and the owed delivery of the
 * same fact claim ONE key; the same job unmarked keeps the fingerprint it had
 * (its top-level `eventId` is provenance only). Driven through
 * `handleAutomationTriggerMatch` on the webhook branch's harness (its select
 * order is pinned in automation-trigger-matcher.webhook.test.ts).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { databaseMock } from "@synap/database/testing";

const bossSend = vi.fn().mockResolvedValue(undefined);

// Captures the values passed to db.insert(automationRuns).values(...) so we can
// assert the run's triggerPayload + triggeredBy (run-as-owner).
const insertValues = vi.fn();

// Per-select-call results. The handler issues selects in a fixed order for a
// no-session event: [0] event-typed automations, [1] webhook-typed automations.
let selectResults: Array<
  Array<{
    id: string;
    triggerConfig: Record<string, unknown>;
    workspaceId: string;
  }>
> = [];
let selectCall = 0;

function makeThenable(result: unknown) {
  const p: Record<string, unknown> = {};
  const chain = () => p;
  p.from = chain;
  p.where = chain;
  p.set = chain;
  p.values = (v: unknown) => {
    insertValues(v);
    return p;
  };
  p.onConflictDoNothing = () => p;
  p.returning = () => Promise.resolve(result);
  p.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
    Promise.resolve(result).then(res, rej);
  return p;
}

const selectSpy = vi.fn((..._args: unknown[]) => {
  const result = selectResults[selectCall] ?? [];
  selectCall += 1;
  return makeThenable(result);
});

vi.mock("@synap/events", () => ({
  getBoss: () => ({ send: bossSend }),
}));

vi.mock("@synap-core/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap-core/core")>()),
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, {
    // The pod-wide branch answers to the event's PERSON (decision 782c862e):
    // the event actor alone here, no person lookup consuming select results.
    actorsOfSamePerson: async (_db: unknown, id: string) => [id],
    personsOfOwners: async () => new Map(),
    podWideAutomationAnswersTo: () => ({}),
    db: {
      // The run door opens the run, its claim and its job in one transaction.
      transaction: async function (
        fn: (tx: unknown) => Promise<unknown>
      ): Promise<unknown> {
        return fn(this);
      },
      query: {
        focusSessions: { findFirst: () => Promise.resolve(null) },
        links: { findMany: () => Promise.resolve([]) },
      },
      select: (...args: unknown[]) => selectSpy(...args),
      insert: () => makeThenable([{ id: "run-webhook" }]),
      update: () => makeThenable(undefined),
    },
    eq: () => ({}),
    and: () => ({}),
    or: () => ({}),
    isNull: () => ({}),
    inArray: () => ({}),
    drizzleSql: () => ({}),
    automations: { id: "id", workspaceId: "workspace_id", runCount: 0 },
    automationRuns: {},
    automationClaims: { id: "id" },
    playbookAutomations: {},
    workspaceMembers: {},
    workspaces: {},
  })
);

const { handleAutomationTriggerMatch } =
  await import("./automation-trigger-matcher.js");

const SUB_ID = "sub-abc";
const OWNER_ID = "owner-1";

// The event the authenticated inbound ingress emits (subjectType.action.completed).
const WEBHOOK_EVENT = {
  eventType: "external_webhook.received.completed",
  subjectId: SUB_ID,
  userId: OWNER_ID,
  workspaceId: "ws-1",
  data: { subscriptionId: SUB_ID, payload: { order: 42, kind: "created" } },
} as const;

const FACT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function claimKeyOf(): string {
  const claim = insertValues.mock.calls
    .map((c) => c[0] as Record<string, unknown>)
    .find((v) => typeof v.claimKey === "string");
  expect(claim, "no automation claim was inserted").toBeDefined();
  return claim!.claimKey as string;
}

describe("a durable event claims under its fact id", () => {
  beforeEach(() => {
    bossSend.mockClear();
    selectSpy.mockClear();
    insertValues.mockClear();
    selectCall = 0;
    selectResults = [
      [],
      [
        {
          id: "auto-webhook",
          triggerConfig: { webhookSubscriptionId: SUB_ID },
          workspaceId: "ws-1",
        },
      ],
    ];
  });

  it("durable: the claim key ends in event:<fact id>", async () => {
    await handleAutomationTriggerMatch({
      data: { ...WEBHOOK_EVENT, eventId: FACT, durable: true },
    });
    expect(claimKeyOf().endsWith(`:event:${FACT}`)).toBe(true);
  });

  it("an owed delivery after the fact's run ended (its claim released) opens no second run", async () => {
    // [0] event-typed, [1] webhook-typed, [2] this automation's runs for
    // this fact: the older emit's, which ended failed and released its claim.
    selectResults[2] = [{ id: "run-old" } as never];
    await handleAutomationTriggerMatch({
      data: { ...WEBHOOK_EVENT, eventId: FACT, durable: true },
    });
    expect(insertValues).not.toHaveBeenCalled();
    expect(bossSend).not.toHaveBeenCalled();
  });

  it("not durable: the same id is provenance only, the key is what it was", async () => {
    await handleAutomationTriggerMatch({
      data: { ...WEBHOOK_EVENT, eventId: FACT },
    });
    const key = claimKeyOf();
    expect(key).not.toContain(`event:${FACT}`);
    // The webhook branch's own fingerprint (subscription + body hash).
    expect(key).toContain(`${SUB_ID}:`);
  });
});
