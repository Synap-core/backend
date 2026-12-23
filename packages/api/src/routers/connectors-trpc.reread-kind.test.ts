/**
 * `connectors.rereadKind` — "bring in again from a date" is a PERSON's act
 * (Sources wave 9783abbc S-B): an agent key is refused before anything is
 * read or moved, and each refusal of the service door keeps its own code.
 *
 * The service door is replaced by a recorder; its own behaviour (owner check,
 * the window, the store's one door, the queue) is pinned by
 * `connection-intake.reread.test.ts`, the store's SQL by
 * `sync-state-store.pglite.test.ts`.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  reread: vi.fn(),
}));

vi.mock(
  "../services/capabilities/connection-intake.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    rereadConnectionKind: h.reread,
  })
);

vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});

vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

import { connectorsRouter } from "./connectors-trpc.js";
import type { Context } from "../types/context.js";

const caller = (extra: Record<string, unknown> = {}) =>
  connectorsRouter.createCaller({
    authenticated: true,
    userId: "user-1",
    ...extra,
  } as unknown as Context);

const INPUT = {
  connectionId: "conn-1",
  kind: "email.thread",
  since: "2026-12-17T00:00:00.000Z",
};

beforeEach(() => {
  h.reread.mockReset();
  h.reread.mockResolvedValue({
    ok: true,
    kind: "email.thread",
    since: INPUT.since,
    queued: true,
  });
});

describe("connectors.rereadKind", () => {
  it("the person: their own connection is moved back and synced", async () => {
    await expect(caller().rereadKind(INPUT)).resolves.toEqual({
      kind: "email.thread",
      since: INPUT.since,
      queued: true,
    });
    expect(h.reread).toHaveBeenCalledWith({
      userId: "user-1",
      connectionId: "conn-1",
      kind: "email.thread",
      since: new Date(INPUT.since),
    });
  });

  it("an agent key is refused before anything is read", async () => {
    await expect(
      caller({ agentUserId: "agent-1" }).rereadKind(INPUT)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller({ keyType: "is_internal" }).rereadKind(INPUT)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.reread).not.toHaveBeenCalled();
  });

  it("each refusal keeps its code", async () => {
    const cases = [
      ["not_found", "NOT_FOUND"],
      ["invalid_since", "BAD_REQUEST"],
      ["never_ran", "BAD_REQUEST"],
      ["awaiting_review", "PRECONDITION_FAILED"],
      ["busy", "CONFLICT"],
    ] as const;
    for (const [reason, code] of cases) {
      h.reread.mockResolvedValueOnce({ ok: false, reason, error: reason });
      await expect(caller().rereadKind(INPUT)).rejects.toMatchObject({ code });
    }
  });

  it("a date that is not one is refused at the door", async () => {
    await expect(
      caller().rereadKind({ ...INPUT, since: "last week" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(h.reread).not.toHaveBeenCalled();
  });
});
