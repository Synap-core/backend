/**
 * THE REPLIES CARRY THE OFFERS (plan 1fb5ec9a §3.3): `proposals.approve`
 * (tRPC), the `proposals.offers` read the request page uses, and every
 * landed branch of MCP `synap_capture` (typed create, graph, text) hand back
 * what work can start, so an agent sees it too.
 *
 * Driving approve or the MCP handler end to end needs Postgres and the whole
 * governance chain, so — like `capture.intent-text.test.ts` — the wiring is
 * asserted against the source, scoped to each door's OWN body (comments
 * stripped). The offers themselves are exercised behaviourally in
 * `start-work-offers.pglite.test.ts`.
 *
 * WHAT IT CANNOT SEE: an offers value computed for the wrong ids under the
 * right key, or a branch that spreads it and is never reached.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { stripComments } from "../../../../../scripts/strip-comments.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (p: string) =>
  stripComments(readFileSync(join(HERE, p), "utf8"), "ts");

function slice(src: string, from: string, to: string): string {
  const start = src.indexOf(from);
  const end = src.indexOf(to, start + from.length);
  expect(start, `start marker ${from}`).toBeGreaterThan(0);
  expect(end, `end marker ${to}`).toBeGreaterThan(start);
  return src.slice(start, end);
}

describe("proposals.approve and proposals.offers carry the offers", () => {
  const src = read("../../routers/proposals.ts");
  const approve = slice(
    src,
    "\n  approve: protectedProcedure",
    "\n  repairOptions: protectedProcedure"
  );

  it("approve reads the offers off the stamped row, once", () => {
    expect(approve).toContain("offers: await loadApprovedStartWorkOffers({");
    expect(approve.match(/loadApprovedStartWorkOffers\(/g)).toHaveLength(1);
  });

  it("every answer approve returns is the one carrying the offers", () => {
    // Non-vacuity: approve returns on several paths.
    const returns = approve.match(/\breturn\b/g) ?? [];
    expect(returns.length).toBeGreaterThanOrEqual(3);
    expect(approve).not.toMatch(/return approved;/);
    // The bare answer is spread exactly once: into the one that carries the
    // offers. Every other spread or return uses that one.
    expect(approve.match(/\.\.\.approved,/g)).toHaveLength(1);
    expect(approve).toMatch(
      /const approvedWithOffers = \{\s*\.\.\.approved,\s*offers: await loadApprovedStartWorkOffers\(\{/
    );
    expect(approve).not.toMatch(/\bapproved\.\w/);
  });

  it("the request page's read answers the offers under get's floor", () => {
    const offers = slice(
      src,
      "\n  offers: protectedProcedure",
      "\n  source: protectedProcedure"
    );
    expect(offers).toContain("assertProposalVisibleTo(");
    expect(offers).toContain("loadProposalStartWorkOffers({");
  });
});

describe("synap_capture carries the offers on every branch that landed", () => {
  const src = read("../../routers/mcp/handlers/capture.ts");
  const handler = slice(
    src,
    "const captureHandler: McpToolHandler",
    "const organizeLibraryHandler"
  );

  it("typed create, graph and text each spread their offers", () => {
    for (const key of ["createOffers", "graphOffers", "textOffers"]) {
      expect(handler).toContain(`...(${key} ? { offers: ${key} } : {})`);
      expect(handler).toMatch(
        new RegExp(`const ${key} =[\\s\\S]{0,400}?landedCaptureOffers\\(ctx`)
      );
    }
  });

  it("only what landed is offered on: a proposed capture waits for approval", () => {
    const create = handler.slice(handler.indexOf("const createOffers ="));
    expect(create.slice(0, 200)).toMatch(
      /state === "applied" \|\| state === "partial"/
    );
    const graph = handler.slice(handler.indexOf("const graphLandedIds ="));
    expect(graph.slice(0, 300)).toMatch(
      /writeReceipt\.state === "applied" \|\|\s+graphResult\.writeReceipt\.state === "partial"/
    );
  });
});
