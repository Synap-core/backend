/**
 * An attachment sent INTO an import run is kept, never read and applied
 * outside the run's review, and a re-run of its bytes creates nothing
 * (findings 55b7a7b1, 6e48cee9; live verification 18 Dec: a .docx made 7
 * records at once, then 14 more on an unchanged re-run). Driven through the
 * REAL `capture.structure` procedure (harness of
 * `capture.file-media-type.test.ts`).
 */
import { beforeEach, describe, it, expect, vi } from "vitest";

const h = vi.hoisted(() => ({
  structure: vi.fn(),
  record: vi.fn(),
  runSession: vi.fn(async (): Promise<string | null> => null),
  isImportRun: vi.fn(async () => false),
  known: vi.fn(
    async (_input: Record<string, unknown>): Promise<unknown[]> => []
  ),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const emptyChain = (): unknown =>
    new Proxy(() => {}, {
      get: (_t, prop) =>
        prop === "then"
          ? (resolve: (rows: unknown[]) => void) => resolve([])
          : () => emptyChain(),
    });
  return {
    ...actual,
    getDb: async () => ({ select: () => emptyChain() }),
    ProfileResolutionService: class {
      async getAccessibleProfiles() {
        return [
          {
            id: "p-note",
            slug: "note",
            displayName: "Note",
            profileKind: "kind",
          },
          {
            id: "p-task",
            slug: "task",
            displayName: "Task",
            profileKind: "kind",
          },
          // A stale `project` profile row: listed, but reserved — never a kind.
          {
            id: "p-project",
            slug: "project",
            displayName: "Project",
            profileKind: "kind",
          },
          {
            id: "p-lead",
            slug: "crm-lead",
            displayName: "Lead",
            profileKind: "role",
          },
        ];
      }
      async getEffectiveLifecycles() {
        return new Map();
      }
      async getEffectiveProperties() {
        return [];
      }
    },
    resolveWorkspacePlacement: async () => ({
      candidates: [],
      rung: 6,
      workspaceId: null,
      reason: "no ontology signal",
      confidence: null,
    }),
    assembleStructureContext: async () => ({
      instructions: undefined,
      guidelines: [],
      guidelineStatus: "ok",
    }),
  };
});

vi.mock("../../utils/intelligence-routing.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveIntelligenceService: async () => ({
    client: { structure: h.structure },
  }),
}));
vi.mock("../../utils/is-structure-retry.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // One attempt: the retry policy is not under test, and its backoff is slow.
  callStructureWithRetry: async (call: () => Promise<unknown>) => ({
    result: await call(),
    attempts: 1,
    lastReason: undefined,
  }),
}));
vi.mock("@synap/search", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  searchService: { searchCollection: async () => ({ results: [] }) },
}));
vi.mock("../../services/routing-memory.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchRoutingMemory: async () => undefined,
}));
vi.mock("../../utils/relation-types.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listEffectiveRelationTypes: async () => [],
}));
vi.mock(
  "../../services/retrieval/hybrid-recall.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    embedQuery: async () => ({ embedding: null }),
  })
);
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));
vi.mock(
  "../../services/intake/record-structure-intake.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    recordStructureIntake: h.record,
  })
);

// The seams under test: the verified run, whether it is an import run, and
// the "already imported" ledger. Everything else is the real procedure.
vi.mock("../hub-protocol/_middleware/session.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveVerifiedSessionId: () => h.runSession(),
}));
vi.mock(
  "../../services/import/import-run-attachment.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    isImportRunSession: () => h.isImportRun(),
  })
);
vi.mock(
  "../../services/intake/known-source-hashes.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    findKnownSourceHashes: (input: Record<string, unknown>) => h.known(input),
    countRunFileSources: async () => ({ count: 0, containsHash: false }),
  })
);

import { captureRouter } from "../capture.js";

const RUN = "55555555-5555-4555-8555-555555555555";
const DOC = "66666666-6666-4666-8666-666666666666";

const caller = captureRouter.createCaller({
  authenticated: true,
  userId: "u-import-attachment",
  workspaceId: null,
  sessionId: RUN,
  agentUserId: null,
} as never);

const docx = () =>
  caller.structure({
    file: {
      content: Buffer.from("PK docx bytes: Coase, Pigou, Stigler").toString(
        "base64"
      ),
      mimeType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      filename: "Bulletin_Lantern_2003.docx",
      encoding: "base64",
    },
  }) as Promise<{
    degraded?: boolean;
    degradedReason?: string;
    proposals?: unknown[];
    alreadyImported?: { sessionId?: string | null; documentId?: string };
    extraction?: { degradedReason?: string; warnings?: string[] };
  }>;

beforeEach(() => {
  h.structure.mockReset().mockResolvedValue(null);
  h.record.mockReset().mockResolvedValue({
    sessionId: RUN,
    intake: {
      requestedSessionIgnored: false,
      degradedSourceKept: true,
      sourceDocumentIds: [DOC],
    },
  });
  h.runSession.mockReset().mockResolvedValue(RUN);
  h.isImportRun.mockReset().mockResolvedValue(true);
  h.known.mockReset().mockResolvedValue([]);
});

describe("capture.structure: an attachment sent into an import run (findings 55b7a7b1, 6e48cee9)", () => {
  it("is kept as the run's source and never read, so nothing can be applied outside the run's review", async () => {
    const out = await docx();
    expect(h.structure).not.toHaveBeenCalled();
    expect(out.degraded).toBe(true);
    expect(out.degradedReason).toBe("import_attachment_kept");
    expect(out.extraction?.degradedReason).toBe("import_attachment_kept");
    expect(out.extraction?.warnings).toHaveLength(1);
    expect(out.extraction?.warnings?.[0]).toMatch(
      /^Bulletin_Lantern_2003\.docx is an attachment of this import: it is kept as a file of the run and not read/
    );
    expect(out.extraction?.warnings?.[0]).toMatch(
      new RegExp(
        `The file itself is kept as this run's source \\(document ${DOC}\\)\\.$`
      )
    );
    // Staged as a degraded source, in the run.
    const recorded = h.record.mock.calls[0]?.[0] as {
      degraded?: { reason?: string };
    };
    expect(recorded.degraded?.reason).toBe("import_attachment_kept");
  });

  it("a re-run of the same bytes, kept by a live run, is already imported: nothing is read or kept again", async () => {
    h.known.mockResolvedValue([
      {
        hash: "x",
        sessionId: "earlier-run",
        documentId: DOC,
        status: "kept_unanalyzed",
        inEffect: true,
        workspaceId: null,
      },
    ]);
    const out = await docx();
    expect(out.alreadyImported).toMatchObject({
      sessionId: "earlier-run",
      documentId: DOC,
    });
    expect(h.structure).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
    expect(h.known.mock.calls[0]?.[0]).toMatchObject({ preferInEffect: true });
  });

  it("a kept copy whose run no longer stands is kept again in this run, not skipped", async () => {
    h.known.mockResolvedValue([
      {
        hash: "x",
        sessionId: "undone-run",
        documentId: DOC,
        status: "kept_unanalyzed",
        inEffect: false,
        workspaceId: null,
      },
    ]);
    const out = await docx();
    expect(out.alreadyImported).toBeUndefined();
    expect(out.degradedReason).toBe("import_attachment_kept");
  });

  it("outside an import run, a file is read as before, and a kept-only copy does not count as imported", async () => {
    h.isImportRun.mockResolvedValue(false);
    h.known.mockResolvedValue([
      {
        hash: "x",
        sessionId: "some-run",
        documentId: DOC,
        status: "kept_unanalyzed",
        inEffect: true,
        workspaceId: null,
      },
    ]);
    const out = await docx();
    expect(out.alreadyImported).toBeUndefined();
    expect(out.degradedReason).not.toBe("import_attachment_kept");
    expect(h.known.mock.calls[0]?.[0]).not.toHaveProperty("preferInEffect");
  });
});
