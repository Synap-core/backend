/**
 * A question's `resolvesWhen` at its door (plan b4e8769a A7, PR2): the clock
 * rule, the one an approve/confirm question implies, and the "Not asked"
 * line. Pure.
 */
import { describe, it, expect } from "vitest";
import {
  askEnvelopeProblems,
  derivedResolvesWhen,
  resolvesWhenCandidates,
  resolvesWhenClockRefusal,
} from "./envelope.js";
import { askNotAskedLine } from "./index.js";

const P1 = "0b8a3f7e-3c1d-4f5e-9a2b-1c2d3e4f5a6b";
const P2 = "1c9b4a8f-4d2e-4a6f-8b3c-2d3e4f5a6b7c";
const NOW = Date.parse("2026-12-13T12:00:00Z");

describe("resolvesWhenClockRefusal: the ONE clock rule", () => {
  it("a date already past is refused; a future one, and any other ref, hold", () => {
    expect(
      resolvesWhenClockRefusal(
        { moves: "date:2026-12-12T09:00:00Z" },
        { now: NOW }
      )
    ).toMatch(/already past/);
    expect(
      resolvesWhenClockRefusal(
        { moves: "date:2026-12-20T09:00:00Z" },
        { now: NOW }
      )
    ).toBeNull();
    expect(
      resolvesWhenClockRefusal({ moves: `proposal:${P1}` }, { now: NOW })
    ).toBeNull();
    expect(resolvesWhenClockRefusal(null, { now: NOW })).toBeNull();
  });

  it("a calendar day is due at its start in the owner's zone", () => {
    // 13 Dec has begun in Paris (00:00 = 23:00Z the day before).
    expect(
      resolvesWhenClockRefusal(
        { moves: "date:2026-12-13" },
        { now: NOW, timeZone: "Europe/Paris" }
      )
    ).toMatch(/already past/);
    expect(
      resolvesWhenClockRefusal(
        { moves: "date:2026-12-14" },
        { now: NOW, timeZone: "Europe/Paris" }
      )
    ).toBeNull();
  });

  it("the envelope check says the same thing (one rule, two callers)", () => {
    const r = askEnvelopeProblems(
      {
        question: "Ship it?",
        why: "The release waits on it.",
        unblocks: "the release",
        resolvesWhen: { moves: "date:2026-12-12T09:00:00Z" },
        ask: {
          mode: "confirm",
          prompt: "Ship it?",
          yes: { recommended: true },
          stakes: "routine",
          lookedAt: [{ kind: "entity", id: P1 }],
        },
      },
      { now: NOW }
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.refusals.map((x) => x.code)).toContain("resolves_when_invalid");
    }
  });
});

describe("the resolvesWhen an approve/confirm question implies", () => {
  const confirm = { mode: "confirm" };

  it("a confirm whose ref is ONE of the person's proposals waits on it", () => {
    const c = resolvesWhenCandidates({
      ask: confirm,
      ref: { kind: "entity", id: P1.toUpperCase() },
    });
    expect(c).toEqual({ ids: [P1] });
    expect(derivedResolvesWhen(c, new Set([P1]))).toEqual({
      moves: `proposal:${P1}`,
    });
    // An id that is no proposal of theirs implies nothing.
    expect(derivedResolvesWhen(c, new Set())).toBeNull();
  });

  it("a pod link to one proposal counts as naming it", () => {
    const c = resolvesWhenCandidates({
      ask: confirm,
      ref: { url: `https://pod.example.com/open/${P1}` },
    });
    expect(derivedResolvesWhen(c, new Set([P1]))).toEqual({
      moves: `proposal:${P1}`,
    });
  });

  it("never from lookedAt: what the asker read is not what the question is about (review a)", () => {
    const ask = { ...confirm, lookedAt: [{ kind: "entity", id: P1 }] };
    const c = resolvesWhenCandidates({ ask });
    expect(c).toEqual({ ids: [] });
    expect(derivedResolvesWhen(c, new Set([P1]))).toBeNull();
  });

  it("never a pull request: its merge does not answer 'deploy PR #1885?' (review b)", () => {
    const ask = { ...confirm, prompt: "Deploy PR #1885 to prod?" };
    const c = resolvesWhenCandidates({
      ask,
      ref: { url: "https://github.com/Synap-core/backend/pull/1885" },
    });
    expect(c).toEqual({ ids: [] });
    expect(derivedResolvesWhen(c, new Set())).toBeNull();
  });

  it("never on stakes 'commitment' (review c)", () => {
    expect(
      resolvesWhenCandidates({
        ask: { ...confirm, stakes: "commitment" },
        ref: { kind: "entity", id: P1 },
      })
    ).toBeNull();
    expect(
      resolvesWhenCandidates({
        ask: { ...confirm, stakes: "routine" },
        ref: { kind: "entity", id: P1 },
      })
    ).toEqual({ ids: [P1] });
  });

  it("two things named by the ref: no guess", () => {
    const two = resolvesWhenCandidates({
      ask: confirm,
      ref: { id: P1, url: `https://pod.example.com/open/${P2}` },
    });
    expect(derivedResolvesWhen(two, new Set([P1, P2]))).toBeNull();
  });

  it("only a confirm implies one: a choice is not answered by a thing settling", () => {
    expect(
      resolvesWhenCandidates({
        ask: { mode: "choose" },
        ref: { kind: "entity", id: P1 },
      })
    ).toBeNull();
    expect(resolvesWhenCandidates({ ask: null })).toBeNull();
  });
});

describe("the door's line for a question NOT asked", () => {
  it("names what happened and when, in plain words, no id", () => {
    const line = askNotAskedLine(
      {
        ref: `proposal:${P1}`,
        eventId: "e1",
        at: "2026-12-13T13:02:00Z",
        to: "approved",
      },
      {
        locale: "en",
        timeZone: "Europe/Paris",
        name: "Publish the March post",
        now: Date.parse("2026-12-13T13:30:00Z"),
      }
    );
    expect(line).toMatch(/^Not asked: /);
    expect(line).toContain("“Publish the March post” was approved");
    expect(line).toContain("before the question was filed");
    expect(line).not.toContain(P1);
  });

  it("a ref that does not parse has no line", () => {
    expect(
      askNotAskedLine({ ref: "nope", eventId: "e", at: "2026-12-13T13:02:00Z" })
    ).toBeNull();
  });
});
