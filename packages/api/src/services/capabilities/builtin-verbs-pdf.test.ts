/**
 * The PDF verbs (PDF tools W1), driven through the REAL registered handlers
 * (`BUILTIN_VERBS["pdf.*"]`) and the real runner (`services/pdf/run-pdf-verb.ts`),
 * with the doors mocked at their seams:
 *   - the read floor (`readableFileEntity`),
 *   - the engine (`callStirling`; the probe is the REAL one where "off" is the
 *     point, so "no STIRLING_URL → refusal" is proven end to end),
 *   - the one door for outside media is REAL (`holdExternalMedia`, bytes in
 *     hand), its own seams mocked: the store-only door
 *     (`storeDocumentFromBuffer`), the bytes ledger (no file holds these
 *     bytes unless a test says so), the governed file create
 *     (`createGovernedFileEntityForStoredDocument`) and the session artifact,
 *   - the governed relations door (`relationsRouter.createCaller().create`).
 *
 * What it pins: engine off/down are answered before any file is read; each
 * refusal is a typed `VerbRefusal` with its class and code; a new file goes
 * through the one door with the acting agent, titled from its source, and is
 * linked `derived_from` each source through the governed relations door,
 * under the agent; a proposed file reports `link: "pending"` and makes no
 * edge; a failed edge is reported, never swallowed; the same bytes already
 * held are REUSED; a file the door does not keep is `PDF_RESULT_NOT_KEPT`;
 * `pdf.info` creates nothing. PLACEMENT (finding 3725e619): the door runs in
 * the home the sources share, never the caller's lens or a default space; a
 * private source, or sources homed apart, give an owner-only file (stored
 * with no space, minted un-homed, nothing reused). The real door's homing
 * and read floor are driven on PGlite in
 * `services/pdf/__tests__/pdf-placement.pglite.test.ts`.
 *
 * NOT covered here: the engine wire (stirling-client.test.ts); the doors'
 * own governance (their own suites); a live pod (the devbox/CI pglite run).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  readable: vi.fn(),
  probe: vi.fn(),
  callStirling: vi.fn(),
  storeDoc: vi.fn(),
  storeFile: vi.fn(),
  findHeld: vi.fn(),
  createCaller: vi.fn(),
  linkCreate: vi.fn(),
  /** The sources' placement rows (`sourceHomes` reads `entities`). */
  homeRows: vi.fn(),
  /** The door's check that the person may write in an explicit home. */
  membership: vi.fn(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const chain = {
    from: () => chain,
    where: async () => h.homeRows(),
  };
  return {
    ...actual,
    db: { select: () => chain },
    getWorkspaceMembership: h.membership,
  };
});

vi.mock("../../routers/file-upload.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readableFileEntity: h.readable,
  storeDocumentFromBuffer: h.storeDoc,
}));
vi.mock("../../routers/create-governed-file-entity.js", () => ({
  createGovernedFileEntityForStoredDocument: h.storeFile,
}));
vi.mock("../intake/known-source-hashes.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  findHeldFileBySha256: h.findHeld,
}));
vi.mock("../focus-sessions/record-session-artifact.js", () => ({
  recordSessionArtifact: async () => undefined,
}));
vi.mock("../../routers/relations.js", () => ({
  relationsRouter: { createCaller: h.createCaller },
}));
vi.mock("../pdf/stirling-client.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../pdf/stirling-client.js")>();
  return { ...actual, probePdfEngine: h.probe, callStirling: h.callStirling };
});

import {
  BUILTIN_VERBS,
  BUILTIN_VERB_PARAM_SCHEMAS,
  READ_ONLY_BUILTIN_VERBS,
  type BuiltinVerbContext,
} from "./builtin-verbs.js";

const SRC = "11111111-1111-4111-8111-111111111111";
const SRC_2 = "22222222-2222-4222-8222-222222222222";
const NEW_FILE = "33333333-3333-4333-8333-333333333333";
const WS = "44444444-4444-4444-8444-444444444444";
const OTHER_WS = "55555555-5555-4555-8555-555555555555";
const PDF = Buffer.from("%PDF-1.7\nresult\n%%EOF");

const ctx: BuiltinVerbContext = {
  userId: "user-1",
  workspaceId: WS,
  agentUserId: "agent-1",
  sessionId: "session-1",
};

function readableFile(over: Record<string, unknown> = {}) {
  return {
    ok: true as const,
    entity: {
      id: SRC,
      documentId: "doc-src",
      storageKey: "k/src",
      mimeType: "application/pdf",
      title: "Scan.pdf",
      size: 1234,
      deletedAt: null,
      ...over,
    },
  };
}

async function refusalOf(p: Promise<unknown>) {
  const err = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(err, "expected a refusal").toBeTruthy();
  return err as {
    name: string;
    errorClass: string;
    code: string;
    message: string;
  };
}

const run = (verb: string, params: Record<string, unknown>, c = ctx) =>
  BUILTIN_VERBS[verb]!(params, c) as Promise<Record<string, unknown>>;

const ORIGINAL_URL = process.env.STIRLING_URL;
beforeEach(() => {
  vi.clearAllMocks();
  h.probe.mockResolvedValue("ok");
  h.readable.mockResolvedValue(readableFile());
  h.callStirling.mockResolvedValue({ bytes: PDF, mimeType: "application/pdf" });
  h.storeDoc.mockResolvedValue({ documentId: "doc-new", storageKey: "k/new" });
  h.findHeld.mockResolvedValue(null);
  h.storeFile.mockResolvedValue({
    status: "created",
    fileEntityId: NEW_FILE,
    documentId: "doc-new",
  });
  h.linkCreate.mockResolvedValue({ id: "rel-1", status: "created" });
  h.createCaller.mockReturnValue({ create: h.linkCreate });
  // By default every source is a pod-wide file homed in WS.
  h.homeRows.mockImplementation(async () =>
    [SRC, SRC_2].map((id) => ({
      id,
      workspaceId: null,
      homeWorkspaceId: WS,
    }))
  );
  // The person writes in every space unless a test says otherwise.
  h.membership.mockResolvedValue({ role: "editor" });
});
afterEach(() => {
  if (ORIGINAL_URL === undefined) delete process.env.STIRLING_URL;
  else process.env.STIRLING_URL = ORIGINAL_URL;
});

describe("registration", () => {
  const VERBS = [
    "pdf.ocr",
    "pdf.compress",
    "pdf.merge",
    "pdf.split",
    "pdf.redact",
    "pdf.to_pdf",
    "pdf.to_markdown",
    "pdf.from_document",
    "pdf.info",
  ];
  it("every PDF verb has a handler and a param schema; only pdf.info is read-only", () => {
    for (const v of VERBS) {
      expect(BUILTIN_VERBS[v], v).toBeTypeOf("function");
      expect(BUILTIN_VERB_PARAM_SCHEMAS[v], v).toBeTruthy();
    }
    expect(VERBS.filter((v) => READ_ONLY_BUILTIN_VERBS.has(v))).toEqual([
      "pdf.info",
    ]);
  });
});

describe("refusals: nothing runs, the class and code say why", () => {
  it("engine OFF (no STIRLING_URL, the real probe): refused before any file is read", async () => {
    const { probePdfEngine } = await vi.importActual<
      typeof import("../pdf/stirling-client.js")
    >("../pdf/stirling-client.js");
    h.probe.mockImplementation(probePdfEngine);
    delete process.env.STIRLING_URL;
    const err = await refusalOf(run("pdf.ocr", { fileId: SRC }));
    expect(err.name).toBe("VerbRefusal");
    expect(err.code).toBe("PDF_ENGINE_OFF");
    expect(err.errorClass).toBe("provider");
    expect(h.readable).not.toHaveBeenCalled();
    expect(h.callStirling).not.toHaveBeenCalled();
    expect(h.storeFile).not.toHaveBeenCalled();
  });

  it("engine OFF refuses pdf.info too (never an empty success)", async () => {
    h.probe.mockResolvedValue("off");
    const err = await refusalOf(run("pdf.info", { fileId: SRC }));
    expect(err.code).toBe("PDF_ENGINE_OFF");
  });

  it("engine DOWN: transient PDF_ENGINE_DOWN, before any file is read", async () => {
    h.probe.mockResolvedValue("down");
    const err = await refusalOf(run("pdf.compress", { fileId: SRC }));
    expect(err.code).toBe("PDF_ENGINE_DOWN");
    expect(err.errorClass).toBe("transient");
    expect(h.readable).not.toHaveBeenCalled();
  });

  it("a missing file is target_missing; a file you cannot read is permission", async () => {
    h.readable.mockResolvedValueOnce({ ok: false, status: 404, error: "x" });
    const missing = await refusalOf(run("pdf.ocr", { fileId: SRC }));
    expect(missing.code).toBe("FILE_NOT_FOUND");
    expect(missing.errorClass).toBe("target_missing");
    expect(h.readable).toHaveBeenCalledWith("user-1", SRC);

    h.readable.mockResolvedValueOnce({ ok: false, status: 403, error: "x" });
    const forbidden = await refusalOf(run("pdf.ocr", { fileId: SRC }));
    expect(forbidden.code).toBe("FILE_NOT_READABLE");
    expect(forbidden.errorClass).toBe("permission");
    expect(h.callStirling).not.toHaveBeenCalled();
  });

  it("a trashed file, or one with no stored bytes, is target_missing", async () => {
    h.readable.mockResolvedValueOnce(readableFile({ deletedAt: new Date() }));
    expect((await refusalOf(run("pdf.ocr", { fileId: SRC }))).errorClass).toBe(
      "target_missing"
    );
    h.readable.mockResolvedValueOnce(readableFile({ storageKey: undefined }));
    const noBytes = await refusalOf(run("pdf.ocr", { fileId: SRC }));
    expect(noBytes.code).toBe("FILE_NO_BYTES");
    expect(noBytes.errorClass).toBe("target_missing");
  });

  it("a file over 100 MB is validation FILE_TOO_LARGE and is never sent", async () => {
    h.readable.mockResolvedValueOnce(readableFile({ size: 101 * 1024 * 1024 }));
    const err = await refusalOf(run("pdf.compress", { fileId: SRC }));
    expect(err.code).toBe("FILE_TOO_LARGE");
    expect(err.errorClass).toBe("validation");
    expect(h.callStirling).not.toHaveBeenCalled();
  });

  it("pdf.to_pdf refuses a type it cannot convert (UNSUPPORTED_TYPE)", async () => {
    h.readable.mockResolvedValueOnce(
      readableFile({ mimeType: "application/zip", title: "bundle.zip" })
    );
    const err = await refusalOf(run("pdf.to_pdf", { fileId: SRC }));
    expect(err.code).toBe("UNSUPPORTED_TYPE");
    expect(err.errorClass).toBe("validation");
    expect(h.callStirling).not.toHaveBeenCalled();
  });

  it("a PDF verb refuses a file that is not a PDF (NOT_A_PDF)", async () => {
    h.readable.mockResolvedValueOnce(
      readableFile({ mimeType: "image/png", title: "photo.png" })
    );
    const err = await refusalOf(run("pdf.ocr", { fileId: SRC }));
    expect(err.code).toBe("NOT_A_PDF");
    expect(h.callStirling).not.toHaveBeenCalled();
  });
});

describe("the happy path: a governed new file, linked derived_from its source", () => {
  it("pdf.ocr: engine call, governed file under the agent, governed edge under the agent", async () => {
    const out = await run("pdf.ocr", { fileId: SRC, languages: ["fra"] });

    // The engine got the stored file, named with the extension Stirling reads.
    const [spec, files] = h.callStirling.mock.calls[0]!;
    expect(spec).toMatchObject({
      path: "/api/v1/misc/ocr-pdf",
      fields: { languages: ["fra"] },
    });
    expect(files).toEqual([
      {
        storageKey: "k/src",
        filename: "Scan.pdf",
        contentType: "application/pdf",
        size: 1234,
      },
    ]);

    // The output went through the one door: stored as the agent, then the
    // GOVERNED file create, as the agent, naming the verb that made it.
    expect(h.storeDoc).toHaveBeenCalledTimes(1);
    expect(h.storeDoc.mock.calls[0]![0]).toMatchObject({
      buffer: PDF,
      mimeType: "application/pdf",
      title: "Scan (OCR)",
      filename: "Scan (OCR).pdf",
      userId: "user-1",
      workspaceId: WS,
      actorAgentUserId: "agent-1",
    });
    expect(h.storeFile).toHaveBeenCalledTimes(1);
    expect(h.storeFile.mock.calls[0]![1]).toMatchObject({
      mimeType: "application/pdf",
      title: "Scan (OCR)",
      filename: "Scan (OCR).pdf",
      userId: "user-1",
      workspaceId: WS,
      agentUserId: "agent-1",
      sessionId: "session-1",
      properties: { sourceVerb: "pdf.ocr" },
    });

    // The edge went through the governed relations door, with the agent on the
    // caller context (relations.create gates on ctx.agentUserId).
    expect(h.createCaller.mock.calls[0]![0]).toMatchObject({
      userId: "user-1",
      agentUserId: "agent-1",
      sessionId: "session-1",
    });
    expect(h.linkCreate).toHaveBeenCalledWith({
      sourceEntityId: NEW_FILE,
      targetEntityId: SRC,
      type: "derived_from",
      workspaceId: WS,
      metadata: { origin: "capability", verb: "pdf.ocr" },
    });

    expect(out).toMatchObject({
      status: "created",
      fileEntityId: NEW_FILE,
      documentId: "doc-new",
      title: "Scan (OCR)",
      mimeType: "application/pdf",
      sourceFileIds: [SRC],
      link: "linked",
      links: [{ sourceFileId: SRC, state: "linked", relationId: "rel-1" }],
    });
  });

  it("a proposed file: link is pending and no edge is attempted (no id yet)", async () => {
    h.storeFile.mockResolvedValueOnce({
      status: "proposed",
      proposalId: "prop-1",
      reviewUrl: "https://pod/open/prop-1",
      documentId: "doc-new",
    });
    const out = await run("pdf.compress", { fileId: SRC });
    expect(out).toMatchObject({
      status: "proposed",
      proposalId: "prop-1",
      reviewUrl: "https://pod/open/prop-1",
      link: "pending",
      links: [],
    });
    expect(out.fileEntityId).toBeUndefined();
    expect(h.linkCreate).not.toHaveBeenCalled();
  });

  it("pdf.merge: one edge per source; a proposed edge and a FAILED edge are both reported", async () => {
    h.readable.mockImplementation(async (_u: string, id: string) =>
      readableFile({
        id,
        title: id === SRC ? "A.pdf" : "B.pdf",
        storageKey: `k/${id}`,
      })
    );
    h.linkCreate
      .mockResolvedValueOnce({ status: "proposed", proposalId: "prop-edge" })
      .mockRejectedValueOnce(new Error("Unknown relation type"));
    const out = await run("pdf.merge", { fileIds: [SRC, SRC_2] });

    expect(
      h.callStirling.mock.calls[0]![1].map(
        (f: { filename: string }) => f.filename
      )
    ).toEqual(["A.pdf", "B.pdf"]);
    expect(h.linkCreate.mock.calls.map((c) => c[0].targetEntityId)).toEqual([
      SRC,
      SRC_2,
    ]);
    expect(out).toMatchObject({
      status: "created",
      title: "A (merged)",
      link: "failed",
      links: [
        { sourceFileId: SRC, state: "proposed", proposalId: "prop-edge" },
        {
          sourceFileId: SRC_2,
          state: "failed",
          error: "Unknown relation type",
        },
      ],
    });
  });

  it("pdf.split: a ZIP result is stored as one .zip file and says so", async () => {
    h.callStirling.mockResolvedValueOnce({
      bytes: Buffer.from([0x50, 0x4b, 3, 4]),
      mimeType: "application/zip",
    });
    const out = await run("pdf.split", { fileId: SRC, pages: "1-3" });
    expect(h.storeDoc.mock.calls[0]![0]).toMatchObject({
      mimeType: "application/zip",
      title: "Scan (pages 1-3)",
      filename: "Scan (pages 1-3).zip",
    });
    expect(out.note).toMatch(/ZIP/);
  });

  it("pdf.to_pdf: the route follows the source type and the part carries its extension", async () => {
    h.readable.mockResolvedValueOnce(
      readableFile({
        mimeType:
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        title: "Brief",
      })
    );
    await run("pdf.to_pdf", { fileId: SRC });
    const [spec, files] = h.callStirling.mock.calls[0]!;
    expect(spec.path).toBe("/api/v1/convert/file/pdf");
    expect(files[0].filename).toBe("Brief.docx");
    expect(h.storeFile.mock.calls[0]![1].title).toBe("Brief (PDF)");
  });
});

describe("placement: the sources' home, never the caller's lens (finding 3725e619)", () => {
  it("a PRIVATE source (no space, no home): owner-only, even called from WS: stored with no space, minted with none, nothing reused", async () => {
    h.homeRows.mockResolvedValueOnce([
      { id: SRC, workspaceId: null, homeWorkspaceId: null },
    ]);
    // A file of WS already holds these bytes: it is readable by WS, wider
    // than the source, so it is never the answer.
    h.findHeld.mockResolvedValue({
      fileEntityId: "held-in-ws",
      documentId: "held-doc",
      size: PDF.length,
    });
    const out = await run(
      "pdf.compress",
      { fileId: SRC },
      { ...ctx, workspaceId: WS }
    );
    expect(h.findHeld).not.toHaveBeenCalled();
    // Owner-only asks no space's membership: there is no space.
    expect(h.membership).not.toHaveBeenCalled();
    expect(h.storeDoc.mock.calls[0]![0].workspaceId).toBeNull();
    expect(h.storeFile.mock.calls[0]![1].workspaceId).toBeNull();
    // The derived_from edge still goes through the governed caller, with
    // no space on it.
    expect(h.linkCreate).toHaveBeenCalledTimes(1);
    expect(h.linkCreate.mock.calls[0]![0]).toMatchObject({
      sourceEntityId: NEW_FILE,
      targetEntityId: SRC,
      type: "derived_from",
    });
    expect(h.linkCreate.mock.calls[0]![0]).not.toHaveProperty("workspaceId");
    expect(out).toMatchObject({ status: "created", fileEntityId: NEW_FILE });
    expect(out.reused).toBeUndefined();
  });

  it("a source IN a space homes the result there, whatever the caller's lens", async () => {
    h.homeRows.mockResolvedValueOnce([
      { id: SRC, workspaceId: OTHER_WS, homeWorkspaceId: null },
    ]);
    await run("pdf.compress", { fileId: SRC }, { ...ctx, workspaceId: WS });
    // The PERSON may write in that home: asked before the engine (the
    // runner), then again by the door (the backstop), the same question.
    expect(h.membership.mock.calls.map((c) => [c[1], c[2]])).toEqual([
      [OTHER_WS, "user-1"],
      [OTHER_WS, "user-1"],
    ]);
    expect(h.findHeld.mock.calls[0]![0].workspaceId).toBe(OTHER_WS);
    expect(h.storeDoc.mock.calls[0]![0].workspaceId).toBe(OTHER_WS);
    expect(h.storeFile.mock.calls[0]![1].workspaceId).toBe(OTHER_WS);
    expect(h.linkCreate.mock.calls[0]![0].workspaceId).toBe(OTHER_WS);
  });

  it("a person who only READS the sources' home: refused BEFORE the engine (PDF_RESULT_NOT_KEPT, permission), nothing converted, stored or linked", async () => {
    h.homeRows.mockResolvedValueOnce([
      { id: SRC, workspaceId: OTHER_WS, homeWorkspaceId: null },
    ]);
    h.membership.mockResolvedValue({ role: "viewer" });
    const err = await refusalOf(
      run("pdf.compress", { fileId: SRC }, { ...ctx, workspaceId: WS })
    );
    expect(err.code).toBe("PDF_RESULT_NOT_KEPT");
    expect(err.errorClass).toBe("permission");
    // Told at once: the engine was never paid a conversion.
    expect(h.callStirling).not.toHaveBeenCalled();
    // Words for a reader, no code in them.
    expect(err.message).toContain("can’t add to the space");
    expect(err.message).not.toContain("PDF_RESULT_NOT_KEPT");
    expect(h.storeDoc).not.toHaveBeenCalled();
    expect(h.storeFile).not.toHaveBeenCalled();
    expect(h.linkCreate).not.toHaveBeenCalled();
  });

  it("pdf.merge of sources homed apart: owner-only (never the wider of the two)", async () => {
    h.readable.mockImplementation(async (_u: string, id: string) =>
      readableFile({ id, storageKey: `k/${id}` })
    );
    h.homeRows.mockResolvedValueOnce([
      { id: SRC, workspaceId: null, homeWorkspaceId: WS },
      { id: SRC_2, workspaceId: OTHER_WS, homeWorkspaceId: null },
    ]);
    await run("pdf.merge", { fileIds: [SRC, SRC_2] });
    expect(h.storeDoc.mock.calls[0]![0].workspaceId).toBeNull();
    expect(h.storeFile.mock.calls[0]![1].workspaceId).toBeNull();
  });

  it("no ambient workspace and a homed source: the source's home", async () => {
    await run("pdf.compress", { fileId: SRC }, { ...ctx, workspaceId: null });
    expect(h.storeFile.mock.calls[0]![1].workspaceId).toBe(WS);
    expect(h.linkCreate.mock.calls[0]![0].workspaceId).toBe(WS);
  });
});

describe("through the one door: reuse and an output not kept", () => {
  it("the same bytes the person already holds in this space: that file is the result, linked, nothing new stored", async () => {
    h.findHeld.mockResolvedValueOnce({
      fileEntityId: "held-file",
      documentId: "held-doc",
      size: PDF.length,
    });
    const out = await run("pdf.compress", { fileId: SRC });
    expect(h.storeDoc).not.toHaveBeenCalled();
    expect(h.storeFile).not.toHaveBeenCalled();
    expect(h.linkCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceEntityId: "held-file",
        targetEntityId: SRC,
        type: "derived_from",
      })
    );
    expect(out).toMatchObject({
      status: "created",
      reused: true,
      fileEntityId: "held-file",
      documentId: "held-doc",
      link: "linked",
    });
  });

  it("a file create the governance refuses: PDF_RESULT_NOT_KEPT, class permission, no edge", async () => {
    const { TRPCError } = await import("@trpc/server");
    h.storeFile.mockRejectedValueOnce(
      new TRPCError({ code: "FORBIDDEN", message: "not in this space" })
    );
    const err = await refusalOf(run("pdf.ocr", { fileId: SRC }));
    expect(err.name).toBe("VerbRefusal");
    expect(err.code).toBe("PDF_RESULT_NOT_KEPT");
    expect(err.errorClass).toBe("permission");
    expect(err.message).toContain("not in this space");
    expect(h.linkCreate).not.toHaveBeenCalled();
  });

  it("an engine output over the door's 10 MB default is still kept (the engine's own bound holds)", async () => {
    const big = Buffer.concat([PDF, Buffer.alloc(11 * 1024 * 1024)]);
    h.callStirling.mockResolvedValueOnce({
      bytes: big,
      mimeType: "application/pdf",
    });
    const out = await run("pdf.ocr", { fileId: SRC });
    expect(out).toMatchObject({ status: "created", size: big.length });
    expect(h.storeDoc.mock.calls[0]![0].buffer.length).toBe(big.length);
  });
});

describe("pdf.info reads only", () => {
  it("returns the engine's JSON and creates nothing", async () => {
    h.callStirling.mockResolvedValueOnce({
      bytes: Buffer.from(
        JSON.stringify({ BasicInfo: { "Number of pages": 3 } })
      ),
      mimeType: "application/json",
    });
    const out = await run("pdf.info", { fileId: SRC });
    expect(out).toEqual({
      fileId: SRC,
      info: { BasicInfo: { "Number of pages": 3 } },
    });
    expect(h.callStirling.mock.calls[0]![0].path).toBe(
      "/api/v1/security/get-info-on-pdf"
    );
    expect(h.storeFile).not.toHaveBeenCalled();
    expect(h.createCaller).not.toHaveBeenCalled();
  });
});
