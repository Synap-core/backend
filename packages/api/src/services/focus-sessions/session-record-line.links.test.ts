import { describe, it, expect } from "vitest";
import { linksOfSlots } from "./session-record-line.js";

/**
 * Security review of e2095ff57d (24 Dec 2026): an output link of
 * `https://x/` and tens of thousands of slashes then one letter held the event
 * loop for seconds, because the trailing-slash trim was quadratic.
 */
describe("linksOfSlots", () => {
  it("trims the trailing slashes of a link, once per link", () => {
    const slots = [
      { label: "a", kind: "link", ref: { url: "https://x.test/page///" } },
      { label: "b", kind: "link", ref: { url: "https://x.test/page" } },
      { label: "c", kind: "link", ref: { url: "ftp://x.test/" } },
    ];
    expect(linksOfSlots(slots as never)).toEqual(["https://x.test/page"]);
  });

  it("reads a link with a long run of slashes inside it in linear time", () => {
    const url = `https://x/${"/".repeat(64_000)}a`;
    const t0 = performance.now();
    expect(
      linksOfSlots([{ label: "a", kind: "link", ref: { url } }] as never)
    ).toEqual([url]);
    expect(performance.now() - t0).toBeLessThan(250);
  });
});
