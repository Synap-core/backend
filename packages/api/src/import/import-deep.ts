/**
 * Deep structuring for prose imports.
 *
 * The canonical "decompose a note into a graph" path — the single source of
 * truth behind `ImportOrchestrator.analyze` / `analyzeLarge` (tRPC `import.*`,
 * the REST `/import/analyze` route and the corpus job) when the caller opts in
 * with `aiStructure: true` — import is deterministic by default. Where `aiEnrichImportItems` does shallow
 * 1-file→1-typed-entity classification (correct for csv/bookmark rows), this
 * runs each prose note through the Intelligence Service's multi-entity
 * `structure` extraction and MERGES the per-note results into one deduplicated
 * graph: N notes → M typed entities (project/task/company/decision/…), with
 * cross-note duplicates collapsed. The links are the ones the import states
 * (each record's note, the notes' own wikilinks), never the model's.
 *
 * Output is composite operations, directly consumable as a `data.operations`
 * payload for an `import.graph` proposal.
 */

import { createLogger } from "@synap-core/core";
import { shortenTitle } from "@synap-core/types/titles";
import type {
  CompositeCreateEntityOp,
  CompositeProposalOperation,
} from "@synap-core/types/proposals";
import { shouldMaterializeAsDocument } from "@synap-core/types/documents";
import {
  db,
  resolveIdentity,
  KnowledgeFormConflictError,
  completeKnowledgeClaim,
  moveMisnamedLifecycle,
  normalizeKnowledgeProperties,
} from "@synap/database";
import type { RoutingMemory } from "../services/routing-memory.js";
import type { EntitySchemaValidator } from "../services/import/structuring.js";
import {
  importItemMetadataBlock,
  itemAliases,
  type ImportItem,
} from "./import-items.js";
import {
  addImportChange,
  IMPORT_UNIT_KEY_PROPERTY,
  type ImportChangedBy,
} from "@synap-core/types/imports";
import type { ImportUnitLabel } from "@synap/intelligence-client";
import {
  copiesSource,
  countsAgainstNoteCap,
  DRAWN_FROM_NOTE_RELATION,
  drawnRecordCap,
  ownContentWeight,
  passageSignal,
  recordsOverCap,
  isInNote,
  ORGANISATION_KINDS,
  reviewExtractedRecord,
  claimFromPassage,
  recordsPastSectionLimit,
  sectionRunnersUp,
  sourceText,
  fold,
  namesAsWords,
  type ExtractedRecordDropReason,
  type KindShape,
  type SourceText,
} from "./extracted-records.js";
import { noteUnits, type NoteUnit } from "./note-units.js";
import {
  canLabel,
  claimInUnit,
  createUnitsRun,
  emptyUnitsEngineStats,
  labelKinds,
  labelNote,
  LABEL_MODEL_UNAVAILABLE,
  LABEL_CALL_TIMEOUT_MS,
  LABEL_OUT_OF_CREDITS,
  LABEL_OUT_OF_CREDITS_REASON,
  LABEL_MODEL_BUSY,
  LABEL_BUSY_REASON,
  LABEL_ROUTE_MISSING,
  UNIT_UNANSWERED_REASON,
  UNITS_ENGINE_FALLBACK,
  type ImportEngine,
  type Sleep,
  type LabelCapableClient,
  type UnitsEngineStats,
  type UnitsRun,
} from "./import-units.js";
import {
  mergeStructureRunMeta,
  type StructureRunMeta,
} from "../services/intake/record-session-run-manifest.js";
import {
  entityLensWhere,
  entityReadVisibleWhere,
} from "../access/entity-read-floor.js";
import {
  fitProjectPick,
  resolveItemHome,
  type ImportProjectCandidate,
  type ItemHome,
} from "./item-home.js";

// The one item-home rule lives in `./item-home.ts`; re-exported for callers.
export {
  matchWorkspaceFromPath,
  resolveItemHome,
  type ItemHome,
} from "./item-home.js";

/** Minimal shape of the intelligence client's structure() we depend on. */
export interface StructureCapableClient {
  structure(input: {
    text: string;
    /**
     * IS `context` field: rides in the prompt as "Additional context"; its
     * FIRST line is matched by the IS source-aware import prompts
     * (`resolveImportContextPrompt`). Carries the note's frontmatter block.
     */
    context?: string;
    /** Guideline-assembled bias (`assembleStructureContext`). */
    instructions?: string;
    hints?: {
      availableProfiles?: Array<{
        slug: string;
        displayName: string;
        description?: string;
        propertyHints?: string;
      }>;
      existingEntityNames?: string[];
      availableWorkspaces?: Array<{
        id: string;
        name: string;
        description?: string;
      }>;
      /** The pod's projects: the model may file a note into one. */
      availableProjects?: Array<{
        id: string;
        name: string;
        description?: string;
      }>;
      routingMemory?: RoutingMemory;
      /**
       * The note being structured, already kept as this record (IS rule
       * 11c): the model never proposes the note itself again.
       */
      sourceNote?: { profileSlug: string; title: string };
      /** The pod's relation types for the run's space (IS RELATION TYPES). */
      availableRelationTypes?: StructureRelationType[];
    };
    timeoutMs?: number;
  }): Promise<{
    entities: Array<{
      tempId: string;
      profileSlug: string;
      title: string;
      description?: string;
      /**
       * Long-form body the IS emits per entity (`StructureOutputSchema.content`,
       * prompt rule 12). The import mapper materializes it as the entity's
       * linked document. Previously absent from this interface, so every
       * model-supplied body was silently discarded on the import path.
       */
      content?: string;
      /**
       * The passage of the note the record was drawn from, verbatim
       * (`extracted-records.ts` rule 7). A model whose output schema has no
       * such field puts it in `properties.excerpt`: both are read.
       */
      excerpt?: string;
      properties?: Record<string, unknown>;
      confidence: number;
    }>;
    relations: Array<{
      sourceTempId: string;
      targetTempId: string;
      relationType: string;
    }>;
    targetWorkspaceId?: string | null;
    /** Suggested project lens (only stamped when present). */
    targetProjectId?: string | null;
    /** Run facts (IS `meta`); absent on an older IS. */
    meta?: StructureRunMeta;
  } | null>;
}

export interface DeepStructureStats {
  /** Items imported: each is in the graph as its own note (with provenance). */
  itemsProcessed: number;
  /** Items nothing was made from (a failed structure call, provenance off). */
  itemsFailed: number;
  /**
   * Items the model gave no answer for (timeout, IS error), imported as their
   * own note only: what it would have drawn out of them is missing. By name
   * (their file, else folder path + title). Counted in `itemsProcessed`.
   */
  notStructured: string[];
  /** Items with no body: nothing to import, named (never silent). */
  emptySkipped: string[];
  entityCount: number;
  relationCount: number;
  duplicatesMerged: number;
  /** Links the model proposed between two records: never filed. */
  aiLinksDropped: number;
  /** Entities linked to a pre-existing graph entity instead of created. */
  linkedToExisting: number;
  documentCount: number;
  /**
   * Entities the schema preflight would NOT have been able to materialize under
   * their extracted profile (missing/invalid required properties) and which were
   * therefore emitted as a `note` carrying the same title + body instead. A
   * non-zero count means the extraction is under-filling that profile's schema —
   * surfaced in the quality report rather than silently absorbed.
   */
  degradedToNote: number;
  /** `profileSlug` → count of entities degraded away from it (diagnostics). */
  degradedByProfile: Record<string, number>;
  /**
   * Records the AI drew out that were NOT made (`extracted-records.ts`): a
   * copy of a section of their source note, or nothing of their own. Their
   * links go to the source note.
   */
  extractedDropped: Record<ExtractedRecordDropReason, number>;
  /**
   * Each record drawn out and not made, by title, with its note's file and
   * why: the review names what a note did not give, instead of only counting
   * it. Every drop reason is listed (round 29: a copy or a record with
   * nothing of its own was only counted).
   */
  extractedFolded: ImportFoldedRecord[];
  /**
   * Records the AI drew out of the notes it answered for, every one of them:
   * each ends made, merged into another record of the run
   * (`duplicatesMerged`), or listed in `extractedFolded`.
   */
  extractedDrawn: number;
  /** Kept records whose copied section of the source was taken out. */
  sectionCopiesRemoved: number;
  /** Records made with no verified passage of their note (hollow, rule 7). */
  extractedWithoutExcerpt: number;
  /** Of those: the model quoted a passage, but it did not pass the check. */
  extractedExcerptRejected: number;
  /** Fields dropped as invented: a status nothing states, "Other" (rule 8). */
  inventedFieldsDropped: number;
  /** `model kind>kept kind` → count: a concept typed person, a link typed website. */
  kindCorrected: Record<string, number>;
  /**
   * What the import's rules changed on a record that is still made, by op
   * ref, each with its reason (`ImportChangedBy`): filed on the proposal as
   * `data.changedBy` for the review to show.
   */
  changedBy: ImportChangedBy;
  /** Source-note provenance entities created (one per processed note). */
  sourceDocCount: number;
  /** The workspace the model most often suggested these notes belong in. */
  suggestedWorkspaceId?: string;
  byType: Record<string, number>;
  /**
   * The engine the run was asked to read with, when not today's (`units`,
   * plan 4ad38d8f). Absent: the draw engine, as always.
   */
  importEngine?: ImportEngine;
  /** Why the asked engine did not read the notes (`UNITS_ENGINE_FALLBACK`). */
  engineFallback?: string;
  /**
   * Set when the pinned model (or the label route) went away after notes were
   * labelled: the notes left were not labelled (`units.notLabelled`), never
   * read by another model or engine. Names the model.
   */
  unitsStopped?: string;
  /** Why each note in `notStructured` is, by its name, when the engine knows. */
  notStructuredWhy?: Record<string, string>;
  /**
   * The units engine's counts. Its records are drawn records like any
   * (`extractedDrawn` = units, each made, merged, or skipped and listed in
   * `extractedFolded` with reason "skipped" and the model's `skipReason`).
   */
  units?: UnitsEngineStats;
  /** The model the units were labelled with (`UnitsRun.pin`); null: none answered. */
  unitsModel?: string | null;
  /** Wikilinks resolved to a batch entity or existing workspace entity. */
  wikilinkLinksResolved: number;
  /** Wikilinks with no match in the batch or workspace — skipped silently. */
  wikilinkLinksUnresolved: number;
  /**
   * Count of create_entity ops pinned to each workspace id, plus `podWide` for
   * ops with no targetWorkspaceId. Multi-home import observability only.
   */
  homesByWorkspace: Record<string, number>;
}

/** A record drawn out of a note and folded into it (`DeepStructureStats.extractedFolded`). */
export interface ImportFoldedRecord {
  title: string;
  /** The file of its note. */
  file: string;
  reason: ImportFoldReason;
  /**
   * Under "section-limit": the record its section gave instead. Absent when
   * the section is too short to give any.
   */
  keptTitle?: string;
  /** That record is itself past the note's record limit, so not made. */
  keptPastCap?: boolean;
  /** Under "skipped" (units engine): why the unit was left out, as the model said. */
  skipReason?: string;
  /** Under "skipped": the unit's place in its note (`NoteUnit.n`). */
  unit?: number;
  /** Under "skipped": the unit's passage, shown to the reviewer. */
  text?: string;
}

/**
 * Why a drawn record was folded into its note: a drop reason of its verdict,
 * "older-copy", it only repeated an older copy of the note
 * (`settleAgainstPod`), or "skipped", a unit the units engine left out
 * (founder decision 4 of 27 Dec 2026: shown with its reason).
 */
export type ImportFoldReason =
  ExtractedRecordDropReason | "older-copy" | "skipped";

export interface DeepStructureResult {
  operations: CompositeProposalOperation[];
  stats: DeepStructureStats;
  /** Note refs (`src<i>`) imported without an answer from the model. */
  unansweredNoteRefs?: string[];
  /**
   * The IS run facts across every answered structure call, folded by
   * `mergeStructureRunMeta`. `null` when no answered call carried `meta`.
   */
  structureMeta: StructureRunMeta | null;
  /**
   * Each record drawn out of a note → the file of that note (the first one,
   * for a record found in several). What produced it: its source document is
   * stamped from this, so it links to ONE file, not every file of the run.
   * Records linked to an existing entity are not listed.
   */
  recordSourceFileByRef: Map<string, string>;
  /**
   * The ref of each record kept for its section (rule 6) → the records that
   * section folded, best first, made as any record and held aside. When the
   * kept one only repeats an older copy of its note (`settleAgainstPod`), the
   * first of them that does not takes its place.
   */
  sectionRunnersUp?: Map<string, SectionRunnerUp[]>;
  /**
   * The ref of each record drawn out of a note that was given a row, made or
   * held aside as a runner-up: the quality report counts the ones still made
   * (`accountDrawnRecords`).
   */
  drawnRecordRefs?: Set<string>;
}

/** A record its section folded, ready to take the kept one's place. */
export interface SectionRunnerUp {
  /** Its rows: the record, and what draws it from its note. */
  operations: CompositeProposalOperation[];
  /** What the rules changed on it, by its ref (`DeepStructureStats.changedBy`). */
  changedBy: ImportChangedBy;
  /** Its entry in `stats.extractedFolded`, taken out if it is made. */
  folded: ImportFoldedRecord;
}

/**
 * The runners-up made in a record's place leave the fold counts, where their
 * section's pick put them (`DeepStructureResult.sectionRunnersUp`), and what
 * the rules changed on them joins `changedBy`, unless `linked` says the record
 * is now an older one. In place.
 */
export function takePromotedFolds(
  promoted: Iterable<SectionRunnerUp>,
  stats: {
    extractedFolded: ImportFoldedRecord[];
    extractedDropped: Record<ExtractedRecordDropReason, number>;
    changedBy?: ImportChangedBy;
  },
  linked: ReadonlySet<string>
): void {
  for (const next of promoted) {
    const at = stats.extractedFolded.indexOf(next.folded);
    if (at < 0) continue;
    stats.extractedFolded.splice(at, 1);
    const reason = next.folded.reason;
    if (reason !== "older-copy" && reason !== "skipped")
      stats.extractedDropped[reason]--;
    // The section's other folds named the record that folded: they now name
    // the one made in its place.
    const winner = next.folded.keptTitle;
    const made = next.operations.find((op) => op.op === "create_entity");
    if (winner && made && "title" in made && typeof made.title === "string")
      for (const f of stats.extractedFolded)
        if (
          f.file === next.folded.file &&
          f.reason === "section-limit" &&
          f.keptTitle === winner
        ) {
          f.keptTitle = made.title;
          delete f.keptPastCap;
        }
    for (const [ref, changes] of Object.entries(next.changedBy))
      if (stats.changedBy && !linked.has(ref)) stats.changedBy[ref] = changes;
  }
}

interface DeepStructureOptions {
  /** Typed profile hints for the structuring model (from buildAvailableProfiles). */
  availableProfiles?: Array<{
    slug: string;
    displayName: string;
    description?: string;
    propertyHints?: string;
  }>;
  /** The user's workspaces — lets the model suggest where entities belong. */
  availableWorkspaces?: Array<{
    id: string;
    name: string;
    description?: string;
  }>;
  /**
   * The pod's projects (decision 99b638b1): the model files a note into one
   * it names (`targetProjectId`); a pick outside this list, or of a project
   * that does not span the note's space, is dropped (`fitProjectPick`).
   */
  availableProjects?: ImportProjectCandidate[];
  /**
   * The relation types that resolve in the run's space
   * (`relationTypesForStructurer`), offered to the model so a link says what
   * it is instead of the generic `references`. Absent: the IS offers its
   * default slugs.
   */
  availableRelationTypes?: StructureRelationType[];
  /**
   * Routing self-improvement memory (from `fetchRoutingMemory`) — the caller
   * pre-fetches it ONCE (it's identical for the whole import) and passes it in,
   * keeping this module DB-pure. Threaded into every item's routing prompt.
   */
  routingMemory?: RoutingMemory;
  /** Slugs the workspace actually has — anything else falls back to "note". */
  validSlugs: Set<string>;
  /**
   * The pod's kinds as they declare themselves (`buildKindShapes`): what a
   * drawn-out record of each must carry (`extracted-records.ts` rule 4).
   * Absent: kinds are checked by name only.
   */
  kindShapes?: ReadonlyMap<string, KindShape>;
  /** Max concurrent structure calls (IS is a single shared model — keep modest). */
  concurrency?: number;
  /** Per-note structure timeout in ms (default 60000 — long notes are slow). */
  timeoutMs?: number;
  /** Preserve each note as a source document + link extracted entities (default true). */
  includeProvenance?: boolean;
  /**
   * Resolve an extracted entity against the LIVE graph. Return an existing
   * entity id for a confident match (→ link instead of create), else null.
   * Omitted → no merge (every entity is created).
   */
  resolveExisting?: (
    profileSlug: string,
    title: string
  ) => Promise<string | null>;
  /**
   * Preflight an entity against its profile's REAL effective schema before it
   * is emitted as a `create_entity` op. Required-property validation otherwise
   * runs for the first time at APPLY (`EntityRepository.create`), where a throw
   * aborts the whole composite proposal — so an extraction that under-fills a
   * required-property profile (e.g. `knowledge` needs `knowledgeForm`)
   * turned the entire import into a hard failure at approve time.
   *
   * A failing entity is NOT created under its extracted profile and is NOT
   * fabricated into one: it is emitted as a `note` with the same title and body,
   * which is honest (a note IS a note) and keeps the prose retrievable. Omitted
   * → no preflight (prior behaviour).
   */
  validateEntity?: EntitySchemaValidator;
  /**
   * Entity names found in EARLIER chunks of a larger import, pre-seeded into the
   * `existingEntityNames` hint so this chunk unifies entities it has not itself
   * seen. Used by `analyzeLarge` (cross-chunk dedup); omitted for a single call.
   */
  seedExistingNames?: string[];
  /**
   * The assembled structure instructions (stored guidelines for this import's
   * source kind — `assembleStructureContext`). Absent → the call is unchanged.
   */
  instructions?: string;
  /**
   * The workspace the run NAMED (`--workspace`). Set, it is every item's home
   * unless the item names its own (`homeWorkspaceId`, e.g. `--home-map`): the
   * model's suggested space and a folder matching a space's name are not read
   * (decision 1bf8e858: an explicit workspace is the first rung, the AI only
   * breaks ties when none is named).
   */
  runWorkspaceId?: string | null;
  /**
   * How records are drawn out of a note (plan 4ad38d8f): `draw` (default,
   * today's) or `units` (the note cut into units, each labelled through the
   * IS label route). An IS without that route reads the run with `draw`,
   * said in `engineFallback`.
   */
  engine?: ImportEngine;
  /**
   * The engine state of the WHOLE import (`createUnitsRun`): one pin of the
   * model and one engine decision, owned by the caller and handed to every
   * chunk. Absent: this call is the whole import.
   */
  unitsRun?: UnitsRun;
  /**
   * The first line of every structure call's `context`, before the note's
   * path and frontmatter: what the IS matches its source guidance on
   * (`resolveImportContextPrompt`, e.g. `/^Markdown/`). Absent → the context
   * is the frontmatter block alone (and no source guidance matches).
   */
  contextLead?: string;
}

/** A relation type as offered to the structuring model. */
export interface StructureRelationType {
  slug: string;
  displayName?: string;
  description?: string;
}

interface DeepStructureDeps {
  logger: { warn: (obj: unknown, msg: string) => void };
  /** The wait before a busy model is asked again (tests pass their own). */
  sleep?: Sleep;
}

/**
 * The most text the intelligence service's structure door reads in one call
 * (`text` max 8000 in its schema), with room for nothing else to overflow.
 * Dogfood, 14 Dec 2026: every note over it came back unstructured (20 of
 * 239 notes of the founder's vault are over 12 KB).
 */
export const STRUCTURE_TEXT_MAX = 7_500;

type StructureAnswer = NonNullable<
  Awaited<ReturnType<StructureCapableClient["structure"]>>
>;

/**
 * A note's body in parts of at most `max` characters, cut between sections
 * (a heading line), then between paragraphs, then at a space, never inside a
 * word when a space exists. One part when it fits. Pure.
 */
export function splitForStructure(body: string, max: number): string[] {
  if (body.length <= max) return [body];
  // Blocks: a heading starts a new block; blank lines separate paragraphs.
  const blocks: string[] = [];
  let current: string[] = [];
  for (const line of body.split("\n")) {
    if (/^#{1,6}\s/.test(line) && current.length > 0) {
      blocks.push(current.join("\n"));
      current = [];
    }
    current.push(line);
  }
  if (current.length > 0) blocks.push(current.join("\n"));
  const pieces = blocks.flatMap((b) =>
    b.length <= max ? [b] : b.split(/\n\s*\n/)
  );
  const parts: string[] = [];
  let acc = "";
  const flush = () => {
    if (acc.trim()) parts.push(acc);
    acc = "";
  };
  for (const piece of pieces) {
    let rest = piece;
    while (rest.length > max) {
      flush();
      const cut = rest.lastIndexOf(" ", max);
      const at = cut > max / 2 ? cut : max;
      parts.push(rest.slice(0, at));
      rest = rest.slice(at).replace(/^\s+/, "");
    }
    if (acc && acc.length + 2 + rest.length > max) flush();
    acc = acc ? `${acc}\n\n${rest}` : rest;
  }
  flush();
  return parts;
}

/**
 * The answers of a note's parts as ONE answer: each part's temp ids kept
 * apart (`p<k>:`), the first space and project suggested, the run facts of
 * the first part. Null when no part answered.
 */
function mergeStructureAnswers(
  answers: ReadonlyArray<StructureAnswer>
): StructureAnswer | null {
  if (answers.length === 0) return null;
  if (answers.length === 1) return answers[0]!;
  const tag = (k: number, id: string) => `p${k}:${id}`;
  return {
    entities: answers.flatMap((a, k) =>
      a.entities.map((e) => ({ ...e, tempId: tag(k, e.tempId) }))
    ),
    relations: answers.flatMap((a, k) =>
      (a.relations ?? []).map((r) => ({
        ...r,
        sourceTempId: tag(k, r.sourceTempId),
        targetTempId: tag(k, r.targetTempId),
      }))
    ),
    targetWorkspaceId:
      answers.find((a) => a.targetWorkspaceId)?.targetWorkspaceId ?? null,
    targetProjectId:
      answers.find((a) => a.targetProjectId)?.targetProjectId ?? null,
    ...(answers[0]!.meta ? { meta: answers[0]!.meta } : {}),
  };
}

/**
 * Link types that say only that two records are related. A person tied to a
 * record by one of these says nothing of what the record is; any other type
 * (works at, founded, member of...) does.
 */
const GENERIC_LINK_TYPES = new Set([
  "",
  "references",
  "mentions",
  "relates_to",
  "related_to",
]);

/** An item as a person names it: its file, else its folder path and title. */
const itemName = (item: ImportItem): string =>
  item.sourceFile ?? [...item.path, item.title].filter(Boolean).join("/");

/** Canonical title normalization — shared by within-batch dedup AND the
 *  graph-merge resolver so "same entity" means the same thing in both. */
export const normTitle = (s: unknown): string =>
  String(s ?? "")
    .normalize("NFC")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 120);

/**
 * The key that makes two drawn-out records of one kind ONE record: their
 * titles are variants of one another (finding 6dfcf36d:
 * "Moulin à farine communal", "Moulins à farine Communal" and a third
 * spelling are one record). Accents, case, apostrophes and other
 * punctuation, and a plural s or x at the end of a word of four letters or
 * more, do not make another record. Used only to merge a run's drawn records
 * (here and across chunks, `SharedGraphResolver`), never for a note's own
 * title, an alias or a wikilink, which keep `normTitle`.
 */
export const variantTitleKey = (s: unknown): string => {
  const exact = normTitle(s);
  const folded = exact
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .map((w) => (w.length > 3 ? w.replace(/[sx]$/, "") : w))
    .join(" ");
  // A title of punctuation only folds to nothing: it keeps its own key.
  return folded || exact;
};

/** Spread home fields onto a create_entity op (omit keys when unset). */
/**
 * Give the note made for `srcRef` the description of a record that only
 * restated it (`extracted-records.ts` rule 6, finding e05f534c). A fold never
 * loses text: when the note already has a description (another stand-in's),
 * this one is added after it, once, never cut. The note's body is its file's
 * text and is never touched. Mutates `operations`.
 */
export function describeSourceNote(
  operations: CompositeProposalOperation[],
  srcRef: string,
  description: string
): void {
  const note = operations.find(
    (op) => op.op === "create_entity" && op.ref === srcRef
  );
  if (!note || note.op !== "create_entity") return;
  const added = description.trim();
  if (!added) return;
  const own =
    typeof note.description === "string" ? note.description.trim() : "";
  if (!own) {
    note.description = added;
    return;
  }
  if (own.includes(added)) return;
  note.description = `${own}\n\n${added}`;
}

function applyHomeFields(
  op: CompositeCreateEntityOp,
  home: ItemHome
): CompositeCreateEntityOp {
  if (home.targetWorkspaceId) op.targetWorkspaceId = home.targetWorkspaceId;
  if (home.projectId) op.projectId = home.projectId;
  return op;
}

/** Minimal search surface needed for graph-merge resolution. */
export interface EntitySearch {
  searchCollection(
    collection: string,
    query: string,
    opts: {
      userId: string;
      workspaceId?: string;
      limit?: number;
      titleOnly?: boolean;
    }
  ): Promise<{
    results: Array<{
      document?: { id?: string; title?: string; entityType?: string };
    }>;
  }>;
}

const graphLogger = createLogger({ module: "import-deep" });

/** `makeGraphResolver`'s resolver, with the count of lookups it could not read. */
export type GraphResolver = ((
  profileSlug: string,
  title: string
) => Promise<string | null>) & {
  readonly failures: { matchReadFailures: number };
};

/**
 * Build a `resolveExisting` that links an extracted entity to a LIVE workspace
 * entity only on a CONFIDENT match. Conservative by design — a wrong merge is
 * worse than a duplicate. Shared by analyze + analyzeLarge.
 *
 * Two-source resolution, SSOT first:
 *   1. `resolveIdentity` (the ONE resolver) — an exact-title / indexed
 *      discord-handle / alias match, SAME kind (profileSlug), scoped to the
 *      caller's visible rows (this workspace + globals, or the user floor). This
 *      adds handle/alias precision Typesense's fuzzy index lacks. No strong
 *      signals are available here (only a title is passed), so this is a WEAK,
 *      kind-scoped match — the same confidence bar the old resolver used.
 *   2. Typesense `normTitle` fallback — catches normalized-equal titles the
 *      exact SQL ilike misses ("Acme Inc" vs "Acme Inc."), still gated on same
 *      profileSlug. Kept as an additional weak source because it's the indexed
 *      search already warm during import and it fuzz-normalizes punctuation.
 *
 * Returns null when neither source matches (no merge). When BOTH reads fail
 * it also returns null, so the record is made new, but the failure is logged
 * and counted in `failures.matchReadFailures`: a failed read is not "no
 * match".
 */
export function makeGraphResolver(
  search: EntitySearch,
  ctx: { userId: string; workspaceId?: string }
): GraphResolver {
  // Keep import merges within the target workspace (+ pod-wide records) when
  // one is set, else everything the person can read: the `entities.list` floor,
  // so a pod-wide record counts only if this person may read it.
  const scope = ctx.workspaceId
    ? entityLensWhere(ctx.userId, ctx.workspaceId, { includePodWide: true })
    : entityReadVisibleWhere(ctx.userId);
  const failures = { matchReadFailures: 0 };

  const resolve = async (profileSlug: string, title: string) => {
    let identityFailed = false;
    let identityError: unknown;
    // 1. SSOT: exact title / handle / alias, same kind, visible rows.
    try {
      const res = await resolveIdentity(db, {
        userId: ctx.userId,
        kindSlug: profileSlug,
        name: title,
        userScope: scope,
        limit: 5,
      });
      if (res.match && res.entity) return res.entity.id;
    } catch (e) {
      // SSOT unavailable → fall through to Typesense.
      identityFailed = true;
      identityError = e;
    }

    // 2. Typesense normTitle fallback (fuzzy-normalized, same profileSlug).
    try {
      const sr = await search.searchCollection("entities", title, {
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
        limit: 3,
        titleOnly: true,
      });
      const want = normTitle(title);
      for (const r of sr.results) {
        const doc = r.document;
        if (
          doc?.id &&
          normTitle(doc.title) === want &&
          (doc.entityType ?? "note") === profileSlug
        ) {
          return doc.id;
        }
      }
    } catch (searchError) {
      if (identityFailed) {
        failures.matchReadFailures++;
        // Once per import: when the reads are down, every record fails alike.
        if (failures.matchReadFailures === 1)
          graphLogger.warn(
            { identityError, searchError, userId: ctx.userId, profileSlug },
            "import: both existing-record reads failed; records are made new, not linked"
          );
      }
    }
    return null;
  };
  return Object.assign(resolve, { failures });
}

/**
 * A record's kind and fields as the pod will take them (rule 43), for both
 * engines. A knowledge record gets its canonical form and its required claim:
 * the first usable of `claimFrom`, and a claim that only repeats the title
 * takes the note's sentence from `passage` (`claimFromPassage`). Then the
 * PREFLIGHT: required-property validation otherwise runs for the first time
 * at materialize, where a throw aborts the WHOLE proposal; a record that
 * cannot materialize under its kind becomes a `note` (same title and body),
 * without the fields that failed (they would land as unmodeled keys on a
 * note), rather than a hollow shell or a fabricated claim.
 */
async function preflightRecord(
  record: {
    slug: string;
    title: string;
    properties: Record<string, unknown>;
    longBody?: string;
    claimFrom: ReadonlyArray<unknown>;
    passage?: string;
  },
  source: SourceText,
  validateEntity: EntitySchemaValidator | undefined,
  deps: DeepStructureDeps
): Promise<{ slug: string; properties: Record<string, unknown> }> {
  const { slug, title, longBody } = record;
  // Keep proposal preflight and materialization aligned with capture: old
  // ek_type inputs gain a canonical form but keep their original value.
  let normalizedProperties = record.properties;
  let knowledgeFormConflict: string | undefined;
  if (slug === "knowledge") {
    try {
      normalizedProperties = normalizeKnowledgeProperties(normalizedProperties);
      // The required claim: the title is its short handle. Without this
      // every extracted knowledge item lacking a claim degraded to a note.
      normalizedProperties = completeKnowledgeClaim(
        normalizedProperties,
        record.claimFrom
      );
      // A claim that only repeats the title takes the note's sentence.
      normalizedProperties = claimFromPassage(
        normalizedProperties,
        title,
        record.passage,
        source
      );
    } catch (error) {
      if (error instanceof KnowledgeFormConflictError) {
        knowledgeFormConflict = error.message;
      } else {
        throw error;
      }
    }
  }

  let effectiveSlug = slug;
  if (knowledgeFormConflict) {
    deps.logger.warn(
      { profileSlug: slug, title, error: knowledgeFormConflict },
      "deep import: conflicting Knowledge classifications — emitting as note instead"
    );
    effectiveSlug = "note";
  } else if (validateEntity && slug !== "note") {
    const { valid, errors, moved } = await validateEntity({
      profileSlug: slug,
      title,
      properties: normalizedProperties,
      ...(longBody ? { content: longBody } : {}),
    });
    if (moved?.length) {
      normalizedProperties = moveMisnamedLifecycle(
        normalizedProperties,
        moved
      ).properties;
    }
    if (!valid) {
      deps.logger.warn(
        { profileSlug: slug, title, errors },
        "deep import: extracted entity fails its profile schema — emitting as note instead (would abort the proposal at apply)"
      );
      effectiveSlug = "note";
    }
  }
  return {
    slug: effectiveSlug,
    properties: effectiveSlug === slug ? normalizedProperties : {},
  };
}

/**
 * Run each prose item through multi-entity structure extraction and merge the
 * results into one deduplicated composite graph. Per-item failures (timeouts,
 * IS errors) are logged and skipped — the import proceeds with what succeeded.
 */
export async function deepStructureImportItems(
  items: ImportItem[],
  client: StructureCapableClient & Partial<LabelCapableClient>,
  opts: DeepStructureOptions,
  deps: DeepStructureDeps
): Promise<DeepStructureResult> {
  const concurrency = Math.max(1, opts.concurrency ?? 4);
  // Long prose notes routinely exceed the 25s default — raise it for imports,
  // and retry once (the IS returns null on timeout/transient failure) so a
  // single slow note doesn't silently drop from the graph.
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const includeProvenance = opts.includeProvenance ?? true;

  // 1. Extract in WAVES, accumulating entity names as `existingEntityNames`
  //    hints. This gives later notes awareness of entities already found, so the
  //    SAME entity mentioned in different notes is unified (cross-note
  //    connectivity) rather than fragmented — the graph connects across notes
  //    via shared entities. Concurrent within a wave; waves run in order.
  const extracted: Array<Awaited<
    ReturnType<StructureCapableClient["structure"]>
  > | null> = new Array(items.length).fill(null);
  const seenTitles = new Set<string>();
  // Pre-seed with entity names from earlier chunks (cross-chunk dedup): later
  // chunks get awareness of entities found before this call started.
  if (opts.seedExistingNames)
    for (const n of opts.seedExistingNames) seenTitles.add(normTitle(n));
  const wsVotes = new Map<string, number>(); // targetWorkspaceId → count

  // 1'. The units engine (plan 4ad38d8f), when asked for: each note cut into
  //     units (`noteUnits`) and each unit labelled through the IS label route,
  //     in batches (`labelNote`). A short note stays its note (no unit, no
  //     call). The model of the import's first answered batch is pinned for
  //     every later one, so notes are labelled one at a time until it is
  //     known. An IS without the route reads the whole run with the draw
  //     engine below, and says so (`engineFallback`).
  let unitsEngine = opts.engine === "units";
  let engineFallback: string | undefined;
  let unitsStats: UnitsEngineStats | undefined;
  const unitsRun = opts.unitsRun ?? createUnitsRun();
  /** Why a note the units engine could not label is not structured. */
  const whyNotStructured: Array<string | undefined> = new Array(items.length);
  const unitsOf: Array<NoteUnit[] | undefined> = new Array(items.length);
  const labelsOf: Array<Map<number, ImportUnitLabel> | undefined> = new Array(
    items.length
  );
  if (unitsEngine && !unitsRun.fallback && !canLabel(client)) {
    // Decided once for the import, before any note was labelled.
    unitsRun.fallback = UNITS_ENGINE_FALLBACK;
  }
  if (unitsEngine && unitsRun.fallback) {
    unitsEngine = false;
    engineFallback = unitsRun.fallback;
  }
  if (unitsEngine && canLabel(client)) {
    const labeller = client;
    const counts = emptyUnitsEngineStats();
    const pin = unitsRun.pin;
    const kinds = labelKinds(
      opts.validSlugs,
      opts.kindShapes,
      opts.availableProfiles
    );
    const spaces = opts.availableWorkspaces?.map((w) => ({
      id: w.id,
      name: w.name,
    }));
    const projects = opts.availableProjects?.map((p) => ({
      id: p.id,
      name: p.name,
    }));
    /** The import is not switched to another model or engine: say so, once. */
    const stop = (reason: string) => {
      unitsRun.stopped ??= reason;
    };
    /** This chunk called the label route. */
    let called = false;
    /** One note's units and labels; "missing" when the IS has no label route yet. */
    const labelItem = async (i: number): Promise<"missing" | undefined> => {
      const item = items[i];
      if (!item.body || !item.body.trim()) return undefined;
      const units = noteUnits(item.body, itemName(item));
      if (units.length === 0) {
        // Decision 3: a short note with few headings stays a note.
        unitsOf[i] = [];
        labelsOf[i] = new Map();
        extracted[i] = { entities: [], relations: [] };
        counts.stubNotes++;
        return undefined;
      }
      if (unitsRun.stopped) {
        counts.notLabelled++;
        whyNotStructured[i] = unitsRun.stopped;
        return undefined;
      }
      try {
        called = true;
        const out = await labelNote(
          labeller,
          {
            note: {
              path: itemName(item),
              title: (item.title || "Imported note").slice(0, 300),
            },
            kinds,
            ...(spaces?.length ? { spaces } : {}),
            ...(projects?.length ? { projects } : {}),
          },
          units,
          pin,
          opts.timeoutMs ?? LABEL_CALL_TIMEOUT_MS,
          deps.sleep
        );
        if (!out.ok) {
          if (out.code === LABEL_ROUTE_MISSING) {
            // Before any note was labelled or any earlier chunk asked: the
            // whole import is read with the draw engine. After: no other
            // engine, the notes left stay unlabelled and are listed.
            if (unitsRun.labelled === 0 && !unitsRun.engaged) return "missing";
            stop(
              unitsRun.labelled === 0
                ? "the Intelligence Service has no import label route, found after earlier notes of this import were already sent to it"
                : `the Intelligence Service lost its import label route after ${unitsRun.labelled} note(s) were labelled${
                    pin.model ? ` with ${pin.model}` : ""
                  }`
            );
            counts.notLabelled++;
            whyNotStructured[i] = unitsRun.stopped;
            return undefined;
          }
          if (out.code === LABEL_OUT_OF_CREDITS) {
            stop(LABEL_OUT_OF_CREDITS_REASON);
            counts.notLabelled++;
            whyNotStructured[i] = unitsRun.stopped;
            return undefined;
          }
          if (out.code === LABEL_MODEL_UNAVAILABLE && pin.model) {
            stop(
              `the model ${pin.model} this import was read with is no longer available (${out.error})`
            );
            counts.notLabelled++;
            whyNotStructured[i] = unitsRun.stopped;
            return undefined;
          }
          // A failed call: the note is imported as its own note only, never
          // read by another model.
          whyNotStructured[i] =
            out.code === LABEL_MODEL_BUSY
              ? LABEL_BUSY_REASON
              : `${out.code}: ${out.error}`;
          deps.logger.warn(
            { code: out.code, error: out.error, title: item.title },
            "deep import: unit labels failed for item"
          );
          return undefined;
        }
        unitsRun.labelled++;
        unitsOf[i] = units;
        labelsOf[i] = out.labels;
        counts.batches += out.batches;
        if (out.groupingFailed) counts.groupingFailed++;
        extracted[i] = {
          entities: [],
          relations: [],
          targetWorkspaceId: out.targetWorkspaceId,
          targetProjectId: out.targetProjectId,
          ...(out.meta ? { meta: out.meta } : {}),
        };
      } catch (err) {
        whyNotStructured[i] = "unit labels failed";
        deps.logger.warn(
          { err, title: item.title },
          "deep import: unit labels failed for item"
        );
      }
      return undefined;
    };
    let missing = false;
    for (
      let start = 0;
      start < items.length && !missing;
      start += concurrency
    ) {
      const wave: number[] = [];
      for (let k = start; k < Math.min(start + concurrency, items.length); k++)
        wave.push(k);
      if (pin.model) {
        const outs = await Promise.all(wave.map(labelItem));
        missing = outs.includes("missing");
        if (missing && unitsRun.labelled > 0) {
          // Notes of this wave were labelled: no other engine now.
          missing = false;
          stop(
            `the Intelligence Service lost its import label route after notes were labelled${
              pin.model ? ` with ${pin.model}` : ""
            }`
          );
          wave.forEach((i: number, k: number) => {
            if (outs[k] !== "missing") return;
            counts.notLabelled++;
            whyNotStructured[i] = unitsRun.stopped;
          });
        }
      } else {
        for (const i of wave) {
          if ((await labelItem(i)) === "missing") {
            missing = true;
            break;
          }
        }
      }
      for (const i of wave) {
        const r = extracted[i];
        if (r?.targetWorkspaceId)
          wsVotes.set(
            r.targetWorkspaceId,
            (wsVotes.get(r.targetWorkspaceId) ?? 0) + 1
          );
      }
    }
    if (missing) {
      // Nothing of the units engine is kept: the run is read as it always was.
      unitsRun.fallback = UNITS_ENGINE_FALLBACK;
      unitsEngine = false;
      engineFallback = UNITS_ENGINE_FALLBACK;
      extracted.fill(null);
      unitsOf.fill(undefined);
      labelsOf.fill(undefined);
      whyNotStructured.fill(undefined);
      wsVotes.clear();
    } else {
      if (called) unitsRun.engaged = true;
      unitsStats = counts;
    }
  }

  for (
    let start = 0;
    !unitsEngine && start < items.length;
    start += concurrency
  ) {
    const waveHint = Array.from(seenTitles).slice(0, 120);
    const wave: number[] = [];
    for (let k = start; k < Math.min(start + concurrency, items.length); k++)
      wave.push(k);
    await Promise.all(
      wave.map(async (i) => {
        const item = items[i];
        if (!item.body || !item.body.trim()) return;
        const metadataBlock = importItemMetadataBlock(item);
        // The lead line first: the IS picks its source guidance from the
        // context's FIRST line. Before, the context started with the
        // frontmatter block, so a vault note never got the markdown guidance.
        const context = opts.contextLead
          ? [
              `${opts.contextLead}: ${itemName(item)}`.slice(0, 300),
              metadataBlock,
            ]
              .filter(Boolean)
              .join("\n")
          : metadataBlock;
        const call = (text: string) =>
          client.structure({
            text,
            ...(context ? { context } : {}),
            // Sent as assembled: already within STRUCTURE_INSTRUCTIONS_BUDGET,
            // and the IS refuses more (structure.ts max 2000). The excerpt ask
            // (`EXCERPT_INSTRUCTION`) is assembled in by the caller.
            instructions: opts.instructions,
            hints: {
              availableProfiles: opts.availableProfiles,
              existingEntityNames: waveHint,
              availableWorkspaces: opts.availableWorkspaces,
              ...(opts.availableProjects
                ? {
                    availableProjects: opts.availableProjects.map((p) => ({
                      id: p.id,
                      name: p.name,
                      ...(p.description ? { description: p.description } : {}),
                    })),
                  }
                : {}),
              routingMemory: opts.routingMemory,
              // Kept as its own note below: the model proposes only what the
              // note holds, never the note again (IS rule 11c).
              ...(includeProvenance
                ? {
                    sourceNote: {
                      profileSlug: "note",
                      title: (item.title || "Imported note").slice(0, 300),
                    },
                  }
                : {}),
              ...(opts.availableRelationTypes?.length
                ? { availableRelationTypes: opts.availableRelationTypes }
                : {}),
            },
            timeoutMs,
          });
        // The structure door reads at most STRUCTURE_TEXT_MAX characters: a
        // longer note is read part by part (its sections), and what each part
        // yields is merged into the note's one graph.
        const parts = splitForStructure(item.body, STRUCTURE_TEXT_MAX);
        try {
          const answers: StructureAnswer[] = [];
          for (const part of parts) {
            let res = await call(part);
            if (!res) res = await call(part); // one retry on null (timeout/transient)
            if (res && Array.isArray(res.entities)) answers.push(res);
          }
          extracted[i] = mergeStructureAnswers(answers);
        } catch (err) {
          deps.logger.warn(
            { err, title: item.title },
            "deep import: structure extraction failed for item"
          );
          extracted[i] = null;
        }
      })
    );
    // Feed this wave's entity names forward + tally workspace suggestions.
    for (const i of wave) {
      const r = extracted[i];
      if (!r) continue;
      if (r.entities)
        for (const e of r.entities)
          if (e.title) seenTitles.add(normTitle(e.title));
      if (r.targetWorkspaceId)
        wsVotes.set(
          r.targetWorkspaceId,
          (wsVotes.get(r.targetWorkspaceId) ?? 0) + 1
        );
    }
  }

  // Dominant workspace the model suggested these notes belong in (if any).
  let suggestedWorkspaceId: string | undefined;
  let topVotes = 0;
  for (const [wid, votes] of wsVotes) {
    if (votes > topVotes) {
      topVotes = votes;
      suggestedWorkspaceId = wid;
    }
  }

  // 2. Merge + dedup across items into one graph.
  const refByKey = new Map<string, string>(); // profileSlug|variantTitleKey → ref
  const operations: CompositeProposalOperation[] = [];
  const byType: Record<string, number> = {};
  let refCounter = 0;
  // Pairs of records the model linked (read from either end), counted only.
  const aiLinkedPairs = new Set<string>();
  let duplicatesMerged = 0;
  let linkedToExisting = 0;
  let documentCount = 0;
  let degradedToNote = 0;
  const degradedByProfile: Record<string, number> = {};
  let sourceDocCount = 0;
  let itemsProcessed = 0;
  let itemsFailed = 0;
  const notStructured: string[] = [];
  const notStructuredWhy: Record<string, string> = {};
  const emptySkipped: string[] = [];
  const unansweredNoteRefs: string[] = [];
  const extractedDropped: Record<ExtractedRecordDropReason, number> = {
    "section-copy": 0,
    "no-own-content": 0,
    "over-note-cap": 0,
    "restates-note": 0,
    "section-limit": 0,
  };
  const extractedFolded: ImportFoldedRecord[] = [];
  let extractedDrawn = 0;
  const drawnRecordRefs = new Set<string>();
  let sectionCopiesRemoved = 0;
  let extractedWithoutExcerpt = 0;
  let extractedExcerptRejected = 0;
  let inventedFieldsDropped = 0;
  const kindCorrected: Record<string, number> = {};
  const changedBy: ImportChangedBy = {};
  const recordSourceFileByRef = new Map<string, string>();
  const sectionRunnersUpByRef = new Map<string, SectionRunnerUp[]>();
  let runnerUpCounter = 0;
  // A note's frontmatter `aliases` name the same subject: a record drawn out
  // under an alias takes the note's own name (so "Marie" and "Marie Dupont"
  // are one record when the vault says so), and a `[[alias]]` link resolves
  // to the note.
  const aliasTitleByNorm = new Map<string, string>();
  for (const item of items) {
    for (const alias of itemAliases(item)) {
      const k = normTitle(alias);
      if (k && k !== normTitle(item.title) && !aliasTitleByNorm.has(k)) {
        aliasTitleByNorm.set(k, item.title);
      }
    }
  }
  // A named run space leaves the model's and the folders' suggestions unread.
  const homeCandidates = opts.runWorkspaceId ? [] : opts.availableWorkspaces;

  // Maps normTitle(item.title) → srcRef for the wikilink resolution pass below.
  // Populated as provenance entities are created so that ordering is stable and
  // the same normTitle logic is reused (no second normalizer).
  const srcRefByNormTitle = new Map<string, string>();
  // Item i's own note ref: its links start there, even when another note of
  // the batch has the same title.
  const srcRefOfItem: Array<string | undefined> = [];

  /**
   * The units engine's records of note `i` (plan 4ad38d8f): one per unit its
   * label keeps (decision 2), checked by the rules that stay as checks
   * (`reviewExtractedRecord` with its unit: kind evidence, which wins on kind,
   * decision 8; no invented field; identity), then merged and preflighted as
   * any record. Its passage is its unit, its claim the label's when the unit
   * says it, and it carries its unit's key. A unit left out is listed with its
   * reason (decision 4). A kept unit whose label `joins` an earlier unit
   * makes no record: its text is added to the body of that unit's record
   * (`joinTarget`, one record per idea). Then the people and organisations
   * its kept units name, each made only when the identity rules pass
   * (decision 1). The rules that made today's folds do not run: one record
   * per section, the note's cap, restatement folds. Each record joins
   * `localToRef`.
   */
  const drawUnitRecords = async (
    i: number,
    units: ReadonlyArray<NoteUnit>,
    labels: ReadonlyMap<number, ImportUnitLabel>,
    srcRef: string | undefined,
    itemHome: ItemHome,
    localToRef: Map<string, string>
  ): Promise<void> => {
    const counts = unitsStats;
    if (!counts) return;
    const item = items[i];
    const source = sourceText(item.body ?? "");
    const file = item.sourceFile ?? item.title;
    const context = {
      ...(opts.kindShapes ? { kinds: opts.kindShapes } : {}),
      // Rule 8 reads what the note says outside its body too.
      noteHeader: [
        item.title,
        ...(item.tags ?? []),
        JSON.stringify(item.metadata ?? {}),
      ].join("\n"),
      noteTags: item.tags ?? [],
      ...(srcRef ? { sourceTitle: item.title } : {}),
    };
    const named: Array<{ name: string; kind: string; unit: NoteUnit }> = [];
    const unitByN = new Map(units.map((u) => [u.n, u] as const));
    /**
     * The record a unit's idea is in, by the unit's `n`, when its body is a
     * unit's text: the unit made it, or joined it. A later unit may join it.
     */
    const recordOfUnit = new Map<
      number,
      {
        op: Extract<CompositeProposalOperation, { op: "create_entity" }>;
        ref: string;
        texts: string[];
      }
    >();
    /**
     * The record unit `unit` joins when its label says it continues unit
     * `m`, else undefined: m is an earlier unit of the note, under the same
     * headings, whose idea is in a record this note made (never a unit
     * skipped, merged into another record, or linked to a pod record). The
     * IS checked the join; the pod does not trust it. A chain (3 joins 2,
     * 2 joined 1) ends at the record of its first unit.
     */
    const joinTarget = (unit: NoteUnit, m: unknown) => {
      if (typeof m !== "number" || !Number.isInteger(m) || m >= unit.n)
        return undefined;
      const earlier = unitByN.get(m);
      if (
        !earlier ||
        earlier.headingPath.length !== unit.headingPath.length ||
        earlier.headingPath.some((h, k) => h !== unit.headingPath[k])
      )
        return undefined;
      return recordOfUnit.get(m);
    };
    for (const unit of units) {
      extractedDrawn++;
      counts.units++;
      const label = labels.get(unit.n);
      const shortTitle =
        shortenTitle(
          (typeof label?.title === "string" && label.title.trim()
            ? label.title
            : unit.text
          ).split("\n")[0]
        ) ||
        item.title ||
        "Untitled";
      if (!label || !label.keep) {
        counts.skipped++;
        extractedFolded.push({
          title: shortTitle,
          file,
          reason: "skipped",
          skipReason: label
            ? (typeof label.reason === "string" && label.reason.trim()) ||
              "no reason given"
            : UNIT_UNANSWERED_REASON,
          unit: unit.n,
          text: unit.text,
        });
        continue;
      }
      for (const n of label.names ?? [])
        if (typeof n?.name === "string" && typeof n.kind === "string")
          named.push({ name: n.name.trim(), kind: n.kind, unit });
      // One record per idea (founder, round 37): a unit that only continues
      // an earlier unit's idea adds its text to that record's body, after a
      // blank line, and makes no record of its own; the record keeps its
      // title, kind, claim and fields. A join the pod refuses, or one the IS
      // dropped (its `join_dropped` flag), leaves the unit its own record.
      const joins = label.joins;
      const asksJoin = joins !== undefined && joins !== null;
      const joined = asksJoin ? joinTarget(unit, joins) : undefined;
      if (joined) {
        joined.texts.push(unit.text.trim());
        joined.op.content = joined.texts.join("\n\n");
        recordOfUnit.set(unit.n, joined);
        localToRef.set(`unit:${unit.n}`, joined.ref);
        counts.joined++;
        continue;
      }
      if (asksJoin || label.flags?.includes("join_dropped"))
        counts.joinRefused++;
      // An alias of a vault note is that note's subject, under its name.
      const title = aliasTitleByNorm.get(normTitle(shortTitle)) ?? shortTitle;
      // A kind the model was not offered is made as a note, and counted as
      // its own thing, apart from the evidence-vs-label disagreements.
      const offered =
        typeof label.kind === "string" && opts.validSlugs.has(label.kind);
      if (!offered) counts.invalidKinds++;
      const modelSlug = offered ? (label.kind as string) : "note";
      const claim = claimInUnit(label.claim, unit.text);
      // Dropped here, or already by the IS (its `claim_dropped` flag).
      if (
        (typeof label.claim === "string" && label.claim.trim() && !claim) ||
        label.flags?.includes("claim_dropped")
      )
        counts.claimsDropped++;
      const properties =
        label.properties && typeof label.properties === "object"
          ? label.properties
          : {};
      const verdict = reviewExtractedRecord(
        { slug: modelSlug, title, properties },
        source,
        opts.validSlugs,
        { ...context, unit: { text: unit.text } }
      );
      inventedFieldsDropped += verdict.inventedFields.length;
      if (!verdict.keep) {
        // No check of this engine leaves a kept unit out; said if one does.
        counts.skipped++;
        extractedFolded.push({
          title,
          file,
          reason: "skipped",
          skipReason: `the import's checks left it out (${verdict.dropReason ?? "no-own-content"})`,
          unit: unit.n,
          text: unit.text,
        });
        continue;
      }
      if (verdict.retypedFrom) {
        counts.kindDisagreements++;
        const k = `${verdict.retypedFrom}>${verdict.slug}`;
        kindCorrected[k] = (kindCorrected[k] ?? 0) + 1;
      }
      const slug = verdict.slug;
      // One record per kind and title, or per link, across the run (rule 41).
      const key = verdict.urlKey
        ? `url|${verdict.urlKey}`
        : `${slug}|${variantTitleKey(title)}`;
      const existing = refByKey.get(key);
      if (existing) {
        duplicatesMerged++;
        addImportChange(changedBy, existing, "duplicate-merged");
        localToRef.set(`unit:${unit.n}`, existing);
        continue;
      }
      const ref = `e${refCounter++}`;
      drawnRecordRefs.add(ref);
      refByKey.set(key, ref);
      localToRef.set(`unit:${unit.n}`, ref);
      const existingId = opts.resolveExisting
        ? await opts.resolveExisting(slug, title)
        : null;
      if (existingId) {
        operations.push(
          applyHomeFields(
            {
              op: "create_entity" as const,
              ref,
              profileSlug: slug,
              title,
              existingEntityId: existingId,
            },
            itemHome
          )
        );
        linkedToExisting++;
        continue;
      }
      if (item.sourceFile) recordSourceFileByRef.set(ref, item.sourceFile);
      if (verdict.retypedFrom)
        addImportChange(changedBy, ref, "kind-corrected", {
          from: verdict.retypedFrom,
          to: verdict.slug,
        });
      if (verdict.inventedFields.length > 0)
        addImportChange(changedBy, ref, "invented-fields-dropped", {
          fields: verdict.inventedFields,
        });
      if (verdict.repeatedFields?.length)
        addImportChange(changedBy, ref, "repeated-fields-dropped", {
          fields: verdict.repeatedFields,
        });
      // Its body is its unit (a decision's whole sentence, rule 23); a
      // link-only record is its link (rule 3).
      const content =
        verdict.content ?? (verdict.urlKey ? undefined : unit.text.trim());
      const checked = await preflightRecord(
        {
          slug,
          title,
          // A knowledge record's claim is the label's, when its unit says it.
          properties:
            slug === "knowledge" && claim
              ? { ...verdict.properties, ek_claim: claim }
              : verdict.properties,
          ...(content ? { longBody: content } : {}),
          claimFrom: [claim, title],
          passage: verdict.excerpt ?? content,
        },
        source,
        opts.validateEntity,
        deps
      );
      if (checked.slug !== slug) {
        degradedToNote++;
        degradedByProfile[slug] = (degradedByProfile[slug] ?? 0) + 1;
      }
      const op: Extract<CompositeProposalOperation, { op: "create_entity" }> =
        applyHomeFields(
          {
            op: "create_entity",
            ref,
            profileSlug: checked.slug,
            title,
            properties: {
              ...checked.properties,
              [IMPORT_UNIT_KEY_PROPERTY]: unit.key,
            },
          },
          itemHome
        );
      if (content) {
        op.content = content;
        documentCount++;
        // A later unit may join it while its body is its unit.
        if (content === unit.text.trim())
          recordOfUnit.set(unit.n, { op, ref, texts: [content] });
      }
      // Any other kind says its claim as its description, when it says more
      // than the title and is not the whole body.
      const said = (t: string) => normTitle(t).replace(/(?<!\.)\.+$/, "");
      if (
        claim &&
        checked.slug !== "knowledge" &&
        said(claim) !== said(title) &&
        !(content && normTitle(content) === normTitle(claim))
      )
        op.description = claim.slice(0, 2000);
      operations.push(op);
      byType[checked.slug] = (byType[checked.slug] ?? 0) + 1;
    }

    // The people and organisations the kept units name (decision 1): a name
    // the unit says as whole words, of a kind the pod has, that the identity
    // rules make a person or an organisation (rules 1, 2 and 9), named by the
    // block of the note that names it (rule 26). Once per note.
    const orgSlug = [...ORGANISATION_KINDS].find((k) => opts.validSlugs.has(k));
    const seenNames = new Set<string>();
    for (const { name, kind, unit } of named) {
      const nameSlug =
        kind === "person"
          ? opts.validSlugs.has("person")
            ? "person"
            : undefined
          : ORGANISATION_KINDS.has(kind)
            ? orgSlug
            : undefined;
      const title = (aliasTitleByNorm.get(normTitle(name)) ?? name).slice(
        0,
        200
      );
      const key = `${nameSlug ?? kind}|${variantTitleKey(title)}`;
      if (seenNames.has(key)) continue;
      const says = namesAsWords(name);
      const said = says?.(fold(unit.text.normalize("NFC"))) ?? false;
      // A unit that does not say the name (its label drew on the text around
      // it) must not block a later unit that does.
      if (!nameSlug || !says || said) seenNames.add(key);
      if (!nameSlug || !said) {
        counts.namesRefused++;
        continue;
      }
      // Already a record of the run (a unit's, another note's): this note
      // links to it too.
      const existing = refByKey.get(key);
      if (existing) {
        localToRef.set(`name:${key}`, existing);
        continue;
      }
      const verdict = reviewExtractedRecord(
        { slug: nameSlug, title },
        source,
        opts.validSlugs,
        { ...context, unit: {} }
      );
      if (!verdict.keep || verdict.slug !== nameSlug) {
        counts.namesRefused++;
        continue;
      }
      const existingId = opts.resolveExisting
        ? await opts.resolveExisting(nameSlug, title)
        : null;
      if (existingId) {
        const ref = `e${refCounter++}`;
        refByKey.set(key, ref);
        localToRef.set(`name:${key}`, ref);
        operations.push(
          applyHomeFields(
            {
              op: "create_entity" as const,
              ref,
              profileSlug: nameSlug,
              title,
              existingEntityId: existingId,
            },
            itemHome
          )
        );
        linkedToExisting++;
        counts.namesMade++;
        continue;
      }
      const checked = await preflightRecord(
        {
          slug: nameSlug,
          title,
          properties: verdict.properties,
          ...(verdict.content ? { longBody: verdict.content } : {}),
          claimFrom: [title],
        },
        source,
        opts.validateEntity,
        deps
      );
      // A name its kind's schema refuses is no person or organisation.
      if (checked.slug !== nameSlug) {
        counts.namesRefused++;
        continue;
      }
      const ref = `e${refCounter++}`;
      refByKey.set(key, ref);
      localToRef.set(`name:${key}`, ref);
      if (item.sourceFile) recordSourceFileByRef.set(ref, item.sourceFile);
      const op: Extract<CompositeProposalOperation, { op: "create_entity" }> =
        applyHomeFields(
          {
            op: "create_entity",
            ref,
            profileSlug: nameSlug,
            title,
            properties: checked.properties,
          },
          itemHome
        );
      if (verdict.content) {
        op.content = verdict.content;
        documentCount++;
      }
      operations.push(op);
      byType[nameSlug] = (byType[nameSlug] ?? 0) + 1;
      counts.namesMade++;
    }
  };

  for (let i = 0; i < items.length; i++) {
    const answered = extracted[i];
    const res = answered && Array.isArray(answered.entities) ? answered : null;
    if (!res) {
      // Nothing to read: no note, nothing failed; named, never silent.
      if (!items[i].body?.trim()) {
        emptySkipped.push(itemName(items[i]));
        continue;
      }
      if (!includeProvenance) {
        itemsFailed++;
        continue;
      }
      if (whyNotStructured[i])
        notStructuredWhy[itemName(items[i])] = whyNotStructured[i] as string;
      // The model gave no answer: the note itself is still imported below
      // (its body, folder, tags, links), only its extracted items are missing.
      notStructured.push(itemName(items[i]));
      unansweredNoteRefs.push(`src${i}`);
    }
    itemsProcessed++;
    const localToRef = new Map<string, string>(); // note-local tempId → graph ref

    // Multi-home pin for this note (structure id → path/title name match → omit).
    // Stamped on every NEW create_entity from this item + the provenance note.
    // On within-batch duplicates, first op keeps its home (first wins).
    // The model's project pick counts only when it names a project the
    // import sent it (never an invented id), the note itself names it, and it
    // spans the note's space (never a project of another space, finding
    // d6f57783). The records drawn from the note take the note's placement.
    const spaceHome = resolveItemHome(
      items[i],
      opts.runWorkspaceId ? {} : { ...(res ?? {}), targetProjectId: null },
      homeCandidates
    );
    const projectPick = fitProjectPick(
      res?.targetProjectId,
      spaceHome.targetWorkspaceId ?? opts.runWorkspaceId ?? null,
      opts.availableProjects,
      items[i]
    );
    const itemHome: ItemHome = projectPick
      ? { ...spaceHome, projectId: projectPick }
      : spaceHome;

    // Provenance: preserve the original note as a versioned-document entity that
    // every entity extracted from it links back to (source of truth + traceable).
    let srcRef: string | undefined;
    if (includeProvenance && items[i].body?.trim()) {
      srcRef = `src${i}`;
      // The note's own tags (frontmatter ∪ inline #tags) on the global `tags`
      // property — the provenance note IS the imported note — and its folder
      // path as data (`folder`), exactly as the default path keeps it.
      const folder = items[i].path.join("/");
      // Its frontmatter is kept as properties, as on the default path
      // (`buildImportProposal`): a key the body no longer carries is never lost.
      const metadata =
        items[i].metadata && typeof items[i].metadata === "object"
          ? items[i].metadata
          : {};
      const srcProperties: Record<string, unknown> = {
        ...metadata,
        ...(folder ? { folder } : {}),
        ...(items[i].tags && items[i].tags!.length > 0
          ? { tags: items[i].tags }
          : {}),
      };
      operations.push(
        applyHomeFields(
          {
            op: "create_entity" as const,
            ref: srcRef,
            profileSlug: "note",
            title: items[i].title || "Imported note",
            content: items[i].body, // → versioned document on materialize
            // A file's note always gets its body document, whatever its
            // length (a drawn-out record keeps the length rule, below).
            ...(items[i].body?.trim() ? { bodyAsDocument: true } : {}),
            ...(Object.keys(srcProperties).length > 0
              ? { properties: srcProperties }
              : {}),
          },
          itemHome
        )
      );
      sourceDocCount++;
      // Register for wikilink resolution — links target notes by their filename/title.
      srcRefByNormTitle.set(normTitle(items[i].title), srcRef);
      for (const alias of itemAliases(items[i])) {
        const k = normTitle(alias);
        if (k && !srcRefByNormTitle.has(k)) srcRefByNormTitle.set(k, srcRef);
      }
      srcRefOfItem[i] = srcRef;
    }
    if (!res) continue;
    // The units engine draws its own records (`drawUnitRecords`), each
    // `derived_from` its note, as below.
    const unitsOfNote = unitsEngine ? unitsOf[i] : undefined;
    if (unitsOfNote) {
      await drawUnitRecords(
        i,
        unitsOfNote,
        labelsOf[i] ?? new Map(),
        srcRef,
        itemHome,
        localToRef
      );
      if (srcRef)
        for (const entRef of new Set(localToRef.values()))
          operations.push({
            op: "create_relation",
            type: DRAWN_FROM_NOTE_RELATION,
            sourceRef: entRef,
            targetRef: srcRef,
          });
      continue;
    }
    extractedDrawn += res.entities.length;
    const source = sourceText(items[i].body ?? "");

    // The model's links between records of this note: how many each record
    // has, and whether a person is tied to it by a typed link (evidence that
    // it is an organisation, `extracted-records.ts` rule 4).
    const modelSlugByTempId = new Map(
      res.entities.map((e) => [e.tempId, e.profileSlug] as const)
    );
    const linksByTempId = new Map<string, number>();
    // Links that point TO a record from another of the note (rule 6: a
    // stand-in for the note has its facts hanging off it).
    const inboundByTempId = new Map<string, number>();
    const personLinked = new Set<string>();
    for (const rel of res.relations ?? []) {
      const a = rel.sourceTempId;
      const b = rel.targetTempId;
      if (a === b || !modelSlugByTempId.has(a) || !modelSlugByTempId.has(b))
        continue;
      linksByTempId.set(a, (linksByTempId.get(a) ?? 0) + 1);
      linksByTempId.set(b, (linksByTempId.get(b) ?? 0) + 1);
      inboundByTempId.set(b, (inboundByTempId.get(b) ?? 0) + 1);
      if (!GENERIC_LINK_TYPES.has(rel.relationType || "")) {
        if (modelSlugByTempId.get(a) === "person") personLinked.add(b);
        if (modelSlugByTempId.get(b) === "person") personLinked.add(a);
      }
    }

    // First the verdict on every record of the note, then its cap: the ones
    // with the most of their own are kept (rule 5).
    const reviewed = res.entities.map((e) => {
      const rawTitle = String(e.title ?? items[i].title ?? "Untitled");
      // A fallback "whole note" entity, unless that text is the note itself.
      const titleIsBody =
        rawTitle.length > 120 && !copiesSource(rawTitle, source);
      // A whole-note fallback names itself by its first line, shortened at a
      // clause or word — never cut mid-word, never "…" (c-auto-titles).
      const shortTitle =
        shortenTitle(rawTitle.split("\n")[0]) || items[i].title || "Untitled";
      // An alias of a vault note is that note's subject, under its name.
      const title = aliasTitleByNorm.get(normTitle(shortTitle)) ?? shortTitle;
      const modelSlug = opts.validSlugs.has(e.profileSlug)
        ? e.profileSlug
        : "note";
      // The contract a drawn-out record meets (`extracted-records.ts`): its
      // kind, what of its body is its own, whether it is made at all.
      const verdict = reviewExtractedRecord(
        {
          slug: modelSlug,
          title,
          ...(typeof e.content === "string" ? { content: e.content } : {}),
          ...(typeof e.description === "string"
            ? { description: e.description }
            : {}),
          ...(typeof e.excerpt === "string" ? { excerpt: e.excerpt } : {}),
          ...(e.properties ? { properties: e.properties } : {}),
        },
        source,
        opts.validSlugs,
        {
          ...(opts.kindShapes ? { kinds: opts.kindShapes } : {}),
          linkedToRecord: (linksByTempId.get(e.tempId) ?? 0) > 0,
          linkedToPerson: personLinked.has(e.tempId),
          // Rule 8 reads the whole note, its frontmatter included.
          noteHeader: [
            items[i].title,
            ...(items[i].tags ?? []),
            JSON.stringify(items[i].metadata ?? {}),
          ].join("\n"),
          noteTags: items[i].tags ?? [],
          // Rule 6 needs the note it restates: only a note made here.
          ...(srcRef
            ? {
                linkedFromRecords: inboundByTempId.get(e.tempId) ?? 0,
                sourceTitle: items[i].title,
              }
            : {}),
        }
      );
      return { e, rawTitle, titleIsBody, title, verdict };
    });
    // One record per section of the note, folded into it (rule 6), under its
    // own reason: a part of the note is not the note, so it never describes
    // it. Only into a note made here; before the cap, which counts kept
    // records.
    const drawn = reviewed.map(({ e, verdict }) => ({
      keep: verdict.keep,
      slug: verdict.slug,
      ...(verdict.urlKey ? { urlKey: verdict.urlKey } : {}),
      ...(verdict.drawnAsIdentity ? { drawnAsIdentity: true } : {}),
      excerpt: verdict.excerpt ?? e.excerpt ?? e.properties?.excerpt,
    }));
    // Each record folded by that rule → the one kept instead (null: none).
    let keptInstead = new Map<number, number | null>();
    if (srcRef) {
      const past = recordsPastSectionLimit(drawn, items[i].body ?? "");
      keptInstead = past;
      for (const k of past.keys()) {
        const entry = reviewed[k]!;
        entry.verdict = {
          ...entry.verdict,
          keep: false,
          dropReason: "section-limit",
        };
      }
    }
    const overCap = recordsOverCap(
      reviewed.map(({ e, verdict }) => ({
        weight: verdict.keep
          ? ownContentWeight(verdict, linksByTempId.get(e.tempId) ?? 0)
          : 0,
        counted: countsAgainstNoteCap(verdict),
        signal: verdict.keep ? passageSignal(verdict.excerpt) : 0,
      })),
      drawnRecordCap(items[i].body ?? "")
    );
    // Each record its section folded behind one that is made → that one, and
    // its place in the line: it takes that place if the made one only repeats
    // an older copy of the note (`settleAgainstPod`).
    const runnerUpOf = new Map<number, { kept: number; rank: number }>();
    if (srcRef) {
      reviewed.forEach(({ verdict }, k) => {
        if (!verdict.keep || overCap.has(k)) return;
        sectionRunnersUp(drawn, items[i].body ?? "", k).forEach((next, rank) =>
          runnerUpOf.set(next, { kept: k, rank })
        );
      });
    }
    const heldAside: Array<{
      kept: number;
      rank: number;
      next: SectionRunnerUp;
    }> = [];

    for (const [
      k,
      { e, rawTitle, titleIsBody, title, verdict },
    ] of reviewed.entries()) {
      inventedFieldsDropped += verdict.inventedFields.length;
      // A runner-up of its section (`runnerUpOf`): made below as any record,
      // but held aside, uncounted, until it takes the kept one's place.
      let standby:
        { kept: number; rank: number; fold: ImportFoldedRecord } | undefined;
      // A record the pod already holds is linked to it, passage or not.
      const held =
        verdict.describedOnly &&
        Boolean(await opts.resolveExisting?.(verdict.slug, title));
      if ((!verdict.keep && !held) || overCap.has(k)) {
        const reason: ExtractedRecordDropReason = verdict.keep
          ? "over-note-cap"
          : (verdict.dropReason ?? "no-own-content");
        extractedDropped[reason]++;
        const kept =
          reason === "section-limit" ? keptInstead.get(k) : undefined;
        const fold: ImportFoldedRecord = {
          title,
          file: items[i].sourceFile ?? items[i].title,
          reason,
          ...(typeof kept === "number"
            ? {
                keptTitle: reviewed[kept]!.title,
                ...(overCap.has(kept) ? { keptPastCap: true } : {}),
              }
            : {}),
        };
        // Every drop is listed, a copy and a record with nothing of its own
        // included: its links go to the note all the same.
        extractedFolded.push(fold);
        const line = runnerUpOf.get(k);
        if (line && reason === "section-limit") standby = { ...line, fold };
        // A stand-in for the note (rule 6): its own description goes to the
        // note, added to any it has (finding e05f534c).
        // What is said of one part of a long note is not the note's
        // description (`summarisesNote`).
        if (
          verdict.dropReason === "restates-note" &&
          verdict.summarisesNote &&
          srcRef &&
          verdict.description
        ) {
          describeSourceNote(operations, srcRef, verdict.description);
          // The note took the stand-in's description: said on its card.
          addImportChange(changedBy, srcRef, "restatement-folded");
        }
        if (!standby) continue;
      }
      // What the rules changed on it: a runner-up keeps its own until made.
      const changes: ImportChangedBy = standby ? {} : changedBy;
      // A copy was taken OUT only when the record does not end up quoting the
      // note anyway: rule 7 makes the verified passage the body of a record
      // that lost its own (`verdict.excerpt`), and then nothing may claim the
      // passage left the record.
      const copyTakenOut = verdict.copiedSection && !verdict.excerpt;
      if (copyTakenOut && !standby) sectionCopiesRemoved++;
      if (verdict.retypedFrom && !standby) {
        const k = `${verdict.retypedFrom}>${verdict.slug}`;
        kindCorrected[k] = (kindCorrected[k] ?? 0) + 1;
      }
      const slug = verdict.slug;
      // A link-only record is one per link, whatever its title.
      const key = verdict.urlKey
        ? `url|${verdict.urlKey}`
        : `${slug}|${variantTitleKey(title)}`;

      const existing = refByKey.get(key);
      if (existing) {
        // A runner-up the note already gives is no runner-up.
        if (standby) continue;
        // First wins: do NOT re-home the original create_entity op.
        duplicatesMerged++;
        addImportChange(changedBy, existing, "duplicate-merged");
        localToRef.set(e.tempId, existing);
        continue;
      }

      const ref = standby ? `ru${runnerUpCounter++}` : `e${refCounter++}`;
      drawnRecordRefs.add(ref);
      // Held aside, nothing else of the run joins it or links to it.
      if (!standby) {
        refByKey.set(key, ref);
        localToRef.set(e.tempId, ref);
      }
      const sourceFile = items[i].sourceFile;
      /** The record's row, made, or held aside with what draws it from its note. */
      const emit = (
        op: Extract<CompositeProposalOperation, { op: "create_entity" }>
      ) => {
        if (!standby) return void operations.push(op);
        heldAside.push({
          kept: standby.kept,
          rank: standby.rank,
          next: {
            operations: [
              op,
              ...(srcRef
                ? [
                    {
                      op: "create_relation" as const,
                      type: DRAWN_FROM_NOTE_RELATION,
                      sourceRef: ref,
                      targetRef: srcRef,
                    },
                  ]
                : []),
            ],
            changedBy: changes,
            folded: standby.fold,
          },
        });
      };

      // Merge into the EXISTING graph: a confident title+type match against the
      // live workspace links to that entity (existingEntityId) instead of
      // creating a duplicate — the vault grows ONE graph, not islands.
      const existingId = opts.resolveExisting
        ? await opts.resolveExisting(slug, title)
        : null;
      if (existingId) {
        emit(
          applyHomeFields(
            {
              op: "create_entity" as const,
              ref,
              profileSlug: slug,
              title,
              existingEntityId: existingId,
            },
            itemHome
          )
        );
        if (!standby) linkedToExisting++;
        continue;
      }
      if (sourceFile) recordSourceFileByRef.set(ref, sourceFile);
      // What the rules changed on this record, and why: shown on its card.
      if (verdict.retypedFrom)
        addImportChange(changes, ref, "kind-corrected", {
          from: verdict.retypedFrom,
          to: verdict.slug,
        });
      if (copyTakenOut) addImportChange(changes, ref, "section-copy-removed");
      if (verdict.inventedFields.length > 0)
        addImportChange(changes, ref, "invented-fields-dropped", {
          fields: verdict.inventedFields,
        });
      if (verdict.repeatedFields?.length)
        addImportChange(changes, ref, "repeated-fields-dropped", {
          fields: verdict.repeatedFields,
        });

      // Body precedence: the model's own `content` field (prompt rule 12 — the
      // entity's long-form prose) FIRST; then a "whole note" fallback title;
      // then a description long enough to deserve a document. Without the first
      // arm every model-supplied body was dropped and typed entities carried no
      // prose at all.
      // A body or description that copies its source note was taken out by
      // the verdict (`content` may then be the verified passage, rule 7).
      // Out of a note made here, only the note's own words become a body.
      const mayBeBody = (text: string) => !srcRef || isInNote(text, source);
      const longBody =
        verdict.content !== undefined
          ? verdict.content
          : titleIsBody && mayBeBody(rawTitle)
            ? rawTitle
            : verdict.description !== undefined &&
                shouldMaterializeAsDocument(verdict.description) &&
                mayBeBody(verdict.description)
              ? verdict.description
              : undefined;
      const shortDescription =
        !longBody && verdict.description
          ? String(verdict.description).slice(0, 2000)
          : undefined;
      const checked = await preflightRecord(
        {
          slug,
          title,
          properties: verdict.properties,
          ...(longBody ? { longBody } : {}),
          claimFrom: [title, e.description],
          passage:
            verdict.excerpt ??
            (verdict.content && isInNote(verdict.content, source)
              ? verdict.content
              : undefined),
        },
        source,
        opts.validateEntity,
        deps
      );
      const effectiveSlug = checked.slug;
      if (effectiveSlug !== slug && !standby) {
        degradedToNote++;
        degradedByProfile[slug] = (degradedByProfile[slug] ?? 0) + 1;
      }

      const op: Extract<CompositeProposalOperation, { op: "create_entity" }> =
        applyHomeFields(
          {
            op: "create_entity",
            ref,
            profileSlug: effectiveSlug,
            title,
            properties: checked.properties,
          },
          itemHome
        );
      if (longBody) {
        op.content = longBody;
        if (!standby) documentCount++;
      } else if (shortDescription) {
        op.description = shortDescription;
      }
      // A record made with no passage of its note as body is hollow (rule 7),
      // a link aside.
      if (
        !(longBody && isInNote(longBody, source)) &&
        !verdict.urlKey &&
        !standby
      ) {
        extractedWithoutExcerpt++;
        if (verdict.excerptRejected) extractedExcerptRejected++;
      }
      emit(op);
      if (!standby) byType[effectiveSlug] = (byType[effectiveSlug] ?? 0) + 1;
    }
    // Each kept record's runners-up, best first, under the ref it is made as.
    for (const { kept, next } of heldAside.sort((a, b) => a.rank - b.rank)) {
      const ref = localToRef.get(reviewed[kept]!.e.tempId);
      if (!ref) continue;
      sectionRunnersUpByRef.set(ref, [
        ...(sectionRunnersUpByRef.get(ref) ?? []),
        next,
      ]);
    }

    // Provenance links: each record drawn out of the note `derived_from` it
    // (`DRAWN_FROM_NOTE_RELATION`), never the generic `references`, which is
    // left for what a note really references. A cross-note duplicate
    // therefore links back to EVERY note it appeared in.
    if (srcRef) {
      for (const entRef of new Set(localToRef.values())) {
        operations.push({
          op: "create_relation",
          type: DRAWN_FROM_NOTE_RELATION,
          sourceRef: entRef,
          targetRef: srcRef,
        });
      }
    }

    for (const rel of res.relations ?? []) {
      const sourceRef = localToRef.get(rel.sourceTempId);
      const targetRef = localToRef.get(rel.targetTempId);
      if (!sourceRef || !targetRef || sourceRef === targetRef) continue;
      // Not filed (decision 7bb56f4d): the model ties unrelated topics of one
      // note together. It is still read above as evidence of a record's kind.
      aiLinkedPairs.add([sourceRef, targetRef].sort().join("|"));
    }
  }

  // 3. Wikilink resolution pass — emit `references` relations from each source
  //    note's provenance entity to the target note's provenance entity (or an
  //    existing workspace entity matched via resolveExisting). This preserves
  //    the full Obsidian link graph that extractWikilinks() already parsed.
  //
  //    Dedup set is pre-seeded with relations already emitted (provenance links)
  //    so we never emit a duplicate op for the same (source, target) pair.
  let wikilinkLinksResolved = 0;
  let wikilinkLinksUnresolved = 0;

  if (includeProvenance && srcRefByNormTitle.size > 0) {
    // Pre-seed the dedup set from ops already emitted so far.
    const emittedRelationKeys = new Set<string>();
    for (const op of operations) {
      if (op.op === "create_relation") {
        emittedRelationKeys.add(`${op.sourceRef}|${op.targetRef}`);
      }
    }

    // Memoize workspace lookups: hub notes are linked from many notes, and
    // without this each occurrence fires a separate resolveExisting search.
    const resolvedExistingByKey = new Map<string, string | null>();

    // For each item that has a provenance entity, resolve its wikilinks.
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item.links || item.links.length === 0) continue;
      const srcRef = srcRefOfItem[i];
      if (!srcRef) continue; // item had no body → no provenance entity → skip

      for (const link of item.links) {
        const targetKey = normTitle(link.targetName);

        // (a) Resolve against the batch's own provenance title map.
        let targetRef = srcRefByNormTitle.get(targetKey) ?? null;

        // (b) If not in the batch and resolveExisting is available, try the
        //     live workspace. We search as profileSlug="note" — the provenance
        //     entities are always notes and wikilinks target notes by filename.
        //     A hit returns the real entity id; we reference it directly in the
        //     op (the materializer handles ref→id resolution for existing ids).
        if (!targetRef && opts.resolveExisting) {
          let existingId = resolvedExistingByKey.get(targetKey);
          if (existingId === undefined) {
            existingId = await opts.resolveExisting("note", link.targetName);
            resolvedExistingByKey.set(targetKey, existingId);
          }
          if (existingId) {
            // Use a synthetic ref that encodes the existing id so the
            // materializer can resolve it. The convention for existingEntityId
            // ops is already used elsewhere in this file (see linkedToExisting).
            const existingRef = `existing_wl_${existingId}`;
            // Only emit the anchor op once per unique existing entity.
            if (!refByKey.has(`existing_wl|${existingId}`)) {
              refByKey.set(`existing_wl|${existingId}`, existingRef);
              operations.push({
                op: "create_entity",
                ref: existingRef,
                profileSlug: "note",
                title: link.targetName,
                existingEntityId: existingId,
              });
            }
            targetRef = refByKey.get(`existing_wl|${existingId}`) ?? null;
          }
        }

        if (!targetRef || targetRef === srcRef) {
          // Self-link or genuinely unresolved — skip silently, count it.
          wikilinkLinksUnresolved++;
          continue;
        }

        const dedupKey = `${srcRef}|${targetRef}`;
        if (emittedRelationKeys.has(dedupKey)) continue;
        emittedRelationKeys.add(dedupKey);

        operations.push({
          op: "create_relation",
          type: "references",
          sourceRef: srcRef,
          targetRef,
        });
        wikilinkLinksResolved++;
      }
    }
  }

  // Multi-home observability: tally create_entity ops by pinned workspace.
  const homesByWorkspace: Record<string, number> = {};
  for (const op of operations) {
    if (op.op !== "create_entity") continue;
    const key = op.targetWorkspaceId ?? "podWide";
    homesByWorkspace[key] = (homesByWorkspace[key] ?? 0) + 1;
  }

  let structureMeta: StructureRunMeta | null = null;
  for (const r of extracted) {
    structureMeta = mergeStructureRunMeta(structureMeta, r?.meta);
  }
  // The engine asked for is the run's, recorded so a rerun replays it, with
  // why it fell back. Nothing answered: no model, said as such.
  if (opts.engine === "units") {
    structureMeta = {
      ...(structureMeta ?? {
        engine: "degraded",
        model: null,
        provider: null,
        promptVersion: "unknown",
      }),
      importEngine: "units",
      ...(engineFallback ? { engineFallback } : {}),
    };
  }

  return {
    operations,
    structureMeta,
    recordSourceFileByRef,
    sectionRunnersUp: sectionRunnersUpByRef,
    drawnRecordRefs,
    unansweredNoteRefs,
    stats: {
      itemsProcessed,
      itemsFailed,
      notStructured,
      emptySkipped,
      entityCount: operations.filter((o) => o.op === "create_entity").length,
      relationCount: operations.filter((o) => o.op === "create_relation")
        .length,
      duplicatesMerged,
      aiLinksDropped: aiLinkedPairs.size,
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
      sourceDocCount,
      suggestedWorkspaceId,
      byType,
      wikilinkLinksResolved,
      wikilinkLinksUnresolved,
      homesByWorkspace,
      ...(opts.engine === "units" ? { importEngine: "units" as const } : {}),
      ...(engineFallback ? { engineFallback } : {}),
      ...(unitsRun.stopped && unitsStats?.notLabelled
        ? { unitsStopped: unitsRun.stopped }
        : {}),
      ...(Object.keys(notStructuredWhy).length > 0 ? { notStructuredWhy } : {}),
      ...(unitsStats
        ? { units: unitsStats, unitsModel: unitsRun.pin.model ?? null }
        : {}),
    },
  };
}
