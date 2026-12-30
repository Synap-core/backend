"use client";

/**
 * The change itself, under a question (`ask-draft.tsx`), through the request
 * page's own body. In its own module so it loads only when a draft is drawn:
 * it draws documents, whose embeds draw the ask card that holds it.
 */

import { DocumentUpdateChanges } from "../../../proposal/[id]/DocumentUpdateChanges";
import { DocumentChanges } from "../../../_lib/object/content/document-changes";
import type { AskDraft } from "./ask-draft-model";

export function AskDraftBody({
  draft,
  documentId,
}: {
  draft: AskDraft;
  documentId: string;
}) {
  const { change, payload, regions } = draft;
  return (
    <DocumentUpdateChanges
      payload={payload}
      envelope={change.data}
      documentId={documentId}
      workspaceId={change.workspaceId ?? null}
      status="pending"
      actionable
      regions={regions}
      fallback={<DocumentChanges changes={regions} />}
    />
  );
}
