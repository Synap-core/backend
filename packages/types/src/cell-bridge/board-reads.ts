/**
 * THE reads of a board (frame contract: the `board` surface of the frame read
 * door). A board drawn outside the pod's own sites (a pod app's
 * `<SynapBoard>`, through `createBoardHandlers`) asks its reads through the
 * pod's one frame read door with `{kind: "board", documentId}`; the door
 * answers only these, whatever the app asks.
 *
 * What the board's canvas reads with its pod parts off (no versions, sub-
 * boards, relation graph, cells, pending placements or proposals): its cards
 * (an entity, its kind), the "Add to board" panel (entities, views, kinds),
 * an embedded view (its definition and rows) and an embedded document.
 * Nothing that lists work, sessions or a space's health: those are not a
 * board's to read. A wider board (a part turned on in a pod app) widens this
 * list on purpose, here, with its test.
 *
 * Pure and dependency-free, like the rest of this leaf.
 */
import type { CellBridgeDeclaredReads } from "./declared-reads.js";

export const BOARD_FRAME_READS: CellBridgeDeclaredReads = [
  { op: "entities.get" },
  { op: "entities.list" },
  { op: "profiles.get" },
  { op: "profiles.list" },
  { op: "views.get" },
  { op: "views.list" },
  { op: "views.execute" },
  { op: "documents.get" },
];
