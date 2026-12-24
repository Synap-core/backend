/**
 * @synap-core/types/presentation — how an entity PRESENTS itself.
 *
 * The ONE contract between the catalog (a kind declares its presentation on its
 * profile, stored as `profiles.uiHints.presentation`), the pod (validation,
 * backfill, the capture-copy job that fills `entities.systemData.media`) and
 * every renderer (web, relay) — so a kind is drawn the same way on every
 * surface, from what its profile declares rather than from per-surface code.
 *
 * Model (what the market converged on): ONE object, a small fixed set of
 * ALTITUDES chosen by the host; the kind's FAMILY chooses the anatomy; users
 * get per-view knobs only, never a per-object layout.
 *
 * LEAF subpath: no zod, no drizzle, no React. Relay node tests and the CLI
 * import leaf subpaths only.
 */

/** The five presentation families. The family picks the card anatomy. */
export const PRESENTATION_FAMILIES = [
  "media",
  "document",
  "link",
  "record",
  "work",
] as const;
export type PresentationFamily = (typeof PRESENTATION_FAMILIES)[number];

/**
 * The altitudes a host may ask for, smallest to largest. Canvas nodes, document
 * embeds and media tiles are NOT altitudes: they are the `card` altitude drawn
 * at the size the host gives it.
 */
export const ENTITY_ALTITUDES = [
  "chip",
  "row",
  "card",
  "peek",
  "page",
] as const;
export type EntityAltitude = (typeof ENTITY_ALTITUDES)[number];

/** Density of the `card` altitude. */
export const CARD_DENSITIES = ["compact", "medium", "full"] as const;
export type CardDensity = (typeof CARD_DENSITIES)[number];

/** Field caps per altitude (Salesforce compact-layout discipline). */
export const PRESENTATION_FIELD_CAPS = { row: 2, card: 6 } as const;

/** Where a kind's primary media lives. Exactly one key. */
export type PresentationMediaSource =
  /** a property holding a stored-file reference or an external URL */
  | { property: string }
  /** the entity's own linked document (`entities.documentId`), e.g. `file` */
  | { documentId: true }
  /** a property holding the id of another entity (a `file`) whose media is used */
  | { entityRef: string };

export type PresentationMediaKind = "image" | "video" | "auto";

/**
 * What leads a kind's PAGE (its `entity-detail` slot), when it is not its
 * fields. `attached-page`: the first HTML page attached to the record (a
 * design's pages, a report's HTML view) is its look, run full size by the
 * host's own isolated page frame, the fields under it. The pod answers that
 * page as the entity's own detail look (`readEntityLooks`, the one renderer
 * resolution's `surface` answer), so every host opens the record on it. A
 * page attached in the record's `detail` slot still wins.
 */
export const PRESENTATION_DETAIL_LEADS = ["attached-page"] as const;
export type PresentationDetailLead = (typeof PRESENTATION_DETAIL_LEADS)[number];

/** Declared on a profile (catalog YAML `presentation:`), stored as `uiHints.presentation`. */
export interface ProfilePresentation {
  family: PresentationFamily;
  media?: {
    source: PresentationMediaSource;
    /**
     * Other homes of the SAME media, tried in order when `source` yields
     * nothing (empty, or neither an id nor an http URL). For a kind whose
     * media legitimately lives in more than one place — brand-asset: an
     * upload (`asset-document-id`) or an external URL (`asset-url`). Never
     * the same source twice.
     */
    fallbacks?: PresentationMediaSource[];
    /** `auto` (default) = decide from the mime type */
    kind?: PresentationMediaKind;
  };
  /** Optional property subsets per altitude; capped by PRESENTATION_FIELD_CAPS. */
  fields?: { card?: string[]; row?: string[] };
  /** What leads the kind's page instead of its fields (`PRESENTATION_DETAIL_LEADS`). */
  detail?: PresentationDetailLead;
}

/**
 * One media item the pod copied into itself. External images are copied, never
 * hot-linked: an <img> on a third-party URL leaks the viewer's IP and referrer
 * and dies with the source. Written by the pod's copy job to
 * `entities.systemData.media`; never user-editable.
 */
export interface EntityMediaCopy {
  documentId: string;
  mime: string;
  bytes: number;
  /** the external URL it was copied from */
  sourceUrl: string;
  width?: number;
  height?: number;
  copiedAt: string;
}

/**
 * The raster types that may ever be drawn in an `<img>` — the ONE list. The
 * display door (`SpatialMediaPreview` in `@synap-core/web/spatial-ui`, which
 * re-exports it), relay's renderers and the pod's media copy all refuse the
 * same types from here.
 *
 * Why an ALLOWLIST, not sanitisation: the pod signs a stored blob with no
 * `ResponseContentType` override, so the browser gets whatever `Content-Type`
 * was recorded at upload, from the storage origin. An `image/svg+xml` blob is
 * a script-capable document there, and an `<img>`/`<iframe>`/`<object>`
 * pointed at it is an XSS primitive. Do NOT add `image/svg+xml` to either list,
 * and never move a type between them.
 */
export const INLINE_IMAGE_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
] as const;

/**
 * Video containers played inline in a `<video>`. A
 * SEPARATE list from {@link INLINE_IMAGE_MIME_TYPES} on purpose: that list gates
 * `<img>`, and a video mime must never reach an `<img>` (or vice versa). A
 * `<video>` only ever DECODES its bytes as frames — it never renders its source
 * as a document — so it cannot reopen the SVG hole.
 */
export const INLINE_VIDEO_MIME_TYPES = ["video/mp4", "video/webm"] as const;

/**
 * Audio containers played inline in an `<audio>`. A THIRD list, for the same
 * reason as {@link INLINE_VIDEO_MIME_TYPES}: an `<audio>` only ever DECODES its
 * bytes as sound — it never renders its source as a document — so it cannot
 * reopen the SVG hole, and an audio mime must never reach an `<img>` or a
 * `<video>`. mp3 is `audio/mpeg`; m4a is `audio/mp4`. Pod admin plays these
 * (founder, 2026-11-11); the app's `SpatialMediaPreview` still draws audio as a
 * file chip until it adopts this list. Never move a type between the lists.
 */
export const INLINE_AUDIO_MIME_TYPES = [
  "audio/mpeg",
  "audio/mp4",
  "audio/aac",
  "audio/ogg",
  "audio/wav",
  "audio/x-wav",
  "audio/webm",
  "audio/flac",
] as const;

/**
 * What a renderer gets back for "this entity's media". A REFERENCE, never a
 * URL: signing is async and lives in the display door (`useStoredFileUrl` →
 * `SpatialMediaPreview`), which also decides renderability (mime allowlist).
 */
export type MediaRef =
  | {
      via: "stored";
      documentId?: string;
      entityId?: string;
      mime?: string;
      width?: number;
      height?: number;
    }
  /** an external URL not copied (yet): render as a link chip, never an <img> */
  | { via: "external"; url: string; kind: PresentationMediaKind }
  | { via: "none" };

export type PresentationIssue = { path: string; message: string };

/**
 * Pure parser for an untrusted `presentation` value (catalog validator, pod
 * apply, frontend normaliser — one rule set). Returns the normalised value, or
 * the issues. Unknown keys are dropped.
 */
export function parseProfilePresentation(
  value: unknown
):
  | { ok: true; value: ProfilePresentation }
  | { ok: false; issues: PresentationIssue[] } {
  const issues: PresentationIssue[] = [];
  if (!isRecord(value)) {
    return {
      ok: false,
      issues: [{ path: "presentation", message: "must be an object" }],
    };
  }
  const family = value.family;
  if (
    typeof family !== "string" ||
    !(PRESENTATION_FAMILIES as readonly string[]).includes(family)
  ) {
    issues.push({
      path: "presentation.family",
      message: `must be one of ${PRESENTATION_FAMILIES.join(", ")}`,
    });
  }
  const out: ProfilePresentation = { family: family as PresentationFamily };

  if (value.media !== undefined) {
    const media = value.media;
    if (!isRecord(media) || !isRecord(media.source)) {
      issues.push({
        path: "presentation.media.source",
        message: "must be an object",
      });
    } else {
      const source = parseMediaSource(
        media.source,
        "presentation.media.source",
        issues
      );
      let fallbacks: PresentationMediaSource[] | undefined;
      if (media.fallbacks !== undefined) {
        if (!Array.isArray(media.fallbacks) || media.fallbacks.length === 0) {
          issues.push({
            path: "presentation.media.fallbacks",
            message: "must be a non-empty list of sources",
          });
        } else if (media.fallbacks.length > MAX_MEDIA_FALLBACKS) {
          issues.push({
            path: "presentation.media.fallbacks",
            message: `at most ${MAX_MEDIA_FALLBACKS} fallbacks`,
          });
        } else {
          fallbacks = [];
          const seen = new Set(source ? [mediaSourceKey(source)] : []);
          media.fallbacks.forEach((f, i) => {
            const path = `presentation.media.fallbacks.${i}`;
            const parsed = isRecord(f)
              ? parseMediaSource(f, path, issues)
              : undefined;
            if (!isRecord(f))
              issues.push({ path, message: "must be an object" });
            if (!parsed) return;
            if (seen.has(mediaSourceKey(parsed))) {
              issues.push({
                path,
                message: "repeats a source already declared",
              });
              return;
            }
            seen.add(mediaSourceKey(parsed));
            fallbacks!.push(parsed);
          });
        }
      }
      const kind = media.kind ?? "auto";
      if (kind !== "image" && kind !== "video" && kind !== "auto") {
        issues.push({
          path: "presentation.media.kind",
          message: "must be image, video or auto",
        });
      }
      if (source)
        out.media = {
          source,
          ...(fallbacks?.length ? { fallbacks } : {}),
          kind: kind as PresentationMediaKind,
        };
    }
  }

  if (value.fields !== undefined) {
    const fields = value.fields;
    if (!isRecord(fields)) {
      issues.push({
        path: "presentation.fields",
        message: "must be an object",
      });
    } else {
      const outFields: { card?: string[]; row?: string[] } = {};
      for (const alt of ["card", "row"] as const) {
        const list = fields[alt];
        if (list === undefined) continue;
        if (!Array.isArray(list) || !list.every(nonEmpty)) {
          issues.push({
            path: `presentation.fields.${alt}`,
            message: "must be a list of property slugs",
          });
          continue;
        }
        if (list.length > PRESENTATION_FIELD_CAPS[alt]) {
          issues.push({
            path: `presentation.fields.${alt}`,
            message: `at most ${PRESENTATION_FIELD_CAPS[alt]} fields`,
          });
          continue;
        }
        outFields[alt] = list as string[];
      }
      if (outFields.card || outFields.row) out.fields = outFields;
    }
  }

  if (value.detail !== undefined) {
    if (
      typeof value.detail === "string" &&
      (PRESENTATION_DETAIL_LEADS as readonly string[]).includes(value.detail)
    ) {
      out.detail = value.detail as PresentationDetailLead;
    } else {
      issues.push({
        path: "presentation.detail",
        message: `must be one of ${PRESENTATION_DETAIL_LEADS.join(", ")}`,
      });
    }
  }

  return issues.length ? { ok: false, issues } : { ok: true, value: out };
}

/**
 * A profile's presentation read off its `uiHints` (`uiHints.presentation`),
 * or `null` when it declares none or an invalid one. The ONE reader: the pod
 * (media copy, capture), web and relay all take a profile row's uiHints
 * through here, so "what does this kind declare" has one answer.
 */
export function presentationFromUiHints(
  uiHints: unknown
): ProfilePresentation | null {
  if (!isRecord(uiHints) || uiHints.presentation === undefined) return null;
  const parsed = parseProfilePresentation(uiHints.presentation);
  return parsed.ok ? parsed.value : null;
}

/** Most fallbacks a declaration may carry — a media's homes, not a search list. */
export const MAX_MEDIA_FALLBACKS = 3;

/**
 * Every media source a presentation declares, in resolution order: `source`,
 * then its `fallbacks`. The ONE answer to "which properties hold this kind's
 * media" (the resolver, the card model's fact exclusion, the catalog
 * validator all read it).
 */
export function declaredMediaSources(
  presentation: ProfilePresentation | null | undefined
): PresentationMediaSource[] {
  const media = presentation?.media;
  return media ? [media.source, ...(media.fallbacks ?? [])] : [];
}

function parseMediaSource(
  src: Record<string, unknown>,
  path: string,
  issues: PresentationIssue[]
): PresentationMediaSource | undefined {
  const keys = ["property", "documentId", "entityRef"].filter(
    (k) => src[k] !== undefined
  );
  if (keys.length !== 1) {
    issues.push({
      path,
      message: "must have exactly one of property, documentId, entityRef",
    });
    return undefined;
  }
  if (keys[0] === "property" && nonEmpty(src.property))
    return { property: src.property };
  if (keys[0] === "documentId" && src.documentId === true)
    return { documentId: true };
  if (keys[0] === "entityRef" && nonEmpty(src.entityRef))
    return { entityRef: src.entityRef };
  issues.push({
    path: `${path}.${keys[0]}`,
    message:
      keys[0] === "documentId"
        ? "must be true"
        : "must be a non-empty property slug",
  });
  return undefined;
}

function mediaSourceKey(source: PresentationMediaSource): string {
  if ("property" in source) return `property:${source.property}`;
  if ("entityRef" in source) return `entityRef:${source.entityRef}`;
  return "documentId";
}

/** Read `systemData.media` defensively (written by the pod, but stored as jsonb). */
export function readEntityMediaCopies(systemData: unknown): EntityMediaCopy[] {
  if (!isRecord(systemData) || !Array.isArray(systemData.media)) return [];
  return systemData.media.filter(
    (m): m is EntityMediaCopy =>
      isRecord(m) &&
      nonEmpty(m.documentId) &&
      nonEmpty(m.mime) &&
      nonEmpty(m.sourceUrl)
  );
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function nonEmpty(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0;
}

export {
  resolveEntityMedia,
  resolvePresentationFamily,
  type MediaEntityInput,
  type ResolvedEntityMedia,
} from "./resolve-media.js";
