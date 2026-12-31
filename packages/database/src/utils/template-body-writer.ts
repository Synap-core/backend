/**
 * The ONE write of a template's new body over a template document nobody
 * changed (`writeTemplateDocumentBody`, called by the reconcile).
 *
 * The write itself lives in `@synap/api` (`services/template-apply/
 * write-template-document-body.ts`): it owes the edit's fact in its own
 * transaction (`oweEvent`, which this package cannot reach), as every
 * document door does. The API REGISTERS it at load, the same pattern as
 * `registerGrantReadProvider`. A process that registers nothing REFUSES the
 * write (a body is never rewritten without its fact), and the reconcile
 * leaves the page as it was.
 */
import type { WorkspaceDocumentInput } from "@synap-core/types/workspaces/definition";
import { templateDocumentBody } from "./template-document-body.js";

export interface TemplateBodyWrite {
  dbConn: any;
  documentId: string;
  /** The revision the caller read: compare-and-set, a person's save wins. */
  baseRevision: number;
  /** The pod's actor for the write (the person who applies the template). */
  userId: string;
  body: ReturnType<typeof templateDocumentBody>;
}

type Writer = (write: TemplateBodyWrite) => Promise<void>;
let writer: Writer | null = null;

/** The API registers the owing writer once at load. */
export function registerTemplateBodyWriter(fn: Writer): void {
  writer = fn;
}

/**
 * Write the template's body over a template document nobody changed: through
 * the content door, as the pod (`system`), compare-and-set on the revision the
 * caller read (a person's save in between is a conflict, and wins). The door
 * keeps the former body as a version under its author: restoring it is an
 * ordinary write. A page takes the reads the template declares now.
 */
export async function writeTemplateDocumentBody(opts: {
  dbConn: any;
  documentId: string;
  baseRevision: number;
  userId: string;
  doc: WorkspaceDocumentInput;
}): Promise<void> {
  if (!writer) {
    throw new Error(
      "a template's page body is written by the API, which registers its writer at load: none is registered in this process"
    );
  }
  await writer({
    dbConn: opts.dbConn,
    documentId: opts.documentId,
    baseRevision: opts.baseRevision,
    userId: opts.userId,
    body: templateDocumentBody(opts.doc),
  });
}
