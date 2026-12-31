/**
 * `captureFileMedia` — a captured file's type is its bytes', and a photo the
 * image model does not read is said so, never sent (finding be596c79: the
 * vault's `trailmateTech.png` is an AVIF; sent as image/png, every provider
 * answered 400 and the CLI blamed an outage).
 */
import { describe, expect, it } from "vitest";
import {
  captureFileMedia,
  IMAGE_FORMAT_NOT_READ,
  unreadImageKeptSentence,
} from "./capture-file-media.js";
import { classifyDegradedReason } from "./capture-degraded-guidance.js";
import { png } from "../media-copy/__tests__/fixtures.js";

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

/** The measured file's head: an ISO-BMFF box, major brand avif. */
function avif(): Uint8Array {
  const b = new Uint8Array(64);
  new DataView(b.buffer).setUint32(0, 28);
  b.set(new TextEncoder().encode("ftypavif\0\0\0\0mif1miafMA1B"), 4);
  return b;
}

describe("captureFileMedia", () => {
  it("an AVIF named .png: its true type, and the reading step skipped with the reason", () => {
    const media = captureFileMedia({
      content: b64(avif()),
      mimeType: "image/png",
      filename: "trailmateTech.png",
      encoding: "base64",
    });
    expect(media.mimeType).toBe("image/avif");
    expect(media.notReadByVision?.format).toBe("AVIF");
    expect(media.notReadByVision?.message).toContain("trailmateTech.png");
    expect(media.notReadByVision?.message).toContain("image/png");
    expect(media.notReadByVision?.message).toMatch(/does not read/);
    // Never an outage.
    expect(media.notReadByVision?.message).not.toMatch(
      /outage|reach|unavailable/i
    );
    // An input state: retrying the same bytes cannot help.
    expect(classifyDegradedReason(IMAGE_FORMAT_NOT_READ)).toBe("input");
  });

  it("a PNG named .jpg is sent as PNG, and read", () => {
    const media = captureFileMedia({
      content: b64(png(8, 8)),
      mimeType: "image/jpeg",
      filename: "photo.jpg",
      encoding: "base64",
    });
    expect(media).toEqual({ mimeType: "image/png" });
  });

  it("bytes that say nothing, or a text file: the declared type stands", () => {
    expect(
      captureFileMedia({
        content: Buffer.from("%PDF-1.7\n").toString("base64"),
        mimeType: "application/pdf",
        encoding: "base64",
      })
    ).toEqual({ mimeType: "application/pdf" });
    expect(
      captureFileMedia({
        content: "<svg></svg>",
        mimeType: "text/markdown",
        encoding: "utf8",
      })
    ).toEqual({ mimeType: "text/markdown" });
  });
});

describe("what the person is told about an unread image's file (finding be596c79, round 16)", () => {
  it("the format sentence claims nothing about the file being kept", () => {
    const media = captureFileMedia({
      content: b64(avif()),
      mimeType: "image/png",
      filename: "trailmateTech.png",
      encoding: "base64",
    });
    // Round 16: it said "kept as this import's source" and nothing was kept.
    expect(media.notReadByVision?.message).not.toMatch(/kept/i);
    expect(media.notReadByVision?.message).toMatch(/no record is made/);
  });

  it("says the file is kept only when the run's intake kept it", () => {
    expect(
      unreadImageKeptSentence({
        degradedSourceKept: true,
        sourceDocumentIds: ["doc-1"],
      })
    ).toBe("The file itself is kept as this run's source (document doc-1).");
    expect(
      unreadImageKeptSentence({
        degradedSourceKept: false,
        sourceDocumentIds: [],
      })
    ).toBe("The file itself could not be kept: send it again.");
    expect(unreadImageKeptSentence(undefined)).toBeNull();
    expect(unreadImageKeptSentence({ sourceDocumentIds: [] })).toBeNull();
  });
});
