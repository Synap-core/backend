/**
 * The Postgres identity lock, on the real database: two sections on one value
 * run one after the other, two on different values side by side. Uses
 * advisory locks only, no table.
 */
import { describe, expect, it } from "vitest";
import { postgresIdentityLock } from "./postgres-identity-lock.js";

async function overlap(a: string, b: string): Promise<boolean> {
  let inside = 0;
  let together = false;
  const section = async () => {
    inside++;
    together ||= inside > 1;
    await new Promise((resolve) => setTimeout(resolve, 150));
    inside--;
  };
  await Promise.all([
    postgresIdentityLock([a], section),
    postgresIdentityLock([b], section),
  ]);
  return together;
}

describe("postgresIdentityLock", () => {
  it("serialises one value", async () => {
    expect(await overlap("lock-test one", "lock-test one")).toBe(false);
  });

  it("lets two values run together", async () => {
    expect(await overlap("lock-test two", "lock-test three")).toBe(true);
  });
});
