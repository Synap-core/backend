/**
 * The capability media declaration (design "one door for outside media",
 * pod document a16285af): the ONE parser the pod's run seam, its drift
 * comparator and the catalog tooling share. Discriminating rows: each would
 * pass a parser that accepted anything, and each fails the one that refuses.
 *
 * Revert reasoning (what goes red when the fix is taken out):
 *  - drop the `maxBytes` refine → "a maxBytes above a declared kind's ceiling
 *    is refused" goes red (the declaration parses);
 *  - widen `kinds` to `z.string()` → "an unknown kind is refused" goes red;
 *  - read `result.media` instead of the `from` path → "from resolves a
 *    dot-path" goes red;
 *  - give a plain string item no kind (or `document`) → "a plain string item
 *    takes kinds[0]" goes red;
 *  - accept any `kind` on an object item → the undeclared-kind row goes red;
 *  - keep the query in `mediaSourceOrigin` → the signed-URL row goes red.
 */
import { describe, expect, it } from "vitest";
import {
  isMimePattern,
  maxUploadBytesForMimeType,
  mediaKindMaxBytes,
  mimeMatches,
  mediaHostAllowed,
  mediaKindOfMime,
  mediaSourceOrigin,
  parseDeclaredMediaOutput,
  readCapabilityMediaOut,
} from "./index.js";

describe("parseDeclaredMediaOutput", () => {
  it("applies the defaults to a minimal declaration", () => {
    expect(parseDeclaredMediaOutput({ kinds: ["image"] })).toEqual({
      from: "media",
      kinds: ["image"],
      maxItems: 8,
      keepSourceUrl: "origin",
    });
  });

  it("defaults linkTo.relation to media_for", () => {
    expect(
      parseDeclaredMediaOutput({
        kinds: ["image"],
        linkTo: { entityParam: "postId" },
      })?.linkTo
    ).toEqual({ entityParam: "postId", relation: "media_for" });
  });

  it("a maxBytes above a declared kind's ceiling is refused", () => {
    expect(
      parseDeclaredMediaOutput({
        kinds: ["image"],
        maxBytes: mediaKindMaxBytes("image") + 1,
      })
    ).toBeUndefined();
    // At the ceiling it narrows nothing and still parses.
    expect(
      parseDeclaredMediaOutput({
        kinds: ["image"],
        maxBytes: mediaKindMaxBytes("image"),
      })?.maxBytes
    ).toBe(mediaKindMaxBytes("image"));
    // A video ceiling is not an image ceiling: with both kinds the smaller binds.
    expect(
      parseDeclaredMediaOutput({
        kinds: ["image", "video"],
        maxBytes: mediaKindMaxBytes("image") + 1,
      })
    ).toBeUndefined();
  });

  it("an unknown kind is refused", () => {
    expect(parseDeclaredMediaOutput({ kinds: ["hologram"] })).toBeUndefined();
    expect(parseDeclaredMediaOutput({ kinds: [] })).toBeUndefined();
  });

  it("refuses a host that is not a host pattern and a maxItems past the ceiling", () => {
    expect(
      parseDeclaredMediaOutput({ kinds: ["image"], hosts: ["https://x.com/"] })
    ).toBeUndefined();
    expect(
      parseDeclaredMediaOutput({ kinds: ["image"], maxItems: 1000 })
    ).toBeUndefined();
  });
});

describe("readCapabilityMediaOut", () => {
  const decl = parseDeclaredMediaOutput({
    kinds: ["image", "video"],
    from: "output.media",
  })!;

  it("from resolves a dot-path", () => {
    const result = {
      media: [{ url: "https://wrong.example/x.png" }],
      output: {
        media: [{ url: "https://cdn.example/a.png", mime: "Image/PNG" }],
      },
    };
    expect(readCapabilityMediaOut(result, decl)).toEqual({
      items: [
        { url: "https://cdn.example/a.png", kind: "image", mime: "image/png" },
      ],
      unreadable: 0,
    });
  });

  it("a plain string item takes kinds[0]", () => {
    const videoFirst = parseDeclaredMediaOutput({ kinds: ["video", "image"] })!;
    expect(
      readCapabilityMediaOut(
        { media: ["https://cdn.example/v.mp4"] },
        videoFirst
      ).items
    ).toEqual([{ url: "https://cdn.example/v.mp4", kind: "video" }]);
  });

  it("an item naming an undeclared kind, or no url, is counted unreadable", () => {
    expect(
      readCapabilityMediaOut(
        {
          output: {
            media: [
              { url: "https://cdn.example/a.mp3", kind: "audio" },
              { kind: "image" },
              42,
            ],
          },
        },
        decl
      )
    ).toEqual({ items: [], unreadable: 3 });
  });

  it("nothing at the path is no media, not an error", () => {
    expect(readCapabilityMediaOut({}, decl)).toEqual({
      items: [],
      unreadable: 0,
    });
  });
});

describe("helpers", () => {
  it("mediaSourceOrigin keeps scheme, host and path, never the query", () => {
    expect(
      mediaSourceOrigin("https://v3.fal.media/files/a.png?X-Amz-Signature=s#f")
    ).toBe("https://v3.fal.media/files/a.png");
    expect(mediaSourceOrigin("not a url")).toBeNull();
  });

  it("mediaHostAllowed: a wildcard matches subdomains only", () => {
    expect(mediaHostAllowed("v3.fal.media", ["*.fal.media"])).toBe(true);
    expect(mediaHostAllowed("fal.media", ["*.fal.media"])).toBe(false);
    expect(mediaHostAllowed("evilfal.media", ["*.fal.media"])).toBe(false);
    expect(mediaHostAllowed("cdn.example.com", ["cdn.example.com"])).toBe(true);
    expect(mediaHostAllowed("x.cdn.example.com", ["cdn.example.com"])).toBe(
      false
    );
  });

  it("mediaKindOfMime", () => {
    expect(mediaKindOfMime("video/mp4")).toBe("video");
    expect(mediaKindOfMime("application/pdf")).toBe("document");
  });

  // Fails with the fix reverted (exact `includes`): image/* matches nothing.
  it("mimeMatches honours a family wildcard and nothing wider", () => {
    expect(mimeMatches("image/png", ["image/*"])).toBe(true);
    expect(mimeMatches("Image/PNG", ["image/*"])).toBe(true);
    expect(mimeMatches("video/mp4", ["image/*"])).toBe(false);
    expect(mimeMatches("image/png", ["image/jpeg"])).toBe(false);
    expect(mimeMatches("image/png", ["image/png"])).toBe(true);
  });

  // Fails with the old regex (subtype class with `*` in it): `image/png*`
  // parsed; a bare star or star-slash-star never did and never may.
  it("a mime pattern is an exact type or one family, never 'any'", () => {
    expect(isMimePattern("image/*")).toBe(true);
    expect(isMimePattern("image/png")).toBe(true);
    for (const bad of ["*", "*/*", "image/png*", "image/", "IMAGE/PNG"]) {
      expect(isMimePattern(bad)).toBe(false);
    }
    expect(
      parseDeclaredMediaOutput({ kinds: ["image"], mimes: ["*/*"] })
    ).toBeUndefined();
    expect(
      parseDeclaredMediaOutput({ kinds: ["image"], mimes: ["image/*"] })?.mimes
    ).toEqual(["image/*"]);
  });

  it("the kind ceilings derive from THE per-type table (C4)", () => {
    expect(mediaKindMaxBytes("video")).toBe(
      maxUploadBytesForMimeType("video/mp4")
    );
    expect(mediaKindMaxBytes("image")).toBe(
      maxUploadBytesForMimeType("image/png")
    );
  });
});
