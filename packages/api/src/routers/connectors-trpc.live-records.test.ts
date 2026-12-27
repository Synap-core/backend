/**
 * `connectors.liveRecords`: reading a live source is a PERSON's act. An agent,
 * an API key, a Hub key or no session is refused before anything is read (the
 * service forbids giving its content to an AI). The service door is replaced by
 * a recorder (its behaviour is pinned by `connection-live.test.ts`).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({ read: vi.fn() }));

vi.mock(
  "../services/capabilities/connection-live.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    readConnectionLive: h.read,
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

const INPUT = { connectionId: "conn-1", kind: "record.playlist" };

beforeEach(() => {
  h.read.mockReset();
  h.read.mockResolvedValue({ ok: true, items: [], nextCursor: null });
});

describe("connectors.liveRecords", () => {
  it("the person: the page, for their own connection", async () => {
    await expect(caller().liveRecords(INPUT)).resolves.toEqual({
      status: "ok",
      items: [],
      nextCursor: null,
    });
    expect(h.read).toHaveBeenCalledWith({ userId: "user-1", ...INPUT });
  });

  it.each([
    ["an agent", { session: { id: "s1" }, agentUserId: "agent-1" }],
    ["an API key", { session: { id: "s1" }, keyType: "api" }],
    ["a Hub key", { session: { id: "s1" }, isHubProtocol: true }],
    ["no session", {}],
  ])("%s is refused (FORBIDDEN) and nothing is read", async (_n, ctx) => {
    await expect(caller(ctx).liveRecords(INPUT)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(h.read).not.toHaveBeenCalled();
  });

  it("a failed read answers as a failure with its remedy, never an empty list", async () => {
    h.read.mockResolvedValue({
      ok: false,
      reason: "failed",
      failure: { errorClass: "rate_limited", remedy: "wait" },
    });
    await expect(caller().liveRecords(INPUT)).resolves.toEqual({
      status: "failed",
      failure: { errorClass: "rate_limited", remedy: "wait" },
    });
  });

  it.each([
    ["not_found", "NOT_FOUND"],
    ["paused", "PRECONDITION_FAILED"],
    ["not_live", "BAD_REQUEST"],
    ["invalid", "BAD_REQUEST"],
  ])("%s -> %s", async (reason, code) => {
    h.read.mockResolvedValue({ ok: false, reason, error: "x" });
    await expect(caller().liveRecords(INPUT)).rejects.toMatchObject({ code });
  });
});
