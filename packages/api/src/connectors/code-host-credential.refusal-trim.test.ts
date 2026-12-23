/**
 * A code-host refusal quotes the caller's path, then drops trailing dots and
 * spaces from its sentence: read in one pass, whatever the path holds.
 */
import { describe, expect, it } from "vitest";
import { codeHostToken } from "./code-host-credential.js";

const call = (path: string) => ({
  userId: "u-1",
  sessionId: null,
  method: "POST",
  path,
  verb: null,
  verbAct: null,
});

const errorOf = async (path: string) => {
  const out = await codeHostToken(call(path));
  if (out.ok) throw new Error("expected a refusal");
  return (out.result as { error: string }).error;
};

describe("code-host refusal sentence", () => {
  it("a long run of dots inside the path is read in one pass", async () => {
    await errorOf("/x");
    const start = performance.now();
    await errorOf("/x" + ".".repeat(40_000) + "y");
    expect(performance.now() - start).toBeLessThan(500);
  });

  it("keeps an ordinary sentence as written", async () => {
    expect(await errorOf("/x/y")).toBe(
      "This pod does not know which GitHub permission POST /x/y needs, so it asks no token for it (CODE_HOST_WRITE_UNKNOWN). Nothing was sent to GitHub."
    );
  });
});
