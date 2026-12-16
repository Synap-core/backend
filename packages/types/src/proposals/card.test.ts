/**
 * What a proposal card draws from its read (`proposalEmbedRead`), and the
 * revision its approval is bound to. Each row rules out a wrong outcome:
 *  - a read the cell did not declare (`FRAME_READ_UNDECLARED`) is FAILED,
 *    never hidden (rules out "a broken cell reads as not yours");
 *  - NOT_FOUND / FORBIDDEN / BAD_REQUEST are hidden (rules out "a request
 *    the viewer may not see draws as an error that names it");
 *  - an answer with no readable shape is failed (rules out "no request");
 *  - a decided request is `decided`, never open (rules out a second
 *    approval drawn on an approved request);
 *  - one that needs the person's input is `elsewhere` (its own page);
 *  - the revision round-trips through the fingerprint, and a fingerprint
 *    that names none is null (never revision 0).
 */
import { describe, expect, it } from "vitest";
import {
  proposalEmbedRead,
  proposalFingerprint,
  proposalRevisionOf,
  readProposalCardAnswer,
  type ProposalCardAnswer,
} from "./card.js";

const ANSWER: ProposalCardAnswer = {
  id: "99999999-9999-4999-8999-999999999999",
  status: "pending",
  heading: 'Update Decision "Pricing"',
  title: 'Update "Pricing"',
  askedBy: "Claude Code",
  askedByRole: "agent",
  createdAt: "2026-12-16T10:00:00.000Z",
  revision: 2,
  decidedBy: null,
  decidedAt: null,
  viewerCanReview: true,
  viewerCanReviewReason: null,
  needsInput: false,
  pageOnly: null,
};

const read = (over: Partial<Parameters<typeof proposalEmbedRead>[0]>) =>
  proposalEmbedRead({ isLoading: false, error: null, data: ANSWER, ...over });

describe("proposalEmbedRead", () => {
  it("an open request the viewer may decide is open, with the pod's verdict", () => {
    const r = read({ dataUpdatedAt: 42 });
    expect(r).toEqual({
      state: "open",
      answer: ANSWER,
      canReview: true,
      readAt: 42,
    });
    expect(read({ data: { ...ANSWER, viewerCanReview: false } })).toMatchObject(
      { state: "open", canReview: false }
    );
  });

  it("a read the cell did not declare is a FAILED card, loud; not-yours codes are hidden", () => {
    const err = (code: string) => read({ error: { data: { code } } });
    expect(err("FRAME_READ_UNDECLARED").state).toBe("failed");
    expect(err("UNAUTHORIZED").state).toBe("failed");
    expect(err("INTERNAL_SERVER_ERROR").state).toBe("failed");
    expect(err("NOT_FOUND")).toEqual({ state: "hidden" });
    expect(err("FORBIDDEN")).toEqual({ state: "hidden" });
    expect(err("BAD_REQUEST")).toEqual({ state: "hidden" });
    // An error with no code (an older host) is a failure with its retry.
    const retry = () => {};
    expect(read({ error: {}, retry, isFetching: true })).toEqual({
      state: "failed",
      retry,
      retrying: true,
    });
  });

  it("an answer with no readable shape is failed, never 'no request'", () => {
    expect(read({ data: null }).state).toBe("failed");
    expect(read({ data: { id: ANSWER.id } }).state).toBe("failed");
    expect(read({ data: { ...ANSWER, revision: -1 } }).state).toBe("failed");
    expect(read({ data: { ...ANSWER, revision: "2" } }).state).toBe("failed");
  });

  it("loading, decided, and decided on its own page", () => {
    expect(read({ isLoading: true, data: undefined })).toEqual({
      state: "loading",
    });
    for (const status of ["approved", "rejected", "withdrawn", "expired"]) {
      expect(read({ data: { ...ANSWER, status } }).state).toBe("decided");
    }
    // A failed approval can be retried: still open to decide.
    expect(read({ data: { ...ANSWER, status: "approval_failed" } }).state).toBe(
      "open"
    );
    expect(read({ data: { ...ANSWER, needsInput: true } })).toMatchObject({
      state: "elsewhere",
      reason: "identity_choice",
    });
  });

  it("a request only its page may approve is decided there: elsewhere, with why", () => {
    for (const pageOnly of [
      "executable_skill",
      "acts_on_its_own",
      "identity_choice",
    ] as const) {
      expect(read({ data: { ...ANSWER, pageOnly } })).toMatchObject({
        state: "elsewhere",
        reason: pageOnly,
      });
    }
    // A reason the card does not know is not one: open, never guessed.
    expect(read({ data: { ...ANSWER, pageOnly: "made_up" } }).state).toBe(
      "open"
    );
  });
});

describe("the revision an approval is bound to", () => {
  it("round-trips through the fingerprint; anything else names none", () => {
    expect(proposalRevisionOf(proposalFingerprint({ revision: 0 }))).toBe(0);
    expect(proposalRevisionOf(proposalFingerprint({ revision: 7 }))).toBe(7);
    for (const bad of ["", "x", "-1", "1.5", " 2", "2 ", 2, null, undefined])
      expect(proposalRevisionOf(bad)).toBeNull();
  });

  it("a decided answer keeps who decided and when; a missing one reads null", () => {
    const decided = {
      ...ANSWER,
      status: "approved",
      decidedBy: "Ada Lovelace",
      decidedAt: "2026-12-16T11:00:00.000Z",
    };
    expect(readProposalCardAnswer(decided)).toEqual(decided);
    const { decidedBy: _b, decidedAt: _a, ...old } = decided;
    expect(readProposalCardAnswer(old)).toMatchObject({
      decidedBy: null,
      decidedAt: null,
    });
    expect(read({ data: decided })).toMatchObject({
      state: "decided",
      answer: { decidedBy: "Ada Lovelace" },
    });
  });

  it("reads only the card's own fields off an answer", () => {
    const parsed = readProposalCardAnswer({
      ...ANSWER,
      data: { secret: "payload" },
    });
    expect(parsed).toEqual(ANSWER);
  });
});
