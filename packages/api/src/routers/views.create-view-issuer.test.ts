/**
 * `views.create` from a FRAMED VIEW (frame contract 76: the command bar makes
 * a view, `create_view`). The host stamps the view's identity (`viewContext`);
 * the door resolves its trust from the pod's own rows (`resolveViewTrust`),
 * never from the call, as `library.add` does.
 *
 * Rows, each ruling out a wrong outcome:
 *  - an untrusted view is FORBIDDEN before the governance gate is reached and
 *    before anything is audited or stored (rules out "a cell makes a view as
 *    the person"), in a space AND on a pod-wide page (a pod-wide view skips
 *    the gate, so only this check holds there);
 *  - a trusted view goes on to the door's own gate, and its trust was
 *    resolved for THAT view, for the caller, in the space the call names
 *    (rules out "trust read from the call"); the stamp never reaches the
 *    gate's data;
 *  - no view, no trust check (rules out "the person's own create now asks").
 *
 * Mocked: the DB, the gate (to see whether it was reached) and the audit log.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const WORKSPACE = "00000000-0000-4000-8000-0000000000e1";
const VIEW = { typeKey: "cell:synap-renderers:command-bar" };

const h = vi.hoisted(() => ({
  gate: vi.fn(),
  audit: vi.fn(),
  resolveViewTrust: vi.fn(),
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
  const fakeDb = {};
  return { ...actual, db: fakeDb, getDb: vi.fn(async () => fakeDb) };
});
vi.mock("@synap/storage", () => ({
  storage: { buildPath: vi.fn(), upload: vi.fn() },
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  oweEvent: async () => ({
    id: "owed-1",
    at: new Date(),
    type: "x",
    duplicate: false,
  }),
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
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/permission-check.js")>()),
  checkPermissionOrPropose: h.gate,
}));
vi.mock("../utils/audit-log.js", () => ({ auditLog: h.audit }));
vi.mock("../services/view-trust-service.js", () => ({
  resolveViewTrust: h.resolveViewTrust,
}));

import { UNTRUSTED_VIEW_CREATE_VIEW, viewsRouter } from "./views.js";

function caller(workspaceId: string | null = WORKSPACE) {
  return viewsRouter.createCaller({
    authenticated: true,
    userId: "user-1",
    workspaceId,
  } as never);
}

const NEW_WHITEBOARD = {
  workspaceId: WORKSPACE,
  name: "Whiteboard",
  type: "whiteboard",
};

beforeEach(() => {
  vi.clearAllMocks();
  h.audit.mockResolvedValue({ id: "evt-1" });
  h.gate.mockResolvedValue({ proposalId: "proposal-1" });
  h.resolveViewTrust.mockResolvedValue({ kind: "view", trusted: false });
});

describe("views.create from a framed view", () => {
  it("an untrusted view is refused before the gate, the audit or any write", async () => {
    await expect(
      caller().create({ ...NEW_WHITEBOARD, viewContext: VIEW })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: UNTRUSTED_VIEW_CREATE_VIEW,
    });
    expect(h.gate).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("an untrusted view is refused on a pod-wide page too, where the gate is never reached", async () => {
    await expect(
      caller(null).create({
        name: "Whiteboard",
        type: "whiteboard",
        viewContext: VIEW,
      })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: UNTRUSTED_VIEW_CREATE_VIEW,
    });
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("a trusted view reaches the gate; its trust is resolved for that view, the caller and the call's space, and the stamp never reaches the gate's data", async () => {
    h.resolveViewTrust.mockResolvedValue({ kind: "view", trusted: true });
    const result = await caller().create({
      ...NEW_WHITEBOARD,
      viewContext: VIEW,
    });
    expect(h.resolveViewTrust).toHaveBeenCalledWith(VIEW, "user-1", WORKSPACE);
    expect(h.gate).toHaveBeenCalledTimes(1);
    expect(h.gate.mock.calls[0]![0].data).not.toHaveProperty("viewContext");
    // The gate here files a proposal: the door answers it as such.
    expect(result).toMatchObject({ status: "proposed" });
  });

  it("with no view there is no trust check: a person's own create is as before", async () => {
    await caller().create(NEW_WHITEBOARD);
    expect(h.resolveViewTrust).not.toHaveBeenCalled();
    expect(h.gate).toHaveBeenCalledTimes(1);
  });

  // Reverting line: views.create
  // `const initialContent = boardWithoutRecordCopies(input.initialContent)`.
  it("a seed's cards are filed for review without their copy of the record", async () => {
    const seed = (properties: object) => ({
      version: 1,
      category: "canvas",
      store: {
        "shape:card": {
          type: "entityCard",
          props: { entityId: "e-1", title: "Ana", properties },
        },
      },
    });
    await caller().create({
      ...NEW_WHITEBOARD,
      initialContent: seed({ note: "secret" }),
    });
    expect(h.gate.mock.calls[0]![0].data.initialContent).toEqual(seed({}));
  });
});
