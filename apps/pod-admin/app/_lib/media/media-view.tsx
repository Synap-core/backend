"use client";

/**
 * The console's ONE media door, drawn: give it a `MediaRef` (from
 * `resolveEntityMedia`, `documentFileMedia`, …) and it signs, loads and draws
 * or plays it, every state worded. Never an `<img>`, `<video>` or `<audio>`
 * anywhere else in the console (`__tripwires__/content-renderer.test.ts`).
 *
 *   · loading — a sized placeholder, so the page does not jump;
 *   · image   — lazy, bounded (`thumb` in a card or list, `full` on the
 *               object's own page); a click opens it full size;
 *   · video   — a player with its own controls; it loads the metadata only,
 *               never autoplays, and the file stays one click away;
 *   · audio   — the same, as a bar;
 *   · file    — a stored file that is not drawable or playable inline (an
 *               SVG, a type the pod did not name): named, and downloaded on
 *               purpose;
 *   · external — an address outside the pod: a link the reader follows,
 *               never loaded;
 *   · failed  — why, in the reader's words, with "Try again" when asking
 *               again can help, and the file when the browser could not play
 *               it. A failure never looks like "no image".
 *
 * `InlinePicture` is the same door for a small picture a value carries
 * inline (an app's icon): only an allowlisted raster `data:` URL is drawn
 * (`inlinePictureSrc`), anything else draws the caller's `fallback`.
 */

import { useEffect, useState, type ReactNode } from "react";
import {
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalHeader,
} from "@heroui/react";
import { Download, ExternalLink, FileWarning, ImageOff } from "lucide-react";
import type { MediaRef } from "@synap-core/types/presentation";
import { EXTERNAL_REL } from "../object/content/markdown-model";
import {
  fileTypeLabel,
  imageDraw,
  inlinePictureSrc,
  withLoadFailure,
  type ImageDraw,
} from "./stored-media-model";
import { mediaT } from "./copy";
import { useStoredMedia } from "./use-stored-media";

/**
 * `row` beside a list row's lines (a needs-you row's picture); `thumb` in a
 * card or list; `full` on the object's own page.
 */
export type MediaSize = "row" | "thumb" | "full";

const BOX: Record<MediaSize, string> = {
  row: "h-12 w-12",
  thumb: "h-40 w-full max-w-[16rem]",
  full: "h-64 w-full max-w-xl",
};

const IMG: Record<MediaSize, string> = {
  row: "max-h-12 max-w-12",
  thumb: "max-h-40 max-w-[16rem]",
  full: "max-h-[70vh] max-w-full",
};

/**
 * The image's edge: an outline drawn just inside it. An inset ring is a box
 * shadow, which an image's own pixels paint over, so it never showed.
 */
export const IMAGE_EDGE =
  "outline outline-1 -outline-offset-1 outline-foreground/10";

const CHIP =
  "inline-flex max-w-full items-center gap-1.5 rounded-md bg-foreground/[0.05] px-2 py-1 type-meta text-foreground/80 ring-1 ring-inset ring-foreground/10";

const DOOR =
  "underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

/**
 * One `ImageDraw`, drawn. Pure of the pod: the page-level `MediaView` feeds it
 * the signing; tests feed it each state.
 */
export function MediaFrame({
  draw,
  alt,
  size,
  onRetry,
  onOpen,
  onMediaError,
}: {
  draw: ImageDraw;
  /** The record's name or caption. */
  alt: string;
  size: MediaSize;
  onRetry?: () => void;
  onOpen?: () => void;
  /** The signed `src` whose image, video or audio element errored. */
  onMediaError?: (src: string) => void;
}) {
  const t = mediaT();
  // What it is called to someone who cannot see it, when the record named it
  // nothing: the kind it is, never "Image" over a recording.
  const name =
    alt.trim() ||
    (draw.state === "video"
      ? "Video"
      : draw.state === "audio"
        ? "Audio"
        : "Image");
  switch (draw.state) {
    case "none":
      return null;
    case "loading":
      return (
        <div
          role="status"
          aria-busy="true"
          aria-label={t("loading", { name })}
          className={`${BOX[size]} rounded-lg bg-foreground/[0.07] shimmer-pulse`}
        />
      );
    case "failed":
      return (
        <div
          className={`${BOX[size]} flex flex-col items-center justify-center gap-2 rounded-lg px-4 text-center ring-1 ring-inset ring-foreground/10`}
        >
          {draw.downloadHref ? (
            <FileWarning
              aria-hidden="true"
              className="h-5 w-5 text-foreground/45"
            />
          ) : (
            <ImageOff
              aria-hidden="true"
              className="h-5 w-5 text-foreground/45"
            />
          )}
          <p className="type-meta text-foreground/70">{draw.message}</p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            {draw.retryable && onRetry && (
              <Button size="sm" variant="flat" onPress={onRetry}>
                {t("retry")}
              </Button>
            )}
            {draw.downloadHref && (
              <a
                href={draw.downloadHref}
                className={`inline-flex items-center gap-1.5 type-meta text-foreground/75 ${DOOR}`}
              >
                <Download aria-hidden="true" className="h-3.5 w-3.5" />
                {t("download")}
              </a>
            )}
          </div>
        </div>
      );
    case "external":
      return (
        <a
          href={draw.href}
          target="_blank"
          rel={EXTERNAL_REL}
          className={`${CHIP} ${DOOR}`}
        >
          <ExternalLink aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{t("image", { name })}</span>
        </a>
      );
    case "file": {
      const label = `${fileTypeLabel(draw.mime)} · ${name}`;
      return draw.href ? (
        <a href={draw.href} className={`${CHIP} ${DOOR}`}>
          <Download aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{label}</span>
        </a>
      ) : (
        <span className={CHIP}>
          <span className="truncate">{label}</span>
        </span>
      );
    }
    case "video": {
      const { src } = draw;
      return (
        <div className="flex w-fit max-w-full flex-col gap-1.5">
          {/* A plain <video> on the pod's signed URL: it only DECODES frames
              (never renders its source as a document), loads the metadata
              until played, never autoplays, and the reader's own controls
              do the rest. No captions exist to attach: the file is stored
              as made. */}
          <video
            src={src}
            controls
            preload="metadata"
            playsInline
            aria-label={name}
            onError={() => onMediaError?.(src)}
            className={`${IMG[size]} h-auto w-auto rounded-lg bg-foreground/[0.05] ${IMAGE_EDGE}`}
          />
          <a
            href={src}
            className={`inline-flex w-fit items-center gap-1.5 type-meta text-foreground/75 ${DOOR}`}
          >
            <Download aria-hidden="true" className="h-3.5 w-3.5" />
            {t("download")}
          </a>
        </div>
      );
    }
    case "audio": {
      const { src } = draw;
      return (
        <div className="flex w-full max-w-md flex-col gap-1.5">
          <span className="truncate type-meta text-foreground/75">{name}</span>
          <audio
            src={src}
            controls
            preload="metadata"
            aria-label={name}
            onError={() => onMediaError?.(src)}
            className="w-full"
          />
          <a
            href={src}
            className={`inline-flex w-fit items-center gap-1.5 type-meta text-foreground/75 ${DOOR}`}
          >
            <Download aria-hidden="true" className="h-3.5 w-3.5" />
            {t("download")}
          </a>
        </div>
      );
    }
    case "image": {
      const { src } = draw;
      return (
        <button
          type="button"
          onClick={onOpen}
          aria-label={t("open", { name })}
          className="block w-fit max-w-full cursor-zoom-in rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          {/* A plain <img>, not next/image: the URL is signed and expires,
              and the console's server must never fetch or cache it. */}
          <img
            src={src}
            alt={name}
            loading="lazy"
            decoding="async"
            onError={() => onMediaError?.(src)}
            className={`${IMG[size]} h-auto w-auto rounded-lg object-contain ${IMAGE_EDGE}`}
          />
        </button>
      );
    }
  }
}

/**
 * One `ImageDraw`, with the full-size viewer an image opens in: what every
 * caller of the door mounts. `MediaView` feeds it a signing; a document's
 * image (`content/document-image.tsx`) the bytes the pod read for it.
 */
export function MediaDraw({
  draw,
  alt,
  size,
  onRetry,
  onMediaError,
  onViewerChange,
}: {
  draw: ImageDraw;
  alt: string;
  size: MediaSize;
  onRetry?: () => void;
  onMediaError?: (src: string) => void;
  /**
   * The full-size viewer opens (told before it does) or is gone: a popover
   * that holds the picture stays open under it. Pass a stable function.
   */
  onViewerChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const showViewer = (next: boolean) => {
    onViewerChange?.(next);
    setOpen(next);
  };
  // Removed while its viewer is open: the viewer is gone too.
  useEffect(() => () => onViewerChange?.(false), [onViewerChange]);
  // Only the full-size viewer needs a name here; the frame defaults its own by
  // what it draws (an image, a video or a recording).
  const name = alt.trim() || "Image";
  const t = mediaT();
  return (
    <>
      <MediaFrame
        draw={draw}
        alt={alt}
        size={size}
        onRetry={onRetry}
        onOpen={() => showViewer(true)}
        onMediaError={onMediaError}
      />
      {draw.state === "image" && (
        <Modal
          isOpen={open}
          onClose={() => showViewer(false)}
          size="5xl"
          scrollBehavior="inside"
          // Above a popover that holds the picture: react-aria puts every
          // popover at 100000, a modal at 50.
          classNames={{ wrapper: "z-[100001]", backdrop: "z-[100001]" }}
        >
          <ModalContent>
            <ModalHeader className="flex items-center justify-between gap-3 pr-12 type-row-title font-semibold">
              <span className="truncate">{name}</span>
              <a
                href={draw.src}
                // A browser opens no `data:` address: it is saved instead.
                download={draw.src.startsWith("data:") ? name : undefined}
                className={`inline-flex shrink-0 items-center gap-1.5 type-meta font-normal text-foreground/75 ${DOOR}`}
              >
                <Download aria-hidden="true" className="h-3.5 w-3.5" />
                {t("download")}
              </a>
            </ModalHeader>
            <ModalBody className="items-center pb-6">
              <img
                src={draw.src}
                alt={name}
                decoding="async"
                className="max-h-[80vh] max-w-full rounded-lg object-contain"
              />
            </ModalBody>
          </ModalContent>
        </Modal>
      )}
    </>
  );
}

/**
 * A `MediaRef` signed for the person reading and drawn. `viaEntityId` names
 * the record the media is drawn FOR, so the pod checks that one record holds
 * it (`?entityId=` on the document door).
 */
export function MediaView({
  media,
  alt,
  size,
  viaEntityId,
  onViewerChange,
}: {
  media: MediaRef;
  alt: string;
  size: MediaSize;
  viaEntityId?: string | null;
  /** See `MediaDraw`. */
  onViewerChange?: (open: boolean) => void;
}) {
  const stored = media.via === "stored" ? media : null;
  const sign = useStoredMedia(stored, { viaEntityId });
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null);
  const draw = withLoadFailure(
    imageDraw(media, stored ? sign : null, {
      podConfigured: sign.podConfigured,
    }),
    brokenSrc
  );
  return (
    <MediaDraw
      draw={draw}
      alt={alt}
      size={size}
      onRetry={() => {
        setBrokenSrc(null);
        sign.refetch();
      }}
      onMediaError={setBrokenSrc}
      onViewerChange={onViewerChange}
    />
  );
}

/**
 * A small picture carried inside a value (an app's icon), drawn only when it
 * is an allowlisted raster `data:` URL (`inlinePictureSrc`); else the
 * caller's `fallback`. Decorative: the name it stands beside says what it is.
 */
export function InlinePicture({
  value,
  edge,
  className,
  fallback = null,
}: {
  value: string | null | undefined;
  /** Its width and height in pixels. */
  edge: number;
  className?: string;
  fallback?: ReactNode;
}) {
  const src = inlinePictureSrc(value);
  // A picture the browser cannot decode falls back too, never a broken icon.
  const [broken, setBroken] = useState<string | null>(null);
  if (!src || broken === src) return <>{fallback}</>;
  return (
    <img
      src={src}
      alt=""
      width={edge}
      height={edge}
      decoding="async"
      onError={() => setBroken(src)}
      className={className}
    />
  );
}
