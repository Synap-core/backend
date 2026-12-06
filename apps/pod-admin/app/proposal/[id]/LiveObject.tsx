"use client";

/**
 * A request approved and landed becomes the object it landed on (founder, 30
 * Nov 2026: "when I approved, we should switch into the real entity"; 1 Dec
 * 2026: "after we validate, this page should transform into the entity
 * itself"): the page draws that object LIVE, through the body its own page
 * uses, and folds the change under it.
 *
 *   LiveObject  a document read on the VIEWER's floor (`documents.get` raw,
 *               the door `/open/document` reads) and drawn by the one
 *               content renderer (`DocumentContentSection`): an HTML page
 *               RUNS in its frame with its declared reads answered by the
 *               frame read door as that document; Markdown reads as the
 *               document, drawn by the bundle's document cell (live, as
 *               `/open/document` draws it) when the pod has it. An entity read the way `/open/entity` reads it
 *               (`useEntityRead`) and drawn by the one entity body
 *               (`EntityBody`: its fields or its kind's detail cell, its
 *               status, its work, its content). A viewer who cannot read it
 *               is told so in one sentence, never shown an empty frame; a
 *               failed read says so with Try again.
 *   ChangeFold  "What changed", closed: the request's change view as it was
 *               drawn before it applied (a document's change, a status
 *               move's pills, a record's fields, a session's update), so
 *               nothing is lost. A page preview in it still reads nothing,
 *               and says so without "until approved" (`PreviewNoteContext`).
 *   LiveOrChange  the two together once it landed; the change view alone
 *               before (pending, rejected, set aside).
 *
 * A pending request never reaches here: an unapproved page never reads the
 * pod. The door to the object is the decided line's `Open`, never a second
 * one here.
 */

import type { ReactNode } from "react";
import { nounParams, resolveNoun } from "@synap-core/types/vocabulary";
import { trpc } from "../../../lib/trpc";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../(admin)/components/resource-row";
import { SectionCard } from "../../(admin)/components/section-card";
import { DocumentContentSection } from "../../_lib/object/content/content-block";
import { documentContent } from "../../_lib/object/content/document-model";
import { PreviewNoteContext } from "../../_lib/object/content/html-preview";
import { RenderedObject } from "../../_lib/object/content/rendered-object";
import { EDITABLE_DOCUMENT_TYPES } from "../../_lib/object/content/use-object-renderer";
import type { TrpcErrorLike } from "../../_lib/object/load-failure";
import { useReauthOnUnauthorized } from "../../_lib/object/use-reauth";
import { EntityBody, useEntityRead } from "../../open/_views/entity-body";
import { proposalPageT } from "./copy";

/** The object a decided request landed on, drawn live. */
export type LiveObjectRef =
  | { kind: "document"; id: string }
  | { kind: "entity"; id: string; profileSlug: string | null };

/** "You can’t open this task…": one sentence, named by what it is. */
function Hidden({ kind }: { kind: string }) {
  const t = proposalPageT();
  return (
    <p data-live-object="hidden" className="text-[12.5px] text-foreground/65">
      {t("live.hidden", nounParams(resolveNoun(kind)))}
    </p>
  );
}

export function LiveObject({ object }: { object: LiveObjectRef }) {
  return object.kind === "entity" ? (
    <LiveEntity id={object.id} profileSlug={object.profileSlug} />
  ) : (
    <LiveDocument id={object.id} />
  );
}

function LiveDocument({ id }: { id: string }) {
  const t = proposalPageT();
  const query = trpc.documents.get.useQuery(
    { documentId: id, format: "raw" },
    { retry: false }
  );
  useReauthOnUnauthorized(query.error);
  const read = query.isLoading
    ? null
    : documentContent(query.error, query.data);
  if (read?.kind === "hidden") return <Hidden kind="document" />;
  // The page is anchored to the document it is: its context, its brand,
  // and the door its reads are answered by.
  const content =
    read?.kind === "page" && !read.documentId
      ? { ...read, documentId: id }
      : read;
  const section = (
    <DocumentContentSection
      title={t("live.title")}
      content={content}
      measure="wide"
      onRetry={() => void query.refetch()}
    />
  );
  // Text the bundle's editor opens (written or still empty): drawn by the
  // document's own renderer, live, as `/open/document` draws it, so the
  // document a person just approved is the one they go on using (founder,
  // 4 Dec 2026). No bundle, or one without the editor: the reader.
  const doc = query.data?.document;
  const editable =
    !!doc &&
    EDITABLE_DOCUMENT_TYPES.has(doc.type) &&
    (read?.kind === "content" || read?.kind === "empty");
  return (
    <div data-live-object={read?.kind ?? "loading"} className="min-w-0">
      {editable ? (
        <RenderedObject
          subject={{ kind: "document", documentId: id, documentType: doc.type }}
          workspaceId={doc.workspaceId ?? null}
          title={doc.title ?? ""}
          roomDocumentId={id}
          fallback={section}
        />
      ) : (
        section
      )}
    </div>
  );
}

/**
 * The entity, read as its own page reads it and drawn by its own page's
 * body. Not found or refused reads as one sentence (the request page never
 * shows what the pod would not); any other failure is a failed read, with
 * Try again.
 */
function LiveEntity({
  id,
  profileSlug,
}: {
  id: string;
  profileSlug: string | null;
}) {
  const t = proposalPageT();
  const { query, data, next } = useEntityRead(id);
  const error: TrpcErrorLike = query.error;
  const code = error?.data?.code;
  const entity = data?.entity;
  const kind =
    entity?.profileSlug?.trim() || profileSlug || entity?.type || "entity";
  if (code === "NOT_FOUND" || code === "FORBIDDEN") {
    return <Hidden kind={kind} />;
  }
  const state = query.isLoading
    ? "loading"
    : query.error || !entity
      ? "error"
      : "entity";
  return (
    <div data-live-object={state} className="min-w-0">
      <SectionCard variant="flat" title={t("live.title")}>
        {state === "loading" ? (
          <ResourceRowSkeleton count={3} />
        ) : state === "error" || !entity || !data ? (
          <ResourceRowError
            message={t("live.failed")}
            onRetry={() => void query.refetch()}
          />
        ) : (
          <div className="flex min-w-0 flex-col gap-6">
            <EntityBody id={id} entity={entity} data={data} next={next} />
          </div>
        )}
      </SectionCard>
    </div>
  );
}

/**
 * The change view, or, once the request landed on an object, that object
 * live with the change folded under it. `hasChange` false: the fold would
 * be empty, so only the object is drawn.
 */
export function LiveOrChange({
  live,
  hasChange = true,
  fold = false,
  children,
}: {
  live: LiveObjectRef | null;
  hasChange?: boolean;
  /** No object to draw (the reader is on it), but the request is decided: fold the change. */
  fold?: boolean;
  children: ReactNode;
}) {
  if (!live) {
    return fold && hasChange ? (
      <ChangeFold>{children}</ChangeFold>
    ) : (
      <>{children}</>
    );
  }
  return (
    <>
      <LiveObject object={live} />
      {hasChange && <ChangeFold>{children}</ChangeFold>}
    </>
  );
}

/** "What changed", folded: the change view, closed by default. */
export function ChangeFold({ children }: { children: ReactNode }) {
  const t = proposalPageT();
  return (
    <details data-what-changed="" className="group min-w-0">
      <summary className="min-h-9 cursor-pointer select-none py-1.5 text-[13px] font-medium text-foreground/75">
        {t("live.changed")}
      </summary>
      <div className="pt-2">
        <PreviewNoteContext.Provider value={t("live.previewNote")}>
          {children}
        </PreviewNoteContext.Provider>
      </div>
    </details>
  );
}
