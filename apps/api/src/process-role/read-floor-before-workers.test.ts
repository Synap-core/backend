/**
 * The process that runs the automation jobs reads records through the entity
 * read floor the API registers (`registerObjectRoomFloor`, loaded with
 * `@synap/api`: `access/index.ts` imports `utils/object-room-floors.ts`). The
 * jobs ask it (`readableObjectIds`, `everybodyReadsWhere`) and fail closed, or
 * throw, without it, so it must be there before the first job runs.
 *
 *   - in every role that runs the workers, the starter that imports
 *     `@synap/api` (`jobs-ioc-slots`) comes before the one that starts them
 *     (`pg-boss-workers`), in the same phase, and starters run in table order;
 *   - importing `@synap/api` registers the entity floor.
 */
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
});

import { startersFor } from "./background-starters.js";
import type { ProcessRole } from "@synap/jobs";

describe("the entity read floor is there before the first job runs", () => {
  it.each(["all", "worker"] as ProcessRole[])(
    "%s: the API is loaded before the workers start",
    (role) => {
      const keys = startersFor(role, "listening").map((s) => s.key);
      const workers = keys.indexOf("pg-boss-workers");
      expect(workers).toBeGreaterThan(-1);
      const slots = keys.indexOf("jobs-ioc-slots");
      expect(slots).toBeGreaterThan(-1);
      expect(slots).toBeLessThan(workers);
    }
  );

  it("loading @synap/api registers the entity floor", async () => {
    await import("@synap/api");
    const { hasObjectRoomFloor } =
      await import("@synap/database/channel-visibility");
    expect(hasObjectRoomFloor("entity")).toBe(true);
  }, 120_000);
});
