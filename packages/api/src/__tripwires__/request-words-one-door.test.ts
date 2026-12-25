/**
 * A request copies the record it is about, so a door that shows a request's
 * words must ask who may read that record. The page doors go through
 * `redactUnreadableSessionTargets`; a list that shows only a name or a
 * one-line summary goes through `services/proposals/record-gate.ts`.
 *
 * The set is DERIVED: every file that reads a name or a summary off
 * `proposals.data` must call one of them.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("..", import.meta.url));

const SHOWS_WORDS = [
  /\bproposalNameDataSql\(\)/,
  /\bextractProposalName\(/,
  /proposals\.data\}\s*->>\s*'(?:_summary|summary|targetName|title|reasoning)'/,
];
const ASKS =
  /\b(?:redactUnreadableSessionTargets|leaveUnreadableRequestsUnnamed|requestsNotNamedTo)\(/;

/** Files that read the words and show them to nobody, each with why. */
const EXEMPT: Record<string, string> = {
  "services/proposals/proposal-name-sql.ts": "defines the projection",
  "services/proposals/fingerprint.ts":
    "pure: `proposals.groups` hands it rows already withheld",
  "services/proposals/hand-back-failure.ts":
    "tells the AI that filed the request that its own request failed",
  "services/focus-sessions/session-gates.ts":
    "only gate requests, whose target is the session itself",
};

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory())
      return /^(__tests__|__tripwires__|node_modules)$/.test(e.name)
        ? []
        : files(path);
    return e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") ? [path] : [];
  });
}

describe("a request's words go through the record gate", () => {
  const showing = files(SRC)
    .map((path) => ({
      name: relative(SRC, path),
      source: readFileSync(path, "utf8"),
    }))
    .filter((f) => SHOWS_WORDS.some((re) => re.test(f.source)));

  it("every file that reads them asks who may", () => {
    expect(showing.length).toBeGreaterThan(8);
    const silent = showing
      .filter((f) => !(f.name in EXEMPT) && !ASKS.test(f.source))
      .map((f) => f.name);
    expect(silent).toEqual([]);
  });

  it("no exemption outlives its file", () => {
    const names = new Set(showing.map((f) => f.name));
    expect(Object.keys(EXEMPT).filter((n) => !names.has(n))).toEqual([]);
  });
});
