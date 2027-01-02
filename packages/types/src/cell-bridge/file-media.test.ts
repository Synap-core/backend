/**
 * A video or a sound handed to a page (`files.media`, frame contract 83).
 */
import { describe, expect, it } from "vitest";
import {
  CELL_BRIDGE_READ_WAIT_MS,
  FILE_MEDIA_NO_BYTES,
  SYNAP_VIEW_SDK,
  cellBridgeAnswer,
  cellPlaysMedia,
  declaresFrameMedia,
  isFrameMediaMimeType,
  pickBridgeParams,
} from "./index.js";

const row = { id: "f1", mimeType: "video/mp4", size: 3 };
const blob = new Blob([new Uint8Array([1, 2, 3])], { type: "video/mp4" });

describe("files.media on the bridge", () => {
  it("carries the file's id alone", () => {
    expect(
      pickBridgeParams("files.media", { id: "f1", url: "https://x" })
    ).toEqual({ id: "f1" });
  });

  it("plays videos and sounds, never a picture, a page or an unnamed type", () => {
    for (const ok of ["video/mp4", "VIDEO/WEBM; codecs=vp9", "audio/mpeg"])
      expect(isFrameMediaMimeType(ok)).toBe(true);
    for (const no of [
      "image/svg+xml",
      "text/html",
      "video/quicktime",
      "",
      null,
    ])
      expect(isFrameMediaMimeType(no)).toBe(false);
  });

  it("hands over the file itself and nothing else the host held", () => {
    const signed = "https://pod.example/synap-storage/a?sig=secret";
    const answer = cellBridgeAnswer(
      "1",
      { ...row, blob, url: signed },
      "files.media"
    );
    expect(answer).toEqual({
      type: "synap:query:result",
      id: "1",
      data: { ...row, blob },
    });
    expect(Object.keys((answer as { data: object }).data).sort()).toEqual([
      "blob",
      "id",
      "mimeType",
      "size",
    ]);
  });

  it("gives the file the type the pod checked, not the one it was served with", () => {
    const served = new Blob(["<script>"], { type: "text/html" });
    const answer = cellBridgeAnswer(
      "1",
      { ...row, blob: served },
      "files.media"
    );
    expect((answer as { data: { blob: Blob } }).data.blob.type).toBe(
      "video/mp4"
    );
  });

  it("is an error from a host that fetched nothing, never a row with no bytes", () => {
    expect(cellBridgeAnswer("1", row, "files.media")).toEqual({
      type: "synap:query:result",
      id: "1",
      error: FILE_MEDIA_NO_BYTES,
    });
  });

  it("waits long enough for a whole file, by the host's word", () => {
    expect(CELL_BRIDGE_READ_WAIT_MS).toEqual({ "files.media": 300_000 });
    expect(SYNAP_VIEW_SDK).toContain(
      'var READ_WAITS = {"files.media":300000};'
    );
  });

  it("is played on the pod's word alone, never on what the row declares", () => {
    const reads = [{ op: "entities.get" }, { op: "files.media" }];
    expect(declaresFrameMedia(reads)).toBe(true);
    expect(declaresFrameMedia(reads.slice(0, 1))).toBe(false);
    expect(declaresFrameMedia(null)).toBe(false);
    expect(cellPlaysMedia({ reads, trustLevel: "installed" })).toBe(false);
    expect(cellPlaysMedia({ playsMedia: true })).toBe(true);
    expect(cellPlaysMedia(null)).toBe(false);
  });
});
