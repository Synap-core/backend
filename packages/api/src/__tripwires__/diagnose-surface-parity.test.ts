import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

/**
 * TRIPWIRE — the two `diagnose` surfaces must answer the same question the
 * same way.
 *
 * `synap_diagnose` has TWO independent code paths over the SAME data:
 *   • GLOBAL  (no args)          → `services/diagnose/global.ts`
 *   • CLASS   (type:"proposal")  → `services/diagnose/index.ts`
 * They were written separately, and every time they diverge a HEALTH door
 * reports something untrue. Both failures below were live and both were found
 * by a human dogfooding, not by a gate — which is why this file exists.
 *
 * ── FAILURE 1: a FALSE ALARM (the worse kind) ───────────────────────────────
 * `global.ts` hardcoded `cap: AGENT_PENDING_PROPOSAL_CAP` (the BASE 10)
 * for every agent, while `agentProposalCap()` applies a 3x multiplier for
 * a proven agent (>=100 recent proposals at >=95% approve rate). Live, the
 * global door announced "1 agent(s) hit the daily proposal cap" for an agent
 * at 13/30 that `diagnose(agentId)` simultaneously reported as
 * `cap: 30, atOrOverCap: false`. A health door that invents a block sends the
 * user to investigate something that is not happening — strictly worse than
 * the silent drop in FAILURE 2, because it costs attention AND trust.
 *
 * ── FAILURE 2: a SILENT DROP ────────────────────────────────────────────────
 * Both surfaces count pending proposals under `userVisibleWhere`, a WORKSPACE
 * membership predicate — so a row whose `workspaceId` does not resolve to a
 * workspace the user belongs to is discarded. Those are exactly the malformed
 * rows (orphaned workspace ids; one carries a USER id in the workspace
 * column). Three external test passes reported `diagnose` saying 11 while
 * `orient` and `list_proposals` said 14, with nothing explaining the gap.
 * Both surfaces now report `mineOutsideLens` instead of hiding it.
 *
 * ── WHAT THIS PROVES, AND WHAT IT DOES NOT ─────────────────────────────────
 * It is a SOURCE SCAN. It proves a call to the shared resolver APPEARS in each
 * surface and that the base constant is not used as a per-agent cap. It does
 * NOT prove the resolved value is rendered correctly, nor that the counts are
 * right — that needs a live DB, and there is none in this environment. The
 * guarantee is one-directional and it is the useful direction: a future author
 * who re-hardcodes the base constant, or drops the lens-gap field from one
 * surface but not the other, reads RED.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const GLOBAL = join(HERE, "../services/diagnose/global.ts");
const CLASS = join(HERE, "../services/diagnose/index.ts");
// The class door's proposal summary (lens gap included) is computed in
// review-queue.ts's `summarizeProposalClass`, which index.ts calls: the class
// surface is both files, and the call itself is asserted below.
const CLASS_SUMMARY = join(HERE, "../services/diagnose/review-queue.ts");

const globalSrc = stripComments(readFileSync(GLOBAL, "utf8"), "ts");
const classDoorSrc = stripComments(readFileSync(CLASS, "utf8"), "ts");
const classSrc =
  classDoorSrc +
  "\n" +
  stripComments(readFileSync(CLASS_SUMMARY, "utf8"), "ts");

describe("tripwire: diagnose's two surfaces agree", () => {
  it("scans real files — not passing over nothing", () => {
    expect(globalSrc.length).toBeGreaterThan(2000);
    expect(classSrc.length).toBeGreaterThan(2000);
    // Both must actually be proposal-health code, else the assertions below
    // would hold vacuously over an unrelated file.
    expect(globalSrc).toContain("proposals");
    expect(classSrc).toContain("proposals");
    // The class door must actually use the summary the lens-gap checks read.
    expect(classDoorSrc).toContain("summarizeProposalClass(");
  });

  it("the per-agent cap is RESOLVED, never the hardcoded base constant", () => {
    expect(
      globalSrc,
      "global diagnose must call agentProposalCap() per agent — the base " +
        "constant ignores the 3x trust multiplier and produced a FALSE " +
        "'hit the daily proposal cap' alarm for an agent at 13/30."
    ).toContain("agentProposalCap(");

    expect(
      /cap:\s*AGENT_PENDING_PROPOSAL_CAP/.test(globalSrc),
      "global diagnose assigns the BASE constant as a per-agent cap. Use " +
        "agentProposalCap(agentId) so this door and diagnose(agentId) " +
        "cannot disagree about whether an agent is blocked."
    ).toBe(false);
  });

  it("BOTH surfaces report the workspace-lens gap rather than dropping it", () => {
    for (const [name, src] of [
      ["global", globalSrc],
      ["class", classSrc],
    ] as const) {
      expect(
        src,
        `${name} diagnose counts pending under a workspace-membership lens, so ` +
          "rows with unresolvable placement vanish. It must surface " +
          "`mineOutsideLens` — a health door is the worst place to hide a " +
          "malformed record, because those are the ones needing attention."
      ).toContain("mineOutsideLens");
    }
  });

  it("the lens gap is CLAMPED — a negative 'hidden' count is nonsense", () => {
    for (const [name, src] of [
      ["global", globalSrc],
      ["class", classSrc],
    ] as const) {
      expect(
        /Math\.max\(\s*0,/.test(src),
        `${name} diagnose must clamp mineOutsideLens at 0: the author floor is ` +
          "NOT a superset of the workspace floor (a teammate's row in a shared " +
          "workspace is workspace-visible but not author-mine), so the " +
          "difference can legitimately go negative."
      ).toBe(true);
    }
  });
});

describe("both surfaces mean ONE thing by a duplicate proposal", () => {
  /*
   * FIFTH divergence: the class door listed twins (`findProposalTwins`, the
   * same change filed twice) while the global door still marked the review
   * GROUPING (`collapseProposalsToClusters`), which keys every capability run
   * on the capability: seven deletes of seven different notes raised the
   * global "duplicate" mark as one group of 7 (findings 9ae52db7, fb1e620a).
   */
  it("both count duplicates with the twin key, never the review grouping", () => {
    for (const [name, src] of [
      ["global", globalSrc],
      ["class", classSrc],
    ] as const) {
      expect(
        src,
        `${name} diagnose must count duplicate proposals with ` +
          "findProposalTwins (services/proposals/twin-key.ts), the key the " +
          "other surface and the agent duplicateRate use."
      ).toContain("findProposalTwins(");
      expect(
        src.includes("collapseProposalsToClusters("),
        `${name} diagnose calls collapseProposalsToClusters: that is the ` +
          "review inbox's GROUPING, not a duplicate count. Use findProposalTwins."
      ).toBe(false);
    }
  });
});

describe("the DISPLAY counts what the ENFORCER counts", () => {
  /*
   * FOURTH divergence in this one area across one session:
   *   1. the counter keyed on a `createdBy AND agentUserId` pair that matched
   *      nothing for MCP-shaped rows;
   *   2. the display hardcoded the BASE cap while the resolver applied a 3x
   *      trust multiplier — a false "hit the cap" for an agent at 13/30;
   *   3. the counter counted auto-approved RECEIPTS against a budget whose
   *      docstring protects the REVIEW QUEUE — 64 counted, 11 pending pod-wide;
   *   4. and then the DISPLAY kept counting them after the ENFORCER stopped,
   *      announcing 73/30 while the gate refused nothing.
   *
   * Every one was two queries answering one question independently. This pins
   * the population, not the number: an assertion on a live count would be
   * green-on-a-coincidence and red every time the pod got busier.
   */
  const enforcer = readFileSync(
    join(HERE, "../utils/permission-check.ts"),
    "utf8"
  );

  it("scans a real enforcer — not asserting over an empty read", () => {
    expect(enforcer).toContain("countPendingAgentProposals");
  });

  it("both count ONLY still-pending proposals — the review queue the budget protects", () => {
    const pattern = /eq\(\s*proposals\.status,\s*ProposalStatus\.PENDING\s*\)/;
    expect(
      pattern.test(enforcer),
      "the ENFORCER must count only still-PENDING proposals — an approved / " +
        "rejected / auto-approved row has left the queue and must not consume " +
        "the budget, or 'clear pending to free budget' would be a lie."
    ).toBe(true);
    expect(
      pattern.test(globalSrc),
      "global diagnose's agent-activity count must count the SAME population. " +
        "It is the panel that reports this budget; counting a wider population " +
        "than the gate enforces is how it announced a cap hit that never happened."
    ).toBe(true);
  });
});

describe("the two diagnose doors share ONE fence (services/diagnose/fenced-modes.ts)", () => {
  /*
   * Hub `POST /diagnose` and MCP `synap_diagnose` must reach the diagnose
   * service only through `diagnoseRouter`, which narrows a fenced key per mode.
   * A door that called a reader directly (`diagnoseGlobal`, `listRuns`...)
   * would answer a fenced key by the person's floor. Source scan: it proves
   * the call sites, not what `diagnoseRouter` does (the PGlite tests).
   */
  it("both doors import only diagnoseRouter of the diagnose service", () => {
    const rest = stripComments(
      readFileSync(
        join(HERE, "../routers/hub-protocol/rest/diagnose.ts"),
        "utf8"
      ),
      "ts"
    );
    const mcp = stripComments(
      readFileSync(join(HERE, "../routers/mcp/handlers/read.ts"), "utf8"),
      "ts"
    );
    const importsOf = (src: string) =>
      [...src.matchAll(/services\/diagnose\/([\w./-]+)/g)].map((m) => m[1]);
    expect(importsOf(rest)).toEqual(["index.js"]);
    expect(importsOf(mcp)).toEqual(["index.js"]);
    expect(rest).toMatch(
      /import \{ diagnoseRouter \} from "[^"]*services\/diagnose\/index\.js"/
    );
    expect(mcp).toMatch(
      /const \{ diagnoseRouter \} =\s*await import\("[^"]*services\/diagnose\/index\.js"\)/
    );
  });
});
