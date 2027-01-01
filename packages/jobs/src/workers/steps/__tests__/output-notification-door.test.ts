import { describe, it, expect, beforeEach, vi } from "vitest";
import { databaseMock } from "@synap/database/testing";

/**
 * `notification` output node — the LAST of three jobs-side `db.insert(notifications)`
 * bypasses (the other two, `proactive-post.ts` and `a2ai-response-trigger.ts`, were
 * fixed onto the `notification-creator.ts` IoC slot earlier). This asserts the
 * bypass is gone: the node goes through `createNotificationViaService` and never
 * touches `db.insert` directly.
 */

const { createNotificationViaServiceMock, dbInsertMock, record } = vi.hoisted(
  () => ({
    /** The record a step names: is it live, and may the owner open it? */
    record: { live: true, opens: true },
    createNotificationViaServiceMock: vi.fn(async () => "notif-1"),
    dbInsertMock: vi.fn(),
  })
);

vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, {
    db: {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => (record.live ? [{ id: "live" }] : []),
          }),
        }),
      }),
      update: vi.fn(),
      insert: dbInsertMock,
    },
    eq: vi.fn(),
    and: vi.fn(),
    or: vi.fn(),
    isNull: vi.fn(),
    desc: vi.fn(),
    automations: {},
    entities: {},
    users: {},
    channels: {},
    focusSessions: {},
    playbookEnrollments: {},
    relations: {},
    drizzleSql: vi.fn(),
    EntityRepository: class {},
    EntityBodyService: class {},
    materializeEntity: vi.fn(),
    eventRepository: {},
    insertChannelMessage: vi.fn(),
    ChannelRepository: class {},
    proposals: {},
    ProposalStatus: { PENDING: "pending" },
    insertPendingProposal: vi.fn(),
    automationStepRuns: {},
    verifyPermission: vi.fn(),
  })
);
vi.mock("@synap/database/channel-visibility", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readableObjectIds: async (
    _db: unknown,
    _type: string,
    _owner: string,
    ids: string[]
  ) => new Set(record.opens ? ids : []),
}));
vi.mock("@synap/database/agent-governance", () => ({
  resolveAgentGovernanceDecision: vi.fn(async () => ({
    decision: "not-agent" as const,
  })),
}));
vi.mock("@synap/events", () => ({}));
vi.mock("../../../utils/vault-resolver.js", () => ({
  resolveVaultReferences: vi.fn(async (h: unknown) => h),
  isVaultReference: vi.fn(() => false),
}));
vi.mock("@synap/shared-utils", () => ({
  validateExternalUrl: vi.fn(() => ({ valid: true })),
  safePublicFetch: vi.fn(async () => ({ ok: true, status: 200 })),
}));
vi.mock("../../template-resolve.js", () => ({
  deepResolveTemplates: vi.fn((c: unknown) => c),
}));
vi.mock("../../capability-dispatch.js", () => ({
  dispatchOutputVerb: vi.fn(async () => ({ status: "ok" })),
}));
vi.mock("../../automation-executor-logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@synap/governance-policy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/governance-policy")>()),
  requiredPermissionFor: vi.fn(() => "write"),
}));
vi.mock("../../../utils/notification-creator.js", () => ({
  createNotificationViaService: createNotificationViaServiceMock,
}));

import { executeOutputStep, notificationDigest } from "../output.js";
import type {
  StepContext,
  RunChainContext,
} from "../../automation-executor-types.js";

const context = () =>
  ({
    trigger: { payload: {} },
    steps: {},
    automation: { id: "auto-1", state: {} },
  }) as unknown as StepContext;

const autoCtx = {
  automationId: "auto-1",
  automationRunId: "run-1",
} as unknown as RunChainContext;

const run = (config: Record<string, unknown>) =>
  executeOutputStep(
    { outputType: "notification", config },
    context(),
    "ws-1",
    autoCtx,
    "human-owner",
    "human-owner",
    { nodeId: "n-1", stepRunId: "sr-1" },
    null,
    undefined
  );

beforeEach(() => {
  createNotificationViaServiceMock.mockClear();
  dbInsertMock.mockClear();
});

describe("output notification — routed through the canonical write door", () => {
  it("calls createNotificationViaService with the fixed 'automation.notification' type, never db.insert", async () => {
    const res = await run({ title: "Heads up", body: "Something happened" });

    expect(res).toMatchObject({ status: "sent" });
    expect(dbInsertMock).not.toHaveBeenCalled();
    expect(createNotificationViaServiceMock).toHaveBeenCalledTimes(1);
    expect(createNotificationViaServiceMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "automation.notification",
        userId: "human-owner",
        workspaceId: "ws-1",
        sourceType: "automation",
        data: { title: "Heads up", body: "Something happened" },
      })
    );
  });

  it("entityId becomes sourceId and derives a groupKey when config.groupKey is absent", async () => {
    await run({
      body: "note",
      entityId: "0b7e6a52-3c1d-4f8e-9a60-5d2f1c7b8e94",
    });

    expect(createNotificationViaServiceMock).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceId: "0b7e6a52-3c1d-4f8e-9a60-5d2f1c7b8e94",
        groupKey: `automation.auto-1.0b7e6a52-3c1d-4f8e-9a60-5d2f1c7b8e94.${notificationDigest("Automation notification", "note")}`,
      })
    );
  });

  it.each([
    ["deleted, or no record", { live: false, opens: true }],
    ["one its owner may not open", { live: true, opens: false }],
  ])("%s: the automation speaks for itself", async (_name, state) => {
    Object.assign(record, state);
    try {
      await run({
        body: "A record was deleted",
        entityId: "0b7e6a52-3c1d-4f8e-9a60-5d2f1c7b8e94",
      });
    } finally {
      Object.assign(record, { live: true, opens: true });
    }
    expect(createNotificationViaServiceMock).toHaveBeenCalledWith(
      expect.objectContaining({ sourceId: "auto-1" })
    );
  });

  it("the key carries the MESSAGE: same words share a key, different words never do (W2 review)", async () => {
    await run({ body: "Invoice #1 paid" });
    await run({ body: "Invoice #1 paid" });
    await run({ body: "Invoice #2 paid" });
    const keys = (
      createNotificationViaServiceMock.mock.calls as unknown as Array<
        [{ groupKey: string }]
      >
    ).map((c) => c[0].groupKey);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(keys[0]).toMatch(/^automation\.auto-1\.self\.[0-9a-f]{12}$/);
  });

  it("nothing written (deduped / muted) → the step reports `suppressed`, never `sent`", async () => {
    createNotificationViaServiceMock.mockResolvedValueOnce(
      undefined as unknown as string
    );
    const res = await run({ title: "Again", body: "Same thing" });
    expect(res).toMatchObject({ status: "suppressed" });
  });

  it("missing body/message → skipped, door never called", async () => {
    const res = await run({ title: "No body" });

    expect(res).toMatchObject({ status: "skipped" });
    expect(createNotificationViaServiceMock).not.toHaveBeenCalled();
  });
});
