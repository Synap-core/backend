"use client";

/**
 * The draft a question is about, drawn with the question (every ask card,
 * `AskAnswer`): when a document the ask names has a text change waiting
 * (`ask-draft-model.ts`), the change is shown on that document, through the
 * request page's own body (`DocumentUpdateChanges`: the text as it is now
 * with the change marked, or an HTML page before and after, and the line that
 * says the page moved since). Read-only: it is decided on its page, one door
 * away, where the document opens in review.
 *
 * `folded` (a question inside a document): closed until asked for, so a
 * document never draws a document by itself.
 */

import { Suspense, lazy, useId, useState } from "react";
import { Button } from "@heroui/react";
import { trpc } from "../../../../lib/trpc";
import { ExitLink } from "../../../../lib/exit-link";
import { openIn } from "../../../../lib/open-in";
import { useT } from "../../../../lib/i18n/locale-provider";
import { REQUEST_CATALOGS } from "../../../_lib/request/copy";
import { DocumentChanges } from "../../../_lib/object/content/document-changes";
import {
  pendingChangesInput,
  type PendingChange,
} from "../../../_lib/object/proposed/proposed-changes-model";
import { ResourceRowError } from "../../components/resource-row";
import type { AskSlot } from "./ask-detail";
import {
  askDraftDocuments,
  askDraftOf,
  type AskDraftDocument,
} from "./ask-draft-model";

// Loaded when a draft is drawn: it draws documents, whose embeds draw this
// ask card (a static import would be a cycle). React's own `lazy`, not
// `next/dynamic`: the content tests' double of that module loads the markdown
// view, which reaches this file, and would wait on itself.
const DocumentUpdateChanges = lazy(() =>
  import("../../../proposal/[id]/DocumentUpdateChanges").then((m) => ({
    default: m.DocumentUpdateChanges,
  }))
);

export function AskDrafts({
  slot,
  folded = false,
}: {
  slot: AskSlot;
  folded?: boolean;
}) {
  return (
    <>
      {askDraftDocuments(slot).map((document) => (
        <Draft
          key={document.id}
          document={document}
          askerId={slot.askerId ?? null}
          folded={folded}
        />
      ))}
    </>
  );
}

function Draft({
  document,
  askerId,
  folded,
}: {
  document: AskDraftDocument;
  askerId: string | null;
  folded: boolean;
}) {
  const t = useT(REQUEST_CATALOGS);
  const id = useId();
  const [open, setOpen] = useState(!folded);
  // The document page's own read of what waits on it: one cache entry.
  const waiting = trpc.proposals.list.useQuery(
    pendingChangesInput(document.id),
    { staleTime: 30_000 }
  );
  if (waiting.error && !waiting.data)
    return (
      <ResourceRowError
        compact
        message={t("ask.draft.failed", { title: document.title })}
        onRetry={() => void waiting.refetch()}
      />
    );
  const draft = askDraftOf(
    document,
    askerId,
    (waiting.data?.items ?? []) as unknown as PendingChange[]
  );
  if (!draft) return null;
  const { change, payload, regions, others } = draft;
  const title = t("ask.draft.title", { title: document.title });
  return (
    <section
      data-ask-draft={change.id}
      aria-label={title}
      className="flex min-w-0 flex-col gap-2 rounded-lg p-3 ring-1 ring-inset ring-foreground/10"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <p className="min-w-0 flex-1 break-words type-caption font-medium text-foreground">
          {title}
        </p>
        <Button
          size="sm"
          variant="light"
          radius="full"
          aria-expanded={open}
          aria-controls={id}
          onPress={() => setOpen((o) => !o)}
        >
          {open ? t("ask.draft.hide") : t("ask.draft.show")}
        </Button>
        {/* A request about a document opens on its page, in review. */}
        <ExitLink
          exit={openIn({
            kind: "object",
            objectKind: "proposal",
            id: change.id,
          })}
          label={t("ask.draft.open")}
        />
      </div>
      <div id={id} hidden={!open} className="min-w-0">
        {open && (
          <Suspense fallback={<DocumentChanges changes={regions} />}>
            <DocumentUpdateChanges
              payload={payload}
              envelope={change.data}
              documentId={document.id}
              workspaceId={change.workspaceId ?? null}
              status="pending"
              actionable
              regions={regions}
              fallback={<DocumentChanges changes={regions} />}
            />
          </Suspense>
        )}
      </div>
      {others > 0 && (
        <p className="type-meta text-foreground/65">
          {t("ask.draft.more", { n: others })}
        </p>
      )}
    </section>
  );
}
