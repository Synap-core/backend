/**
 * A document's Look picker, PURE (Look picker slice 2, design f9e96135):
 * which looks exist for this document, which one it has now, and the ONE
 * write a choice makes. Nothing here re-derives a rule:
 *
 *   the looks       `candidateCellKeys` (the header switch's source: the
 *                   pod's installed frame cells made for documents, the
 *                   pack's editor, and whatever the resolution picked),
 *                   with "Read" first: the pack's editor (`bundleFallback`),
 *                   else the page's own reader when no editor is installed
 *   the current     the ONE resolution (`resolveForPodAdmin`): its cell when
 *                   it came from the document's own look
 *                   (`via: "attached-surface"`), else Read
 *   the write       a cell: `surfaces.create` on the `document` anchor, body
 *                   `cell`, slot `detail` (a second look replaces the first:
 *                   `isOneLookSlot`, which also deletes the replaced cell
 *                   instance); Read while a look is saved: `surfaces.detach`
 *                   of that look (the document goes back to the default; the
 *                   detached instance stays: no door clears a document's
 *                   slot AND deletes its instance yet); Read while nothing
 *                   is saved: nothing
 *
 * "Suggested" comes only from a look a template declares; no such field
 * exists yet, so this model suggests nothing (design decision 3).
 */
import {
  readAttachedLooks,
  type AttachedSurfaceRef,
  type RendererResolution,
  type RendererSubject,
} from "@synap-core/types/renderer-resolution";
import {
  bundleFallback,
  readRenderersStatus,
  resolveForPodAdmin,
  type ReadLike,
  type RenderersStatus,
} from "../object/content/use-object-renderer";
import {
  appliedPick,
  candidateCellKeys,
  cellName,
  defaultPickOf,
  type RendererPick,
} from "../object/content/renderer-switch-model";

/** The row of the Read look (the default: the editor, or the reader). */
export const READ_KEY = "read";
/** A cell's row key. */
export const lookKey = (cellKey: string): string => `look:${cellKey}`;

/** The document subject the picker reads (a text document). */
export type DocumentSubject = Extract<RendererSubject, { kind: "document" }>;

export interface LookChoice {
  key: string;
  /** The cell that draws it; null = Read with no editor (the page's reader). */
  cellKey: string | null;
  /** The cell's name; null = Read (its words come from the copy). */
  name: string | null;
}

export type LookPickerRead =
  | { state: "loading" }
  | { state: "failed" }
  | {
      state: "ready";
      status: RenderersStatus;
      /** The one resolution's answer (what draws with no device pick). */
      resolution: RendererResolution;
      /** Read first, then the other looks by name. */
      looks: LookChoice[];
      /** The look the document has now, for everyone (never the device pick). */
      currentKey: string;
      /** The look saved on the document (to take off for Read), when it is a cell. */
      saved: AttachedSurfaceRef | null;
    };

/**
 * The reads → the picker's list. Loading while either read loads; FAILED when
 * either fails (never an empty list: Read always exists, so an empty list
 * could only be a lie); else the looks and the current one.
 */
export function lookPickerRead(input: {
  subject: DocumentSubject;
  status: ReadLike;
  effective: ReadLike;
  names: ReadonlyMap<string, string>;
}): LookPickerRead {
  const { subject, names } = input;
  if (input.status.error || input.effective.error) return { state: "failed" };
  if (input.status.isLoading || input.effective.isLoading)
    return { state: "loading" };
  const status = readRenderersStatus(input.status.data);
  if (!status) return { state: "failed" };
  const fallback = bundleFallback(status, subject);
  const resolution = resolveForPodAdmin({
    subject,
    effective: { state: "ok", result: input.effective.data },
    installed: status.installed,
    localFallback: fallback,
  });
  const readCell = readCellKeyOf(status, subject);
  const others = candidateCellKeys(status, subject, resolution)
    .filter((key) => key !== readCell)
    .map((cellKey) => ({
      key: lookKey(cellKey),
      cellKey,
      name: cellName(cellKey, names),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const currentKey =
    resolution.kind === "cell" &&
    resolution.via === "attached-surface" &&
    typeof resolution.ref.cellKey === "string" &&
    resolution.ref.cellKey !== readCell
      ? lookKey(resolution.ref.cellKey)
      : READ_KEY;
  const look = readAttachedLooks(input.effective.data)?.["entity-detail"];
  const saved =
    look && look.body === "cell" && look.surface ? look.surface : null;
  return {
    state: "ready",
    status,
    resolution,
    looks: [{ key: READ_KEY, cellKey: readCell, name: null }, ...others],
    currentKey,
    saved,
  };
}

/** The one write a choice makes, or null when there is nothing to write. */
export type LookWrite =
  | {
      door: "create";
      input: {
        anchor: { kind: "document"; id: string };
        body: "cell";
        title: string;
        slot: "detail";
        spec: { cellKey: string; workspaceId?: string };
      };
    }
  | {
      door: "detach";
      input: {
        anchor: { kind: "document"; id: string };
        surface: AttachedSurfaceRef;
      };
    };

export function lookWrite(input: {
  documentId: string;
  choice: LookChoice;
  /** The look saved on the document now (`LookPickerRead.saved`). */
  saved: AttachedSurfaceRef | null;
  /** The document's space: the cell instance is made there. */
  workspaceId: string | null;
}): LookWrite | null {
  const anchor = { kind: "document" as const, id: input.documentId };
  const { choice } = input;
  if (choice.key === READ_KEY) {
    return input.saved
      ? { door: "detach", input: { anchor, surface: input.saved } }
      : null;
  }
  if (!choice.cellKey) return null;
  return {
    door: "create",
    input: {
      anchor,
      body: "cell",
      // `surfaces.create` takes a title of 1 to 200 characters.
      title: (choice.name?.trim() || choice.cellKey).slice(0, 200),
      slot: "detail",
      spec: {
        cellKey: choice.cellKey,
        ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      },
    },
  };
}

/**
 * Whether choosing `key` would change nothing: it is the current look, and
 * not Read while a look is still saved (a saved look whose cell was
 * uninstalled draws as Read, yet stays on the document until it is taken
 * off: Read stays pressable then).
 */
export function isCurrentChoice(
  read: Extract<LookPickerRead, { state: "ready" }>,
  key: string
): boolean {
  if (key !== read.currentKey) return false;
  return !(key === READ_KEY && read.saved !== null);
}

/**
 * The cell that IS Read here: the pack's editor (`bundleFallback`), or null
 * when none is installed (Read is then the page's own reader). The header's
 * switch names this cell "Read" too, so one look has one name.
 */
export function readCellKeyOf(
  status: RenderersStatus,
  subject: DocumentSubject
): string | null {
  const fallback = bundleFallback(status, subject);
  return fallback && typeof fallback.cellKey === "string"
    ? fallback.cellKey
    : null;
}

/**
 * The person's pick on THIS device, when it overrides the saved look (device
 * pick > saved look > editor: `renderer-pick.ts`, `appliedPick`): the picker
 * says so plainly and offers to clear it. Null when there is none, or when
 * it names what is saved anyway.
 */
export function deviceOverride(
  read: Extract<LookPickerRead, { state: "ready" }>,
  subject: DocumentSubject,
  pick: RendererPick | null | undefined
): RendererPick | null {
  return appliedPick(
    pick,
    candidateCellKeys(read.status, subject, read.resolution),
    defaultPickOf(read.resolution, read.status)
  );
}
