/**
 * `synap_store_file({sourceUrl})`: the pod downloads a URL into a pod file
 * (agent report 630ff4f7: a generated image, held only as a URL, could not
 * become a file an agent attaches to a post).
 *
 * Drives the REAL handler through the REAL one door for outside media
 * (`holdExternalMedia` → `acquireMediaBytes` → the shared remote-bytes door
 * `fetchGuardedBytes`); only the socket, the store and the ledger are faked:
 * `safePublicFetch` records what it was asked for. That the door refuses a
 * plain-http hop and every private address is `pinned-fetch.test.ts`'s proof;
 * this proves THIS door asks for it (`httpsOnly`, the redirect budget) and that
 * the downloaded bytes, type and name reach the governed store.
 *
 * UNRUN on the authoring machine. Revert reasoning: trust the served type
 * again (no sniff on the buffered path) and "an image is what its bytes are"
 * goes red; drop the ledger reuse in
 * `acquireMediaBytes` (store every time) and "the same bytes stored twice are
 * ONE file" goes red (two stores, two creates); drop `httpsOnly` from the
 * door's fetch and the filed case goes red on `deps`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  fetches: [] as Array<{
    url: string;
    maxRedirects: unknown;
    deps: Record<string, unknown> | undefined;
  }>,
  respond: (() => new Response("x")) as (url: string) => Response,
  stores: [] as Array<Record<string, unknown>>,
  creates: [] as Array<Record<string, unknown>>,
  /** The ledger: sha256 -> the file that holds those bytes. */
  held: new Map<string, { fileEntityId: string; documentId: string }>(),
  lastSha: "",
}));

vi.mock("@synap/shared-utils", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  safePublicFetch: async (
    url: string,
    _init: unknown,
    maxRedirects: unknown,
    deps?: Record<string, unknown>
  ) => {
    h.fetches.push({ url, maxRedirects, deps });
    return h.respond(url);
  },
}));
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ProfileResolutionService: class {
    getEntityScope = async () => "pod";
  },
  getWorkspaceMembership: async () => null,
}));
vi.mock("../../file-upload.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  storeDocumentFromBuffer: async (p: Record<string, unknown>) => {
    h.stores.push(p);
    h.lastSha = String(
      (p.metadata as { heldMedia?: { sha256?: string } } | undefined)?.heldMedia
        ?.sha256 ?? ""
    );
    return {
      documentId: `doc-${String(p.filename)}`,
      storageKey: `files/${String(p.filename)}`,
      storageUrl: "u",
      size: 4,
      document: { id: `doc-${String(p.filename)}` },
    };
  },
}));
vi.mock("../../entities.js", () => ({
  entitiesRouter: {
    createCaller: () => ({
      create: async (input: Record<string, unknown>) => {
        h.creates.push(input);
        const id = `ent-${h.creates.length}`;
        // The stored document carries its sha: the ledger now knows the file.
        if (h.lastSha) {
          h.held.set(h.lastSha, {
            fileEntityId: id,
            documentId: String(input.documentId),
          });
        }
        return { id };
      },
    }),
  },
}));
vi.mock("../../hub-protocol/utils.js", () => ({
  createHubProtocolCallerContext: async () => ({}),
}));
vi.mock("../../../utils/hub-protocol-rate-limit.js", () => ({
  checkHubRateLimit: () => undefined,
}));
vi.mock("../../../services/intake/known-source-hashes.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  findHeldFileBySha256: async (a: { fileSha256: string }) =>
    h.held.get(a.fileSha256) ?? null,
}));
vi.mock("../../../services/focus-sessions/record-session-artifact.js", () => ({
  recordSessionArtifact: async () => undefined,
}));

import { BlockedOutboundError } from "@synap/shared-utils";
import { entityHandlers } from "./entity.js";
import type { McpToolContext } from "./shared.js";
import { png } from "../../../services/media-copy/__tests__/fixtures.js";

const WS = "11111111-1111-4111-8111-111111111111";
const IMAGE = "https://v3.fal.media/files/zebra/out%20one.png?sig=abc";
// A REAL PNG header (signature + IHDR): the one sniff rule reads the bytes.
const PNG = Buffer.from(png(40, 30));

function ctx(args: Record<string, unknown>): McpToolContext {
  return {
    toolName: "synap_store_file",
    args,
    userId: "user-1",
    apiKeyScopes: ["mcp.read", "mcp.write"],
    agentUserId: "agent-1",
    sessionId: undefined,
    requestedWorkspaceId: WS,
  } as unknown as McpToolContext;
}

const store = entityHandlers.synap_store_file!;

beforeEach(() => {
  h.fetches = [];
  h.stores = [];
  h.creates = [];
  h.held = new Map();
  h.lastSha = "";
  h.respond = () =>
    new Response(PNG, {
      status: 200,
      headers: { "content-type": "image/png" },
    });
});

describe("synap_store_file({sourceUrl}) downloads the URL into a pod file", () => {
  it("THE FILED CASE: a generated image URL becomes a file, its bytes, type and name kept", async () => {
    await store(ctx({ sourceUrl: IMAGE }));
    // Through the pinned door, https on EVERY hop, within the redirect budget.
    expect(h.fetches).toHaveLength(1);
    expect(h.fetches[0]!.url).toBe(IMAGE);
    expect(h.fetches[0]!.deps).toEqual({ httpsOnly: true });
    expect(h.fetches[0]!.maxRedirects).toBe(3);
    // The bytes reached the store as served: type from the server, name from the URL.
    expect(h.stores).toHaveLength(1);
    expect(Buffer.compare(h.stores[0]!.buffer as Buffer, PNG)).toBe(0);
    expect(h.stores[0]!.mimeType).toBe("image/png");
    expect(h.stores[0]!.filename).toBe("out one.png");
    expect(h.creates).toHaveLength(1);
  });

  it("refuses a plain-http URL before any request", async () => {
    await expect(
      store(ctx({ sourceUrl: "http://v3.fal.media/files/out.png" }))
    ).rejects.toThrow(/not allowed \(only public https addresses/);
    expect(h.fetches).toHaveLength(0);
    expect(h.stores).toHaveLength(0);
  });

  it("a hop the door refuses (a private address, a redirect off https) stores nothing", async () => {
    h.respond = () => {
      throw new BlockedOutboundError("resolves to a private address");
    };
    await expect(store(ctx({ sourceUrl: IMAGE }))).rejects.toThrow(
      /not allowed \(only public https addresses/
    );
    expect(h.stores).toHaveLength(0);
  });

  it("refuses a file past the buffered bound (10MB, THE per-type table) from its Content-Length", async () => {
    h.respond = () =>
      new Response(PNG, {
        status: 200,
        headers: {
          "content-type": "image/png",
          "content-length": String(11 * 1024 * 1024),
        },
      });
    await expect(store(ctx({ sourceUrl: IMAGE }))).rejects.toThrow(
      /larger than the store accepts/
    );
    expect(h.stores).toHaveLength(0);
  });

  // Fails with the fix reverted (no store_file cap: THE table's 500 MB video
  // ceiling): the 101 MB video is opened as a stream and refused for its
  // bytes (`not a video`), not for its size.
  it("a declared video over store_file's own cap (100MB) is refused from its Content-Length", async () => {
    h.respond = () =>
      new Response("x", {
        status: 200,
        headers: {
          "content-type": "video/mp4",
          "content-length": String(101 * 1024 * 1024),
        },
      });
    await expect(
      store(
        ctx({
          sourceUrl: "https://cdn.example.com/clip.mp4",
          mimeType: "video/mp4",
        })
      )
    ).rejects.toThrow(/larger than the store accepts/);
    expect(h.stores).toHaveLength(0);
  });

  // The served and declared types are in the refusal (fails with the
  // message dropped: the generic "not of the declared type" / "type of file
  // is not allowed" words come back), in the upload doors' own wording.
  it("checks the served type: it must match a declared one and be allowed, and says which", async () => {
    await expect(
      store(ctx({ sourceUrl: IMAGE, mimeType: "application/pdf" }))
    ).rejects.toThrow(/serves image\/png, not the declared application\/pdf/);
    h.respond = () =>
      new Response("MZ", {
        status: 200,
        headers: { "content-type": "application/x-msdownload" },
      });
    await expect(store(ctx({ sourceUrl: IMAGE }))).rejects.toThrow(
      "MIME type not allowed: application/x-msdownload"
    );
    h.respond = () => new Response(Buffer.from("plain bytes"), { status: 200 });
    await expect(store(ctx({ sourceUrl: IMAGE }))).rejects.toThrow(
      /serves no content type; pass `mimeType`/
    );
    expect(h.stores).toHaveLength(0);
    // Never the URL (a signed URL's credential lives in its query).
    h.respond = () =>
      new Response(PNG, {
        status: 200,
        headers: { "content-type": "image/png" },
      });
    const refused = await store(
      ctx({ sourceUrl: IMAGE, mimeType: "application/pdf" })
    ).catch((e: unknown) => e);
    expect((refused as Error).message).toMatch(/not the declared/);
    expect((refused as Error).message).not.toContain("sig=abc");
  });

  // One sniff rule (fails with the fix reverted: the generic path trusted the
  // served type, so markup served as image/png, or an undeclared svg, was kept).
  it("an image is what its bytes are: a fake png and an svg are refused, nothing stored", async () => {
    h.respond = () =>
      new Response("<html><script>x()</script></html>", {
        status: 200,
        headers: { "content-type": "image/png" },
      });
    await expect(store(ctx({ sourceUrl: IMAGE }))).rejects.toThrow(
      /not an image/
    );
    h.respond = () =>
      new Response('<svg xmlns="http://www.w3.org/2000/svg"></svg>', {
        status: 200,
        headers: { "content-type": "image/svg+xml" },
      });
    await expect(store(ctx({ sourceUrl: IMAGE }))).rejects.toThrow(
      /not an image/
    );
    expect(h.stores).toHaveLength(0);
  });

  it("takes exactly one source", async () => {
    await expect(
      store(ctx({ sourceUrl: IMAGE, content: "hi", filename: "a.txt" }))
    ).rejects.toThrow(/exactly one of/);
    expect(h.fetches).toHaveLength(0);
  });

  it("the same bytes stored twice, from two URLs, are ONE file", async () => {
    const first = (await store(ctx({ sourceUrl: IMAGE }))) as {
      content: Array<{ text: string }>;
    };
    const second = (await store(
      ctx({ sourceUrl: "https://cdn.example.com/copy.png" })
    )) as { content: Array<{ text: string }> };
    const a = JSON.parse(first.content[0]!.text);
    const b = JSON.parse(second.content[0]!.text);
    expect(a.status).toBe("created");
    expect(b.status).toBe("reused");
    expect(b.fileEntityId).toBe(a.fileEntityId);
    // Fetched twice (the bytes are only known once they arrive), stored once.
    expect(h.fetches).toHaveLength(2);
    expect(h.stores).toHaveLength(1);
    expect(h.creates).toHaveLength(1);
  });

  it("keeps the source's origin on the file, never its query", async () => {
    await store(ctx({ sourceUrl: IMAGE }));
    const props = h.creates[0]!.properties as Record<string, unknown>;
    expect(props["source-url"]).toBe(
      "https://v3.fal.media/files/zebra/out%20one.png"
    );
    expect(JSON.stringify(h.creates[0])).not.toContain("sig=abc");
  });
});
