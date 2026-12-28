/**
 * An account hint is read as an email in one pass over a bounded length, so a
 * very long hint never holds the event loop, and an ordinary address is still
 * recognised.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return { ...actual, db: {} };
});

import { isEmailShaped } from "./list-sources.js";

// Generous for a cold CI runner.
const BUDGET_MS = 1000;

describe("an account hint is read as an email in linear time", () => {
  it("reads a very long hint within the budget", () => {
    const hint = `a@${".".repeat(200_000)}@`;
    const started = performance.now();
    expect(isEmailShaped(hint)).toBe(false);
    expect(performance.now() - started).toBeLessThan(BUDGET_MS);
  });

  it("still tells an address from a broker id", () => {
    expect(isEmailShaped("ana@example.com")).toBe(true);
    expect(isEmailShaped("ana.b+tag@mail.example.co.uk")).toBe(true);
    expect(isEmailShaped("ana@example")).toBe(false);
    expect(isEmailShaped("ana@example.")).toBe(false);
    expect(isEmailShaped("@example.com")).toBe(false);
    expect(isEmailShaped("ana@@example.com")).toBe(false);
    expect(isEmailShaped("ana b@example.com")).toBe(false);
    expect(isEmailShaped("3f2c9a1e-conn-id")).toBe(false);
  });
});
