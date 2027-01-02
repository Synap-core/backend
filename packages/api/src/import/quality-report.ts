/**
 * Import quality report — pure module for continuous improvement.
 *
 * Given a structured import graph (ops + corpus map + homes), produces a
 * machine-readable + human-readable report so the user can:
 *   refuse → inspect → adjust (home-map, re-run) → apply when pleased.
 *
 * No I/O. Composable: used by analyze, CLI, future UI/digest.
 */

import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import type { ImportHomesSummary } from "../services/import/structuring.js";
import { importBodyHash } from "./import-stable-identity.js";

export type QualitySeverity = "info" | "warn" | "blocker";

export type QualityFinding = {
  id: string;
  severity: QualitySeverity;
  message: string;
  /** Optional metric for dashboards */
  metric?: number;
};

/** A record folded into its note, as a reviewer reads it. */
export type QualityFoldedRecord = {
  title: string;
  /** The file of its note. */
  file: string;
  /** The one condition that folded it, in plain words. */
  reason: string;
  /** The record its section gave instead, when there is one. */
  keptTitle?: string;
  /** Units engine: the unit left out, by its place in its note. */
  unit?: number;
  /** Units engine: the passage left out, at most `LEFT_OUT_TEXT_MAX`. */
  text?: string;
  /** The item filed for the passage, dropped until someone takes it back. */
  ref?: string;
};

export const LEFT_OUT_TEXT_MAX = 600;

/** A passage cut at the last word that fits, marked "…". Pure. */
function capPassage(text: string): string {
  if (text.length <= LEFT_OUT_TEXT_MAX) return text;
  const head = text
    .slice(0, LEFT_OUT_TEXT_MAX + 1)
    .replace(/\s+\S*$/, "")
    .slice(0, LEFT_OUT_TEXT_MAX);
  return `${head}…`;
}

export type ImportQualityReport = {
  /** 0–100 composite score (heuristic, not academic) */
  score: number;
  summary: string;
  counts: {
    filesProcessed?: number;
    filesFailed?: number;
    /** Files imported as their own note only: the model gave no answer. */
    filesNotStructured?: number;
    /** Empty files: nothing to import, skipped and named. */
    filesEmpty?: number;
    createEntities: number;
    createRelations: number;
    containers: number;
    contentEntities: number;
    linkedExisting: number;
    byProfile: Record<string, number>;
    /**
     * Entities the schema preflight could not materialize under their extracted
     * profile and which were emitted as notes instead. >0 means the extraction
     * under-filled a profile's required properties.
     */
    degradedToNote?: number;
    /** Entities that carry a long-form body (a linked document on materialize). */
    withContent: number;
    /** Non-container entities that carry at least one property. */
    withProperties: number;
    /**
     * What the run would lose or blur, counted so a high score cannot hide
     * it (audit 9b1fb0bb: 95/100 while 5 files lost their body). Present
     * when the caller measured it (`measureImportIntegrity`).
     */
    lostBodies?: number;
    /** Files whose text is proposed as an update of a name-matched record. */
    proposedUpdates?: number;
    foldedFiles?: number;
    pathTwins?: number;
    /** Records drawn out of notes (not a file's own note). */
    extracted?: number;
    /** Of those: no body and no description. */
    extractedWithoutBody?: number;
    /** Of those: nothing of their own (no body, description or field). */
    extractedEmpty?: number;
    /** Of those: no passage of their note was quoted and found in it (hollow). */
    extractedWithoutExcerpt?: number;
    /** Of those: a passage was quoted but did not pass the check. */
    extractedExcerptRejected?: number;
    /** Fields dropped as invented: a status the note never states, "Other". */
    inventedFieldsDropped?: number;
    /** Records folded into their file note because they restated it. */
    restatementsFolded?: number;
    /** Records an earlier import drew from a note: linked, not made again. */
    drawnBeforeLinked?: number;
    /** Records that only repeated an older copy of their note: not made. */
    drawnBeforeFolded?: number;
    /** Links the pod already holds: not filed again. */
    existingEdgesSkipped?: number;
    /**
     * Links made by rule: a record's passage names another record of the run,
     * so it `mentions` it (`namedRecordLinks`). Never made by the AI.
     */
    mentionsByRule?: number;
    /**
     * Records the AI drew out of notes (`accountDrawnRecords`): each is made,
     * merged into another record of the run, or folded into its note and
     * listed. Present when the caller passed `drawn`.
     */
    drawn?: number;
    drawnMade?: number;
    drawnMerged?: number;
    drawnFolded?: number;
    /**
     * Units engine (plan 4ad38d8f): the notes' units, each made into a
     * record, merged into one (of the run or of the pod), skipped with its
     * reason (`foldedRecords`), or joined to the record of the earlier unit
     * whose idea it continues. The same numbers as `drawn*`, under the
     * engine's own words: units = made + merged + skipped + joined.
     */
    units?: number;
    unitsMade?: number;
    unitsMerged?: number;
    unitsSkipped?: number;
    unitsJoined?: number;
    /** Joins the pod refused or the IS dropped: each unit made as its own record. */
    unitsJoinRefused?: number;
    /** Units engine: the model that labelled them; null when no batch was answered. */
    unitsModel?: string | null;
    /** Units engine: records whose kind the evidence table changed from the label's. */
    kindDisagreements?: number;
  };
  hierarchy: {
    containerCount: number;
    parentOfEdges: number;
    /** Folders whose folder note parents the folder's other notes. */
    folderNotes?: number;
    intentCounts?: Record<string, number>;
  };
  homes: {
    multiHome: boolean;
    byWorkspace: Record<string, number>;
    podWide: number;
    byProject: Record<string, number>;
  };
  findings: QualityFinding[];
  /**
   * Every record folded into its note, none left out (the `folded-records`
   * finding names the first ones only).
   */
  foldedRecords?: QualityFoldedRecord[];
  /** Ordered upgrade suggestions for the refuse→improve loop */
  nextUpgrades: string[];
};

export type QualityReportInput = {
  operations: CompositeProposalOperation[];
  homes?: ImportHomesSummary | null;
  stats?: Record<string, unknown> | null;
  /** The import's corpus map summary (`planFolderHandling`). */
  corpusMap?: {
    folders?: number;
    folderNotes?: number;
    intentCounts?: Record<string, number>;
  } | null;
  itemCount?: number;
  /**
   * The space the run lands in. Set, records with no pin of their own land
   * there (or pod-wide, for a pod-scope kind): "all pod-wide" is no finding.
   */
  runWorkspaceId?: string | null;
  /**
   * Did the AI read the items? A deterministic import (the default, decision
   * D4) makes one note per file by design: one kind is no finding then.
   */
  aiStructured?: boolean;
  /** What the run loses or blurs (`measureImportIntegrity`). */
  integrity?: ImportIntegrity | null;
  /**
   * The op refs of the files' own notes (one per file): every other created
   * record was drawn out of a note, and is measured as such.
   */
  fileRefs?: ReadonlySet<string>;
  /**
   * The rows given to records drawn out of notes (`refs`, runners-up held
   * aside included) and those later folded into another row of the run
   * (`mergedRows`: same identity, same pod record). With
   * `stats.extractedDrawn`, every drawn record is accounted for.
   */
  drawn?: { refs: ReadonlySet<string>; mergedRows: Iterable<string> };
};

/** What a run would lose or blur, by name (lists capped, counts complete). */
export type ImportIntegrity = {
  /** Files whose text would not land: folded into another row, or linked by name. */
  lostBodies: string[];
  /** Files folded into another row of the run. */
  foldedFiles: string[];
  /**
   * Files linked by name to an older record with other text, whose text is
   * proposed as an update of that record (`planNameMatchedTextUpdates`):
   * not lost, the reviewer decides.
   */
  proposedUpdates?: string[];
  /** Paths written in two Unicode forms (NFC / NFD) for one file name. */
  pathTwins: string[];
};

/**
 * Whether the pod record a file's row was linked to by NAME already holds the
 * file's text (finding 2a73c037: a moved or re-copied vault was refused for
 * "lost bodies" whose pod copy had the same path and the same hash).
 *  - The record carries the hash an import stored (`contentHash`, the file's
 *    whole text): `same` when it equals the file's, else `different`.
 *  - It carries none (made before stable keys, or by hand): its body decides,
 *    compared as the pod stores a body (`importBodyHash`). `unknown` until the
 *    caller has read that body (`pod.body` undefined); a record with no body
 *    at all does not hold the text.
 * Pure.
 */
export function podHoldsFileText(
  file: { contentHash?: string; body: string; title: string },
  pod: {
    title: string | null;
    properties: Record<string, unknown>;
    /** Its body document's text; null when it has none; undefined: not read. */
    body?: string | null;
  }
): "same" | "different" | "unknown" {
  const stored = pod.properties.contentHash;
  if (typeof stored === "string" && stored.length > 0) {
    return file.contentHash !== undefined && stored === file.contentHash
      ? "same"
      : "different";
  }
  if (pod.body === undefined) return "unknown";
  const inline = pod.properties.content;
  const podBody =
    pod.body ?? (typeof inline === "string" ? inline : null) ?? "";
  if (!podBody.trim()) return "different";
  return importBodyHash(podBody, pod.title) ===
    importBodyHash(file.body, file.title)
    ? "same"
    : "different";
}

/**
 * Measure what a run loses or blurs. `refOfItem(i)` is item i's own row; a
 * row folded into another (`foldedInto`) or linked by name to an older pod
 * record (`linkedByName`) does not write that file's text, unless that record
 * already holds it (`linkedSameText`, `podHoldsFileText`): nothing is lost
 * then, nor when the file's text is proposed as an update of that record
 * (`proposedUpdates`, listed apart: the reviewer decides). `knownPaths` are the paths the source root stored before (as stored).
 * Pure.
 */
export function measureImportIntegrity(args: {
  items: ReadonlyArray<{ body?: string; sourceFile?: string; title: string }>;
  refOfItem: (i: number) => string | undefined;
  foldedInto?: ReadonlyMap<string, string>;
  linkedByName?: ReadonlySet<string>;
  /** Rows linked by name to a pod record that holds the same text. */
  linkedSameText?: ReadonlySet<string>;
  /** Rows linked by name whose file's text is proposed as an update. */
  proposedUpdates?: ReadonlySet<string>;
  /** The run's paths as the caller sent them (before NFC). */
  rawPaths: ReadonlyArray<string>;
  knownPaths?: Iterable<string>;
}): ImportIntegrity {
  const foldedFiles: string[] = [];
  const lostBodies: string[] = [];
  const proposedUpdates: string[] = [];
  args.items.forEach((item, i) => {
    if (!item.sourceFile || !item.body?.trim()) return;
    const ref = args.refOfItem(i);
    if (!ref) return;
    const folded = args.foldedInto?.has(ref) ?? false;
    if (folded) foldedFiles.push(item.sourceFile);
    const linkedByName = args.linkedByName?.has(ref) ?? false;
    const proposed = linkedByName && (args.proposedUpdates?.has(ref) ?? false);
    if (proposed && !folded) proposedUpdates.push(item.sourceFile);
    const linkedAway =
      linkedByName && !proposed && !(args.linkedSameText?.has(ref) ?? false);
    if (folded || linkedAway) lostBodies.push(item.sourceFile);
  });
  // Two spellings of one path inside the run (two files would be one), or
  // among the root's stored keys (an earlier run made the same file twice).
  // A run in one form against keys stored in the other is matched: no twin.
  const twinsOf = (paths: Iterable<string>): string[] => {
    const spellings = new Map<string, Set<string>>();
    for (const p of paths) {
      const key = p.normalize("NFC");
      const set = spellings.get(key) ?? new Set<string>();
      set.add(p);
      spellings.set(key, set);
    }
    return [...spellings].filter(([, set]) => set.size > 1).map(([k]) => k);
  };
  const pathTwins = [
    ...new Set([...twinsOf(args.rawPaths), ...twinsOf(args.knownPaths ?? [])]),
  ].sort();
  return { lostBodies, foldedFiles, pathTwins, proposedUpdates };
}

/** Bookkeeping fields: a record holding only these has nothing of its own. */
const isBookkeepingKey = (k: string): boolean =>
  [
    "title",
    "provenance",
    "tags",
    "folder",
    "source",
    "status",
    "importSourceDocumentId",
    "importSource",
  ].includes(k) ||
  /status$/i.test(k) ||
  /confidence$/i.test(k);

/** A claim as compared with its title: case and a final period ignored. */
const claimKey = (text: string): string =>
  text
    .trim()
    .replace(/(?<!\.)\.+$/, "")
    .trim()
    .toLowerCase();

/** No body, no description and no field beyond bookkeeping: only a name. */
function hasNothingOfItsOwn(
  op: Extract<CompositeProposalOperation, { op: "create_entity" }>
): boolean {
  const said = [op.content, op.properties?.content, op.description].some(
    (v) => typeof v === "string" && v.trim()
  );
  const fields = Object.entries(op.properties ?? {}).some(
    ([k, v]) =>
      !isBookkeepingKey(k) &&
      v !== null &&
      v !== undefined &&
      v !== "" &&
      !(Array.isArray(v) && v.length === 0)
  );
  return !said && !fields;
}

/** A measured defect costs by its share of the records it can happen to. */
const shareCost = (count: number, of: number): number =>
  of > 0 ? Math.round(Math.min(15, (count / of) * 20)) : 0;

function isCreate(
  op: CompositeProposalOperation
): op is Extract<CompositeProposalOperation, { op: "create_entity" }> {
  return op.op === "create_entity";
}

/** Why a record was folded into its note, in the review's words (`extractedFolded`). */
const FOLD_REASON_LABELS: Record<string, string> = {
  "restates-note": "it restates the note",
  "over-note-cap": "past the note's record limit",
  "section-copy": "it only copied the note's text, nothing of its own was left",
  "no-own-content":
    "no passage of the note carries it and it has no field of its own",
  "older-copy": "it only repeats an older copy of the note",
};

/** Where every record drawn out of a note ended (`accountDrawnRecords`). */
export type DrawnRecordAccount = {
  drawn: number;
  /** Still a row of the run: made, or linked to an older record. */
  made: number;
  /** One record with another of the run: a same-run duplicate, or a row folded into another. */
  merged: number;
  /** Folded into its note and listed (`foldedRecords`). */
  folded: number;
  /** Units engine: units whose text joined the record of the unit they continue. */
  joined?: number;
};

/**
 * Every record the AI drew ends made, merged, listed or (units engine)
 * joined to another record's body: `made` is counted on
 * the final rows (the drawn refs still there), so a stage that drops a row
 * without saying so leaves `drawn` above the sum. Pure.
 */
export function accountDrawnRecords(args: {
  drawn: number;
  operations: ReadonlyArray<CompositeProposalOperation>;
  refs: ReadonlySet<string>;
  /** Same-run duplicates, never given a row. */
  duplicates: number;
  mergedRows: Iterable<string>;
  folded: number;
  joined?: number;
}): DrawnRecordAccount {
  const made = new Set(
    args.operations.flatMap((op) =>
      op.op === "create_entity" && op.ref && args.refs.has(op.ref)
        ? [op.ref]
        : []
    )
  ).size;
  const mergedRows = new Set(
    [...args.mergedRows].filter((ref) => args.refs.has(ref))
  ).size;
  return {
    drawn: args.drawn,
    made,
    merged: args.duplicates + mergedRows,
    folded: args.folded,
    ...(args.joined ? { joined: args.joined } : {}),
  };
}

/**
 * The one condition that folded a record. Under "section-limit", a kept title
 * says another record of its section was preferred; none says the section is
 * too short to give any.
 */
function foldReason(f: {
  reason: string;
  keptTitle?: string;
  keptPastCap?: boolean;
  skipReason?: string;
}): string {
  if (f.reason === "skipped")
    return `left out: ${f.skipReason ?? "no reason given"}`;
  if (f.reason !== "section-limit")
    return FOLD_REASON_LABELS[f.reason] ?? f.reason;
  if (!f.keptTitle) return "its section is too short to give a record";
  return f.keptPastCap
    ? `its section gives one record, and "${f.keptTitle}" was preferred, itself past the note's record limit`
    : `its section gives one record, and "${f.keptTitle}" was kept`;
}

/** A finding's message names this many; the rest are counted. */
const LISTED_MAX = 20;

/**
 * Build a quality report from a proposed import graph.
 */
export function buildImportQualityReport(
  input: QualityReportInput
): ImportQualityReport {
  const ops = input.operations ?? [];
  const creates = ops.filter(isCreate);
  const relations = ops.filter((o) => o.op === "create_relation");
  const parentOf = relations.filter(
    (o) => o.op === "create_relation" && o.type === "parent_of"
  );

  const byProfile: Record<string, number> = {};
  let containers = 0;
  let contentEntities = 0;
  let linkedExisting = 0;
  let withContent = 0;
  let withProperties = 0;

  let extracted = 0;
  let extractedWithoutBody = 0;
  let extractedEmpty = 0;
  // What a reviewer counts on the records themselves (review of round 30: the
  // score said 85, the reader 74). Records linked to an older one are not made.
  let knowledge = 0;
  let claimRepeatsTitle = 0;
  let drawnAsNote = 0;
  let made = 0;
  let emptyMade = 0;
  for (const op of creates) {
    byProfile[op.profileSlug] = (byProfile[op.profileSlug] ?? 0) + 1;
    if (input.fileRefs && op.ref && !op.existingEntityId) {
      const isFileNote =
        input.fileRefs.has(op.ref) ||
        op.properties?.isContainer === true ||
        typeof op.properties?.corpusIntent === "string";
      if (!isFileNote) {
        extracted++;
        if (op.profileSlug === "note") drawnAsNote++;
        const body =
          (typeof op.content === "string" && op.content.trim()) ||
          (typeof op.properties?.content === "string" &&
            op.properties.content.trim());
        const description =
          typeof op.description === "string" && op.description.trim();
        if (!body && !description) {
          extractedWithoutBody++;
          const fields = Object.entries(op.properties ?? {}).some(
            ([k, v]) =>
              !isBookkeepingKey(k) &&
              v !== null &&
              v !== undefined &&
              v !== "" &&
              !(Array.isArray(v) && v.length === 0)
          );
          if (!fields) extractedEmpty++;
        }
      }
    }
    const isCont =
      op.properties?.isContainer === true ||
      typeof op.properties?.corpusIntent === "string";
    if (isCont) containers++;
    else {
      contentEntities++;
      // Fill measured on CONTENT entities only — a corpus-map container's
      // properties are structural bookkeeping, not extracted knowledge.
      if (op.content && op.content.trim().length > 0) withContent++;
      if (op.properties && Object.keys(op.properties).length > 0)
        withProperties++;
    }
    if (op.existingEntityId) linkedExisting++;
    else {
      const claim = op.properties?.ek_claim;
      if (op.profileSlug === "knowledge") {
        knowledge++;
        if (
          typeof claim === "string" &&
          typeof op.title === "string" &&
          claimKey(claim) === claimKey(op.title)
        )
          claimRepeatsTitle++;
      }
      if (!isCont) {
        made++;
        // A drawn record with nothing is `empty-extracted`'s, counted once.
        const drawnRecord =
          input.fileRefs && op.ref && !input.fileRefs.has(op.ref);
        if (!drawnRecord && hasNothingOfItsOwn(op)) emptyMade++;
      }
    }
  }

  const homes = input.homes ?? {
    byWorkspace: {},
    podWide: 0,
    byProject: {},
    multiHome: false,
  };

  const stats = input.stats ?? {};
  const filesProcessed =
    typeof stats.itemsProcessed === "number"
      ? stats.itemsProcessed
      : input.itemCount;
  const filesFailed =
    typeof stats.itemsFailed === "number" ? stats.itemsFailed : undefined;
  const names = (v: unknown): string[] | undefined =>
    Array.isArray(v)
      ? v.filter((n): n is string => typeof n === "string")
      : undefined;
  const notStructured = names(stats.notStructured);
  const emptySkipped = names(stats.emptySkipped);

  const findings: QualityFinding[] = [];
  const nextUpgrades: string[] = [];

  // --- findings ---
  if (creates.length === 0) {
    findings.push({
      id: "empty-graph",
      severity: "blocker",
      message:
        "No entities proposed — refuse and check source files / AI structure.",
    });
  }

  // No "no-containers" / "no-hierarchy-edges" warnings: a folder is never an
  // entity (decision 1ca54306). It stays as path data on its notes, and only
  // a folder note parents the folder's other notes, so a vault with neither
  // containers nor parent_of edges is the expected default, not a defect.

  if (filesFailed && filesFailed > 0) {
    findings.push({
      id: "structure-failures",
      severity: "warn",
      message: `${filesFailed} file(s) failed deep structure (timeouts/empty).`,
      metric: filesFailed,
    });
    nextUpgrades.push(
      "Re-run the files that failed on their own, or split very large notes."
    );
  }

  if (notStructured && notStructured.length > 0) {
    const n = notStructured.length;
    const shown = notStructured.slice(0, 20).join(", ");
    findings.push({
      id: "not-structured",
      severity: "warn",
      message:
        `${n} file(s) imported as plain notes: the AI gave no answer in time, so nothing was drawn out of them: ` +
        `${shown}${n > 20 ? ` and ${n - 20} more` : ""}.`,
      metric: n,
    });
  }

  if (typeof stats.aiFallback === "string" && stats.aiFallback) {
    findings.push({
      id: "ai-unavailable",
      severity: "warn",
      message: `Read without the AI: ${stats.aiFallback}. Each file is one note, nothing was drawn out of it; run the import again later to structure it.`,
    });
  }

  if (emptySkipped && emptySkipped.length > 0) {
    const n = emptySkipped.length;
    findings.push({
      id: "empty-files",
      severity: "warn",
      message:
        `${n} empty file(s) skipped, nothing to import: ` +
        `${emptySkipped.slice(0, 20).join(", ")}${n > 20 ? ` and ${n - 20} more` : ""}.`,
      metric: n,
    });
  }

  if (
    homes.podWide > 0 &&
    Object.keys(homes.byWorkspace).length === 0 &&
    !input.runWorkspaceId
  ) {
    findings.push({
      id: "all-pod-wide",
      severity: "info",
      message:
        "All entities are pod-wide (no workspace pins). Use --home-map or path segments matching workspace names for multi-home.",
      metric: homes.podWide,
    });
    nextUpgrades.push(
      'Pass --home-map "Projects=Builder,Posts=Content OS" if folders should map to workspaces.'
    );
  }

  if (homes.multiHome) {
    findings.push({
      id: "multi-home",
      severity: "info",
      message: `Multi-home graph: ${Object.keys(homes.byWorkspace).length} workspace(s) + ${homes.podWide} pod-wide.`,
    });
  }

  const contentWithoutProfileVariety =
    input.aiStructured !== false &&
    Object.keys(byProfile).length <= 1 &&
    contentEntities > 10;
  if (contentWithoutProfileVariety) {
    findings.push({
      id: "low-type-diversity",
      severity: "warn",
      message:
        "Almost all content is one profile type — extraction may be shallow (mostly notes).",
    });
    nextUpgrades.push(
      "Sample refuse → re-run with richer notes, or tighten structure prompts later."
    );
  }

  const degradedToNote =
    typeof stats.degradedToNote === "number" ? stats.degradedToNote : undefined;
  if (degradedToNote && degradedToNote > 0) {
    const byProfileDetail =
      stats.degradedByProfile && typeof stats.degradedByProfile === "object"
        ? Object.entries(stats.degradedByProfile as Record<string, number>)
            .map(([slug, n]) => `${slug}×${n}`)
            .join(", ")
        : "";
    findings.push({
      id: "schema-degraded-to-note",
      severity: "warn",
      message: `${degradedToNote} entity(ies) could not satisfy their profile's required properties and were filed as notes${byProfileDetail ? ` (${byProfileDetail})` : ""}. Title + body are preserved; the typing is not.`,
      metric: degradedToNote,
    });
    nextUpgrades.push(
      "Check that those profiles' required properties are extractable from the source prose (or relax `required` on the profile) — nothing is fabricated to satisfy a schema."
    );
  }

  // Fill honesty: entities with neither properties nor a body are titles with
  // nothing behind them — `synap ask` would retrieve a headline and no content.
  const emptyContentEntities = contentEntities - Math.max(withContent, 0);
  if (
    contentEntities > 0 &&
    withProperties === 0 &&
    withContent === 0 &&
    emptyContentEntities > 0
  ) {
    findings.push({
      id: "no-entity-fill",
      severity: "warn",
      message: `${contentEntities} content entity(ies) carry neither properties nor a body — titles with nothing behind them.`,
      metric: contentEntities,
    });
    nextUpgrades.push(
      "Verify the structuring model received property hints (profiles resolved with their effective schema) before applying."
    );
  }

  const integrity = input.integrity ?? null;
  const listed = (names: string[]) =>
    `${names.slice(0, LISTED_MAX).join(", ")}${names.length > LISTED_MAX ? ` and ${names.length - LISTED_MAX} more` : ""}`;
  if (integrity && integrity.lostBodies.length > 0) {
    findings.push({
      id: "lost-bodies",
      severity: "blocker",
      message: `${integrity.lostBodies.length} file(s) would not keep their text (folded into another record, or linked by name to an older one): ${listed(integrity.lostBodies)}.`,
      metric: integrity.lostBodies.length,
    });
  }
  const proposedUpdates = integrity?.proposedUpdates ?? [];
  if (proposedUpdates.length > 0) {
    findings.push({
      id: "proposed-updates",
      severity: "info",
      message: `${proposedUpdates.length} file(s) matched by name to an older record with other text: the file's text is proposed as an update of that record, for you to tick in review: ${listed(proposedUpdates)}.`,
      metric: proposedUpdates.length,
    });
  }
  if (integrity && integrity.foldedFiles.length > 0) {
    findings.push({
      id: "folded-files",
      severity: "warn",
      message: `${integrity.foldedFiles.length} file(s) folded into another record of this import: ${listed(integrity.foldedFiles)}.`,
      metric: integrity.foldedFiles.length,
    });
  }
  if (integrity && integrity.pathTwins.length > 0) {
    findings.push({
      id: "path-twins",
      severity: "warn",
      message: `${integrity.pathTwins.length} path(s) written in two Unicode forms (matched as one file): ${listed(integrity.pathTwins)}.`,
      metric: integrity.pathTwins.length,
    });
  }
  const emptyShare = extracted > 0 ? extractedEmpty / extracted : 0;
  if (extractedEmpty > 0) {
    findings.push({
      id: "empty-extracted",
      severity: emptyShare > 0.2 ? "warn" : "info",
      message: `${extractedEmpty} of ${extracted} record(s) drawn out of notes have nothing of their own (no body, description or field); ${extractedWithoutBody} have no body or description.`,
      metric: extractedEmpty,
    });
  }

  if (claimRepeatsTitle > 0) {
    findings.push({
      id: "claim-repeats-title",
      severity: "warn",
      message: `${claimRepeatsTitle} of ${knowledge} knowledge record(s) state a claim that only repeats the title: a reader learns nothing more by opening them.`,
      metric: claimRepeatsTitle,
    });
  }
  if (drawnAsNote > 0) {
    findings.push({
      id: "drawn-as-note",
      severity: "warn",
      message: `${drawnAsNote} of ${extracted} record(s) drawn out of notes are plain notes: the idea was not given a kind.`,
      metric: drawnAsNote,
    });
  }
  if (emptyMade > 0) {
    findings.push({
      id: "empty-records",
      severity: "warn",
      message: `${emptyMade} of ${made} record(s) to be made have no body, description or field: a name and nothing else.`,
      metric: emptyMade,
    });
  }

  // What the structuring got wrong and the code put right: counted, so a
  // run the model filled with hollow, invented or restated records cannot
  // read "looks solid" (round 21: the proposal scored 95, an independent
  // read 75).
  const num = (v: unknown): number | undefined =>
    typeof v === "number" && Number.isFinite(v) ? v : undefined;
  const withoutExcerpt = num(stats.extractedWithoutExcerpt);
  const excerptRejected = num(stats.extractedExcerptRejected);
  const inventedFields = num(stats.inventedFieldsDropped);
  const dropped = stats.extractedDropped as Record<string, unknown> | undefined;
  const restatements = num(dropped?.["restates-note"]);
  const hollowShare =
    withoutExcerpt !== undefined && extracted > 0
      ? Math.min(1, withoutExcerpt / extracted)
      : 0;
  if (withoutExcerpt && withoutExcerpt > 0) {
    findings.push({
      id: "hollow-extracted",
      severity: "warn",
      message:
        `${withoutExcerpt} of ${extracted} record(s) drawn out of notes carry no passage of their note: a reader opens a title and nothing else.` +
        (excerptRejected !== undefined
          ? ` For ${withoutExcerpt - excerptRejected} the AI quoted nothing; for ${excerptRejected} it quoted a passage that is not in the note or does not carry the record (a heading, a word or two, another subject).`
          : ""),
      metric: withoutExcerpt,
    });
  }
  if (inventedFields && inventedFields > 0) {
    findings.push({
      id: "invented-fields",
      severity: "warn",
      message: `${inventedFields} field(s) the AI filled were dropped: a status, choice, date, tag or explanation the note never states, or a catch-all ("Other"). The records start at their kind's default.`,
      metric: inventedFields,
    });
  }
  if (restatements && restatements > 0) {
    findings.push({
      id: "restated-notes",
      severity: "warn",
      message: `${restatements} record(s) restated their file's note and were folded into it.`,
      metric: restatements,
    });
  }
  // Every record folded into its note, named with why: a fold that is only
  // counted hides what a note did not give (round 27: a need and its options
  // were lost in "34 record(s) restated their file's note").
  const folded = Array.isArray(stats.extractedFolded)
    ? stats.extractedFolded.filter(
        (
          f
        ): f is {
          title: string;
          file: string;
          reason: string;
          keptTitle?: string;
          keptPastCap?: boolean;
          skipReason?: string;
          unit?: number;
          text?: string;
        } =>
          typeof f === "object" &&
          f !== null &&
          typeof (f as { title?: unknown }).title === "string" &&
          typeof (f as { file?: unknown }).file === "string" &&
          typeof (f as { reason?: unknown }).reason === "string"
      )
    : [];
  const foldedRecords: QualityFoldedRecord[] = folded.map((f) => ({
    title: f.title,
    file: f.file,
    reason: foldReason(f),
    // Named as kept only when it is made.
    ...(f.keptTitle && !f.keptPastCap ? { keptTitle: f.keptTitle } : {}),
    ...(typeof f.unit === "number" ? { unit: f.unit } : {}),
    ...(typeof f.text === "string" ? { text: capPassage(f.text) } : {}),
  }));
  // The units engine (plan 4ad38d8f) folds nothing: it leaves units out, each
  // with the model's reason (founder decision 4). The review lists them from
  // `foldedRecords`; the finding only counts them, for readers with no review
  // screen (the CLI), so the passages are said once.
  const unitsEngine =
    typeof stats.units === "object" && stats.units !== null
      ? (stats.units as Record<string, unknown>)
      : undefined;
  const groupingFailed = num(unitsEngine?.groupingFailed);
  if (groupingFailed && groupingFailed > 0) {
    findings.push({
      id: "units-grouping-failed",
      severity: "warn",
      message: `For ${groupingFailed} note(s) the stronger model could not group related passages, so some ideas may be split across records.`,
      metric: groupingFailed,
    });
  }
  if (unitsEngine && foldedRecords.length > 0) {
    findings.push({
      id: "units-left-out",
      severity: "info",
      message: `${foldedRecords.length} passage(s) of the notes were left out, each with its reason; the review lists them.`,
      metric: foldedRecords.length,
    });
  } else if (foldedRecords.length > 0) {
    findings.push({
      id: "folded-records",
      severity: "info",
      message: `${foldedRecords.length} record(s) drawn out of notes were folded into their note: ${listed(
        foldedRecords.map((f) => `"${f.title}" (${f.file}: ${f.reason})`)
      )}.${foldedRecords.length > LISTED_MAX ? " This report's folded records list every one of them." : ""}`,
      metric: foldedRecords.length,
    });
  }

  // Drawn = made + merged + listed (round 29: three records of the founder's
  // vault were neither made nor listed).
  const drawnCount = num(stats.extractedDrawn);
  const account =
    input.drawn && drawnCount !== undefined
      ? accountDrawnRecords({
          drawn: drawnCount,
          operations: ops,
          refs: input.drawn.refs,
          duplicates: num(stats.duplicatesMerged) ?? 0,
          mergedRows: input.drawn.mergedRows,
          folded: foldedRecords.length,
          joined: num(unitsEngine?.joined) ?? 0,
        })
      : undefined;
  const accounted = account
    ? account.made + account.merged + account.folded + (account.joined ?? 0)
    : 0;
  if (account && accounted !== account.drawn) {
    findings.push({
      id: "drawn-unaccounted",
      severity: "warn",
      message: `The records drawn out of notes do not add up: ${account.drawn} drawn, ${account.made} made, ${account.merged} merged into another record of the run, ${account.folded} folded into their note${account.joined ? `, ${account.joined} joined to the record of the passage they continue` : ""}. ${Math.abs(account.drawn - accounted)} record(s) ${accounted < account.drawn ? "were neither made nor listed" : "were counted twice"}.`,
      metric: Math.abs(account.drawn - accounted),
    });
  }

  // The units engine was asked for and did not read the notes: said.
  if (typeof stats.engineFallback === "string" && stats.engineFallback) {
    findings.push({
      id: "engine-fallback",
      severity: "warn",
      message: `The units engine was asked for, but ${stats.engineFallback}.`,
    });
  }
  const notLabelled = num(unitsEngine?.notLabelled);
  if (notLabelled && notLabelled > 0) {
    findings.push({
      id: "units-not-labelled",
      severity: "warn",
      message: `${notLabelled} note(s) were not read by the units engine: ${
        typeof stats.unitsStopped === "string" && stats.unitsStopped
          ? stats.unitsStopped
          : "the pinned model went away"
      }. They are imported as their own notes only; no other model or engine read them.`,
      metric: notLabelled,
    });
  }
  const invalidKinds = num(unitsEngine?.invalidKinds);
  if (invalidKinds && invalidKinds > 0) {
    findings.push({
      id: "units-invalid-kinds",
      severity: "info",
      message: `${invalidKinds} unit(s) were labelled with a kind the AI was not offered: they were made as notes.`,
      metric: invalidKinds,
    });
  }
  const kindDisagreements = num(unitsEngine?.kindDisagreements);
  if (kindDisagreements && kindDisagreements > 0) {
    findings.push({
      id: "kind-disagreements",
      severity: "info",
      message: `${kindDisagreements} record(s) were given another kind than the AI's label: the note's own words are evidence of the kind they were made as.`,
      metric: kindDisagreements,
    });
  }

  const aiLinks = num(stats.aiLinksDropped);
  if (aiLinks && aiLinks > 0) {
    findings.push({
      id: "ai-links-dropped",
      severity: "info",
      message: `${aiLinks} link(s) the AI proposed between records were left out: the import links a record to its note, to the records its passage names, and notes as you linked or filed them.`,
      metric: aiLinks,
    });
  }
  // Made by rule from the note's own words, not by the AI (round 32).
  const mentionsByRule = num(stats.mentionsByRule);
  if (mentionsByRule && mentionsByRule > 0) {
    findings.push({
      id: "mentions-by-rule",
      severity: "info",
      message: `${mentionsByRule} link(s) between records were made by rule: a record's passage of its note names another record of this import, so it mentions it. None of them was proposed by the AI.`,
      metric: mentionsByRule,
    });
  }

  const drawnBeforeLinked = num(stats.drawnBeforeLinked);
  const existingEdgesSkipped = num(stats.existingEdgesSkipped);
  const foldedTitles = names(stats.drawnBeforeFolded);
  if (foldedTitles && foldedTitles.length > 0) {
    findings.push({
      id: "folded-into-note",
      severity: "info",
      message: `${foldedTitles.length} idea(s) only repeated an older copy of their note and were folded into the note: ${listed(foldedTitles)}.`,
      metric: foldedTitles.length,
    });
  }
  if (drawnBeforeLinked || existingEdgesSkipped) {
    findings.push({
      id: "drawn-before",
      severity: "info",
      message: [
        drawnBeforeLinked
          ? `${drawnBeforeLinked} record(s) that this run's notes gave in an earlier import were linked, not made again.`
          : "",
        existingEdgesSkipped
          ? `${existingEdgesSkipped} link(s) already in your pod were not filed again.`
          : "",
      ]
        .filter(Boolean)
        .join(" "),
      metric: (drawnBeforeLinked ?? 0) + (existingEdgesSkipped ?? 0),
    });
  }

  if (linkedExisting > 0) {
    findings.push({
      id: "linked-existing",
      severity: "info",
      message: `${linkedExisting} op(s) link to existing entities (good merge).`,
      metric: linkedExisting,
    });
  }

  // --- score (simple weighted heuristic) ---
  let score = 50;
  if (creates.length > 0) score += 15;
  // Folder structure kept: every note carries its folder path as data.
  if ((input.corpusMap?.folders ?? 0) > 0) score += 10;
  if (parentOf.length > 0) score += 10;
  if (relations.length > creates.length * 0.3) score += 5;
  if (homes.multiHome || Object.keys(homes.byWorkspace).length > 0) score += 5;
  if (linkedExisting > 0) score += 5;
  if (filesFailed && filesFailed > 0) score -= Math.min(20, filesFailed * 2);
  if (notStructured && notStructured.length > 0)
    score -= Math.min(10, notStructured.length);
  // What the run loses or blurs weighs on the score, so 95 cannot hide it.
  if (integrity) {
    score -= Math.min(40, integrity.lostBodies.length * 8);
    score -= Math.min(15, integrity.foldedFiles.length * 3);
    score -= Math.min(10, integrity.pathTwins.length * 2);
  }
  if (extracted > 0) score -= Math.round(Math.min(20, emptyShare * 40));
  score -= Math.round(Math.min(15, hollowShare * 20));
  score -= Math.min(5, inventedFields ?? 0);
  score -= Math.min(5, restatements ?? 0);
  score -= shareCost(claimRepeatsTitle, knowledge);
  score -= shareCost(drawnAsNote, extracted);
  score -= shareCost(emptyMade, made);
  if (creates.length === 0) score = Math.min(score, 15);
  score = Math.max(0, Math.min(100, score));

  const blockers = findings.filter((f) => f.severity === "blocker").length;
  const warns = findings.filter((f) => f.severity === "warn").length;

  const summary =
    blockers > 0
      ? `Quality ${score}/100 — ${blockers} blocker(s), refuse before apply.`
      : warns > 0
        ? `Quality ${score}/100 — ${warns} warning(s); review homes/hierarchy then apply or refine.`
        : `Quality ${score}/100 — looks solid for apply after human review.`;

  if (score < 70 && nextUpgrades.length === 0) {
    nextUpgrades.push(
      "Refuse this proposal, adjust --home-map / folder names, re-import, compare quality scores."
    );
  }
  if (score >= 70) {
    nextUpgrades.push(
      "Review the graph in the proposal UI; apply when the folders and sample entities look right."
    );
  }

  return {
    score,
    summary,
    counts: {
      filesProcessed,
      filesFailed,
      ...(notStructured !== undefined
        ? { filesNotStructured: notStructured.length }
        : {}),
      ...(emptySkipped !== undefined
        ? { filesEmpty: emptySkipped.length }
        : {}),
      createEntities: creates.length,
      createRelations: relations.length,
      containers,
      contentEntities,
      linkedExisting,
      byProfile,
      ...(degradedToNote !== undefined ? { degradedToNote } : {}),
      withContent,
      withProperties,
      ...(integrity
        ? {
            lostBodies: integrity.lostBodies.length,
            proposedUpdates: proposedUpdates.length,
            foldedFiles: integrity.foldedFiles.length,
            pathTwins: integrity.pathTwins.length,
          }
        : {}),
      ...(input.fileRefs
        ? { extracted, extractedWithoutBody, extractedEmpty }
        : {}),
      ...(withoutExcerpt !== undefined
        ? { extractedWithoutExcerpt: withoutExcerpt }
        : {}),
      ...(excerptRejected !== undefined
        ? { extractedExcerptRejected: excerptRejected }
        : {}),
      ...(inventedFields !== undefined
        ? { inventedFieldsDropped: inventedFields }
        : {}),
      ...(restatements !== undefined
        ? { restatementsFolded: restatements }
        : {}),
      ...(drawnBeforeLinked !== undefined ? { drawnBeforeLinked } : {}),
      ...(foldedTitles !== undefined
        ? { drawnBeforeFolded: foldedTitles.length }
        : {}),
      ...(existingEdgesSkipped !== undefined ? { existingEdgesSkipped } : {}),
      ...(mentionsByRule !== undefined ? { mentionsByRule } : {}),
      ...(account
        ? {
            drawn: account.drawn,
            drawnMade: account.made,
            drawnMerged: account.merged,
            drawnFolded: account.folded,
          }
        : {}),
      ...(account && unitsEngine
        ? {
            units: account.drawn,
            unitsMade: account.made,
            unitsMerged: account.merged,
            unitsSkipped: account.folded,
            unitsJoined: account.joined ?? 0,
            unitsJoinRefused: num(unitsEngine?.joinRefused) ?? 0,
          }
        : {}),
      ...(unitsEngine
        ? {
            unitsModel:
              typeof stats.unitsModel === "string" ? stats.unitsModel : null,
          }
        : {}),
      ...(kindDisagreements !== undefined ? { kindDisagreements } : {}),
    },
    hierarchy: {
      containerCount: containers,
      parentOfEdges: parentOf.length,
      folderNotes: input.corpusMap?.folderNotes,
      intentCounts: input.corpusMap?.intentCounts,
    },
    homes: {
      multiHome: homes.multiHome,
      byWorkspace: homes.byWorkspace,
      podWide: homes.podWide,
      byProject: homes.byProject,
    },
    findings,
    ...(foldedRecords.length > 0 ? { foldedRecords } : {}),
    nextUpgrades,
  };
}

/** One-line CLI/UI banner. */
export function formatQualityScoreLine(q: ImportQualityReport): string {
  return `quality ${q.score}/100 — ${q.counts.createEntities} entities · ${q.hierarchy.containerCount} containers · ${q.counts.createRelations} relations`;
}
