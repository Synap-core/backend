import { describe, expect, it } from "vitest";
import { publicProcedure, router } from "./trpc.js";

describe("router: an entry that is not there yet", () => {
  it("throws and names it, instead of leaving it out", () => {
    const late = undefined as never;
    expect(() => router({ skills: late })).toThrow(/import circle.*skills/);
  });

  it("builds a complete router as before, nested ones included", async () => {
    const inner = router({ ping: publicProcedure.query(() => "pong") });
    const outer = router({ inner });
    expect(Object.keys(outer._def.procedures)).toEqual(["inner.ping"]);
  });
});
