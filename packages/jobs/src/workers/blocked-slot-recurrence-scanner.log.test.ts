/**
 * What the scan LOGS when filing a cluster fails: who and which typed reason,
 * never the line the block carried. Apart from the pure tests because it
 * replaces the database and the logger.
 */
import { describe, it, expect, vi } from "vitest";

const h = vi.hoisted(() => ({ logged: [] as unknown[][] }));

vi.mock("@synap-core/core", async (importOriginal) => {
  const log = (...args: unknown[]) => void h.logged.push(args);
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    createLogger: () => ({ info: log, warn: log, error: log, debug: log }),
  };
});

vi.mock("@synap/database", async (importOriginal) => {
  const none = Object.assign(Promise.resolve([]), { limit: async () => [] });
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    db: {
      execute: async () =>
        ["s1", "s2", "s3"].map((session_id) => ({
          session_id,
          user_id: "u1",
          workspace_id: "ws1",
          blocked_reason: "credential",
          why: "Ben's own bank login",
          label: "Pay the invoice",
          owed_since: "2026-09-01T00:00:00.000Z",
        })),
      select: () => ({ from: () => ({ where: () => none }) }),
    },
    insertPendingProposal: async () => {
      throw new Error("the database is away");
    },
  };
});

import { handleBlockedSlotRecurrenceScan } from "./blocked-slot-recurrence-scanner.js";

describe("a cluster that could not be filed", () => {
  it("is logged by person and typed reason, without the block's words", async () => {
    await handleBlockedSlotRecurrenceScan();
    expect(h.logged).toContainEqual([
      expect.objectContaining({ userId: "u1", blockedReason: "credential" }),
      expect.stringContaining("failed for cluster"),
    ]);
    const said = JSON.stringify(h.logged).toLowerCase();
    expect(said).not.toContain("bank login");
    expect(said).not.toContain("invoice");
  });
});
