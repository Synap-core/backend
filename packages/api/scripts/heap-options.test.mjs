import { describe, expect, it } from "vitest";

import { DEFAULT_HEAP_MB, nodeOptionsWithHeap } from "./heap-options.mjs";

describe("gen-types: the heap size", () => {
  it("defaults to 6144 MB when none is set", () => {
    expect(DEFAULT_HEAP_MB).toBe(6144);
    expect(nodeOptionsWithHeap(undefined)).toBe("--max-old-space-size=6144");
    expect(nodeOptionsWithHeap("")).toBe("--max-old-space-size=6144");
  });
  it("keeps the other options and adds the default", () => {
    expect(nodeOptionsWithHeap("--trace-warnings")).toBe(
      "--trace-warnings --max-old-space-size=6144"
    );
  });
  it("honours a heap size already in the environment (CI's 8192)", () => {
    expect(nodeOptionsWithHeap("--max-old-space-size=8192")).toBe(
      "--max-old-space-size=8192"
    );
    expect(nodeOptionsWithHeap("--max_old_space_size=2048 --x")).toBe(
      "--max_old_space_size=2048 --x"
    );
    expect(nodeOptionsWithHeap("--max-old-space-size 3000")).toBe(
      "--max-old-space-size 3000"
    );
  });
});
