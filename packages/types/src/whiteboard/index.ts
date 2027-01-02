/**
 * `@synap-core/types/whiteboard` — the contract of the whiteboard place door.
 *
 * - `resources.ts`: what a caller asks for (`PlaceOnBoardRequestSchema`, the
 *   one `BoardResourceRef` union), what it gets back, why it can be refused.
 * - `records.ts`: the tldraw 2.4.6 records a placement writes (pure builder),
 *   the frozen persisted names (shape types, meta keys, room and map names).
 * - `spacing.ts`: the ONE table of gaps and readable sizes.
 * - `layout.ts`: where things go, from plain boxes (the place door and the app).
 * - `arrange.ts`: existing pieces put in sections, as plain changes (pure).
 * - `layout-check.ts`: what is wrong with a board's layout (pure).
 * - `apply.ts`: what a write does to the records the board holds NOW (pure;
 *   the realtime server runs it on the live map).
 * - `own-pending.ts`: which pieces are an agent's own and not kept yet, and the
 *   undo of a change to them.
 * - `stored-body.ts`: which stored bodies are a board, and its records.
 * - `record-copy.ts`: takes a record's copied fields out of its card.
 * - `fractional-index.ts`: tldraw's index key, "the one above".
 * - `proposed-board.ts`: a pending board change (`update_shapes`,
 *   `delete_shapes`) as the board's cell draws it (`CellFrameProposedField`).
 * - `place.ts`: the board of a place (`BoardPlace`: pod, space, project or
 *   junction) and the resolve door's request and reply.
 *
 * Consumers: the backend door (Hub `POST /whiteboards/:viewId/placements`,
 * MCP `synap_place_on_board`), the IS place tools, the browser (pending mark
 * and Approve / Reject on `meta.pending` shapes).
 */

export * from "./resources.js";
export * from "./records.js";
export * from "./spacing.js";
export * from "./layout.js";
export * from "./arrange.js";
export * from "./layout-check.js";
export { readStoredBoardBody, type StoredBoardBody } from "./stored-body.js";
export * from "./record-copy.js";
export * from "./apply.js";
export * from "./own-pending.js";
export { indexAbove, isValidIndexKey } from "./fractional-index.js";
export * from "./proposed-board.js";
export * from "./place.js";
