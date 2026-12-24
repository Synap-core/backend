/**
 * A2AI response trigger — durable chat_turns + aiSteps (Phase 2 headless).
 *
 * Mocks IS transport + DB so we assert the worker's lifecycle without Postgres:
 *   - claim turn with requestId = userMessageId
 *   - finish failed on transport error
 *   - finish completed + persist aiSteps on success
 *   - skip re-run when turn already completed
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { databaseMock } from "@synap/database/testing";

const userMessageId = "11111111-1111-4111-8111-111111111111";
const channelId = "22222222-2222-4222-8222-222222222222";
const userId = "user-1";
const turnId = "33333333-3333-4333-8333-333333333333";
const assistantMessageId = "44444444-4444-4444-8444-444444444444";

const ChatTurnStatus = {
  RUNNING: "running",
  COMPLETED: "completed",
  FAILED: "failed",
  CANCELLED: "cancelled",
} as const;

type TurnRow = {
  id: string;
  channelId: string;
  userId: string;
  requestId: string;
  userMessageId: string;
  assistantMessageId: string;
  status: string;
  error?: string | null;
};

const mocks = vi.hoisted(() => ({
  requestHeadlessChatText: vi.fn(),
  persistAssistantReply: vi.fn(),
  agentOverridesForTurn: vi.fn(),
  stampMessagesSeenByAgent: vi.fn(),
  insertReturning: [] as TurnRow[],
  selectReturning: [] as unknown[],
  messageLookup: undefined as { id: string } | undefined,
  updateSets: [] as Array<Record<string, unknown>>,
  /** Inputs handed to the ONE notification write door. */
  notificationInserts: [] as Array<Record<string, unknown>>,
  /** The run claims the turn made (`claimRun`). */
  claims: [] as Array<Record<string, unknown>>,
}));

// `notifyA2AIFailure` no longer inserts into `notifications` itself: it goes
// through the ONE write door, reached across the api↔jobs boundary by the
// `registerNotificationCreator` IoC slot. Mocking the door (rather than the
// table) is what makes these assertions about GOVERNANCE — a row written here
// obeys routing prefs, quiet hours and push, and a direct insert would not.
vi.mock("../../utils/notification-creator.js", () => ({
  createNotificationViaService: (input: Record<string, unknown>) => {
    mocks.notificationInserts.push(input);
    return Promise.resolve("notif-1");
  },
}));

// TOTAL module replacement: anything the worker imports from here must be
// listed, or it arrives as `undefined` and every test in this file dies on a
// TypeError while tsc stays green. `isRetryableHubError` is real logic, not a
// collaborator to stub — the worker's retry decision is part of what these
// tests assert — so it delegates to the real implementation.
vi.mock("@synap/intelligence-client", async () => {
  const actual = await vi.importActual<
    typeof import("@synap/intelligence-client")
  >("@synap/intelligence-client");
  return {
    requestHeadlessChatText: (...args: unknown[]) =>
      mocks.requestHeadlessChatText(...args),
    isRetryableHubError: actual.isRetryableHubError,
  };
});

vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, {
    // The loader reads the package's own db, not this mock: stub the door.
    loadAgentDisplayName: async () => "Brand reviewer",
    ChatTurnStatus: {
      RUNNING: "running",
      COMPLETED: "completed",
      FAILED: "failed",
      CANCELLED: "cancelled",
    },
    chatTurns: {
      id: "id",
      userId: "user_id",
      requestId: "request_id",
    },
    messages: { id: "id" },
    RoutedSource: {
      ORCHESTRATOR: "orchestrator",
      MENTION: "mention",
      DIRECT: "direct",
    },
    eq: () => ({}),
    and: () => ({}),
    gte: () => ({}),
    persistAssistantReply: (...args: unknown[]) =>
      mocks.persistAssistantReply(...args),
    claimRun: async (_db: unknown, input: Record<string, unknown>) => {
      mocks.claims.push(input);
      return { rows: [], transitions: [] };
    },
    drizzleSql: () => ({}),
    playbookRuns: { sessionId: "session_id", holder: "holder" },
    agentOverridesForTurn: (...args: unknown[]) =>
      mocks.agentOverridesForTurn(...args),
    stampMessagesSeenByAgent: (...args: unknown[]) =>
      mocks.stampMessagesSeenByAgent(...args),
    db: {
      insert: () => ({
        values: () => ({
          onConflictDoNothing: () => ({
            returning: async () => mocks.insertReturning,
          }),
        }),
      }),
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => mocks.selectReturning,
          }),
        }),
      }),
      update: () => ({
        set: (values: Record<string, unknown>) => {
          mocks.updateSets.push(values);
          return {
            // finish: await where(); reopen CAS: where().returning()
            where: () => {
              const p = Promise.resolve(undefined) as Promise<undefined> & {
                returning: () => Promise<Array<{ id: string }>>;
              };
              p.returning = async () =>
                values.status === ChatTurnStatus.RUNNING
                  ? [{ id: turnId }]
                  : [];
              return p;
            },
          };
        },
      }),
      query: {
        messages: {
          findFirst: async () => mocks.messageLookup,
        },
      },
    },
  })
);

const {
  handleA2AIResponseTrigger,
  A2AI_TRIGGER_QUEUE,
  A2AI_TRIGGER_JOB_OPTIONS,
} = await import("../a2ai-response-trigger.js");

function baseJob(
  overrides: Partial<Record<string, unknown>> = {},
  retryCount = 0
) {
  return {
    id: "job-1",
    name: A2AI_TRIGGER_QUEUE,
    data: {
      channelId,
      userMessageId,
      content: "hello agent",
      userId,
      workspaceId: "ws-1",
      agentType: "meta",
      sourceAgentUserId: "agent-src",
      serviceUrl: "http://is.local",
      serviceApiKey: "key",
      serviceId: "svc-1",
      agentUserId: "agent-user",
      ...overrides,
    },
    retryCount,
  } as any;
}

const runningTurn = (): TurnRow => ({
  id: turnId,
  channelId,
  userId,
  requestId: userMessageId,
  userMessageId,
  assistantMessageId,
  status: ChatTurnStatus.RUNNING,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.insertReturning = [];
  mocks.selectReturning = [];
  mocks.messageLookup = undefined;
  mocks.updateSets.length = 0;
  mocks.notificationInserts.length = 0;
  mocks.claims.length = 0;
  mocks.agentOverridesForTurn.mockResolvedValue(null);
  mocks.persistAssistantReply.mockResolvedValue({
    assistantId: assistantMessageId,
    previousHash: "p",
    hash: "h",
  });
});

describe("handleA2AIResponseTrigger", () => {
  it("a session room's turn that RAN marks the person's message seen by the agent; a failed call does not", async () => {
    mocks.insertReturning = [runningTurn()];
    mocks.stampMessagesSeenByAgent.mockResolvedValue(1);
    mocks.requestHeadlessChatText.mockResolvedValue({
      text: "on it",
      error: null,
      steps: [],
    });
    await handleA2AIResponseTrigger(baseJob({ focusSessionId: "fs-1" }));
    expect(mocks.stampMessagesSeenByAgent).toHaveBeenCalledWith({
      channelId,
      messageIds: [userMessageId],
      agentUserId: "agent-user",
    });

    // Not a session's room: no mark.
    mocks.stampMessagesSeenByAgent.mockClear();
    mocks.insertReturning = [runningTurn()];
    await handleA2AIResponseTrigger(baseJob());
    expect(mocks.stampMessagesSeenByAgent).not.toHaveBeenCalled();

    // The IS call failed: the agent never read it.
    mocks.insertReturning = [runningTurn()];
    const refused = Object.assign(new Error("bad request"), { status: 400 });
    mocks.requestHeadlessChatText.mockRejectedValue(refused);
    await handleA2AIResponseTrigger(baseJob({ focusSessionId: "fs-1" }));
    expect(mocks.stampMessagesSeenByAgent).not.toHaveBeenCalled();
  });

  it("a call that RESOLVED with an error (or partly failed) marks nothing", async () => {
    mocks.insertReturning = [runningTurn()];
    mocks.requestHeadlessChatText.mockResolvedValue({
      text: "",
      error: "model overloaded",
      steps: [],
    });
    await handleA2AIResponseTrigger(baseJob({ focusSessionId: "fs-1" })).catch(
      () => undefined
    );
    expect(mocks.stampMessagesSeenByAgent).not.toHaveBeenCalled();

    mocks.insertReturning = [runningTurn()];
    mocks.requestHeadlessChatText.mockResolvedValue({
      text: "half",
      error: "stream cut",
      steps: [],
    });
    await handleA2AIResponseTrigger(baseJob({ focusSessionId: "fs-1" })).catch(
      () => undefined
    );
    expect(mocks.stampMessagesSeenByAgent).not.toHaveBeenCalled();
  });

  it("a failed seen mark never fails the turn", async () => {
    mocks.insertReturning = [runningTurn()];
    mocks.stampMessagesSeenByAgent.mockRejectedValue(new Error("lock"));
    mocks.requestHeadlessChatText.mockResolvedValue({
      text: "on it",
      error: null,
      steps: [],
    });
    await handleA2AIResponseTrigger(baseJob({ focusSessionId: "fs-1" }));
    expect(mocks.persistAssistantReply).toHaveBeenCalledTimes(1);
  });

  it("passes priority:background and collectSteps:true to the headless transport", async () => {
    mocks.insertReturning = [runningTurn()];
    mocks.requestHeadlessChatText.mockResolvedValue({
      text: "pong",
      error: null,
      steps: [],
    });

    await handleA2AIResponseTrigger(baseJob());

    expect(mocks.requestHeadlessChatText).toHaveBeenCalledWith(
      "http://is.local",
      "key",
      expect.objectContaining({
        query: "hello agent",
        threadId: channelId,
        priority: "background",
        collectSteps: true,
      })
    );
  });

  it("the turn starting is Synap AI's claim on its session's queued run; a turn with no session claims nothing", async () => {
    mocks.insertReturning = [runningTurn()];
    mocks.requestHeadlessChatText.mockResolvedValue({
      text: "on it",
      error: null,
      steps: [],
    });
    await handleA2AIResponseTrigger(baseJob({ focusSessionId: "sess-1" }));
    expect(mocks.claims).toEqual([
      expect.objectContaining({
        holder: { kind: "synap_ai", id: "agent-user" },
      }),
    ]);

    mocks.claims.length = 0;
    mocks.insertReturning = [runningTurn()];
    await handleA2AIResponseTrigger(baseJob());
    expect(mocks.claims).toEqual([]);
  });

  it("forwards a server-built turnContext (a comment's resolved anchor) to the IS", async () => {
    mocks.insertReturning = [runningTurn()];
    mocks.requestHeadlessChatText.mockResolvedValue({
      text: "revised",
      error: null,
      steps: [],
    });
    const turnContext = {
      anchor: { version: 1, proposalId: "p-1", opRef: "t2", stale: true },
    };

    await handleA2AIResponseTrigger(baseJob({ turnContext }));

    expect(mocks.requestHeadlessChatText).toHaveBeenCalledWith(
      "http://is.local",
      "key",
      expect.objectContaining({ turnContext })
    );
  });

  it("forwards a playbook run's tool profile to the IS (lean run tools, 2026-11-05)", async () => {
    mocks.insertReturning = [runningTurn()];
    mocks.requestHeadlessChatText.mockResolvedValue({
      text: "ok",
      error: null,
      steps: [],
    });
    const run = {
      playbookId: "pb-1",
      intents: ["publish_post"],
      verbs: ["postiz_schedule_post"],
      capabilitiesRead: "ok" as const,
    };

    await handleA2AIResponseTrigger(baseJob({ run }));

    expect(mocks.requestHeadlessChatText).toHaveBeenCalledWith(
      "http://is.local",
      "key",
      expect.objectContaining({ run })
    );
  });

  it("forwards the turn's agent_configs row (model per agent) to the IS", async () => {
    mocks.insertReturning = [runningTurn()];
    mocks.requestHeadlessChatText.mockResolvedValue({
      text: "ok",
      error: null,
      steps: [],
    });
    const agentOverrides = {
      modelOverride: "openrouter/model-x",
      promptAppend: null,
      extraToolIds: [],
      disabledToolIds: [],
      maxStepsOverride: null,
    };
    mocks.agentOverridesForTurn.mockResolvedValue(agentOverrides);

    await handleA2AIResponseTrigger(baseJob());

    expect(mocks.agentOverridesForTurn).toHaveBeenCalledWith({
      userId,
      workspaceId: "ws-1",
      agentType: "meta",
    });
    expect(mocks.requestHeadlessChatText).toHaveBeenCalledWith(
      "http://is.local",
      "key",
      expect.objectContaining({ agentOverrides })
    );
  });

  it("sends null when there is no row, and nothing when the read failed", async () => {
    mocks.insertReturning = [runningTurn()];
    mocks.requestHeadlessChatText.mockResolvedValue({
      text: "ok",
      error: null,
      steps: [],
    });
    await handleA2AIResponseTrigger(baseJob());
    expect(mocks.requestHeadlessChatText.mock.calls[0]![2]).toHaveProperty(
      "agentOverrides",
      null
    );

    mocks.requestHeadlessChatText.mockClear();
    mocks.insertReturning = [runningTurn()];
    mocks.agentOverridesForTurn.mockResolvedValue(undefined);
    await handleA2AIResponseTrigger(baseJob());
    expect(mocks.requestHeadlessChatText.mock.calls[0]![2]).not.toHaveProperty(
      "agentOverrides"
    );
  });

  it("persists assistant with aiSteps and finishes turn completed", async () => {
    mocks.insertReturning = [runningTurn()];
    const steps = [
      { id: "s1", type: "tool", content: "ask", toolName: "synap_ask" },
    ];
    mocks.requestHeadlessChatText.mockResolvedValue({
      text: "pong",
      error: null,
      steps,
    });

    await handleA2AIResponseTrigger(baseJob());

    expect(mocks.persistAssistantReply).toHaveBeenCalledWith(
      expect.objectContaining({
        assistantId: assistantMessageId,
        channelId,
        userMessageId,
        content: "pong",
        metadata: expect.objectContaining({
          a2ai: true,
          aiSteps: steps,
          serviceId: "svc-1",
        }),
      })
    );
    expect(
      mocks.updateSets.some((s) => s.status === ChatTurnStatus.COMPLETED)
    ).toBe(true);
  });

  it("persists empty aiSteps array when the stream had no steps", async () => {
    mocks.insertReturning = [runningTurn()];
    mocks.requestHeadlessChatText.mockResolvedValue({
      text: "pong",
      error: null,
      steps: [],
    });

    await handleA2AIResponseTrigger(baseJob());

    const meta = mocks.persistAssistantReply.mock.calls[0]?.[0]
      ?.metadata as Record<string, unknown>;
    expect(meta.aiSteps).toEqual([]);
  });

  it("finishes failed and rethrows on transport error", async () => {
    mocks.insertReturning = [runningTurn()];
    mocks.requestHeadlessChatText.mockRejectedValue(new Error("hub down"));

    await expect(handleA2AIResponseTrigger(baseJob())).rejects.toThrow(
      "hub down"
    );
    expect(
      mocks.updateSets.some((s) => s.status === ChatTurnStatus.FAILED)
    ).toBe(true);
    expect(
      mocks.updateSets.find((s) => s.status === ChatTurnStatus.FAILED)?.error
    ).toBe("hub down");
    expect(mocks.persistAssistantReply).not.toHaveBeenCalled();
    // Retryable, not the last attempt (retryCount 0 < retryLimit) — a retry
    // could still succeed, so silence is correct here; notifying now would be
    // premature noise ahead of the retry that pg-boss is about to run.
    expect(mocks.notificationInserts).toHaveLength(0);
  });

  it("finishes failed WITHOUT rethrowing when the hub refused the request", async () => {
    // pg-boss retries a thrown job (`retryLimit: 3`). On 2026-08-20 a schema
    // rejection was therefore attempted FOUR times — four identical impossible
    // requests. The turn is already recorded failed, so swallowing is correct.
    mocks.insertReturning = [runningTurn()];
    const refused = new Error(
      "Intelligence Hub error: 400 Bad Request"
    ) as Error & {
      status?: number;
    };
    refused.status = 400;
    mocks.requestHeadlessChatText.mockRejectedValue(refused);

    await expect(handleA2AIResponseTrigger(baseJob())).resolves.toBeUndefined();
    expect(
      mocks.updateSets.some((s) => s.status === ChatTurnStatus.FAILED)
    ).toBe(true);
    expect(mocks.persistAssistantReply).not.toHaveBeenCalled();
    // Terminal — a replay of a 4xx cannot succeed, so this IS the one chance
    // to tell the user, unlike the transient-error case above.
    expect(mocks.notificationInserts).toHaveLength(1);
    expect(mocks.notificationInserts[0]).toMatchObject({
      type: "agent.task_failed",
      sourceType: "agent",
      sourceId: turnId,
    });
    // The producer supplies `errorMessage`; the registry's bodyTemplate
    // (`{{errorMessage}}`) is what renders it. Asserting the DATA is what the
    // producer is responsible for — asserting a rendered `body` here would be
    // testing the registry through the wrong seam.
    expect(
      (mocks.notificationInserts[0].data as Record<string, unknown>)
        .errorMessage
    ).toContain("400");
    // Named by the agent's name, never its type token ("meta").
    expect(
      (mocks.notificationInserts[0].data as Record<string, unknown>).agentName
    ).toBe("Brand reviewer");
  });

  it("finishes failed when response is empty", async () => {
    mocks.insertReturning = [runningTurn()];
    mocks.requestHeadlessChatText.mockResolvedValue({
      text: "",
      error: "stream boom",
      steps: [],
    });

    await expect(handleA2AIResponseTrigger(baseJob())).rejects.toThrow(
      "stream boom"
    );
    expect(
      mocks.updateSets.some((s) => s.status === ChatTurnStatus.FAILED)
    ).toBe(true);
    expect(mocks.persistAssistantReply).not.toHaveBeenCalled();
    expect(mocks.notificationInserts).toHaveLength(0); // not the final attempt yet
  });

  it("notifies once retries are exhausted on a transient transport error", async () => {
    mocks.insertReturning = [runningTurn()];
    mocks.requestHeadlessChatText.mockRejectedValue(new Error("hub down"));

    await expect(
      handleA2AIResponseTrigger(
        baseJob({}, A2AI_TRIGGER_JOB_OPTIONS.retryLimit)
      )
    ).rejects.toThrow("hub down");

    expect(mocks.notificationInserts).toHaveLength(1);
    expect(mocks.notificationInserts[0]).toMatchObject({
      type: "agent.task_failed",
      sourceType: "agent",
      sourceId: turnId,
    });
  });

  it("notifies once retries are exhausted on an empty response", async () => {
    mocks.insertReturning = [runningTurn()];
    mocks.requestHeadlessChatText.mockResolvedValue({
      text: "",
      error: "stream boom",
      steps: [],
    });

    await expect(
      handleA2AIResponseTrigger(
        baseJob({}, A2AI_TRIGGER_JOB_OPTIONS.retryLimit)
      )
    ).rejects.toThrow("stream boom");

    expect(mocks.notificationInserts).toHaveLength(1);
    // `errorMessage` is what the producer supplies; the registry's
    // `{{errorMessage}}` bodyTemplate renders it.
    expect(
      (mocks.notificationInserts[0].data as Record<string, unknown>)
        .errorMessage
    ).toBe("stream boom");
  });

  it("notifies a save failure (not an agent fault) when persist fails on the final attempt", async () => {
    mocks.insertReturning = [runningTurn()];
    mocks.requestHeadlessChatText.mockResolvedValue({
      text: "pong",
      error: null,
      steps: [],
    });
    mocks.persistAssistantReply.mockRejectedValue(new Error("db down"));

    await expect(
      handleA2AIResponseTrigger(
        baseJob({}, A2AI_TRIGGER_JOB_OPTIONS.retryLimit)
      )
    ).rejects.toThrow("db down");

    expect(mocks.notificationInserts).toHaveLength(1);
    expect(
      (mocks.notificationInserts[0].data as Record<string, unknown>)
        .errorMessage
    ).toContain("could not be saved");
  });

  it("skips work when an existing turn is already completed", async () => {
    mocks.insertReturning = [];
    mocks.selectReturning = [
      {
        ...runningTurn(),
        status: ChatTurnStatus.COMPLETED,
      },
    ];

    await handleA2AIResponseTrigger(baseJob());

    expect(mocks.requestHeadlessChatText).not.toHaveBeenCalled();
    expect(mocks.persistAssistantReply).not.toHaveBeenCalled();
  });

  it("marks completed without re-calling IS when assistant row already exists", async () => {
    mocks.insertReturning = [];
    mocks.selectReturning = [runningTurn()];
    mocks.messageLookup = { id: assistantMessageId };

    await handleA2AIResponseTrigger(baseJob());

    expect(mocks.requestHeadlessChatText).not.toHaveBeenCalled();
    expect(mocks.persistAssistantReply).not.toHaveBeenCalled();
    expect(
      mocks.updateSets.some((s) => s.status === ChatTurnStatus.COMPLETED)
    ).toBe(true);
  });
});

describe("handleA2AIResponseTrigger — committed partial turn", () => {
  // The IS commits the text it produced and ends the SSE NORMALLY when a
  // provider dies mid-stream: no `error` frame, non-empty `text`. Before
  // `partialFailure` was surfaced, the worker read that as a clean success and
  // wrote `status: completed` — a truncated answer recorded as a durable win.
  const partialFailure = {
    code: "provider_error",
    message: "upstream 503 — raw provider prose, NOT user-facing",
    retryable: true,
    status: 503,
    providerId: "deepseek",
  };

  it("persists the partial answer but records the turn as FAILED, not completed", async () => {
    mocks.insertReturning = [runningTurn()];
    mocks.requestHeadlessChatText.mockResolvedValue({
      text: "Half an ans",
      error: null,
      steps: [],
      partialFailure,
    });

    await handleA2AIResponseTrigger(baseJob());

    // The answer that DID arrive is still delivered to the channel.
    expect(mocks.persistAssistantReply).toHaveBeenCalledWith(
      expect.objectContaining({ content: "Half an ans" })
    );

    const finish = mocks.updateSets.at(-1)!;
    expect(finish.status).toBe(ChatTurnStatus.FAILED);
    expect(
      mocks.updateSets.some((u) => u.status === ChatTurnStatus.COMPLETED)
    ).toBe(false);
  });

  it("writes a durable reason built from the CLASSIFIED evidence, never the raw provider message", async () => {
    mocks.insertReturning = [runningTurn()];
    mocks.requestHeadlessChatText.mockResolvedValue({
      text: "Half an ans",
      error: null,
      steps: [],
      partialFailure,
    });

    await handleA2AIResponseTrigger(baseJob());

    const error = mocks.updateSets.at(-1)!.error as string;
    expect(error).toContain("cut off");
    expect(error).toContain("provider_error");
    expect(error).toContain("503");
    // ProviderFailure.message is documented as diagnostic, NOT user-facing.
    expect(error).not.toContain("raw provider prose");
  });

  it("does NOT raise agent.task_failed — a truncated answer is not silence", async () => {
    mocks.insertReturning = [runningTurn()];
    mocks.requestHeadlessChatText.mockResolvedValue({
      text: "Half an ans",
      error: null,
      steps: [],
      partialFailure,
    });

    await handleA2AIResponseTrigger(baseJob());

    expect(mocks.notificationInserts).toHaveLength(0);
  });

  it("does not throw — a retry would post a second, duplicate answer", async () => {
    mocks.insertReturning = [runningTurn()];
    mocks.requestHeadlessChatText.mockResolvedValue({
      text: "Half an ans",
      error: null,
      steps: [],
      partialFailure,
    });

    await expect(handleA2AIResponseTrigger(baseJob())).resolves.toBeUndefined();
  });

  it("a partial with NO content still fails the turn with the partial reason, not 'empty'", async () => {
    mocks.insertReturning = [runningTurn()];
    mocks.requestHeadlessChatText.mockResolvedValue({
      text: "",
      error: null,
      steps: [],
      partialFailure,
    });

    await expect(handleA2AIResponseTrigger(baseJob())).rejects.toThrow(
      /cut off/
    );

    const finish = mocks.updateSets.at(-1)!;
    expect(finish.status).toBe(ChatTurnStatus.FAILED);
    expect(finish.error).toContain("cut off");
  });

  it("a clean turn is unaffected — still completed, still no notification", async () => {
    mocks.insertReturning = [runningTurn()];
    mocks.requestHeadlessChatText.mockResolvedValue({
      text: "pong",
      error: null,
      steps: [],
      partialFailure: null,
    });

    await handleA2AIResponseTrigger(baseJob());

    expect(mocks.updateSets.at(-1)!.status).toBe(ChatTurnStatus.COMPLETED);
    expect(mocks.notificationInserts).toHaveLength(0);
  });

  it("a duplicate job does NOT flip a recorded partial back to completed", async () => {
    // Crash recovery ("assistant persisted, finish never ran") legitimately
    // marks such a turn completed. A committed-partial turn looks the same
    // from the outside — assistant row present — so without the reason check
    // the honest record would be erased on the very next duplicate job.
    mocks.insertReturning = [];
    mocks.selectReturning = [
      {
        ...runningTurn(),
        status: ChatTurnStatus.FAILED,
        error:
          "Response was cut off — the model provider stopped responding mid-stream (provider_error, HTTP 503). The partial answer was delivered.",
      },
    ];
    mocks.messageLookup = { id: assistantMessageId };

    await handleA2AIResponseTrigger(baseJob());

    expect(mocks.requestHeadlessChatText).not.toHaveBeenCalled();
    expect(mocks.updateSets).toHaveLength(0);
  });

  it("still recovers an ordinary crashed turn (failed for another reason) to completed", async () => {
    mocks.insertReturning = [];
    mocks.selectReturning = [
      {
        ...runningTurn(),
        status: ChatTurnStatus.FAILED,
        error: "Could not persist the AI response",
      },
    ];
    mocks.messageLookup = { id: assistantMessageId };

    await handleA2AIResponseTrigger(baseJob());

    expect(
      mocks.updateSets.some((u) => u.status === ChatTurnStatus.COMPLETED)
    ).toBe(true);
  });
});
