import { describe, expect, it } from "vitest";
import { failureOf } from "./follows.js";

describe("what a page's record logs when it fails", () => {
  it("names the failure and its database code, never what it carried", () => {
    const words = "the words of the document";
    const cause = Object.assign(new Error(`insert ... params: ${words}`), {
      code: "23505",
    });
    const failed = new Error(`Failed query: insert ... params: ${words}`, {
      cause,
    });
    failed.name = "DrizzleQueryError";
    const logged = failureOf(failed);
    expect(logged).toEqual({ name: "DrizzleQueryError", code: "23505" });
    expect(JSON.stringify(logged)).not.toContain(words);
    expect(failureOf("plain")).toEqual({ name: "string" });
  });
});
