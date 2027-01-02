/**
 * The PDF verbs' one runner (PDF tools W1): pod PDFs in, a NEW pod file out.
 *
 *   1. Is the engine there? (`probePdfEngine`) — "off" and "down" are answered
 *      before any file is read or any work is done.
 *   2. The read floor, per source: `readableFileEntity` under the caller (the
 *      registered `entities` rule, a key's grant ANDed), then: in the trash or
 *      no stored bytes → `target_missing`; over 100 MB → `validation`; a type
 *      the verb cannot take → `validation`.
 *   3. Where the result would be kept (`outputHomeOf`), and whether the
 *      person may add to it: a person who only READS that space is refused
 *      HERE (`PDF_RESULT_NOT_KEPT`, class permission), before the engine is
 *      paid a conversion. The question is the door's own
 *      (`personCanWriteSpace`); the door asks it again as the backstop.
 *   3b. The engine call (`callStirling`): the stored bytes stream from storage
 *      to the engine; the result comes back buffered (≤ 50 MB) and sniffed.
 *   4+5. The output, through THE one door for outside media
 *      (`holdExternalMedia`, bytes in hand): the governed `file` create (honest
 *      `ai_agent` provenance for an agent, created or proposed; the same bytes
 *      the person already holds in this space are REUSED, never a second
 *      file), then its link step: one `derived_from` edge per source (new
 *      file → source) through the governed `relations.create` caller the
 *      handler built. A proposed file has no id yet, so its links are
 *      honestly `pending`, never faked. The source is never overwritten; an
 *      output the door does not keep is a refusal (`PDF_RESULT_NOT_KEPT`).
 *
 * `pdf.info` keeps nothing (no step 3): it stops after step 3b and returns
 * the engine's JSON.
 *
 * `pdf.from_document` (`runPdfFromDocument`) has a DOCUMENT as its source, not
 * a file: the document's own read floor (`loadReadableDocument`), its readable
 * form (`readableMarkdown`: every embed becomes its prose, so no `:::synap`
 * directive reaches the engine) sent as a `.md` to the Markdown route, then
 * the same steps 4-5, linked `derived_from` the document's entity. An HTML page
 * is printed by the pod's own browser instead (`page-print.ts`), as stored and
 * laid out for the `paper` asked for (A4 when none is): its scripts are off and
 * no pod read answers it there. A document
 * with a RELEASE prints the release (not a newer draft) and records which one
 * (`sourceVersionId`, `releaseNumber`, and on the edge's metadata).
 *
 * WHERE THE NEW FILE LANDS (finding 3725e619): in the HOME its sources share
 * (`outputHomeOf`), so it is readable by exactly the sources' readers. A
 * private source (no space, no home), or sources homed apart, make the output
 * owner-only. Never the caller's lens and never the person's default space:
 * either could hand a private source's contents to a whole space. The door
 * is told that home (`home: { kind: "space" }`), or `home: { kind:
 * "owner-only" }` when there is none (bytes stored pod-personal, file minted
 * un-homed, nothing reused).
 *
 * NEVER the ungoverned writers (`store-entity-source-blob.ts`,
 * `uploadBufferAsFileEntity`, `createFileEntityForStoredDocument`).
 */
import { parsePaper } from "@synap-core/markdown-core/made-page";
import { Readable } from "node:stream";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { scanContainers, splitLines } from "@synap-core/markdown-core/scan";
import {
  db,
  entities,
  EntityBodyService,
  eventRepository,
  getActingAgentUserId,
  isTextMediaType,
} from "@synap/database";
import type { HeldMediaLink } from "@synap-core/types/capability-media";
import {
  heldMediaFailureSentence,
  holdExternalMedia,
  personCanWriteSpace,
} from "../media-copy/hold-external-media.js";
import { homeOfMadeFrom } from "../../access/session-visibility.js";
import type { DocumentRow } from "../../utils/document-edit-access.js";
import type { ProviderFileRef } from "../../connectors/provider-file-body.js";
import type { BuiltinVerbContext } from "../capabilities/builtin-verbs.js";
import {
  readableMarkdown,
  readOmitsStoredBody,
  readsAsMarkdown,
} from "../document-patch/read-document.js";
import { pdfText, type PdfCopyKey } from "./copy.js";
import {
  PDF_VERB_PARAMS,
  type PdfFileVerb,
  type PdfTransformVerb,
  type PdfVerbInput,
} from "./params.js";
import {
  callStirling,
  engineDownRefusal,
  engineOffRefusal,
  PDF_INPUT_MAX_BYTES,
  probePdfEngine,
  refuse,
  STIRLING_RESPONSE_MAX_BYTES,
  stirlingCallFor,
  toPdfRouteFor,
  type PdfEngineState,
  type StirlingDeps,
  type StirlingResult,
  type ToPdfRoute,
} from "./stirling-client.js";
import { PDF_REFUSAL_CODES } from "./refusal-codes.js";
import { printPage, probePageRender } from "./page-print.js";

/** The relation each new file carries to each of its sources. */
export const DERIVED_FROM = "derived_from";

/** The governed `relations.create` caller — the one procedure this runner uses. */
export interface DerivedLinkCaller {
  create(input: {
    sourceEntityId: string;
    targetEntityId: string;
    type: string;
    workspaceId?: string;
    metadata?: Record<string, unknown>;
  }): Promise<unknown>;
}

type PdfVerbCtx = Pick<
  BuiltinVerbContext,
  "userId" | "workspaceId" | "agentUserId" | "sessionId"
>;

export interface PdfDerivedLink {
  sourceFileId: string;
  state: "linked" | "proposed" | "failed";
  relationId?: string;
  proposalId?: string;
  /** Why the link was not made (the relation door's own words). */
  error?: string;
}

export interface PdfVerbResult {
  /** `created`: the file exists now. `proposed`: it lands on approval. */
  status: "created" | "proposed";
  /**
   * The person already held these exact bytes as a file in this space: that
   * file is the result (`fileEntityId`), nothing new was stored.
   */
  reused?: true;
  fileEntityId?: string;
  proposalId?: string;
  reviewUrl?: string;
  documentId: string;
  title: string;
  mimeType: string;
  size: number;
  /** The entities the new file is `derived_from` (a document's: its entity). */
  sourceFileIds: string[];
  /** `pdf.from_document` only: the document that was printed. */
  sourceDocumentId?: string;
  /**
   * `pdf.from_document` only, and only when the document had a release: the
   * `document_versions` row (and its release number) the file was printed
   * from. Absent = the live body was printed.
   */
  sourceVersionId?: string;
  releaseNumber?: number;
  /**
   * The `derived_from` edges as a whole: `linked` (all made), `proposed` (at
   * least one awaits review, none failed), `failed` (at least one was not
   * made: see `links`), `pending` (the file itself awaits review, so no edge
   * can exist yet), `none` (the source document has no entity to link to).
   */
  link: "linked" | "proposed" | "failed" | "pending" | "none";
  links: PdfDerivedLink[];
  /** A fact about the result the caller should pass on (split → one ZIP). */
  note?: string;
}

interface SourceFile {
  id: string;
  title: string;
  mimeType: string;
  storageKey: string;
  size: number;
}

/**
 * Where a source's readers are decided: the space it lives in, else the space
 * a pod-wide row is homed in (0355); null = no space, owner-only.
 */
export function sourceHomeOf(row: {
  workspaceId?: string | null;
  homeWorkspaceId?: string | null;
}): string | null {
  return row.workspaceId ?? row.homeWorkspaceId ?? null;
}

/**
 * THE placement of every PDF output: the home ALL its sources share, else
 * none (owner-only). A merge of a private file and a space's file is private;
 * two files of one space stay in that space. The media door then homes the
 * new file there only when the person may write in that space (else it
 * refuses: `denied`), so the result is never wider than its sources.
 */
export function outputHomeOf(homes: readonly (string | null)[]): string | null {
  const first = homes[0] ?? null;
  if (!first) return null;
  return homes.every((home) => home === first) ? first : null;
}

/** Run a verb that makes a new file from pod files. */
export async function runPdfVerb(
  verb: PdfFileVerb,
  params: Record<string, unknown>,
  ctx: PdfVerbCtx,
  { caller }: { caller: DerivedLinkCaller },
  deps: StirlingDeps = {}
): Promise<PdfVerbResult> {
  const input = PDF_VERB_PARAMS[verb].parse(params) as PdfVerbInput<
    typeof verb
  >;
  await assertEngineUp(deps);

  const ids =
    verb === "pdf.merge"
      ? (input as PdfVerbInput<"pdf.merge">).fileIds
      : [(input as { fileId: string }).fileId];
  const sources = await loadSources(ctx.userId, ids);

  let route: ToPdfRoute | undefined;
  if (verb === "pdf.to_pdf") {
    const src = sources[0]!;
    const found = toPdfRouteFor(src.mimeType);
    if (!found) {
      throw refuse(
        pdfText("pdf.refusal.unsupported_type", {
          file: src.title,
          mime: src.mimeType,
        }),
        "validation",
        PDF_REFUSAL_CODES.unsupportedType
      );
    }
    route = found;
  } else {
    for (const src of sources) assertPdf(src);
  }

  const sourceFileIds = sources.map((s) => s.id);
  const home = outputHomeOf(await sourceHomes(sourceFileIds));
  await assertMayKeepIn(ctx.userId, home);

  const spec = stirlingCallFor(verb, input, route);
  const result = await callStirling(
    spec,
    sources.map((s) => fileRef(s, route?.extension ?? "pdf")),
    deps
  );

  const title = pdfText(TITLE_KEYS[verb], {
    source: baseName(sources[0]!.title),
    pages:
      verb === "pdf.split" ? (input as PdfVerbInput<"pdf.split">).pages : "",
  });
  return fileTheResult({
    verb,
    result,
    title,
    home,
    sourceEntityIds: sourceFileIds,
    note:
      verb === "pdf.split" && result.mimeType === "application/zip"
        ? pdfText("pdf.note.split_zip")
        : undefined,
    ctx,
    // The governed relations call, made HERE so the edge's door is visible
    // in the runner (synap-core-risky-verbs-reenter-a-governed-door).
    link: (edge) => caller.create(edge),
  });
}

/**
 * `pdf.from_document` — one pod DOCUMENT printed as a new PDF file: its
 * readable Markdown on the engine's Markdown route, or an HTML page on its
 * HTML route, linked `derived_from` the document's entity and homed where the
 * document is read.
 */
export async function runPdfFromDocument(
  params: Record<string, unknown>,
  ctx: PdfVerbCtx,
  { caller }: { caller: DerivedLinkCaller },
  deps: StirlingDeps = {}
): Promise<PdfVerbResult> {
  const { documentId, paper: rawPaper } =
    PDF_VERB_PARAMS["pdf.from_document"].parse(params);
  assertUp(await pdfOfDocumentEngine(ctx.userId, documentId, deps));

  const source = await loadSourceDocument(ctx.userId, documentId);
  await assertMayKeepIn(ctx.userId, source.home);
  const result =
    source.mimeType === "text/html"
      ? await printPage(
          {
            html: source.content,
            title: source.title,
            // Nobody asked for a header: none.
            paper: source.slides
              ? null
              : parsePaper(rawPaper ?? { header: "none" }),
          },
          deps
        )
      : await printMarkdown(documentId, source, deps);

  return fileTheResult({
    verb: "pdf.from_document",
    result,
    title: pdfText("pdf.title.from_document", { source: source.title }),
    home: source.home,
    sourceEntityIds: source.entityId ? [source.entityId] : [],
    sourceDocumentId: documentId,
    ...(source.release ? { sourceRelease: source.release } : {}),
    ctx,
    // The governed relations call, made HERE so the edge's door is visible
    // in the runner (synap-core-risky-verbs-reenter-a-governed-door).
    link: (edge) => caller.create(edge),
  });
}

/** A text document through Stirling's Markdown route. */
async function printMarkdown(
  documentId: string,
  source: SourceDocument,
  deps: StirlingDeps
): Promise<StirlingResult> {
  const route = toPdfRouteFor(source.mimeType)!;
  const bytes = Buffer.from(source.content, "utf8");
  // The engine reads its parts from storage; this document's readable form is
  // stored nowhere, so its one part is served from memory under a key that
  // names nothing in the pod's storage.
  const key = `pdf-from-document/${documentId}.${route.extension}`;
  return callStirling(
    stirlingCallFor("pdf.from_document", { documentId }, route),
    [
      {
        storageKey: key,
        filename: `${safeFileStem(baseName(source.title))}.${route.extension}`,
        contentType: source.mimeType,
        size: bytes.length,
      },
    ],
    { ...deps, storage: memoryPart(key, bytes, source.mimeType) }
  );
}

/**
 * Steps 4-5, shared by every verb that makes a file: the result through THE
 * one door for outside media (`holdExternalMedia`), homed in `home`
 * (`outputHomeOf`; null = owner-only), then its link step: one `derived_from`
 * edge per source entity through the governed relations caller the runner
 * built (`link`).
 */
async function fileTheResult(args: {
  verb: PdfTransformVerb;
  result: StirlingResult;
  title: string;
  home: string | null;
  sourceEntityIds: readonly string[];
  sourceDocumentId?: string;
  /** `pdf.from_document` printed a RELEASE: which one (recorded on the edge). */
  sourceRelease?: SourceRelease;
  note?: string;
  ctx: PdfVerbCtx;
  /** One `derived_from` edge through the governed `relations.create`. */
  link: DerivedLinkCaller["create"];
}): Promise<PdfVerbResult> {
  const { verb, result, title, home, ctx, link: makeEdge, note } = args;
  const filename = `${safeFileStem(title)}.${extensionOf(result.mimeType)}`;
  const agentUserId = getActingAgentUserId() ?? ctx.agentUserId ?? undefined;

  const sourceFileIds = [...args.sourceEntityIds];
  const report = await holdExternalMedia(
    {
      sources: [{ bytes: result.bytes, mime: result.mimeType, name: filename }],
      // No `workspaceId`: the home below decides, never the caller's lens or
      // the person's default space (finding 3725e619).
      actor: {
        userId: ctx.userId,
        ...(agentUserId ? { agentUserId } : {}),
        sessionId: ctx.sessionId ?? null,
      },
      // The sources' home, readable by exactly the sources' readers. The door
      // checks the person may write there (a reader who may not is refused:
      // `PDF_RESULT_NOT_KEPT`, class permission). No shared home: owner-only,
      // stored pod-personal, minted un-homed, never reused from the ledger.
      home: home
        ? { kind: "space", workspaceId: home }
        : { kind: "owner-only" },
      origin: { kind: "capability", verb },
      // The engine's output is buffered up to its own bound (the one it had
      // before this door), not the door's 10 MB default.
      policy: {
        bufferedMaxBytes: STIRLING_RESPONSE_MAX_BYTES,
        maxBytes: STIRLING_RESPONSE_MAX_BYTES,
      },
      as: { kind: "file", title },
      // One edge per distinct source, new file → source.
      links: {
        entities: [...new Set(sourceFileIds)].map((entityId) => ({
          entityId,
          relation: DERIVED_FROM,
          // Which release the file was printed from, on the edge itself.
          ...(args.sourceRelease
            ? {
                metadata: {
                  sourceVersionId: args.sourceRelease.versionId,
                  releaseNumber: String(args.sourceRelease.releaseNumber),
                },
              }
            : {}),
        })),
      },
    },
    // The governed relations call the runner built (`caller.create` stays in
    // the runner: synap-core-risky-verbs-reenter-a-governed-door follows the
    // caller exactly one hop).
    { createRelation: (input) => makeEdge(input) }
  );
  const item = report.items[0]!;
  if (item.status === "failed") {
    throw refuse(
      pdfText("pdf.refusal.not_kept", { why: heldMediaFailureSentence(item) }),
      item.reason === "denied" ? "permission" : "provider",
      PDF_REFUSAL_CODES.resultNotKept
    );
  }

  const base = {
    documentId: item.documentId!,
    title,
    mimeType: result.mimeType,
    size: result.bytes.length,
    sourceFileIds,
    ...(args.sourceDocumentId
      ? { sourceDocumentId: args.sourceDocumentId }
      : {}),
    ...(args.sourceRelease
      ? {
          sourceVersionId: args.sourceRelease.versionId,
          releaseNumber: args.sourceRelease.releaseNumber,
        }
      : {}),
    ...(note ? { note } : {}),
  };

  if (item.status === "proposed") {
    return {
      status: "proposed",
      ...(item.proposalId ? { proposalId: item.proposalId } : {}),
      ...(item.reviewUrl ? { reviewUrl: item.reviewUrl } : {}),
      ...base,
      link: "pending",
      links: [],
    };
  }

  // Each edge through the governed relations door; an edge that fails is
  // REPORTED (the file already exists and is not undone), never swallowed.
  const links = item.links.map(derivedLinkOf);
  const link =
    links.length === 0
      ? "none"
      : links.some((l) => l.state === "failed")
        ? "failed"
        : links.some((l) => l.state === "proposed")
          ? "proposed"
          : "linked";

  return {
    status: "created",
    ...(item.status === "reused" ? { reused: true as const } : {}),
    fileEntityId: item.fileEntityId!,
    ...base,
    link,
    links,
  };
}

/**
 * The door's account of one edge, in this verb's words: an edge made now or
 * already there is `linked`. (`pending` is only ever on a PROPOSED file,
 * answered above with no edge.)
 */
function derivedLinkOf(l: HeldMediaLink): PdfDerivedLink {
  if (l.state === "linked" || l.state === "exists") {
    return {
      sourceFileId: l.target,
      state: "linked",
      ...(l.relationId ? { relationId: l.relationId } : {}),
    };
  }
  if (l.state === "proposed") {
    return {
      sourceFileId: l.target,
      state: "proposed",
      ...(l.proposalId ? { proposalId: l.proposalId } : {}),
    };
  }
  return {
    sourceFileId: l.target,
    state: "failed",
    error: l.error ?? "the link was not made",
  };
}

/**
 * Each source's home, in the order given. Read AFTER the read floor let the
 * caller see every source (`loadSources`), so it names only rows the caller
 * may read.
 */
async function sourceHomes(ids: readonly string[]): Promise<(string | null)[]> {
  const rows = await db
    .select({
      id: entities.id,
      workspaceId: entities.workspaceId,
      homeWorkspaceId: entities.homeWorkspaceId,
    })
    .from(entities)
    .where(inArray(entities.id, [...new Set(ids)]));
  const byId = new Map(rows.map((r) => [r.id, sourceHomeOf(r)]));
  return ids.map((id) => byId.get(id) ?? null);
}

interface SourceDocument {
  title: string;
  /** What the engine is sent: the readable Markdown, or the page's HTML. */
  content: string;
  mimeType: "text/markdown" | "text/html";
  /** A made page of slides: each is its own sheet, whatever paper is asked. */
  slides: boolean;
  /** The document's entity (the `derived_from` target), when it has one. */
  entityId: string | null;
  /** Where its readers are decided (`sourceHomeOf`). */
  home: string | null;
  /** Set when `content` is the document's RELEASE, not its live body. */
  release?: SourceRelease;
}

interface SourceRelease {
  versionId: string;
  releaseNumber: number;
}

/**
 * The document's RELEASE body (versions plan b24e4f1a, slice 5), through the
 * one `at` resolver (`readDocumentAt(…, "released")`: the pointer joined on
 * id + document + kind = release, so a dangling or foreign pointer is "no
 * release"). null = print the live body: no release, or a release whose body
 * is not text. Any other refusal of the resolver stands.
 */
async function releaseBodyOf(
  userId: string,
  documentId: string
): Promise<{ content: string; release: SourceRelease } | null> {
  const { readDocumentAt } =
    await import("../document-patch/read-document-at.js");
  const { DOCUMENT_AT_RELEASED, isNoReleaseMiss } =
    await import("../document-patch/document-at.js");
  let read: Awaited<ReturnType<typeof readDocumentAt>>;
  try {
    read = await readDocumentAt(userId, documentId, DOCUMENT_AT_RELEASED);
  } catch (err) {
    if (isNoReleaseMiss(err)) return null;
    throw err;
  }
  const { release, versionId } = read.at;
  if (read.omitted || !release || !versionId) return null;
  return {
    content: read.content,
    release: { versionId, releaseNumber: release.number },
  };
}

/** A page this pod made as slides (`metadata.madeFrom`). */
function isMadeSlides(metadata: unknown): boolean {
  const from = (
    metadata as {
      madeFrom?: { recipe?: { type?: unknown }; look?: unknown };
    } | null
  )?.madeFrom;
  // (`look`: a page made before recipes.)
  return from?.recipe?.type === "slides" || from?.look === "slides";
}

/**
 * The document's read floor, then its readable form. The floor is the one
 * `documents.get` reads through (`loadReadableDocument`: owner, space member,
 * a share; a key's grant ANDed), so an unreadable document is refused here,
 * before anything is sent to the engine. Only a text document under the
 * markdown read bound (`readsAsMarkdown`) is parsed. An HTML page is never
 * parsed here: it goes as stored, under the page door's own size cap.
 */
async function loadSourceDocument(
  userId: string,
  documentId: string
): Promise<SourceDocument> {
  const doc = await readableDocumentRow(userId, documentId);
  const title = doc.title?.trim() || pdfText("pdf.untitled_document");
  const notText = () =>
    refuse(
      pdfText("pdf.refusal.not_a_text_document", {
        document: title,
        type: doc.mimeType?.trim() || doc.type,
      }),
      "validation",
      PDF_REFUSAL_CODES.notATextDocument
    );
  // A stored body that is not text is refused from the ROW, never downloaded.
  const mime = doc.mimeType?.trim().toLowerCase() ?? "";
  const isPage = doc.type === "html";
  if (
    readOmitsStoredBody(doc) ||
    (doc.type !== "markdown" && doc.type !== "text" && !isPage) ||
    (mime !== "" && !isTextMediaType(mime))
  ) {
    throw notText();
  }
  // A released document prints its RELEASE (what was agreed), never a newer
  // draft; one never released prints the live body, as before. A reader of
  // released versions only never reaches the live body: with no release they
  // were refused above, and a release that is not text is not printed.
  const released = await releaseBodyOf(userId, documentId);
  let content: string;
  if (released) {
    content = released.content;
  } else if (await readsReleasedOnly(userId, doc)) {
    throw notText();
  } else {
    const body = await new EntityBodyService(db, eventRepository).getBytes(
      documentId
    );
    content =
      body?.kind === "bytes"
        ? body.buffer.toString("utf-8")
        : body?.kind === "inline"
          ? body.content
          : "";
    if (body?.kind === "external") throw notText();
  }
  // The one parse bound (`read-never-parses-unbounded-content`).
  if (!isPage && !readsAsMarkdown(doc, content)) throw notText();

  return {
    title,
    content: isPage ? content : printableMarkdown(content),
    mimeType: isPage ? "text/html" : "text/markdown",
    slides: isPage && isMadeSlides(doc.metadata),
    ...(released ? { release: released.release } : {}),
    ...(await documentHolder(documentId, doc)),
  };
}

/** The version rule of `documents.get`: does this person get releases only? */
async function readsReleasedOnly(
  userId: string,
  doc: DocumentRow
): Promise<boolean> {
  const { isReleasedOnlyReader } =
    await import("../../utils/document-edit-access.js");
  return isReleasedOnlyReader(userId, doc);
}

/**
 * The document's row on its read floor (`loadReadableDocument`, the floor
 * `documents.get` reads through), or the refusal `DOCUMENT_NOT_READABLE`: for
 * a document that is absent, not the person's to read, in the trash, or with
 * no release for a person who reads releases only. The row only, never its
 * stored body.
 */
async function readableDocumentRow(userId: string, documentId: string) {
  const { loadReadableDocument } =
    await import("../../utils/document-edit-access.js");
  const notReadable = () =>
    refuse(
      pdfText("pdf.refusal.document_not_readable", { documentId }),
      "permission",
      PDF_REFUSAL_CODES.documentNotReadable
    );
  let doc: Awaited<ReturnType<typeof loadReadableDocument>>;
  try {
    doc = await loadReadableDocument(userId, documentId);
  } catch (err) {
    // The floor answers NOT_FOUND for both "absent" and "not yours".
    if ((err as { code?: unknown } | null)?.code === "NOT_FOUND") {
      throw notReadable();
    }
    throw err;
  }
  if (doc.deletedAt) throw notReadable();
  if (await readsReleasedOnly(userId, doc)) {
    const { currentReleaseOf } =
      await import("../document-patch/read-document-at.js");
    const { isNoReleaseMiss } =
      await import("../document-patch/document-at.js");
    try {
      await currentReleaseOf(doc);
    } catch (err) {
      if (!isNoReleaseMiss(err)) throw err;
      throw refuse(
        pdfText("pdf.refusal.document_not_released", {
          document: doc.title?.trim() || pdfText("pdf.untitled_document"),
        }),
        "permission",
        PDF_REFUSAL_CODES.documentNotReadable
      );
    }
  }
  return doc;
}

/**
 * The entity whose body this document is (`entities.document_id`, owned by
 * the document's owner): the link target, and where its readers are decided.
 * Without one, the document's own space decides. A session's document opens for
 * that session's people only: what is made from it is the maker's own.
 */
async function documentHolder(
  documentId: string,
  doc: { userId: string; workspaceId: string | null }
): Promise<Pick<SourceDocument, "entityId" | "home">> {
  const [holder] = await db
    .select({
      id: entities.id,
      workspaceId: entities.workspaceId,
      homeWorkspaceId: entities.homeWorkspaceId,
    })
    .from(entities)
    .where(
      and(
        eq(entities.documentId, documentId),
        eq(entities.userId, doc.userId),
        isNull(entities.deletedAt)
      )
    )
    .limit(1);
  return {
    entityId: holder?.id ?? null,
    home: await homeOfMadeFrom(
      documentId,
      sourceHomeOf(holder ?? { workspaceId: doc.workspaceId })
    ),
  };
}

/**
 * Would `pdf.from_document` keep this document's PDF for this person? Its
 * step 3 (`assertMayKeepIn`), asked with nothing converted: the document's
 * row and its holder only, never its stored body. What a document page's
 * Export menu reads, so "PDF on the pod" is off WITH its reason for a person
 * who reads the document but may not add to the space it is kept in. The
 * document goes through the run's own floor (`readableDocumentRow`): one the
 * person cannot read, or one in the trash, is refused as the run refuses it
 * (`DOCUMENT_NOT_READABLE`), so this read never says `ok` for a document the
 * run would not print.
 */
export async function pdfOfDocumentKeep(
  userId: string,
  documentId: string
): Promise<"ok" | "read_only"> {
  const doc = await readableDocumentRow(userId, documentId);
  const { home } = await documentHolder(documentId, doc);
  return (await mayKeepIn(userId, home)) ? "ok" : "read_only";
}

/**
 * The engine that would print this document: the pod's own browser for a web
 * page (`page-print.ts`), Stirling for text. The row on its read floor only.
 */
export async function pdfOfDocumentEngine(
  userId: string,
  documentId: string,
  deps: StirlingDeps = {}
): Promise<PdfEngineState> {
  const doc = await readableDocumentRow(userId, documentId);
  return doc.type === "html" ? probePageRender(deps) : probePdfEngine(deps);
}

/**
 * What the engine is sent: the readable form (every embed as its prose), then
 * every remaining `synap-*` container (a section, columns) unwrapped: its
 * opener and closer lines dropped, its text kept. The engine renders plain
 * Markdown, so a directive would print as literal `:::synap-…` text. Lines in
 * a code fence are content and stay (the scanner skips fences). The caller
 * has already bounded `markdown` (`readsAsMarkdown`); the scan is the line
 * scanner, not the parse.
 */
export function printableMarkdown(markdown: string): string {
  const readable = readableMarkdown(markdown);
  const drop = new Set<number>();
  for (const c of scanContainers(readable).containers) {
    if (!c.name.startsWith("synap-") || !c.terminated) continue;
    drop.add(c.startLine);
    drop.add(c.endLine);
  }
  if (drop.size === 0) return readable;
  return splitLines(readable)
    .filter((_, i) => !drop.has(i))
    .join("\n");
}

/** A one-object storage that serves `bytes` under `key` (the engine's part). */
function memoryPart(
  key: string,
  bytes: Buffer,
  contentType: string
): NonNullable<StirlingDeps["storage"]> {
  return {
    async downloadStream(path) {
      if (path !== key) throw new Error(`No in-memory part at ${path}`);
      const stream = Readable.from([bytes]);
      return {
        body: stream,
        size: bytes.length,
        contentType,
        cancel: () => void stream.destroy(),
      };
    },
  };
}

/** `pdf.info` — the engine's report on one PDF. Creates nothing. */
export async function runPdfInfo(
  params: Record<string, unknown>,
  ctx: PdfVerbCtx,
  deps: StirlingDeps = {}
): Promise<{ fileId: string; info: unknown }> {
  const input = PDF_VERB_PARAMS["pdf.info"].parse(params);
  await assertEngineUp(deps);
  const [src] = await loadSources(ctx.userId, [input.fileId]);
  assertPdf(src!);
  const result = await callStirling(
    stirlingCallFor("pdf.info", input),
    [fileRef(src!, "pdf")],
    deps
  );
  let info: unknown;
  try {
    info = JSON.parse(result.bytes.toString("utf8"));
  } catch {
    throw refuse(
      pdfText("pdf.refusal.bad_output", {
        expected: pdfText("pdf.expected.json"),
      }),
      "provider",
      PDF_REFUSAL_CODES.badOutput
    );
  }
  return { fileId: src!.id, info };
}

/**
 * Step 3: may the person add the result to its home? Asked BEFORE the engine
 * converts anything, so a person who only reads that space is told at once,
 * not after a conversion of up to minutes. The question is the media door's
 * own (`personCanWriteSpace`, what `holdExternalMedia` asks of an explicit
 * home); the door asks it again when the file is kept (the backstop). No home
 * (owner-only): the file is the person's own, nothing to ask.
 */
async function assertMayKeepIn(
  userId: string,
  home: string | null
): Promise<void> {
  if (await mayKeepIn(userId, home)) return;
  throw refuse(
    pdfText("pdf.refusal.home_read_only"),
    "permission",
    PDF_REFUSAL_CODES.resultNotKept
  );
}

async function mayKeepIn(
  userId: string,
  home: string | null
): Promise<boolean> {
  return !home || personCanWriteSpace(userId, home);
}

async function assertEngineUp(deps: StirlingDeps): Promise<void> {
  assertUp(await probePdfEngine(deps));
}

function assertUp(state: PdfEngineState): void {
  if (state === "off") throw engineOffRefusal();
  if (state === "down") throw engineDownRefusal();
}

/** The read floor + the facts the engine call needs, per source, in order. */
async function loadSources(
  userId: string,
  ids: readonly string[]
): Promise<SourceFile[]> {
  const { readableFileEntity } = await import("../../routers/file-upload.js");
  const out: SourceFile[] = [];
  for (const id of ids) {
    const readable = await readableFileEntity(userId, id);
    if (!readable.ok) {
      throw readable.status === 404
        ? refuse(
            pdfText("pdf.refusal.file_not_found", { fileId: id }),
            "target_missing",
            PDF_REFUSAL_CODES.fileNotFound
          )
        : refuse(
            pdfText("pdf.refusal.file_not_readable", { fileId: id }),
            "permission",
            PDF_REFUSAL_CODES.fileNotReadable
          );
    }
    const { entity } = readable;
    if (entity.deletedAt) {
      throw refuse(
        pdfText("pdf.refusal.file_not_found", { fileId: id }),
        "target_missing",
        PDF_REFUSAL_CODES.fileNotFound
      );
    }
    if (!entity.storageKey) {
      throw refuse(
        pdfText("pdf.refusal.file_no_bytes", { fileId: id }),
        "target_missing",
        PDF_REFUSAL_CODES.fileNoBytes
      );
    }
    const title = entity.title?.trim() || pdfText("pdf.untitled_source");
    if (entity.size !== null && entity.size > PDF_INPUT_MAX_BYTES) {
      throw refuse(
        pdfText("pdf.refusal.file_too_large", {
          file: title,
          mb: PDF_INPUT_MAX_BYTES / (1024 * 1024),
        }),
        "validation",
        PDF_REFUSAL_CODES.fileTooLarge
      );
    }
    out.push({
      id,
      title,
      mimeType: (entity.mimeType ?? "application/octet-stream")
        .split(";")[0]!
        .trim()
        .toLowerCase(),
      storageKey: entity.storageKey,
      // Unknown size: the encoder's streamed cap still holds the 100 MB line.
      size: entity.size ?? 0,
    });
  }
  return out;
}

function assertPdf(src: SourceFile): void {
  if (src.mimeType === "application/pdf") return;
  throw refuse(
    pdfText("pdf.refusal.not_a_pdf", { file: src.title, mime: src.mimeType }),
    "validation",
    PDF_REFUSAL_CODES.notAPdf
  );
}

/** The part the engine receives; its NAME carries the extension Stirling reads. */
function fileRef(src: SourceFile, extension: string): ProviderFileRef {
  return {
    storageKey: src.storageKey,
    filename: `${safeFileStem(baseName(src.title))}.${extension}`,
    contentType: src.mimeType,
    size: src.size,
  };
}

const TITLE_KEYS = {
  "pdf.ocr": "pdf.title.ocr",
  "pdf.compress": "pdf.title.compress",
  "pdf.merge": "pdf.title.merge",
  "pdf.split": "pdf.title.split",
  "pdf.redact": "pdf.title.redact",
  "pdf.to_pdf": "pdf.title.to_pdf",
  "pdf.to_markdown": "pdf.title.to_markdown",
} as const satisfies Record<PdfFileVerb, PdfCopyKey>;

/** A title without a trailing file extension ("Report.pdf" → "Report"). */
function baseName(title: string): string {
  return title.replace(/\.[A-Za-z0-9]{1,5}$/, "").trim() || title;
}

/** A filename stem: no path separators or control characters, bounded. */
function safeFileStem(name: string): string {
  const stem = name
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  return stem || "file";
}

function extensionOf(mimeType: string): string {
  switch (mimeType) {
    case "application/zip":
      return "zip";
    case "text/markdown":
      return "md";
    default:
      return "pdf";
  }
}
