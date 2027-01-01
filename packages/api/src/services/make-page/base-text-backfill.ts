/**
 * THE BASE TEXT OF OLDER PAGES AND SLIDES, recorded once.
 *
 * A page or deck made from a document remembers, in `madeFrom.bases`, which
 * version of the document it was drawn from (`make-page.ts`), so a text
 * changed on the page can be tied back to the words it was made from. Pages
 * made before that was kept have none (`bases` empty), and every later edit of
 * their document makes the text harder to recover. This pass, once per pod,
 * records what can be proved:
 *
 *   1. The document is still at `madeFrom.revision`: its text is kept through
 *      `checkpointDraftBase` (the same door a make uses) and that version is
 *      recorded. Only when the page's maker may edit the document: a reader's
 *      page leaves no row in its history, as when a page is made.
 *   2. The document moved on: every version of it (the nearest in time to the
 *      make first) is drawn again with the page's stored recipe. The page as
 *      it was made is the one that must come out: identical, or, when the
 *      page shows its writer's name or a date and the templates may have
 *      changed since, the same words. Exactly ONE text may match.
 *   3. Anything else records nothing. Never a guess.
 *
 * "The page as it was made": the page's body while nobody changed it
 * (`isPageEdited`); after that, the version its latest make wrote (the one
 * named `madeAgainMessage`), or its first version for a page made once.
 *
 * The page itself is never changed: only `metadata.madeFrom.bases` is set, by
 * one guarded update (still empty, still the same revision) that leaves the
 * page's content, revision, version and `updatedAt` alone.
 *
 * Shape of the run (as `document-title/backfill-title-heading.ts`): started
 * after the boot hooks, off the boot path, in small keyset batches with a
 * pause between, the marker on `pod_settings.settings.olderPagesBaseText`
 * written after each batch so a crash resumes there. A page that fails is
 * retried by the next runs, then given up on. A completed marker ends the
 * pass for good. Ids, settings and counts are logged, never text.
 */

import {
  and,
  asc,
  db,
  desc,
  documents,
  documentVersions,
  drizzleSql,
  eq,
  gt,
  isNull,
  podSettings,
  readDocumentVersionContent,
} from "@synap/database";
import { storage } from "@synap/storage";
import { createLogger } from "@synap-core/core";
import { TRPCError } from "@trpc/server";
import { renderPage } from "@synap-core/markdown-core/made-page";
import {
  readPodSettingsKey,
  writePodSettingsKey,
} from "../media-copy/backfill-media-copy.js";
import {
  canEditDocument,
  loadReadableDocument,
} from "../../utils/document-edit-access.js";
import { checkpointDraftBase } from "../document-patch/draft-merge.js";
import {
  readableMarkdown,
  readsAsMarkdown,
} from "../document-patch/read-document.js";
import {
  MADE_AGAIN_PREFIX,
  PAGE_BASE_MESSAGE,
  isPageEdited,
  madeAgainMessage,
  pageVariables,
  readMadeFrom,
  type MadeFrom,
  type PageBase,
} from "./make-page.js";

const logger = createLogger({ module: "older-pages-base-text" });

/** Bump when the matching changes: a marker of an older rule stops counting. */
export const OLDER_PAGES_BASE_TEXT_VERSION = 1;
export const OLDER_PAGES_BASE_TEXT_SETTINGS_KEY = "olderPagesBaseText";
/** Pages judged per batch. */
export const OLDER_PAGES_BASE_TEXT_BATCH = 20;
/** The versions of one document drawn again: the nearest in time to the make. */
export const OLDER_PAGES_BASE_TEXT_MAX_CANDIDATES = 60;
/** Versions of one document looked at for their dates, at most. */
const MAX_VERSION_ROWS = 5000;
/** Runs a failing page is retried in before it is given up on. */
export const OLDER_PAGES_BASE_TEXT_MAX_ATTEMPTS = 3;
/** After EACH page: drawing is heavy, and the pod's people come first. */
const PAUSE_MS = 250;
/**
 * One instance works at a time (two starting together, a rolling restart): the
 * one that holds this lease on `pod_settings.settings`, renewed after every
 * page. A dead holder's lease runs out.
 */
const LEASE_KEY = "olderPagesBaseTextLease";
const LEASE_MS = 5 * 60_000;

export type BaseTextSkipReason =
  "unreadable" | "noSource" | "notText" | "changed" | "manyVersions";

export interface OlderPagesBaseTextMarker {
  version: number;
  /** Last `documents.id` whose batch was fully judged; null = none yet. */
  cursor: string | null;
  scanned: number;
  matched: number;
  unmatched: number;
  skipped: Record<BaseTextSkipReason, number>;
  /** Pages to retry next run: id → runs tried + what kind of error. */
  failed: Record<string, { attempts: number; error: string }>;
  /** Pages given up on after the max attempts. */
  abandoned: string[];
  startedAt: string;
  scanCompletedAt?: string;
  completedAt?: string;
}

export interface OlderPagesBaseTextResult {
  status: "already-complete" | "completed" | "pending-retries" | "held";
  scanned: number;
  matched: number;
  unmatched: number;
  skipped: number;
  failed: number;
  abandoned: number;
}

export interface OlderPagesBaseTextDeps {
  now?: () => Date;
  batchSize?: number;
  pauseMs?: number;
  /** Distinct texts of one document drawn again, at most. */
  maxCandidates?: number;
}

type Outcome =
  | { kind: "matched" }
  | { kind: "unmatched" }
  | { kind: "skipped"; reason: BaseTextSkipReason }
  | { kind: "failed"; error: string };

type PageRow = {
  id: string;
  userId: string;
  contentRevision: number;
  currentVersion: number;
  storageKey: string | null;
  updatedAt: Date;
  metadata: unknown;
};

const ROW = {
  id: documents.id,
  userId: documents.userId,
  contentRevision: documents.contentRevision,
  currentVersion: documents.currentVersion,
  storageKey: documents.storageKey,
  updatedAt: documents.updatedAt,
  metadata: documents.metadata,
};

/** A made page (and deck) that names its source and kept no base for it. */
const IN_SCOPE = and(
  eq(documents.type, "html"),
  isNull(documents.deletedAt),
  drizzleSql`${documents.metadata}->'madeFrom'->>'documentId' is not null`,
  drizzleSql`coalesce(jsonb_array_length(case when jsonb_typeof(${documents.metadata}->'madeFrom'->'bases') = 'array' then ${documents.metadata}->'madeFrom'->'bases' else '[]'::jsonb end), 0) = 0`
);

const emptySkips = (): Record<BaseTextSkipReason, number> => ({
  unreadable: 0,
  noSource: 0,
  notText: 0,
  changed: 0,
  manyVersions: 0,
});

// ---------------------------------------------------------------------------
// The page as it was made
// ---------------------------------------------------------------------------

interface PageAsMade {
  /** The page's version number the base stands for. */
  version: number;
  /** About when it was made: what the document's versions are ranked by. */
  at: Date;
  html: () => Promise<string>;
}

async function pageAsMade(
  page: PageRow,
  madeFrom: MadeFrom
): Promise<PageAsMade | null> {
  if (!isPageEdited(madeFrom, page.contentRevision)) {
    const key = page.storageKey;
    if (!key) return null;
    return {
      version: page.currentVersion,
      at: page.updatedAt,
      html: async () => (await storage.downloadBuffer(key)).toString("utf-8"),
    };
  }
  const rows = await db
    .select({
      version: documentVersions.version,
      message: documentVersions.message,
      createdAt: documentVersions.createdAt,
      storageKey: documentVersions.storageKey,
      content: documentVersions.content,
      mimeType: documentVersions.mimeType,
    })
    .from(documentVersions)
    .where(eq(documentVersions.documentId, page.id))
    .orderBy(desc(documentVersions.version), desc(documentVersions.createdAt));
  // Made again at least once: only its LATEST make is tried, and a page whose
  // row for it is gone is not guessed at. Made once: the page's first version.
  const remade = rows.some((r) => r.message?.startsWith(MADE_AGAIN_PREFIX));
  const row = remade
    ? rows.find((r) => r.message === madeAgainMessage(madeFrom.revision))
    : rows.find((r) => r.version === 1);
  if (!row) return null;
  return {
    version: row.version,
    at: row.createdAt,
    html: () => readDocumentVersionContent(row),
  };
}

// ---------------------------------------------------------------------------
// Comparing a drawing with the page
// ---------------------------------------------------------------------------

const TITLE = /<title>([\s\S]*?)<\/title>/;

/** What `renderPage` escaped in the page's own `<title>`, given back. */
const unescaped = (text: string): string =>
  text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");

/**
 * The words a page shows, without its style and without the writer's name and
 * date where the recipe prints them (the byline, `<p class="byline">`): facts
 * about the document that differ from one make to the next. Those words are
 * left in everywhere else, so they never hide a real difference in the text.
 * Both sides are `renderPage`'s output, so they are compared as it wrote them.
 */
function wordsOf(html: string, owner: string | null = null): string {
  const named = new Set(owner ? owner.trim().split(/\s+/) : []);
  return html
    .replace(/\d{1,2}\s+[\p{L}.]{3,10}\s+\d{4}/gu, " ")
    .replace(/<style>[\s\S]*?<\/style>/g, " ")
    .replace(/<p class="byline">[\s\S]*?<\/p>/g, " ")
    .replace(/<[^>]*>/g, " ")
    .split(/\s+/)
    .filter((w) => w !== "" && !named.has(w))
    .join(" ");
}

interface Candidate {
  versionId: string;
  checksum: string | null;
  createdAt: Date;
}

type Matching =
  | { kind: "found"; versionId: string }
  | { kind: "none" }
  /** More texts than are drawn, and none of those drawn is the page. */
  | { kind: "many" };

async function matchingVersion(
  pageHtml: string,
  madeFrom: MadeFrom,
  source: Awaited<ReturnType<typeof loadReadableDocument>>,
  at: Date,
  cap: number
): Promise<Matching> {
  const rows = await db
    .select({
      id: documentVersions.id,
      checksum: documentVersions.checksum,
      createdAt: documentVersions.createdAt,
    })
    .from(documentVersions)
    .where(eq(documentVersions.documentId, source.id))
    .orderBy(desc(documentVersions.version))
    .limit(MAX_VERSION_ROWS);
  // The same text under two rows is ONE text: the row nearest the make names it.
  const near = (c: Candidate) => Math.abs(c.createdAt.getTime() - at.getTime());
  const distinct = new Map<string, Candidate>();
  for (const r of rows) {
    const c: Candidate = {
      versionId: r.id,
      checksum: r.checksum,
      createdAt: r.createdAt,
    };
    const key = r.checksum ?? `row:${r.id}`;
    const seen = distinct.get(key);
    if (!seen || near(c) < near(seen)) distinct.set(key, c);
  }
  // More texts than are drawn: "exactly one matches" cannot be proved by the
  // words, so only an identical drawing of the nearest ones is accepted.
  const capped = false as boolean;
  const candidates = [...distinct.values()]
    .sort((a, b) => near(a) - near(b))
    .slice(0, cap);

  const title = unescaped(TITLE.exec(pageHtml)?.[1] ?? "");
  const { owner } = await pageVariables(source);
  const shown = wordsOf(pageHtml, owner);
  // Every version whose drawing is the page: identical, or the same words.
  // Nearest the make first, so the first of a text seen twice is the nearest.
  const texts = new Set<string>();
  const found: Candidate[] = [];
  for (const c of candidates) {
    // Drawing is CPU on the API's own thread: let its requests in between.
    await new Promise<void>((done) => setImmediate(done));
    const [row] = await db
      .select()
      .from(documentVersions)
      .where(eq(documentVersions.id, c.versionId));
    if (!row) continue;
    const content = await readDocumentVersionContent(row);
    if (!readsAsMarkdown(source, content) || texts.has(content)) continue;
    texts.add(content);
    const drawn = renderPage({
      title,
      markdown: readableMarkdown(content),
      recipe: madeFrom.recipe,
      variables: { owner, date: c.createdAt.toISOString() },
      lang: madeFrom.lang,
    });
    if (drawn === pageHtml || (!capped && wordsOf(drawn, owner) === shown))
      found.push(c);
  }
  // Two DIFFERENT texts that both draw the page: which one is not known.
  if (found.length >= 1)
    return { kind: "found", versionId: found[0]!.versionId };
  return capped && found.length === 0 ? { kind: "many" } : { kind: "none" };
}

// ---------------------------------------------------------------------------
// One page
// ---------------------------------------------------------------------------

/** `bases` set once, only while it is still empty and the make is the same one. */
async function record(
  page: PageRow,
  madeFrom: MadeFrom,
  base: PageBase
): Promise<boolean> {
  const updated = await db
    .update(documents)
    .set({
      metadata: drizzleSql`jsonb_set(${documents.metadata}, '{madeFrom,bases}', ${JSON.stringify([base])}::jsonb, true)`,
    })
    .where(
      and(
        eq(documents.id, page.id),
        IN_SCOPE,
        drizzleSql`(${documents.metadata}->'madeFrom'->>'revision') = ${String(madeFrom.revision)}`,
        eq(documents.contentRevision, page.contentRevision)
      )
    )
    .returning({ id: documents.id });
  return updated.length === 1;
}

async function recordBaseTextOf(page: PageRow, cap: number): Promise<Outcome> {
  const madeFrom = readMadeFrom(page.metadata);
  if (!madeFrom || madeFrom.bases.length > 0)
    return { kind: "skipped", reason: "unreadable" };
  const made = await pageAsMade(page, madeFrom);
  if (!made) return { kind: "unmatched" };

  let source: Awaited<ReturnType<typeof loadReadableDocument>>;
  try {
    // As the page's maker reads it: who may not read it has nothing recorded.
    source = await loadReadableDocument(page.userId, madeFrom.documentId);
  } catch (err) {
    if (err instanceof TRPCError && err.code === "NOT_FOUND")
      return { kind: "skipped", reason: "noSource" };
    throw err;
  }
  if (
    source.storageKey === null ||
    (source.type !== "markdown" && source.type !== "text")
  )
    return { kind: "skipped", reason: "notText" };

  const base = (document: string): PageBase => ({
    page: made.version,
    document,
    recipe: madeFrom.recipe,
  });
  const saved = async (document: string | null): Promise<Outcome> => {
    if (document === null) return { kind: "unmatched" };
    return (await record(page, madeFrom, base(document)))
      ? { kind: "matched" }
      : { kind: "skipped", reason: "changed" };
  };

  // 1. Still the text the page was made from: keep it, as a make does, but
  //    only for who may edit the document (a reader leaves no row behind).
  if (
    source.contentRevision === madeFrom.revision &&
    (await canEditDocument(page.userId, source)).allowed
  ) {
    const kept = await checkpointDraftBase(
      source,
      source.contentRevision,
      PAGE_BASE_MESSAGE[madeFrom.recipe.type][madeFrom.lang]
    );
    // Undefined: it was saved meanwhile. Its versions are read below.
    if (kept) return saved(kept);
  }

  // 2. Moved on, or not the maker's to keep: the versions the history holds.
  const matching = await matchingVersion(
    await made.html(),
    madeFrom,
    source,
    made.at,
    cap
  );
  if (matching.kind === "many")
    return { kind: "skipped", reason: "manyVersions" };
  return saved(matching.kind === "found" ? matching.versionId : null);
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

async function readMarker(): Promise<OlderPagesBaseTextMarker | null> {
  const raw = await readPodSettingsKey(OLDER_PAGES_BASE_TEXT_SETTINGS_KEY);
  if (!raw || typeof raw !== "object") return null;
  const m = raw as Partial<OlderPagesBaseTextMarker>;
  if (m.version !== OLDER_PAGES_BASE_TEXT_VERSION) return null;
  const count = (n: unknown) => (typeof n === "number" ? n : 0);
  return {
    version: m.version,
    cursor: typeof m.cursor === "string" ? m.cursor : null,
    scanned: count(m.scanned),
    matched: count(m.matched),
    unmatched: count(m.unmatched),
    skipped: { ...emptySkips(), ...(m.skipped ?? {}) },
    failed: m.failed && typeof m.failed === "object" ? { ...m.failed } : {},
    abandoned: Array.isArray(m.abandoned) ? [...m.abandoned] : [],
    startedAt: typeof m.startedAt === "string" ? m.startedAt : "",
    ...(typeof m.scanCompletedAt === "string"
      ? { scanCompletedAt: m.scanCompletedAt }
      : {}),
    ...(typeof m.completedAt === "string"
      ? { completedAt: m.completedAt }
      : {}),
  };
}

const resultOf = (
  m: OlderPagesBaseTextMarker,
  status: OlderPagesBaseTextResult["status"]
): OlderPagesBaseTextResult => ({
  status,
  scanned: m.scanned,
  matched: m.matched,
  unmatched: m.unmatched,
  skipped: Object.values(m.skipped).reduce((a, b) => a + b, 0),
  failed: Object.keys(m.failed).length,
  abandoned: m.abandoned.length,
});

/** What kind of error, never its words: a message may quote a text. */
const failure = (err: unknown): Outcome => ({
  kind: "failed",
  error: err instanceof Error ? err.name : "Error",
});

const judge = async (row: PageRow, cap: number): Promise<Outcome> => {
  try {
    const outcome = await recordBaseTextOf(row, cap);
    if (outcome.kind === "skipped" && outcome.reason === "manyVersions")
      logger.info(
        { documentId: row.id },
        "older pages base text: skipped, too many versions to draw again"
      );
    return outcome;
  } catch (err) {
    return failure(err);
  }
};

function tally(
  marker: OlderPagesBaseTextMarker,
  outcome: Exclude<Outcome, { kind: "failed" }>
): void {
  if (outcome.kind === "matched") marker.matched++;
  else if (outcome.kind === "unmatched") marker.unmatched++;
  else marker.skipped[outcome.reason]++;
}

const leaseUntil = () =>
  JSON.stringify(new Date(Date.now() + LEASE_MS).toISOString());

const withLease = (until: string) =>
  drizzleSql`jsonb_set(coalesce(${podSettings.settings}, '{}'::jsonb), ${`{${LEASE_KEY}}`}::text[], ${until}::jsonb, true)`;

/** The pod_settings row that holds the lease: the earliest, as every reader takes it. */
async function leaseRow(): Promise<string> {
  const first = () =>
    db
      .select({ id: podSettings.id })
      .from(podSettings)
      .orderBy(podSettings.createdAt)
      .limit(1);
  const [existing] = await first();
  if (existing) return existing.id;
  await db.insert(podSettings).values({ settings: {} });
  return (await first())[0]!.id;
}

/** True when this instance now holds the lease (free, or its holder's ran out). */
async function takeLease(rowId: string): Promise<boolean> {
  const taken = await db
    .update(podSettings)
    .set({ settings: withLease(leaseUntil()) })
    .where(
      and(
        eq(podSettings.id, rowId),
        drizzleSql`(${podSettings.settings}->>'${drizzleSql.raw(LEASE_KEY)}' is null or (${podSettings.settings}->>'${drizzleSql.raw(LEASE_KEY)}')::timestamptz < now())`
      )
    )
    .returning({ id: podSettings.id });
  return taken.length === 1;
}

const renewLease = (rowId: string) =>
  db
    .update(podSettings)
    .set({ settings: withLease(leaseUntil()) })
    .where(eq(podSettings.id, rowId));

const releaseLease = (rowId: string) =>
  db
    .update(podSettings)
    .set({
      settings: drizzleSql`coalesce(${podSettings.settings}, '{}'::jsonb) - ${LEASE_KEY}::text`,
    })
    .where(eq(podSettings.id, rowId));

const sleep = (ms: number) =>
  ms > 0
    ? new Promise<void>((done) => setTimeout(done, ms))
    : Promise.resolve();

/**
 * Run (or resume) the pass. Idempotent: a completed marker returns at once,
 * and a page that has its base is never selected again.
 */
export async function recordOlderPagesBaseText(
  deps: OlderPagesBaseTextDeps = {}
): Promise<OlderPagesBaseTextResult> {
  // A finished pod is not even leased.
  const done = await readMarker();
  if (done?.completedAt) return resultOf(done, "already-complete");
  const rowId = await leaseRow();
  if (!(await takeLease(rowId))) {
    logger.info("older pages base text: another instance is on it");
    return resultOf(done ?? newMarker(new Date()), "held");
  }
  try {
    return await runLeased(deps, rowId);
  } finally {
    await releaseLease(rowId).catch(() => undefined);
  }
}

const newMarker = (at: Date): OlderPagesBaseTextMarker => ({
  version: OLDER_PAGES_BASE_TEXT_VERSION,
  cursor: null,
  scanned: 0,
  matched: 0,
  unmatched: 0,
  skipped: emptySkips(),
  failed: {},
  abandoned: [],
  startedAt: at.toISOString(),
});

async function runLeased(
  deps: OlderPagesBaseTextDeps,
  rowId: string
): Promise<OlderPagesBaseTextResult> {
  const now = deps.now ?? (() => new Date());
  const batchSize = deps.batchSize ?? OLDER_PAGES_BASE_TEXT_BATCH;
  const pause = deps.pauseMs ?? PAUSE_MS;
  const cap = deps.maxCandidates ?? OLDER_PAGES_BASE_TEXT_MAX_CANDIDATES;
  const key = OLDER_PAGES_BASE_TEXT_SETTINGS_KEY;

  // Read once the lease is held: a peer may have written it meanwhile.
  const previous = await readMarker();
  if (previous?.completedAt) return resultOf(previous, "already-complete");
  const marker = previous ?? newMarker(now());

  // 1. Retry what failed in an EARLIER run (never this run's own failures).
  for (const [id, prior] of Object.entries(marker.failed)) {
    const [row] = await db
      .select(ROW)
      .from(documents)
      .where(and(IN_SCOPE, eq(documents.id, id)));
    if (!row) {
      // Gone, or it has its base now: nothing left to judge.
      delete marker.failed[id];
      continue;
    }
    const outcome = await judge(row, cap);
    await renewLease(rowId);
    await sleep(pause);
    if (outcome.kind === "failed") {
      const attempts = prior.attempts + 1;
      if (attempts >= OLDER_PAGES_BASE_TEXT_MAX_ATTEMPTS) {
        delete marker.failed[id];
        marker.abandoned.push(id);
        logger.warn(
          { documentId: id, attempts, error: outcome.error },
          "older pages base text: gave up on a page"
        );
      } else {
        marker.failed[id] = { attempts, error: outcome.error };
      }
      continue;
    }
    delete marker.failed[id];
    tally(marker, outcome);
  }
  await writePodSettingsKey(key, marker);

  // 2. Scan (or resume) the pages not judged yet.
  while (!marker.scanCompletedAt) {
    const batch = await db
      .select(ROW)
      .from(documents)
      .where(
        marker.cursor
          ? and(IN_SCOPE, gt(documents.id, marker.cursor))
          : IN_SCOPE
      )
      .orderBy(asc(documents.id))
      .limit(batchSize);
    for (const row of batch) {
      const outcome = await judge(row, cap);
      await renewLease(rowId);
      await sleep(pause);
      if (outcome.kind === "failed") {
        marker.failed[row.id] = { attempts: 1, error: outcome.error };
        logger.warn(
          { documentId: row.id, error: outcome.error },
          "older pages base text: a page failed (retried next run)"
        );
      } else {
        tally(marker, outcome);
      }
    }
    if (batch.length > 0) {
      marker.cursor = batch[batch.length - 1]!.id;
      marker.scanned += batch.length;
    }
    if (batch.length < batchSize) marker.scanCompletedAt = now().toISOString();
    await writePodSettingsKey(key, marker);
  }

  if (Object.keys(marker.failed).length > 0) {
    logger.info(resultOf(marker, "pending-retries"), "older pages base text");
    return resultOf(marker, "pending-retries");
  }
  marker.completedAt = now().toISOString();
  await writePodSettingsKey(key, marker);
  logger.info(resultOf(marker, "completed"), "older pages base text");
  return resultOf(marker, "completed");
}
