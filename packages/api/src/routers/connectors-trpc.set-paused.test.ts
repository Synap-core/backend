/**
 * `connectors.setPaused`: pausing a source is a PERSON's act. An agent or an
 * API key is refused before anything is read or written; another person's
 * connection is NOT_FOUND. The service door is replaced by a recorder (its
 * behaviour is pinned by `connection-intake.set-paused.test.ts`).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({ set: vi.fn() }));

vi.mock(
  "../services/capabilities/connection-intake.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    setConnectionPaused: h.set,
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

const person = { session: { id: "s1" } };
const caller = (extra: Record<string, unknown> = person) =>
  connectorsRouter.createCaller({
    authenticated: true,
    userId: "user-1",
    ...extra,
  } as unknown as Context);

const INPUT = { connectionId: "conn-1", paused: true };

beforeEach(() => {
  h.set.mockReset();
  h.set.mockResolvedValue({ ok: true, paused: true });
});

describe("connectors.setPaused", () => {
  it("the person: sent for their own connection", async () => {
    await expect(caller().setPaused(INPUT)).resolves.toEqual({ paused: true });
    expect(h.set).toHaveBeenCalledWith({ userId: "user-1", ...INPUT });
  });

  it.each([
    ["an agent", { session: { id: "s1" }, agentUserId: "agent-1" }],
    ["an API key", { session: { id: "s1" }, keyType: "api" }],
    ["a Hub key", { session: { id: "s1" }, isHubProtocol: true }],
    ["no session", {}],
  ])("%s is refused (FORBIDDEN) and nothing is written", async (_n, ctx) => {
    await expect(caller(ctx).setPaused(INPUT)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(h.set).not.toHaveBeenCalled();
  });

  it("another person's connection is NOT_FOUND", async () => {
    h.set.mockResolvedValue({
      ok: false,
      reason: "not_found",
      error: "Connection not found",
    });
    await expect(caller().setPaused(INPUT)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});
