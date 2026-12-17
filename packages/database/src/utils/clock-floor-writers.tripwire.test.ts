/**
 * Tripwire: every write that moves agent evidence onto a session or into a
 * room keeps the clock floors true (`SESSION_CLOCK_FLOOR_SLACK_MS`).
 *
 * The agent clocks that SHOW a session's last activity read its events only
 * from the session's `created_at` minus the slack, and its room's posts only
 * from the room's `created_at` minus the slack (`SessionClockPage`). An event
 * written later ONTO an older session, or a post moved into a newer room,
 * could lie under a floor and drop out of the clock. Inserts stamp the moment
 * they are built (`createSynapEvent`: `new Date()`), so only these moves can:
 *   - events: `.update(events)` whose `.set(...)` names `sessionId`, or a raw
 *     `UPDATE events SET ... session_id`. It must carry
 *     `eventWithinSessionClockFloorSql` (today: the playbook run's back-stamp).
 *   - messages: `.update(messages)` whose `.set(...)` names `channelId`, or a
 *     raw `UPDATE messages SET ... channel_id`. Each is listed below with why
 *     it cannot move an agent post under a session room's floor.
 *
 * Scanned: every non-test `.ts` file under `packages/<pkg>/src` and
 * `apps/<app>/src` (derived from the tree, never hand-listed).
 */

import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");

/** Room moves that cannot put an agent post under a SESSION room's floor. */
const ROOM_MOVES_ALLOWED: Record<string, string> = {
  "packages/database/src/backfills/comment-threads-to-object-rooms.ts":
    "moves comment threads into an object's comment room, never a session's room (a session's room is its own channel, ensure-session-channel.ts); measured on the founder's pod 17 Dec 2026: 0 of 14,601 agent posts predate their room",
};

function sourceFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === "dist" || name.startsWith("."))
        continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (
        name.endsWith(".ts") &&
        !name.endsWith(".d.ts") &&
        !/\.test\.ts$/.test(name) &&
        !path.includes("__tests__")
      )
        out.push(path);
    }
  };
  for (const top of ["packages", "apps"]) {
    for (const pkg of readdirSync(join(ROOT, top))) {
      const src = join(ROOT, top, pkg, "src");
      try {
        if (statSync(src).isDirectory()) walk(src);
      } catch {
        // A package without src/ holds no writer.
      }
    }
  }
  return out;
}

/** Each `.update(<table>)` statement, up to its end (`;`), with its file. */
function updates(table: string) {
  const hits: Array<{ file: string; text: string }> = [];
  const re = new RegExp(String.raw`\.update\(\s*${table}\s*\)`, "g");
  const raw = new RegExp(String.raw`UPDATE\s+${table}\s+SET[^;\`]*`, "gi");
  for (const path of FILES) {
    const src = readFileSync(path, "utf8");
    const file = relative(ROOT, path);
    for (const m of src.matchAll(re)) {
      const end = src.indexOf(";", m.index);
      hits.push({ file, text: src.slice(m.index, end < 0 ? undefined : end) });
    }
    for (const m of src.matchAll(raw)) hits.push({ file, text: m[0] });
  }
  return hits;
}

const FILES = sourceFiles();

describe("clock floor writers", () => {
  it("scans the tree (non-vacuity)", () => {
    expect(FILES.length).toBeGreaterThan(500);
    expect(
      FILES.some((f) => f.endsWith("jobs/src/workers/steps/playbook-run.ts"))
    ).toBe(true);
  });

  it("every write that moves an event onto a session is floored", () => {
    const moves = updates("events").filter(({ text }) =>
      /\bsessionId\b|\bsession_id\s*=/.test(text)
    );
    // The back-stamp is one: the scan must still see it.
    expect(moves.map((m) => m.file)).toContain(
      "packages/jobs/src/workers/steps/playbook-run.ts"
    );
    const unfloored = moves
      .filter(({ text }) => !text.includes("eventWithinSessionClockFloorSql"))
      .map(({ file, text }) => `${file}: ${text.replace(/\s+/g, " ").slice(0, 160)}`);
    expect(unfloored).toEqual([]);
  });

  it("every write that moves a post into a room is listed with its reason", () => {
    const moves = updates("messages").filter(({ text }) =>
      /\bchannelId\b|\bchannel_id\s*=/.test(text)
    );
    const files = [...new Set(moves.map((m) => m.file))];
    expect(files.filter((f) => !(f in ROOM_MOVES_ALLOWED))).toEqual([]);
    // A listed writer that is gone is stale: drop it from the list.
    expect(Object.keys(ROOM_MOVES_ALLOWED).filter((f) => !files.includes(f))).toEqual([]);
  });
});
