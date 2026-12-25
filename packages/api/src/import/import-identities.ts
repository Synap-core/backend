/**
 * Who each imported row IS — decided at analyze the way `entities.create` will
 * decide it at apply, so approving the import cannot fail on a name.
 *
 * MEASURED (live dry run on a real contacts export, 2026-10-23): the pod
 * already held 13 people with the exact name of an imported row and analyze
 * linked none of them. At approval each would hit the create door's weak
 * same-name gate (CONFLICT) and refuse the whole 2,800-op proposal:
 *   - 2 had the SAME LinkedIn URL as the row;
 *   - 9 had no strong signal at all (a phone or calendar contact: a name only);
 *   - 2 had a strong signal of another type (an email) and none of the row's;
 *   - and one name appeared twice in the file with two different LinkedIn
 *     URLs: two real people.
 *
 * The rule, per created row (a `create_entity` op that links nothing yet),
 * against the same-kind, same-name entities the caller can see — the pod's
 * and the rows before it in this import:
 *   1. a candidate holding the SAME value of a strong signal the row carries
 *      (email, phone, LinkedIn URL, website, handles — `extractIdentitySignals`)
 *      → LINK it ("signal");
 *   2. else a candidate with NO conflicting value (for every signal type the
 *      row carries, the candidate holds none of that type) → LINK the earliest
 *      such one, flagged "matched by name" for the reviewer;
 *   3. else every candidate holds a DIFFERENT value of a type the row carries →
 *      a distinct subject: CREATE it, with the create door's one bypass of the
 *      weak same-name gate, the `separate` identity resolution. A row with no
 *      strong signal reaches 3 only through rule 4.
 *   4. an earlier row of this import read from a DIFFERENT file (both rows
 *      read one per file) is never a name match (rule 2): two `README.md`
 *      notes in two folders are two notes, and folding the second dropped its
 *      body (the fold keeps the first row's `content`). A strong-signal match
 *      (rule 1) still folds. Rows of a table or export (CSV, bookmarks,
 *      connector records) have no file of their own and fold by name as
 *      before. A pod candidate an earlier keyed import read from a DIFFERENT
 *      file (its `sourcePath`, import-stable-identity) is not a name match
 *      either; a pod entity with no `sourcePath` is unchanged. Unless it is
 *      that file, MOVED (the vault copied or moved, so read under another
 *      source): one record of that name and one file of this run hold the
 *      same non-empty `contentHash`, the note has a body, and the record's
 *      old path is not in this run. The row links to it, and the record
 *      takes the new path (`movedFilePatch`).
 *   5. a row read from its own file and an EARLIER row of this import with no
 *      file (a record drawn out of another note under the same name, e.g. a
 *      `[[X]]` mention before file X): the earlier row folds into the file's,
 *      never the other way round. The file always keeps its body.
 *   6. a pod entity with no file of its own (no `sourcePath`) is paired by
 *      NAME with at most ONE file of this import: when several files of
 *      this import name-match it, the one whose folder fits its `folder`
 *      best (the most trailing folder names in common), else none. Every
 *      other file is its own new record (`separate`). Two `Hashguard.md`
 *      files, a project's folder note and another folder's note, both
 *      matched one older pod note and its one update mixed the two files:
 *      the folder note's body was lost (finding 16497771, 18 Dec 2026).
 * Paths compare in Unicode NFC (a macOS file name is often NFD).
 * A pod link also fills what the row knows and the existing entity lacks (an
 * empty property only — never overwrites) through a visible `update_entity` op.
 *
 * Pure. The pod candidates (and the ids the strong-signal index resolves) are
 * looked up by the caller.
 */

import {
  PROPOSAL_ITEM_FILED_OFF,
  type CompositeProposalOperation,
  type CompositeUpdateEntityOp,
  type ProposalItemDisposition,
} from "@synap-core/types/proposals";
import {
  extractIdentitySignals,
  isEmptyPropertyValue,
  normalizeIdentitySignal,
} from "@synap/database";
import { normalizeLinkTargetName } from "./import-items.js";
import { isUuid } from "@synap-core/types/property-render";
import {
  BODY_PENDING,
  IMPORT_PROVENANCE_PROPERTIES,
  IMPORT_SOURCE_PROPERTY,
  movedFilePatch,
  type ImportedEntityNow,
  type ReimportChangedRow,
  type ReimportMovedRow,
} from "./import-stable-identity.js";
import { podHoldsFileText } from "./quality-report.js";

/** A same-kind, same-name entity already in the pod. */
export interface PodIdentityCandidate {
  id: string;
  type: string;
  title: string | null;
  properties: Record<string, unknown>;
}

export interface ImportIdentityDecision {
  ref: string;
  title: string;
  /** The pod entity id, or the ref of an earlier row of this import. */
  target?: string;
  matchedBy?: "signal" | "name";
  /** Created as a distinct subject despite a same-name entity. */
  separate?: true;
  /** Why it was kept separate, or where a linked file moved from. */
  reason?: string;
}

export interface ImportIdentityPlan {
  operations: CompositeProposalOperation[];
  /** The `separate` resolutions the approval applies (keyed by op ref). */
  identityResolutionByRef: Record<string, { verb: "separate" }>;
  linkedBySignal: ImportIdentityDecision[];
  matchedByName: ImportIdentityDecision[];
  separate: ImportIdentityDecision[];
  /**
   * Rows linked to the record their file was before it moved (rule 4), every
   * one of them: what the re-run's `moved` counts (`withIdentityMoves`).
   */
  moved: ReimportMovedRow[];
}

/** Signal type → normalized value, from an entity's own properties. */
export function identitySignalsOf(
  properties: Record<string, unknown> | undefined,
  kind: string
): Map<string, string> {
  const out = new Map<string, string>();
  for (const s of extractIdentitySignals(properties ?? {}, { kind })) {
    if (!out.has(s.type)) {
      out.set(s.type, normalizeIdentitySignal(s.type, s.value));
    }
  }
  return out;
}

type Verdict = "same" | "conflict" | "compatible" | "other_source";

function compare(
  row: Map<string, string>,
  other: Map<string, string>
): Verdict {
  let conflict = false;
  for (const [type, value] of row) {
    const theirs = other.get(type);
    if (theirs === undefined) continue;
    if (theirs === value) return "same";
    conflict = true;
  }
  return conflict ? "conflict" : "compatible";
}

const key = (kind: string, title: string) =>
  `${kind}|${normalizeLinkTargetName(title)}`;

/** The file a pod entity was imported from (`sourcePath`), when it has one. */
function podSourcePath(
  properties: Record<string, unknown>
): string | undefined {
  const path = properties.sourcePath;
  // NFC: a path stored by an earlier run in another Unicode form (NFD from a
  // macOS file name) is the same file.
  return typeof path === "string" && path.length > 0
    ? path.normalize("NFC")
    : undefined;
}

/** The row's properties the existing entity lacks (never an overwrite). */
function missingProperties(
  row: Record<string, unknown> | undefined,
  existing: Record<string, unknown>
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row ?? {})) {
    // The row's "Header: value" dump is provenance, not a fact to merge.
    if (k === "content") continue;
    // What an import keeps about itself (its key's path, hashes, source
    // document) is recorded only when the import writes the entity: filled
    // onto one linked by NAME it would claim a content the pod does not hold.
    if (IMPORT_PROVENANCE_PROPERTIES.has(k)) continue;
    if (isEmptyPropertyValue(v)) continue;
    if (isEmptyPropertyValue(existing[k])) patch[k] = v;
  }
  return patch;
}

/**
 * The baseline a keyed row records on a pod entity it links that has NONE
 * (no `sourcePath`, no `importFieldHashes`: a note an import made before
 * stable keys, linked by name): the file's path and each field's hash, so a
 * later run reads the file's own edits against it (an update where the pod
 * still holds what the file said, a conflict where the person changed it).
 * Without it such a note read "changed" with every field a conflict, forever.
 * NOT `contentHash`: that would claim the pod holds the file's text (a later
 * unchanged file would then skip the comparison). `{}` when the row is not
 * keyed or the entity already has a baseline.
 */
function baselineForLinked(
  row: Record<string, unknown> | undefined,
  existing: Record<string, unknown>
): Record<string, unknown> {
  if (
    !row ||
    typeof row.sourcePath !== "string" ||
    !row.importFieldHashes ||
    typeof row.importFieldHashes !== "object"
  ) {
    return {};
  }
  if (existing.sourcePath != null || existing.importFieldHashes != null) {
    return {};
  }
  return {
    sourcePath: row.sourcePath,
    importFieldHashes: row.importFieldHashes,
  };
}

/** The folder names of a path, NFC, without empty segments. */
const folderNames = (path: string): string[] =>
  path
    .normalize("NFC")
    .split("/")
    .filter((s) => s.length > 0);

/**
 * How well a file's folder fits a pod entity's `folder`: the number of
 * trailing folder names they share ("Projects/Hashguard" and "5. Projects/
 * Started/Hashguard" share one). 0 when the entity has no folder. Pure.
 */
function folderFit(file: string, podFolder: unknown): number {
  if (typeof podFolder !== "string" || !podFolder.trim()) return 0;
  const ours = folderNames(file).slice(0, -1);
  const theirs = folderNames(podFolder);
  let n = 0;
  while (
    n < ours.length &&
    n < theirs.length &&
    ours[ours.length - 1 - n] === theirs[theirs.length - 1 - n]
  )
    n++;
  return n;
}

/**
 * Rule 6: for each pod entity with no file of its own that two or more
 * files of this import would match by name, the one file it may be paired
 * with (the best folder fit, when one file fits best), or `undefined` for
 * none. An entity one file matches is not listed: it links as before. Pure.
 */
function filePairsByName(args: {
  operations: ReadonlyArray<CompositeProposalOperation>;
  podCandidates: ReadonlyMap<string, PodIdentityCandidate[]>;
  signalHits: ReadonlyMap<string, PodIdentityCandidate>;
  sourceByRef?: ReadonlyMap<string, string>;
}): Map<string, string | undefined> {
  const claims = new Map<
    string,
    { pod: PodIdentityCandidate; files: Array<{ ref: string; file: string }> }
  >();
  for (const op of args.operations) {
    if (op.op !== "create_entity" || !op.title || !op.ref) continue;
    if (op.existingEntityId || args.signalHits.has(op.ref)) continue;
    const file = args.sourceByRef?.get(op.ref)?.normalize("NFC");
    if (file === undefined) continue;
    const signals = identitySignalsOf(op.properties, op.profileSlug);
    for (const pod of args.podCandidates.get(key(op.profileSlug, op.title)) ??
      []) {
      if (podSourcePath(pod.properties) !== undefined) continue;
      const verdict = compare(
        signals,
        identitySignalsOf(pod.properties, pod.type)
      );
      if (verdict !== "compatible") continue;
      const entry = claims.get(pod.id) ?? { pod, files: [] };
      entry.files.push({ ref: op.ref, file });
      claims.set(pod.id, entry);
    }
  }
  const pairs = new Map<string, string | undefined>();
  for (const [id, { pod, files }] of claims) {
    if (files.length < 2) continue;
    const fits = files.map((f) => folderFit(f.file, pod.properties.folder));
    const best = Math.max(...fits);
    const atBest = files.filter((_, i) => fits[i] === best);
    pairs.set(id, best > 0 && atBest.length === 1 ? atBest[0]!.ref : undefined);
  }
  return pairs;
}

export function planImportIdentities(args: {
  operations: CompositeProposalOperation[];
  /** key(kind, title) → visible same-kind same-name pod entities, oldest first. */
  podCandidates: ReadonlyMap<string, PodIdentityCandidate[]>;
  /** op ref → pod entity the strong-signal index already holds for the row. */
  signalHits: ReadonlyMap<string, PodIdentityCandidate>;
  /**
   * op ref → the file the row was read from (`ProposedItem.sourceFile`), for
   * rows read one per file only. Two rows that BOTH have a file, and not the
   * same one, never fold by name (rule 4). A row with none (a CSV or bookmark
   * row, a connector record) folds by name exactly as before.
   */
  sourceByRef?: ReadonlyMap<string, string>;
  /**
   * The run's files, ALL of them: path → `importContentHash` of the text.
   * Sent by a run that names its source root; without it no file is paired
   * as moved (rule 4).
   */
  fileHashByPath?: ReadonlyMap<string, string>;
  /**
   * A vault run's source (its source root id). Its lists filter on it, so a
   * file's note linked to a pod record puts it on that record too, when it
   * carries none (an earlier source's lists keep theirs).
   */
  sourceKey?: string;
}): ImportIdentityPlan {
  const operations: Array<CompositeProposalOperation | null> = [
    ...args.operations,
  ];
  const fills: CompositeProposalOperation[] = [];
  /** A row folded into an earlier row of this import: its ref → that row's. */
  const mergedInto = new Map<string, string>();
  const plan: ImportIdentityPlan = {
    operations: [],
    identityResolutionByRef: {},
    linkedBySignal: [],
    matchedByName: [],
    separate: [],
    moved: [],
  };
  /** What a later row of the same kind and name can match. */
  type Earlier =
    | { pod: PodIdentityCandidate; signals: Map<string, string> }
    | {
        rowIndex: number;
        signals: Map<string, string>;
        source: string | undefined;
      };
  const earlier = new Map<string, Earlier[]>();
  const pairedFile = filePairsByName(args);
  const filesPerHash = new Map<string, number>();
  for (const hash of args.fileHashByPath?.values() ?? [])
    filesPerHash.set(hash, (filesPerHash.get(hash) ?? 0) + 1);
  /** Rule 4: the one pod record this row's file was before it moved. */
  const movedFrom = (
    op: Extract<CompositeProposalOperation, { op: "create_entity" }>,
    k: string,
    source: string | undefined
  ): { pod: PodIdentityCandidate; path: string } | undefined => {
    if (source === undefined) return;
    const hash = args.fileHashByPath?.get(source);
    if (!hash || filesPerHash.get(hash) !== 1) return;
    // The hash of an empty note is a hash too: only a body pairs.
    const body = op.content ?? op.properties?.content;
    if (typeof body !== "string" || !body.trim()) return;
    const twins = (args.podCandidates.get(k) ?? []).filter(
      (c) => c.properties.contentHash === hash
    );
    if (twins.length !== 1) return;
    const path = podSourcePath(twins[0]!.properties);
    // Its file still here: this one is a copy, not a move.
    if (path === undefined || path === source) return;
    if (args.fileHashByPath!.has(path)) return;
    return { pod: twins[0]!, path };
  };
  const remember = (k: string, e: Earlier) => {
    const list = earlier.get(k) ?? [];
    list.push(e);
    earlier.set(k, list);
  };

  args.operations.forEach((op, index) => {
    if (op.op !== "create_entity" || !op.title || !op.ref) return;
    const k = key(op.profileSlug, op.title);
    if (op.existingEntityId) return;
    const signals = identitySignalsOf(op.properties, op.profileSlug);
    const source = args.sourceByRef?.get(op.ref)?.normalize("NFC");
    const decision: ImportIdentityDecision = { ref: op.ref, title: op.title };
    const moved = movedFrom(op, k, source);
    const record = (matchedBy: "signal" | "name", target: string) => {
      decision.target = target;
      decision.matchedBy = matchedBy;
      (matchedBy === "signal" ? plan.linkedBySignal : plan.matchedByName).push(
        decision
      );
    };

    // A pod entity: link it, fill what it lacks (a visible update op).
    const linkPod = (
      pod: PodIdentityCandidate,
      matchedBy: "signal" | "name"
    ) => {
      operations[index] = { ...op, existingEntityId: pod.id };
      record(matchedBy, pod.id);
      let title: string | undefined;
      let patch: Record<string, unknown> = {
        ...missingProperties(op.properties, pod.properties),
        ...baselineForLinked(op.properties, pod.properties),
        ...(args.sourceKey &&
        source !== undefined &&
        isEmptyPropertyValue(pod.properties[IMPORT_SOURCE_PROPERTY])
          ? { [IMPORT_SOURCE_PROPERTY]: args.sourceKey }
          : {}),
      };
      if (moved && moved.pod.id === pod.id) {
        decision.reason = `moved from ${moved.path}`;
        plan.moved.push({
          path: source!,
          entityId: pod.id,
          title: pod.title,
          from: moved.path,
        });
        // Same text: the body is left out of the comparison.
        const { content: _body, ...properties } = op.properties ?? {};
        const next = movedFilePatch(
          { ...op, content: undefined, properties },
          { hasBodyDocument: false },
          pod,
          source!
        ).patch;
        title = next.title;
        patch = { ...patch, ...next.properties };
      }
      if (title !== undefined || Object.keys(patch).length > 0) {
        fills.push({
          op: "update_entity",
          ref: `${op.ref}-fill`,
          entityId: pod.id,
          patch: {
            ...(title !== undefined ? { title } : {}),
            properties: patch,
          },
        });
      }
      remember(k, { pod, signals, source });
    };
    // An earlier row of this import: fold this row into it (one subject).
    const foldInto = (rowIndex: number, matchedBy: "signal" | "name") => {
      const target = operations[rowIndex] as Extract<
        CompositeProposalOperation,
        { op: "create_entity" }
      >;
      const extra = missingProperties(op.properties, target.properties ?? {});
      operations[rowIndex] = {
        ...target,
        properties: { ...(target.properties ?? {}), ...extra },
      };
      operations[index] = null;
      mergedInto.set(op.ref!, target.ref!);
      record(matchedBy, target.ref!);
    };
    // The FILE wins (rule 5): this row was read from its own file and the
    // earlier same-name row was not (a record drawn out of another note, e.g.
    // a `[[X]]` mention, before file X itself). Folding the file into it kept
    // the mention's empty body and dropped the file's (S3, 15 Dec 2026: 5
    // files lost 5,391 characters). The earlier row folds into this one.
    const foldEarlierIntoThis = (
      entry: Extract<Earlier, { rowIndex: number }>,
      matchedBy: "signal" | "name"
    ) => {
      const earlierOp = operations[entry.rowIndex] as Extract<
        CompositeProposalOperation,
        { op: "create_entity" }
      >;
      const extra = missingProperties(
        earlierOp.properties,
        op.properties ?? {}
      );
      operations[index] =
        Object.keys(extra).length > 0
          ? { ...op, properties: { ...(op.properties ?? {}), ...extra } }
          : op;
      operations[entry.rowIndex] = null;
      mergedInto.set(earlierOp.ref!, op.ref!);
      // Decisions already recorded as folded into the earlier row now name
      // this one (`foldedInto` reads them).
      for (const d of [...plan.linkedBySignal, ...plan.matchedByName]) {
        if (d.target === earlierOp.ref) d.target = op.ref!;
      }
      const folded: ImportIdentityDecision = {
        ref: earlierOp.ref!,
        // Rows reach here only with a title (the loop skips untitled ones).
        title: earlierOp.title ?? op.title ?? "",
        target: op.ref!,
        matchedBy,
      };
      (matchedBy === "signal" ? plan.linkedBySignal : plan.matchedByName).push(
        folded
      );
      const list = earlier.get(k) ?? [];
      earlier.set(
        k,
        list.map((e) =>
          e === entry ? { rowIndex: index, signals, source } : e
        )
      );
    };

    const hit = args.signalHits.get(op.ref);
    if (hit) return linkPod(hit, "signal");

    const candidates: Array<{ e: Earlier; verdict: Verdict }> = [
      ...(args.podCandidates.get(k) ?? []).map((pod) => ({
        pod,
        signals: identitySignalsOf(pod.properties, pod.type),
      })),
      ...(earlier.get(k) ?? []),
    ].map((e) => {
      const verdict = compare(signals, e.signals);
      // Rule 4: a row from another source file is not a name match — nor is a
      // pod entity an earlier run imported from another file (its
      // `sourcePath`, set by the stable import key).
      const theirs =
        "rowIndex" in e ? e.source : podSourcePath(e.pod.properties);
      // Rule 6: a pod entity several files match pairs with one file at most.
      const pairedElsewhere =
        "pod" in e &&
        source !== undefined &&
        pairedFile.has(e.pod.id) &&
        pairedFile.get(e.pod.id) !== op.ref;
      const otherSource =
        pairedElsewhere ||
        (source !== undefined &&
          theirs !== undefined &&
          theirs !== source &&
          !("pod" in e && e.pod.id === moved?.pod.id));
      return {
        e,
        verdict:
          otherSource && verdict === "compatible"
            ? ("other_source" as const)
            : verdict,
      };
    });

    const pick =
      candidates.find((c) => c.verdict === "same") ??
      // The record this file was beats any other of its name.
      candidates.find(
        (c) =>
          c.verdict === "compatible" &&
          "pod" in c.e &&
          c.e.pod.id === moved?.pod.id
      ) ??
      candidates.find((c) => c.verdict === "compatible");
    if (pick) {
      const matchedBy = pick.verdict === "same" ? "signal" : "name";
      if ("pod" in pick.e) return linkPod(pick.e.pod, matchedBy);
      if (source !== undefined && pick.e.source === undefined) {
        return foldEarlierIntoThis(pick.e, matchedBy);
      }
      return foldInto(pick.e.rowIndex, matchedBy);
    }

    if (candidates.length > 0) {
      // Every same-name candidate holds a different value of a strong signal
      // this row carries: a distinct subject (rule 3).
      decision.separate = true;
      const fromOtherFiles = candidates.filter(
        (c) => c.verdict === "other_source"
      ).length;
      decision.reason =
        fromOtherFiles > 0 && signals.size === 0
          ? `same name as ${candidates.length} other from a different file`
          : `same name as ${candidates.length} other with a different ${[
              ...signals.keys(),
            ].join(" / ")}`;
      plan.identityResolutionByRef[op.ref] = { verb: "separate" };
      plan.separate.push(decision);
    }
    remember(k, { rowIndex: index, signals, source });
  });

  // A folded row's relations land on the row it was folded into (through a
  // chain: a row folded into one that then folded into its file).
  const retarget = (ref: string) => {
    let at = ref;
    for (let hops = 0; hops < 64 && mergedInto.has(at); hops++) {
      at = mergedInto.get(at)!;
    }
    return at;
  };
  const kept = operations
    .filter((op): op is CompositeProposalOperation => op !== null)
    .map((op) =>
      op.op === "create_relation"
        ? {
            ...op,
            sourceRef: retarget(op.sourceRef),
            targetRef: retarget(op.targetRef),
          }
        : op
    );
  // Fills run after the entity creates (pass 1u), before relations.
  plan.operations = [...kept, ...fills];
  return plan;
}

/** Rows listed per bucket on the proposal (counts are always complete). */
const IDENTITY_LIST_CAP = 200;

/** What the reviewer is shown: counts, and the rows themselves (capped). */
export interface ImportIdentitiesSummary {
  /** Linked to a pod entity holding the same strong signal. */
  linkedBySignal: number;
  /** Linked to a pod entity on its NAME alone — the reviewer should check. */
  matchedByName: number;
  /** Rows of this import folded into an earlier row naming the same subject. */
  foldedInFile: number;
  /** Created as distinct subjects despite a same-name entity. */
  separate: number;
  /**
   * Records linked by name whose text differs from their file's: the file's
   * text proposed as an update (`planNameMatchedTextUpdates`), with the
   * record's text and the file's, as the re-import lists a changed file.
   */
  textUpdates?: NameMatchTextRow[];
  rows: {
    matchedByName: ImportIdentityDecision[];
    separate: ImportIdentityDecision[];
    linkedBySignal: ImportIdentityDecision[];
  };
}

export function summarizeIdentities(
  plan: ImportIdentityPlan
): ImportIdentitiesSummary {
  const pod = (list: ImportIdentityDecision[]) =>
    list.filter((d) => d.target && isUuid(d.target));
  // A moved file was matched on its identical text, not its name alone; it is
  // said as moved (`plan.moved`).
  const movedIds = new Set(plan.moved.map((m) => m.entityId));
  const byName = pod(plan.matchedByName).filter(
    (d) => !movedIds.has(d.target!)
  );
  const inFile = [...plan.linkedBySignal, ...plan.matchedByName].filter(
    (d) => !d.target || !isUuid(d.target)
  );
  return {
    linkedBySignal: pod(plan.linkedBySignal).length,
    matchedByName: byName.length,
    foldedInFile: inFile.length,
    separate: plan.separate.length,
    rows: {
      matchedByName: byName.slice(0, IDENTITY_LIST_CAP),
      separate: plan.separate.slice(0, IDENTITY_LIST_CAP),
      linkedBySignal: pod(plan.linkedBySignal).slice(0, IDENTITY_LIST_CAP),
    },
  };
}

/**
 * Why a name-matched record's text update starts unticked: the record holds
 * other text the person may have written there (finding 58fee15d).
 */
export const NAME_MATCH_TEXT_UNTICKED =
  "matched by name to an older record whose text differs: the file's text is proposed as an update, unticked; tick it to replace the record's text";

/** One row linked to a pod record by NAME, with the file's text. */
export interface NameMatchedFile {
  /** The row's op ref (its file's note). */
  ref: string;
  path: string;
  title: string;
  /** The file's body, as the import read it. */
  body: string;
  /** `importContentHash` of the file's whole text, when known. */
  contentHash?: string;
}

/** A name-matched record whose text the import proposes to replace. */
export interface NameMatchTextRow extends ReimportChangedRow {
  /** The update's op ref (`<row ref>~text`): its tick in review. */
  updateRef: string;
  /** False when the record holds text of its own: the reviewer opts in. */
  tickedByDefault: boolean;
}

export interface NameMatchTextPlan {
  /** One `update_entity` per record whose text differs from its file's. */
  operations: CompositeUpdateEntityOp[];
  /** `not_confirmed` per update that starts unticked. */
  dispositions: Record<string, ProposalItemDisposition>;
  /** Row refs whose record already holds the file's text. */
  same: Set<string>;
  /** Row refs whose file's text is proposed as an update. */
  proposed: Set<string>;
  rows: NameMatchTextRow[];
}

const FILED_OFF: ProposalItemDisposition = {
  status: "reject",
  reasonCode: PROPOSAL_ITEM_FILED_OFF,
};

/** Characters of a text shown in a row (as the re-import's rows). */
const TEXT_EXCERPT = 200;
const textExcerpt = (s: string): string | null =>
  s.trim() ? s.slice(0, TEXT_EXCERPT) : null;

/**
 * A row linked by NAME to a pod record (rule 2) used to keep the record's
 * text and drop the file's, flagged as a lost body that refused the whole
 * import (finding 58fee15d, S3 round 14: three notes). Now the file's text is
 * proposed as an UPDATE of that record, through the re-import's own write
 * (`patch.body`: a new version of the record's body document, compare-and-set
 * on the revision read now; a record whose body is inline gets its `content`
 * property): never silently.
 *  - the record already holds the file's text (`podHoldsFileText`): nothing;
 *  - it holds no text: the update starts ticked (nothing is replaced);
 *  - it holds other text: the update starts UNTICKED (`not_confirmed`), the
 *    reviewer opts in, seeing the record's text and the file's;
 *  - its body document could not be read: nothing is proposed, the row is
 *    listed (`body_pending`) and stays a lost body.
 * `current` holds what the caller read of the records (`readChangedEntities`).
 * Pure.
 */
export function planNameMatchedTextUpdates(args: {
  files: ReadonlyArray<NameMatchedFile>;
  linkedTo: ReadonlyMap<string, PodIdentityCandidate>;
  current: ReadonlyMap<string, ImportedEntityNow>;
}): NameMatchTextPlan {
  const plan: NameMatchTextPlan = {
    operations: [],
    dispositions: {},
    same: new Set(),
    proposed: new Set(),
    rows: [],
  };
  for (const file of args.files) {
    const pod = args.linkedTo.get(file.ref);
    if (!pod || !file.body.trim()) continue;
    const fileText = {
      ...(file.contentHash ? { contentHash: file.contentHash } : {}),
      body: file.body,
      title: file.title,
    };
    if (podHoldsFileText(fileText, pod) === "same") {
      plan.same.add(file.ref);
      continue;
    }
    const now = args.current.get(pod.id);
    if (!now) continue; // not read: stays a lost body
    const row = {
      path: file.path,
      entityId: pod.id,
      title: now.title ?? pod.title,
      updateRef: `${file.ref}~text`,
    };
    if (now.bodyUnread) {
      plan.rows.push({
        ...row,
        applied: false,
        tickedByDefault: false,
        fields: [
          {
            field: "body",
            before: null,
            after: textExcerpt(file.body),
            status: "body_pending",
          },
        ],
        reason: BODY_PENDING,
      });
      continue;
    }
    const inline = now.properties.content;
    const podText = now.body
      ? now.body.content
      : typeof inline === "string"
        ? inline
        : "";
    if (
      podHoldsFileText(fileText, {
        title: now.title,
        properties: now.properties,
        body: now.body ? now.body.content : null,
      }) === "same"
    ) {
      plan.same.add(file.ref);
      continue;
    }
    const ticked = !podText.trim();
    plan.operations.push({
      op: "update_entity",
      ref: row.updateRef,
      entityId: pod.id,
      patch: now.body
        ? {
            body: { content: file.body, baseRevision: now.body.revision },
          }
        : { properties: { content: file.body } },
    });
    if (!ticked) plan.dispositions[row.updateRef] = FILED_OFF;
    plan.proposed.add(file.ref);
    plan.rows.push({
      ...row,
      applied: true,
      tickedByDefault: ticked,
      fields: [
        {
          field: "body",
          before: textExcerpt(podText),
          after: textExcerpt(file.body),
          status: "update",
        },
      ],
      ...(ticked ? {} : { reason: NAME_MATCH_TEXT_UNTICKED }),
    });
  }
  return plan;
}

/** The summary with its name-matched text updates listed (capped). */
export function withTextUpdates(
  summary: ImportIdentitiesSummary,
  rows: ReadonlyArray<NameMatchTextRow>
): ImportIdentitiesSummary {
  return rows.length > 0
    ? { ...summary, textUpdates: rows.slice(0, IDENTITY_LIST_CAP) }
    : summary;
}
