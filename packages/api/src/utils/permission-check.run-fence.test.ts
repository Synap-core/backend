/**
 * THE RUN FENCE at the governance gate (0510, plan d8d386c6 item 1): a worker's
 * run that was replaced writes nothing through `checkPermissionOrPropose`,
 * executed or proposed: the gate throws `RUN_SUPERSEDED` (409) before it
 * decides anything. The gate is the one write door every AI write shares, so
 * a door the MCP and Hub door checks do not see (a future third door) is
 * still refused here.
 *
 * The fence READ is stubbed (proved on PGlite in
 * `services/focus-sessions/__tests__/run-fence.pglite.test.ts`); the gate is
 * real.
 *
 * Rules out: a gate that files a proposal (or executes) for a replaced run.
 */
import { describe, it, expect, vi } from "vitest";

const h = vi.hoisted(() => ({ fenced: true }));

vi.mock("../services/focus-sessions/run-fence.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../services/focus-sessions/run-fence.js")
    >();
  return {
    ...actual,
    assertRunNotFenced: vi.fn(async () => {
      if (h.fenced)
        throw new actual.RunSupersededError({
          at: "2026-12-11T14:02:00.000Z",
          by: "handoff",
          kind: "handoff",
          epoch: 2,
          computer: null,
        });
    }),
  };
});
// Nothing past the fence may reach the database in the refused case: every
// handle throws, so a gate that went on would fail with ANOTHER error.
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: new Proxy(
    {},
    {
      get: () => {
        throw new Error("the gate reached the database");
      },
    }
  ),
}));

import { checkPermissionOrPropose } from "./permission-check.js";
import { assertRunNotFenced } from "../services/focus-sessions/run-fence.js";

describe("governance gate: the run fence", () => {
  it("a replaced run's write is refused RUN_SUPERSEDED (409) before anything is decided or filed", async () => {
    await expect(
      checkPermissionOrPropose({
        userId: "user-1",
        subjectType: "entity",
        action: "create",
        data: { title: "x" },
        source: "ai",
      } as never)
    ).rejects.toMatchObject({
      code: "RUN_SUPERSEDED",
      statusCode: 409,
      context: { by: "handoff", epoch: 2 },
    });
    expect(vi.mocked(assertRunNotFenced)).toHaveBeenCalledTimes(1);
  });
});
