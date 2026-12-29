/**
 * What the script-once page shows for each state of a request: Approve is
 * offered for ONE view only (a request still waiting, still the card that was
 * read), never for a changed, answered, refused, ended or unknown one. Also:
 * both languages' words are well formed, and say the honest limit's claims.
 */
import { describe, expect, it } from "vitest";
import { createT } from "@synap-core/types/i18n";
import { SCRIPT_ONCE_HONEST_LIMIT } from "@synap-core/types/host-jobs";
import { SCRIPT_ONCE_CATALOGS, en } from "./copy";
import {
  isChangedSinceShown,
  isGone,
  readScript,
  scriptOnceView,
  seconds,
  type Read,
  type ScriptOnceCardFacts,
  type ScriptOnceStatusFacts,
} from "./script-once-model";

const card = (
  over: Partial<ScriptOnceCardFacts> = {}
): ScriptOnceCardFacts => ({
  id: "6f1c2a3b-0000-4000-8000-000000000001",
  purpose: "Open a tunnel",
  whereToFind: null,
  interpreter: "sh",
  script: "echo hi\n",
  scriptSha256: "a".repeat(64),
  envName: "CF_API_TOKEN",
  timeoutSeconds: 60,
  useMyLogins: false,
  touches: [],
  computer: { id: "m1", name: "Devbox", seat: null },
  binding: "b".repeat(64),
  askedBy: { id: "a1", name: "Claude" },
  askedAt: "2026-12-29T10:00:00.000Z",
  expiresAt: "2026-12-29T10:30:00.000Z",
  honestLimit: SCRIPT_ONCE_HONEST_LIMIT,
  touchesNote: "n",
  ...over,
});
const st = (
  state: ScriptOnceStatusFacts["state"],
  over: Partial<ScriptOnceStatusFacts> = {}
): Read<ScriptOnceStatusFacts | null> => ({
  state: "ok",
  data: {
    id: "x",
    state,
    exitCode: null,
    durationMs: null,
    reason: null,
    useMyLogins: false,
    ...over,
  },
});
const cardRead = (
  c: ScriptOnceCardFacts | null
): Read<ScriptOnceCardFacts | null> => ({ state: "ok", data: c });
const LOADING: Read<never> = { state: "loading" };

describe("scriptOnceView", () => {
  it("offers Approve only for a waiting request that is still the card that was read", () => {
    const c = card();
    expect(
      scriptOnceView({
        status: st("awaiting_approval"),
        card: cardRead(c),
        shownBinding: null,
      })
    ).toEqual({ kind: "ask", card: c });
    expect(
      scriptOnceView({
        status: st("awaiting_approval"),
        card: cardRead(c),
        shownBinding: c.binding,
      }).kind
    ).toBe("ask");
  });

  it("a card whose binding moved since it was read is `changed`: no card, no Approve", () => {
    const v = scriptOnceView({
      status: st("awaiting_approval"),
      card: cardRead(card({ binding: "c".repeat(64) })),
      shownBinding: "b".repeat(64),
    });
    expect(v).toEqual({ kind: "changed" });
  });

  it.each([
    "queued",
    "running",
    "succeeded",
    "failed",
    "refused",
    "expired",
  ] as const)(
    "%s is an outcome and never offers Approve, even with a card at hand",
    (state) => {
      const v = scriptOnceView({
        status: st(state, { exitCode: 2, durationMs: 1500 }),
        card: cardRead(card()),
        shownBinding: null,
      });
      expect(v).toEqual({
        kind: "after",
        state,
        exitCode: 2,
        durationMs: 1500,
      });
    }
  );

  it("an unknown request is `gone`; a read in flight loads; a failed read fails (never an Approve over an unread request)", () => {
    expect(
      scriptOnceView({
        status: { state: "ok", data: null },
        card: LOADING,
        shownBinding: null,
      }).kind
    ).toBe("gone");
    expect(
      scriptOnceView({ status: LOADING, card: LOADING, shownBinding: null })
        .kind
    ).toBe("loading");
    expect(
      scriptOnceView({
        status: { state: "failed" },
        card: LOADING,
        shownBinding: null,
      }).kind
    ).toBe("failed");
    expect(
      scriptOnceView({
        status: st("awaiting_approval"),
        card: { state: "failed" },
        shownBinding: null,
      }).kind
    ).toBe("failed");
    // Waiting, but its card is not (yet) in the list: nothing to approve.
    expect(
      scriptOnceView({
        status: st("awaiting_approval"),
        card: cardRead(null),
        shownBinding: null,
      }).kind
    ).toBe("loading");
  });
});

describe("readScript", () => {
  it("numbers every line and drops nothing", () => {
    const script = "a\n\n\tb  c\n";
    const r = readScript(script);
    expect(r.lines.map((l) => l.n)).toEqual([1, 2, 3, 4]);
    expect(
      r.lines.map((l) => l.parts.map((p) => p.text).join("")).join("\n")
    ).toBe(script);
    expect(r.spaceRuns).toEqual([]);
    expect(r.blankRuns).toEqual([]);
  });

  it("marks more than 20 spaces in a row, not 20", () => {
    expect(readScript(`x${" ".repeat(20)}y`).spaceRuns).toEqual([]);
    const r = readScript(`x${" ".repeat(21)}y`);
    expect(r.spaceRuns).toEqual([{ line: 1, count: 21 }]);
    expect(r.lines[0]!.parts.map((p) => p.longSpaces)).toEqual([
      false,
      true,
      false,
    ]);
  });

  it("marks more than 5 blank lines in a row, not 5", () => {
    expect(readScript(`a${"\n".repeat(6)}b`).blankRuns).toEqual([]);
    expect(readScript(`a${"\n".repeat(7)}b`).blankRuns).toEqual([
      { from: 2, to: 7, count: 6 },
    ]);
    // Whitespace-only lines are blank too.
    expect(readScript(`a\n${"  \n".repeat(6)}b`).blankRuns).toEqual([
      { from: 2, to: 7, count: 6 },
    ]);
  });
});

describe("the pod's refusals", () => {
  it("reads the reason code of a typed refusal", () => {
    expect(
      isChangedSinceShown({ data: { reasonCode: "changed_since_shown" } })
    ).toBe(true);
    expect(isGone({ data: { reasonCode: "not_found" } })).toBe(true);
    expect(isChangedSinceShown(new Error("x"))).toBe(false);
    expect(isGone(null)).toBe(false);
  });
  it("seconds, one decimal", () => {
    expect(seconds(1500)).toBe("1.5");
    expect(seconds(null)).toBeNull();
  });
});

describe("the words", () => {
  const keys = Object.keys(en) as Array<keyof typeof en>;
  const PARAMS = {
    who: "Claude",
    computer: "Devbox",
    where: "dashboard",
    seconds: 3,
    n: 2,
    interpreter: "sh",
    name: "CF_API_TOKEN",
    time: "10:30",
    code: 2,
    line: 1,
    count: 30,
    from: 2,
    to: 8,
  };
  for (const locale of ["en", "fr"] as const) {
    it(`${locale}: every message formats and leaves no placeholder behind`, () => {
      const t = createT(locale, SCRIPT_ONCE_CATALOGS);
      for (const k of keys) {
        const out = t(k, PARAMS);
        expect(out, k).not.toMatch(/[{}]/);
        expect(out.length, k).toBeGreaterThan(0);
      }
    });
  }

  it("the French limit makes the same claims as the pod's English, in full", () => {
    const fr = createT("fr", SCRIPT_ONCE_CATALOGS)("limit.text");
    // One marker per claim of SCRIPT_ONCE_HONEST_LIMIT.
    for (const claim of [
      /jamais cette clé à l’agent/,
      /même ordinateur/,
      /même compte/,
      /clé propre de cet ordinateur/,
      /récupérer la clé lui-même/,
      /environnement du script/,
      /historique/,
      /compte séparé/,
      /autre ordinateur/,
      /révoquer/,
    ])
      expect(fr).toMatch(claim);
    // And the English catalog's copy is the pod's, word for word (the
    // catalog spells its apostrophes typographically).
    expect(en["limit.text"].replace(/’/g, "'")).toBe(SCRIPT_ONCE_HONEST_LIMIT);
  });
});
