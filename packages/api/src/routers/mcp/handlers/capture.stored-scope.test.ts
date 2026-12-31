import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * `synap_capture` REPORTS WHERE IT STORED THE WRITE — on every lane that wrote.
 *
 * Driven through the real MCP capture handler. Stubbed at module seams only:
 * the submit core (its own row-read is pinned in
 * `submit-capture-graph.stored-scope.test.ts`), the tRPC capture router, the
 * intake/channel side-effects, and the `db.select` the text lane's read-back
 * issues — so `readStoredProposalScope` runs for real against fixture rows.
 *
 * Every fixture differs from what the handler itself knows (the call's
 * `sessionId`, the rung-1–2 derived project), so an echo cannot pass.
 */

const h = vi.hoisted(() => ({
  proposalRows: [] as Array<Record<string, unknown>>,
  selectThrows: false,
  submitResult: undefined as unknown,
  structureResult: undefined as unknown,
  executeResult: undefined as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    db: {
      // Permissive builder: the graph lane composes read scopes with
      // `.from().innerJoin()…` before any row read, so every builder method
      // returns the chain; awaiting it yields the fixture proposal rows (the
      // only awaited select in the lanes under test is the read-back).
      select: vi.fn(() => {
        const chain: Record<string | symbol, unknown> = new Proxy(
          {},
          {
            get(_t, prop) {
              if (prop === "then") {
                return (
                  resolve: (v: unknown) => unknown,
                  reject: (e: unknown) => unknown
                ) =>
                  h.selectThrows
                    ? reject(new Error("db down"))
                    : resolve(h.proposalRows);
              }
              return () => chain;
            },
          }
        );
        return chain;
      }),
    },
    // What rungs 1–2 derive for THIS call — the value an echo would report.
    resolveProjectPlacement: vi.fn(async () => ({
      projectId: "P-RUNG2-GUESS",
      rung: 2,
    })),
    resolveIdentity: vi.fn(async () => ({
      match: null,
      crossKindCandidates: [],
    })),
  };
});

vi.mock("../../../services/capture-agent/submit-capture-graph.js", () => ({
  submitCaptureGraph: vi.fn(async () => {
    if (h.submitResult instanceof Error) throw h.submitResult;
    return h.submitResult;
  }),
  dryRunCaptureGraph: vi.fn(),
}));
vi.mock("../../../services/capture-agent/capture-narrative.js", () => ({
  buildCaptureNarrativeSummary: () => "summary",
}));
vi.mock("../../../services/intake/ensure-intake-session.js", () => ({
  ensureIntakeSession: vi.fn(async () => ({
    sessionId: "S-REQUESTED",
    status: "verified",
    requestedSessionIgnored: false,
  })),
}));
// The run's receipt (W-A3): the ONE mint point, stubbed at its seam — the
// capture handler only needs its answer.
vi.mock("../../../utils/permission-check.js", () => ({
  resolveAgentRunReceipt: vi.fn(async () => "S-RUN-RECEIPT"),
  // The global lane's new-key create is governed; granted here.
  checkPermissionOrPropose: vi.fn(async () => ({ granted: true })),
}));
vi.mock("../../../services/intake/record-structure-intake.js", () => ({
  recordStructureIntake: vi.fn(async () => null),
}));
vi.mock(
  "../../../services/intake/record-session-run-manifest.js",
  async (orig) => ({
    ...(await orig<
      typeof import("../../../services/intake/record-session-run-manifest.js")
    >()),
    runFactsFromStructureMeta: () => ({}),
  })
);
vi.mock("../../../utils/pending-capture-dedup.js", () => ({
  computeCaptureGraphIdempotencyKey: () => "k".repeat(64),
}));
vi.mock("../../capture.js", () => ({
  captureRouter: {
    createCaller: () => ({
      structure: async () => h.structureResult,
      execute: async () => h.executeResult,
    }),
  },
}));
vi.mock("../../hub-protocol/utils.js", () => ({
  createHubProtocolCallerContext: async () => ({}),
}));
vi.mock("../../../services/messaging/open-process-channel.js", () => ({
  newProcessFlowId: () => "flow-1",
  openProcessChannel: async () => ({
    channel: { id: "channel-1" },
    messageIds: ["message-1"],
  }),
}));

const { captureHandlers } = await import("./capture.js");

function ctx(args: Record<string, unknown>) {
  return {
    toolName: "synap_capture",
    args,
    userId: "user-1",
    apiKeyScopes: ["mcp.write"],
    agentUserId: "agent-1",
    // The session THIS call carried — what a receipt echo would report.
    sessionId: "S-REQUESTED",
    requestedWorkspaceId: undefined,
    confinedWorkspaceId: undefined,
    workspaceAccessible: false,
    caller: {},
    lensCaller: {},
  } as never;
}

async function call(args: Record<string, unknown>) {
  const result = await captureHandlers.synap_capture!(ctx(args));
  const block = (result.content as Array<{ type: string; text: string }>)[0];
  return JSON.parse(block.text) as Record<string, unknown>;
}

const TEXT = { text: "Ada prefers async standups" };

beforeEach(() => {
  h.proposalRows = [];
  h.selectThrows = false;
  h.structureResult = {
    proposals: [{ tempId: "t1", profileSlug: "note", title: "Ada" }],
    relations: [],
    sessionId: "S-REQUESTED",
  };
});

describe("graph lane", () => {
  it("(a) a dedup hit reports the PRIOR stored session + project, not the requested session", async () => {
    h.submitResult = {
      proposalId: "prop-prior",
      entityCount: 1,
      relationCount: 0,
      bindingCount: 0,
      reviewUrl: "https://x/open/prop-prior",
      summary: "summary",
      applied: false,
      deduped: true,
      sessionId: "S-PRIOR",
      scope: { workspaceId: null, projectId: "P-PRIOR", sessionId: "S-PRIOR" },
      writeReceipt: {
        state: "pending",
        proposalId: "prop-prior",
        effectiveWorkspaceId: null,
        projectId: "P-PRIOR",
        source: "agent",
      },
    };

    const out = await call({
      // Two entities: ONE plain entity is a typed create, not a graph.
      entities: [
        { profileSlug: "note", title: "Ada prefers async" },
        { profileSlug: "note", title: "Ada prefers short standups" },
      ],
    });

    expect(out.scope).toEqual({
      workspaceId: null,
      projectId: "P-PRIOR",
      sessionId: "S-PRIOR",
    });
    expect(out.sessionId).toBe("S-PRIOR");
    // `deduped` rides through to the shared `ok()` shaper.
    expect(out.status).toBe("duplicate");
  });
});

describe("graph lane — the raw record (raw-capture wave 1)", () => {
  const PENDING = {
    proposalId: "prop-1",
    entityCount: 1,
    relationCount: 0,
    bindingCount: 0,
    reviewUrl: "https://x/open/prop-1",
    summary: "summary",
    applied: false,
    sessionId: "S-REQUESTED",
    scope: { workspaceId: null, projectId: null, sessionId: "S-REQUESTED" },
    writeReceipt: {
      state: "pending",
      proposalId: "prop-1",
      effectiveWorkspaceId: null,
      projectId: null,
      source: "agent",
    },
  };
  const mocks = async () => ({
    submit: vi.mocked(
      (await import("../../../services/capture-agent/submit-capture-graph.js"))
        .submitCaptureGraph
    ),
    record: vi.mocked(
      (await import("../../../services/intake/record-structure-intake.js"))
        .recordStructureIntake
    ),
  });
  const ARGS = {
    text: "Ada prefers async standups",
    entities: [{ profileSlug: "note", title: "Ada prefers async" }],
  };

  beforeEach(async () => {
    h.submitResult = PENDING;
    (await mocks()).submit.mockClear();
  });

  // W-A3: one room per run. An agent's capture that named no session (and has
  // no bound one) is filed under its run's RECEIPT, the session every other
  // write of the run lands in — it used to mint an intake room beside it.
  it("no session in hand: the run's receipt is the room — never a second, intake room", async () => {
    const { resolveAgentRunReceipt } = vi.mocked(
      await import("../../../utils/permission-check.js")
    );
    const ensure = vi.mocked(
      (await import("../../../services/intake/ensure-intake-session.js"))
        .ensureIntakeSession
    );
    resolveAgentRunReceipt.mockClear();
    ensure.mockClear();
    await captureHandlers.synap_capture!({
      ...(ctx(ARGS) as object),
      sessionId: undefined,
    } as never);
    expect(resolveAgentRunReceipt).toHaveBeenCalledTimes(1);
    expect(resolveAgentRunReceipt.mock.calls[0]![0]).toMatchObject({
      userId: "user-1",
      agentUserId: "agent-1",
    });
    expect(ensure.mock.calls[0]![0]).toMatchObject({
      verifiedHandle: "S-RUN-RECEIPT",
    });
  });

  it("a session in hand is kept: no receipt is resolved for the capture", async () => {
    const { resolveAgentRunReceipt } = vi.mocked(
      await import("../../../utils/permission-check.js")
    );
    resolveAgentRunReceipt.mockClear();
    await call(ARGS);
    expect(resolveAgentRunReceipt).not.toHaveBeenCalled();
  });

  it("the run manifest names the AGENT as the engine — never `unknown`, which reads as an older IS having answered", async () => {
    const { record } = await mocks();
    record.mockClear();
    await call(ARGS);
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0]![0].runFacts).toEqual({
      engine: "agent",
      model: null,
      provider: null,
      promptVersion: "none",
    });
  });

  it("a record that returns NO echo does not crash: intake says failed and names it; the graph is still submitted, without ids", async () => {
    const { submit, record } = await mocks();
    record.mockResolvedValueOnce(null as never);
    const out = await call(ARGS);
    expect(out.status).toBe("proposed");
    expect(out.intake).toMatchObject({
      status: "failed",
      sourceDocumentIds: [],
      errors: ["intake: no intake echo returned"],
    });
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0]![0]).not.toHaveProperty("sourceDocumentIds");
  });

  it("a record that THROWS does not crash: the error is surfaced on intake, and the graph is still submitted", async () => {
    const { submit, record } = await mocks();
    record.mockRejectedValueOnce(new Error("storage down"));
    const out = await call(ARGS);
    expect(out.status).toBe("proposed");
    expect(out.intake).toMatchObject({
      status: "failed",
      errors: ["intake: storage down"],
    });
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("a kept raw rides the submit as sourceDocumentIds and the intake echo is returned as-is", async () => {
    const { submit, record } = await mocks();
    const echo = {
      sessionId: "S-REQUESTED",
      intake: {
        status: "recorded" as const,
        sessionSource: "provided" as const,
        requestedSessionIgnored: false,
        sourceDocumentIds: ["doc-raw-1"],
        sourcesKept: true,
      },
    };
    record.mockResolvedValueOnce(echo);
    const out = await call(ARGS);
    expect(submit.mock.calls[0]![0]).toMatchObject({
      sourceDocumentIds: ["doc-raw-1"],
    });
    expect(out.intake).toEqual(echo.intake);
  });
});

describe("text lane — proposed", () => {
  it("(b) reports the project + session the INSERT stored (declared focus, minted session)", async () => {
    h.executeResult = {
      status: "proposed",
      proposalId: "prop-text",
      sessionId: null,
      created: [],
    };
    h.proposalRows = [
      {
        id: "prop-text",
        workspaceId: null,
        projectId: "P-FOCUS",
        sessionId: "S-MINTED",
      },
    ];

    const out = await call(TEXT);

    expect(out.status).toBe("proposed");
    expect(out.scope).toEqual({
      workspaceId: null,
      projectId: "P-FOCUS",
      sessionId: "S-MINTED",
    });
    expect(out.sessionId).toBe("S-MINTED");
    expect(out.scopeUnverified).toBeUndefined();
  });

  it("a FAILED read-back is flagged, never passed off as a stored null", async () => {
    h.executeResult = {
      status: "proposed",
      proposalId: "prop-text",
      sessionId: null,
      created: [],
    };
    h.selectThrows = true;

    const out = await call(TEXT);

    expect(out.scopeUnverified).toBe("read-failed");
    expect((out.scope as { projectId: unknown }).projectId).toBeNull();
  });

  it("several proposals that do NOT share a scope are each named", async () => {
    h.executeResult = {
      status: "proposed",
      proposalIds: ["prop-1", "prop-2"],
      sessionId: null,
      created: [],
    };
    h.proposalRows = [
      { id: "prop-1", workspaceId: null, projectId: "P-1", sessionId: "S-1" },
      { id: "prop-2", workspaceId: null, projectId: "P-2", sessionId: "S-2" },
    ];

    const out = await call(TEXT);

    expect((out.scope as { projectId: unknown }).projectId).toBe("P-1");
    expect(out.proposalScopes).toEqual([
      {
        proposalId: "prop-1",
        workspaceId: null,
        projectId: "P-1",
        sessionId: "S-1",
      },
      {
        proposalId: "prop-2",
        workspaceId: null,
        projectId: "P-2",
        sessionId: "S-2",
      },
    ]);
  });
});

describe("text lane — applied", () => {
  it("reports no project and no session when execute linked and filed none", async () => {
    h.executeResult = {
      status: "applied",
      created: [{ title: "Ada" }],
      sessionId: null,
    };

    const out = await call(TEXT);

    expect(out.status).toBe("applied");
    expect(out.scope).toEqual({
      workspaceId: null,
      projectId: null,
      sessionId: null,
    });
    expect(
      (out.writeReceipt as { projectId?: unknown }).projectId
    ).toBeUndefined();
  });

  it("reports the LINKED project execute stored", async () => {
    h.executeResult = {
      status: "applied",
      created: [{ title: "Ada" }],
      sessionId: "S-RUN",
      project: { projectId: "P-LINKED", rung: 4, status: "linked" },
    };

    const out = await call(TEXT);

    expect(out.scope).toEqual({
      workspaceId: null,
      projectId: "P-LINKED",
      sessionId: "S-RUN",
    });
  });
});

describe("global lane", () => {
  it("reports no session and no project for a knowledge_keys row", async () => {
    const { knowledgeKeysRepository } = await import("@synap/database");
    // A new key: created (the governed create), nothing to change.
    vi.spyOn(knowledgeKeysRepository, "getByKey").mockResolvedValue(null);
    vi.spyOn(knowledgeKeysRepository, "create").mockResolvedValue({
      id: "kk-1",
      key: "k",
      workspaceId: null,
    } as never);

    const out = await call({ text: "Runbook: rotate the key", global: true });

    // A runbook row has no page: no dead `/open/<id>` link, a read-back hint.
    expect(out).not.toHaveProperty("link");
    expect(out.readBack).toEqual(expect.stringContaining("synap_ask"));

    expect(out.scope).toEqual({
      workspaceId: null,
      projectId: null,
      sessionId: null,
    });
    expect(
      (out.writeReceipt as { projectId?: unknown }).projectId
    ).toBeUndefined();
  });
});

describe("a plan step the key may not file: the reply advises on its real limit", () => {
  it.each([
    [true, "Keep every step inside the spaces"],
    [false, "ask the person to allow it for this key"],
  ])("limited to spaces: %s", async (limited, advice) => {
    const { FencedPlanStepError } =
      await import("../../../services/capture-agent/fenced-capture-graph.js");
    h.submitResult = new FencedPlanStepError(
      { index: 0, op: "create_project", ref: "p" },
      "why.",
      limited
    );
    const result = await captureHandlers.synap_capture!(
      ctx({
        entities: [
          { ref: "a", profileSlug: "note", title: "A" },
          { ref: "b", profileSlug: "note", title: "B" },
        ],
        projects: [{ ref: "p", name: "P" }],
      })
    );
    const text = JSON.stringify(result.content);
    expect(text).toContain("why.");
    expect(text).toContain(advice);
    expect(text.includes("inside the spaces")).toBe(limited);
  });
});
