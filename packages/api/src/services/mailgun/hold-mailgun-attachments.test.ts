/**
 * Mailgun's attachments are the email's OWN bytes, held through the one door
 * (`holdExternalMedia`) with nothing fetched, bound to channel + message, and
 * each file's fate written on the message.
 *
 * Stubbed through the door's `deps`: `fetch` (throws: nothing may be fetched),
 * the store, the governed file create and the database.
 *
 * UNRUN on the authoring machine. Revert reasoning: drop the collector's
 * `attachment-<n>` filter and the "string fields are not files" row sees a
 * source; read the cap off the wrong list and the over-cap row finds 8 plus
 * no refusal; hold with `url` sources (a fetch) and `fetch` throws, so the
 * held row goes red; drop the metadata patch and the refused-file row has no
 * `heldFailure`; pass a runnable type (`text/html`) and the policy row finds
 * a stored file.
 */
import { describe, it, expect, beforeEach } from "vitest";
import type { HoldExternalMediaDeps } from "../media-copy/hold-external-media.js";
import { collectMailgunAttachments } from "./collect-mailgun-attachments.js";
import { holdMailgunAttachments } from "./hold-mailgun-attachments.js";

const h = {
  fetched: [] as string[],
  stored: [] as Array<{ buffer: Buffer; mimeType: string; filename: string }>,
  links: [] as Array<Record<string, unknown>>,
  metadataPatch: null as unknown,
};

const PDF = Buffer.from("%PDF-1.7 the quarterly report");

const file = (name: string, type: string, bytes: Buffer = PDF) =>
  new File([new Uint8Array(bytes)], name, { type });

function patched(): Array<Record<string, unknown>> {
  const chunks = (h.metadataPatch as { queryChunks?: unknown[] } | null)
    ?.queryChunks;
  const json = chunks?.find(
    (c): c is string => typeof c === "string" && c.startsWith('{"attachments"')
  );
  return json ? (JSON.parse(json) as { attachments: [] }).attachments : [];
}

function deps(): HoldExternalMediaDeps {
  const database = {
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
      h.fetched.push(url);
      throw new Error(`unexpected fetch ${url}`);
    },
    sleep: async () => undefined,
    // The channel's own answer is the door's test (hold-external-media).
    keepsToWhoHasIt: async () => false,
    store: {
      findHeldFile: async () => null,
      uploadStream: async () => ({
        size: 0,
        checksum: "sha256:" + "0".repeat(64),
      }),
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

const run = (files: File[], overCap = 0) =>
  holdMailgunAttachments(
    {
      channelId: "channel-1",
      messageId: "message-1",
      userId: "user-1",
      workspaceId: "workspace-1",
      collected: { files, overCap },
    },
    deps()
  );

beforeEach(() => {
  h.fetched.length = 0;
  h.stored.length = 0;
  h.links.length = 0;
  h.metadataPatch = null;
});

describe("collectMailgunAttachments", () => {
  it("takes attachment-<n> file parts in order; string fields and other names are not files", () => {
    const a = file("a.pdf", "application/pdf");
    const b = file("b.pdf", "application/pdf");
    const out = collectMailgunAttachments({
      "attachment-2": b,
      "attachment-1": a,
      "attachment-count": "2",
      "attachment-3": "not a file",
      "body-plain": "hi",
      "other-file": file("c.pdf", "application/pdf"),
    });
    expect(out.files).toEqual([a, b]);
    expect(out.overCap).toBe(0);
  });

  it("no attachments: nothing collected (a message without files is as before)", () => {
    expect(collectMailgunAttachments({ "body-plain": "hi" })).toEqual({
      files: [],
      overCap: 0,
    });
  });

  it("caps at 8 and counts the rest", () => {
    const form: Record<string, unknown> = {};
    for (let i = 1; i <= 10; i++) {
      form[`attachment-${i}`] = file(`${i}.pdf`, "application/pdf");
    }
    const out = collectMailgunAttachments(form);
    expect(out.files).toHaveLength(8);
    expect(out.overCap).toBe(2);
  });
});

describe("holdMailgunAttachments", () => {
  it("holds the email's own bytes through the door, linked to channel and message, named on the message, with no fetch", async () => {
    const out = await run([file("report.pdf", "application/pdf")]);
    expect(out).toEqual({ held: 1, failed: 0 });
    expect(h.fetched).toEqual([]);
    expect(h.stored).toEqual([
      expect.objectContaining({
        buffer: PDF,
        mimeType: "application/pdf",
        filename: "report.pdf",
      }),
    ]);
    expect(h.links).toEqual([
      expect.objectContaining({
        channelId: "channel-1",
        objectId: "file-doc-1",
        sourceMessageId: "message-1",
      }),
    ]);
    expect(patched()).toEqual([
      { type: "application/pdf", name: "report.pdf", entityId: "file-doc-1" },
    ]);
  });

  it("a runnable type is refused and visible on the message; the rest still land", async () => {
    const out = await run([
      file("page.html", "text/html", Buffer.from("<script>1</script>")),
      file("report.pdf", "application/pdf"),
    ]);
    expect(out).toEqual({ held: 1, failed: 1 });
    expect(h.stored).toHaveLength(1);
    const entries = patched();
    expect(entries[0]).toEqual(
      expect.objectContaining({
        name: "page.html",
        heldFailure: expect.any(String),
      })
    );
    expect(entries[1]).toEqual(
      expect.objectContaining({ entityId: "file-doc-1" })
    );
  });

  it("an empty file is a visible failure, not a stored file", async () => {
    const out = await run([
      file("empty.pdf", "application/pdf", Buffer.alloc(0)),
    ]);
    expect(out).toEqual({ held: 0, failed: 1 });
    expect(h.stored).toHaveLength(0);
    expect(patched()[0]).toHaveProperty("heldFailure");
  });

  it("a file the storage could not take is said on the message, with its name", async () => {
    const r = await holdMailgunAttachments(
      {
        channelId: "channel-1",
        messageId: "message-1",
        userId: "user-1",
        workspaceId: "workspace-1",
        collected: { files: [], overCap: 0 },
        notKept: [{ name: "report.pdf", type: "application/pdf" }],
      },
      deps()
    );
    expect(r).toEqual({ held: 0, failed: 1 });
    expect(patched()).toEqual([
      {
        type: "application/pdf",
        name: "report.pdf",
        heldFailure: "store_failed",
      },
    ]);
  });

  it("files past the cap are a visible too_many entry", async () => {
    const out = await run([file("a.pdf", "application/pdf")], 2);
    expect(out).toEqual({ held: 1, failed: 2 });
    expect(patched().filter((e) => e.heldFailure === "too_many")).toHaveLength(
      2
    );
  });
});
