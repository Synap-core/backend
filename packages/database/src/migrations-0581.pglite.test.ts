/**
 * REAL-POSTGRES (PGlite) test for migration 0581: an existing room ask card
 * gets its slot's key only when one slot of the room's session matches it.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import * as schema from "./schema/index.js";
import { pgliteSchemaDdl } from "../../api/src/__tests__/pglite-ddl.js";

const M0581 = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../migrations/0581_room_post_slot_key.sql"
  ),
  "utf8"
);

const ROOM = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";

describe("0581: a room ask card carries its slot's key", () => {
  it("keys an unambiguous label match only, twice without harm", async () => {
    const pg = new PGlite();
    await pg.exec(pgliteSchemaDdl([schema.messages, schema.focusSessions]));
    const sessions = `INSERT INTO focus_sessions (channel_id, expected_outputs) VALUES ($1, $2::jsonb)`;
    await pg.query(sessions, [
      ROOM,
      JSON.stringify([
        { label: "Stripe account", key: "stripe" },
        { label: "Twin", key: "twin" },
        { label: "twin ", key: "twin-2" },
        { label: "No key" },
      ]),
    ]);
    const card = (id: string, room: string, roomPost: object) =>
      pg.query(
        `INSERT INTO messages (id, channel_id, content, metadata) VALUES ($1, $2, $3, $4::jsonb)`,
        [randomUUID(), room, id, JSON.stringify({ roomPost })]
      );
    await card("match", ROOM, { slotLabel: " stripe ACCOUNT " });
    await card("twin", ROOM, { slotLabel: "Twin" });
    await card("unkeyed", ROOM, { slotLabel: "No key" });
    await card("elsewhere", OTHER, { slotLabel: "Stripe account" });
    await card("kept", ROOM, { slotLabel: "Stripe account", slotKey: "old" });

    await pg.exec(M0581);
    await pg.exec(M0581);

    const { rows } = await pg.query<{ id: string; key: string | null }>(
      `SELECT content AS id, metadata->'roomPost'->>'slotKey' AS key FROM messages ORDER BY content`
    );
    expect(rows).toEqual([
      { id: "elsewhere", key: null },
      { id: "kept", key: "old" },
      { id: "match", key: "stripe" },
      { id: "twin", key: null },
      { id: "unkeyed", key: null },
    ]);
  });
});
