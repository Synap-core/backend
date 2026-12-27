/**
 * An import run whose proposal ended (finding 9ac8772b): it closes when
 * nothing else in it waits, and a superseded one records and names the run
 * that replaced it. The withdraw door's wiring is pinned by
 * `services/import-run-replaced.withdraw.pglite.test.ts`.
 */
import { describe, it, expect, vi } from "vitest";
import {
  readRunReplacedBy,
  settleImportRunOfEndedProposal,
  type SettleRunDeps,
} from "../run-replaced.js";

function deps(over: Partial<SettleRunDeps> = {}) {
  return {
    isOwnRun: vi.fn(async () => true),
    proposalSession: vi.fn(async (id: string) =>
      id === "p-new" ? "run-new" : null
    ),
    undecidedInSession: vi.fn(async () => 0),
    markReplaced: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    ...over,
  } satisfies SettleRunDeps;
}

describe("readRunReplacedBy", () => {
  it("reads metadata.run.replacedBy, and nothing else", () => {
    expect(
      readRunReplacedBy({
        run: { replacedBy: { sessionId: "s", reason: "superseded" } },
      })
    ).toEqual({ sessionId: "s", reason: "superseded" });
    for (const bad of [
      null,
      {},
      { run: {} },
      { run: { replacedBy: { sessionId: "", reason: "superseded" } } },
      { run: { replacedBy: { sessionId: "s", reason: "other" } } },
      { replacedBy: { sessionId: "s", reason: "superseded" } },
    ]) {
      expect(readRunReplacedBy(bad)).toBeNull();
    }
  });
});

describe("settleImportRunOfEndedProposal", () => {
  it("a superseded run records and names the run that replaced it, then closes", async () => {
    const d = deps();
    await settleImportRunOfEndedProposal(
      {
        proposalId: "p-old",
        sessionId: "run-old",
        userId: "u",
        supersededBy: "p-new",
      },
      d
    );
    expect(d.markReplaced).toHaveBeenCalledWith({
      sessionId: "run-old",
      userId: "u",
      replacedBy: { sessionId: "run-new", reason: "superseded" },
    });
    expect(d.close).toHaveBeenCalledWith({
      sessionId: "run-old",
      userId: "u",
      summary: expect.stringContaining("new proposal in run run-new"),
    });
  });

  it("a run whose proposal its author took back closes, naming no other run", async () => {
    const d = deps();
    await settleImportRunOfEndedProposal(
      { proposalId: "p-old", sessionId: "run-old", userId: "u" },
      d
    );
    expect(d.markReplaced).not.toHaveBeenCalled();
    expect(d.close).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "run-old",
        summary: expect.stringContaining("Import withdrawn"),
      })
    );
  });

  it("a session that was not opened for the import goes on, withdrawn or superseded", async () => {
    const d = deps({ isOwnRun: vi.fn(async () => false) });
    for (const supersededBy of [undefined, "p-new"]) {
      await settleImportRunOfEndedProposal(
        { proposalId: "p-old", sessionId: "work", userId: "u", supersededBy },
        d
      );
    }
    expect(d.markReplaced).not.toHaveBeenCalled();
    expect(d.close).not.toHaveBeenCalled();
  });

  it("a run that still holds an undecided proposal stays open", async () => {
    const d = deps({ undecidedInSession: vi.fn(async () => 1) });
    await settleImportRunOfEndedProposal(
      {
        proposalId: "p-old",
        sessionId: "run-old",
        userId: "u",
        supersededBy: "p-new",
      },
      d
    );
    expect(d.markReplaced).not.toHaveBeenCalled();
    expect(d.close).not.toHaveBeenCalled();
  });

  it("a proposal with no run settles nothing, and a read that fails never throws", async () => {
    const d = deps();
    await settleImportRunOfEndedProposal(
      { proposalId: "p", sessionId: null, userId: "u" },
      d
    );
    expect(d.undecidedInSession).not.toHaveBeenCalled();
    const failing = deps({
      undecidedInSession: vi.fn(async () => {
        throw new Error("db down");
      }),
    });
    await expect(
      settleImportRunOfEndedProposal(
        { proposalId: "p", sessionId: "run", userId: "u" },
        failing
      )
    ).resolves.toBeUndefined();
    expect(failing.close).not.toHaveBeenCalled();
  });
});
