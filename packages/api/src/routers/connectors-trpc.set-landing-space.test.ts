/**
 * `connectors.setLandingSpace` — choosing the space a declared record kind
 * lands in is a PERSON's act: an agent key is refused before anything is read
 * or written, a space id that is not a uuid never reaches the store (a stored
 * one would make the connection's intake invalid), and each refusal of the
 * service door keeps its own code.
 *
 * The service door is replaced by a recorder; its own behaviour (owner check,
 * declared key, writable space, kind in the space, the store's one write) is
 * pinned by `connection-intake.declared-record.test.ts`, the store's SQL by
 * `sync-state-store.pglite.test.ts`.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  set: vi.fn(),
}));

vi.mock(
  "../services/capabilities/connection-intake.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    setConnectionLandingSpace: h.set,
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

const SPACE = "11111111-1111-4111-8111-111111111111";
const INPUT = {
  connectionId: "conn-1",
  kind: "record.playlist",
  spaceId: SPACE,
};

beforeEach(() => {
  h.set.mockReset();
  h.set.mockResolvedValue({ ok: true, kind: INPUT.kind, spaceId: SPACE });
});

describe("connectors.setLandingSpace", () => {
  it("the person: the choice is sent for their own connection", async () => {
    await expect(caller().setLandingSpace(INPUT)).resolves.toEqual({
      kind: INPUT.kind,
      spaceId: SPACE,
    });
    expect(h.set).toHaveBeenCalledWith({ userId: "user-1", ...INPUT });
  });

  it("null clears the choice", async () => {
    h.set.mockResolvedValue({ ok: true, kind: INPUT.kind, spaceId: null });
    await expect(
      caller().setLandingSpace({ ...INPUT, spaceId: null })
    ).resolves.toEqual({ kind: INPUT.kind, spaceId: null });
    expect(h.set).toHaveBeenCalledWith({
      userId: "user-1",
      ...INPUT,
      spaceId: null,
    });
  });

  it("an agent key is refused before anything is read", async () => {
    await expect(
      caller({ agentUserId: "agent-1" }).setLandingSpace(INPUT)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller({ keyType: "is_internal" }).setLandingSpace(INPUT)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.set).not.toHaveBeenCalled();
  });

  it("each refusal keeps its code", async () => {
    const cases = [
      ["not_found", "NOT_FOUND"],
      ["unknown_kind", "BAD_REQUEST"],
      ["space_not_writable", "BAD_REQUEST"],
      ["kind_not_in_space", "BAD_REQUEST"],
    ] as const;
    for (const [reason, code] of cases) {
      h.set.mockResolvedValueOnce({ ok: false, reason, error: reason });
      await expect(caller().setLandingSpace(INPUT)).rejects.toMatchObject({
        code,
      });
    }
  });

  it("a space id that is not a uuid is refused at the door", async () => {
    await expect(
      caller().setLandingSpace({ ...INPUT, spaceId: "my space" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(h.set).not.toHaveBeenCalled();
  });
});
