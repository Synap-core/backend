import { describe, expect, it, vi } from "vitest";
import { StorageObjectNotFoundError, keepBoardOriginal } from "./interface.js";

const KEY = "users/u/whiteboards/b.json";

function store() {
  const files: Record<string, string> = {};
  return {
    files,
    downloadBuffer: vi.fn(async (key: string) => {
      if (!(key in files)) throw new StorageObjectNotFoundError(key);
      return Buffer.from(files[key]!);
    }),
    upload: vi.fn(async (key: string, body: string | Buffer) => {
      files[key] = body.toString();
      return { url: key, path: key, size: 0 } as never;
    }),
  };
}

describe("a board's original", () => {
  it("is kept once: a later body never replaces it", async () => {
    const s = store();
    await keepBoardOriginal(s, KEY, Buffer.from("first"));
    await keepBoardOriginal(s, KEY, Buffer.from("later"));
    expect(s.files).toEqual({ [`${KEY}.original`]: "first" });
  });

  it("whether one is there is unknown: throws, and writes nothing", async () => {
    const s = store();
    s.downloadBuffer.mockRejectedValue(new Error("ECONNREFUSED"));
    await expect(
      keepBoardOriginal(s, KEY, Buffer.from("first"))
    ).rejects.toThrow("ECONNREFUSED");
    expect(s.upload).not.toHaveBeenCalled();
  });
});
