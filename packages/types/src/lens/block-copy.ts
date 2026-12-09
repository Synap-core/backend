/**
 * The words of a document's blocks that every client draws the same, as
 * catalogs (`@synap-core/types/i18n`): English is the source and the type,
 * French translates it ("vous").
 *
 *   lens.empty.*     a lens section with nothing in it: its title, and the
 *                    WHY an EXPLAIN answer owes (ui-composition §2). Before
 *                    this file the English lived in the web lens page
 *                    (`LENS_EMPTY_TITLES`, `LENS_EMPTY_WHY`, synap-app
 *                    `packages/web/src/lens-page/copy.ts`) and the phone
 *                    mirrored it (`relay.workCell.empty.*`, `.why.*`), pinned
 *                    by a tripwire that parsed web's file by path. The French
 *                    is the phone's.
 *   block.placeholder.*  the ONE placeholder of a block a client cannot draw
 *                    ({@link BLOCK_PLACEHOLDER_STATES}, `./block-placeholder`).
 *   block.door.*, block.image.*  the door of a block a client opens elsewhere
 *                    and knows why, and an image it names instead of showing
 *                    (`./block-door`).
 *
 * DRAFT French, awaiting the founder's review with the vocabulary's.
 */
import { ambientCatalogLocale } from "../i18n/ambient.js";
import { createT, type Catalog, type Locale } from "../i18n/index.js";
import type { AttentionClass } from "./sections.js";

export const en = {
  /** A lens section's title when it has nothing in it (never shown for `omit`). Needs you's is the page's "All clear". */
  "lens.empty.title.blocking": "All clear",
  "lens.empty.title.happening": "Nothing in progress",
  "lens.empty.title.produced": "Nothing produced yet",
  "lens.empty.title.proposed": "No suggestions",
  "lens.empty.title.happened": "Nothing happened yet",
  /** What fills a lens section: the WHY an EXPLAIN empty answer owes. */
  "lens.empty.why.blocking":
    "Decisions and answers that agents wait on land here.",
  "lens.empty.why.happening":
    "Sessions an agent is running here appear while they run.",
  "lens.empty.why.produced":
    "What the work here makes lands here as it is made.",
  "lens.empty.why.proposed": "The AI's suggestions and drafts land here.",
  "lens.empty.why.happened": "Every change made here is listed by day.",

  /** This client has no way to draw this kind of block (a frame the phone does not run, a widget it lacks). */
  "block.placeholder.unsupported.title": "Can’t show this block here",
  /** The reader may not read what the block shows. No retry: trying again changes nothing. */
  "block.placeholder.noAccess.title": "This block isn’t shared with you",
  /** The block's read failed: retryable, never "nothing here". */
  "block.placeholder.failed.title": "Couldn’t load this block",
  /** The door of an unsupported block: open the thing where it can be drawn. */
  "block.placeholder.open": "Open in app",
  /** The act of a failed block. */
  "block.placeholder.retry": "Try again",

  /** The door's why: a live block whose data the client cannot read yet. */
  "block.door.why.needsRead": "Its data doesn’t reach this page yet.",
  /** The door's why: a block that runs as its own page (a generated or installed cell: a frame cannot hold a frame). */
  "block.door.why.ownPage": "It runs as its own page.",
  /** The door's why: an embedded web page (the client loads nothing from the web). */
  "block.door.why.webPage": "Web pages don’t load inside a document.",
  /** The door's why: a view whose layout this client does not draw. */
  "block.door.why.layout": "This layout draws in the app.",
  /** The door's act for a web page: open it (the host asks first). */
  "block.door.openPage": "Open the page",
  /** An image from the web: why it is named, not shown. */
  "block.image.why.web": "Images from the web don’t load in this page.",
  /** The act of an image that is named, not shown. */
  "block.image.open": "Open image",
  /** A stored image whose read failed: retryable. */
  "block.image.failed": "Couldn’t load this image",
  /** A stored image the reader may not read. No retry. */
  "block.image.noAccess": "This image isn’t shared with you",
} as const;

export const fr: Catalog<typeof en> = {
  "lens.empty.title.blocking": "Rien ne vous attend",
  "lens.empty.title.happening": "Rien en cours",
  "lens.empty.title.produced": "Rien de produit pour l’instant",
  "lens.empty.title.proposed": "Aucune suggestion",
  "lens.empty.title.happened": "Rien ne s’est encore passé",
  "lens.empty.why.blocking":
    "Les décisions et les réponses qu’attendent les agents arrivent ici.",
  "lens.empty.why.happening":
    "Les sessions qu’un agent mène ici apparaissent pendant qu’elles tournent.",
  "lens.empty.why.produced":
    "Ce que le travail produit ici arrive ici, au fur et à mesure.",
  "lens.empty.why.proposed":
    "Les suggestions et les brouillons de l’IA arrivent ici.",
  "lens.empty.why.happened": "Chaque changement fait ici est listé par jour.",

  "block.placeholder.unsupported.title": "Impossible d’afficher ce bloc ici",
  "block.placeholder.noAccess.title": "Ce bloc n’est pas partagé avec vous",
  "block.placeholder.failed.title": "Impossible de charger ce bloc",
  "block.placeholder.open": "Ouvrir dans l’app",
  "block.placeholder.retry": "Réessayer",

  "block.door.why.needsRead":
    "Ses données n’arrivent pas encore jusqu’à cette page.",
  "block.door.why.ownPage": "Ce bloc s’ouvre dans sa propre page.",
  "block.door.why.webPage":
    "Les pages web ne se chargent pas dans un document.",
  "block.door.why.layout": "Cette disposition s’affiche dans l’app.",
  "block.door.openPage": "Ouvrir la page",
  "block.image.why.web":
    "Les images du web ne se chargent pas dans cette page.",
  "block.image.open": "Ouvrir l’image",
  "block.image.failed": "Impossible de charger cette image",
  "block.image.noAccess": "Cette image n’est pas partagée avec vous",
};

/** The key of each attention class's empty title: a new class without its words fails the build. */
export const LENS_EMPTY_TITLE_KEY = {
  blocking: "lens.empty.title.blocking",
  happening: "lens.empty.title.happening",
  produced: "lens.empty.title.produced",
  proposed: "lens.empty.title.proposed",
  happened: "lens.empty.title.happened",
} as const satisfies Record<AttentionClass, keyof typeof en>;

/** The key of each attention class's empty WHY. */
export const LENS_EMPTY_WHY_KEY = {
  blocking: "lens.empty.why.blocking",
  happening: "lens.empty.why.happening",
  produced: "lens.empty.why.produced",
  proposed: "lens.empty.why.proposed",
  happened: "lens.empty.why.happened",
} as const satisfies Record<AttentionClass, keyof typeof en>;

/** The block words' catalogs, for a surface that composes its own translator (`useT`). */
export const lensBlockCopy = { en, fr } as const;

/** The block words' translator, in `locale` (else the ambient catalog locale). */
export function lensBlockT(locale?: Locale) {
  return createT(locale ?? ambientCatalogLocale(), lensBlockCopy);
}

/** An empty lens section's title. */
export function lensEmptyTitle(
  section: AttentionClass,
  locale?: Locale
): string {
  return lensBlockT(locale)(LENS_EMPTY_TITLE_KEY[section]);
}

/** What fills a lens section: the WHY an EXPLAIN empty answer owes. */
export function lensEmptyWhy(section: AttentionClass, locale?: Locale): string {
  return lensBlockT(locale)(LENS_EMPTY_WHY_KEY[section]);
}
