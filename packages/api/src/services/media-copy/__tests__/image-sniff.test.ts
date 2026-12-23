import { describe, expect, it } from "vitest";
import {
  sniffImageFormat,
  sniffImageSize,
  sniffImageType,
} from "../image-sniff.js";
import {
  gif,
  jpeg,
  png,
  webpExtended,
  webpLossless,
  webpLossy,
} from "./fixtures.js";

const enc = (s: string) => new TextEncoder().encode(s);

describe("sniffImageType + sniffImageSize", () => {
  it.each([
    ["png", png(640, 480), "image/png", { width: 640, height: 480 }],
    ["jpeg", jpeg(1200, 675), "image/jpeg", { width: 1200, height: 675 }],
    ["gif", gif(320, 200), "image/gif", { width: 320, height: 200 }],
    [
      "webp VP8",
      webpLossy(800, 600),
      "image/webp",
      { width: 800, height: 600 },
    ],
    [
      "webp VP8L",
      webpLossless(1080, 1350),
      "image/webp",
      { width: 1080, height: 1350 },
    ],
    [
      "webp VP8X",
      webpExtended(4000, 3000),
      "image/webp",
      { width: 4000, height: 3000 },
    ],
  ] as const)(
    "%s: type from magic bytes, size from the header",
    (_n, bytes, mime, size) => {
      expect(sniffImageType(bytes)).toBe(mime);
      expect(sniffImageSize(bytes, mime)).toEqual(size);
    }
  );

  it.each([
    [
      "SVG",
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    ],
    ["SVG with XML prolog", '<?xml version="1.0"?><svg/>'],
    ["HTML", "<!doctype html><html><body>hi</body></html>"],
    ["a RIFF that is not WebP (AVI)", "RIFF\u0000\u0000\u0000\u0000AVI LIST"],
    ["MP4", "\u0000\u0000\u0000\u0018ftypmp42"],
  ])("refuses %s", (_n, body) => {
    expect(sniffImageType(enc(body))).toBeNull();
  });

  it("a truncated header sniffs a type but no size (never a made-up size)", () => {
    expect(sniffImageSize(png(10, 10).subarray(0, 12), "image/png")).toBeNull();
    expect(
      sniffImageSize(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), "image/jpeg")
    ).toBeNull();
  });
});

describe("sniffImageFormat: the bytes name the format (finding be596c79)", () => {
  /** An ISO-BMFF `ftyp` box: major brand, minor version 0, compatible brands. */
  const ftyp = (major: string, ...compatible: string[]) => {
    const size = 16 + 4 * compatible.length;
    const b = new Uint8Array(size + 8);
    new DataView(b.buffer).setUint32(0, size);
    b.set(enc(`ftyp${major}`), 4);
    compatible.forEach((c, i) => b.set(enc(c), 16 + 4 * i));
    return b;
  };

  it("an AVIF named .png is AVIF (the measured file: ftypavif)", () => {
    expect(sniffImageFormat(ftyp("avif", "mif1", "miaf"))).toBe("image/avif");
    // An AVIF whose major brand is the generic one still says avif.
    expect(sniffImageFormat(ftyp("mif1", "avif"))).toBe("image/avif");
  });

  it("HEIC (an iPhone photo) and generic HEIF", () => {
    expect(sniffImageFormat(ftyp("heic", "mif1", "heic"))).toBe("image/heic");
    expect(sniffImageFormat(ftyp("mif1", "msf1"))).toBe("image/heif");
  });

  it("a video in the same box format is no image", () => {
    expect(sniffImageFormat(ftyp("isom", "iso2", "mp41"))).toBeNull();
  });

  it("the inline rasters keep their sniffed type; SVG markup is SVG", () => {
    expect(sniffImageFormat(png(4, 4))).toBe("image/png");
    expect(sniffImageFormat(jpeg(4, 4))).toBe("image/jpeg");
    expect(
      sniffImageFormat(enc('<?xml version="1.0"?>\n<svg xmlns="x">'))
    ).toBe("image/svg+xml");
    expect(sniffImageFormat(enc("  <svg viewBox='0 0 1 1'></svg>"))).toBe(
      "image/svg+xml"
    );
  });

  it("bytes that say nothing: null (the declared type stands)", () => {
    expect(sniffImageFormat(enc("just some text"))).toBeNull();
    expect(sniffImageFormat(new Uint8Array(0))).toBeNull();
    expect(sniffImageFormat(enc("<html><svg></svg></html>"))).toBeNull();
  });

  it.each([
    ["comments before the tag", "<!-- a --><!-- b -->\n<svg>", true],
    ["a tag named inside a comment", "<!-- <svg> --><svg>", true],
    [
      "declaration, comment and doctype",
      '<?xml version="1.0"?>\n<!-- x -->\n<!DOCTYPE svg PUBLIC "-//W3C//DTD">\n<SVG width="1">',
      true,
    ],
    ["a comment that never closes", "<!-- <svg>", false],
    ["a declaration that never closes", "<?xml <svg", false],
    ["another tag after a comment", "<!-- a --><html><svg>", false],
    ["text between comments", "<!-- a --> x <!-- b --><svg>", false],
    ["a longer tag name", "<svgfoo>", false],
    ["an HTML doctype", "<!doctype html><svg>", false],
  ])("SVG markup: %s", (_n, body, isSvg) => {
    expect(sniffImageFormat(enc(body))).toBe(isSvg ? "image/svg+xml" : null);
  });

  it("a full head of comments is read in one pass", () => {
    const body = enc("<!---->".repeat(200));
    const start = performance.now();
    expect(sniffImageFormat(body)).toBeNull();
    expect(performance.now() - start).toBeLessThan(200);
  });
});
