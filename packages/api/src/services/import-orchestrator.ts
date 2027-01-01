import { randomUUID } from "crypto";
import { TRPCError } from "@trpc/server";
import {
  fenceImportPlacement,
  inheritUnanimousHome,
  placeImportItems,
  refuseItemWorkspacesOutsideReach,
  withNamedHomes,
  withStagingHomes,
} from "./import/item-homes.js";
import {
  db,
  resolveGraphWorkspaceFromSlugs,
  proposals,
  ProposalStatus,
  eq,
  isAnothersPersonalRequest,
  ProfileResolutionService,
} from "@synap/database";
import { planVaultStructure } from "../import/vault-structure.js";
import {
  readProjectsForModel,
  readVaultStructureContext,
} from "./import/vault-structure-context.js";
import type {
  ImportChangedBy,
  VaultStructure,
} from "@synap-core/types/imports";
import { resolveObjectNounPlural } from "@synap-core/types/vocabulary";
import { createLogger } from "@synap-core/core";
import {
  adaptItems,
  parseCsvTable,
  csvRowsToTypedImportItems,
  type ImportSource as ImportAdapterSource,
  type CsvTablePlan,
} from "../import/import-adapters.js";
import { refineCsvTablePlan } from "../import/csv-table-refine.js";
import {
  planImportIdentities,
  planNameMatchedTextUpdates,
  summarizeIdentities,
  type ImportIdentityPlan,
  type ImportIdentitiesSummary,
  type NameMatchedFile,
  type NameMatchTextPlan,
  type PodIdentityCandidate,
  withTextUpdates,
} from "../import/import-identities.js";
import {
  addLinkTargetItems,
  buildImportProposal,
  importProposalToComposite,
  type ImportItem,
} from "../import/import-items.js";
import {
  changedEntityIds,
  classifyImportFiles,
  describeReimport,
  withIdentityMoves,
  withNoLongerDrawn,
  importContentHash,
  importSourceProvider,
  planReimport,
  settleReimportRelations,
  matchedNoteIds,
  recordsNoLongerDrawn,
  settleAgainstPod,
  mentionExisting,
  oneLinkPerPair,
  foldSameRecordRows,
  stampImportSourceDocuments,
  type KeyedImportFile,
  type KnownImportedItem,
  type ReimportPlan,
  type ReimportRow,
} from "../import/import-stable-identity.js";
import {
  readChangedEntities,
  readImportSourceLinks,
  readMatchedRecordEdges,
} from "./import/import-source-links.js";
import { aiEnrichImportItems } from "../import/import-ai.js";
import { applyGraphDispositions } from "../routers/proposals/graph-dispositions.js";
import {
  DRAWN_FROM_NOTE_RELATION,
  EXCERPT_INSTRUCTION,
  namedRecordLinks,
} from "../import/extracted-records.js";
import {
  deepStructureImportItems,
  makeGraphResolver,
  takePromotedFolds,
  variantTitleKey,
  type ImportFoldedRecord,
  type SectionRunnerUp,
} from "../import/import-deep.js";
import {
  createUnitsRun,
  mergeUnitsEngineStats,
  type ImportEngine,
  type UnitsEngineStats,
} from "../import/import-units.js";
import {
  buildCorpusMap,
  folderNoteGate,
  orderItemsByCorpusMap,
  planFolderHandling,
  type CorpusFolderEntry,
  type CorpusMap,
  type CorpusMapSummary,
} from "../import/corpus-map.js";
import {
  buildImportQualityReport,
  measureImportIntegrity,
  podHoldsFileText,
} from "../import/quality-report.js";
import { SharedGraphResolver } from "../import/shared-graph-resolver.js";
import { resolveIntelligenceService } from "../utils/intelligence-routing.js";
import { searchService } from "@synap/search";
import type {
  CompositeProposalOperation,
  ProposalItemDisposition,
} from "@synap-core/types/proposals";
import { createEventBackedProposal } from "../utils/event-backed-proposal.js";
import { holdPersonalMatches } from "./event-sync/private-landing.js";
import { findPendingImportsOfSourceRoot } from "../utils/pending-capture-dedup.js";
import { materializeCompositeGraph } from "../utils/materialize-composite.js";
import { buildRuleLoopCallers } from "../utils/rule-loop-callers.js";
import { makeExternalLinkIdempotency } from "../utils/entity-link-idempotency.js";
import { entitiesRouter as regularEntitiesRouter } from "../routers/entities.js";
import { relationsRouter } from "../routers/relations.js";
import { getBoss } from "@synap/jobs";
import {
  LINKEDIN_BULK_IMPORT_QUEUE,
  type LinkedInContactPayload,
} from "@synap/jobs/workers/linkedin-bulk-import.js";
import type {
  ImportModelingSuggestion,
  ImportRunResult,
  ImportSource,
} from "@synap-core/types/imports";
import { emitImportFileProgress } from "../utils/event-emit.js";
import {
  agentUserIdOf,
  resolveImportSession,
  resolvePlaybookOutputKind,
  stampProjectMembership,
  closeImportProposalOnApply,
} from "./import/session.js";
import { buildMaterializedRecord } from "./proposals/stamp-materialized.js";
import {
  resolveProfileHints,
  linkExistingImportTargets,
  buildCsvTablePlan,
  lookupImportIdentityCandidates,
  CsvTablePlanUnavailableError,
  buildImportSummary,
  buildImportGraphProposalData,
  findPriorImportGraphProposal,
  importInputKey,
  computeImportHomes,
  majorityWorkspaceFromHomes,
  stampScopeAwareHomesOnOps,
  type ProfileHints,
} from "./import/structuring.js";
import { suggestViewsFromImportGraph } from "./import/suggest-views.js";
import { assembleStructureContext } from "@synap/database";
import {
  recordImportIntake,
  importRunFacts,
  type RecordImportIntakeResult,
} from "./intake/record-import-intake.js";
import {
  mergeStructureRunMeta,
  type StructureRunMeta,
} from "./intake/record-session-run-manifest.js";

// Re-exported to preserve the prior public named export from this module.
export { buildImportSummary, computeImportHomes };
export type { ImportHomesSummary } from "./import/structuring.js";
import type { OrchestratorContext } from "./import/types.js";
export type { OrchestratorContext };

const logger = createLogger({ module: "import-orchestrator" });

/** The earlier pending proposals of a source root a new run replaced. */
interface SupersededPending {
  withdrawn: string[];
  /** Earlier proposals the withdraw door refused (another author's): they stay. */
  notWithdrawn: Array<{ proposalId: string; reason: string }>;
}

/** A vault (markdown) import: it has projects and views of its own. */
/** Run stats as logged: a left-out passage is the person's text, never logged. */
function statsForLog<S extends object>(stats: S): S {
  const folded = (stats as { extractedFolded?: unknown }).extractedFolded;
  if (!Array.isArray(folded)) return stats;
  return {
    ...stats,
    extractedFolded: (folded as ImportFoldedRecord[]).map(
      ({ text: _text, ...rest }) => rest
    ),
  };
}

const isVaultSource = (source: string): boolean =>
  source === "markdown" || source === "obsidian";

/** Each file of the run → the ref of the note made of it. */
const noteRefByFile = (
  items: ReadonlyArray<ImportItem>,
  refOfItem: (i: number) => string | undefined
): Map<string, string> =>
  new Map(
    items.flatMap((item, i) => {
      const ref = refOfItem(i);
      return ref ? [[item.sourceFile ?? item.title, ref] as const] : [];
    })
  );

/** The source its records carry and its lists filter on, else null. */
const vaultSourceKey = (input: {
  source: string;
  sourceRootId?: string;
}): string | null =>
  isVaultSource(input.source) ? (input.sourceRootId ?? null) : null;

/**
 * Who each row of a run IS (`planImportIdentities`), plus what the folder
 * notes and the quality report need from it: the row each folded row became,
 * the rows linked to an older pod entity by NAME (`linkedByName`, with that
 * record in `linkedByNameTo`), and those of them whose record was imported
 * from the SAME file (`linkedSameFile`: its `sourcePath`, a moved or copied
 * vault). Which of them may still be a folder's note: `folderNoteGate`. ONE
 * plan for every path: the AI path used to file none, so a new note named
 * like any pod record of its kind (the vault's second "IA" note, another
 * file's note) stopped the approval at the same-name gate (finding a19f7e22,
 * proposal 9f87d016).
 */
async function planRunIdentities(
  ctx: Parameters<typeof lookupImportIdentityCandidates>[0],
  operations: CompositeProposalOperation[],
  sourceByRef: ReadonlyMap<string, string>,
  /** The run's file hashes, when it names a source root (a moved file). */
  fileHashByPath: ReadonlyMap<string, string> | undefined,
  /** A vault run's source, when it names one (`vaultSourceKey`). */
  sourceKey: string | null
) {
  const lookup = await lookupImportIdentityCandidates(ctx, operations);
  const plan = planImportIdentities({
    operations,
    // Each row's source file, for rows read one per file: two same-name rows
    // from different files are two things, never folded by name (rule 4).
    sourceByRef,
    fileHashByPath,
    ...(sourceKey ? { sourceKey } : {}),
    ...lookup,
  });
  const keptRefs = new Set(
    plan.operations.flatMap((o) =>
      o.op === "create_entity" && o.ref ? [o.ref] : []
    )
  );
  const foldedInto = new Map(
    [...plan.linkedBySignal, ...plan.matchedByName].flatMap((d) =>
      !keptRefs.has(d.ref) && d.target ? [[d.ref, d.target] as const] : []
    )
  );
  const linkedByName = new Set(
    plan.matchedByName.flatMap((d) => (keptRefs.has(d.ref) ? [d.ref] : []))
  );
  const podById = new Map<string, PodIdentityCandidate>();
  for (const list of lookup.podCandidates.values())
    for (const c of list) podById.set(c.id, c);
  const linkedByNameTo = new Map<string, PodIdentityCandidate>();
  const linkedSameFile = new Set<string>();
  for (const d of plan.matchedByName) {
    const pod = d.target ? podById.get(d.target) : undefined;
    if (!keptRefs.has(d.ref) || !pod) continue;
    linkedByNameTo.set(d.ref, pod);
    const theirs = pod.properties.sourcePath;
    const ours = sourceByRef.get(d.ref);
    if (
      typeof theirs === "string" &&
      ours !== undefined &&
      theirs.normalize("NFC") === ours.normalize("NFC")
    ) {
      linkedSameFile.add(d.ref);
    }
  }
  return { plan, foldedInto, linkedByName, linkedByNameTo, linkedSameFile };
}

/**
 * The rows linked by name to a pod record, against that record's text now
 * (`planNameMatchedTextUpdates`): the ones whose record already holds the
 * file's text (`same`, finding 2a73c037), and an update of the record for
 * the others, unticked when the record holds text of its own (finding
 * 58fee15d). The records are read here for those rows only, unless the
 * record's stored hash already says it holds the file's text.
 */
async function readNameMatchedText(
  userId: string,
  args: {
    items: ReadonlyArray<{ body?: string; sourceFile?: string; title: string }>;
    refOfItem: (i: number) => string | undefined;
    linkedByNameTo: ReadonlyMap<string, PodIdentityCandidate>;
    /** The run's files: path → `importContentHash` of the text sent. */
    fileHashByPath: ReadonlyMap<string, string>;
  }
): Promise<NameMatchTextPlan> {
  const files: NameMatchedFile[] = [];
  const toRead = new Set<string>();
  args.items.forEach((item, i) => {
    const ref = args.refOfItem(i);
    const pod = ref ? args.linkedByNameTo.get(ref) : undefined;
    if (!ref || !pod || !item.sourceFile || !item.body?.trim()) return;
    const contentHash = args.fileHashByPath.get(item.sourceFile);
    const file: NameMatchedFile = {
      ref,
      path: item.sourceFile,
      title: item.title,
      body: item.body,
      ...(contentHash ? { contentHash } : {}),
    };
    files.push(file);
    if (podHoldsFileText(file, pod) !== "same") toRead.add(pod.id);
  });
  const current =
    toRead.size > 0
      ? await readChangedEntities({ userId, entityIds: [...toRead] })
      : new Map();
  return planNameMatchedTextUpdates({
    files,
    linkedTo: args.linkedByNameTo,
    current,
  });
}

/**
 * The file of a record drawn out of a note: its own entry in `fileOfRef`,
 * else its note's (the one it is drawn from), else that note's title. Pure.
 */
function fileOfFoldedRecord(
  ref: string,
  operations: ReadonlyArray<CompositeProposalOperation>,
  fileOfRef: ReadonlyMap<string, string> | undefined
): string {
  const own = fileOfRef?.get(ref);
  if (own !== undefined) return own;
  const drawnFrom = operations.find(
    (op) =>
      op.op === "create_relation" &&
      op.type === DRAWN_FROM_NOTE_RELATION &&
      op.sourceRef === ref
  );
  const noteRef =
    drawnFrom && drawnFrom.op === "create_relation"
      ? drawnFrom.targetRef
      : undefined;
  if (noteRef === undefined) return "";
  const noteFile = fileOfRef?.get(noteRef);
  if (noteFile !== undefined) return noteFile;
  const note = operations.find(
    (op) => op.op === "create_entity" && op.ref === noteRef
  );
  return note && note.op === "create_entity" ? (note.title ?? "") : "";
}

/**
 * A run whose notes are linked to pod records, against what the pod holds
 * around them (`settleAgainstPod`): a record drawn before is linked, not made
 * again, and an edge it has is not filed again. Then one referring link per
 * pair of records (`oneLinkPerPair`). A record now linked loses what
 * was said of the one to be made (`changedBy`, its identity verb), in place.
 * Then each pod record gets one row (`foldSameRecordRows`); a dropped row
 * leaves the identity plan too, and `identities` is summed again. A record
 * folded into its note hands its section to the next record of it
 * (`runnersUp`), which then leaves the fold counts (`folds`), in place; the
 * folded one joins them, listed with its file (`fileOfRef`: a record's or
 * a note's ref → its file).
 * `rereadNotes` (note ref → file) are a re-run's notes the AI read: their
 * earlier records are read even when nothing is left to settle, and those no
 * row links are returned (`noLongerDrawn`).
 * Last, with every record settled, a record whose passage names another
 * record of the run `mentions` it (`namedRecordLinks`, round 32), counted as
 * `mentionsByRule`.
 */
async function settleAgainstMatchedRecords(
  userId: string,
  operations: CompositeProposalOperation[],
  noteRefs: ReadonlyArray<string>,
  made: {
    changedBy?: ImportChangedBy;
    identityResolutionByRef: Record<string, unknown>;
    identityPlan?: ImportIdentityPlan;
    runnersUp?: ReadonlyMap<string, SectionRunnerUp[]>;
    folds?: Omit<Parameters<typeof takePromotedFolds>[1], "changedBy">;
    fileOfRef?: ReadonlyMap<string, string>;
    /** The units engine drew the records: none is a stand-in for its note. */
    units?: boolean;
  },
  rereadNotes: ReadonlyMap<string, string>
): Promise<{
  operations: CompositeProposalOperation[];
  /** Rows folded into another row naming the same pod record (`foldSameRecordRows`). */
  mergedRows: string[];
  noLongerDrawn?: ReimportRow[];
  stats: {
    drawnBeforeLinked?: number;
    /** Titles of the records folded into their note, not made. */
    drawnBeforeFolded?: string[];
    existingEdgesSkipped?: number;
    /** Links a record's passage made to another record it names (`namedRecordLinks`). */
    mentionsByRule?: number;
  };
  /** Set only when rows were folded. */
  identities?: ImportIdentitiesSummary;
}> {
  const notes = new Set(noteRefs);
  const mergedRows: string[] = [];
  const oneRowEach = (ops: CompositeProposalOperation[]) => {
    const { operations, folded } = foldSameRecordRows(ops, notes);
    mergedRows.push(...folded.keys());
    for (const ref of folded.keys()) {
      delete made.changedBy?.[ref];
      delete made.identityResolutionByRef[ref];
    }
    const plan = made.identityPlan;
    if (!plan || folded.size === 0) return { operations };
    const stays = (d: { ref: string }) => !folded.has(d.ref);
    plan.linkedBySignal = plan.linkedBySignal.filter(stays);
    plan.matchedByName = plan.matchedByName.filter(stays);
    return { operations, identities: summarizeIdentities(plan) };
  };
  // The notes read again that the pod already holds.
  const reread = new Map<string, string>();
  const rereadIds: string[] = [];
  for (const op of operations) {
    if (op.op !== "create_entity" || !op.ref || !op.existingEntityId) continue;
    const file = rereadNotes.get(op.ref);
    if (file === undefined) continue;
    reread.set(op.ref, file);
    rereadIds.push(op.existingEntityId);
  }
  const entityIds = [
    ...new Set([...matchedNoteIds(operations, notes), ...rereadIds]),
  ];
  if (entityIds.length === 0) {
    const rows = oneRowEach(mentionExisting(operations));
    const linked = oneLinkPerPair(rows.operations).operations;
    const named = namedRecordLinks(linked, [], notes);
    return {
      ...rows,
      operations: [...linked, ...named],
      mergedRows,
      stats: named.length > 0 ? { mentionsByRule: named.length } : {},
    };
  }
  const pod = await readMatchedRecordEdges({ userId, entityIds });
  const settled = settleAgainstPod(
    operations,
    pod,
    variantTitleKey,
    made.runnersUp,
    // Units engine: a record is linked to an older one or made, never
    // folded as an older copy of its note (plan 4ad38d8f, rule 44).
    !made.units
  );
  for (const ref of [...settled.linkedRefs, ...settled.folded.keys()]) {
    delete made.changedBy?.[ref];
    delete made.identityResolutionByRef[ref];
  }
  if (made.folds) {
    takePromotedFolds(
      settled.promoted,
      {
        ...made.folds,
        ...(made.changedBy ? { changedBy: made.changedBy } : {}),
      },
      settled.linkedRefs
    );
    // A record that only repeats an older copy of its note is listed with
    // every other fold, its file named (round 29: it was only a title in the
    // "folded-into-note" finding).
    for (const [ref, title] of settled.folded)
      made.folds.extractedFolded.push({
        title,
        file: fileOfFoldedRecord(ref, operations, made.fileOfRef),
        reason: "older-copy",
      });
  }
  // Counted by older record: several drawn rows may be the same one.
  const drawnBeforeLinked = new Set(
    settled.operations.flatMap((o) =>
      o.op === "create_entity" && o.ref && settled.linkedRefs.has(o.ref)
        ? [o.existingEntityId]
        : []
    )
  ).size;
  const rows = oneRowEach(mentionExisting(settled.operations, pod.edges));
  const links = oneLinkPerPair(rows.operations, pod.edges);
  const existingEdgesSkipped =
    settled.existingEdgesSkipped + links.existingEdgesSkipped;
  const named = namedRecordLinks(links.operations, pod.edges, notes);
  return {
    ...rows,
    operations: [...links.operations, ...named],
    mergedRows,
    noLongerDrawn: recordsNoLongerDrawn(settled.operations, pod, reread),
    stats: {
      ...(drawnBeforeLinked > 0 ? { drawnBeforeLinked } : {}),
      ...(settled.folded.size > 0
        ? { drawnBeforeFolded: [...settled.folded.values()] }
        : {}),
      ...(existingEdgesSkipped > 0 ? { existingEdgesSkipped } : {}),
      ...(named.length > 0 ? { mentionsByRule: named.length } : {}),
    },
  };
}

/** The run's line for name-matched records whose text it proposes to update. */
function describeNameMatchedText(plan: NameMatchTextPlan): string {
  const n = plan.proposed.size;
  if (n === 0) return "";
  const unticked = Object.keys(plan.dispositions).length;
  return `${n} older ${n === 1 ? "record" : "records"} matched by name with other text (update proposed${unticked > 0 ? `, ${unticked} unticked` : ""})`;
}

/** How many items a personal connection's pull left alone at filing: a number only. */
function describeLeftAlone(n: number): string {
  if (n === 0) return "";
  return `${n} ${n === 1 ? "item" : "items"} left alone (${n === 1 ? "its record isn't" : "their records aren't"} yours to change)`;
}

/** Each file of the run (`input.items`) → the hash of the text it sent. */
function fileHashesOf(
  items: ReadonlyArray<{ path: string; content: string }>
): Map<string, string> {
  const out = new Map<string, string>();
  for (const it of items)
    if (!out.has(it.path)) out.set(it.path, importContentHash(it.content));
  return out;
}

/**
 * The intake as a caller reads it: the path → document map is the pod's own
 * provenance wiring (`stampImportSourceDocuments`), up to one entry per item.
 */
function withoutDocumentMap(
  intake: RecordImportIntakeResult
): Omit<RecordImportIntakeResult, "sourceDocumentIdByPath"> {
  const { sourceDocumentIdByPath: _byPath, ...rest } = intake;
  return rest;
}

/** A source root as one run reads it (`readSourceRoot`). */
interface ImportSourceRoot {
  provider: string;
  known: Map<string, KnownImportedItem>;
  files: KeyedImportFile[];
}

/** Why a changed file is not re-read on the AI path. */
const DEEP_CHANGED_REASON =
  "the file changed but its note could not be rebuilt from it: import it again to update it";

/** Why a run asked to be read by the AI was read without it. */
const AI_UNAVAILABLE = "the AI that structures notes could not be reached";

/**
 * The first line of a vault note's structure context: the IS reads its
 * markdown guidance when the context starts with "Markdown"
 * (`resolveImportContextPrompt`, intelligence service import-context.ts).
 */
const MARKDOWN_CONTEXT_LEAD = "Markdown note from a vault";

/** The structure context's lead line for a source (none for a chat export). */
function contextLeadFor(source: ImportRevealSource): string | undefined {
  return source === "obsidian" || source === "markdown"
    ? MARKDOWN_CONTEXT_LEAD
    : undefined;
}

/**
 * The run's paths in Unicode NFC, the one form every match reads (identity,
 * re-run keys, links). A macOS file name often arrives in NFD ("e" + a
 * combining accent): the same file read twice in two forms was two files, so
 * a re-import duplicated every accented note. The paths as sent are kept in
 * `rawPaths` (the quality report names two forms of one path). Content is
 * left as sent: its hash is what tells an edited file from an unchanged one.
 */
function withNfcPaths(input: ImportAnalyzeInput): ImportAnalyzeInput {
  const rawPaths = input.rawPaths ?? input.items.map((it) => it.path);
  const nfc = input.items.every((it) => it.path === it.path.normalize("NFC"));
  return {
    ...input,
    rawPaths,
    ...(nfc
      ? {}
      : {
          items: input.items.map((it) => ({
            ...it,
            path: it.path.normalize("NFC"),
          })),
        }),
  };
}

/** Why a CSV row was not imported — the one sentence the response carries. */
export const CSV_ROWS_SKIPPED_REASON =
  "no name and no email, phone, profile link or handle: the row identifies nobody";

export type ImportRevealSource =
  "obsidian" | "markdown" | "csv" | "bookmark" | "json" | "connector_sync";

/**
 * What a pull from a person's own connection stamps on its proposal
 * (`data.connectionSync`): the approval then applies the connection's rule for
 * personal records (`services/event-sync/private-landing.ts`). Set by the
 * pull door only; never keeps a connection syncing.
 */
export type ImportConnectionStamp = {
  connectionId: string;
  toolId?: string;
  provider: string;
  kinds: string[];
};

export type ImportAnalyzeInput = {
  source: ImportRevealSource;
  /** A pull from a person's own connection (`connectionSync` stamp). */
  connectionSync?: ImportConnectionStamp;
  /**
   * `sourceDocumentId`: a rerun's replay of an item that is already stored —
   * its staging reuses that row instead of storing a copy. `workspaceId`: the
   * space this item goes to (wins over the AI's pick and a path match);
   * refused when it is outside the key's reach (`./import/item-homes.ts`).
   */
  items: Array<{
    path: string;
    content: string;
    sourceDocumentId?: string;
    workspaceId?: string;
  }>;
  relationType?: string;
  /**
   * Opt IN to the AI read of the content (deep structuring for prose, AI typing
   * for shallow rows). ABSENT ⇒ deterministic: import reads nothing with a
   * model unless the caller asks (D4, import-curate-build plan). Only an
   * explicit `true` turns it on.
   */
  aiStructure?: boolean;
  /**
   * Internal: why the AI read was not done although asked (the intelligence
   * service could not be reached). The run is read deterministically and the
   * reason is said in its stats and quality report, never silently.
   */
  aiUnavailable?: string;
  /**
   * How a deep import draws records out of prose (plan 4ad38d8f): `draw`,
   * the default (the AI draws, the rules fold), or `units` (the note cut into
   * units, each labelled by the IS label route). Recorded in the run's facts,
   * so a rerun replays it; only read with `aiStructure: true`.
   */
  engine?: ImportEngine;
  /**
   * The CSV column→kind table plan (one cheap IS call per CSV, not per row).
   * Its own flag, ON unless explicitly `false`: without it a CSV of people
   * lands as flat notes.
   */
  csvTablePlan?: boolean;
  /**
   * Pre-existing session to attach this import's proposals to. When omitted on a
   * workspace-scoped analyze, `analyze()` creates a fresh `Import …` session and
   * returns its id so the client can thread it into applyImport.
   */
  sessionId?: string | null;
  /** Active project lens → threaded onto the orchestrator ctx + import proposals. */
  projectId?: string | null;
  /**
   * Playbook to template the import session from. When present, `analyze()`
   * instantiates a session FROM the playbook (goal, expectedOutputs, playbookId
   * FK, instantiated_from link) instead of a bare Import session. The playbook's
   * `expectedOutputs[0].kind` overrides the inferred CSV profileSlug so the
   * playbook is the single source of truth for entity typing.
   */
  playbookId?: string | null;
  /** Params to resolve the playbook's goalTemplate against (e.g. {source:"CSV"}). */
  playbookParams?: Record<string, string>;
  /**
   * Force minting an Import focus session even when N&lt;2.
   * Default mint still runs for N≥2 (see resolveImportSession).
   */
  forceSession?: boolean;
  /**
   * Structure + quality only — do NOT persist an `import.graph` proposal.
   * Used by CLI `--dry-run` and any preview that must not spam the inbox.
   * Returns `proposalId: null`; ops/quality/homes are still fully populated.
   */
  previewOnly?: boolean;
  /**
   * Dedup namespace of the session this analyze files into (a rerun passes
   * `rerun:<sessionId>`): folded into the import.graph idempotency key so a
   * rerun files its OWN proposal. Omitted → the content key, unchanged.
   */
  idempotencyNamespace?: string;
  /**
   * The source root these items come from, the same on every run of it (the
   * CLI's id for a folder or vault). With it, each file read one per item gets
   * a stable identity `import:<user>:<sourceRootId>` + its path: a re-run skips
   * unchanged files, updates changed ones and reports missing ones
   * (`import-stable-identity.ts`). Send it only with the WHOLE root: a file
   * this root imported before and absent from the request is reported missing.
   * Absent → no identity, today's behaviour.
   */
  sourceRootId?: string;
  /**
   * Internal: the item paths as the caller sent them, before NFC
   * (`withNfcPaths`). Set by the first door that normalises them.
   */
  rawPaths?: string[];
};

export type ImportApplyInput = {
  source: ImportRevealSource;
  /**
   * Operations to materialize. Optional when `proposalId` is set — the stored
   * proposal is SSOT for ops (HITL: preview === commit). Client ops are only
   * used when the proposal has no stored ops (back-compat) or when proposalId
   * is omitted.
   */
  operations?: CompositeProposalOperation[];
  /**
   * Client-stable idempotency namespace (U1). When set, materialization is keyed
   * per-op so a retry of this apply links the entities it already created instead
   * of duplicating them. When omitted, server defaults to `proposalId` or a
   * stable hash of operation refs so retries never double-create by accident.
   */
  idempotencyKey?: string;
  /** Analyze proposal id — SSOT for ops when present; default idempotencyKey. */
  proposalId?: string | null;
};

/** Tuning for the chunked large-import variants. */
export type LargeImportOpts = {
  /** Items per analyze chunk (default 750). */
  analyzeChunkSize?: number;
  /**
   * Called after each analyze chunk is structured (the deep path only): the
   * corpus job writes it into its run session's progress. Awaited; a throw
   * is the caller's to absorb.
   */
  onChunk?: (p: {
    chunk: number;
    chunks: number;
    itemsProcessed: number;
    itemsFailed: number;
  }) => Promise<void>;
};

const ANALYZE_CHUNK_SIZE = 750;

/**
 * Always resolve a stable idempotency namespace for import materialize.
 * Preference: explicit key → analyze proposalId → hash of op refs.
 */
export function resolveImportIdempotencyKey(
  input: Pick<ImportApplyInput, "idempotencyKey" | "proposalId" | "operations">
): string {
  if (input.idempotencyKey && input.idempotencyKey.length > 0) {
    return input.idempotencyKey.slice(0, 200);
  }
  if (input.proposalId && input.proposalId.length > 0) {
    return input.proposalId.slice(0, 200);
  }
  // Content-aware fallback: op + ref + profileSlug + title so two different
  // graphs with the same ref skeleton never share a namespace.
  const ops = input.operations ?? [];
  const parts: string[] = [];
  for (const op of ops) {
    const rec = op as {
      op?: string;
      ref?: string;
      profileSlug?: string;
      title?: string;
      properties?: { title?: string };
    };
    const title =
      typeof rec.title === "string"
        ? rec.title
        : typeof rec.properties?.title === "string"
          ? rec.properties.title
          : "";
    parts.push(
      `${rec.op ?? "?"}:${rec.ref ?? ""}:${rec.profileSlug ?? ""}:${title}`
    );
  }
  let h = 0x811c9dc5;
  const s = parts.join("|");
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `ops:${(h >>> 0).toString(16)}:${ops.length}`;
}

/**
 * Resolve materialize ops for apply.
 *
 * HITL SSOT: when `proposalId` is set, load the analyze-time proposal and use
 * `proposal.data.operations` (buildImportGraphProposalData shape) so what was
 * previewed is what commits — client cannot substitute a different graph.
 * Client ops are only accepted when stored ops are missing (back-compat) or
 * when `proposalId` is omitted.
 */
export async function resolveApplyOperations(
  input: Pick<ImportApplyInput, "proposalId" | "operations">
): Promise<CompositeProposalOperation[]> {
  const clientOps = input.operations ?? [];
  // A body rewrite is planned by the pod (`import-stable-identity`, its base
  // revision read by analyze) and rides a stored proposal only: a client's
  // own ops never carry one.
  if (clientOps.some((op) => op.op === "update_entity" && op.patch?.body)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "operations may not rewrite an entity body (update_entity patch.body): analyze the import and apply its proposal",
    });
  }

  if (!input.proposalId) {
    if (clientOps.length === 0) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "operations required when proposalId is omitted",
      });
    }
    return clientOps;
  }

  const [row] = await db
    .select({ data: proposals.data, status: proposals.status })
    .from(proposals)
    .where(eq(proposals.id, input.proposalId))
    .limit(1);

  if (!row) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Import proposal ${input.proposalId} not found`,
    });
  }

  // HITL: only a PENDING analyze proposal may be applied. Re-applying an
  // approved/rejected id used to re-run materialize (idempotent) AND re-file
  // view suggestions — flooding the inbox with To-dos / Note list clones.
  if (row.status !== ProposalStatus.PENDING) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Import proposal ${input.proposalId} is not pending (status: ${row.status})`,
    });
  }

  const data = row.data as { operations?: unknown } | null;
  const stored = Array.isArray(data?.operations)
    ? (data!.operations as CompositeProposalOperation[])
    : [];
  if (stored.length > 0) {
    // Proposal is SSOT — ignore client-supplied ops (preview = commit).
    return stored;
  }

  // Back-compat: client ops when stored ops missing on a still-pending row.
  if (clientOps.length > 0) {
    return clientOps;
  }

  throw new TRPCError({
    code: "BAD_REQUEST",
    message: `Import proposal ${input.proposalId} has no operations`,
  });
}

export class ImportOrchestrator {
  constructor(private readonly ctx: OrchestratorContext) {}

  /**
   * Resolve the target workspace's REAL profiles → typed hints for the
   * structuring model + the allow-list of slugs assignable as a type. Same
   * resolution rest/capture.ts uses for /import/analyze + /import/apply.
   * Cached per-batch so we resolve once across all file branches.
   */
  // Cached per-batch so we resolve once across all file branches. The actual
  // resolution lives in `resolveProfileHints(ctx)` (import/structuring.ts); the
  // class only owns the singular memo.
  private profileHints?: ProfileHints;
  private async resolveProfileHints(): Promise<ProfileHints> {
    if (this.profileHints) return this.profileHints;
    this.profileHints = await resolveProfileHints(this.ctx);
    return this.profileHints;
  }

  /**
   * The stable identity of each file across runs (intake plan wave 2,
   * `import-stable-identity.ts`): the root's earlier imports, read ONCE per
   * run, and this run's files read one per item (`ImportItem.sourceFile`),
   * keyed `import:<user>:<sourceRootId>` + their path, with their content
   * hash. Null when the caller named no source root or no item has a file of
   * its own: today's behaviour.
   */
  private async readSourceRoot(
    input: Pick<ImportAnalyzeInput, "sourceRootId" | "items">,
    items: ReadonlyArray<Pick<ImportItem, "sourceFile">>
  ): Promise<ImportSourceRoot | null> {
    if (!input.sourceRootId) return null;
    const hashByPath = new Map<string, string>();
    for (const it of input.items) {
      if (!hashByPath.has(it.path)) {
        hashByPath.set(it.path, importContentHash(it.content));
      }
    }
    // One key per path: a second item read from the same file keeps today's
    // behaviour rather than sharing (and fighting over) the first one's key.
    const files: KeyedImportFile[] = [];
    const seen = new Set<string>();
    for (const it of items) {
      if (!it.sourceFile || seen.has(it.sourceFile)) continue;
      const contentHash = hashByPath.get(it.sourceFile);
      if (!contentHash) continue;
      seen.add(it.sourceFile);
      files.push({ path: it.sourceFile, contentHash });
    }
    if (files.length === 0) return null;
    const provider = importSourceProvider(this.ctx.userId, input.sourceRootId);
    const known = await readImportSourceLinks({
      userId: this.ctx.userId,
      provider,
    });
    return { provider, known, files };
  }

  /**
   * Fold the root's files into the graph (`planReimport`): unchanged → none,
   * changed → an update of what the FILE changed since the last import (a
   * field the person changed too is a conflict, listed), moved → the link
   * follows, deleted in the pod → listed, new → a keyed create. `refOf` names
   * each file's op; a file with none (the deep path reads only new files) is
   * classified all the same.
   */
  private async planStableIdentity(
    root: ImportSourceRoot,
    operations: CompositeProposalOperation[],
    refOf: (path: string) => string | undefined,
    changedWithoutOpReason?: string
  ): Promise<ReimportPlan> {
    const files = root.files.map((f) => {
      const ref = refOf(f.path);
      return ref ? { ...f, ref } : f;
    });
    const currentByEntityId = await readChangedEntities({
      userId: this.ctx.userId,
      entityIds: changedEntityIds(files, root.known),
    });
    return planReimport({
      operations,
      provider: root.provider,
      files,
      known: root.known,
      currentByEntityId,
      ...(changedWithoutOpReason ? { changedWithoutOpReason } : {}),
    });
  }

  /**
   * The AI path reads only new files; a CHANGED one still updates its own
   * note, built from the file exactly as the deterministic path builds it
   * (`buildImportProposal`), so the re-import plan (`planReimport`) turns it
   * into the same field-by-field update with the same conflict rule. What
   * the model drew out of the file earlier stays as it is. Its records only
   * (`chg_<ref>`), never its links: those were filed with the first import.
   */
  private static changedFileNoteOps(
    items: ReadonlyArray<ImportItem>,
    root: ImportSourceRoot,
    relationType: string | undefined,
    validSlugs: Set<string>
  ): { ops: CompositeProposalOperation[]; refByPath: Map<string, string> } {
    const cls = classifyImportFiles(root.files, root.known);
    const changed = items.filter(
      (it) => it.sourceFile && cls.status.get(it.sourceFile) === "changed"
    );
    const refByPath = new Map<string, string>();
    if (changed.length === 0) return { ops: [], refByPath };
    const proposal = buildImportProposal(changed, relationType, validSlugs);
    for (const it of proposal.items) {
      if (it.sourceFile && !refByPath.has(it.sourceFile))
        refByPath.set(it.sourceFile, `chg_${it.tempId}`);
    }
    const ops = (
      importProposalToComposite(proposal)
        .operations as CompositeProposalOperation[]
    ).flatMap((op) =>
      op.op === "create_entity" && op.ref
        ? [{ ...op, ref: `chg_${op.ref}` }]
        : []
    );
    return { ops, refByPath };
  }

  /**
   * A vault import's projects and views (`planVaultStructure`, decision
   * 99b638b1): its project folders proposed as projects (their notes and the
   * records drawn from them filed into each), and its views as saved filters
   * with a stable key. Markdown / Obsidian sources only. Returns the ops with
   * both added (entity ops filed into their project), what the review shows
   * (`structure`) and the dispositions of what is filed unticked; with
   * `operations`, only what was planned over them is returned as `operations`
   * (the caller appends).
   */
  private static async withVaultStructure(
    ops: CompositeProposalOperation[],
    args: {
      userId: string;
      source: string;
      items: ReadonlyArray<{
        path: ReadonlyArray<string>;
        metadata?: Record<string, unknown>;
      }>;
      refOfItem: (i: number) => string | undefined;
      workspaceId: string | null;
      corpusMap: CorpusMap;
      folderHandling: ReadonlyArray<CorpusFolderEntry> | undefined;
      /** The run's source root id, when it names one (`sourceKey`). */
      sourceKey?: string | null;
    }
  ): Promise<{
    operations: CompositeProposalOperation[];
    structure: VaultStructure | null;
    dispositions: Record<string, ProposalItemDisposition>;
  }> {
    const none = { operations: ops, structure: null, dispositions: {} };
    if (!isVaultSource(args.source)) return none;
    if (!ops.some((o) => o.op === "create_entity")) return none;
    const context = await readVaultStructureContext({
      userId: args.userId,
      workspaceId: args.workspaceId,
    });
    const plan = planVaultStructure({
      items: args.items,
      refOfItem: args.refOfItem,
      operations: ops,
      corpusMap: args.corpusMap,
      folderHandling: args.folderHandling ?? [],
      workspaceId: args.workspaceId,
      existingProjects: context.existingProjects,
      heldViewKeys: context.heldViewKeys,
      existingViews: context.existingViews,
      kindPlural: (slug) => {
        const noun = resolveObjectNounPlural(slug);
        return noun ? noun.charAt(0).toUpperCase() + noun.slice(1) : slug;
      },
      withheld: context.withheld,
      sourceKey: args.sourceKey ?? null,
    });
    const { structure } = plan;
    const empty =
      structure.projects.length === 0 &&
      structure.views.length === 0 &&
      !structure.withheld;
    return {
      operations: plan.operations,
      structure: empty ? null : structure,
      dispositions: plan.dispositions,
    };
  }

  /** Item paths the deep path should read: new files and files with no key. */
  private static newFilesOnly<T extends Pick<ImportItem, "sourceFile">>(
    items: T[],
    root: ImportSourceRoot
  ): T[] {
    const cls = classifyImportFiles(root.files, root.known);
    return items.filter((it) => {
      const status = it.sourceFile ? cls.status.get(it.sourceFile) : undefined;
      return status === undefined || status === "new";
    });
  }

  /**
   * WORKSPACE PLACEMENT (routing fix): `analyze`/`analyzeLarge` build the
   * `import.graph` pending proposal with whatever `this.ctx.workspaceId` was —
   * `null` when the caller supplied no explicit lens/focus (a hub write with no
   * lens deliberately lands pod-personal, `_shared.ts:303-309`), which stranded
   * agent-generated leads pod-wide instead of the CRM workspace. Hand every
   * `create_entity` op's kind + roles to the shared
   * `resolveGraphWorkspaceFromSlugs` helper (ONE door, per-entity placement).
   * Unanimous deterministic hits re-lens the whole graph; split /
   * ambiguous / no-signal ABSTAINS — staying pod-wide is the
   * honest default over an arbitrary guess. Only called when
   * `this.ctx.workspaceId` is null — an explicit lens/focus always wins.
   */
  private async resolveGraphPlacement(
    operations: CompositeProposalOperation[],
    sessionId?: string | null
  ): Promise<string | null> {
    const { userId } = this.ctx;
    const graphEntities = operations
      .filter(
        (
          op
        ): op is Extract<CompositeProposalOperation, { op: "create_entity" }> =>
          op.op === "create_entity"
      )
      .map((op) => ({
        kindSlug: op.profileSlug,
        facetSlugs: op.facets?.map((f) => f.profileSlug) ?? [],
      }));
    try {
      // Shared graph policy (D14): each entity resolves on its own kind;
      // unanimous → that workspace, split / no-signal → null. Never invent
      // membership[0].
      return (
        await resolveGraphWorkspaceFromSlugs(db, {
          userId,
          entities: graphEntities,
          sessionId,
        })
      ).workspaceId;
    } catch (err) {
      logger.warn(
        { err, userId },
        "import.analyze: workspace placement resolve failed — staying pod-wide"
      );
      return null;
    }
  }

  /**
   * Preview-before-apply: structure the supplied items into a composite graph
   * (deep for prose, shallow for structured), optionally record it as a governed
   * `import.graph` proposal, AND return the operations so the caller can render
   * the reveal inline (CompositeProposalGraph) without a round-trip.
   * When `previewOnly` is true (CLI `--dry-run`), no proposal/session is
   * persisted — structure + quality only. Otherwise one proposal row; nothing
   * materializes until `apply()`. The caller then passes the SAME `operations`
   * (or proposalId SSOT) so what the user previewed is exactly what is created.
   */
  async analyze(rawInput: ImportAnalyzeInput) {
    const input = withNfcPaths(rawInput);
    let { workspaceId } = this.ctx;
    const { userId } = this.ctx;
    // Optional workspaceId for IS routing + the live-search resolver — a pod-wide
    // analyze (null) resolves the user-default service and an unscoped search.
    const wsId = workspaceId ?? undefined;
    const {
      availableProfiles,
      validSlugs,
      availableWorkspaces,
      validateEntity,
      profileCatalog,
      csvPlannerProfiles,
      availableRelationTypes,
      kindShapes,
    } = await this.resolveProfileHints();
    refuseItemWorkspacesOutsideReach(input.items, availableWorkspaces);

    // CSV is a TABLE: infer ONE profile + a column→property routing plan for the
    // whole file (so a CSV of people → `person` entities, not flat `note`s), and
    // build TYPED items. `tablePlan` is returned so the client can show + later
    // override the mapping. Best-effort: a null plan keeps the shallow path.
    //
    // ONE plan per file SCHEMA (two files with the same headers share one IS
    // call). The first file's plan used to be applied to every file, so a batch
    // of two exports with different columns lost its plan entirely. Each plan
    // then goes through the deterministic post-plan step (`refineCsvTablePlan`):
    // role → kind + facet, columns → EXISTING properties, first + last name →
    // title, an employer column → a deduped organisation + relation. A file
    // whose plan is null keeps the shallow row path; no file is dropped.
    let tablePlan: CsvTablePlan | null = null;
    let items: ImportItem[];
    // Rows a table plan read but did not turn into an item (blank separators,
    // nameless rows that identify nobody) — reported in `stats`, never silent.
    let csvRowsSkipped = 0;
    // Files whose table plan could not be made: their rows still arrive (as
    // notes), but the import is DEGRADED and says why — never a silent fallback.
    const csvPlanFailures: Array<{ path: string; reason: string }> = [];
    if (input.source === "csv" && input.csvTablePlan !== false) {
      const playbookId = (input.playbookId ?? this.ctx.playbookId) as
        string | null | undefined;
      let playbookKind: string | null | undefined;
      const planBySchema = new Map<string, CsvTablePlan | null>();
      items = [];
      for (const file of input.items) {
        const parsed = parseCsvTable(file.content);
        const schemaKey = JSON.stringify(parsed.headers);
        if (!planBySchema.has(schemaKey)) {
          let plan: CsvTablePlan | null;
          try {
            plan = await buildCsvTablePlan(
              this.ctx,
              file.content,
              validSlugs,
              csvPlannerProfiles ?? availableProfiles
            );
          } catch (e) {
            if (!(e instanceof CsvTablePlanUnavailableError)) throw e;
            csvPlanFailures.push({ path: file.path, reason: e.reason });
            plan = null;
          }
          // When a playbook templates this import, its `expectedOutputs[0].kind`
          // OVERRIDES the inferred CSV profileSlug — the playbook is the single
          // source of truth for entity typing.
          if (plan && playbookId) {
            if (playbookKind === undefined) {
              try {
                const playbook = await resolvePlaybookOutputKind(playbookId);
                playbookKind =
                  playbook && validSlugs.has(playbook.profileSlug)
                    ? playbook.profileSlug
                    : null;
              } catch {
                // Best-effort override — keep the inferred slug if lookup fails.
                playbookKind = null;
              }
            }
            if (playbookKind) plan = { ...plan, profileSlug: playbookKind };
          }
          planBySchema.set(
            schemaKey,
            plan
              ? refineCsvTablePlan({
                  plan,
                  headers: parsed.headers,
                  rows: parsed.rows,
                  catalog: profileCatalog ?? [],
                })
              : null
          );
        }
        const plan = planBySchema.get(schemaKey) ?? null;
        if (plan) {
          tablePlan ??= plan;
          const rowItems = withNamedHomes(
            csvRowsToTypedImportItems(parsed.rows, plan),
            [file]
          );
          csvRowsSkipped += parsed.rows.length - rowItems.length;
          items.push(...rowItems);
        } else {
          items.push(
            ...withNamedHomes(
              adaptItems(input.source as ImportAdapterSource, [file]),
              [file]
            )
          );
        }
      }
      // Employers (and any other `createIfMissing` link target) become ONE
      // item each across the whole batch, linked to the pod's existing entity
      // of that kind and name when there is one.
      const before = items.length;
      items = addLinkTargetItems(items);
      inheritUnanimousHome(items.slice(before), items.slice(0, before));
      if (items.length > before) {
        await linkExistingImportTargets(this.ctx, items.slice(before));
      }
    } else {
      items = withNamedHomes(
        adaptItems(input.source as ImportAdapterSource, input.items),
        input.items
      );
    }

    let aiTyped = 0;
    // JSON-chat (flattened to a transcript by the json adapter) joins the prose
    // deep-extraction path so the conversation becomes an entity graph.
    const isProse =
      input.source === "obsidian" ||
      input.source === "markdown" ||
      input.source === "json";
    let operations: CompositeProposalOperation[] | undefined;
    let summary = "";
    let droppedReferences = 0;
    let identities: ImportIdentitiesSummary | undefined;
    let reimport: ReimportPlan | null = null;
    let fileByRef = new Map<string, string>();
    let proposedIdentityResolutionByRef: Record<string, { verb: "separate" }> =
      {};
    // Which file rows were folded or linked by name (the quality report's
    // lost bodies), and the file each drawn-out record came from.
    let runFolds: {
      foldedInto: ReadonlyMap<string, string>;
      linkedByName: ReadonlySet<string>;
      linkedByNameTo: ReadonlyMap<string, PodIdentityCandidate>;
      plan: ImportIdentityPlan;
    } | null = null;
    let recordFileByRef = new Map<string, string>();
    // Notes the model gave no answer for: nothing is said of their records.
    let unanswered = new Set<string>();
    let stats: Record<string, unknown> = {};
    let mode: "deep" | "shallow" = "shallow";
    // The op ref each item's record carries (`itemRefs[i]` is `items[i]`'s).
    let itemRefs: string[] = [];
    // Stable identity (wave 2): the root's earlier imports, read once. The AI
    // path reads only NEW files: an unchanged one has nothing to structure,
    // a changed one is listed, not re-read (`DEEP_CHANGED_REASON`).
    const root = await this.readSourceRoot(input, items);
    // Every item, before the AI path keeps only the new files: a changed one
    // still updates its note, and a run that falls back reads them all.
    const allItems = items;
    let aiFallback: string | null = input.aiUnavailable ?? null;
    if (root && isProse && input.aiStructure === true) {
      items = ImportOrchestrator.newFilesOnly(items, root);
    }

    // Phase 0 — corpus map (folder tree → intents), for ordering and counts
    // only: a folder is never an entity (decision 1ca54306). Folders stay as
    // path data on their notes; a folder note parents the folder's other notes
    // (`planFolderHandling`, after the graph is built, on the reordered items).
    let corpusMap = buildCorpusMap(
      items.map((it) => ({ pathSegments: it.path, title: it.title }))
    );
    items = orderItemsByCorpusMap(
      items.map((it) => ({ ...it, pathSegments: it.path })),
      corpusMap
    );
    let corpusMapSummary: CorpusMapSummary | undefined;

    // Stored guidelines — the ONE assembler, scoped to this import's source kind.
    const importContext = await assembleStructureContext({
      db,
      userId,
      workspaceId: wsId,
      sourceKind: `import:${input.source}`,
      entityKinds: [...validSlugs],
      instructions: [EXCERPT_INSTRUCTION],
    });
    let deepStructureMeta: StructureRunMeta | null | undefined;
    // The deep run's held-aside runners-up and the fold counts they leave.
    let sectionRunnersUp: Map<string, SectionRunnerUp[]> | undefined;
    let deepFolds: Parameters<typeof takePromotedFolds>[1] | undefined;
    // The rows the deep run gave its drawn records (`accountDrawnRecords`).
    let drawnRecordRefs: ReadonlySet<string> | undefined;

    if (isProse && input.aiStructure === true && items.length > 0) {
      // The pod's projects the model may file a note into. Read before the
      // model call: a failed read is this import's failure, never "the AI is
      // unavailable".
      const availableProjects = await readProjectsForModel(userId, workspaceId);
      try {
        const { client } = await resolveIntelligenceService({
          userId,
          workspaceId: wsId,
          capability: "default",
        });
        const deep = await deepStructureImportItems(
          items,
          client,
          {
            availableProfiles,
            validSlugs,
            ...(kindShapes ? { kindShapes } : {}),
            availableWorkspaces,
            availableProjects,
            ...(availableRelationTypes ? { availableRelationTypes } : {}),
            runWorkspaceId: workspaceId,
            ...(input.engine ? { engine: input.engine } : {}),
            resolveExisting: makeGraphResolver(searchService, {
              userId,
              workspaceId: wsId,
            }),
            validateEntity,
            ...(contextLeadFor(input.source)
              ? { contextLead: contextLeadFor(input.source) }
              : {}),
            ...(importContext.instructions
              ? { instructions: importContext.instructions }
              : {}),
          },
          { logger }
        );
        deepStructureMeta = deep.structureMeta;
        if (deep.stats.entityCount > 0) {
          // Item i's note is `src${i}` (only when it had a body).
          const srcRefs = new Set(
            deep.operations.flatMap((o) =>
              o.op === "create_entity" && o.ref ? [o.ref] : []
            )
          );
          const ids = await planRunIdentities(
            this.ctx,
            deep.operations,
            new Map(
              items.flatMap((it, i) =>
                it.sourceFile ? [[`src${i}`, it.sourceFile] as const] : []
              )
            ),
            root ? fileHashesOf(input.items) : undefined,
            vaultSourceKey(input)
          );
          identities = summarizeIdentities(ids.plan);
          proposedIdentityResolutionByRef = ids.plan.identityResolutionByRef;
          runFolds = ids;
          unanswered = new Set(deep.unansweredNoteRefs);
          // Each note (`src<i>`) and each record drawn out of one names the
          // file it came from (its source document is stamped from this).
          recordFileByRef = new Map([
            ...deep.recordSourceFileByRef,
            ...items.flatMap((it, i) =>
              it.sourceFile ? [[`src${i}`, it.sourceFile] as const] : []
            ),
          ]);
          const folders = planFolderHandling(
            items,
            corpusMap,
            (i) =>
              srcRefs.has(`src${i}`)
                ? (ids.foldedInto.get(`src${i}`) ?? `src${i}`)
                : undefined,
            { canBeFolderNote: folderNoteGate(ids) }
          );
          // Content graph, then folder-note hierarchy links.
          operations = [...ids.plan.operations, ...folders.operations];
          corpusMapSummary = folders.corpusMap;
          itemRefs = items.map((_, i) => `src${i}`);
          aiTyped = deep.stats.entityCount;
          mode = "deep";
          stats = { ...deep.stats, corpusMap: corpusMapSummary };
          // The same list and counts `stats` holds.
          sectionRunnersUp = deep.sectionRunnersUp;
          deepFolds = deep.stats;
          drawnRecordRefs = deep.drawnRecordRefs;
        }
      } catch (e) {
        logger.warn(
          { e, userId },
          "import.analyze deep failed, falling back to shallow"
        );
        // Said, never silent: the run is read deterministically, every file
        // (the AI path had kept only the new ones).
        aiFallback = AI_UNAVAILABLE;
        corpusMap = buildCorpusMap(
          allItems.map((it) => ({ pathSegments: it.path, title: it.title }))
        );
        items = orderItemsByCorpusMap(
          allItems.map((it) => ({ ...it, pathSegments: it.path })),
          corpusMap
        );
      }
    }

    if (mode === "shallow") {
      // CSV with a table plan is ALREADY typed per-column (the plan is the
      // typing) — skip the per-row enrich that would re-call the IS and clobber
      // the table-wide profile. Other shallow sources still get per-item enrich.
      if (input.aiStructure === true && !tablePlan) {
        try {
          const { client } = await resolveIntelligenceService({
            userId,
            workspaceId: wsId,
            capability: "default",
          });
          const enriched = await aiEnrichImportItems(
            items,
            client,
            { availableProfiles },
            { logger }
          );
          aiTyped = enriched.aiTyped;
        } catch (e) {
          logger.warn(
            { e, userId },
            "import.analyze AI enrich failed, using deterministic"
          );
        }
      }
      const proposal = buildImportProposal(
        items,
        input.relationType,
        validSlugs
      );
      itemRefs = proposal.items.map((it) => it.tempId);
      const composite = importProposalToComposite(proposal);
      fileByRef = new Map(
        proposal.items.flatMap((it) =>
          it.sourceFile ? [[it.tempId, it.sourceFile] as const] : []
        )
      );
      // A file this source root imported before is found by its stable key
      // first: unchanged → no op, changed → an update of what the file
      // changed. Only what is new goes on to the name match below.
      if (root) {
        const refByPath = new Map<string, string>();
        for (const [ref, path] of fileByRef) {
          if (!refByPath.has(path)) refByPath.set(path, ref);
        }
        reimport = await this.planStableIdentity(
          root,
          composite.operations as CompositeProposalOperation[],
          (path) => refByPath.get(path),
          DEEP_CHANGED_REASON
        );
      }
      const graphOps =
        reimport?.operations ??
        (composite.operations as CompositeProposalOperation[]);
      // Who each row IS, decided the way the create door will decide it at
      // apply: a strong-signal or name match links (and fills) the existing
      // entity, a same-name row with a different strong signal is created as
      // a distinct subject (`separate`). Otherwise one same-name row refuses
      // the whole approval at the weak same-name gate.
      // Rows of a table or export carry no source file and fold as before.
      const runIds = await planRunIdentities(
        this.ctx,
        graphOps,
        fileByRef,
        root ? fileHashesOf(input.items) : undefined,
        vaultSourceKey(input)
      );
      const { plan: identityPlan, foldedInto } = runIds;
      identities = summarizeIdentities(identityPlan);
      proposedIdentityResolutionByRef = identityPlan.identityResolutionByRef;
      runFolds = runIds;
      // Folder notes, decided on the rows as identities left them: a row
      // folded into an earlier one is that row, and an `index` / `readme`
      // note linked to an older pod entity by NAME alone never parents this
      // folder (its notes would hang under an unrelated entity); that folder
      // stays `tag` (`folderNoteGate`).
      const folders = planFolderHandling(
        items,
        corpusMap,
        // Item i's entity is `proposal.items[i].tempId` (one per item).
        (i) => {
          const ref = proposal.items[i]?.tempId;
          return ref ? (foldedInto.get(ref) ?? ref) : undefined;
        },
        { canBeFolderNote: folderNoteGate(runIds) }
      );
      corpusMapSummary = folders.corpusMap;
      operations = [...identityPlan.operations, ...folders.operations];
      droppedReferences = composite.droppedReferences;
      stats = {
        ...proposal.stats,
        ...(csvRowsSkipped > 0
          ? { csvRowsSkipped, csvRowsSkippedReason: CSV_ROWS_SKIPPED_REASON }
          : {}),
        corpusMap: corpusMapSummary,
      };
    }

    // The AI path keys the notes of the new files it read (`src<i>`), and a
    // changed file updates its own note from the file (`changedFileNoteOps`).
    if (root && !reimport && mode === "deep") {
      const srcByPath = new Map<string, string>();
      items.forEach((it, i) => {
        if (it.sourceFile && !srcByPath.has(it.sourceFile)) {
          srcByPath.set(it.sourceFile, `src${i}`);
        }
      });
      const changed = ImportOrchestrator.changedFileNoteOps(
        allItems,
        root,
        input.relationType,
        validSlugs
      );
      for (const [path, ref] of changed.refByPath) srcByPath.set(path, ref);
      fileByRef = new Map([...srcByPath].map(([path, ref]) => [ref, path]));
      reimport = await this.planStableIdentity(
        root,
        [...(operations ?? []), ...changed.ops],
        (path) => srcByPath.get(path),
        DEEP_CHANGED_REASON
      );
      operations = reimport.operations;
    }
    // Whatever stage made an edge (the items' links, folders), it is settled
    // against the re-run: none to a deleted entity, none re-filed from an
    // unchanged file, every dropped item named by its entity id.
    if (reimport) {
      operations = settleReimportRelations(operations ?? [], reimport);
      if (runFolds)
        reimport.summary = withIdentityMoves(
          reimport.summary,
          runFolds.plan.moved
        );
    }
    const matched = await settleAgainstMatchedRecords(
      userId,
      operations ?? [],
      itemRefs,
      {
        changedBy: stats.changedBy as ImportChangedBy | undefined,
        identityResolutionByRef: proposedIdentityResolutionByRef,
        identityPlan: runFolds?.plan,
        ...(sectionRunnersUp ? { runnersUp: sectionRunnersUp } : {}),
        ...(deepFolds ? { folds: deepFolds } : {}),
        fileOfRef: recordFileByRef,
        ...(stats.units ? { units: true } : {}),
      },
      // Only the AI draws records: a run read without it kept none to compare.
      new Map(
        reimport && mode === "deep"
          ? [...fileByRef].filter(([ref]) => !unanswered.has(ref))
          : []
      )
    );
    operations = matched.operations;
    if (reimport && matched.noLongerDrawn)
      reimport.summary = withNoLongerDrawn(
        reimport.summary,
        matched.noLongerDrawn
      );
    identities = matched.identities ?? identities;
    stats = { ...stats, ...matched.stats };
    const vault = await ImportOrchestrator.withVaultStructure(
      operations ?? [],
      {
        userId,
        source: input.source,
        items,
        refOfItem: (i) => itemRefs[i],
        workspaceId,
        corpusMap,
        folderHandling: corpusMapSummary?.folderHandling,
        sourceKey: input.sourceRootId ?? null,
      }
    );
    operations = vault.operations;
    // A note linked by name to an older record with other text: its text is
    // proposed as an update of that record (unticked when the record holds
    // text of its own), never dropped (finding 58fee15d).
    const nameText = runFolds
      ? await readNameMatchedText(userId, {
          items,
          refOfItem: (i) => itemRefs[i],
          linkedByNameTo: runFolds.linkedByNameTo,
          fileHashByPath: fileHashesOf(input.items),
        })
      : null;
    if (nameText && nameText.operations.length > 0) {
      operations = [...(operations ?? []), ...nameText.operations];
    }
    if (identities && nameText) {
      identities = withTextUpdates(identities, nameText.rows);
    }
    // A personal connection's pull: an item matched to a record others read is
    // left out at filing (the approval asks again); the summary says how many.
    let leftAlone = 0;
    if (input.connectionSync && operations && input.previewOnly !== true) {
      const held = await holdPersonalMatches(
        input.connectionSync,
        userId,
        operations
      );
      operations = held.operations;
      leftAlone = held.held;
    }
    const dispositions = {
      ...vault.dispositions,
      ...(nameText?.dispositions ?? {}),
    };
    // The title says what approving as filed would create.
    summary = [
      buildImportSummary(
        applyGraphDispositions(operations ?? [], dispositions),
        input.items.map((i) => i.path),
        { matchedByName: identities?.matchedByName ?? 0 }
      ),
      reimport ? describeReimport(reimport.summary) : "",
      nameText ? describeNameMatchedText(nameText) : "",
      describeLeftAlone(leftAlone),
    ]
      .filter(Boolean)
      .join(", ");
    // A re-run in which every file is unchanged, or changed only where it
    // cannot be written (a conflict, a document body), has nothing to file:
    // like a preview, no proposal, no session, nothing staged, no operation.
    const nothingChanged =
      reimport !== null &&
      !reimport.filesSomething &&
      !(operations ?? []).some(
        (op) =>
          (op.op === "create_entity" && !op.existingEntityId) ||
          op.op === "update_entity"
      );
    if (nothingChanged) operations = [];
    const ops = operations ?? [];
    const filesNothing = input.previewOnly === true || nothingChanged;

    // A table the planner could not type is said in the title the reviewer
    // reads, not only in a log line.
    const degradedReason =
      csvPlanFailures.length > 0
        ? csvPlanFailures.length === 1 && input.items.length === 1
          ? csvPlanFailures[0]!.reason
          : csvPlanFailures.map((f) => `${f.path}: ${f.reason}`).join("; ")
        : null;
    if (degradedReason) {
      summary = `${summary} — degraded, rows filed as notes: ${degradedReason}`;
    }

    // Attach to a session so this import's proposals + produced entities group
    // under one goal. Reuse the supplied session, else (workspace-scoped only —
    // focusSessions.create requires a workspaceId) create an `Import …` session.
    // Best-effort: a session hiccup must never fail the import.
    // previewOnly dry-runs: do not mint sessions either (no durable side effects).
    // Phase 1 — only a handle the caller OWNS, never a mint. Placement may read
    // it; the run's session is settled after the duplicate lookup below, so a
    // re-sent analyze reuses its PRIOR room instead of minting an empty one.
    let sessionResolution = filesNothing
      ? null
      : await resolveImportSession(this.ctx, input, tablePlan, { mint: false });
    let sessionId = sessionResolution
      ? sessionResolution.sessionId
      : (input.sessionId ?? this.ctx.sessionId ?? null);
    // Thread minted/passed session onto orchestrator so a same-instance apply
    // (or apply that reuses this.ctx) stamps produced-links correctly.
    if (sessionId) this.ctx.sessionId = sessionId;

    // Homes / placement (Wave 1.5):
    // - Multi-home graphs (per-op targetWorkspaceIds already diverge, or mix of
    //   pod-wide + pins): leave per-op homes alone; file the proposal row under
    //   majority workspace when every entity is pinned, else null (preserve
    //   pod-wide ambient so apply doesn't re-home unpinned ops).
    // - Single-home / all pod-wide with no explicit lens: resolveGraphPlacement,
    //   then stamp the resolved workspace onto unpinned create_entity ops so
    //   apply's multi-home materialize path is consistent with the proposal.
    // Each item's own home first (`./import/item-homes.ts`): its named
    // workspace, else a folder matching a space when the run names none.
    const getEntityScope = (slug: string, ws: string) =>
      new ProfileResolutionService(db).getEntityScope(slug, ws);
    const placement = await placeImportItems({
      operations: ops,
      items,
      refs: itemRefs,
      runWorkspaceId: workspaceId,
      reachable: availableWorkspaces,
      getEntityScope,
    });
    let homes = computeImportHomes(ops);
    if (placement.placedRunSpace) {
      workspaceId = placement.placedRunSpace;
      this.ctx.workspaceId = workspaceId;
    } else if (workspaceId === null) {
      if (homes.multiHome) {
        workspaceId =
          homes.podWide > 0 ? null : majorityWorkspaceFromHomes(homes);
      } else if (placement.placedRunSpace === undefined) {
        // Items placed by the caller are never re-placed by an ontology guess.
        const placed = await this.resolveGraphPlacement(ops, sessionId);
        if (placed) {
          workspaceId = placed;
          this.ctx.workspaceId = placed;
          // Scope-aware stamp: workspace-scoped kinds only. Pod identity
          // (person/company/knowledge…) stays unpinned — same rule as capture.
          const scopeService = new ProfileResolutionService(db);
          await stampScopeAwareHomesOnOps(ops, placed, (slug) =>
            scopeService.getEntityScope(slug, placed)
          );
          homes = computeImportHomes(ops);
        }
      }
    }

    // A key limited to spaces files only what its grant allows, each record
    // checked where it lands and every unplaced item refused by its path,
    // before anything durable (session, intake, proposal) is written:
    // approving the import applies it as the person (c54ff30e, 1ca54306).
    // A key limited to spaces never files a run with no space: its run (the
    // session, the proposal) lands in the space most of its items do.
    const fencedRunSpace = await fenceImportPlacement(ops, {
      workspaceId: workspaceId ?? null,
      projectId: this.ctx.projectId ?? null,
      placement,
      getEntityScope,
    });
    if (fencedRunSpace !== (workspaceId ?? null)) {
      workspaceId = fencedRunSpace;
      this.ctx.workspaceId = fencedRunSpace;
    }
    homes = computeImportHomes(ops);
    if (aiFallback) stats = { ...stats, aiFallback };
    const integrity = measureImportIntegrity({
      items,
      refOfItem: (i) => itemRefs[i],
      ...(runFolds
        ? {
            foldedInto: runFolds.foldedInto,
            linkedByName: runFolds.linkedByName,
            ...(nameText
              ? {
                  linkedSameText: nameText.same,
                  proposedUpdates: nameText.proposed,
                }
              : {}),
          }
        : {}),
      rawPaths: input.rawPaths ?? input.items.map((it) => it.path),
      knownPaths: [...(root?.known.values() ?? [])].map((k) => k.path),
    });
    stats = { ...stats, integrity };

    const quality = buildImportQualityReport({
      operations: ops,
      homes,
      stats,
      corpusMap: corpusMapSummary,
      itemCount: input.items.length,
      runWorkspaceId: workspaceId,
      aiStructured: input.aiStructure === true,
      integrity,
      fileRefs: new Set(itemRefs.filter(Boolean)),
      // Every drawn record made, merged or listed; a run with nothing to file
      // has no rows to count.
      ...(drawnRecordRefs && !nothingChanged
        ? {
            drawn: {
              refs: drawnRecordRefs,
              mergedRows: [
                ...(runFolds?.foldedInto.keys() ?? []),
                ...matched.mergedRows,
              ],
            },
          }
        : {}),
    });

    // Dry-run / previewOnly: return the full graph + quality without filing a
    // durable proposal. Dogfood showed every --dry-run left a pending
    // import.graph clone in the inbox (TrailMate × N).
    let proposalId: string | null = null;
    let deduplicated = false;
    // IDEMPOTENCY: identical graph already proposed by THIS user → hand back the
    // existing proposal rather than a clone. `deduplicated: true` keeps that
    // honest at the caller. previewOnly files nothing, so it needs no lookup.
    // An AI-read run is keyed by what it read, not by what the model made.
    const inputKey =
      mode === "deep"
        ? importInputKey({
            workspaceId: workspaceId ?? null,
            projectId: this.ctx.projectId ?? null,
            source: input.source,
            items: input.items as ReadonlyArray<{
              path?: string;
              content?: string;
            }>,
            engine: input.engine,
          })
        : null;
    const priorProposal = filesNothing
      ? null
      : await findPriorImportGraphProposal({
          userId,
          workspaceId: workspaceId ?? null,
          projectId: this.ctx.projectId ?? null,
          operations: ops,
          inputKey,
          ...(input.idempotencyNamespace
            ? { idempotencyNamespace: input.idempotencyNamespace }
            : {}),
        });
    if (sessionResolution && !sessionResolution.sessionId) {
      sessionResolution = await this.settleRunSession(
        input,
        tablePlan,
        priorProposal,
        sessionResolution
      );
      sessionId = sessionResolution.sessionId;
      if (sessionId) this.ctx.sessionId = sessionId;
    }
    // The run's inputs as source documents + its manifest — staged BEFORE the
    // proposal so it names them (`data.sourceDocumentIds`). previewOnly files
    // nothing durable, so it records nothing either; a deduplicated analyze
    // already recorded them on the prior run.
    // An unchanged file of a re-run is not staged again: its entity already
    // names the document an earlier run staged.
    const unchangedPaths = reimport?.unchangedPaths;
    const stagedItems = unchangedPaths
      ? input.items.filter((it) => !unchangedPaths.has(it.path))
      : input.items;
    const intake =
      sessionResolution && !priorProposal
        ? await recordImportIntake({
            database: db,
            userId,
            workspaceId: workspaceId ?? null,
            sessionId,
            source: input.source,
            // Each item's source is staged in its own home (else the run's).
            items: withStagingHomes(stagedItems, placement),
            run: {
              guidelines: importContext.guidelines,
              guidelineStatus: importContext.guidelineStatus,
              ...importRunFacts(
                mode,
                // A CSV table plan is a model call too: the run is not "deterministic".
                input.aiStructure === true || tablePlan !== null,
                deepStructureMeta
              ),
            },
          })
        : null;
    // Each entity created or updated from a file names the source document it
    // was read from (`importSourceDocumentId`). Not part of the dedup key.
    // A record drawn out of a note names that note's file too, so it links to
    // the ONE document that produced it (`writeProducedEdges`).
    const documentFileByRef = new Map([...recordFileByRef, ...fileByRef]);
    if (intake?.sourceDocumentIdByPath && documentFileByRef.size > 0) {
      stampImportSourceDocuments(
        ops,
        documentFileByRef,
        intake.sourceDocumentIdByPath
      ).forEach((op, i) => {
        ops[i] = op;
      });
    }
    if (filesNothing) {
      logger.info(
        {
          userId,
          workspaceId,
          source: input.source,
          mode,
          sessionId,
          previewOnly: input.previewOnly === true,
          ...(reimport ? { reimport: describeReimport(reimport.summary) } : {}),
          qualityScore: quality.score,
          ...statsForLog(stats),
        },
        input.previewOnly === true
          ? "import.analyze previewOnly (no proposal)"
          : "import.analyze: every file unchanged since the last run (no proposal)"
      );
    } else if (priorProposal) {
      proposalId = priorProposal.id;
      deduplicated = true;
      logger.info(
        { userId, workspaceId, source: input.source, mode, proposalId },
        "import.analyze: identical graph already proposed — returning prior"
      );
    } else {
      const targetId = randomUUID();
      const actingAgentUserId = agentUserIdOf(this.ctx.trpcCtx);
      const { proposal: created } = await createEventBackedProposal({
        userId,
        workspaceId,
        targetType: "entity",
        targetId,
        proposalType: "capture.graph",
        action: "create",
        // `events.source` is the door (`EVENT_SOURCES`); the import format
        // rides in the proposal data.
        source: "api",
        // The title names what approving it creates; the quality line is the
        // body (`data.quality`), never the title (live 0728053b, 2026-10-22).
        summary,
        // The acting AGENT, when an agent key drove the analyze — same reader
        // the run room's origin uses. Without it an agent's import filed an
        // unattributed proposal (agentUserId null), which also skipped the
        // agent dedup peek. A human caller has none and stays unattributed.
        ...(actingAgentUserId ? { agentUserId: actingAgentUserId } : {}),
        sessionId: sessionId ?? null,
        data: {
          ...buildImportGraphProposalData({
            ...(intake ? { sourceDocumentIds: intake.sourceDocumentIds } : {}),
            operations: ops,
            source: input.source,
            sourceId: targetId,
            workspaceId: workspaceId ?? null,
            projectId: this.ctx.projectId ?? null,
            inputKey,
            ...(input.sourceRootId ? { sourceRootId: input.sourceRootId } : {}),
            ...(input.idempotencyNamespace
              ? { idempotencyNamespace: input.idempotencyNamespace }
              : {}),
            quality,
            homes,
            corpusMap: corpusMapSummary,
            ...(vault.structure ? { vaultStructure: vault.structure } : {}),
            ...(stats.changedBy
              ? { changedBy: stats.changedBy as ImportChangedBy }
              : {}),
            ...(Object.keys(dispositions).length > 0 ? { dispositions } : {}),
            leftOut: {
              folded: stats.extractedFolded as ImportFoldedRecord[] | undefined,
              noteRefByFile: noteRefByFile(items, (i) => {
                const ref = itemRefs[i];
                return ref && (runFolds?.foldedInto.get(ref) ?? ref);
              }),
              documentIdByPath: intake?.sourceDocumentIdByPath,
            },
            ...(identities ? { identities } : {}),
            ...(reimport ? { reimport: reimport.summary } : {}),
            ...(Object.keys(proposedIdentityResolutionByRef).length > 0
              ? { proposedIdentityResolutionByRef }
              : {}),
          }),
          ...(input.connectionSync
            ? {
                connectionSync: {
                  ...input.connectionSync,
                  keepSyncing: false,
                  kindByRef: {},
                },
              }
            : {}),
        },
      });
      proposalId = (created as { id?: string })?.id ?? null;
      // A re-run of a source root while its earlier proposal still waits
      // replaces it: one live proposal per root (finding d7f3d867).
      if (proposalId && input.sourceRootId) {
        await this.supersedePendingOfSourceRoot(
          input.sourceRootId,
          workspaceId ?? null,
          proposalId
        );
      }
      // The run waits for review now (its Import playbook stage).
      if (proposalId && sessionId) {
        const { moveImportRunStage } = await import("./import/run-stage.js");
        await moveImportRunStage({
          sessionId,
          userId,
          toStage: "review",
          agentUserId: actingAgentUserId,
        });
      }
      logger.info(
        {
          userId,
          workspaceId,
          source: input.source,
          mode,
          proposalId,
          sessionId,
          droppedReferences,
          aiTyped,
          multiHome: homes.multiHome,
          qualityScore: quality.score,
          ...statsForLog(stats),
        },
        "import.analyze"
      );
    }
    return {
      workspaceId,
      source: input.source,
      mode,
      proposalId,
      /** True when `proposalId` is a PRIOR proposal returned by idempotency. */
      deduplicated,
      sessionId: sessionId ?? null,
      ...(sessionResolution
        ? {
            sessionSource: sessionResolution.sessionSource,
            requestedSessionIgnored: sessionResolution.requestedSessionIgnored,
            ...(sessionResolution.error
              ? { sessionError: sessionResolution.error }
              : {}),
          }
        : {}),
      ...(intake ? { intake: withoutDocumentMap(intake) } : {}),
      tablePlan,
      ...(identities ? { identities } : {}),
      ...(reimport ? { reimport: reimport.summary } : {}),
      ...(degradedReason
        ? { degraded: true as const, degradedReason, csvPlanFailures }
        : {}),
      ...(csvRowsSkipped > 0
        ? {
            skippedRows: {
              count: csvRowsSkipped,
              reason: CSV_ROWS_SKIPPED_REASON,
            },
          }
        : {}),
      operations: ops,
      summary,
      stats,
      droppedReferences,
      aiTyped,
      homes,
      quality,
    };
  }

  /**
   * Materialize the import graph the user confirmed — N entities + linked
   * documents + M relations, workspace-scoped. Ops SSOT is the analyze-time
   * proposal when `proposalId` is set (HITL: preview = commit); otherwise the
   * client-echoed operations. Same "human UI action = direct write" rule as
   * REST /import/apply; reuses the composite materializer approve uses.
   */
  async apply(input: ImportApplyInput) {
    // D7 — ONE governed door. An apply that names its analyze-time proposal is
    // an approval of that proposal, so it goes through `applyProposalApproval`
    // exactly as approving it from the inbox does (authority, dispositions,
    // property reconciliation, lineage, record, status, telemetry). Only a
    // proposal-less apply (client-echoed ops, back-compat) stays direct.
    if (input.proposalId) {
      const governed = await this.applyThroughApproval(input.proposalId, input);
      if (governed) return governed;
    }
    const { workspaceId, userId, trpcCtx } = this.ctx;

    // HITL SSOT: prefer proposal.data.operations over client-supplied ops.
    const operations = await resolveApplyOperations(input);

    // Thread the import's session onto the entity-create ctx: entities.create
    // reads ctx.sessionId to (a) write the `session --produced--> entity` link
    // and (b) stamp sessionId on the entity-create side-effect so the playbook
    // automation matcher fires this session's `member_of` automations. Without
    // it, import-materialized entities have no session and playbook automations
    // never run for them.
    const callerCtx = {
      ...trpcCtx,
      workspaceId,
      userId,
      sessionId: this.ctx.sessionId ?? null,
      // An import files only into the projects its ops name, never into the
      // run session's (inherited) project (`Context.projectPlacementExplicitOnly`).
      projectPlacementExplicitOnly: true as const,
      // LINEAGE: the analyze-time proposal authorizes every row this apply
      // writes — `entities.source_proposal_id` / `relations.source_proposal_id`
      // / `events.proposal_id` name it, which is what lets revert tell this
      // import's rows from anyone else's. The row exists (resolveApplyOperations
      // just read it as PENDING), so the foreign key holds.
      ...(input.proposalId ? { governanceProposalId: input.proposalId } : {}),
    };
    const entityCaller = regularEntitiesRouter.createCaller(callerCtx as never);
    const relationCaller = relationsRouter.createCaller(callerCtx as never);

    const idempotencyKey = resolveImportIdempotencyKey({
      ...input,
      operations,
    });

    // Scope-aware homes before materialize: process kinds pin to the graph
    // home (explicit lens or ontology); pod identity stays unpinned. Never
    // blanket workspaceScoped — that re-prisons person/company/knowledge.
    if (workspaceId) {
      const scopeService = new ProfileResolutionService(db);
      await stampScopeAwareHomesOnOps(operations, workspaceId, (slug) =>
        scopeService.getEntityScope(slug, workspaceId)
      );
    }

    const applied = await materializeCompositeGraph(
      operations,
      entityCaller,
      relationCaller,
      (err, type) =>
        logger.warn({ err, type }, "import.apply: relation create failed"),
      {
        // Rule Loop callers — the SAME three canonical doors proposal approval
        // wires. Without them a config op in an imported graph would be
        // silently dropped on this direct-apply path while the identical graph
        // materialized it on the approval path.
        ...buildRuleLoopCallers({
          database: db,
          userId,
          workspaceId: workspaceId ?? null,
          auditSource: "rule_loop_import_apply",
          // A proposal-less apply writes now: no person reviewed it, so an
          // agent caller's skills are born unapproved.
          skillAuthor: {
            agentUserId: agentUserIdOf(trpcCtx),
            personApproved: false,
          },
        }),
        // Per-op targetWorkspaceId only (parity with capture auto-apply +
        // composite approve). Do NOT blanket workspaceScoped.
        // U1: always key materialize so retries link instead of duplicating.
        idempotency: makeExternalLinkIdempotency(db, {
          // userId-scoped so the global (provider, externalId) index can
          // never collide across tenants.
          namespace: `${this.ctx.userId}:${idempotencyKey}`,
          provider: "import",
          userId: this.ctx.userId,
          // Rows this apply writes carry the analyze proposal as lineage, so a
          // retry's hit on one of them is this import's own creation.
          ...(input.proposalId ? { sourceProposalId: input.proposalId } : {}),
        }),
      }
    );
    const {
      created,
      linked,
      entities: materialized,
      relationsFailed,
    } = applied;

    // Project membership (lens-context): file imported entities into the active
    // project. Import materializes directly (the proposal is a record), so the
    // membership write lands here — the project mirror of `workspaceScoped`.
    // Skips entities materialize already filed via op.projectId.
    await stampProjectMembership(this.ctx, materialized);

    // Close the analyze-time proposal row (PENDING → APPROVED). Best-effort —
    // materialize already succeeded; a close failure must never fail the import.
    await closeImportProposalOnApply(
      input.proposalId,
      userId,
      buildMaterializedRecord(applied)
    );

    // HITL: suggest useful views from the imported profile mix. Best-effort —
    // never fails the import; human reviews proposals in the proposal UI.
    // Skip when nothing new was created (idempotent re-apply must not spam views).
    const viewProposalIds = await suggestViewsFromImportGraph(
      this.ctx,
      operations,
      { createdCount: created }
    );

    logger.info(
      {
        userId,
        workspaceId,
        source: input.source,
        created,
        linked,
        viewProposalIds,
      },
      "import.apply materialized"
    );
    return {
      workspaceId,
      source: input.source,
      created,
      linked,
      // Edges that did not land (each fails alone after its entities exist).
      ...(relationsFailed.length > 0 ? { relationsFailed } : {}),
      ...(viewProposalIds.length > 0 ? { viewProposalIds } : {}),
    };
  }

  /**
   * The caller's proposal of the same READ (`importInputKey`: the same files
   * with the same text, in this space), before any model call. The filing's
   * own lookup is the same key, read again after placement.
   */
  private async priorProposalOfRead(
    input: ImportAnalyzeInput,
    workspaceId: string | null
  ) {
    const inputKey = importInputKey({
      workspaceId,
      projectId: this.ctx.projectId ?? null,
      source: input.source,
      items: input.items as ReadonlyArray<{ path?: string; content?: string }>,
      engine: input.engine,
    });
    return findPriorImportGraphProposal({
      userId: this.ctx.userId,
      workspaceId,
      projectId: this.ctx.projectId ?? null,
      operations: [],
      inputKey,
      ...(input.idempotencyNamespace
        ? { idempotencyNamespace: input.idempotencyNamespace }
        : {}),
    });
  }

  /**
   * One live proposal per source root (finding d7f3d867, round 16: a re-run
   * after one note was edited filed a second full proposal for the same 12
   * files while the first still waited; approving both doubled every drawn
   * record). The run that files a new proposal of the root ends the caller's
   * earlier PENDING ones of that root in the same space: withdrawn as
   * `superseded`, naming the new one, through the ONE withdraw door
   * (`withdrawOwnProposal`, whose author rule decides: an earlier proposal
   * filed by another agent or by the person themselves stays, listed in
   * `notWithdrawn`). Supersede, not revise: the revise door edits one
   * proposal's operations in place under its own session, while a re-run is
   * a new run with its own room, staged sources and quality report. Filed
   * first, ended after, so the person never sees the root with nothing to
   * review. Never throws: the new proposal already stands.
   */
  private async supersedePendingOfSourceRoot(
    sourceRootId: string,
    workspaceId: string | null,
    proposalId: string
  ): Promise<SupersededPending> {
    const out: SupersededPending = { withdrawn: [], notWithdrawn: [] };
    let earlier: Array<{ id: string }> = [];
    try {
      earlier = await findPendingImportsOfSourceRoot(db, {
        userId: this.ctx.userId,
        sourceRootId,
        workspaceId,
        excludeId: proposalId,
      });
    } catch (err) {
      logger.warn(
        { err, proposalId, sourceRootId },
        "import: earlier proposals of this source root not read; none replaced"
      );
      return out;
    }
    if (earlier.length === 0) return out;
    const { withdrawOwnProposal } = await import("../routers/proposals.js");
    // The acting agent, when an agent key drove this run: the withdraw door
    // matches it against each earlier proposal's author.
    const actingAgentUserId = agentUserIdOf(this.ctx.trpcCtx);
    const caller = {
      userId: this.ctx.userId,
      ...(actingAgentUserId ? { agentUserId: actingAgentUserId } : {}),
    };
    for (const { id } of earlier) {
      try {
        await withdrawOwnProposal(caller, id, {
          reason: "superseded",
          supersededBy: proposalId,
        });
        out.withdrawn.push(id);
      } catch (err) {
        out.notWithdrawn.push({
          proposalId: id,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }
    logger.info(
      { proposalId, sourceRootId, ...out },
      "import: earlier pending proposals of this source root replaced"
    );
    return out;
  }

  /**
   * Settle an analyze run's session AFTER the duplicate lookup, when phase 1
   * found no verified handle:
   *  - a PRIOR identical proposal → its session (owner-checked), or NONE when it
   *    had none — never a fresh empty room for a proposal that already exists;
   *  - otherwise the full ladder (playbook → minted intake session).
   */
  private async settleRunSession(
    input: ImportAnalyzeInput,
    tablePlan: CsvTablePlan | null,
    prior: { sessionId: string | null } | null,
    phase1: { requestedSessionIgnored: boolean }
  ): Promise<Awaited<ReturnType<typeof resolveImportSession>>> {
    if (prior) {
      if (prior.sessionId) {
        const { resolveVerifiedSessionId } =
          await import("../routers/hub-protocol/_middleware/session.js");
        const owned = await resolveVerifiedSessionId(
          this.ctx.userId,
          null,
          prior.sessionId
        );
        if (owned) {
          return {
            sessionId: owned,
            sessionSource: "prior",
            requestedSessionIgnored: phase1.requestedSessionIgnored,
          };
        }
      }
      return {
        sessionId: null,
        sessionSource: "none",
        requestedSessionIgnored: phase1.requestedSessionIgnored,
      };
    }
    return resolveImportSession(this.ctx, input, tablePlan);
  }

  /**
   * `apply` through the governed approval door. Returns null only when the
   * stored proposal carries no operations (back-compat: the direct path then
   * uses the client-echoed ops). The session is the PROPOSAL's (verified when
   * analyze filed it) — never the request's raw `sessionId`.
   */
  private async applyThroughApproval(
    proposalId: string,
    input: ImportApplyInput
  ) {
    const { userId } = this.ctx;
    // ONE answer for "does not exist", "is not an import", and "not yours to
    // approve" — decided BEFORE anything about the row (status, ops) is said, so
    // the door is no oracle for other users' proposal ids or states.
    const notFound = () =>
      new TRPCError({
        code: "BAD_REQUEST",
        message: `Import proposal ${proposalId} not found`,
      });
    const proposal = await db.query.proposals.findFirst({
      where: eq(proposals.id, proposalId),
    });
    if (
      !proposal ||
      proposal.proposalType !== "capture.graph" ||
      isAnothersPersonalRequest(proposal, userId)
    ) {
      throw notFound();
    }
    // The approve door's own authority check — this IS an approval. The acting
    // principal is the AGENT when an agent key drove the call: approval is the
    // human step, and `computeCanReviewApproval` refuses an agent principal.
    const actingAgentUserId =
      (this.ctx.trpcCtx as { agentUserId?: string | null }).agentUserId ?? null;
    const { computeCanReviewApproval } =
      await import("../routers/proposals/review-authority.js");
    const { rosterReadFor } = await import("../access/session-visibility.js");
    const { allowed } = await computeCanReviewApproval({
      proposal,
      userId: actingAgentUserId ?? userId,
      purpose: "approve",
      roster: rosterReadFor(
        this.ctx.trpcCtx as {
          agentUserId?: string | null;
          isHubProtocol?: boolean;
        }
      ),
    });
    if (!allowed) throw notFound();

    // Same HITL gate as `resolveApplyOperations`: only a PENDING analyze
    // proposal may be applied (re-applying re-filed view suggestions).
    if (proposal.status !== ProposalStatus.PENDING) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `Import proposal ${proposalId} is not pending (status: ${proposal.status})`,
      });
    }
    const stored = proposal.data as { operations?: unknown } | null;
    const operations = Array.isArray(stored?.operations)
      ? (stored!.operations as CompositeProposalOperation[])
      : [];
    if (operations.length === 0) return null;

    const { applyProposalApproval } =
      await import("../routers/proposals/apply-approval.js");
    const result = (await applyProposalApproval({
      proposal,
      userId,
      input: { proposalId },
      ctx: this.ctx.trpcCtx as never,
    })) as { created?: number; linked?: number; relationsFailed?: unknown[] };

    // The approval stamped the record; read the created ids back from it for
    // the import's active project lens (the approval files only the
    // proposal's own project / session placement).
    const after = await db.query.proposals.findFirst({
      where: eq(proposals.id, proposalId),
      columns: { data: true },
    });
    const entityIds =
      (after?.data as { materialized?: { entityIds?: string[] } } | null)
        ?.materialized?.entityIds ?? [];
    await stampProjectMembership(
      this.ctx,
      entityIds.map((entityId) => ({ entityId }))
    );

    if (proposal.sessionId) {
      try {
        const { recordSessionRunManifest } =
          await import("./intake/record-session-run-manifest.js");
        const { approvalIdempotencyNamespace } =
          await import("./proposals/approval-idempotency.js");
        await recordSessionRunManifest({
          sessionId: proposal.sessionId,
          userId,
          patch: {
            idempotencyNamespace: approvalIdempotencyNamespace(
              userId,
              proposalId
            ),
          },
        });
      } catch (err) {
        logger.warn(
          { err, proposalId, sessionId: proposal.sessionId },
          "import.apply: run manifest namespace not recorded (import preserved)"
        );
      }
    }

    const created = result.created ?? 0;
    const viewProposalIds = await suggestViewsFromImportGraph(
      this.ctx,
      operations,
      { createdCount: created }
    );
    logger.info(
      { userId, proposalId, created, linked: result.linked ?? 0 },
      "import.apply materialized through the governed approval door"
    );
    return {
      workspaceId: proposal.workspaceId ?? null,
      source: input.source,
      created,
      linked: result.linked ?? 0,
      ...(result.relationsFailed?.length
        ? { relationsFailed: result.relationsFailed }
        : {}),
      ...(viewProposalIds.length > 0 ? { viewProposalIds } : {}),
      proposalId,
      sessionId: proposal.sessionId ?? null,
      governed: true as const,
    };
  }

  /**
   * No-cap, quality-preserving large analyze. Mirrors `analyze()` (deep prose
   * structuring → ONE governed `import.graph` proposal) but CHUNKS the items so
   * an arbitrarily large corpus never blows the per-call ceilings — WITHOUT
   * losing the cross-note dedup that makes the import a single graph.
   *
   * The trick: `deepStructureImportItems` only dedups within its own call. Here a
   * single `SharedGraphResolver` lives ACROSS chunks, so a person named in chunk
   * 1 and chunk 5 resolves to ONE entity (chunk 5 links to chunk 1's creation
   * instead of re-creating). After each chunk we `registerCreated` every
   * create_entity op and feed the accumulated names forward as the next chunk's
   * `existingEntityNames` hint.
   *
   * Returns the same shape family as `analyze()`: one proposal id + the merged
   * operations + summary/stats. Prose-only (deep path); structured sources should
   * keep using `analyze()` where 1 row = 1 entity is already correct.
   */
  async analyzeLarge(rawInput: ImportAnalyzeInput, opts?: LargeImportOpts) {
    const input = withNfcPaths(rawInput);
    // Deterministic unless the caller opted in (D4). The chunked deep path
    // below exists to keep cross-chunk dedup ACROSS model calls; with no model
    // call there is nothing to chunk, so the deterministic run is `analyze()`'s
    // own (same session, staging, idempotency and proposal contract).
    if (input.aiStructure !== true) {
      return this.analyze({ ...input, aiStructure: false });
    }
    // A CSV is a TABLE: its model call is the one table plan per file schema,
    // which `analyze()` makes. The chunked path below reads every item as prose
    // (one model call per ROW) and never builds a table plan, so a contacts
    // export sent through the corpus door came back as notes.
    if (input.source === "csv") {
      return this.analyze(input);
    }
    let { workspaceId } = this.ctx;
    const { userId } = this.ctx;
    // The same files, read the same way, already wait for review: hand that
    // proposal back BEFORE the model reads anything (finding d7f3d867, round
    // 16: an unchanged re-run spent the AI on all 12 notes, 48 s, before the
    // filing found the duplicate). Same key as the filing's lookup below
    // (`importInputKey`: what is read, in the run's space); a run the
    // placement moves to another space is still caught there, after the read.
    if (input.previewOnly !== true) {
      const early = await this.priorProposalOfRead(input, workspaceId ?? null);
      // Only one still WAITING: an applied one (auto-approved) is the
      // baseline of the re-run below, which says "nothing changed" itself.
      if (early && early.status === ProposalStatus.PENDING) {
        logger.info(
          { userId, workspaceId, source: input.source, proposalId: early.id },
          "import.analyzeLarge: the same read already waits for review — returned before the AI read"
        );
        return {
          workspaceId,
          source: input.source,
          mode: "deep" as const,
          proposalId: early.id,
          /** True when `proposalId` is a PRIOR proposal returned by idempotency. */
          deduplicated: true,
          // The run room the caller holds; this run filed nothing in it.
          sessionId: input.sessionId ?? this.ctx.sessionId ?? null,
          operations: [] as CompositeProposalOperation[],
          summary: "",
          stats: {} as Record<string, unknown>,
          aiTyped: 0,
          // This run built no graph: its homes and quality are the prior
          // proposal's (`data.homes`, `data.quality`).
          homes: undefined,
          quality: undefined,
        };
      }
    }
    // Optional workspaceId for IS routing + the live-search resolver — a pod-wide
    // analyze (null) resolves the user-default service and an unscoped search.
    const wsId = workspaceId ?? undefined;
    const chunkSize = Math.max(1, opts?.analyzeChunkSize ?? ANALYZE_CHUNK_SIZE);
    const {
      availableProfiles,
      validSlugs,
      availableWorkspaces,
      validateEntity,
      availableRelationTypes,
      kindShapes,
    } = await this.resolveProfileHints();
    refuseItemWorkspacesOutsideReach(input.items, availableWorkspaces);
    let items = withNamedHomes(
      adaptItems(input.source as ImportAdapterSource, input.items),
      input.items
    );
    // Stable identity (wave 2), as in analyze(): read only NEW files; an
    // unchanged one has nothing to structure, a changed one updates its note
    // from the file (`changedFileNoteOps`).
    const allItems = items;
    const root = await this.readSourceRoot(input, items);
    if (root) items = ImportOrchestrator.newFilesOnly(items, root);

    // Phase 0 corpus map — ordering and counts only (same as analyze).
    const corpusMap = buildCorpusMap(
      items.map((it) => ({ pathSegments: it.path, title: it.title }))
    );
    items = orderItemsByCorpusMap(
      items.map((it) => ({ ...it, pathSegments: it.path })),
      corpusMap
    );

    let client: Awaited<
      ReturnType<typeof resolveIntelligenceService>
    >["client"];
    try {
      ({ client } = await resolveIntelligenceService({
        userId,
        workspaceId: wsId,
        capability: "default",
      }));
    } catch (e) {
      // No AI to read with: the run is read deterministically (every file,
      // each one note), and says why, instead of failing the whole import.
      logger.warn(
        { e, userId },
        "import.analyzeLarge: no intelligence service, reading deterministically"
      );
      return this.analyze({
        ...input,
        aiStructure: false,
        aiUnavailable: AI_UNAVAILABLE,
      });
    }
    // Same one assembler as analyze(); every chunk reads the same guidelines.
    const importContext = await assembleStructureContext({
      db,
      userId,
      workspaceId: wsId,
      sourceKind: `import:${input.source}`,
      entityKinds: [...validSlugs],
      instructions: [EXCERPT_INSTRUCTION],
    });
    let largeStructureMeta: StructureRunMeta | null | undefined;

    // ONE shared resolver across all chunks — wraps the live-search resolver and
    // adds earlier-chunk-created + memoized state (cross-chunk dedup).
    const shared = new SharedGraphResolver(
      makeGraphResolver(searchService, { userId, workspaceId: wsId })
    );

    const batchId = randomUUID();
    const operations: CompositeProposalOperation[] = [];
    const byType: Record<string, number> = {};
    let entityCount = 0;
    let relationCount = 0;
    let duplicatesMerged = 0;
    let aiLinksDropped = 0;
    let linkedToExisting = 0;
    let documentCount = 0;
    let degradedToNote = 0;
    const degradedByProfile: Record<string, number> = {};
    let sourceDocCount = 0;
    let itemsProcessed = 0;
    let itemsFailed = 0;
    const notStructured: string[] = [];
    const emptySkipped: string[] = [];
    let wikilinkLinksResolved = 0;
    let wikilinkLinksUnresolved = 0;
    const homesByWorkspace: Record<string, number> = {};
    // Each note and each record drawn out of one → the file it came from.
    const recordFileByRef = new Map<string, string>();
    const unanswered = new Set<string>();
    const extractedDropped = {
      "section-copy": 0,
      "no-own-content": 0,
      "over-note-cap": 0,
      "restates-note": 0,
      "section-limit": 0,
    };
    const extractedFolded: ImportFoldedRecord[] = [];
    let extractedDrawn = 0;
    const drawnRecordRefs = new Set<string>();
    const sectionRunnersUp = new Map<string, SectionRunnerUp[]>();
    let sectionCopiesRemoved = 0;
    let extractedWithoutExcerpt = 0;
    let extractedExcerptRejected = 0;
    let inventedFieldsDropped = 0;
    const kindCorrected: Record<string, number> = {};
    const changedBy: ImportChangedBy = {};
    // The units engine's counts and fallback, across chunks (plan 4ad38d8f).
    let unitsStats: UnitsEngineStats | undefined;
    let engineFallback: string | undefined;
    let unitsStopped: string | undefined;
    const notStructuredWhy: Record<string, string> = {};
    // One pin of the model and one engine decision for the whole import,
    // never one per chunk.
    const unitsRun = createUnitsRun();

    const totalChunks = Math.max(1, Math.ceil(items.length / chunkSize));
    // The pod's projects the model may file a note into, read once.
    const availableProjects = await readProjectsForModel(userId, workspaceId);
    for (let c = 0; c < totalChunks; c++) {
      const chunk = items.slice(c * chunkSize, (c + 1) * chunkSize);
      if (chunk.length === 0) continue;
      void emitImportFileProgress(
        {
          batchId,
          path: `chunk ${c + 1}/${totalChunks}`,
          index: c,
          total: totalChunks,
          status: "processing",
        },
        userId
      ).catch(() => {});

      const deep = await deepStructureImportItems(
        chunk,
        client,
        {
          availableProfiles,
          validSlugs,
          ...(kindShapes ? { kindShapes } : {}),
          availableWorkspaces,
          availableProjects,
          ...(availableRelationTypes ? { availableRelationTypes } : {}),
          runWorkspaceId: workspaceId,
          ...(input.engine ? { engine: input.engine } : {}),
          unitsRun,
          resolveExisting: (slug, title) => shared.resolveExisting(slug, title),
          seedExistingNames: shared.getExistingEntityNames(),
          validateEntity,
          ...(contextLeadFor(input.source)
            ? { contextLead: contextLeadFor(input.source) }
            : {}),
          ...(importContext.instructions
            ? { instructions: importContext.instructions }
            : {}),
        },
        { logger }
      );

      // Re-namespace this chunk's refs so they never collide with another
      // chunk's `e0`/`src0`/… and stay stable for the cross-chunk apply.
      const prefix = `c${c}_`;
      for (const ref of deep.unansweredNoteRefs ?? [])
        unanswered.add(`${prefix}${ref}`);
      for (const [ref, file] of deep.recordSourceFileByRef)
        recordFileByRef.set(`${prefix}${ref}`, file);
      for (const ref of deep.drawnRecordRefs ?? [])
        drawnRecordRefs.add(`${prefix}${ref}`);
      // Its held-aside runners-up, under the same namespace; each keeps its
      // fold entry, the one `extractedFolded` holds.
      for (const [ref, list] of deep.sectionRunnersUp ?? [])
        sectionRunnersUp.set(
          `${prefix}${ref}`,
          list.map((next) => ({
            ...next,
            operations: next.operations.map((op) =>
              op.op === "create_entity"
                ? { ...op, ref: op.ref ? `${prefix}${op.ref}` : undefined }
                : op.op === "create_relation"
                  ? {
                      ...op,
                      sourceRef: `${prefix}${op.sourceRef}`,
                      targetRef: `${prefix}${op.targetRef}`,
                    }
                  : op
            ),
            changedBy: Object.fromEntries(
              Object.entries(next.changedBy).map(([r, c]) => [
                `${prefix}${r}`,
                c,
              ])
            ),
          }))
        );
      chunk.forEach((it, k) => {
        if (it.sourceFile)
          recordFileByRef.set(`${prefix}src${k}`, it.sourceFile);
      });
      for (const op of deep.operations) {
        if (op.op === "create_entity") {
          const newRef = op.ref ? `${prefix}${op.ref}` : undefined;
          operations.push({ ...op, ref: newRef });
          // Feed every created (non-linked) entity into the shared resolver so
          // the NEXT chunk dedups against it. Linked ops already point at a real
          // id, so registering them would shadow the live entity needlessly.
          if (!op.existingEntityId && newRef)
            shared.registerCreated(
              op.profileSlug,
              op.title || "Untitled",
              newRef
            );
        } else if (op.op === "create_relation") {
          operations.push({
            ...op,
            sourceRef: `${prefix}${op.sourceRef}`,
            targetRef: `${prefix}${op.targetRef}`,
          });
        } else {
          // Rule Loop ops (create_skill / create_automation / create_rule) are
          // never produced by the import path; carry them through untouched
          // rather than mangling a ref shape they do not have.
          operations.push(op);
        }
      }

      largeStructureMeta = mergeStructureRunMeta(
        largeStructureMeta,
        deep.structureMeta
      );
      entityCount += deep.stats.entityCount;
      relationCount += deep.stats.relationCount;
      duplicatesMerged += deep.stats.duplicatesMerged;
      aiLinksDropped += deep.stats.aiLinksDropped;
      linkedToExisting += deep.stats.linkedToExisting;
      documentCount += deep.stats.documentCount;
      degradedToNote += deep.stats.degradedToNote;
      for (const [t, n] of Object.entries(deep.stats.degradedByProfile ?? {}))
        degradedByProfile[t] = (degradedByProfile[t] ?? 0) + n;
      for (const [r, n] of Object.entries(deep.stats.extractedDropped))
        extractedDropped[r as keyof typeof extractedDropped] += n;
      extractedFolded.push(...(deep.stats.extractedFolded ?? []));
      extractedDrawn += deep.stats.extractedDrawn ?? 0;
      sectionCopiesRemoved += deep.stats.sectionCopiesRemoved;
      extractedWithoutExcerpt += deep.stats.extractedWithoutExcerpt ?? 0;
      extractedExcerptRejected += deep.stats.extractedExcerptRejected ?? 0;
      inventedFieldsDropped += deep.stats.inventedFieldsDropped ?? 0;
      for (const [t, n] of Object.entries(deep.stats.kindCorrected))
        kindCorrected[t] = (kindCorrected[t] ?? 0) + n;
      unitsStats = mergeUnitsEngineStats(unitsStats, deep.stats.units);
      engineFallback = engineFallback ?? deep.stats.engineFallback;
      unitsStopped = unitsStopped ?? deep.stats.unitsStopped;
      Object.assign(notStructuredWhy, deep.stats.notStructuredWhy);
      // The chunk's refs are namespaced below: its changes follow them.
      for (const [ref, changes] of Object.entries(deep.stats.changedBy ?? {}))
        changedBy[`c${c}_${ref}`] = changes;
      sourceDocCount += deep.stats.sourceDocCount;
      itemsProcessed += deep.stats.itemsProcessed;
      itemsFailed += deep.stats.itemsFailed;
      notStructured.push(...deep.stats.notStructured);
      emptySkipped.push(...deep.stats.emptySkipped);
      wikilinkLinksResolved += deep.stats.wikilinkLinksResolved;
      wikilinkLinksUnresolved += deep.stats.wikilinkLinksUnresolved;
      for (const [t, n] of Object.entries(deep.stats.byType))
        byType[t] = (byType[t] ?? 0) + n;
      for (const [wid, n] of Object.entries(deep.stats.homesByWorkspace ?? {}))
        homesByWorkspace[wid] = (homesByWorkspace[wid] ?? 0) + n;

      void emitImportFileProgress(
        {
          batchId,
          path: `chunk ${c + 1}/${totalChunks}`,
          index: c,
          total: totalChunks,
          status: "done",
        },
        userId
      ).catch(() => {});
      await opts?.onChunk?.({
        chunk: c + 1,
        chunks: totalChunks,
        itemsProcessed,
        itemsFailed,
      });
    }

    // Folder-note hierarchy: item i's note is `c<chunk>_src<local i>` (refs
    // re-namespaced per chunk), present only when it had a body.
    const srcRefs = new Set(
      operations.flatMap((o) =>
        o.op === "create_entity" && o.ref ? [o.ref] : []
      )
    );
    // Who each row IS, as on every other path (`planRunIdentities`).
    const ids = await planRunIdentities(
      this.ctx,
      operations,
      new Map(
        items.flatMap((it, i) =>
          it.sourceFile
            ? [
                [
                  `c${Math.floor(i / chunkSize)}_src${i % chunkSize}`,
                  it.sourceFile,
                ] as const,
              ]
            : []
        )
      ),
      root ? fileHashesOf(input.items) : undefined,
      vaultSourceKey(input)
    );
    let baseIdentities = summarizeIdentities(ids.plan);
    const proposedIdentityResolutionByRef = ids.plan.identityResolutionByRef;
    operations.length = 0;
    operations.push(...ids.plan.operations);
    const folders = planFolderHandling(
      items,
      corpusMap,
      (i) => {
        const ref = `c${Math.floor(i / chunkSize)}_src${i % chunkSize}`;
        return srcRefs.has(ref) ? (ids.foldedInto.get(ref) ?? ref) : undefined;
      },
      { canBeFolderNote: folderNoteGate(ids) }
    );
    operations.push(...folders.operations);

    // The notes of the new files it read are keyed (`c<chunk>_src<i>`), and
    // every edge is settled against the re-run (see analyze()).
    let reimport: ReimportPlan | null = null;
    let fileByRef = new Map<string, string>();
    if (root) {
      const srcByPath = new Map<string, string>();
      items.forEach((it, i) => {
        if (it.sourceFile && !srcByPath.has(it.sourceFile)) {
          srcByPath.set(
            it.sourceFile,
            `c${Math.floor(i / chunkSize)}_src${i % chunkSize}`
          );
        }
      });
      const changed = ImportOrchestrator.changedFileNoteOps(
        allItems,
        root,
        input.relationType,
        validSlugs
      );
      for (const [path, ref] of changed.refByPath) srcByPath.set(path, ref);
      fileByRef = new Map([...srcByPath].map(([path, ref]) => [ref, path]));
      reimport = await this.planStableIdentity(
        root,
        [...operations, ...changed.ops],
        (path) => srcByPath.get(path),
        DEEP_CHANGED_REASON
      );
      reimport.summary = withIdentityMoves(reimport.summary, ids.plan.moved);
      const settled = settleReimportRelations(reimport.operations, reimport);
      operations.length = 0;
      for (const op of settled) operations.push(op);
    }
    const matched = await settleAgainstMatchedRecords(
      userId,
      [...operations],
      items.map((_, i) => `c${Math.floor(i / chunkSize)}_src${i % chunkSize}`),
      {
        changedBy,
        identityResolutionByRef: proposedIdentityResolutionByRef,
        identityPlan: ids.plan,
        runnersUp: sectionRunnersUp,
        folds: { extractedFolded, extractedDropped },
        fileOfRef: recordFileByRef,
        ...(unitsStats ? { units: true } : {}),
      },
      new Map([...fileByRef].filter(([ref]) => !unanswered.has(ref)))
    );
    operations.length = 0;
    for (const op of matched.operations) operations.push(op);
    if (reimport && matched.noLongerDrawn)
      reimport.summary = withNoLongerDrawn(
        reimport.summary,
        matched.noLongerDrawn
      );
    baseIdentities = matched.identities ?? baseIdentities;
    const vault = await ImportOrchestrator.withVaultStructure([...operations], {
      userId,
      source: input.source,
      items,
      refOfItem: (i) => `c${Math.floor(i / chunkSize)}_src${i % chunkSize}`,
      workspaceId,
      corpusMap,
      folderHandling: folders.corpusMap.folderHandling,
      sourceKey: input.sourceRootId ?? null,
    });
    operations.length = 0;
    for (const op of vault.operations) operations.push(op);
    const refOfLargeItem = (i: number) =>
      `c${Math.floor(i / chunkSize)}_src${i % chunkSize}`;
    // Name-matched notes with other text: an update of their record (see
    // analyze(), finding 58fee15d).
    const nameText = await readNameMatchedText(userId, {
      items,
      refOfItem: refOfLargeItem,
      linkedByNameTo: ids.linkedByNameTo,
      fileHashByPath: fileHashesOf(input.items),
    });
    for (const op of nameText.operations) operations.push(op);
    const identities = withTextUpdates(baseIdentities, nameText.rows);
    const dispositions = { ...vault.dispositions, ...nameText.dispositions };
    const nothingChanged =
      reimport !== null &&
      !reimport.filesSomething &&
      !operations.some(
        (op) =>
          (op.op === "create_entity" && !op.existingEntityId) ||
          op.op === "update_entity"
      );
    if (nothingChanged) operations.length = 0;
    const filesNothing = input.previewOnly === true || nothingChanged;
    const reimportLine = reimport ? describeReimport(reimport.summary) : "";
    const nameTextLine = describeNameMatchedText(nameText);
    const integrity = measureImportIntegrity({
      items,
      refOfItem: refOfLargeItem,
      foldedInto: ids.foldedInto,
      linkedByName: ids.linkedByName,
      linkedSameText: nameText.same,
      proposedUpdates: nameText.proposed,
      rawPaths: input.rawPaths ?? input.items.map((it) => it.path),
      knownPaths: [...(root?.known.values() ?? [])].map((k) => k.path),
    });
    const summary =
      buildImportSummary(
        applyGraphDispositions(operations, dispositions),
        input.items.map((i) => i.path),
        { matchedByName: identities.matchedByName }
      ) +
      (reimportLine ? `, ${reimportLine}` : "") +
      (nameTextLine ? `, ${nameTextLine}` : "");

    const stats = {
      itemsProcessed,
      itemsFailed,
      notStructured,
      emptySkipped,
      entityCount,
      relationCount,
      duplicatesMerged,
      aiLinksDropped,
      linkedToExisting,
      documentCount,
      degradedToNote,
      degradedByProfile,
      extractedDropped,
      extractedFolded,
      extractedDrawn,
      sectionCopiesRemoved,
      extractedWithoutExcerpt,
      extractedExcerptRejected,
      inventedFieldsDropped,
      kindCorrected,
      changedBy,
      ...(input.engine === "units" ? { importEngine: input.engine } : {}),
      ...(engineFallback ? { engineFallback } : {}),
      ...(unitsStopped ? { unitsStopped } : {}),
      ...(Object.keys(notStructuredWhy).length > 0 ? { notStructuredWhy } : {}),
      ...(unitsStats
        ? { units: unitsStats, unitsModel: unitsRun.pin.model ?? null }
        : {}),
      ...matched.stats,
      sourceDocCount,
      byType,
      wikilinkLinksResolved,
      wikilinkLinksUnresolved,
      homesByWorkspace,
      chunks: totalChunks,
      corpusMap: folders.corpusMap,
      integrity,
    };

    // Same session mint rules as analyze() (N≥2 / forceSession / playbook / pass-through).
    // previewOnly: no durable session mint.
    // Phase 1 — verified handle only; settled after the duplicate lookup (see analyze()).
    let sessionResolution = filesNothing
      ? null
      : await resolveImportSession(this.ctx, input, null, { mint: false });
    let sessionId = sessionResolution
      ? sessionResolution.sessionId
      : (input.sessionId ?? this.ctx.sessionId ?? null);
    if (sessionId) this.ctx.sessionId = sessionId;

    // Homes / placement — same rules as analyze() (see comment there). The
    // chunks' record refs are chunk-local, so no ref is placed here: each
    // item's records already carry its home (`resolveItemHome`); the item
    // homes still say where each source is staged.
    const getEntityScope = (slug: string, ws: string) =>
      new ProfileResolutionService(db).getEntityScope(slug, ws);
    const placement = await placeImportItems({
      operations,
      items,
      refs: [],
      runWorkspaceId: workspaceId,
      reachable: availableWorkspaces,
      getEntityScope,
    });
    let homes = computeImportHomes(operations);
    if (placement.placedRunSpace) {
      workspaceId = placement.placedRunSpace;
      this.ctx.workspaceId = workspaceId;
    } else if (workspaceId === null) {
      if (homes.multiHome) {
        workspaceId =
          homes.podWide > 0 ? null : majorityWorkspaceFromHomes(homes);
      } else if (placement.placedRunSpace === undefined) {
        const placed = await this.resolveGraphPlacement(operations, sessionId);
        if (placed) {
          workspaceId = placed;
          this.ctx.workspaceId = placed;
          const scopeService = new ProfileResolutionService(db);
          await stampScopeAwareHomesOnOps(operations, placed, (slug) =>
            scopeService.getEntityScope(slug, placed)
          );
          homes = computeImportHomes(operations);
        }
      }
    }

    // The same key fence as analyze(): this run is a corpus job's, under the
    // grant of the key that queued it (`import-corpus-job.ts`).
    const fencedRunSpace = await fenceImportPlacement(operations, {
      workspaceId: workspaceId ?? null,
      projectId: this.ctx.projectId ?? null,
      placement,
      getEntityScope,
    });
    if (fencedRunSpace !== (workspaceId ?? null)) {
      workspaceId = fencedRunSpace;
      this.ctx.workspaceId = fencedRunSpace;
    }
    homes = computeImportHomes(operations);

    const quality = buildImportQualityReport({
      operations,
      homes,
      stats,
      corpusMap: folders.corpusMap,
      itemCount: input.items.length,
      runWorkspaceId: workspaceId,
      aiStructured: input.aiStructure === true,
      integrity,
      fileRefs: new Set(items.map((_, i) => refOfLargeItem(i))),
      // Every drawn record made, merged or listed (see analyze()).
      ...(nothingChanged || extractedDrawn === 0
        ? {}
        : {
            drawn: {
              refs: drawnRecordRefs,
              mergedRows: [...ids.foldedInto.keys(), ...matched.mergedRows],
            },
          }),
    });

    let proposalId: string | null = null;
    let deduplicated = false;
    // The earlier proposals of this root this run replaced (and any it could not).
    let superseded: SupersededPending | null = null;
    // IDEMPOTENCY — same contract as analyze(); see the note there. The AI
    // read is keyed by what it read (`importInputKey`).
    const inputKey = importInputKey({
      workspaceId: workspaceId ?? null,
      projectId: this.ctx.projectId ?? null,
      source: input.source,
      items: input.items as ReadonlyArray<{ path?: string; content?: string }>,
      engine: input.engine,
    });
    const priorProposal = filesNothing
      ? null
      : await findPriorImportGraphProposal({
          userId,
          workspaceId: workspaceId ?? null,
          projectId: this.ctx.projectId ?? null,
          inputKey,
          operations,
          ...(input.idempotencyNamespace
            ? { idempotencyNamespace: input.idempotencyNamespace }
            : {}),
        });
    if (sessionResolution && !sessionResolution.sessionId) {
      sessionResolution = await this.settleRunSession(
        input,
        null,
        priorProposal,
        sessionResolution
      );
      sessionId = sessionResolution.sessionId;
      if (sessionId) this.ctx.sessionId = sessionId;
    }
    // Staged BEFORE the proposal so it names them — same contract as analyze().
    const unchangedPaths = reimport?.unchangedPaths;
    const stagedItems = unchangedPaths
      ? input.items.filter((it) => !unchangedPaths.has(it.path))
      : input.items;
    const intake =
      sessionResolution && !priorProposal
        ? await recordImportIntake({
            database: db,
            userId,
            workspaceId: workspaceId ?? null,
            sessionId,
            source: input.source,
            // Each item's source is staged in its own home (else the run's).
            items: withStagingHomes(stagedItems, placement),
            run: {
              guidelines: importContext.guidelines,
              guidelineStatus: importContext.guidelineStatus,
              ...importRunFacts("deep", input.aiStructure, largeStructureMeta),
            },
          })
        : null;
    // Each note and each record drawn out of one names its ONE file.
    const documentFileByRef = new Map([...recordFileByRef, ...fileByRef]);
    if (intake?.sourceDocumentIdByPath && documentFileByRef.size > 0) {
      const stamped = stampImportSourceDocuments(
        operations,
        documentFileByRef,
        intake.sourceDocumentIdByPath
      );
      stamped.forEach((op, i) => {
        operations[i] = op;
      });
    }
    if (filesNothing) {
      logger.info(
        {
          userId,
          workspaceId,
          qualityScore: quality.score,
          source: input.source,
          mode: "deep",
          previewOnly: input.previewOnly === true,
          ...(reimport ? { reimport: reimportLine } : {}),
          sessionId: sessionId ?? null,
          multiHome: homes.multiHome,
          ...statsForLog(stats),
        },
        "import.analyzeLarge previewOnly (no proposal)"
      );
    } else if (priorProposal) {
      proposalId = priorProposal.id;
      deduplicated = true;
      logger.info(
        { userId, workspaceId, source: input.source, mode: "deep", proposalId },
        "import.analyzeLarge: identical graph already proposed — returning prior"
      );
    } else {
      const actingAgentUserId = agentUserIdOf(this.ctx.trpcCtx);
      const { proposal: created } = await createEventBackedProposal({
        userId,
        workspaceId,
        targetType: "entity",
        targetId: batchId,
        proposalType: "capture.graph",
        action: "create",
        // `events.source` is the door (`EVENT_SOURCES`); the import format
        // rides in the proposal data.
        source: "api",
        // The title names what approving it creates; the quality line is the
        // body (`data.quality`), never the title (live 0728053b, 2026-10-22).
        summary,
        // The acting AGENT, when an agent key drove the analyze — same reader
        // the run room's origin uses. Without it an agent's import filed an
        // unattributed proposal (agentUserId null), which also skipped the
        // agent dedup peek. A human caller has none and stays unattributed.
        ...(actingAgentUserId ? { agentUserId: actingAgentUserId } : {}),
        sessionId: sessionId ?? null,
        data: buildImportGraphProposalData({
          ...(intake ? { sourceDocumentIds: intake.sourceDocumentIds } : {}),
          operations,
          source: input.source,
          sourceId: batchId,
          workspaceId: workspaceId ?? null,
          projectId: this.ctx.projectId ?? null,
          inputKey,
          ...(input.sourceRootId ? { sourceRootId: input.sourceRootId } : {}),
          ...(input.idempotencyNamespace
            ? { idempotencyNamespace: input.idempotencyNamespace }
            : {}),
          quality,
          homes,
          corpusMap: stats.corpusMap,
          ...(vault.structure ? { vaultStructure: vault.structure } : {}),
          ...(stats.changedBy
            ? { changedBy: stats.changedBy as ImportChangedBy }
            : {}),
          ...(Object.keys(dispositions).length > 0 ? { dispositions } : {}),
          leftOut: {
            folded: extractedFolded,
            noteRefByFile: noteRefByFile(items, (i) => {
              const ref = refOfLargeItem(i);
              return ids.foldedInto.get(ref) ?? ref;
            }),
            documentIdByPath: intake?.sourceDocumentIdByPath,
          },
          identities,
          ...(reimport ? { reimport: reimport.summary } : {}),
          ...(Object.keys(proposedIdentityResolutionByRef).length > 0
            ? { proposedIdentityResolutionByRef }
            : {}),
        }),
      });
      proposalId = (created as { id?: string })?.id ?? null;
      // A re-run of a source root while its earlier proposal still waits
      // replaces it: one live proposal per root (finding d7f3d867).
      if (proposalId && input.sourceRootId) {
        superseded = await this.supersedePendingOfSourceRoot(
          input.sourceRootId,
          workspaceId ?? null,
          proposalId
        );
      }
      // The run waits for review now (its Import playbook stage).
      if (proposalId && sessionId) {
        const { moveImportRunStage } = await import("./import/run-stage.js");
        await moveImportRunStage({
          sessionId,
          userId,
          toStage: "review",
          agentUserId: actingAgentUserId,
        });
      }
      logger.info(
        {
          userId,
          workspaceId,
          qualityScore: quality.score,
          source: input.source,
          mode: "deep",
          proposalId,
          sessionId: sessionId ?? null,
          multiHome: homes.multiHome,
          ...statsForLog(stats),
        },
        "import.analyzeLarge"
      );
    }

    return {
      workspaceId,
      source: input.source,
      mode: "deep" as const,
      proposalId,
      /** True when `proposalId` is a PRIOR proposal returned by idempotency. */
      deduplicated,
      ...(superseded && superseded.withdrawn.length > 0
        ? { superseded: superseded.withdrawn }
        : {}),
      ...(superseded && superseded.notWithdrawn.length > 0
        ? { supersedeRefused: superseded.notWithdrawn }
        : {}),
      sessionId: sessionId ?? null,
      ...(sessionResolution
        ? {
            sessionSource: sessionResolution.sessionSource,
            requestedSessionIgnored: sessionResolution.requestedSessionIgnored,
            ...(sessionResolution.error
              ? { sessionError: sessionResolution.error }
              : {}),
          }
        : {}),
      ...(intake ? { intake: withoutDocumentMap(intake) } : {}),
      ...(reimport ? { reimport: reimport.summary } : {}),
      operations,
      summary,
      stats,
      aiTyped: entityCount,
      homes,
      quality,
    };
  }

  async queueLinkedInContacts(contacts: LinkedInContactPayload[]) {
    // LinkedIn contacts import is workspace-bound (the router uses
    // workspaceProcedure) — unlike the reveal path it requires an active
    // workspace, so reject a pod-wide call rather than queue a null workspace.
    if (!this.ctx.workspaceId) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Workspace ID required for LinkedIn contacts import.",
      });
    }
    const jobId = await getBoss().send(LINKEDIN_BULK_IMPORT_QUEUE, {
      workspaceId: this.ctx.workspaceId,
      userId: this.ctx.userId,
      contacts,
      runId: randomUUID(),
      source: "linkedin_archive" satisfies ImportSource,
    });
    return { jobId, total: contacts.length, status: "queued" as const };
  }

  previewModeling(
    sampleRows: Array<Record<string, unknown>>,
    source: ImportSource
  ) {
    const keys = new Set<string>();
    for (const row of sampleRows.slice(0, 100)) {
      for (const key of Object.keys(row)) keys.add(key);
    }
    const lower = Array.from(keys).map((k) => k.toLowerCase());
    const looksLikeContacts =
      lower.some((k) => k.includes("email")) ||
      lower.some((k) => k.includes("phone")) ||
      lower.some((k) => k.includes("company"));

    const suggestions: ImportModelingSuggestion[] = looksLikeContacts
      ? [
          {
            profileSlug: "contact",
            profileLabel: "Contact",
            confidence: 0.82,
            suggestedProperties: Array.from(keys)
              .slice(0, 20)
              .map((key) => ({
                slug: key
                  .replace(/\s+/g, "_")
                  .toLowerCase()
                  .replace(/[^a-z0-9_]/g, ""),
                label: key,
                valueType: "string",
                reason: "Detected from imported column",
              })),
            suggestedViews: [
              {
                type: "table",
                title: "Imported Contacts",
                reason: "Best for tabular review",
              },
              {
                type: "kanban",
                title: "Contacts Pipeline",
                reason: "Useful for relationship stages",
              },
            ],
          },
        ]
      : [
          {
            profileSlug: "note",
            profileLabel: "Imported Note",
            confidence: 0.61,
            suggestedProperties: Array.from(keys)
              .slice(0, 20)
              .map((key) => ({
                slug: key
                  .replace(/\s+/g, "_")
                  .toLowerCase()
                  .replace(/[^a-z0-9_]/g, ""),
                label: key,
                valueType: "string",
              })),
            suggestedViews: [
              {
                type: "table",
                title: "Imported Data",
                reason: "General-purpose review",
              },
            ],
          },
        ];

    return {
      source,
      analyzedRows: sampleRows.length,
      suggestions,
    } satisfies {
      source: ImportSource;
      analyzedRows: number;
      suggestions: ImportModelingSuggestion[];
    };
  }

  finalizeRunResult(params: {
    runId: string;
    source: ImportSource;
    startedAt: string;
    finishedAt: string;
    summary: ImportRunResult["summary"];
    status: "completed" | "failed";
    errors: Array<{ path?: string; message: string }>;
  }): ImportRunResult {
    return {
      runId: params.runId,
      source: params.source,
      status: params.status,
      startedAt: params.startedAt,
      finishedAt: params.finishedAt,
      summary: params.summary,
      errors: params.errors,
    };
  }
}
