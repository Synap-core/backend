/**
 * `library.add` from a FRAMED VIEW (frame contract 68: the command bar keeps a
 * pasted link, `keep_link`). The host stamps the view's identity
 * (`viewContext`); the door resolves its trust from the pod's own rows
 * (`resolveViewTrust`), never from the call, as `capture.submit` does.
 *
 * Rows, each ruling out a wrong outcome:
 *  - an untrusted view is FORBIDDEN before anything is stored (rules out "a
 *    cell keeps a link as the person"): `addToLibrary` never runs;
 *  - a trusted view's link is kept, and the trust was resolved for THAT view,
 *    for the caller, in the caller's space (rules out "trust read from the
 *    call"); `viewContext` never reaches the service;
 *  - no view, no trust check (rules out "the person's own keep now asks");
 *  - an agent key with a view is still refused as an agent, first.
 *
 * Stubbed: the services (own suites), the middlewares (own suites) and the
 * membership rows the space gate reads (the caller is a member).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  added: [] as unknown[],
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
}));
vi.mock("../services/library/add.js", () => ({
  addToLibrary: async (args: { request: unknown }) => {
    h.added.push(args.request);
    return {
      runId: "r",
      staged: [{ itemId: "item-1", deduplicated: false }],
      refused: [],
    };
  },
  startKeptItemReads: async () => undefined,
}));
vi.mock("../services/view-trust-service.js", () => ({
  resolveViewTrust: h.resolveViewTrust,
}));

import { UNTRUSTED_VIEW_KEEP_LINK, libraryRouter } from "./library.js";
import type { Context } from "../types/context.js";

const WS = "33333333-3333-4333-8333-333333333333";
const VIEW = { typeKey: "cell:synap-renderers:command-bar" };
const LINK = {
  items: [{ kind: "url" as const, url: "https://example.com/a" }],
};

function caller(extra: Record<string, unknown> = {}) {
  return libraryRouter.createCaller({
    authenticated: true,
    userId: "person-1",
    workspaceId: WS,
    ...extra,
  } as unknown as Context);
}

beforeEach(() => {
  vi.clearAllMocks();
  h.added.length = 0;
  h.resolveViewTrust.mockResolvedValue({ kind: "view", trusted: false });
});

describe("library.add from a framed view", () => {
  it("an untrusted view is refused, and nothing is stored", async () => {
    await expect(
      caller().add({ ...LINK, viewContext: VIEW })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: UNTRUSTED_VIEW_KEEP_LINK,
    });
    expect(h.added).toEqual([]);
  });

  it("a trusted view's link is kept; its trust is resolved for that view, the caller and the caller's space, and the stamp never reaches the service", async () => {
    h.resolveViewTrust.mockResolvedValue({ kind: "view", trusted: true });
    const res = await caller().add({ ...LINK, viewContext: VIEW });
    expect(h.resolveViewTrust).toHaveBeenCalledWith(VIEW, "person-1", WS);
    expect(res.staged).toEqual([{ itemId: "item-1", deduplicated: false }]);
    expect(h.added).toEqual([LINK]);
  });

  it("with no view there is no trust check: a person's own keep is as before", async () => {
    await caller().add(LINK);
    expect(h.resolveViewTrust).not.toHaveBeenCalled();
    expect(h.added).toEqual([LINK]);
  });

  it("an agent key is refused as an agent before the view is read", async () => {
    await expect(
      caller({ agentUserId: "agent-1" }).add({ ...LINK, viewContext: VIEW })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.resolveViewTrust).not.toHaveBeenCalled();
    expect(h.added).toEqual([]);
  });
});
