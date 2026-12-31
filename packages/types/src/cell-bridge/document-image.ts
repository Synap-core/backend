/**
 * One image of a markdown document (`documents.image`, frame contract 74). A
 * renderer frame has no network (`img-src data: blob:`), so an image in a
 * document is read here as its bytes and drawn from a `blob:` address; pod
 * admin's own reader asks the same read. The document keeps the address its
 * author wrote: nothing signed, nothing long-lived is ever written into it.
 *
 *   an image the pod stores   answered on the VIEWER's own rights, whichever
 *                             pod address names it (a file door, an open link,
 *                             a signed link that expired: the signature is
 *                             never used);
 *   an image of another site  answered `external`, never loaded, until the
 *                             person asks (`load`): the pod then fetches it,
 *                             so the site never sees the reader's browser.
 *
 * Every refusal is an answer with its reason, so a failed image says why.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
  type Locale,
} from "../i18n/index.js";
import { FILE_IMAGE_FRAME_MIME_TYPES } from "./room-doors.js";

/** Why an image is not shown. A machine word; {@link documentImageT} says it. */
export const DOCUMENT_IMAGE_FAILURES = [
  /** Not stored here any more, or not the viewer's to see (one word for both). */
  "not-readable",
  /** The bytes are not a PNG, JPEG, GIF or WebP. */
  "not-an-image",
  /** Over what a frame is handed (`FILE_IMAGE_FRAME_MAX_BYTES`). */
  "too-large",
  /** A path to a file beside the original text, which was never stored. */
  "relative",
  /** Not an address an image can be read from. */
  "unsupported",
  /** Another site's image the STORED document does not hold (yet). */
  "not-saved",
  /** The pod refuses that address (private, or not https). */
  "blocked",
  /** The site no longer serves it. */
  "gone",
  /** The site did not answer. */
  "unreachable",
] as const;
export type DocumentImageFailure = (typeof DOCUMENT_IMAGE_FAILURES)[number];

/** `documents.image`' answer. */
export type DocumentImageAnswer =
  | { status: "ready"; mimeType: string; size: number; base64: string }
  /** Another site's image, not loaded. `site`: its host. */
  | { status: "external"; site: string }
  | { status: "failed"; reason: DocumentImageFailure };

/** A failure that asking again may fix. */
export function isDocumentImageRetryable(
  reason: DocumentImageFailure
): boolean {
  return reason === "not-saved" || reason === "unreachable";
}

const INLINE_IMAGE = new RegExp(
  `^data:(?:${FILE_IMAGE_FRAME_MIME_TYPES.join("|")});base64,[A-Za-z0-9+/\\s]+={0,2}$`,
  "i"
);

/** True for a picture carried in the text itself: it loads nothing from anywhere. */
export function isInlineDocumentImage(src: string): boolean {
  return INLINE_IMAGE.test(src);
}

const en = {
  loading: "Loading image {name}",
  external: "Image from {site}",
  load: "Load image",
  retry: "Try again",
  unnamed: "Image",
  readFailed: "The image couldn’t be loaded.",
  "not-readable":
    "This image is no longer stored here, or isn’t visible to you.",
  "not-an-image": "This file is not a PNG, JPEG, GIF or WebP image.",
  "too-large": "This image is too large to show here.",
  relative:
    "This image points to a file next to the original text. The file was not stored with it.",
  unsupported: "This address can’t be shown as an image.",
  "not-saved":
    "This image can be loaded once the document is saved with it. Try again in a moment.",
  blocked:
    "The pod does not load images from this address. Only public https addresses work.",
  gone: "The site no longer serves this image.",
  unreachable: "The site did not answer.",
} as const;

/** DRAFT French, awaiting the founder's review. */
const fr: Catalog<typeof en> = {
  loading: "Chargement de l’image {name}",
  external: "Image de {site}",
  load: "Charger l’image",
  retry: "Réessayer",
  unnamed: "Image",
  readFailed: "L’image n’a pas pu être chargée.",
  "not-readable":
    "Cette image n’est plus stockée ici, ou ne vous est pas visible.",
  "not-an-image": "Ce fichier n’est pas une image PNG, JPEG, GIF ou WebP.",
  "too-large": "Cette image est trop lourde pour être affichée ici.",
  relative:
    "Cette image désigne un fichier voisin du texte d’origine, qui n’a pas été stocké avec lui.",
  unsupported: "Cette adresse ne peut pas être affichée comme image.",
  "not-saved":
    "Cette image pourra être chargée une fois le document enregistré avec elle. Réessayez dans un instant.",
  blocked:
    "Le pod ne charge pas d’image depuis cette adresse. Seules les adresses https publiques marchent.",
  gone: "Le site ne sert plus cette image.",
  unreachable: "Le site n’a pas répondu.",
};

/** The words of a document's image, the same in every surface that draws one. */
export function documentImageT(locale: Locale = ambientCatalogLocale()) {
  return createT(locale, { en, fr });
}
