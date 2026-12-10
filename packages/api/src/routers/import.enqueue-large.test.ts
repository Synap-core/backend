/**
 * `import.enqueueLargeImport` over tRPC — the second send site of the
 * `import-corpus` queue (the Hub REST door is pinned in
 * rest/capture.enqueue-corpus.test.ts). Both must send with no retry and the
 * queue's own expiry: on pg-boss's 15-minute default, an analyze still running
 * was expired and delivered again, structuring the corpus twice at once.
 *
 * DB-free: the session helper and the queue are stubbed.
 */
import { describe, it, expect, vi } from "vitest";

const h = vi.hoisted(() => ({
  send: vi.fn(async () => "22222222-2222-4222-8222-222222222222"),
}));

vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../services/import/session.js", () => ({
  resolveImportSession: async () => ({
    sessionId: "00000000-0000-4000-8000-000000000001",
    sessionSource: "minted",
    requestedSessionIgnored: false,
  }),
}));
vi.mock("@synap/jobs", () => ({ getBoss: () => ({ send: h.send }) }));

import { importRouter } from "./import.js";
import type { Context } from "../types/context.js";

describe("import.enqueueLargeImport", () => {
  it("sends the corpus job with no retry and its own expiry", async () => {
    const caller = importRouter.createCaller({
      authenticated: true,
      userId: "person-1",
      workspaceId: null,
    } as unknown as Context);

    const res = await caller.enqueueLargeImport({
      source: "markdown",
      items: [{ path: "a.md", content: "Alice runs the Berlin office." }],
    });

    expect(res.queued).toBe(true);
    expect(h.send).toHaveBeenCalledTimes(1);
    const [queue, , options] = h.send.mock.calls[0] as unknown as [
      string,
      unknown,
      { retryLimit?: number; expireInSeconds?: number } | undefined,
    ];
    expect(queue).toBe("import-corpus");
    expect(options?.retryLimit).toBe(0);
    expect(options?.expireInSeconds).toBeGreaterThan(15 * 60);
  });
});
