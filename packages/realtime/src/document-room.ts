/**
 * Document (text) rooms: the Yjs state is a CACHE of the markdown, never history.
 *
 * The markdown in `documents.storage_key` is canonical. The realtime room holds
 * a Yjs copy of it for co-editing, persisted to `documents.working_state`. That
 * cache is trusted only while it is KNOWN to equal the current content:
 * `documents.working_state_revision === documents.content_revision`. Any writer
 * other than the room itself (an approved edit, a restore, a non-collaborative
 * save) moves `content_revision` through `claimDocumentRevision`, and the stale
 * cache is then ignored. The room starts empty and the markdown is seeded into
 * it ONCE (the Hocuspocus rule).
 *
 * The server cannot build the editor's Yjs tree from markdown: that needs the
 * editor schema, which lives in the client. So the SEED is done by one client,
 * and this module only tells the room what it needs. The shared contract is the
 * `synap-room` Y.Map below. The client mirror is
 * `synap-app/packages/web/src/document/roomMeta.ts`, and the two key sets
 * must stay identical.
 *
 *   revision      the content_revision the room's content corresponds to. The
 *                 server sets it when it loads a trusted cache; the client sets
 *                 it after it seeds, writes back, or reloads a replaced document.
 *   seedRevision  set by the server when the room starts empty and needs the
 *                 markdown of that revision seeded.
 *   seedClaim     the client id that won the right to seed (last-writer-wins on
 *                 a Y.Map key converges, so exactly one client seeds).
 *   loadError     the server could not load the room. Clients must surface it
 *                 and must neither seed nor write back: an empty room here is a
 *                 FAILED read, not an empty document.
 *   schemaVersion the highest editor SCHEMA version that has joined the room
 *                 (the client's `EDITOR_SCHEMA_VERSION`, stamped by the client).
 *                 A socket whose declared `editorSchema` is lower is served
 *                 READ-ONLY (`roomSchemaOutdates`): y-tiptap deletes, from the
 *                 shared document, every element whose node type the client's
 *                 schema lacks (columns.md R1), and that delete must never land.
 */

import * as Y from "yjs";
import { ROOM_META_KEYS, ROOM_META_MAP } from "@synap/events/realtime-schemas";

// One home for the map and key names (the api's board read door reads them too).
export { ROOM_META_KEYS, ROOM_META_MAP };

export interface DocumentRoomRow {
  contentRevision: number;
  workingState: string | null;
  workingStateRevision: number | null;
}

export type DocumentRoomPlan =
  | { kind: "cache"; revision: number; state: Uint8Array }
  | { kind: "seed"; revision: number };

/** Load the cache only when it is known to equal the current content. */
export function planDocumentRoomLoad(doc: DocumentRoomRow): DocumentRoomPlan {
  if (
    doc.workingState &&
    doc.workingStateRevision !== null &&
    doc.workingStateRevision === doc.contentRevision
  ) {
    return {
      kind: "cache",
      revision: doc.contentRevision,
      state: new Uint8Array(Buffer.from(doc.workingState, "base64")),
    };
  }
  return { kind: "seed", revision: doc.contentRevision };
}

export function roomMeta(ydoc: Y.Doc): Y.Map<unknown> {
  return ydoc.getMap(ROOM_META_MAP);
}

/** Apply a load plan to a fresh room. */
export function applyDocumentRoomPlan(
  ydoc: Y.Doc,
  plan: DocumentRoomPlan
): void {
  if (plan.kind === "cache") {
    Y.applyUpdate(ydoc, plan.state);
    ydoc.transact(() => {
      const meta = roomMeta(ydoc);
      meta.set(ROOM_META_KEYS.revision, plan.revision);
      meta.delete(ROOM_META_KEYS.seedRevision);
      meta.delete(ROOM_META_KEYS.loadError);
    });
    trackRoomEdits(ydoc);
    return;
  }
  ydoc.transact(() => {
    const meta = roomMeta(ydoc);
    meta.set(ROOM_META_KEYS.seedRevision, plan.revision);
    meta.delete(ROOM_META_KEYS.loadError);
  });
  trackRoomEdits(ydoc);
}

// ---------------------------------------------------------------------------
// An ALREADY-OPEN room whose document was replaced by another writer
// ---------------------------------------------------------------------------
//
// `planDocumentRoomLoad` runs once, when the room opens. A writer other than
// the room (an agent edit, an approved proposal, a restore) that claims a new
// `content_revision` while the room is open used to leave the live Y.Doc on the
// old text: nobody re-ran the plan, and the room never learned the revision
// moved. `document:content-replaced` (emitted by every such writer after its
// claim commits) reaches the bridge, which calls `markRoomReplaced`: the room
// is told, through the SAME `synap-room` contract a fresh room uses, to be
// re-seeded (`seedRevision` ahead of `revision`; one client seeds, as at load).
//
// A person's unsaved typing is never overwritten silently: the room is only
// re-seeded while it holds NO edits since its last seed / write-back. A room
// with edits is left alone (the client's own `document:content-replaced`
// banner, which blocks write-back, owns that case).

const roomEdits = new WeakMap<
  Y.Doc,
  {
    dirty: boolean;
    /** Edited since {@link takeRoomEdited} last asked. */
    edited: boolean;
    /** It waits for the stored markdown: content arriving now is that seed. */
    seeding: boolean;
  }
>();

/** The room asks for a revision it does not hold yet. */
function waitsForSeed(meta: Y.Map<unknown>): boolean {
  const asked = meta.get(ROOM_META_KEYS.seedRevision);
  const have = meta.get(ROOM_META_KEYS.revision);
  return (
    typeof asked === "number" && (typeof have !== "number" || have < asked)
  );
}

/**
 * Has somebody EDITED this room since the last call? Loading the cache, seeding
 * the stored markdown and the room's own bookkeeping are not edits, so a
 * document that was only opened answers no. An untracked room answers yes.
 */
export function takeRoomEdited(ydoc: Y.Doc): boolean {
  const state = roomEdits.get(ydoc);
  if (!state) return true;
  const { edited } = state;
  state.edited = false;
  return edited;
}

/** The save that took the edit failed: the next one must still say so. */
export function keepRoomEdited(ydoc: Y.Doc): void {
  const state = roomEdits.get(ydoc);
  if (state) state.edited = true;
}

/**
 * Watch a room for content edits since its last seed / write-back. Edits are
 * any change outside the `synap-room` map; a change to the map's `revision`
 * key alone (a seed, a write-back, a reload) marks the content as settled.
 * Idempotent. A room that is not tracked is treated as dirty (fail safe).
 */
export function trackRoomEdits(ydoc: Y.Doc): void {
  if (roomEdits.has(ydoc)) return;
  const meta = roomMeta(ydoc);
  const state = { dirty: false, edited: false, seeding: waitsForSeed(meta) };
  roomEdits.set(ydoc, state);
  ydoc.on("afterTransaction", (tr: Y.Transaction) => {
    let content = false;
    let settled = false;
    for (const [type, keys] of tr.changed) {
      if ((type as unknown) === (meta as unknown)) {
        if (keys.has(ROOM_META_KEYS.revision)) settled = true;
      } else {
        content = true;
      }
    }
    if (content) state.dirty = true;
    else if (settled) state.dirty = false;
    if (content && !state.seeding) state.edited = true;
    state.seeding = waitsForSeed(meta);
  });
}

export type RoomReplacedOutcome =
  /** The room was asked to re-seed the markdown of the new revision. */
  | "reseed"
  /** Already at (or past) that revision, or already asked for it. */
  | "current"
  /** The room holds unsaved edits: left untouched, never clobbered. */
  | "kept-edits"
  /** The room failed to load: it takes no signal. */
  | "load-failed";

/**
 * Tell an OPEN room its document now holds `revision`. See the block above.
 * Sets `seedRevision`, so every client's room-meta reader reports
 * `roomNeedsSeed` (revision !== seedRevision) and one of them seeds the
 * stored markdown, exactly as it does for a room opened over a stale cache.
 */
export function markRoomReplaced(
  ydoc: Y.Doc,
  revision: number
): RoomReplacedOutcome {
  const meta = roomMeta(ydoc);
  if (meta.get(ROOM_META_KEYS.loadError) !== undefined) return "load-failed";
  const have = meta.get(ROOM_META_KEYS.revision);
  if (typeof have === "number" && have >= revision) return "current";
  const asked = meta.get(ROOM_META_KEYS.seedRevision);
  if (typeof asked === "number" && asked >= revision) return "current";
  const edits = roomEdits.get(ydoc);
  if (!edits || edits.dirty) return "kept-edits";
  ydoc.transact(() => {
    meta.set(ROOM_META_KEYS.seedRevision, revision);
    meta.delete(ROOM_META_KEYS.seedClaim);
  });
  return "reseed";
}

/**
 * An editor build that declares no schema version predates the stamp: it is
 * version 1 (the client's `EDITOR_SCHEMA_VERSION` history starts there).
 */
export const UNSTAMPED_EDITOR_SCHEMA = 1;

/** The editor schema version a handshake declares (`auth.editorSchema`). */
export function declaredEditorSchema(auth: unknown): number {
  const v = (auth as { editorSchema?: unknown } | null | undefined)
    ?.editorSchema;
  return typeof v === "number" && Number.isInteger(v) && v >= 1
    ? v
    : UNSTAMPED_EDITOR_SCHEMA;
}

/**
 * Does this room hold content newer than an editor of `schema` can hold?
 * True when a newer editor has stamped the room. An unstamped room (every
 * whiteboard room, a room no stamping client has joined) outdates nobody.
 */
export function roomSchemaOutdates(ydoc: Y.Doc, schema: number): boolean {
  const stamp = roomMeta(ydoc).get(ROOM_META_KEYS.schemaVersion);
  return typeof stamp === "number" && Number.isFinite(stamp) && stamp > schema;
}

/** Mark the room as FAILED to load. Clients render the error; they do not seed. */
export function markDocumentRoomLoadFailed(ydoc: Y.Doc, message: string): void {
  roomMeta(ydoc).set(ROOM_META_KEYS.loadError, message);
}

/**
 * The revision to stamp on `working_state_revision` when persisting this room.
 * Only when the room claims exactly the document's current revision: any other
 * value (unseeded, stale after a server replace) leaves the cache untrusted.
 */
export function trustedCacheRevision(
  ydoc: Y.Doc,
  contentRevision: number
): number | null {
  const meta = roomMeta(ydoc);
  if (meta.get(ROOM_META_KEYS.loadError) !== undefined) return null;
  const revision = meta.get(ROOM_META_KEYS.revision);
  return typeof revision === "number" && revision === contentRevision
    ? revision
    : null;
}
