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
 *      either; a pod entity with no `sourcePath` is unchanged.
 *   5. a row read from its own file and an EARLIER row of this import with no
 *      file (a record drawn out of another note under the same name, e.g. a
 *      `[[X]]` mention before file X): the earlier row folds into the file's,
 *      never the other way round. The file always keeps its body.
 * Paths compare in Unicode NFC (a macOS file name is often NFD).
 * A pod link also fills what the row knows and the existing entity lacks (an
 * empty property only — never overwrites) through a visible `update_entity` op.
 *
 * Pure. The pod candidates (and the ids the strong-signal index resolves) are
 * looked up by the caller.
 */

import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import {
  extractIdentitySignals,
  isEmptyPropertyValue,
  normalizeIdentitySignal,
} from "@synap/database";
import { normalizeLinkTargetName } from "./import-items.js";
import { isUuid } from "@synap-core/types/property-render";
import { IMPORT_PROVENANCE_PROPERTIES } from "./import-stable-identity.js";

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
  /** Why it was kept separate (the conflicting signal types). */
  reason?: string;
}

export interface ImportIdentityPlan {
  operations: CompositeProposalOperation[];
  /** The `separate` resolutions the approval applies (keyed by op ref). */
  identityResolutionByRef: Record<string, { verb: "separate" }>;
  linkedBySignal: ImportIdentityDecision[];
  matchedByName: ImportIdentityDecision[];
  separate: ImportIdentityDecision[];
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
      const patch = {
        ...missingProperties(op.properties, pod.properties),
        ...baselineForLinked(op.properties, pod.properties),
      };
      if (Object.keys(patch).length > 0) {
        fills.push({
          op: "update_entity",
          ref: `${op.ref}-fill`,
          entityId: pod.id,
          patch: { properties: patch },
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
      const otherSource =
        source !== undefined && theirs !== undefined && theirs !== source;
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
  const inFile = [...plan.linkedBySignal, ...plan.matchedByName].filter(
    (d) => !d.target || !isUuid(d.target)
  );
  return {
    linkedBySignal: pod(plan.linkedBySignal).length,
    matchedByName: pod(plan.matchedByName).length,
    foldedInFile: inFile.length,
    separate: plan.separate.length,
    rows: {
      matchedByName: pod(plan.matchedByName).slice(0, IDENTITY_LIST_CAP),
      separate: plan.separate.slice(0, IDENTITY_LIST_CAP),
      linkedBySignal: pod(plan.linkedBySignal).slice(0, IDENTITY_LIST_CAP),
    },
  };
}
