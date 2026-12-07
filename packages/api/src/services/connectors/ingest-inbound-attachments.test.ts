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
 * UNRUN on the authoring machine. Revert reasoning: put back the old
 * runner's fold (entity ids only, by url) and "an expired attachment is a
 * visible heldFailure" goes red (the message keeps no `heldFailure`); drop
 * the channel link from the door's call and the first test goes red on
 * `h.links`.
 */
import { describe, it, expect, beforeEach } from "vitest";
import type { HoldExternalMediaDeps } from "../media-copy/hold-external-media.js";
import { runInboundAttachmentIngest } from "./ingest-inbound-attachments.js";

const h = {
  requested: [] as string[],
  stored: [] as Array<{ buffer: Buffer; mimeType: string; filename: string }>,
  links: [] as Array<Record<string, unknown>>,
  responses: new Map<string, () => Response>(),
  metadataPatch: null as unknown,
};

const PDF = Buffer.from("%PDF-1.7 the quarterly report");

function job(urls: string[]) {
  return {
    channelId: "channel-1",
    messageId: "message-1",
    userId: "user-1",
    workspaceId: "workspace-1",
    provider: "telegram",
    attachments: urls.map((url) => ({ url, type: "document" })),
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

function deps(urls: string[]): HoldExternalMediaDeps {
  const database = {
    query: {
      messages: {
        findFirst: async () => ({
          metadata: {
            attachments: urls.map((url) => ({ type: "document", url })),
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
    store: {
      findHeldFile: async () => null,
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
    createFile: async (stored) => ({
      status: "created",
      fileEntityId: `file-${stored.documentId}`,
      documentId: stored.documentId,
    }),
  };
}

beforeEach(() => {
  h.requested.length = 0;
  h.stored.length = 0;
  h.links.length = 0;
  h.responses.clear();
  h.metadataPatch = null;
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
});
