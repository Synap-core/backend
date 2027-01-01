/**
 * The LOCAL PACK in pod admin, pure (decision d983fb6d, plan a12d63d3 §5,
 * phase P3): a renderer pack served by the renderer dev server on the
 * person's own computer (`@synap-core/types/renderables` `local-pack.ts`),
 * drawn in THIS browser only, layered over the pod's own choices. Nothing of
 * it is written to the pod: the address and the choice live in this
 * browser's `localStorage`, "writes on" and the read draft id in this tab's
 * `sessionStorage` (`local-pack-store.ts`).
 *
 *   settings       address (loopback http only, `localPackAddress`) + what it
 *                  is used for (everything, or chosen content types)
 *   connection     the state machine the banner draws, ONE state at a time:
 *                  connecting · drawing · rebuilding · build failed · not
 *                  answering · refused (its checks failed: nothing drawn)
 *   overlay        which cell draws a subject once the pod's resolution
 *                  answered: the local pack's for a chosen, DECLARED type,
 *                  in place of the pod's pack, below the object's own look
 *
 * Pod admins only; the provider (`local-pack-provider.tsx`) holds the reads.
 */

import {
  RENDERER_VIEW_CONTENT_TYPE_PREFIX,
  localPackAddress,
  localPackCellFor,
  localPackCellKey,
  packContentTypes,
  readLocalPackCellKey,
  subjectContentType,
  type LocalPackManifest,
  type LocalPackStatus,
  type LocalPackUse,
} from "@synap-core/types/renderables";
import type {
  RendererResolution,
  RendererSubject,
} from "@synap-core/types/renderer-resolution";

// ── Settings (this browser) ────────────────────────────────────────────────

export interface LocalPackSettings {
  /** The dev server's origin (`http://localhost:4777`). */
  url: string;
  use: LocalPackUse;
}

/** The stored settings, or null when absent or not usable (a non-loopback address is dropped). */
export function readLocalPackSettings(raw: unknown): LocalPackSettings | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { url?: unknown; use?: unknown };
  if (typeof r.url !== "string") return null;
  const address = localPackAddress(r.url);
  if (!address.ok) return null;
  const use = r.use as { mode?: unknown; types?: unknown } | undefined;
  if (use?.mode === "types" && Array.isArray(use.types)) {
    return {
      url: address.origin,
      use: {
        mode: "types",
        types: use.types.filter((t): t is string => typeof t === "string"),
      },
    };
  }
  return { url: address.origin, use: { mode: "everything" } };
}

/** The tab's own part (`sessionStorage`): writes turned on, and the read draft id. */
export interface LocalPackTab {
  writes: boolean;
  /** The frame read door's draft surface for this tab's local cells (a uuid). */
  draftId: string;
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function readLocalPackTab(raw: unknown): LocalPackTab | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { writes?: unknown; draftId?: unknown };
  if (typeof r.draftId !== "string" || !UUID.test(r.draftId)) return null;
  return { writes: r.writes === true, draftId: r.draftId };
}

// ── The connection (what the banner draws) ─────────────────────────────────

/** A good read of the pack: what draws. */
export interface LocalPackRead {
  status: LocalPackStatus & {
    bundle: NonNullable<LocalPackStatus["bundle"]>;
  };
  manifest: LocalPackManifest;
  /**
   * What the pack needs that this pod does not answer, as sentences
   * (`unmetRendererBundleRequirements` over its `requires`): bridge ops, a
   * newer frame contract. It still draws; a cell calling such an op fails
   * visibly in its frame.
   */
  unmet: string[];
  /** When the dev server finished the build it serves. */
  builtAt: string | null;
}

export type LocalPackConnection =
  | { state: "off" }
  | { state: "connecting" }
  | { state: "drawing"; read: LocalPackRead }
  | { state: "rebuilding"; read: LocalPackRead }
  | { state: "build-failed"; read: LocalPackRead | null; error: string }
  | { state: "not-answering"; read: LocalPackRead | null }
  | { state: "refused"; problems: string[] };

export type LocalPackEvent =
  | { type: "connect" }
  | { type: "stop" }
  /** Status + manifest read and checked. `problems` non-empty: refused. */
  | { type: "read"; read: LocalPackRead; problems: string[] }
  /** The status or manifest could not be read (no answer, an error). */
  | { type: "unreachable" }
  | { type: "build-started" }
  /** The server served a new good build: the provider reads it (`read`). */
  | { type: "build-ok" }
  | { type: "build-failed"; error: string };

/** The read a state draws from, if any (the last good drawing is kept). */
export function drawnRead(c: LocalPackConnection): LocalPackRead | null {
  switch (c.state) {
    case "drawing":
    case "rebuilding":
      return c.read;
    case "build-failed":
    case "not-answering":
      return c.read;
    default:
      return null;
  }
}

/**
 * The state machine. A failed build or a lost server keeps the last good
 * drawing (`read`); a pack whose checks fail draws nothing; Stop is `off`
 * from any state.
 */
export function localPackReducer(
  c: LocalPackConnection,
  e: LocalPackEvent
): LocalPackConnection {
  if (e.type === "stop") return { state: "off" };
  if (e.type === "connect") return { state: "connecting" };
  if (c.state === "off") return c;
  const last = drawnRead(c);
  switch (e.type) {
    case "read":
      return e.problems.length > 0
        ? { state: "refused", problems: e.problems }
        : { state: "drawing", read: e.read };
    case "unreachable":
      return { state: "not-answering", read: last };
    case "build-started":
      return last ? { state: "rebuilding", read: last } : c;
    case "build-ok":
      // The new build is read next; until then the last one draws.
      return last ? { state: "rebuilding", read: last } : c;
    case "build-failed":
      return { state: "build-failed", read: last, error: e.error };
  }
}

// ── The overlay: who draws a subject ───────────────────────────────────────

/** What the overlay reads of a drawing local pack. */
export interface LocalPackOverlay {
  slug: string;
  defaults: LocalPackStatus["defaults"];
  /** The pack's cells, keyed as the pod keys them (`cell:<slug>:<key>`). */
  installed: LocalPackStatus["installed"];
  use: LocalPackUse;
}

/** The overlay of a drawing pack under `settings`, or null when nothing draws locally. */
export function overlayOf(
  connection: LocalPackConnection,
  settings: LocalPackSettings | null
): LocalPackOverlay | null {
  const read = drawnRead(connection);
  if (!read || !settings) return null;
  return {
    slug: read.status.bundle.slug,
    defaults: read.status.defaults,
    installed: read.status.installed,
    use: settings.use,
  };
}

/** The document types a pack's document cell edits (`EDITABLE_DOCUMENT_TYPES`). */
const EDITABLE_DOCUMENT_TYPES: ReadonlySet<string> = new Set([
  "markdown",
  "text",
]);

/**
 * Which answer draws `subject` once the pod's resolution answered, and
 * whether the local pack drew it:
 *
 *   - not chosen for its content type, or the pack does not declare it
 *     (`localPackCellFor`), or a document the pack's editor does not edit:
 *     the pod's answer stands;
 *   - the object opens on a surface attached to it, or a look of its own
 *     that is no pack's cell (a kind's HTML card, a person's cell): it stands
 *     (the object's own choice beats any pack, rule `renderer-work`);
 *   - else (nothing drew it, the pod's pack drew it, or a cell of a pack
 *     with the local pack's slug): the local pack's cell, keyed
 *     `local:<slug>:<key>`, keeping the answer's props.
 *
 * `podBundleSlug` is the pod's default pack (`renderers.status.bundle.slug`);
 * `podPackSlugs` every pack installed on the pod (decision d69849d3): a cell
 * of any of them is a pack's cell the local pack may replace.
 */
export function overlayLocalPack(input: {
  resolution: RendererResolution;
  subject: RendererSubject;
  podBundleSlug: string | null;
  podPackSlugs?: readonly string[];
  overlay: LocalPackOverlay | null;
}): { resolution: RendererResolution; local: boolean } {
  const { resolution, subject, overlay } = input;
  const keep = { resolution, local: false };
  if (!overlay) return keep;
  if (
    subject.kind === "document" &&
    !subject.edits &&
    !EDITABLE_DOCUMENT_TYPES.has(subject.documentType)
  ) {
    return keep;
  }
  const name = localPackCellFor(
    overlay.use,
    overlay.defaults,
    subjectContentType(subject)
  );
  if (!name) return keep;
  if (!overlay.installed.some((c) => c.key === `cell:${overlay.slug}:${name}`))
    return keep;
  if (resolution.kind === "surface") return keep;
  if (resolution.kind === "cell") {
    const key = resolution.ref.cellKey ?? "";
    const packCell =
      (input.podBundleSlug !== null &&
        key.startsWith(`cell:${input.podBundleSlug}:`)) ||
      (input.podPackSlugs ?? []).some((slug) =>
        key.startsWith(`cell:${slug}:`)
      ) ||
      key.startsWith(`cell:${overlay.slug}:`) ||
      readLocalPackCellKey(key) !== null;
    if (!packCell) return keep;
  }
  const props = resolution.kind === "cell" ? (resolution.ref.props ?? {}) : {};
  return {
    resolution: {
      kind: "cell",
      ref: {
        kind: "cell",
        cellKey: localPackCellKey(overlay.slug, name),
        props,
      },
      via: "host-fallback",
      readFailed: resolution.readFailed,
    },
    local: true,
  };
}

/**
 * The cell a frame's live room is asked for (`roomTargetFor` `forCell`):
 * the key the cell was drawn under. A local pack's cell asks under its OWN
 * key (`local:<slug>:<key>`), never the installed cell of the same name
 * (founder, 10 Dec 2026): the pod opens that room for a pod admin's session
 * only (`realtime.roomTicket`, `ROOM_TICKET_LOCAL_CELL_NOT_ADMIN`), and its
 * ticket row names the local cell.
 */
export function roomCellKey(cellKey: string): string {
  return cellKey;
}

// ── Card and banner ────────────────────────────────────────────────────────

/** The content types a pack lets a person choose (what its defaults declare). */
export function choosableTypes(read: LocalPackRead | null): string[] {
  return read ? packContentTypes(read.status.defaults) : [];
}

/**
 * The groups the content types are chosen in, in order: the same groups as
 * Building blocks › Renderers' planned "Who draws what" (plan a12d63d3 §5).
 */
export const CONTENT_TYPE_GROUPS = [
  "documents",
  "views",
  "records",
  "engine",
  "console",
] as const;
export type ContentTypeGroup = (typeof CONTENT_TYPE_GROUPS)[number];

/** Which group a content type is chosen in. */
export function contentTypeGroup(type: string): ContentTypeGroup {
  if (type.startsWith(RENDERER_VIEW_CONTENT_TYPE_PREFIX)) return "views";
  if (type === "document" || type === "slides" || type === "page")
    return "documents";
  if (type === "entity-card" || type === "entity-detail") return "records";
  // A slot of the host itself (`HOST_SLOT_DEFAULT_SLOTS`: the command bar).
  if (type === "command-bar") return "console";
  return "engine";
}

/** A pack's types by group, in group order; a group with no type is left out. */
export function groupContentTypes(
  types: readonly string[]
): Array<{ group: ContentTypeGroup; types: string[] }> {
  return CONTENT_TYPE_GROUPS.map((group) => ({
    group,
    types: types.filter((t) => contentTypeGroup(t) === group),
  })).filter((g) => g.types.length > 0);
}

/**
 * A group's "all" toggle: `chosen` with every type of the group added
 * (`on`) or removed; the other groups' choices are kept, in pack order.
 */
export function toggleGroup(
  chosen: readonly string[],
  groupTypes: readonly string[],
  on: boolean,
  allTypes: readonly string[]
): string[] {
  const next = new Set(chosen);
  for (const t of groupTypes) {
    if (on) next.add(t);
    else next.delete(t);
  }
  return allTypes.filter((t) => next.has(t));
}

/** Whether a drawing pack has a cell that writes (a live room). */
export function packWrites(read: LocalPackRead | null): boolean {
  return Boolean(
    read?.status.installed.some((c) => c.contentKind === "document")
  );
}

export type LocalPackBannerState =
  | "connecting"
  | "drawing"
  | "rebuilding"
  | "build-failed"
  | "not-answering"
  | "refused"
  | "needs-ops"
  | "writes-off";

/**
 * The banner's ONE state, or null when nothing shows (no pack connected).
 * A drawing pack shows its most pressing fact: the bridge ops the pod lacks,
 * then writes off (only when it draws documents), else drawing.
 */
export function bannerState(
  connection: LocalPackConnection,
  tab: LocalPackTab | null,
  settings: LocalPackSettings | null
): LocalPackBannerState | null {
  switch (connection.state) {
    case "off":
      return null;
    case "connecting":
    case "rebuilding":
    case "build-failed":
    case "not-answering":
    case "refused":
      return connection.state;
    case "drawing": {
      if (connection.read.unmet.length > 0) return "needs-ops";
      const writesDocuments =
        packWrites(connection.read) &&
        (settings?.use.mode === "everything" ||
          settings?.use.types.includes("document"));
      if (writesDocuments && !tab?.writes) return "writes-off";
      return "drawing";
    }
  }
}
