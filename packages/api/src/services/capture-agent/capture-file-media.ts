/**
 * A captured file's media type, decided by its BYTES (finding be596c79).
 *
 * A caller names a file's type from its extension (the CLI's `mimeFor`). A
 * photo saved as `winesafeTech.png` that is really an AVIF image was sent to
 * the image model as `image/png`; every provider refused it with a 400
 * ("Image format image/png not supported"), and the person was told the AI
 * was unreachable. The bytes decide here, wherever a capture sends a file to
 * be read or keeps it; the declared type stands only when the bytes say
 * nothing (`sniffImageFormat` returns null).
 *
 * The image model reads the inline raster types only (png, jpeg, gif, webp:
 * `INLINE_IMAGE_MIME_TYPES`). An AVIF or HEIC/HEIF photo is not converted:
 * the pod has no image library that converts them (`sharp` is not an API
 * dependency, and adding a native one is not done silently). Such a file is
 * kept with its true type and only the reading step is skipped, with the
 * reason said (`IMAGE_FORMAT_NOT_READ`), never an outage.
 */

import {
  FORMAT_SNIFF_HEAD_BYTES,
  sniffImageFormat,
  type SniffedImageFormat,
} from "../media-copy/image-sniff.js";

/** The degraded reason of a photo in a format the image model does not read. */
export const IMAGE_FORMAT_NOT_READ = "image_format_not_read" as const;

/** Image formats the image model does not take, named for a person. */
const NOT_READ_BY_VISION: Readonly<Partial<Record<SniffedImageFormat, string>>> =
  {
    "image/avif": "AVIF",
    "image/heic": "HEIC",
    "image/heif": "HEIF",
  };

/** Base64 characters that hold at least `FORMAT_SNIFF_HEAD_BYTES` bytes. */
const HEAD_BASE64_CHARS = Math.ceil(FORMAT_SNIFF_HEAD_BYTES / 3) * 4;

export interface CaptureFileMedia {
  /** The type to send and keep: the bytes', else the one declared. */
  mimeType: string;
  /** Set when the bytes are an image the image model does not read. */
  notReadByVision?: {
    format: string;
    /** One sentence for the person, carried as the extraction's warning. */
    message: string;
  };
}

/**
 * The media type of a captured file. Only a base64 file is sniffed (a utf8
 * file is text the caller already read as such). Pure.
 */
export function captureFileMedia(file: {
  content: string;
  mimeType: string;
  filename?: string;
  encoding?: "base64" | "utf8";
}): CaptureFileMedia {
  if (file.encoding === "utf8") return { mimeType: file.mimeType };
  // Base64 decoding never throws: characters outside the alphabet are
  // skipped, and bytes that prove nothing sniff to null below.
  const head = Buffer.from(file.content.slice(0, HEAD_BASE64_CHARS), "base64");
  const sniffed = sniffImageFormat(head);
  if (!sniffed) return { mimeType: file.mimeType };
  const format = NOT_READ_BY_VISION[sniffed];
  if (!format) return { mimeType: sniffed };
  const name = file.filename?.trim() || "This image";
  const misnamed =
    file.mimeType !== sniffed ? ` (its name says ${file.mimeType})` : "";
  return {
    mimeType: sniffed,
    notReadByVision: {
      format,
      message: `${name} is an ${format} image${misnamed}, a format the image model does not read: kept as this import's source, its picture is not described. Save it as PNG or JPEG to have it read.`,
    },
  };
}
