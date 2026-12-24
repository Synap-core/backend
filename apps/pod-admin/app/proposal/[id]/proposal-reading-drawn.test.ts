/**
 * The review card draws the request's ONE reading
 * (`@synap-core/types/proposals/readings`), never a model of its own: the
 * title, an app's access lines in place of the raw payload, a move and a
 * session update from the reading's body. The readings themselves are tested
 * where they live (`packages/types/src/proposals/readings/*.test.ts`).
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const card = readFileSync(join(__dirname, "ProposalReviewCard.tsx"), "utf8");

describe("the decision card draws the shared reading", () => {
  it("reads the request once, and renders the access lines in place of the raw payload", () => {
    expect(card).toMatch(/readProposal\(p\)/);
    expect(card).toMatch(/appConnect \? \(/);
    expect(card).toMatch(/appConnect\.lines\.map/);
  });

  it("a move and a session update come from the reading's body", () => {
    expect(card).toMatch(/reading\.body\.kind === "statusMove"/);
    expect(card).toMatch(/reading\.body\.kind === "sessionUpdate"/);
    expect(card).not.toMatch(/statusMoveView\(|sessionUpdateView\(/);
  });

  it("pod admin keeps no copy of the moved models", () => {
    for (const moved of [
      "proposal-heading.ts",
      "proposal-subject-kind.ts",
      "status-move-model.ts",
      "session-update-model.ts",
    ]) {
      expect(existsSync(join(__dirname, moved)), moved).toBe(false);
    }
  });
});
