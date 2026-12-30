/**
 * Inbound attachments are held through THE one door for outside media
 * (`holdExternalMedia`: guarded fetch, the bytes ledger, the governed `file`
 * create, the channel REFERENCED row), and each attachment's fate is folded
 * back into the message's `metadata.attachments` cache:
 *   - a public attachment's bytes and served type reach the governed file
 *     door, the file is linked to the channel and message, and the message
 *     names it (`entityId`);
 *   - a private address is refused without any request; an attachment over
 *     25 MB (declared or streamed) is refused; the rest still land;
 *   - an EXPIRED attachment (403) is a visible `heldFailure` on the message,
 *     not a log line only, and no file is made for it.
 *
 * Stubbed through the door's `deps`: the socket (`fetch`, so the real
 * validator and the real capped reader run), the store, the ledger, the
 * governed create, and the database the runner writes to.
 *
 * UNRUN on the authoring machine. Each newer row states its own revert
 * reasoning. Revert reasoning of the first three: put back the old
 * runner's fold (entity ids only, by url) and "an expired attachment is a
 * visible heldFailure" goes red (the message keeps no `heldFailure`); drop
 * the channel link from the door's call and the first test goes red on
 * `h.links`.
 */
import { describe, it, expect, beforeEach } from "vitest";
import type { HoldExternalMediaDeps } from "../media-copy/hold-external-media.js";
import { runInboundAttachmentIngest } from "./ingest-inbound-attachments.js";
import { jpeg } from "../media-copy/__tests__/fixtures.js";

const h = {
  requested: [] as string[],
  stored: [] as Array<{ buffer: Buffer; mimeType: string; filename: string }>,
  links: [] as Array<Record<string, unknown>>,
  responses: new Map<string, () => Response>(),
  metadataPatch: null as unknown,
  /** The properties each governed file create was given. */
  fileProps: [] as Array<Record<string, unknown>>,
  /** Objects a streamed upload was opened for. */
  streamed: [] as string[],
};

type Att = string | { url: string; type: string };
const att = (a: Att) =>
  typeof a === "string" ? { url: a, type: "document" } : a;

const PDF = Buffer.from("%PDF-1.7 the quarterly report");

function job(urls: Att[]) {
  return {
    channelId: "channel-1",
    messageId: "message-1",
    userId: "user-1",
    workspaceId: "workspace-1",
    provider: "telegram",
    attachments: urls.map(att),
  };
}

/** The `{attachments}` JSON the runner merged into the message's metadata. */
function patchedAttachments(): Array<Record<string, unknown>> {
  const chunks = (h.metadataPatch as { queryChunks?: unknown[] } | null)
    ?.queryChunks;
  const json = chunks?.find(
    (c): c is string => typeof c === "string" && c.startsWith('{"attachments"')
  );
  return json ? (JSON.parse(json) as { attachments: [] }).attachments : [];
}

function deps(urls: Att[]): HoldExternalMediaDeps {
  const database = {
    query: {
      messages: {
        findFirst: async () => ({
          metadata: {
            attachments: urls.map((a) => ({
              type: att(a).type,
              url: att(a).url,
            })),
          },
        }),
      },
    },
    update: () => ({
      set: (v: { metadata: unknown }) => {
        h.metadataPatch = v.metadata;
        return { where: async () => undefined };
      },
    }),
    insert: () => ({
      values: (v: Record<string, unknown>) => {
        h.links.push(v);
        return { onConflictDoNothing: async () => undefined };
      },
    }),
  };
  return {
    database: database as never,
    fetch: async (url: string) => {
      h.requested.push(url);
      const make = h.responses.get(url);
      if (!make) throw new Error(`unexpected fetch ${url}`);
      return make();
    },
    sleep: async () => undefined,
    // The channel's own answer is the door's test (hold-external-media).
    keepsToWhoHasIt: async () => false,
    store: {
      findHeldFile: async () => null,
      uploadStream: async (key, body) => {
        h.streamed.push(key);
        for await (const _chunk of body) void _chunk;
        return { size: 0, checksum: "sha256:" + "0".repeat(64) };
      },
      storeBuffer: async (p) => {
        h.stored.push(p);
        return {
          documentId: `doc-${h.stored.length}`,
          storageKey: "k",
          storageUrl: "u",
          size: p.buffer.length,
          document: { id: `doc-${h.stored.length}`, storageKey: "k" },
        };
      },
    },
    createFile: async (stored, params) => {
      h.fileProps.push(params.properties ?? {});
      return {
        status: "created",
        fileEntityId: `file-${stored.documentId}`,
        documentId: stored.documentId,
      };
    },
  };
}

beforeEach(() => {
  h.requested.length = 0;
  h.stored.length = 0;
  h.links.length = 0;
  h.responses.clear();
  h.metadataPatch = null;
  h.fileProps.length = 0;
  h.streamed.length = 0;
});

describe("runInboundAttachmentIngest", () => {
  it("a public attachment's bytes and served type reach the governed file door, linked and named on the message", async () => {
    const url = "https://files.example.com/report.pdf";
    h.responses.set(
      url,
      () =>
        new Response(PDF, {
          headers: { "content-type": "application/pdf; charset=binary" },
        })
    );
    expect(
      await runInboundAttachmentIngest(job([url]) as never, deps([url]))
    ).toEqual({
      stored: 1,
      skipped: 0,
    });
    expect(h.stored).toEqual(
      [
        { buffer: PDF, mimeType: "application/pdf", filename: "report.pdf" },
      ].map((x) => expect.objectContaining(x))
    );
    expect(h.links).toEqual([
      expect.objectContaining({
        channelId: "channel-1",
        objectId: "file-doc-1",
        sourceMessageId: "message-1",
      }),
    ]);
    expect(patchedAttachments()).toEqual([
      { type: "document", url, entityId: "file-doc-1" },
    ]);
  });

  // Fails with the fix reverted (a provider's declared type is a claim):
  // `image/jpg` against the served and sniffed `image/jpeg` is a
  // type_mismatch, and the photo is a visible heldFailure.
  it("a provider's declared type is a hint: image/jpg served as image/jpeg is held as image/jpeg", async () => {
    const url = "https://files.example.com/photo.jpg";
    const photo = Buffer.from(jpeg(40, 30));
    h.responses.set(
      url,
      () => new Response(photo, { headers: { "content-type": "image/jpeg" } })
    );
    const atts = [{ url, type: "image/jpg" }];
    expect(
      await runInboundAttachmentIngest(job(atts) as never, deps(atts))
    ).toEqual({ stored: 1, skipped: 0 });
    expect(h.stored.map((s) => s.mimeType)).toEqual(["image/jpeg"]);
  });

  it("a private address is refused without a request; an oversized one too, the rest land", async () => {
    const ok = "https://files.example.com/a.pdf";
    const big = "https://files.example.com/big.bin";
    const lying = "https://files.example.com/lying.bin";
    h.responses.set(
      ok,
      () =>
        new Response(PDF, { headers: { "content-type": "application/pdf" } })
    );
    h.responses.set(
      big,
      () =>
        new Response("x", {
          headers: { "content-length": String(26 * 1024 * 1024) },
        })
    );
    // No Content-Length, a body past 25 MB: cut by the streamed cap.
    h.responses.set(
      lying,
      () =>
        new Response(
          new ReadableStream({
            pull(c) {
              c.enqueue(new Uint8Array(1024 * 1024));
            },
          })
        )
    );
    const urls = ["http://10.0.0.5/secret", big, lying, ok];
    const result = await runInboundAttachmentIngest(
      job(urls) as never,
      deps(urls)
    );
    expect(result).toEqual({ stored: 1, skipped: 3 });
    expect(h.requested).not.toContain("http://10.0.0.5/secret");
    expect(h.stored).toHaveLength(1);
    expect(h.stored[0]!.buffer).toEqual(PDF);
    expect(
      patchedAttachments().map((a) => a.heldFailure ?? a.entityId)
    ).toEqual(["blocked", "too_large", "too_large", "file-doc-1"]);
  });

  it("an expired attachment is a visible heldFailure on the message, and no file", async () => {
    const gone = "https://files.example.com/expired.jpg?X-Amz-Signature=secret";
    h.responses.set(gone, () => new Response("denied", { status: 403 }));
    const result = await runInboundAttachmentIngest(
      job([gone]) as never,
      deps([gone])
    );
    expect(result).toEqual({ stored: 0, skipped: 1 });
    // A permanent refusal is never retried.
    expect(h.requested).toEqual([gone]);
    expect(h.stored).toHaveLength(0);
    expect(h.links).toHaveLength(0);
    expect(patchedAttachments()).toEqual([
      { type: "document", url: gone, heldFailure: "expired" },
    ]);
  });

  // M1. Fails with the fix reverted (no connector maxBytes): a declared video
  // streams under the 500 MB video ceiling and the 30 MB body is opened.
  it("a declared video over the connector's 25 MB is refused before a byte is stored", async () => {
    const big = "https://files.example.com/clip.mp4";
    h.responses.set(
      big,
      () =>
        new Response("x", {
          headers: {
            "content-type": "video/mp4",
            "content-length": String(30 * 1024 * 1024),
          },
        })
    );
    const atts = [{ url: big, type: "video/mp4" }];
    const result = await runInboundAttachmentIngest(
      job(atts) as never,
      deps(atts)
    );
    expect(result).toEqual({ stored: 0, skipped: 1 });
    expect(h.streamed).toHaveLength(0);
    expect(h.stored).toHaveLength(0);
    expect(patchedAttachments()).toEqual([
      { type: "video/mp4", url: big, heldFailure: "too_large" },
    ]);
  });

  // S5. Fails with the fix reverted (the store's allow-list for connectors):
  // .doc, an untyped file and a heic were refused; and without the active
  // deny-list an svg would be held.
  it("any inert type is held (doc, untyped, heic); an svg is refused, visibly", async () => {
    const doc = "https://files.example.com/a.doc";
    const raw = "https://files.example.com/blob";
    const heic = "https://files.example.com/p.heic";
    const svg = "https://files.example.com/x.svg";
    h.responses.set(
      doc,
      () =>
        new Response("doc bytes", {
          headers: { "content-type": "application/msword" },
        })
    );
    h.responses.set(raw, () => new Response(Buffer.from([1, 2, 3, 4])));
    h.responses.set(
      heic,
      () =>
        new Response(Buffer.from("....ftypheic not sniffable here"), {
          headers: { "content-type": "image/heic" },
        })
    );
    h.responses.set(
      svg,
      () =>
        new Response('<svg xmlns="http://www.w3.org/2000/svg"></svg>', {
          headers: { "content-type": "image/svg+xml" },
        })
    );
    const atts = [doc, raw, heic, svg];
    const result = await runInboundAttachmentIngest(
      job(atts) as never,
      deps(atts)
    );
    expect(result).toEqual({ stored: 3, skipped: 1 });
    expect(h.stored.map((s) => s.mimeType)).toEqual([
      "application/msword",
      "application/octet-stream",
      "image/heic",
    ]);
    expect(patchedAttachments().map((a) => a.heldFailure ?? "held")).toEqual([
      "held",
      "held",
      "held",
      "type_not_allowed",
    ]);
  });

  // S4. Fails with the fix reverted (keepSourceUrl "origin"): a bot's file
  // URL, token in its path, lands on the file as `sourceUrl`.
  it("an inbound file keeps no source URL (a bot token can live in the path)", async () => {
    const url = "https://api.telegram.org/file/bot123:SECRET/documents/a.pdf";
    h.responses.set(
      url,
      () =>
        new Response(PDF, { headers: { "content-type": "application/pdf" } })
    );
    await runInboundAttachmentIngest(job([url]) as never, deps([url]));
    expect(h.fileProps).toHaveLength(1);
    expect(h.fileProps[0]).not.toHaveProperty("sourceUrl");
    expect(h.fileProps[0]).toMatchObject({ sourceProvider: "telegram" });
  });

  // S-A. Fails with the fix reverted (no any-inert fallback from the stream):
  // the stream's sniffer knows MP4/WebM only, so the QuickTime is not_video.
  it("a declared QuickTime video is held up to 25 MB (read buffered); over it, a visible too_large", async () => {
    const MOV = Buffer.concat([
      Buffer.from([0, 0, 0, 20]),
      Buffer.from("ftypqt  "),
      Buffer.alloc(40, 1),
    ]);
    const small = "https://files.example.com/iphone.mov";
    const large = "https://files.example.com/iphone-long.mov";
    h.responses.set(
      small,
      () =>
        new Response(MOV, { headers: { "content-type": "video/quicktime" } })
    );
    h.responses.set(
      large,
      () =>
        new Response(MOV, {
          headers: {
            "content-type": "video/quicktime",
            "content-length": String(26 * 1024 * 1024),
          },
        })
    );
    const atts = [
      { url: small, type: "video/quicktime" },
      { url: large, type: "video/quicktime" },
    ];
    const result = await runInboundAttachmentIngest(
      job(atts) as never,
      deps(atts)
    );
    expect(result).toEqual({ stored: 1, skipped: 1 });
    expect(h.stored.map((x) => x.mimeType)).toEqual(["video/quicktime"]);
    // The stream never stored a byte; each file was read once more, buffered.
    expect(h.streamed).toHaveLength(0);
    expect(
      patchedAttachments().map((a) => a.heldFailure ?? a.entityId)
    ).toEqual(["file-doc-1", "too_large"]);
  });

  // S-C. Founder decision (8 Dec 2026): a connector's attachment is held up to
  // 25 MB whatever its type, as the old runner did. Fails with the fix
  // reverted (bufferedMaxBytes dropped): the 15 MB PDF is a too_large again.
  it("a non-video attachment between 10 and 25 MB is held, as the old runner did", async () => {
    const pdf = "https://files.example.com/scan-15mb.pdf";
    h.responses.set(
      pdf,
      () =>
        new Response(PDF, {
          headers: {
            "content-type": "application/pdf",
            "content-length": String(15 * 1024 * 1024),
          },
        })
    );
    const result = await runInboundAttachmentIngest(
      job([pdf]) as never,
      deps([pdf])
    );
    expect(result).toEqual({ stored: 1, skipped: 0 });
    expect(h.stored).toHaveLength(1);
    expect(
      patchedAttachments().map((a) => a.heldFailure ?? a.entityId)
    ).toEqual(["file-doc-1"]);
  });
});
