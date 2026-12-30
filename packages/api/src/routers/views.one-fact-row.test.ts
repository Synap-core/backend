/**
 * A view's write lands ONE `events` row per fact, naming who made it.
 *
 * Live 17 Dec 2026 (dogfood of build 2b3f329b, view cf1c121a): every create
 * and rename of a view in a space landed TWO rows of one fact, the
 * repository's echo (its own id, `workspace_id` null) beside an audit row
 * under the owed id, both read as the person's write with no session,
 * though an agent key made them inside its session.
 *
 * The rule, through the real `views.create` / `views.update` /
 * `views.delete`: the repository
 * echo is appended under the OWED fact's id (the delivery adopts it as the
 * one row, `viewFactReceipt`), it and the owed fact carry the acting agent
 * and session from the caller context, and no second `.completed` row is
 * written by the audit log.
 *
 * Negative control: the echo built with no receipt (its own id), or the
 * audit row written again, turns the matching row red.
 *
 * Mocked: the DB (the stored view, the canvas document rows), the
 * repository (to read its receipt), the owe (to read its input), the audit
 * log (to see only the `.requested` row is written), the storage upload and
 * the session-artifact ledger.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const VIEW_ID = "00000000-0000-4000-8000-0000000000d1";
const USER = "user-1";
const AGENT = "c340f738-0000-4000-8000-000000000001";
const SESSION = "433f512b-5180-4afb-beac-49a443e0b756";
const WS = "808939d1-86b3-4c52-a153-ae06ece2c54e";

const h = vi.hoisted(() => ({
  viewRow: {} as Record<string, unknown>,
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  inserted: [] as Array<Record<string, unknown>>,
  artifact: vi.fn(),
  gate: vi.fn(),
  owed: [] as Array<Record<string, unknown>>,
  audit: vi.fn(),
}));

// A person's team role is not under test here: nobody's role says anything.
// The check is pinned in documents.team-role.pglite.test.ts.
vi.mock("../utils/team-role-write-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assertTeamRoleMayWrite: async () => undefined,
  teamRoleWriteDenial: async () => null,
}));
vi.mock("@synap-core/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap-core/core")>()),
  createLogger: () => ({
    warn: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  const fakeDb: Record<string, unknown> = {
    query: { views: { findFirst: vi.fn(async () => h.viewRow) } },
    transaction: async (fn: (tx: unknown) => unknown) => fn(fakeDb),
    // The canvas create's document and first version rows.
    insert: () => ({
      values: (v: Record<string, unknown>) => {
        h.inserted.push(v);
        return { returning: async () => [v] };
      },
    }),
    // A deleted view's copies are stopped with it: none here.
    update: () => ({
      set: () => ({ where: () => ({ returning: async () => [] }) }),
    }),
  };
  return {
    ...actual,
    db: fakeDb,
    getDb: vi.fn(async () => fakeDb),
    uploadDocumentVersionSnapshot: vi.fn(async () => ({
      contentPreview: "{}",
      storageUrl: "s3://v",
      storageKey: "v",
      size: 2,
      mimeType: "application/json",
      checksum: "c",
    })),
    ViewRepository: class {
      create = h.create;
      update = h.update;
      delete = h.remove;
    },
  };
});
vi.mock("@synap/storage", () => ({
  storage: {
    buildPath: vi.fn(() => "k"),
    upload: vi.fn(async () => ({ url: "s3://k", path: "k", size: 2 })),
  },
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  oweEvent: async (_tx: unknown, fact: Record<string, unknown>) => {
    h.owed.push(fact);
    return {
      id: (fact.id as string | undefined) ?? "owed-random",
      at: (fact.at as Date | undefined) ?? new Date(),
      type: "x",
      duplicate: false,
    };
  },
  dispatchOwed: async () => 1,
}));
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn(async () => false),
  getSyncGenerationState: vi.fn(async () => ({
    role: "primary",
    splitBrainDetected: false,
    generation: 0,
  })),
  invalidateSyncGenerationCache: vi.fn(),
}));
vi.mock("../utils/audit-log.js", () => ({ auditLog: h.audit }));
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/permission-check.js")>()),
  checkPermissionOrPropose: h.gate,
}));
vi.mock(
  "../services/focus-sessions/record-session-artifact.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../services/focus-sessions/record-session-artifact.js")
    >()),
    recordSessionArtifact: h.artifact,
  })
);
vi.mock("../utils/delete-document-and-blobs.js", () => ({
  deleteDocumentAndBlobs: vi.fn(async () => undefined),
}));

import { viewFactReceipt, viewsRouter } from "./views.js";

const caller = (extra: Record<string, unknown> = {}) =>
  viewsRouter.createCaller({
    authenticated: true,
    userId: USER,
    ...extra,
  } as never);

beforeEach(() => {
  // A personal view (no workspace): the access check is the owner match.
  h.viewRow = {
    id: VIEW_ID,
    workspaceId: null,
    userId: USER,
    type: "whiteboard",
    name: "[test] wave 2 view",
    config: {},
    query: null,
    metadata: {},
  };
  h.create.mockReset();
  h.create.mockImplementation(async (data: Record<string, unknown>) => data);
  h.inserted = [];
  h.artifact.mockReset();
  h.gate.mockReset();
  h.gate.mockResolvedValue({ granted: true });
  h.update.mockReset();
  h.update.mockResolvedValue({ id: VIEW_ID });
  h.remove.mockReset();
  h.remove.mockResolvedValue(undefined);
  h.owed = [];
  h.audit.mockReset();
  h.audit.mockResolvedValue({ id: "evt-1" });
});

/** The receipt the repository's echo was appended under (its last argument). */
const receiptOf = (fn: ReturnType<typeof vi.fn>) =>
  fn.mock.calls[0]!.at(-1) as Record<string, unknown> | undefined;
const completedAudits = () =>
  h.audit.mock.calls.filter(
    ([o]) => (o as { phase?: string }).phase === "completed"
  );

describe("a view's fact is ONE events row, the echo, naming the agent and its session", () => {
  it.each([
    [
      "update (rename)",
      () =>
        caller({ agentUserId: AGENT, sessionId: SESSION }).update({
          id: VIEW_ID,
          name: "Renamed",
        }),
      () => h.update,
    ],
    [
      "delete",
      () =>
        caller({ agentUserId: AGENT, sessionId: SESSION }).delete({
          id: VIEW_ID,
        }),
      () => h.remove,
    ],
  ])(
    "%s: the echo carries the owed id, the agent and the session; no audit row",
    async (_name, run, repo) => {
      await run();
      const receipt = receiptOf(repo());
      expect(receipt).toMatchObject({ agentUserId: AGENT, sessionId: SESSION });
      expect(h.owed).toHaveLength(1);
      // The SAME id and time: the delivery adopts the echo as the one row.
      expect(h.owed[0]).toMatchObject({
        id: receipt!.id,
        at: receipt!.at,
        agentUserId: AGENT,
        sessionId: SESSION,
      });
      expect(completedAudits()).toEqual([]);
    }
  );

  it("create (a canvas view in a space): the echo carries the owed id, the space, the agent, the session and the request's correlation; the view row carries its document; no audit .completed row", async () => {
    const res = await caller({
      agentUserId: AGENT,
      sessionId: SESSION,
    }).create({
      workspaceId: WS,
      name: "[test] wave 2 board",
      type: "whiteboard",
    });
    expect(res).toMatchObject({ status: "created" });
    expect(h.create).toHaveBeenCalledTimes(1);
    const receipt = receiptOf(h.create);
    expect(receipt).toMatchObject({
      workspaceId: WS,
      agentUserId: AGENT,
      sessionId: SESSION,
    });
    // The correlation is the request's, the one its `.requested` row named.
    const [requested] = h.audit.mock.calls.map(
      ([o]) => o as Record<string, unknown>
    );
    expect(requested).toMatchObject({ phase: "requested" });
    expect(receipt!.correlationId).toBe(requested!.correlationId);
    expect(receipt!.correlationId).toMatch(/^[0-9a-f-]{36}$/);
    // The document id the removed audit row carried rides on the echo's
    // data: the view row it echoes, the same id the door returns.
    const docId = (res as { documentId: string | null }).documentId;
    expect(docId).toMatch(/^[0-9a-f-]{36}$/);
    expect(h.create.mock.calls[0]![0]).toMatchObject({ documentId: docId });
    expect(h.inserted[0]).toMatchObject({ id: docId });
    // ONE owed fact, under the echo's id and time, naming the agent and
    // session; no second `.completed` row.
    expect(h.owed).toHaveLength(1);
    expect(h.owed[0]).toMatchObject({
      id: receipt!.id,
      at: receipt!.at,
      agentUserId: AGENT,
      sessionId: SESSION,
      workspaceId: WS,
    });
    expect(completedAudits()).toEqual([]);
  });

  it("CONTROL: a person's write names no agent and no session", async () => {
    await caller().update({ id: VIEW_ID, name: "Renamed" });
    expect(receiptOf(h.update)).toMatchObject({
      agentUserId: null,
      sessionId: null,
    });
    expect(completedAudits()).toEqual([]);
  });

  it("the receipt carries the view's space onto the row's column", () => {
    const r = viewFactReceipt({ agentUserId: AGENT, sessionId: SESSION }, WS);
    expect(r).toMatchObject({
      workspaceId: WS,
      agentUserId: AGENT,
      sessionId: SESSION,
    });
    expect(r.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(viewFactReceipt({}, null)).toMatchObject({
      workspaceId: null,
      agentUserId: null,
      sessionId: null,
    });
  });
});
