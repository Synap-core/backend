/**
 * A row's line is a real excerpt or nothing (review 86f14e8d, K4): a stored
 * `key: value` preview dump and a snippet that only repeats the title are
 * never shown.
 */
import { describe, expect, it } from "vitest";
import { cleanSnippet } from "./palette-search.js";

describe("cleanSnippet", () => {
  it("drops a key: value dump", () => {
    expect(
      cleanSnippet(
        "title: Send pricing deck · status: todo · dueDate: 2026-12-24",
        "Send pricing deck"
      )
    ).toBeNull();
    expect(cleanSnippet("Draft · status: todo", "Other")).toBeNull();
  });
  it("drops a line that only repeats the title", () => {
    expect(cleanSnippet("Send pricing deck.", "Send pricing deck")).toBeNull();
  });
  it("keeps a real excerpt", () => {
    expect(cleanSnippet("We agreed the pricing tiers on Monday", "Notes")).toBe(
      "We agreed the pricing tiers on Monday"
    );
  });
  it("no snippet, no line", () => {
    expect(cleanSnippet(null, "x")).toBeNull();
    expect(cleanSnippet("  ", "x")).toBeNull();
  });
});
