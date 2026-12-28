/**
 * An account act whose audit row could not be written is a server fault the
 * pod's admins can read, and the act's answer still goes out.
 *
 * NEGATIVE CONTROL: drop the `recordServerFault` call and the first case fails.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MiddlewareHandler } from "hono";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  return {
    append: vi.fn(async (_event: unknown) => ({})),
    recordServerFault: vi.fn(async (_fault: unknown) => true),
  };
});

vi.mock("@synap/api", () => ({
  appSessionMiddleware: (): MiddlewareHandler => async (_c, next) => next(),
  refuseGuestSession: (async (_c, next) => next()) as MiddlewareHandler,
  isPodAdmin: async () => true,
  describeFault: (err: Error) => ({ name: err.name, message: err.message }),
  recordServerFault: h.recordServerFault,
}));
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/database")>()),
  EventRepository: class {
    append = h.append;
  },
}));

const { audit } = await import("./account-recovery-deps.js");

const entry = { userId: "owner", change: "backup.recovery_kit_downloaded" };

beforeEach(() => vi.clearAllMocks());

describe("the account audit row", () => {
  it("that cannot be written becomes a server fault naming the act, and never throws", async () => {
    h.append.mockRejectedValueOnce(new Error("events unavailable"));
    await expect(audit(entry)).resolves.toBeUndefined();
    expect(h.recordServerFault).toHaveBeenCalledTimes(1);
    expect(h.recordServerFault.mock.calls[0]![0]).toMatchObject({
      path: "/audit/backup.recovery_kit_downloaded",
      userId: "owner",
      fault: { message: "events unavailable" },
    });
  });

  it("that is written raises none", async () => {
    await audit(entry);
    expect(h.append).toHaveBeenCalledTimes(1);
    expect(h.recordServerFault).not.toHaveBeenCalled();
  });
});
