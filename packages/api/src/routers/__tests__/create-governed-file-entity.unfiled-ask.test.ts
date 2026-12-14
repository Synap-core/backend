/**
 * The governed file door (`POST /files` and `synap_store_file`'s core) drives
 * the REAL `createGovernedFileEntityFromBuffer` with an AGENT caller: a
 * question definition in `properties.content` is refused BEFORE the blob is
 * stored (`entities.create` would refuse it too, but only after a document and
 * its bytes existed). A person's upload, and an agent's plain text, are
 * unchanged and the content reaches `entities.create` as sent.
 *
 * What this CANNOT see: the Hub presigned finalize route, which calls the same
 * `assertUploadPropertiesAskFree` before its store (pinned by the tripwire
 * `agent-ask-definition-every-write-door`, not driven here).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  store: vi.fn(),
  create: vi.fn(),
}));

vi.mock("@synap/storage", () => ({
  StorageUploadUnavailableError: class extends Error {},
  storage: { upload: vi.fn(), delete: vi.fn(), getSignedUrl: vi.fn() },
}));
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/database")>()),
  db: {},
  getWorkspaceMembership: async () => null,
  ProfileResolutionService: class {
    getEntityScope = async () => "workspace";
  },
}));
vi.mock("@synap/database/schema", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/database/schema")>()),
  channelContextItems: {},
}));
vi.mock("../file-upload.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../file-upload.js")>()),
  storeDocumentFromBuffer: h.store,
}));
vi.mock("../entities.js", () => ({
  entitiesRouter: { createCaller: () => ({ create: h.create }) },
}));
vi.mock("../hub-protocol/utils.js", () => ({
  createHubProtocolCallerContext: async () => ({}),
}));

import { createGovernedFileEntityFromBuffer } from "../create-governed-file-entity.js";

const WS = "11111111-1111-4111-8111-111111111111";
const DEFINITION =
  '# Plan\n\n:::synap-ask\n```json\n{"ask":{"mode":"confirm","prompt":"Go?"}}\n```\n:::\n';

const upload = (content: string, agentUserId?: string) =>
  createGovernedFileEntityFromBuffer({
    buffer: Buffer.from("x"),
    mimeType: "image/png",
    filename: "a.png",
    userId: "user-1",
    workspaceId: WS,
    scopes: [],
    properties: { content },
    ...(agentUserId ? { agentUserId } : {}),
  });

beforeEach(() => {
  vi.clearAllMocks();
  h.store.mockResolvedValue({
    documentId: "doc-1",
    storageKey: "k",
    storageUrl: "u",
    size: 1,
    document: { id: "doc-1", storageKey: "k" },
  });
  h.create.mockResolvedValue({ status: "created", id: "ent-1" });
});

describe("the governed file door and an agent's question definition", () => {
  it("an agent's definition is refused, and nothing is stored or created", async () => {
    await expect(upload(DEFINITION, "agent-1")).rejects.toThrow(
      /Drop `properties.content`/
    );
    expect(h.store).not.toHaveBeenCalled();
    expect(h.create).not.toHaveBeenCalled();
  });

  it("the refusal is a 400 the Hub route maps, and says a retry cannot succeed", async () => {
    const err = await upload(DEFINITION, "agent-1").catch((e) => e);
    expect(err).toMatchObject({ code: "BAD_REQUEST", statusCode: 400 });
    expect(err.message).toMatch(/cannot succeed/);
    expect(err.message).not.toMatch(/synap_create_document/);
  });

  it("a person's upload is unchanged: stored, and the content reaches the create as sent", async () => {
    await expect(upload(DEFINITION)).resolves.toMatchObject({
      status: "created",
    });
    expect(h.store).toHaveBeenCalledTimes(1);
    expect(h.create.mock.calls[0]![0].properties.content).toBe(DEFINITION);
  });

  it("an agent's plain text is stored and reaches the create unchanged", async () => {
    await upload("# just text", "agent-1");
    expect(h.store).toHaveBeenCalledTimes(1);
    expect(h.create.mock.calls[0]![0].properties.content).toBe("# just text");
  });
});
