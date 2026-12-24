/**
 * The text capture door (`capture.execute`) files a forced batch with the
 * reason its proposing MEMBER got, as the graph door does.
 *
 * MEASURED DEFECT (finding 6dada149): a capture holding a decision born
 * `accepted` was forced to a proposal because that member's own door asks
 * (the born-status floor), and the batch's gate fell back to rung 2.1's
 * generic SCOPE_IDENTITY_CHANGE: the card said "Changes its kind" for a
 * capture that changes no kind.
 *
 * The engine half (rung 2.1 names `forcedForMemberReason`) is pinned in
 * `governance-policy/src/lifecycle-move.test.ts` and through the real
 * resolver in `reversible-default.pglite.test.ts`. This pins the door half:
 * the member verdict's reason rides the SAME gate call that forces the batch,
 * read from `captureGraphMemberVerdict` (the boolean form had no reason).
 * Source-level, like `capture.session-parity.test.ts`: driving the whole
 * execute procedure needs its ~40 collaborators.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const HERE = dirname(fileURLToPath(import.meta.url));
const captureSrc = readFileSync(join(HERE, "capture.ts"), "utf8");
const executeSrc = captureSrc.slice(
  captureSrc.indexOf("  execute: podProcedure"),
  captureSrc.indexOf("  executeWithSchema:")
);

describe("capture.execute files a forced batch with its member's reason", () => {
  it("reads the member VERDICT (with its reason), not the boolean", () => {
    expect(executeSrc.length).toBeGreaterThan(1000);
    expect(executeSrc).toMatch(
      /const memberVerdict =[\s\S]{0,200}await captureGraphMemberVerdict\(/
    );
    expect(executeSrc).not.toContain("captureGraphMemberProposes(");
  });

  it("the gate call that forces the batch carries the member's reason", () => {
    const start = executeSrc.indexOf("await checkPermissionOrPropose({");
    expect(start).toBeGreaterThan(-1);
    const end = executeSrc.indexOf('if ("denied" in perm', start);
    expect(end).toBeGreaterThan(start);
    const gateCall = executeSrc.slice(start, end);
    expect(gateCall).toMatch(
      /anyMemberProposes\s*\?\s*\{\s*forcePropose:\s*true,\s*forcedForMemberReason:\s*memberVerdict\?\.reasonCode/
    );
  });
});
