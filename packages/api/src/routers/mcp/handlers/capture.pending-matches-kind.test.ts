/**
 * capture's `pendingMatches` advice: only a pending create of the SAME kind as
 * the new entity is a twin. A one-word title (a competitor named "Plane") used
 * to match any pending row whose summary held the word, such as a deploy
 * approval for "...control-plane-api".
 */
import { describe, expect, it } from "vitest";
import { findCapturePendingMatches } from "./capture.js";
import type { PendingTextMatch } from "../../../utils/pending-capture-dedup.js";

const row = (over: Partial<PendingTextMatch>): PendingTextMatch => ({
  proposalId: "p",
  proposalType: "import.graph",
  reviewUrl: "https://pod/open/p",
  score: 1,
  ...over,
});

describe("findCapturePendingMatches", () => {
  it("drops summary-only rows and other kinds; keeps a same-kind pending create", async () => {
    const rows = [
      row({
        proposalId: "deploy",
        proposalType: "dev.deploy_approval",
        summary: "Push f66b7684 to main in Synap-core/control-plane-api",
      }),
      row({
        proposalId: "note",
        entityTitle: "Plane notes",
        profileSlug: "knowledge",
      }),
      row({
        proposalId: "twin",
        entityTitle: "Plane",
        profileSlug: "market-product",
      }),
    ];
    const out = await findCapturePendingMatches(
      async () => rows,
      [{ title: "Plane", profileSlug: "market-product" }]
    );
    expect(out.map((m) => m.proposalId)).toEqual(["twin"]);
  });
});
