/**
 * `documents.create` from a FRAMED VIEW (frame contract 74: the command bar
 * makes a document, `create_document`). The host stamps the view's identity
 * (`viewContext`); the door resolves its trust from the pod's own rows
 * (`resolveViewTrust`), never from the call, as `library.add` does.
 *
 * Rows, each ruling out a wrong outcome:
 *  - an untrusted view is FORBIDDEN before anything is placed or stored
 *    (rules out "a cell makes a document as the person"): placement, and so
 *    every write after it, is never reached;
 *  - a trusted view goes on to the door's own work, and its trust was
 *    resolved for THAT view, for the caller, in the caller's space (rules out
 *    "trust read from the call");
 *  - no view, no trust check (rules out "the person's own create now asks");
 *  - a title is optional: a call with none passes the input check (the door
 *    names it, as the upload door does).
 *
 * Stubbed: the middlewares (own suites), the membership rows the space gate
 * reads (the caller is a member), and the placement step, which throws a
 * sentinel so "the door went past the trust check" is seen without storing
 * anything (the create itself has its own suites).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  placed: vi.fn(),
  resolveViewTrust: vi.fn(),
}));

vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: {
    query: {
      workspaceMembers: { findFirst: async () => ({ role: "owner" }) },
      workspaces: { findFirst: async () => ({ archivedAt: null }) },
    },
  },
  resolveWorkspacePlacement: async (...args: unknown[]) => {
    h.placed(...args);
    throw new Error("PLACEMENT_REACHED");
  },
}));
vi.mock("../services/view-trust-service.js", () => ({
  resolveViewTrust: h.resolveViewTrust,
}));

import {
  UNTRUSTED_VIEW_CREATE_DOCUMENT,
  documentsRouter,
} from "./documents.js";
import type { Context } from "../types/context.js";

const WS = "33333333-3333-4333-8333-333333333333";
const VIEW = { typeKey: "cell:synap-renderers:command-bar" };

function caller() {
  return documentsRouter.createCaller({
    authenticated: true,
    userId: "person-1",
    workspaceId: WS,
  } as unknown as Context);
}

beforeEach(() => {
  vi.clearAllMocks();
  h.resolveViewTrust.mockResolvedValue({ kind: "view", trusted: false });
});

describe("documents.create from a framed view", () => {
  it("an untrusted view is refused, and nothing is placed or stored", async () => {
    await expect(
      caller().create({ title: "Notes", viewContext: VIEW })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: UNTRUSTED_VIEW_CREATE_DOCUMENT,
    });
    expect(h.placed).not.toHaveBeenCalled();
  });

  it("a trusted view goes on to the create; its trust is resolved for that view, the caller and the caller's space", async () => {
    h.resolveViewTrust.mockResolvedValue({ kind: "view", trusted: true });
    await expect(
      caller().create({ title: "Notes", viewContext: VIEW })
    ).rejects.toThrow("PLACEMENT_REACHED");
    expect(h.resolveViewTrust).toHaveBeenCalledWith(VIEW, "person-1", WS);
    expect(h.placed).toHaveBeenCalledTimes(1);
  });

  it("with no view there is no trust check: a person's own create is as before", async () => {
    await expect(caller().create({ title: "Notes" })).rejects.toThrow(
      "PLACEMENT_REACHED"
    );
    expect(h.resolveViewTrust).not.toHaveBeenCalled();
  });

  it("a title is optional: a create with none is not refused as input", async () => {
    h.resolveViewTrust.mockResolvedValue({ kind: "view", trusted: true });
    await expect(caller().create({ viewContext: VIEW })).rejects.toThrow(
      "PLACEMENT_REACHED"
    );
  });
});
