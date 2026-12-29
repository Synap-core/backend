/**
 * The passages an import left out, filed as items of its proposal that start
 * out dropped (founder, 29 Dec 2026): "make a record" is `restoreItem` on the
 * item, and approving applies what was taken back, like any record.
 *
 * Added to the STORED graph only, after the run's title, counts and dedup key
 * are computed: none of them counts an item nobody has taken back.
 */

import { createHash } from "node:crypto";
import {
  PROPOSAL_ITEM_FILED_OFF,
  type CompositeProposalOperation,
} from "@synap-core/types/proposals";
import { DRAWN_FROM_NOTE_RELATION } from "./extracted-records.js";
import { stampImportSourceDocuments } from "./import-stable-identity.js";
import type { ImportFoldedRecord } from "./import-deep.js";
import type { QualityFoldedRecord } from "./quality-report.js";

export interface LeftOutPassages {
  /** The run's folds, with each passage's whole text. */
  folded?: ReadonlyArray<ImportFoldedRecord>;
  /** Each file → the ref of the note made of it. */
  noteRefByFile: ReadonlyMap<string, string>;
  /** Each file → its staged source document. */
  documentIdByPath?: Readonly<Record<string, string>>;
}

/** The same ref for the same passage of the same note, import after import. */
function leftOutItemRef(f: ImportFoldedRecord): string {
  const key = JSON.stringify([f.file, f.unit ?? f.title, f.text]);
  return `left-${createHash("sha256").update(key).digest("hex").slice(0, 16)}`;
}

const passageKey = (f: { file: string; unit?: number; title: string }) =>
  JSON.stringify([f.file, f.unit, f.title]);

/**
 * Each left-out passage that has its text and is listed in the quality report
 * becomes a note holding it, placed and linked to its source note as a record
 * drawn from that note is, and filed off (`PROPOSAL_ITEM_FILED_OFF`). The report's
 * entry names the item (`ref`). A passage without text stays list-only.
 */
export function fileLeftOutPassages(input: {
  operations: CompositeProposalOperation[];
  dispositions?: Record<string, unknown>;
  quality?: unknown;
  leftOut?: LeftOutPassages;
}): {
  operations: CompositeProposalOperation[];
  dispositions: Record<string, unknown>;
  quality: unknown;
} {
  const operations = [...input.operations];
  const dispositions = { ...input.dispositions };
  const report = input.quality as
    { foldedRecords?: QualityFoldedRecord[] } | undefined;
  const passages = new Map<string, ImportFoldedRecord[]>();
  for (const f of input.leftOut?.folded ?? []) {
    if (!f.text?.trim()) continue;
    passages.set(passageKey(f), [...(passages.get(passageKey(f)) ?? []), f]);
  }
  if (!input.leftOut || !report?.foldedRecords || passages.size === 0)
    return { operations, dispositions, quality: input.quality };
  const { noteRefByFile, documentIdByPath } = input.leftOut;

  const foldedRecords = report.foldedRecords.map((listed) => {
    const passage = passages.get(passageKey(listed))?.shift();
    if (!passage) return listed;
    let ref = leftOutItemRef(passage);
    // Two identical passages of one file are two items.
    for (let n = 2; ref in dispositions; n++)
      ref = `${leftOutItemRef(passage)}-${n}`;

    const noteRef = noteRefByFile.get(passage.file);
    const note = operations.find(
      (op) =>
        (op.op === "create_entity" || op.op === "update_entity") &&
        op.ref === noteRef
    );
    const home =
      note?.op === "create_entity"
        ? {
            ...(note.targetWorkspaceId
              ? { targetWorkspaceId: note.targetWorkspaceId }
              : {}),
            ...(note.projectId ? { projectId: note.projectId } : {}),
            ...(note.projectRef ? { projectRef: note.projectRef } : {}),
          }
        : {};
    const [record] = stampImportSourceDocuments(
      [
        {
          op: "create_entity",
          ref,
          profileSlug: "note",
          title: passage.title,
          content: passage.text!,
          // The note holds its passage, however short.
          bodyAsDocument: true,
          ...home,
        },
      ],
      new Map([[ref, passage.file]]),
      documentIdByPath ?? {}
    );
    operations.push(record!);
    if (note)
      operations.push({
        op: "create_relation",
        type: DRAWN_FROM_NOTE_RELATION,
        sourceRef: ref,
        // A re-run's changed file is an update of a note the pod holds.
        targetRef: note.op === "update_entity" ? note.entityId : noteRef!,
      });
    dispositions[ref] = {
      status: "reject",
      reasonCode: PROPOSAL_ITEM_FILED_OFF,
      reason: listed.reason,
    };
    return { ...listed, ref };
  });

  return {
    operations,
    dispositions,
    quality: { ...report, foldedRecords },
  };
}
