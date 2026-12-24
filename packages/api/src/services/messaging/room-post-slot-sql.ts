import { drizzleSql, type SQL } from "@synap/database";
import type { RoomPostSlotRef } from "./room-post-kind.js";

/**
 * SQL: `metadata` with its `roomPost` slot ref replaced by `ref`, for a card
 * that is rewritten or re-pointed. A field `ref` lacks is removed: a stale key
 * would outrank the label.
 */
export function withRoomPostSlotRef(metadata: SQL, ref: RoomPostSlotRef): SQL {
  let out = drizzleSql`((${metadata}) #- '{roomPost,slotKey}'::text[] #- '{roomPost,askVersion}'::text[])`;
  if (ref.slotKey) {
    out = drizzleSql`jsonb_set(${out}, '{roomPost,slotKey}'::text[], to_jsonb(${ref.slotKey}::text), true)`;
  }
  if (ref.askVersion !== undefined) {
    out = drizzleSql`jsonb_set(${out}, '{roomPost,askVersion}'::text[], to_jsonb(${ref.askVersion}::int), true)`;
  }
  return out;
}
