/**
 * Frame read log — one row per read a framed surface asked the pod's frame
 * read door for (`surfaces.frameRead`, Hub `POST /frame/read`), answered or
 * refused. Migration 0456; its project lens and spaces read, 0473; its
 * frame load and depth, 0513.
 *
 * What it records: which surface asked (`surface_kind` cell | document |
 * draft | board | proposal | cell-version, and its key: the cell's type key,
 * the document's id, the host's draft id, the board's document id, the
 * proposal's id, or `<cell id>@<version>`; `draft` marks a PREVIEW, a
 * person's own unsaved draft; `board` a pod app's board; `proposal` a
 * proposed cell run in review; `cell-version` a kept version of a cell
 * previewed), the op,
 * a sha256 of the params the door forwarded (never the values: a param can be an id the
 * viewer may not want kept in clear), whether the surface DECLARES its reads
 * (`declared`) and whether the read was ALLOWED. A refused read is logged
 * before the refusal is answered; an allowed one before it runs.
 *
 * Read by the surface inspect to show what a page or a cell read. An append
 * log: no foreign key (a row outlives the surface and the person it names,
 * like an audit line), written only by `services/surfaces/frame-read.ts`.
 * Kept FRAME_READ_LOG_RETENTION_DAYS: the daily `frame-read-log-retention`
 * job deletes older rows, and the inspect door reads no further back.
 */

import {
  pgTable,
  uuid,
  text,
  boolean,
  timestamp,
  index,
  integer,
  smallint,
} from "drizzle-orm/pg-core";

export const frameReadLog = pgTable(
  "frame_read_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** The viewer the read ran as. */
    userId: text("user_id").notNull(),
    /** The space the host stamped (its lens), null for a personal page. */
    workspaceId: uuid("workspace_id"),
    /**
     * The project the host named as its lens (a cell or a draft on a
     * project's page), null otherwise. Migration 0473.
     */
    projectId: uuid("project_id"),
    /**
     * How many of the project's spaces the read ran in (a space op read
     * across a project), null for a read in one space. Migration 0473.
     */
    spacesRead: integer("spaces_read"),
    /**
     * The frame LOAD the read belongs to: an id the host minted when it
     * mounted the frame (`@synap-core/types/cell-bridge` `read-load.ts`),
     * as the host sent it, null when it sent none or one the door does not
     * keep. Measures reads per load; never used for access. Migration 0513.
     */
    loadId: text("load_id"),
    /**
     * The read's depth in its load: 1 + the deepest read of the same load
     * that had answered when it was asked (reads asked together are 1).
     * Null with no load or an invalid depth. Migration 0513.
     */
    depth: smallint("depth"),
    /**
     * `cell` | `document` | `draft` (a preview of a person's own draft) |
     * `board` (a pod app's board) | `room` (a pod app's room of one
     * channel) | `proposal` (a proposed cell in review) |
     * `cell-version` (a kept version of a cell, previewed). Plain text, no
     * check constraint: a new kind needs no migration.
     */
    surfaceKind: text("surface_kind")
      .notNull()
      .$type<
        | "cell"
        | "document"
        | "draft"
        | "board"
        | "room"
        | "proposal"
        | "cell-version"
      >(),
    /** The cell type key, the document id, the draft id, the board's document id, the room's channel id, the proposal id, or `<cell id>@<version>`. */
    surfaceKey: text("surface_key").notNull(),
    op: text("op").notNull(),
    /** sha256 (hex) of the forwarded params, canonical JSON (sorted keys). */
    paramsHash: text("params_hash").notNull(),
    allowed: boolean("allowed").notNull(),
    /** False when the surface declares no reads (the default-allowed path). */
    declared: boolean("declared").notNull(),
    at: timestamp("at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    surfaceIdx: index("frame_read_log_surface_idx").on(
      table.surfaceKind,
      table.surfaceKey,
      table.at
    ),
    userIdx: index("frame_read_log_user_idx").on(table.userId, table.at),
    /** The retention deletes by age alone (migration 0458). */
    atIdx: index("frame_read_log_at_idx").on(table.at),
  })
);

/** How long a frame read line is kept (the inspect door's longest window). */
export const FRAME_READ_LOG_RETENTION_DAYS = 30;
