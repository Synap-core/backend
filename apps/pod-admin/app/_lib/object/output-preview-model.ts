/**
 * What a session's output previews as (decision 79eb0b7b, L3), and the goal's
 * gallery of them. Pure: the facts come with the output itself
 * (`SessionOutput.media`, read by the pod in the same title reads), so a list
 * draws its previews without one more read per row.
 *
 *   · media — an image, a video or a recording the pod holds: the console's
 *             ONE media door (`MediaView`) signs and draws it;
 *   · page  — an HTML page (a document of type `html`, or a stored
 *             `text/html` file): framed, never inlined;
 *   · file  — any other stored file (a Lottie archive, a GLB, a PDF): its
 *             media type, the file one door away on its own page (D3: no
 *             player inline);
 *   · none  — nothing to preview (a view, a note, a markdown document): the
 *             row is its name and its door, as before.
 */

import type { MediaRef } from "@synap-core/types/presentation";
import { isHtmlPageMime } from "./content/document-model";
import { documentFileMedia } from "../media/stored-media-model";

/** The preview facts an output carries (`SessionOutput.media`, api). */
export interface OutputMediaFacts {
  mimeType: string | null;
  documentId: string | null;
  documentType?: string;
}

export type OutputPreview =
  | { kind: "media"; media: MediaRef; viaEntityId: string | null }
  | { kind: "page"; documentId: string }
  | { kind: "file"; mimeType: string }
  | { kind: "none" };

export function outputPreview(output: {
  kind: string;
  refId: string;
  media?: OutputMediaFacts | null;
}): OutputPreview {
  const facts = output.media;
  if (!facts) return { kind: "none" };
  const mime = facts.mimeType?.trim() || null;
  const documentId = facts.documentId?.trim() || null;
  if (
    documentId &&
    (facts.documentType === "html" || isHtmlPageMime(mime ?? undefined))
  ) {
    return { kind: "page", documentId };
  }
  // An image, a video or a recording: the media door's own reading.
  const media = documentId ? documentFileMedia(documentId, mime) : null;
  if (media) {
    return {
      kind: "media",
      media,
      // A file entity's bytes are read through the entity it belongs to.
      viaEntityId: output.kind === "entity" ? output.refId : null,
    };
  }
  // A stored file: a file entity, or a document stored as a file.
  if (
    mime &&
    (output.kind === "entity" ||
      (output.kind === "document" && facts.documentType === "file"))
  ) {
    return { kind: "file", mimeType: mime };
  }
  return { kind: "none" };
}

/** Is this preview a still image (what the goal's gallery compares)? */
export function isStillImage(preview: OutputPreview): boolean {
  return (
    preview.kind === "media" &&
    preview.media.via === "stored" &&
    /^image\//i.test(preview.media.mime ?? "")
  );
}

/** Sessions the goal's gallery puts side by side, newest first. */
export const GOAL_GALLERY_CAP = 6;

/** One output of a goal's session, as `projects.outputs` lists it. */
export interface GoalOutputItem {
  id: string;
  kind: string;
  title: string;
  ref: { kind: string; id: string };
  sessionId: string;
  sessionTitle: string;
  createdAt: string;
  media?: OutputMediaFacts | null;
}

export interface GoalGalleryTile {
  sessionId: string;
  sessionTitle: string;
  item: GoalOutputItem;
  preview: Extract<OutputPreview, { kind: "media" }>;
}

/**
 * The goal's versions to compare: for each of its sessions, the NEWEST still
 * image it made; sessions ordered by that image, newest first, at most
 * {@link GOAL_GALLERY_CAP}. A session that made no image is not a tile.
 */
export function goalGallery(
  items: readonly GoalOutputItem[]
): GoalGalleryTile[] {
  const newest = new Map<string, GoalGalleryTile>();
  for (const item of items) {
    const preview = outputPreview({
      kind: item.ref.kind,
      refId: item.ref.id,
      media: item.media,
    });
    if (preview.kind !== "media" || !isStillImage(preview)) continue;
    const held = newest.get(item.sessionId);
    if (held && held.item.createdAt >= item.createdAt) continue;
    newest.set(item.sessionId, {
      sessionId: item.sessionId,
      sessionTitle: item.sessionTitle,
      item,
      preview,
    });
  }
  return [...newest.values()]
    .sort((a, b) => b.item.createdAt.localeCompare(a.item.createdAt))
    .slice(0, GOAL_GALLERY_CAP);
}
