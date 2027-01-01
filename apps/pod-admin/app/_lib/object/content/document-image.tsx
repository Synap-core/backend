"use client";

/**
 * One image of a markdown body, drawn through the console's ONE media door
 * (`MediaDraw`). The bytes come from the pod (`documents.image`):
 *
 *   · an image the pod stores shows, on the reader's own rights, even when
 *     the signed link the text holds has expired;
 *   · another site's image is named, with a button: loading it tells that
 *     site its image was read, so the reader chooses, and the pod fetches it;
 *   · a failure says why, beside the image's own description.
 */

import { useState, type ReactNode } from "react";
import { Button } from "@heroui/react";
import {
  DOCUMENT_IMAGE_SRC_MAX_CHARS,
  documentImageT,
  isDocumentImageRetryable,
  isInlineDocumentImage,
  type DocumentImageAnswer,
} from "@synap-core/types/cell-bridge";
import { MediaDraw } from "../../media/media-view";
import {
  withLoadFailure,
  type ImageDraw,
} from "../../media/stored-media-model";
import type { EmbedHost } from "./embed-context";
import type { DocumentImageRead } from "./use-document-image";

const TOO_LONG: DocumentImageAnswer = {
  status: "failed",
  reason: "unsupported",
};

/** What a read draws; null for another site's image nobody asked for yet. */
export function documentImageDraw(
  read: Pick<DocumentImageRead, "answer" | "failed">,
  alt: string
): ImageDraw | null {
  const t = documentImageT();
  const why = (words: string) =>
    alt.trim() ? `${alt.trim()}. ${words}` : words;
  const { answer } = read;
  if (!answer) {
    return read.failed
      ? { state: "failed", message: why(t("readFailed")), retryable: true }
      : { state: "loading" };
  }
  switch (answer.status) {
    case "ready":
      return {
        state: "image",
        src: `data:${answer.mimeType};base64,${answer.base64}`,
      };
    case "failed":
      return {
        state: "failed",
        message: why(t(answer.reason)),
        retryable: isDocumentImageRetryable(answer.reason),
      };
    case "external":
      return null;
  }
}

/** Mount it with `key={src}`: a press is for ONE address, never the next one. */
export function DocumentImage({
  src,
  alt,
  documentId,
  useImage,
  mention,
}: {
  src: string;
  alt: string;
  documentId: string | null;
  useImage: NonNullable<EmbedHost["useImage"]>;
  /** The image named, with its link out: what stands before a press. */
  mention: ReactNode;
}) {
  const t = documentImageT();
  const [asked, setAsked] = useState(false);
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null);
  const inline = isInlineDocumentImage(src);
  const askable = !inline && src.length <= DOCUMENT_IMAGE_SRC_MAX_CHARS;
  const named = useImage(src, { documentId, load: false, enabled: askable });
  const loaded = useImage(src, {
    documentId,
    load: true,
    enabled: askable && asked,
  });
  const read = asked ? loaded : named;
  const draw: ImageDraw | null = inline
    ? { state: "image", src }
    : documentImageDraw(
        askable ? read : { answer: TOO_LONG, failed: false },
        alt
      );

  if (draw) {
    return (
      <MediaDraw
        draw={withLoadFailure(draw, brokenSrc)}
        alt={alt}
        size="full"
        onRetry={() => {
          setBrokenSrc(null);
          read.retry();
        }}
        onMediaError={setBrokenSrc}
      />
    );
  }
  const site =
    read.answer?.status === "external" ? read.answer.site : undefined;
  return (
    <span className="flex max-w-full flex-wrap items-center gap-2">
      {mention}
      {site && (
        <span className="type-meta text-foreground/65">
          {t("external", { site })}
        </span>
      )}
      {/* Only a stored document's own address is fetched for a reader. */}
      {documentId && (
        <Button size="sm" variant="flat" onPress={() => setAsked(true)}>
          {t("load")}
        </Button>
      )}
    </span>
  );
}
