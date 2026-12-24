/**
 * The import RUN read model — pure. Turns what an import run left on the pod
 * (its session's metadata, its staged item documents, the proposals filed in
 * it) into the counts and item lists its page draws (`focusSessions.importRun`,
 * pod admin's session page, "Items").
 *
 * One status per staged item, decided here and nowhere else:
 *   - `failed`   structuring did not run on its source (`intakeSource.degraded`,
 *                not re-structured since), a proposal built from it could not
 *                be applied, or the source the manifest names is gone;
 *   - `proposed` the newest proposal built from it waits for review;
 *   - `waiting`  staged, and nothing has been built from it yet;
 *   - `skipped`  the person excluded it or set it aside (curate), or the
 *                proposal built from it was declined, withdrawn, expired or
 *                reverted (the reason names which);
 *   - `created`  the newest proposal built from it was applied.
 * Statuses read EVERY proposal of the run the read found (a slim projection),
 * never a page of them; a read the pod had to cut says so (`truncated`).
 *
 * Counts reconcile against the run's NEWEST analyze (the newest proposal that
 * recorded what its source held: a re-import's keyed files, else the import
 * report's files processed): source = brought in (`staged`) + unchanged
 * (a re-import's untouched files, never staged again) + empty files skipped
 * + deleted in the pod + needs a home (refused by the placement fence BEFORE staging, so never
 * staged) + the rest. The rest is `unaccounted` when the source held more
 * (never reached the pod) and `surplus` when the pod holds more than that
 * source recorded; both are shown, never clamped away. A number the run did
 * not record is `null`, never 0.
 *
 * Every list is capped; counts are always complete within what was read.
 */

export const IMPORT_RUN_ITEM_STATUSES = [
  "failed",
  "proposed",
  "waiting",
  "skipped",
  "created",
] as const;
export type ImportRunItemStatus = (typeof IMPORT_RUN_ITEM_STATUSES)[number];

/** Rows of each status the overview carries (the page shows them, then "Show all"). */
export const IMPORT_RUN_OVERVIEW_ROWS = 5;
/** The most rows one status page returns. */
export const IMPORT_RUN_PAGE_MAX = 200;
/** Rows of the needs-a-home, re-import and folder lists the read returns. */
export const IMPORT_RUN_LIST_MAX = 50;

/** How a degraded source failed, as its reason word (`resolveImportStatusLabel`). */
export type DegradedReasonClass =
  | "configuration"
  | "input"
  | "transient"
  | "budget"
  | "availability"
  | "unknown";

const DEGRADED_REASON: Record<DegradedReasonClass, string> = {
  configuration: "ai_not_configured",
  input: "file_unreadable",
  transient: "ai_no_answer",
  budget: "ai_budget_spent",
  availability: "ai_unavailable",
  unknown: "not_read",
};

/** A staged item document, as the read projects it (metadata keys only). */
export interface ImportRunDocRow {
  id: string;
  title: string;
  /** `intakeSource.path` (the file's path in the source). */
  path: string | null;
  /** `intakeSource.degraded.reason`, when structuring did not run. */
  degradedReason: string | null;
  /** `intakeSource.restructuredAt`: a later structure cleared the marker. */
  restructuredAt: string | null;
  /** `importItem.title` (Import → Curate → Build items). */
  itemTitle: string | null;
  /** `importCuration.decision` (curate items). */
  decision: string | null;
  /** `importCuration.groupKeys` (curate items). */
  groupKeys: string[];
  createdAt: Date;
}

/** A proposal filed in the run: the slim projection read for EVERY one. */
export interface ImportRunProposalRow {
  id: string;
  status: string;
  createdAt: Date;
  /** `data.sourceDocumentIds`: the staged items it was built from. */
  sourceDocumentIds: unknown;
  /** `data.importBuild.groupKey` (a curate Build's bundle). */
  buildGroupKey: string | null;
  /** `data.quality.counts` `filesProcessed` / `filesFailed`. */
  filesProcessed: unknown;
  filesFailed: unknown;
  /** `data.quality.counts.filesNotStructured` (absent on older proposals). */
  filesNotStructured?: unknown;
  /** `data.quality.counts.filesEmpty`: empty files skipped, named. */
  filesEmpty?: unknown;
  /** `data.reimport` `files` / `unchanged` / `deletedInPod` (wave 2). */
  reimportFiles: unknown;
  reimportUnchanged: unknown;
  reimportDeletedInPod: unknown;
  /** `data.needsAHomeCount`, and whether `data.needsAHome` is a list. */
  needsAHomeCount: unknown;
  hasNeedsAHome: boolean;
  /**
   * `data.identities` `matchedByName` / `linkedBySignal`: files whose record
   * the pod already held, linked instead of staged again (absent on older
   * proposals).
   */
  linkedByName?: unknown;
  linkedBySignal?: unknown;
}

/** The heavier keys, read only for the newest proposals (by id). */
export interface ImportRunProposalDetail {
  id: string;
  /** `data.reimport` (wave 2). */
  reimport: unknown;
  /** `data.corpusMap` (wave 5's folder handling rides it). */
  corpusMap: unknown;
  /** `data.needsAHome` (the refusal body's shape). */
  needsAHome: unknown;
}

/** The session's import facts, as the read projects them. */
export interface ImportRunSessionFacts {
  /** `metadata.importCuration` (phase + groups), when the run is a curate import. */
  curation: {
    phase: string | null;
    groups: Array<{ key: string; buildProposalId: string | null }>;
  } | null;
  /** `metadata.run.sourceDocumentIds` (the run manifest). */
  manifestIds: string[];
  /**
   * `metadata.run.result`, the corpus job's own result on its run (its
   * `proposalId`, `filesProcessed` / `filesFailed`, `reimport`): what a run
   * that FILED NOTHING (a re-run with nothing changed) says it did. Absent on
   * a run no job finished. Optional: a caller with no job reads none.
   */
  runResult?: {
    proposalId: string | null;
    filesProcessed: unknown;
    filesFailed: unknown;
    reimport: unknown;
  } | null;
}

export interface ImportRunItem {
  id: string;
  title: string;
  path: string | null;
  status: ImportRunItemStatus;
  /** Why it is skipped or failed: a token labelled by `resolveImportStatusLabel`. */
  reason: string | null;
  /** The proposal it is in, when one was built from it. */
  proposalId: string | null;
  /**
   * What its row opens: the proposal its status comes from (to review it, or
   * see why it was declined), else its staged source; null when the source
   * is gone and no proposal decided it.
   */
  opens: "proposal" | "source" | null;
}

export interface ImportRunCounts {
  source: number | null;
  /** Items brought in (staged item documents, a gone one included). */
  staged: number;
  failed: number;
  proposed: number;
  waiting: number;
  skipped: number;
  created: number;
  unchanged: number | null;
  needsAHome: number | null;
  /**
   * Records the import linked to one the pod already held (matched by name
   * or by a strong signal), drawn out of staged files: a part of `staged`,
   * never a part of the source reconcile.
   */
  alreadyInPod: number | null;
  /** Empty files: nothing to import, skipped (named in the run's findings). */
  emptySkipped: number | null;
  /** The source held more than the pod accounts for: never reached the pod. */
  unaccounted: number | null;
  /** The pod holds more than the newest analyze recorded. */
  surplus: number | null;
  /** Files the newest analyze says it could not read (not per item). */
  structureFailed: number | null;
  /**
   * Files the newest analyze imported as their own note only: the model gave
   * no answer, so nothing was drawn out of them (not per item).
   */
  notStructured: number | null;
}

export interface ImportRunReimport {
  changed: number;
  updated: number;
  conflicts: number;
  moved: number;
  deletedInPod: number;
  missing: number;
  unchanged: number;
  rows: {
    changed: Array<{
      path: string;
      entityId: string;
      title: string | null;
      conflicts: number;
      applied: boolean;
    }>;
    missing: Array<{ path: string; entityId: string; title: string | null }>;
  };
}

export interface ImportRunFolders {
  folders: number;
  folderNotes: number;
  rows: Array<{ path: string; items: number; handling: string }>;
  truncated: boolean;
}

export interface ImportRunView {
  status: "import";
  sessionId: string;
  /** The curate phase (`importCuration.phase`); null for other import doors. */
  phase: string | null;
  counts: ImportRunCounts;
  /** Rows of each status the overview carries (the page's cap). */
  overviewRows: number;
  /**
   * Per status: its full count, a page of its rows, and where the next page
   * starts (`cursor` of the status page; null when nothing is left).
   */
  items: Record<
    ImportRunItemStatus,
    { total: number; rows: ImportRunItem[]; nextCursor: number | null }
  >;
  needsAHome: { count: number; paths: string[] } | null;
  reimport: ImportRunReimport | null;
  folders: ImportRunFolders | null;
  /**
   * A read the pod cut: `items` (more staged items than one read loads) or
   * `proposals` (more proposals than one read loads): statuses and counts
   * then cover only what was read.
   */
  truncated: { items: boolean; proposals: boolean };
}

export interface ImportRunPageRequest {
  /** Only this status's rows, from `cursor` (an offset), up to `limit`. Absent: the overview. */
  status?: ImportRunItemStatus;
  limit?: number;
  cursor?: number;
}

const num = (v: unknown): number | null => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && n >= 0
    ? Math.floor(n)
    : null;
};

const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : [];

/** A proposal's status → the item status it gives, with its reason. */
function fromProposal(status: string): {
  status: ImportRunItemStatus;
  reason: string | null;
  byProposal: true;
} {
  switch (status) {
    case "pending":
      return { status: "proposed", reason: null, byProposal: true };
    case "approved":
    case "auto_approved":
      return { status: "created", reason: null, byProposal: true };
    case "approval_failed":
      return { status: "failed", reason: "approval_failed", byProposal: true };
    default:
      // rejected, withdrawn, expired, reverted: nothing of it stands.
      return { status: "skipped", reason: status, byProposal: true };
  }
}

/**
 * One item's status (the module comment's rule). `classify` names how a
 * degraded source failed (the pod's one permanence rule); its class is the
 * reason word, never the raw token.
 */
export function importRunItemStatus(
  doc: Pick<ImportRunDocRow, "degradedReason" | "restructuredAt" | "decision">,
  proposal: { id: string; status: string } | null,
  classify: (reason: string) => DegradedReasonClass = () => "unknown"
): {
  status: ImportRunItemStatus;
  reason: string | null;
  byProposal: boolean;
} {
  if (doc.degradedReason && !doc.restructuredAt) {
    return {
      status: "failed",
      reason: DEGRADED_REASON[classify(doc.degradedReason)],
      byProposal: false,
    };
  }
  if (doc.decision === "exclude" || doc.decision === "later") {
    return {
      status: "skipped",
      reason: doc.decision === "exclude" ? "excluded" : "later",
      byProposal: false,
    };
  }
  if (proposal) return fromProposal(proposal.status);
  return { status: "waiting", reason: null, byProposal: false };
}

/**
 * The run's own result, read as an analyze, when the job filed no proposal
 * and recorded what it read (`reimport`). Null otherwise: a run that filed a
 * proposal is read from it. Pure.
 */
function runResultAnalyze(
  result: ImportRunSessionFacts["runResult"] | null
): { row: ImportRunProposalRow; detail: ImportRunProposalDetail } | null {
  if (!result || result.proposalId) return null;
  const r = obj(result.reimport);
  if (!r) return null;
  return {
    row: {
      id: "run-result",
      status: "none",
      createdAt: new Date(0),
      sourceDocumentIds: [],
      buildGroupKey: null,
      filesProcessed: result.filesProcessed,
      filesFailed: result.filesFailed,
      reimportFiles: r.files,
      reimportUnchanged: r.unchanged,
      reimportDeletedInPod: r.deletedInPod,
      needsAHomeCount: null,
      hasNeedsAHome: false,
    },
    detail: {
      id: "run-result",
      reimport: r,
      corpusMap: null,
      needsAHome: null,
    },
  };
}

/** The newest proposal that recorded what its source held. */
function newestAnalyze(
  proposals: ReadonlyArray<ImportRunProposalRow>
): ImportRunProposalRow | null {
  return (
    proposals.find(
      (p) => num(p.reimportFiles) !== null || num(p.filesProcessed) !== null
    ) ?? null
  );
}

function readReimport(
  analyze: ImportRunProposalRow | null,
  detail: ImportRunProposalDetail | undefined
): ImportRunReimport | null {
  if (!analyze || num(analyze.reimportFiles) === null) return null;
  const r = obj(detail?.reimport) ?? {};
  const out: ImportRunReimport = {
    changed: num(r.changed) ?? 0,
    updated: num(r.updated) ?? 0,
    conflicts: num(r.conflicts) ?? 0,
    moved: num(r.moved) ?? 0,
    deletedInPod: num(analyze.reimportDeletedInPod) ?? 0,
    missing: num(r.missing) ?? 0,
    unchanged: num(analyze.reimportUnchanged) ?? 0,
    rows: { changed: [], missing: [] },
  };
  const rows = obj(r.rows);
  for (const raw of Array.isArray(rows?.changed) ? rows!.changed : []) {
    const row = obj(raw);
    if (!row || typeof row.path !== "string") continue;
    if (typeof row.entityId !== "string") continue;
    if (out.rows.changed.length >= IMPORT_RUN_LIST_MAX) break;
    const fields = Array.isArray(row.fields) ? row.fields : [];
    out.rows.changed.push({
      path: row.path,
      entityId: row.entityId,
      title: typeof row.title === "string" ? row.title : null,
      conflicts: fields.filter((f) => obj(f)?.status === "conflict").length,
      applied: row.applied === true,
    });
  }
  for (const raw of Array.isArray(rows?.missing) ? rows!.missing : []) {
    const row = obj(raw);
    if (!row || typeof row.path !== "string") continue;
    if (typeof row.entityId !== "string") continue;
    if (out.rows.missing.length >= IMPORT_RUN_LIST_MAX) break;
    out.rows.missing.push({
      path: row.path,
      entityId: row.entityId,
      title: typeof row.title === "string" ? row.title : null,
    });
  }
  return out;
}

/** The newest proposal's folder handling (each analyze files its own map). */
function readFolders(
  details: ReadonlyArray<ImportRunProposalDetail>
): ImportRunFolders | null {
  for (const d of details) {
    const map = obj(d.corpusMap);
    if (!map || !Array.isArray(map.folderHandling)) continue;
    const rows: ImportRunFolders["rows"] = [];
    for (const raw of map.folderHandling) {
      const row = obj(raw);
      if (!row || typeof row.path !== "string") continue;
      if (typeof row.handling !== "string") continue;
      rows.push({
        path: row.path,
        items: num(row.items) ?? 0,
        handling: row.handling,
      });
    }
    // Folder notes first: they are the folders that became something.
    rows.sort(
      (a, b) =>
        Number(b.handling === "folder-note") -
          Number(a.handling === "folder-note") || a.path.localeCompare(b.path)
    );
    return {
      folders: num(map.folders) ?? rows.length,
      folderNotes:
        num(map.folderNotes) ??
        rows.filter((r) => r.handling === "folder-note").length,
      rows: rows.slice(0, IMPORT_RUN_LIST_MAX),
      truncated:
        map.folderHandlingTruncated === true ||
        rows.length > IMPORT_RUN_LIST_MAX,
    };
  }
  return null;
}

/** What the newest proposal that carries it says needs a home. */
function readNeedsAHome(
  proposals: ReadonlyArray<ImportRunProposalRow>,
  detailOf: ReadonlyMap<string, ImportRunProposalDetail>
): ImportRunView["needsAHome"] {
  const p = proposals.find(
    (row) => row.hasNeedsAHome || num(row.needsAHomeCount) !== null
  );
  if (!p) return null;
  const listed = strings(detailOf.get(p.id)?.needsAHome);
  const count = num(p.needsAHomeCount) ?? listed.length;
  return count > 0
    ? { count, paths: listed.slice(0, IMPORT_RUN_LIST_MAX) }
    : null;
}

/**
 * The whole view. `docs` are the run's staged items (manifest ids and curate
 * items, each once); `proposals` EVERY proposal filed in it that the read
 * found, newest first; `details` the heavier keys of the newest of them.
 */
export function deriveImportRun(args: {
  sessionId: string;
  facts: ImportRunSessionFacts;
  docs: ReadonlyArray<ImportRunDocRow>;
  proposals: ReadonlyArray<ImportRunProposalRow>;
  details?: ReadonlyArray<ImportRunProposalDetail>;
  classify?: (reason: string) => DegradedReasonClass;
  page?: ImportRunPageRequest;
  truncated?: { items?: boolean; proposals?: boolean };
}): ImportRunView {
  const { facts, docs, proposals } = args;
  const details = args.details ?? [];
  const detailOf = new Map(details.map((d) => [d.id, d]));

  // Which proposal each item is in: the newest that names it. Proposals come
  // newest first, so the first claim wins.
  const proposalOf = new Map<string, { id: string; status: string }>();
  for (const p of proposals) {
    for (const id of strings(p.sourceDocumentIds)) {
      if (!proposalOf.has(id)) proposalOf.set(id, p);
    }
  }
  // A curate item is in its group's Build bundle.
  const byId = new Map(proposals.map((p) => [p.id, p]));
  const groupProposal = new Map<string, { id: string; status: string }>();
  for (const g of facts.curation?.groups ?? []) {
    const p = g.buildProposalId ? byId.get(g.buildProposalId) : undefined;
    if (p) groupProposal.set(g.key, p);
  }
  for (const p of proposals) {
    if (p.buildGroupKey && !groupProposal.has(p.buildGroupKey)) {
      groupProposal.set(p.buildGroupKey, p);
    }
  }

  const all: ImportRunItem[] = [];
  const present = new Set<string>();
  for (const doc of docs) {
    present.add(doc.id);
    let proposal = proposalOf.get(doc.id) ?? null;
    if (!proposal) {
      for (const key of doc.groupKeys) {
        const p = groupProposal.get(key);
        if (p) {
          proposal = p;
          break;
        }
      }
    }
    const decided = importRunItemStatus(doc, proposal, args.classify);
    all.push({
      id: doc.id,
      title: doc.itemTitle?.trim() || doc.title,
      path: doc.path,
      status: decided.status,
      reason: decided.reason,
      proposalId: proposal?.id ?? null,
      opens: decided.byProposal ? "proposal" : "source",
    });
  }
  // A source the manifest names that the read did not find: gone from the
  // pod. Counted as failed, never dropped.
  for (const id of facts.manifestIds) {
    if (present.has(id)) continue;
    present.add(id);
    all.push({
      id,
      title: "",
      path: null,
      status: "failed",
      reason: "source_gone",
      proposalId: proposalOf.get(id)?.id ?? null,
      opens: null,
    });
  }

  const byStatus = new Map<ImportRunItemStatus, ImportRunItem[]>(
    IMPORT_RUN_ITEM_STATUSES.map((s) => [s, []])
  );
  for (const item of all) byStatus.get(item.status)!.push(item);

  const page = args.page ?? {};
  const limit = Math.min(
    Math.max(page.limit ?? IMPORT_RUN_PAGE_MAX, 1),
    IMPORT_RUN_PAGE_MAX
  );
  const offset = Math.max(page.cursor ?? 0, 0);
  const items = Object.fromEntries(
    IMPORT_RUN_ITEM_STATUSES.map((s) => {
      const list = byStatus.get(s)!;
      const rows = page.status
        ? page.status === s
          ? list.slice(offset, offset + limit)
          : []
        : list.slice(0, IMPORT_RUN_OVERVIEW_ROWS);
      const start = page.status === s ? offset : 0;
      const end = start + rows.length;
      return [
        s,
        {
          total: list.length,
          rows,
          nextCursor: rows.length > 0 && end < list.length ? end : null,
        },
      ];
    })
  ) as ImportRunView["items"];

  // A run whose job filed nothing (its result names no proposal) recorded
  // what it read on the run itself: that result IS the newest analyze. Before,
  // only proposals were read, so such a re-run said "Nothing brought in yet".
  const fromRun = runResultAnalyze(facts.runResult ?? null);
  const analyze = fromRun?.row ?? newestAnalyze(proposals);
  const reimport = readReimport(
    analyze,
    fromRun ? fromRun.detail : analyze ? detailOf.get(analyze.id) : undefined
  );
  const needsAHome = readNeedsAHome(proposals, detailOf);
  const staged = all.length;
  let source = analyze
    ? (num(analyze.reimportFiles) ?? num(analyze.filesProcessed))
    : null;
  // A curate import's items ARE its source: the person staged each one.
  if (source === null && facts.curation) source = staged;
  const unchanged = reimport ? reimport.unchanged : null;
  // Records the import linked to one the pod already held (matched by name
  // or by a strong signal). They were drawn out of files that WERE staged
  // (every file of a run is staged; the identity match runs on what they
  // hold), so they are a part of `staged`, never a part of the source beside
  // it: subtracting them again counted each twice and showed a false "N more
  // than the source listed" (S3 run 6121331d, 17 Dec: 239 in the source, 235
  // brought in, 4 empty, 14 linked → "14 more"). Shown, never reconciled.
  const alreadyInPod = analyze
    ? (num(analyze.linkedByName) ?? 0) + (num(analyze.linkedBySignal) ?? 0)
    : null;
  // An empty file reached the pod and was skipped, named: never "never
  // reached" (dogfood S2: 4 empty files read "Run the same import again").
  const emptySkipped = analyze ? num(analyze.filesEmpty) : null;
  const gap =
    source === null
      ? null
      : source -
        staged -
        (emptySkipped ?? 0) -
        (unchanged ?? 0) -
        (reimport?.deletedInPod ?? 0) -
        (needsAHome?.count ?? 0);

  return {
    status: "import",
    sessionId: args.sessionId,
    phase: facts.curation?.phase ?? null,
    counts: {
      source,
      staged,
      failed: byStatus.get("failed")!.length,
      proposed: byStatus.get("proposed")!.length,
      waiting: byStatus.get("waiting")!.length,
      skipped: byStatus.get("skipped")!.length,
      created: byStatus.get("created")!.length,
      unchanged,
      needsAHome: needsAHome?.count ?? null,
      alreadyInPod,
      emptySkipped,
      unaccounted: gap === null ? null : Math.max(gap, 0),
      surplus: gap === null ? null : Math.max(-gap, 0),
      structureFailed: analyze ? num(analyze.filesFailed) : null,
      notStructured: analyze ? num(analyze.filesNotStructured) : null,
    },
    overviewRows: IMPORT_RUN_OVERVIEW_ROWS,
    items,
    needsAHome,
    reimport,
    folders: readFolders(details),
    truncated: {
      items: args.truncated?.items ?? false,
      proposals: args.truncated?.proposals ?? false,
    },
  };
}
