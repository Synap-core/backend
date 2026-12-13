/**
 * An AGENT's question definition in an upload's `properties.content` (the
 * inline body merged onto the file's record) is refused before any byte is
 * stored, on both entity-creating halves (`uploadBufferAsFileEntity`, the
 * buffered lane, and `createFileEntityForStoredDocument`, the finalize lane).
 * A person's words (no agent) stay as written. One guard, `ask-definition-guard.ts`.
 *
 * What this CANNOT see: the governed Hub `/files` doors, which mint the entity
 * through `entities.create` (its own guard, pinned in the tripwire).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  materialize: vi.fn(),
  setBody: vi.fn(),
  storeFromPresigned: vi.fn(),
}));

const WS = "11111111-1111-4111-8111-111111111111";

vi.mock("@synap/storage", () => ({
  StorageUploadUnavailableError: class extends Error {},
  storage: {
    upload: vi.fn(),
    delete: vi.fn(),
    getSignedUrl: vi.fn(async () => "u"),
  },
}));
vi.mock("@synap/database", async (importOriginal) => {
  const chain = () => {
    const o: Record<string, unknown> = {};
    o.from = () => o;
    o.where = () => o;
    o.limit = async () => [{ id: "doc-1", storageKey: "k" }];
    return o;
  };
  return {
    ...(await importOriginal<typeof import("@synap/database")>()),
    db: {
      select: () => chain(),
      // The owner fallback of the write gate: the caller owns the space.
      query: { workspaces: { findFirst: async () => ({ ownerId: "user-1" }) } },
    },
    getWorkspaceMembership: async () => null,
    workspaces: { id: "id" },
    eq: vi.fn(),
    and: vi.fn(),
    entities: {},
    documents: { id: "id" },
    documentReadColumns: {},
    workspaceMembers: { workspaceId: "w", userId: "u" },
    eventRepository: {},
    EntityBodyService: class {
      setBody = h.setBody;
      deleteBody = vi.fn();
    },
    materializeEntity: h.materialize,
    resolveImportEntityPlacement: vi.fn(async () => ({
      workspaceId: WS,
      homeWorkspaceId: null,
    })),
  };
});
vi.mock("@synap/database/schema", () => ({ channelContextItems: {} }));
// The access door pulls in the whole access layer, which this total schema
// mock cannot serve. The write gate is not under test here (its own suite is
// file-upload-membership): the caller may write.
vi.mock("../../access/door.js", () => ({
  canWrite: async () => true,
  userPrincipal: (userId: string) => ({ userId, grant: null }),
}));
// The read floor of the URL doors pulls in the access layer; these tests
// drive the upload doors only.
vi.mock("../../utils/stored-file-access.js", () => ({
  loadSignableDocument: vi.fn(),
  loadSignableFileEntity: vi.fn(),
}));
vi.mock("@synap/auth", () => ({
  authMiddleware: async (
    c: { set: (k: string, v: unknown) => void },
    next: () => Promise<void>
  ) => {
    c.set("userId", "user-1");
    await next();
  },
}));
vi.mock("../../access/guest-containment.js", () => ({
  refuseGuestSession: async (_c: unknown, next: () => Promise<void>) => next(),
}));
vi.mock("../file-upload-presign.js", () => ({
  requestPresignedUpload: vi.fn(),
  parsePresignedUploadKey: () => ({ workspaceId: WS }),
  storeDocumentFromPresignedUpload: h.storeFromPresigned,
}));

import {
  uploadBufferAsFileEntity,
  createFileEntityForStoredDocument,
} from "../file-upload.js";

const DEFINITION =
  '# Plan\n\n:::synap-ask\n```json\n{"ask":{"mode":"confirm","prompt":"Go?"}}\n```\n:::\n';
const AGENT = "agent-1";

const upload = (properties: Record<string, unknown>, agent?: string) =>
  uploadBufferAsFileEntity({
    userId: "user-1",
    workspaceId: WS,
    buffer: Buffer.from("x"),
    mimeType: "image/png",
    filename: "a.png",
    properties,
    ...(agent ? { actorAgentUserId: agent } : {}),
  });

const stored = {
  documentId: "doc-2",
  storageKey: "k2",
  storageUrl: "u2",
  size: 4,
  document: { id: "doc-2", storageKey: "k2" },
} as unknown as Parameters<typeof createFileEntityForStoredDocument>[0];

const finalizeHalf = (properties: Record<string, unknown>, agent?: string) =>
  createFileEntityForStoredDocument(stored, {
    userId: "user-1",
    workspaceId: WS,
    mimeType: "image/png",
    filename: "a.png",
    properties,
    keepDocumentOnFailure: true,
    ...(agent ? { actorAgentUserId: agent } : {}),
  });

beforeEach(() => {
  vi.clearAllMocks();
  h.materialize.mockResolvedValue({ entity: { id: "ent-1" }, reused: false });
  h.setBody.mockResolvedValue({
    documentId: "doc-1",
    storageKey: "k",
    storageUrl: "u",
    size: 1,
  });
});

describe("an agent's question definition in an upload's properties", () => {
  it("buffered lane: refused before anything is stored", async () => {
    await expect(upload({ content: DEFINITION }, AGENT)).rejects.toThrow(
      /question definition/
    );
    expect(h.setBody).not.toHaveBeenCalled();
    expect(h.materialize).not.toHaveBeenCalled();
  });

  it("finalize half: refused before the entity is made", async () => {
    await expect(finalizeHalf({ content: DEFINITION }, AGENT)).rejects.toThrow(
      /question definition/
    );
    expect(h.materialize).not.toHaveBeenCalled();
  });

  it("a person's words stay as written (both halves)", async () => {
    await expect(upload({ content: DEFINITION })).resolves.toBeDefined();
    await expect(finalizeHalf({ content: DEFINITION })).resolves.toBeDefined();
    expect(h.materialize).toHaveBeenCalledTimes(2);
  });

  it("an agent's plain properties pass", async () => {
    await expect(
      upload({ content: "# just text", note: "x" }, AGENT)
    ).resolves.toBeDefined();
    expect(h.materialize).toHaveBeenCalledTimes(1);
  });
});
