import { describe, expect, it } from "vitest";
import { parseBookmarksHtml } from "../import-parsers.js";

describe("parseBookmarksHtml", () => {
  it("reads title, address and tags; the address stands in for no title", () => {
    expect(
      parseBookmarksHtml(
        '<DL><p>\n<DT><A HREF="https://a.test/?q=1" ADD_DATE="1" TAGS="x, y"><b>One</b></A>\n' +
          "<DT><A HREF='https://b.test/'></A>\n<DT><A NAME=\"n\">no address</A>"
      )
    ).toEqual([
      { title: "One", url: "https://a.test/?q=1", tags: "x, y" },
      { title: "https://b.test/", url: "https://b.test/", tags: undefined },
    ]);
  });

  it("keeps a bookmarklet whose address holds a >", () => {
    expect(
      parseBookmarksHtml('<A HREF="javascript:(()=>open())()">Run</A>')
    ).toEqual([
      { title: "Run", url: "javascript:(()=>open())()", tags: undefined },
    ]);
  });

  it("a quote that never closes does not hide the next bookmark", () => {
    expect(parseBookmarksHtml('<A HREF="https://a.test/" X=\'>A</A>')).toEqual([
      { title: "A", url: "https://a.test/", tags: undefined },
    ]);
  });

  it.each(['<a href="x">', "<a ", '<a href="', '<a href="x" ', "<a '\"", "<"])(
    "reads a large file of %j in one pass",
    (piece) => {
      const start = performance.now();
      parseBookmarksHtml(piece.repeat(100_000));
      expect(performance.now() - start).toBeLessThan(1000);
    }
  );
});
