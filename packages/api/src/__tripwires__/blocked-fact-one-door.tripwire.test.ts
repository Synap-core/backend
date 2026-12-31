/**
 * TRIPWIRE — THE blocked fact has ONE door.
 *
 * `services/focus-sessions/session-blocks.ts` is the only writer of
 * `session_blocks` and the only owner of `focus_session.blocked` /
 * `.block_lifted` (decision ff90e1a7). A second writer would open a block with
 * no fact, or owe a fact with no row behind it, and the card, the session page
 * and the board would disagree again.
 *
 * Scanned: every non-test `.ts` under `packages/{api,database,events,jobs}/src`
 * (walked, so a new file joins by existing), comments stripped.
 *
 * WHAT IT CANNOT SEE: a table or an action reached through an alias or a
 * computed string.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

const PACKAGES = resolve(__dirname, "../../..");
const DOOR = "api/src/services/focus-sessions/session-blocks.ts";
/** Where the action constants and the catalog entries are DEFINED. */
const DEFINES = [
  "api/src/services/focus-sessions/lifecycle-events.ts",
  "events/src/event-types.ts",
];

const WRITES_RE =
  /\.(?:insert|update|delete)\(\s*(?:schema\.)?sessionBlocks\b|\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"?session_blocks\b/i;
const OWES_RE =
  /\bFOCUS_SESSION_BLOCK(?:ED|_LIFT|_LIFTED)_(?:ACTION|EVENT_TYPE)\b|focus_session\.(?:blocked|block_lifted)\.completed|action:\s*["']block(?:ed|_lifted)["']/;

function sourceFiles(dir: string, acc: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (
        !["node_modules", "dist", "__tests__", "__tripwires__"].includes(e.name)
      ) {
        sourceFiles(p, acc);
      }
    } else if (
      e.name.endsWith(".ts") &&
      !e.name.endsWith(".d.ts") &&
      !e.name.endsWith(".test.ts")
    ) {
      acc.push(p);
    }
  }
  return acc;
}

describe("tripwire: the blocked fact has one door", () => {
  const files = ["api", "database", "events", "jobs"]
    .flatMap((pkg) => sourceFiles(join(PACKAGES, pkg, "src")))
    .map((path) => ({
      name: path
        .slice(PACKAGES.length + 1)
        .split("\\")
        .join("/"),
      code: stripComments(readFileSync(path, "utf8"), "ts"),
    }));
  const matching = (re: RegExp) =>
    files.filter((f) => re.test(f.code)).map((f) => f.name);

  it("is not vacuous: it scans the tree and sees the door do both", () => {
    expect(files.length).toBeGreaterThanOrEqual(500);
    expect(matching(WRITES_RE)).toContain(DOOR);
    expect(matching(OWES_RE)).toContain(DOOR);
    expect(
      WRITES_RE.test("await tx.update(schema.sessionBlocks).set({})")
    ).toBe(true);
    expect(WRITES_RE.test('DELETE FROM "session_blocks"')).toBe(true);
    expect(OWES_RE.test('action: "block_lifted",')).toBe(true);
  });

  it("only the door writes session_blocks", () => {
    expect(
      matching(WRITES_RE).filter((f) => f !== DOOR),
      "Open or lift a block through services/focus-sessions/session-blocks.ts."
    ).toEqual([]);
  });

  it("only the door owes the blocked facts", () => {
    expect(
      matching(OWES_RE).filter((f) => f !== DOOR && !DEFINES.includes(f)),
      "Owe `focus_session.blocked` / `.block_lifted` through session-blocks.ts."
    ).toEqual([]);
  });
});
