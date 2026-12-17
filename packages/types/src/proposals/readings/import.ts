/**
 * An IMPORT (a graph the import door filed: `capture.graph`, or `import.graph`
 * before the two were unified, with no `graphSource`), read as what it is: an
 * import of N files ("Import 239 files"). Pure.
 *
 * WHY. An import shares its proposal type with a capture, but a capture says
 * so (`graphSource: "capture"`, `./capture.ts`) and an import does not, so it
 * read generic everywhere: "Capture" on the run page, the review set, the
 * request's heading and "Your move: Review: Capture" (S3 run 6121331d, 17 Dec
 * 2026). The same type filed by "propose app from playbook" says so too
 * (`graphSource: "playbook_app"`) and is not an import.
 *
 * SOURCES. The stored envelope only (`proposals.data`, the request payload):
 * the number of files the source held (`reimport.files`, the run's own count),
 * else the files it read (`quality.counts.filesProcessed` + `filesEmpty`),
 * else the items it staged (`sourceDocumentIds`). None of them: the verb
 * alone ("Import"), never the capture's word.
 *
 * Also read by the decision bar: an import is filed straight to review (the
 * import door never asks the trust rules), so no "Always approve…" can ever
 * apply to the next one.
 */

import { resolveActionLabel } from "../../vocabulary/index.js";
import { proposalsT } from "../copy.js";

/** The proposal types an import graph is filed under: the ONE list (the api reads it). */
export const IMPORT_GRAPH_PROPOSAL_TYPES = [
  "capture.graph",
  "import.graph",
] as const;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  !!v && typeof v === "object" && !Array.isArray(v);
const count = (v: unknown): number | null =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null;

/** The import's own keys: what the import door files and a capture never does. */
function carriesImport(v: unknown): boolean {
  return (
    isObj(v) &&
    (isObj(v.reimport) ||
      isObj(v.quality) ||
      isObj(v.corpusMap) ||
      Array.isArray(v.sourceDocumentIds))
  );
}

/** Was this request filed by the import door? */
export function isImportGraph(row: {
  proposalType?: string | null;
  data?: unknown;
  payload?: unknown;
}): boolean {
  const type = typeof row.proposalType === "string" ? row.proposalType : "";
  if (!(IMPORT_GRAPH_PROPOSAL_TYPES as readonly string[]).includes(type)) {
    return false;
  }
  const parts = [row.data, row.payload];
  // A capture and an app's import say who filed them; an import does not.
  if (parts.some((v) => isObj(v) && typeof v.graphSource === "string")) {
    return false;
  }
  return parts.some(carriesImport);
}

/** How many files the import brings in, from its stored envelope; null when it said none. */
export function importFileCount(
  data: unknown,
  payload?: unknown
): number | null {
  for (const v of [data, payload]) {
    if (!isObj(v)) continue;
    const files = isObj(v.reimport) ? count(v.reimport.files) : null;
    if (files !== null && files > 0) return files;
    const counts =
      isObj(v.quality) && isObj(v.quality.counts) ? v.quality.counts : null;
    const read = counts ? count(counts.filesProcessed) : null;
    if (read !== null && read > 0)
      return read + (count(counts!.filesEmpty) ?? 0);
    if (Array.isArray(v.sourceDocumentIds) && v.sourceDocumentIds.length > 0) {
      return v.sourceDocumentIds.length;
    }
  }
  return null;
}

/** What approving an import does, in words: "Import 239 files", else "Import". */
export function importTitle(data: unknown, payload?: unknown): string {
  const verb = resolveActionLabel("import", "imperative");
  const n = importFileCount(data, payload);
  return n === null
    ? verb
    : proposalsT()("proposals.reading.import.files", { verb, n });
}
