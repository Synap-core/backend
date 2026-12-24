import { drizzleSql, messages, type SQL } from "@synap/database";
import {
  ROOM_POST_META_KEY,
  type RoomPostMeta,
  type RoomPostSlotRef,
} from "./room-post-kind.js";

/** The `{roomPost,<key>}` JSONB path of one stamp on a room post. */
export function roomPostPath(key: keyof RoomPostMeta): string {
  return `{${ROOM_POST_META_KEY},${key}}`;
}

/** SQL: the room post carries no stamp under `key`. */
export function roomPostLacks(key: keyof RoomPostMeta): SQL {
  // A typed key, inlined as a literal like every other `?` test here.
  return drizzleSql`NOT ((${messages.metadata}->${ROOM_POST_META_KEY}) ? ${drizzleSql.raw(`'${key}'`)})`;
}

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
