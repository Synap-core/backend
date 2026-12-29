/**
 * A captured image is read by its BYTES (finding be596c79), driven through the
 * REAL `capture.structure` procedure (harness of
 * `capture.degraded-kind-hint.test.ts`):
 *  - an AVIF named `.png` is never sent to the image model (every provider
 *    refused it as image/png, and the person was told of an outage): the
 *    reading step is skipped with its reason, the file kept as AVIF;
 *  - a PNG named `.jpg` reaches the model as image/png.
 */
import { beforeEach, describe, it, expect, vi } from "vitest";

const h = vi.hoisted(() => ({
  structure: vi.fn(),
  record: vi.fn(),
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

import { captureRouter } from "../capture.js";
import { png } from "../../services/media-copy/__tests__/fixtures.js";

const caller = captureRouter.createCaller({
  authenticated: true,
  userId: "u-file-media",
  workspaceId: null,
  sessionId: null,
  agentUserId: null,
} as never);

/** The measured file's head: an ISO-BMFF box, major brand avif. */
function avif(): Uint8Array {
  const b = new Uint8Array(64);
  new DataView(b.buffer).setUint32(0, 28);
  b.set(new TextEncoder().encode("ftypavif\0\0\0\0mif1miafMA1B"), 4);
  return b;
}
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

beforeEach(() => {
  h.structure.mockReset().mockResolvedValue(null);
  h.record.mockReset().mockResolvedValue({
    sessionId: "33333333-3333-4333-8333-333333333333",
    intake: { requestedSessionIgnored: false },
  });
});

describe("capture.structure: a file's type is its bytes'", () => {
  it("an AVIF named .png is not sent to be read: its reason is said, the file kept as AVIF", async () => {
    const out = (await caller.structure({
      file: {
        content: b64(avif()),
        mimeType: "image/png",
        filename: "trailmateTech.png",
        encoding: "base64",
      },
    })) as {
      degraded?: boolean;
      degradedReason?: string;
      extraction?: { degradedReason?: string; warnings?: string[] };
    };
    expect(h.structure).not.toHaveBeenCalled();
    expect(out.degraded).toBe(true);
    expect(out.degradedReason).toBe("image_format_not_read");
    expect(out.extraction?.degradedReason).toBe("image_format_not_read");
    expect(out.extraction?.warnings?.[0]).toMatch(
      /trailmateTech\.png is an AVIF image/
    );
    // The kept source carries the true type.
    const recorded = h.record.mock.calls[0]?.[0] as {
      source: { file?: { mimeType: string } };
    };
    expect(recorded.source.file?.mimeType).toBe("image/avif");
  });

  it("says the AVIF file is kept only when the run kept it (finding be596c79, round 16)", async () => {
    const send = () =>
      caller.structure({
        file: {
          content: b64(avif()),
          mimeType: "image/png",
          filename: "trailmateTech.png",
          encoding: "base64",
        },
      }) as Promise<{ extraction?: { warnings?: string[] } }>;
    h.record.mockResolvedValueOnce({
      sessionId: "33333333-3333-4333-8333-333333333333",
      intake: {
        requestedSessionIgnored: false,
        degradedSourceKept: true,
        sourceDocumentIds: ["44444444-4444-4444-8444-444444444444"],
      },
    });
    const kept = await send();
    expect(kept.extraction?.warnings).toHaveLength(1);
    expect(kept.extraction?.warnings?.[0]).toMatch(
      /The file itself is kept as this run's source \(document 44444444-4444-4444-8444-444444444444\)\.$/
    );
    h.record.mockResolvedValueOnce({
      sessionId: "33333333-3333-4333-8333-333333333333",
      intake: {
        requestedSessionIgnored: false,
        degradedSourceKept: false,
        sourceDocumentIds: [],
      },
    });
    const lost = await send();
    expect(lost.extraction?.warnings?.[0]).toMatch(
      /The file itself could not be kept: send it again\.$/
    );
    expect(lost.extraction?.warnings?.[0]).not.toMatch(/is kept/);
  });

  it("a PNG named .jpg reaches the image model as image/png", async () => {
    await caller.structure({
      file: {
        content: b64(png(8, 8)),
        mimeType: "image/jpeg",
        filename: "photo.jpg",
        encoding: "base64",
      },
    });
    expect(h.structure).toHaveBeenCalledTimes(1);
    const sent = h.structure.mock.calls[0]?.[0] as {
      file?: { mimeType: string };
    };
    expect(sent.file?.mimeType).toBe("image/png");
  });
});
