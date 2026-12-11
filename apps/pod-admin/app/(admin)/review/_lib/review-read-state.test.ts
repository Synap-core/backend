/**
 * The Requests list never reads a failed half as "nothing waits", and never
 * blanks what loaded because one half failed (report 1eb818d9, §4.2).
 */
import { describe, expect, it } from "vitest";
import { reviewReadState } from "./review-read-state";

const read = (over: Partial<Parameters<typeof reviewReadState>[0]> = {}) => ({
  isLoading: false,
  isError: false,
  unreadable: [] as string[],
  ...over,
});

describe("the Requests list's read state", () => {
  it("one failed half keeps the rows that loaded, marked partial", () => {
    expect(reviewReadState(read({ unreadable: ["notifications"] }), 4)).toBe(
      "partial"
    );
  });

  it("a failed half with no row to show is failed, never empty", () => {
    expect(reviewReadState(read({ unreadable: ["proposals"] }), 0)).toBe(
      "failed"
    );
  });

  it("a failed refresh over kept rows is partial, not a blank page", () => {
    expect(reviewReadState(read({ isError: true }), 3)).toBe("partial");
    expect(reviewReadState(read({ isError: true }), 0)).toBe("failed");
  });

  it("every half read: rows, or empty", () => {
    expect(reviewReadState(read(), 2)).toBe("rows");
    expect(reviewReadState(read(), 0)).toBe("empty");
    expect(reviewReadState(read({ unreadable: undefined }), 0)).toBe("empty");
  });

  it("nothing read yet is loading", () => {
    expect(reviewReadState(read({ isLoading: true }), 0)).toBe("loading");
  });
});
