/**
 * A template document's body as the record keeps it and as the installer
 * stores it: pure, writes nothing (the writes are `template-documents.ts`'s
 * create and `template-body-writer.ts`'s update).
 */
import type { WorkspaceDocumentInput } from "@synap-core/types/workspaces/definition";
import { namedDocumentBody } from "./claim-document-revision.js";
import { checkHtmlPage } from "./html-page.js";
import { stableStringify } from "./stable-stringify.js";
import { templateTextPrint } from "./template-given.js";

/**
 * A body as the record keeps it (`templateItemKey.body`): the text, and for a
 * page its declared reads, since a page is what it shows AND what it reads.
 */
export function documentBodyPrint(body: {
  type: string;
  content: string;
  reads?: unknown;
}): string {
  return templateTextPrint(
    body.type === "html"
      ? `${body.content}\n${stableStringify(body.reads ?? [])}`
      : body.content
  );
}

/** The template's body as this installer stores it (`installTemplateDocuments`). */
export function templateDocumentBody(doc: WorkspaceDocumentInput): {
  type: "markdown" | "html";
  content: string;
  reads?: unknown;
} {
  if (doc.type === "html") {
    const checked = checkHtmlPage({
      content: doc.content ?? "",
      reads: doc.reads,
    });
    return {
      type: "html",
      content: doc.content ?? "",
      // As the page door stores them: checked, `[]` when it declares none.
      reads: checked.ok ? (checked.reads ?? []) : doc.reads,
    };
  }
  // A markdown body is stored under its one title (`namedDocumentBody`).
  const { content } = namedDocumentBody({
    title: doc.title,
    type: "markdown",
    content: doc.content ?? "",
  });
  return { type: "markdown", content };
}
