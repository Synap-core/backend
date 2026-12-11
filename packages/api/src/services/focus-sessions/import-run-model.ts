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
 *   - `skipped`  the person excluded it or set it aside (curate), or the
 *                proposal built from it was declined, withdrawn, expired or
 *                reverted (the reason names which);
 *   - `proposed` the newest proposal built from it waits for review;
 *   - `created`  the newest proposal built from it was applied;
 *   - `waiting`  staged, and nothing has been built from it yet.
 *
 * Counts reconcile: `staged` = the five statuses; `source` is what the run
 * recorded it was given (a re-import's keyed files, else the import report's
 * files processed), `unchanged` the re-import's untouched files (never staged
 * again), and `unaccounted` what the source holds beyond both, which the pod
 * has no record of. A number the run did not record is `null`, never 0.
 *
 * Every list is capped; counts are always complete.
 */

export const IMPORT_RUN_ITEM_STATUSES = [
  "failed",
  "skipped",
  "proposed",
  "waiting",
  "created",
] as const;
export type ImportRunItemStatus = (typeof IMPORT_RUN_ITEM_STATUSES)[number];

/** Rows of each status the overview carries (the page shows them, then "Show all"). */
export const IMPORT_RUN_OVERVIEW_ROWS = 5;
/** The most rows one status page returns. */
export const IMPORT_RUN_PAGE_MAX = 200;
/** Rows of the needs-a-home, re-import and folder lists the read returns. */
export const IMPORT_RUN_LIST_MAX = 50;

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

/** A proposal filed in the run, as the read projects it (`data` keys only). */
export interface ImportRunProposalRow {
  id: string;
  status: string;
  createdAt: Date;
  /** `data.sourceDocumentIds`: the staged items it was built from. */
  sourceDocumentIds: unknown;
  /** `data.quality.counts`. */
  qualityCounts: unknown;
  /** `data.reimport` (wave 2). */
  reimport: unknown;
  /** `data.corpusMap` (wave 5's folder handling rides it). */
  corpusMap: unknown;
  /** `data.needsAHome` / `data.needsAHomeCount` (the refusal body's shape). */
  needsAHome: unknown;
  needsAHomeCount: unknown;
  /** `data.importBuild.groupKey` (a curate Build's bundle). */
  buildGroupKey: string | null;
}

/** The session's import facts, as the read projects them. */
export interface ImportRunSessionFacts {
  /** `metadata.intake.door`. */
  intakeDoor: string | null;
  /** `metadata.importCuration` (phase + groups), when the run is a curate import. */
  curation: {
    phase: string | null;
    groups: Array<{ key: string; buildProposalId: string | null }>;
  } | null;
  /** `metadata.run.sourceDocumentIds` (the run manifest). */
  manifestIds: string[];
}

export interface ImportRunItem {
  id: string;
  title: string;
  path: string | null;
  status: ImportRunItemStatus;
  /** Why it is skipped or failed: a machine token, labelled by the vocabulary. */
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
  staged: number;
  failed: number;
  skipped: number;
  proposed: number;
  waiting: number;
  created: number;
  unchanged: number | null;
  unaccounted: number | null;
  /** Files the import report says failed to structure (not per item). */
  structureFailed: number | null;
}

export interface ImportRunProposal {
  id: string;
  status: string;
  /** Staged items it was built from (0 when it names none). */
  items: number;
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
      proposalId: string;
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
  /**
   * Per status: its full count, a page of its rows, and where the next page
   * starts (`cursor` of the status page; null when nothing is left).
   */
  items: Record<
    ImportRunItemStatus,
    { total: number; rows: ImportRunItem[]; nextCursor: number | null }
  >;
  /** Newest first, capped. */
  proposals: ImportRunProposal[];
  needsAHome: { count: number; paths: string[] } | null;
  reimport: ImportRunReimport | null;
  folders: ImportRunFolders | null;
  /** A list the read cut: the counts still say how many there are. */
  truncated: { items: boolean; proposals: boolean };
}

export interface ImportRunPageRequest {
  /** Only this status's rows, from `cursor` (an offset), up to `limit`. Absent: the overview. */
  status?: ImportRunItemStatus;
  limit?: number;
  cursor?: number;
}

const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null;

const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : [];

/** True when the session's facts mark it as an import run. */
export function isImportRun(facts: ImportRunSessionFacts): boolean {
  return facts.curation !== null || facts.intakeDoor === "import";
}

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

/** One item's status (the module comment's rule). */
export function importRunItemStatus(
  doc: Pick<ImportRunDocRow, "degradedReason" | "restructuredAt" | "decision">,
  proposal: { id: string; status: string } | null
): { status: ImportRunItemStatus; reason: string | null; byProposal: boolean } {
  if (doc.degradedReason && !doc.restructuredAt) {
    return { status: "failed", reason: doc.degradedReason, byProposal: false };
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

function readReimport(
  proposals: ReadonlyArray<ImportRunProposalRow>
): ImportRunReimport | null {
  let out: ImportRunReimport | null = null;
  for (const p of proposals) {
    const r = obj(p.reimport);
    if (!r) continue;
    out ??= {
      changed: 0,
      updated: 0,
      conflicts: 0,
      moved: 0,
      deletedInPod: 0,
      missing: 0,
      unchanged: 0,
      rows: { changed: [], missing: [] },
    };
    out.changed += num(r.changed) ?? 0;
    out.updated += num(r.updated) ?? 0;
    out.conflicts += num(r.conflicts) ?? 0;
    out.moved += num(r.moved) ?? 0;
    out.deletedInPod += num(r.deletedInPod) ?? 0;
    out.missing += num(r.missing) ?? 0;
    out.unchanged += num(r.unchanged) ?? 0;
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
        proposalId: p.id,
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
  }
  return out;
}

/** The newest proposal's folder handling (each analyze files its own map). */
function readFolders(
  proposals: ReadonlyArray<ImportRunProposalRow>
): ImportRunFolders | null {
  for (const p of proposals) {
    const map = obj(p.corpusMap);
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
    const folders = num(map.folders) ?? rows.length;
    return {
      folders,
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

function readNeedsAHome(
  proposals: ReadonlyArray<ImportRunProposalRow>
): ImportRunView["needsAHome"] {
  let count = 0;
  const paths: string[] = [];
  let seen = false;
  for (const p of proposals) {
    const listed = strings(p.needsAHome);
    if (!Array.isArray(p.needsAHome) && num(p.needsAHomeCount) === null) {
      continue;
    }
    seen = true;
    count += num(p.needsAHomeCount) ?? listed.length;
    for (const path of listed) {
      if (paths.length < IMPORT_RUN_LIST_MAX) paths.push(path);
    }
  }
  return seen && count > 0 ? { count, paths } : null;
}

/**
 * The whole view. `docs` are the run's staged items (manifest ids and curate
 * items, each once); `proposals` the ones filed in it, newest first.
 */
export function deriveImportRun(args: {
  sessionId: string;
  facts: ImportRunSessionFacts;
  docs: ReadonlyArray<ImportRunDocRow>;
  proposals: ReadonlyArray<ImportRunProposalRow>;
  page?: ImportRunPageRequest;
  truncated?: { items?: boolean; proposals?: boolean };
}): ImportRunView {
  const { facts, docs, proposals } = args;

  // Which proposal each item is in: the newest that names it. Proposals come
  // newest first, so the first claim wins.
  const proposalOf = new Map<string, { id: string; status: string }>();
  const itemsOf = new Map<string, number>();
  for (const p of proposals) {
    const ids = strings(p.sourceDocumentIds);
    itemsOf.set(p.id, ids.length);
    for (const id of ids) {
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
    const decided = importRunItemStatus(doc, proposal);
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
  // A source the manifest names that the read did not find: gone, or not the
  // reader's to read. Counted as failed, never dropped.
  for (const id of facts.manifestIds) {
    if (present.has(id)) continue;
    present.add(id);
    all.push({
      id,
      title: "",
      path: null,
      status: "failed",
      reason: "source_unreadable",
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

  const reimport = readReimport(proposals);
  let source: number | null = null;
  let structureFailed: number | null = null;
  for (const p of proposals) {
    const files =
      num(obj(p.reimport)?.files) ?? num(obj(p.qualityCounts)?.filesProcessed);
    if (files !== null) source = (source ?? 0) + files;
    const failed = num(obj(p.qualityCounts)?.filesFailed);
    if (failed !== null) structureFailed = (structureFailed ?? 0) + failed;
  }
  // A curate import's items ARE its source: the person staged each one.
  if (source === null && facts.curation) source = all.length;
  const staged = all.length;
  const unchanged = reimport ? reimport.unchanged : null;
  const unaccounted =
    source === null
      ? null
      : Math.max(
          0,
          source - staged - (unchanged ?? 0) - (reimport?.deletedInPod ?? 0)
        );

  return {
    status: "import",
    sessionId: args.sessionId,
    phase: facts.curation?.phase ?? null,
    counts: {
      source,
      staged,
      failed: byStatus.get("failed")!.length,
      skipped: byStatus.get("skipped")!.length,
      proposed: byStatus.get("proposed")!.length,
      waiting: byStatus.get("waiting")!.length,
      created: byStatus.get("created")!.length,
      unchanged,
      unaccounted,
      structureFailed,
    },
    items,
    proposals: proposals.map((p) => ({
      id: p.id,
      status: p.status,
      items: itemsOf.get(p.id) ?? 0,
    })),
    needsAHome: readNeedsAHome(proposals),
    reimport,
    folders: readFolders(proposals),
    truncated: {
      items: args.truncated?.items ?? false,
      proposals: args.truncated?.proposals ?? false,
    },
  };
}
