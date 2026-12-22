import { describe, expect, it } from "vitest";
import { NEEDS_YOU_DOORS } from "../needs-you/action.js";
import {
  CANNOT_RUN_CODES,
  cannotRunKind,
  resolveCannotRunLine,
} from "../vocabulary/cannot-run-words.js";
import { BLOCK_LIFTERS, blockLine, blockOfCannotRun } from "./blocked.js";

describe("blocked fact", () => {
  it("every held code makes a block with a door and a lifter", () => {
    const held = CANNOT_RUN_CODES.filter((c) => cannotRunKind(c) === "held");
    expect(held.length).toBeGreaterThan(0);
    for (const code of held) {
      const block = blockOfCannotRun(code);
      expect(block, code).not.toBeNull();
      expect(NEEDS_YOU_DOORS).toContain(block!.fix!.door);
      expect(block!.fix!.label.length).toBeGreaterThan(0);
      expect(BLOCK_LIFTERS).toContain(block!.liftedBy);
    }
  });

  it("every transient code makes no block", () => {
    for (const code of CANNOT_RUN_CODES) {
      if (cannotRunKind(code) === "transient") {
        expect(blockOfCannotRun(code), code).toBeNull();
      }
    }
  });

  it("a worker that does not take the work is handed off by the person", () => {
    expect(blockOfCannotRun("WORKER_PROTOCOL_NOT_TAKEN")).toMatchObject({
      what: "protocol_not_taken",
      fix: { door: "session:hand-off" },
      liftedBy: "person",
    });
  });

  it("says the reason's own words, or the reason given", () => {
    const code = "GITHUB_PUSH_NOT_GRANTED";
    expect(blockLine(blockOfCannotRun(code)!, "fr")).toBe(
      resolveCannotRunLine({ code, locale: "fr" })
    );
    expect(
      blockLine(
        {
          what: "never_started",
          why: { reason: "No agent picked it up." },
          fix: null,
          liftedBy: "person",
        },
        "en"
      )
    ).toBe("No agent picked it up.");
  });
});
