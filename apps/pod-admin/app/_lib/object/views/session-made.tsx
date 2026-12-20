"use client";

/**
 * One row of a session's "What it made", with its PREVIEW (decision
 * 79eb0b7b, L3), from the facts the output carries (`outputPreview`): an
 * image, a video or a recording through the ONE media door (`MediaView`,
 * thumbnail); a stored file named by its type (a Lottie archive, a GLB: its
 * own page is the door, D3); and the list's FIRST HTML page framed below it
 * (`MadePage`), as Connected frames only its first page. No row reads
 * anything to draw its preview: the media door signs what it shows.
 */

import { ObjectPageLink } from "../../beside/beside-door";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import { MediaView } from "../../media/media-view";
import { fileTypeLabel } from "../../media/stored-media-model";
import { SectionCard } from "../../../(admin)/components/section-card";
import { HtmlPagePreview } from "../content/html-preview";
import { useDocumentContent } from "../content/use-document-content";
import { objectPage } from "../content/markdown-model";
import {
  outputPreview,
  type OutputMediaFacts,
  type OutputPreview,
} from "../output-preview-model";
import { objectViewsT } from "./copy";

/** The fields of a `SessionOutput` a row reads. */
export interface MadeOutput {
  id: string;
  kind: string;
  refId: string;
  title: string;
  entityProfile?: { displayName?: string | null } | null;
  media?: OutputMediaFacts | null;
}

const LINK =
  "break-words rounded-sm text-[13px] text-foreground underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

export function MadeRow({ output }: { output: MadeOutput }) {
  const preview = outputPreview(output);
  const href = objectPage(output.kind, output.refId);
  const noun =
    output.entityProfile?.displayName ?? resolveObjectNoun(output.kind);
  const title = output.title || "Untitled";
  const line = (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
      <span className="text-[12px] text-foreground/65">{noun}</span>
      {href ? (
        <ObjectPageLink href={href} className={LINK}>
          {title}
        </ObjectPageLink>
      ) : (
        <span className="break-words text-[13px] text-foreground/85">
          {title}
        </span>
      )}
      {preview.kind === "file" && (
        <span data-made-type="" className="text-[12px] text-foreground/55">
          {fileTypeLabel(preview.mimeType)}
        </span>
      )}
    </span>
  );
  if (preview.kind !== "media") return line;
  return (
    <span className="flex min-w-0 flex-col gap-1.5" data-made-preview="">
      <MediaView
        media={preview.media}
        alt={title}
        size="thumb"
        viaEntityId={preview.viaEntityId}
      />
      {line}
    </span>
  );
}

/** The first HTML page among the outputs: the one the list frames. */
export function firstMadePage(
  outputs: readonly MadeOutput[]
): { output: MadeOutput; documentId: string } | null {
  for (const output of outputs) {
    const preview: OutputPreview = outputPreview(output);
    if (preview.kind === "page") {
      return { output, documentId: preview.documentId };
    }
  }
  return null;
}

/** That page, framed without the pod bridge (a preview reads nothing). */
export function MadePage({
  documentId,
  title,
}: {
  documentId: string;
  title: string;
}) {
  const t = objectViewsT();
  const body = useDocumentContent(documentId);
  if (body.content?.kind !== "page") return null;
  return (
    <SectionCard variant="flat" title={title}>
      <HtmlPagePreview
        html={body.content.html}
        title={title}
        workspaceId={body.content.workspaceId}
        note={t("session.made.page")}
      />
    </SectionCard>
  );
}
