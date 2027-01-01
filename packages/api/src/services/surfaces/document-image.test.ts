/**
 * One image of a markdown document (`readDocumentImage`). The file read floor,
 * the store, the document read and the network are stood in; the address
 * rules, the order of the checks and the byte check are the real ones (the
 * floor itself: `stored-file-access.pglite.test.ts`; the guarded download:
 * `frame-source-reads.pglite.test.ts`).
 *
 * Each test names the line whose revert fails it.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  floor: [] as unknown[][],
  readable: new Set<string>(),
  downloads: [] as string[],
  size: 0,
  bytes: Buffer.alloc(0),
  fetched: [] as string[],
  got: null as unknown,
  body: "",
  missing: false,
}));

vi.mock("../../utils/stored-file-access.js", () => ({
  loadSignableDocument: async (user: string, id: string, opts: unknown) => {
    h.floor.push(["document", user, id, opts]);
    return h.readable.has(id) ? { id, storageKey: `key-of-${id}` } : undefined;
  },
  loadSignableDocumentByKey: async (user: string, key: string) => {
    h.floor.push(["key", user, key]);
    return h.readable.has(key) ? { id: "d", storageKey: key } : undefined;
  },
}));
vi.mock("../../routers/file-upload.js", () => ({
  readableFileEntity: async (user: string, id: string) => {
    h.floor.push(["file", user, id]);
    return h.readable.has(`file:${id}`)
      ? {
          ok: true,
          entity: { id, storageKey: `key-of-file-${id}`, deletedAt: null },
        }
      : { ok: false, status: 403, error: "no" };
  },
}));
vi.mock("../../routers/documents.js", () => ({
  documentsRouter: {
    createCaller: () => ({ get: async () => ({ content: h.body }) }),
  },
}));
vi.mock("../media-copy/remote-fetch.js", () => ({
  fetchGuardedBytes: async (url: string) => {
    h.fetched.push(url);
    return h.got;
  },
}));
vi.mock("@synap/storage", () => ({
  isStorageObjectNotFound: (err: unknown) =>
    (err as { name?: string }).name === "NoSuchKey",
  storage: {
    objectUrl: async (key: string) =>
      `https://pod.example/synap-storage/${key}`,
    getMetadata: async () => {
      if (h.missing)
        throw Object.assign(new Error("gone"), { name: "NoSuchKey" });
      return { size: h.size };
    },
    downloadBuffer: async (key: string) => {
      h.downloads.push(key);
      return h.bytes;
    },
  },
}));

import { FILE_IMAGE_FRAME_MAX_BYTES } from "@synap-core/types/cell-bridge";
import type { Context } from "../../types/context.js";
import { documentImageAddress, readDocumentImage } from "./document-image.js";

const ID = "11111111-1111-4111-8111-111111111111";
const VIA = "22222222-2222-4222-8222-222222222222";
const DOC = "33333333-3333-4333-8333-333333333333";
const OUTSIDE = "https://img.example/a.png?x=1&y=2";
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from([0, 0, 0, 13]),
  Buffer.from("IHDR"),
  Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]),
]);
const ready = {
  status: "ready",
  mimeType: "image/png",
  size: PNG.length,
  base64: PNG.toString("base64"),
};
const person = (over: Record<string, unknown> = {}) =>
  ({ userId: "u1", session: { id: "s" }, ...over }) as unknown as Context;

const publicUrl = process.env.PUBLIC_URL;
beforeEach(() => {
  process.env.PUBLIC_URL = "https://pod.example";
  Object.assign(h, {
    floor: [],
    readable: new Set(),
    downloads: [],
    size: PNG.length,
    bytes: PNG,
    fetched: [],
    got: { ok: true, bytes: PNG, contentType: "text/html" },
    body: `Look: ![a](${OUTSIDE})`,
    missing: false,
  });
});
afterAll(() => {
  if (publicUrl === undefined) delete process.env.PUBLIC_URL;
  else process.env.PUBLIC_URL = publicUrl;
});

describe("what an address names", () => {
  const at = {
    podOrigin: "https://pod.example",
    storageBase: "https://pod.example/synap-storage/",
  };
  it.each([
    [
      `https://pod.example/synap-storage/files/w/uploads/u/a%20b.png?X-Amz-Expires=60&X-Amz-Signature=old`,
      { kind: "key", key: "files/w/uploads/u/a b.png" },
    ],
    [`/synap-storage/a.png`, { kind: "key", key: "a.png" }],
    [`/api/files/${ID}/url`, { kind: "file", id: ID }],
    [`https://pod.example/api/hub/files/${ID}/url`, { kind: "file", id: ID }],
    [
      `/api/files/documents/${ID}/url?entityId=${VIA}`,
      { kind: "document", id: ID, viaEntityId: VIA },
    ],
    [`https://pod.example/open/${ID}`, { kind: "object", id: ID }],
    [`/open/document/${ID}`, { kind: "object", id: ID }],
    ["img/a.png", { kind: "none", reason: "relative" }],
    ["./a.png", { kind: "none", reason: "relative" }],
    ["/img/a.png", { kind: "none", reason: "relative" }],
    ["https://pod.example/admin", { kind: "none", reason: "unsupported" }],
    ["javascript:alert(1)", { kind: "none", reason: "unsupported" }],
    ["file:///etc/passwd", { kind: "none", reason: "unsupported" }],
  ])("%s", (src, address) => {
    // Reverts: the matching arm of `documentImageAddress`.
    expect(documentImageAddress(src, at)).toEqual(address);
  });

  it("a host that only looks like the pod's is another site", () => {
    // Reverts: comparing `url.host`, not a prefix of the address.
    expect(
      documentImageAddress(
        `https://pod.example.evil.test/synap-storage/a.png`,
        at
      )
    ).toMatchObject({ kind: "external" });
  });
});

describe("an image the pod stores", () => {
  it("shows from an expired signed link, judged as the viewer", async () => {
    h.readable.add("a.png");
    await expect(
      readDocumentImage(person(), {
        src: "https://pod.example/synap-storage/a.png?X-Amz-Signature=expired",
      })
    ).resolves.toEqual(ready);
    // Reverts: `loadSignableDocumentByKey(userId, …)` in `readableKey`.
    expect(h.floor).toEqual([["key", "u1", "a.png"]]);
    expect(h.fetched).toEqual([]);
  });

  it("one the viewer may not read is refused, its bytes never read", async () => {
    // Reverts: `key ? storedImage(key) : failed("not-readable")`.
    for (const src of [
      "/synap-storage/a.png",
      `/api/files/${ID}/url`,
      `/api/files/documents/${ID}/url`,
      `/open/${ID}`,
    ]) {
      await expect(readDocumentImage(person(), { src })).resolves.toEqual({
        status: "failed",
        reason: "not-readable",
      });
    }
    expect(h.downloads).toEqual([]);
  });

  it("an open link names a file, else a document", async () => {
    // Reverts: falling through to the document for an `object` address.
    h.readable.add(ID);
    await expect(
      readDocumentImage(person(), { src: `/open/${ID}` })
    ).resolves.toEqual(ready);
    expect(h.floor.map((f) => f[0])).toEqual(["file", "document"]);
  });

  it("the bytes decide: an SVG is not an image, a big file is not read", async () => {
    h.readable.add("a.png");
    const src = "/synap-storage/a.png";
    h.bytes = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>");
    // Reverts: `sniffImageType` in `imageAnswer`.
    await expect(readDocumentImage(person(), { src })).resolves.toEqual({
      status: "failed",
      reason: "not-an-image",
    });
    h.downloads = [];
    h.size = FILE_IMAGE_FRAME_MAX_BYTES + 1;
    // Reverts: the `getMetadata` size check in `storedImage`.
    await expect(readDocumentImage(person(), { src })).resolves.toEqual({
      status: "failed",
      reason: "too-large",
    });
    expect(h.downloads).toEqual([]);
  });

  it("a stored object that is gone says so", async () => {
    // Reverts: the `isStorageObjectNotFound` arm of `storedImage`.
    h.readable.add("a.png");
    h.missing = true;
    await expect(
      readDocumentImage(person(), { src: "/synap-storage/a.png" })
    ).resolves.toEqual({ status: "failed", reason: "not-readable" });
  });
});

describe("another site's image", () => {
  it("is named, never fetched, until the person asks", async () => {
    // Reverts: `if (!input.load) return { status: "external", … }`.
    await expect(
      readDocumentImage(person(), { src: OUTSIDE, documentId: DOC })
    ).resolves.toEqual({ status: "external", site: "img.example" });
    expect(h.fetched).toEqual([]);
  });

  it("is fetched by the pod on a press, whatever type the site claims", async () => {
    await expect(
      readDocumentImage(person(), {
        src: OUTSIDE,
        documentId: DOC,
        load: true,
      })
    ).resolves.toEqual(ready);
    expect(h.fetched).toEqual([OUTSIDE]);
  });

  it.each([
    ["an agent", { agentUserId: "a1" }],
    ["a key", { keyType: "api" }],
    ["no session", { session: undefined }],
    ["the Hub door", { isHubProtocol: true }],
  ])("%s never makes the pod fetch one", async (_n, over) => {
    // Reverts: the `isPersonSession` check.
    await expect(
      readDocumentImage(person(over), {
        src: OUTSIDE,
        documentId: DOC,
        load: true,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.fetched).toEqual([]);
  });

  it("an address the stored document does not hold is never fetched", async () => {
    // Reverts: the `documentHolds` check (data could leave in an address).
    for (const input of [
      { src: "https://img.example/leak?d=secret", documentId: DOC },
      { src: OUTSIDE },
    ]) {
      await expect(
        readDocumentImage(person(), { ...input, load: true })
      ).resolves.toEqual({ status: "failed", reason: "not-saved" });
    }
    expect(h.fetched).toEqual([]);
  });

  it("plain http is refused; the guarded download's refusals are worded", async () => {
    h.body = "![a](http://img.example/a.png)";
    // Reverts: the `https:` check in `externalImage`.
    await expect(
      readDocumentImage(person(), {
        src: "http://img.example/a.png",
        documentId: DOC,
        load: true,
      })
    ).resolves.toEqual({ status: "failed", reason: "blocked" });
    expect(h.fetched).toEqual([]);
    h.body = OUTSIDE;
    // Reverts: the matching arm of `externalFailure`.
    for (const [reason, said] of [
      ["blocked", "blocked"],
      ["expired", "gone"],
      ["too_large", "too-large"],
      ["timeout", "unreachable"],
    ]) {
      h.got = { ok: false, reason };
      await expect(
        readDocumentImage(person(), {
          src: OUTSIDE,
          documentId: DOC,
          load: true,
        })
      ).resolves.toEqual({ status: "failed", reason: said });
    }
  });
});
