import { describe, expect, it, vi } from "vitest";
import {
  StorageObjectNotFoundError,
  keepBoardOriginal,
  withBoardCopies,
} from "./interface.js";

const KEY = "users/u/whiteboards/b.json";

function store(files: Record<string, string>) {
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
    const s = store({});
    await keepBoardOriginal(s, KEY, Buffer.from("first"));
    await keepBoardOriginal(s, KEY, Buffer.from("cleaned"));
    expect(s.files).toEqual({ [`${KEY}.original`]: "first" });
  });

  it("whether one is there is unknown: throws, and writes nothing", async () => {
    const s = store({});
    s.downloadBuffer.mockRejectedValue(new Error("ECONNREFUSED"));
    await expect(
      keepBoardOriginal(s, KEY, Buffer.from("first"))
    ).rejects.toThrow("ECONNREFUSED");
    expect(s.upload).not.toHaveBeenCalled();
  });

  it("goes with its board, and only a board has copies", () => {
    for (const key of [KEY, "whiteboards/u/b.json"])
      expect(withBoardCopies(key)).toEqual([
        key,
        `${key}.bak`,
        `${key}.original`,
      ]);
    for (const key of ["users/u/notes/b.md", "users/u/documents/b.json"])
      expect(withBoardCopies(key)).toEqual([key]);
  });
});
