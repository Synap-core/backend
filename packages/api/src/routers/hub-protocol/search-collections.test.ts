/**
 * `chat_threads` (the old name of `channels`) is accepted and searched as
 * `channels`; every other name is untouched. NEGATIVE CONTROL: return the name
 * unchanged and the alias row goes red.
 */
import { describe, expect, it } from "vitest";
import { SEARCH_COLLECTIONS, indexCollection } from "./search-collections.js";

describe("indexCollection", () => {
  it("maps the old name to channels and leaves the rest alone", () => {
    expect(indexCollection("chat_threads")).toBe("channels");
    for (const c of SEARCH_COLLECTIONS.filter((c) => c !== "chat_threads")) {
      expect(indexCollection(c)).toBe(c);
    }
  });
});
