/**
 * A stable import key names its user (`import:<userId>:<root>`). The link door
 * refuses one that names another user: otherwise a member could send raw ops
 * to /import/apply that pre-register (or adopt) another member's file key.
 * The refusal comes before any database call.
 */
import { describe, it, expect } from "vitest";
import { makeExternalLinkIdempotency } from "./entity-link-idempotency.js";

const noDb = new Proxy(
  {},
  {
    get() {
      throw new Error("the database must not be reached");
    },
  }
);

const door = () =>
  makeExternalLinkIdempotency(noDb as never, {
    namespace: "user-1:p",
    provider: "import",
    userId: "user-1",
  });

describe("makeExternalLinkIdempotency — another user's import key", () => {
  it("refuses to register it", async () => {
    await expect(
      door().register("entity-1", "import:user-2:vault", "notes/a.md")
    ).rejects.toThrow(/another user's import/);
  });

  it("never resolves it", async () => {
    await expect(
      door().lookup("import:user-2:vault", "notes/a.md")
    ).resolves.toBeNull();
  });
});
