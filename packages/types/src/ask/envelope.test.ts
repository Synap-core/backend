/**
 * THE QUESTION ENVELOPE (plan b4e8769a §11.4, A1): the envelope is DERIVED
 * from the slot's own wire fields and the one ask schema (no twin), the
 * `resolvesWhen` grammar is the hold `until` grammar plus `date:`, and
 * `describeResolvesWhen` says each form in the person's words.
 *
 * Runs under whichever zod major the tree resolves (the backend pins 4, the
 * root workspace and the be-types gate resolve 3.25): nothing here reads a
 * zod-4-only API.
 */
import { describe, expect, it } from "vitest";
import {
  ASK_LAPSE_DAYS,
  AskEnvelopeSchema,
  AskSlotWireFieldsSchema,
  askEnvelopeProblems,
  effectiveOnLapse,
  FILE_ASK_REFUSAL_CODES,
  FILE_ASK_REFUSAL_FIX,
  type FileAskResult,
} from "./envelope.js";
import { AskSchema, type Ask } from "./index.js";
import {
  ASK_TEMPLATE_TEXTS,
  ASK_UNBLOCKS_DEFAULT,
  describeResolvesWhen,
  isAskTemplateText,
} from "./card.js";
import {
  AskResolvesWhenSchema,
  AskSubjectKeySchema,
  normalizeAskSubjectKey,
} from "./slot-fields.js";
import { untilProblem } from "../lifecycle/hold.js";
import { parseWaitUntil } from "../waits/until.js";
import { resolveObjectNoun, resolveStatusLabel } from "../vocabulary/index.js";

const NOW = Date.parse("2026-12-08T12:00:00.000Z");
const DAY = 86_400_000;
const SESSION = "0b1f6c2e-3d4a-4b5c-8d6e-7f8091a2b3c4";

/** The object half of a schema: zod 4 keeps refinements on the object, zod 3 wraps it in an effect. */
function shapeOf(schema: unknown): Record<string, unknown> {
  const s = schema as {
    shape?: Record<string, unknown>;
    _def?: { schema?: { shape?: Record<string, unknown> } };
  };
  const shape = s.shape ?? s._def?.schema?.shape;
  if (!shape) throw new Error("not an object schema");
  return shape;
}

const valid = () => ({
  question: "Which Stripe account?",
  why: "Only you hold the live account keys",
  unblocks: "The EU launch deploy",
  ask: {
    mode: "confirm" as const,
    prompt: "Use the EU account?",
    yes: { recommended: true },
    stakes: "routine" as const,
    lookedAt: [{ kind: "document" as const, id: "doc-1" }],
  },
});

const codesOf = (input: unknown) => {
  const r = askEnvelopeProblems(input, { now: NOW });
  return r.ok ? [] : r.refusals.map((x) => x.code);
};

describe("AskEnvelopeSchema is DERIVED, never a twin", () => {
  it("its slot fields are the slot wire's own schemas, and its ask is AskSchema", () => {
    const env = shapeOf(AskEnvelopeSchema);
    const wire = AskSlotWireFieldsSchema.shape;
    // Picked as they are (not re-declared): the same schema objects.
    for (const key of [
      "why",
      "unblocks",
      "unblocksTarget",
      "subjectKey",
      "resolvesWhen",
      "lapsesAt",
      "onLapse",
    ] as const) {
      expect(env[key], key).toBe(wire[key]);
    }
    expect(env.ask).toBe(AskSchema);
    // The receipts are the pod's: never part of what an asker files.
    expect(env).not.toHaveProperty("resolvedBy");
    expect(env).not.toHaveProperty("mergedInto");
  });

  it("requires `why` and `unblocks`, which the wire keeps optional", () => {
    expect(AskSlotWireFieldsSchema.safeParse({}).success).toBe(true);
    const { why: _w, ...noWhy } = valid();
    const { unblocks: _u, ...noUnblocks } = valid();
    expect(codesOf(noWhy)).toEqual(["why_required"]);
    expect(codesOf(noUnblocks)).toEqual(["unblocks_required"]);
  });

  it("says every problem in one pass, a missing `why` included", () => {
    const { why: _w, ...noWhy } = valid();
    const codes = codesOf({
      ...noWhy,
      ask: { ...noWhy.ask, lookedAt: undefined, stakes: undefined },
    });
    expect(codes.sort()).toEqual(
      ["looked_at_required", "stakes_required", "why_required"].sort()
    );
  });

  it("pins the aborting-issue limit: a structural issue ends the parse before the rules", () => {
    // zod runs the refinement only when the structure parsed, so an unknown
    // `ask.mode` is the ONE thing said: the missing `why` is not (it shows
    // once the mode is fixed). Documented on AskEnvelopeSchema.
    const { why: _w, ...noWhy } = valid();
    const codes = codesOf({
      ...noWhy,
      ask: { ...noWhy.ask, mode: "not-a-mode" },
    });
    expect(codes.length).toBeGreaterThan(0);
    expect(codes).not.toContain("why_required");
    expect(codesOf(noWhy)).toEqual(["why_required"]);
  });

  it("keeps the wire's own bounds (a `why` the slot refuses, the envelope refuses)", () => {
    const long = "x".repeat(501);
    expect(AskSlotWireFieldsSchema.safeParse({ why: long }).success).toBe(
      false
    );
    expect(AskEnvelopeSchema.safeParse({ ...valid(), why: long }).success).toBe(
      false
    );
  });

  it("is strict: a field it does not know is refused", () => {
    expect(codesOf({ ...valid(), resolvedBy: { ref: "x" } })).toEqual([
      "envelope_invalid",
    ]);
  });
});

describe("askEnvelopeProblems: every refusal names its code", () => {
  it("accepts a complete envelope", () => {
    const r = askEnvelopeProblems(valid(), { now: NOW });
    expect(r.ok).toBe(true);
  });

  it("refuses each missing piece with its own code", () => {
    const v = valid();
    expect(codesOf({ ...v, why: "  " })).toEqual(["why_required"]);
    expect(codesOf({ ...v, why: `${ASK_UNBLOCKS_DEFAULT}.` })).toEqual([
      "template_why",
    ]);
    expect(codesOf({ ...v, unblocks: ASK_TEMPLATE_TEXTS[1] })).toEqual([
      "unblocks_required",
    ]);
    expect(codesOf({ ...v, ask: { ...v.ask, yes: undefined } })).toEqual([
      "recommended_required",
    ]);
    expect(codesOf({ ...v, ask: { ...v.ask, lookedAt: [] } })).toEqual([
      "looked_at_required",
    ]);
    expect(codesOf({ ...v, ask: { ...v.ask, stakes: undefined } })).toEqual([
      "stakes_required",
    ]);
    expect(codesOf({ ...v, subjectKey: "deploy target eu" })).toEqual([
      "subject_key_invalid",
    ]);
    expect(codesOf({ ...v, resolvesWhen: { moves: "pr:not a repo" } })).toEqual(
      ["resolves_when_invalid"]
    );
    expect(codesOf({ ...v, ask: { prompt: "No mode" } })).toEqual(["no_mode"]);
    const { ask: _a, ...noAsk } = v;
    expect(codesOf(noAsk)).toEqual(["no_mode"]);
  });

  it("checks the clock only at filing: a past date, a lapse too far out", () => {
    const v = valid();
    expect(
      codesOf({ ...v, resolvesWhen: { moves: "date:2026-12-01" } })
    ).toEqual(["resolves_when_invalid"]);
    expect(
      codesOf({
        ...v,
        lapsesAt: new Date(NOW + (ASK_LAPSE_DAYS + 1) * DAY).toISOString(),
      })
    ).toEqual(["lapse_too_long"]);
    expect(
      codesOf({ ...v, lapsesAt: new Date(NOW + 3 * DAY).toISOString() })
    ).toEqual([]);
    // The stored slot never reads the clock: a passed date still parses there.
    expect(
      AskSlotWireFieldsSchema.safeParse({
        lapsesAt: "2020-01-01T00:00:00Z",
        resolvesWhen: { moves: "date:2020-01-01" },
      }).success
    ).toBe(true);
  });

  it("judges a day-only `date:` by its START in the owner's zone, not UTC midnight (S6)", () => {
    const v = { ...valid(), resolvesWhen: { moves: "date:2026-12-09" } };
    // NOW is 2026-12-08T12:00Z. 9 Dec starts at 9 Dec 00:00Z in UTC (ahead) but
    // at 8 Dec 10:00Z in Kiritimati (UTC+14): already past there.
    expect(codesOf(v)).toEqual([]);
    const inZone = askEnvelopeProblems(v, {
      now: NOW,
      timeZone: "Pacific/Kiritimati",
    });
    expect(inZone.ok ? [] : inZone.refusals.map((r) => r.code)).toEqual([
      "resolves_when_invalid",
    ]);
  });

  it("onLapse 'recommended' is refused, routine or commitment: a lapsed question never takes an answer", () => {
    const v = valid();
    expect(codesOf({ ...v, onLapse: "recommended" })).toEqual([
      "envelope_invalid",
    ]);
    expect(
      codesOf({
        ...v,
        onLapse: "recommended",
        ask: { ...v.ask, stakes: "commitment" },
      })
    ).toEqual(["envelope_invalid"]);
    expect(codesOf({ ...v, onLapse: "drop" })).toEqual([]);
  });

  it("a form, an act and a provide need no recommended answer (O7)", () => {
    const v = valid();
    expect(
      codesOf({
        ...v,
        ask: {
          mode: "provide",
          provide: { kind: "file" },
          stakes: "routine",
          lookedAt: v.ask.lookedAt,
        },
      })
    ).toEqual([]);
  });

  it("gives every code a fix line", () => {
    for (const code of FILE_ASK_REFUSAL_CODES)
      expect(FILE_ASK_REFUSAL_FIX[code].length, code).toBeGreaterThan(10);
    const refused: FileAskResult = {
      status: "refused",
      code: "no_mode",
      message: "ask: missing",
      fix: FILE_ASK_REFUSAL_FIX.no_mode,
    };
    expect(refused.status).toBe("refused");
  });
});

describe("effectiveOnLapse: a lapsed question goes back to the asker (#1889 review i)", () => {
  const ask = (a: Record<string, unknown>) => AskSchema.parse(a) as Ask;
  it("is always drop: never the recommended answer, whatever the question states", () => {
    expect(
      effectiveOnLapse(ask({ mode: "confirm", yes: { recommended: true } }))
    ).toBe("drop");
    expect(
      effectiveOnLapse(
        ask({ mode: "confirm", yes: { recommended: true } }),
        "recommended"
      )
    ).toBe("drop");
    expect(effectiveOnLapse(ask({ mode: "confirm" }))).toBe("drop");
    expect(
      effectiveOnLapse(
        ask({ mode: "confirm", yes: { recommended: true } }),
        "drop"
      )
    ).toBe("drop");
    expect(
      effectiveOnLapse(
        ask({
          mode: "confirm",
          yes: { recommended: true },
          stakes: "commitment",
        }),
        "recommended"
      )
    ).toBe("drop");
  });
});

describe("subjectKey", () => {
  it("compares the namespace in any case, the rest as written", () => {
    expect(normalizeAskSubjectKey(" PR:synap-core/Backend#1694 ")).toBe(
      "pr:synap-core/Backend#1694"
    );
    expect(normalizeAskSubjectKey("Secret:STRIPE_KEY")).not.toBe(
      normalizeAskSubjectKey("secret:stripe_key")
    );
  });

  it("is '<namespace>:<what>' with no spaces, at most 200 chars", () => {
    expect(
      AskSubjectKeySchema.safeParse("pr:synap-core/backend#1694").success
    ).toBe(true);
    expect(AskSubjectKeySchema.safeParse("deploy-target:eu").success).toBe(
      true
    );
    expect(AskSubjectKeySchema.safeParse("deploy target").success).toBe(false);
    expect(AskSubjectKeySchema.safeParse("no-namespace").success).toBe(false);
    expect(AskSubjectKeySchema.safeParse(`k:${"x".repeat(199)}`).success).toBe(
      false
    );
  });
});

describe("resolvesWhen: the hold `until` grammar, plus date:", () => {
  // The schema's own rule: THE one `until` rule, shape only.
  const resolvesWhenProblem = (rw: { moves: string; to?: string }) =>
    untilProblem(
      { ...rw, moves: rw.moves.trim() },
      { field: "resolvesWhen", dateRef: true }
    );
  const ok = (moves: string, to?: string) => {
    const rw = to === undefined ? { moves } : { moves, to };
    expect(resolvesWhenProblem(rw), `${moves} ${to ?? ""}`).toBeNull();
    expect(AskResolvesWhenSchema.safeParse(rw).success).toBe(true);
    return parseWaitUntil(rw);
  };
  const bad = (moves: string, to?: string) => {
    const rw = to === undefined ? { moves } : { moves, to };
    expect(resolvesWhenProblem(rw), `${moves} ${to ?? ""}`).not.toBeNull();
    expect(AskResolvesWhenSchema.safeParse(rw).success).toBe(false);
    expect(parseWaitUntil(rw)).toBeNull();
  };

  it("a pull request, with every `to` it accepts", () => {
    expect(ok("pr:synap-core/backend#1694")).toEqual({
      kind: "fact",
      ref: { kind: "pr", repo: "synap-core/backend", number: 1694 },
      to: null,
    });
    for (const to of [
      "merged",
      "closed",
      "checks_failed",
      "checks_green",
      "settles",
    ])
      expect(ok("pr:synap-core/backend#1694", to)).toMatchObject({ to });
    bad("pr:synap-core/backend#1694", "passed");
    bad("pr:synap-core/backend");
  });

  it("a repo's main, a devbox job, the pod's AI", () => {
    expect(ok("main:synap-core/backend")).toMatchObject({
      kind: "fact",
      ref: { kind: "main" },
    });
    bad("main:synap-core/backend", "merged");
    expect(ok("job:a1-envelope")).toMatchObject({ ref: { kind: "job" } });
    expect(ok("job:a1-envelope", "passed")).toMatchObject({ to: "passed" });
    bad("job:a1-envelope", "merged");
    expect(ok("ai:available")).toMatchObject({ ref: { kind: "ai" } });
    bad("ai:later");
  });

  it("a wait on an answer or a proposal (no `to`)", () => {
    expect(ok(`answer:${SESSION}/stripe-account`)).toEqual({
      kind: "wait",
      ref: { kind: "answer", sessionId: SESSION, slot: "stripe-account" },
    });
    expect(ok(`proposal:${SESSION}`)).toMatchObject({
      kind: "wait",
      ref: { kind: "proposal" },
    });
    bad(`answer:${SESSION}/stripe-account`, "done");
    bad("answer:not-a-uuid/slot");
  });

  it("a subject that moves, to any status or one", () => {
    for (const t of [
      "entity",
      "track",
      "focus_session",
      "playbook_run",
      "slot",
    ])
      expect(ok(`${t}:${SESSION}`)).toEqual({
        kind: "subject",
        subjectType: t,
        subjectId: SESSION,
        to: null,
      });
    expect(ok(`entity:${SESSION}`, "done")).toMatchObject({ to: "done" });
    bad(`widget:${SESSION}`);
    bad("anything at all");
  });

  it("date: a calendar day or an instant with its offset, never with `to`", () => {
    expect(ok("date:2026-12-15")).toEqual({ kind: "date", at: "2026-12-15" });
    expect(ok("date:2026-12-15T17:00:00Z")).toEqual({
      kind: "date",
      at: "2026-12-15T17:00:00Z",
    });
    expect(ok("date:2026-12-15T17:00:00+01:00")).toMatchObject({
      kind: "date",
    });
    bad("date:2026-12-15T17:00:00"); // no offset: a different moment per device
    bad("date:2026-13-45");
    // A day the calendar lacks, which Date.parse would roll into March.
    bad("date:2026-02-30");
    bad("date:2026-02-30T10:00:00Z");
    expect(ok("date:2028-02-29")).toMatchObject({ kind: "date" });
    bad("date:tomorrow");
    bad("date:2026-12-15", "done");
  });

  it("is strict: no other key", () => {
    expect(
      AskResolvesWhenSchema.safeParse({ moves: "ai:available", when: "x" })
        .success
    ).toBe(false);
  });
});

describe("describeResolvesWhen: the person's words, never the grammar", () => {
  const say = (moves: string, to?: string, name?: string) =>
    describeResolvesWhen(to === undefined ? { moves } : { moves, to }, {
      locale: "en",
      name,
      now: NOW,
    });

  it("says each dev fact by its one name", () => {
    expect(say("pr:synap-core/backend#1694")).toBe(
      "Closes by itself when backend#1694 merges"
    );
    expect(say("pr:synap-core/backend#1694", "merged")).toBe(
      "Closes by itself when backend#1694 merges"
    );
    expect(say("pr:synap-core/backend#1694", "closed")).toBe(
      "Closes by itself when backend#1694 is closed without merging"
    );
    expect(say("pr:synap-core/backend#1694", "checks_failed")).toBe(
      "Closes by itself when the checks on backend#1694 fail"
    );
    expect(say("pr:synap-core/backend#1694", "checks_green")).toBe(
      "Closes by itself when the checks on backend#1694 pass"
    );
    expect(say("pr:synap-core/backend#1694", "settles")).toBe(
      "Closes by itself when backend#1694 merges, is closed or fails its checks"
    );
    expect(say("main:synap-core/backend")).toBe(
      "Closes by itself when backend main is green again"
    );
    expect(say("job:kit-h")).toBe("Closes by itself when job kit-h finishes");
    expect(say("job:kit-h", "passed")).toBe(
      "Closes by itself when job kit-h passes"
    );
    expect(say("job:kit-h", "failed")).toBe(
      "Closes by itself when job kit-h fails"
    );
    expect(say("ai:available")).toBe(
      "Closes by itself when this pod’s AI is back"
    );
  });

  it("says a wait, a date, and a subject named or not", () => {
    // The stored slot (a key) is never shown: only a name the caller resolved.
    expect(say(`answer:${SESSION}/stripe-account`)).toBe(
      "Closes by itself when the other question is answered"
    );
    expect(
      say(`answer:${SESSION}/stripe-account`, undefined, "Stripe account")
    ).toBe("Closes by itself when “Stripe account” is answered");
    expect(say(`proposal:${SESSION}`)).toBe(
      "Closes by itself when the change it waits on is approved or refused"
    );
    // A day is read on the person's calendar, never shifted by a zone.
    expect(say("date:2026-12-15")).toBe("Closes by itself on 15 Dec");
    expect(say("date:2027-01-04")).toBe("Closes by itself on 4 Jan 2027");
    expect(say(`entity:${SESSION}`, undefined, "Pricing page")).toBe(
      "Closes by itself when “Pricing page” moves"
    );
    expect(say(`entity:${SESSION}`, "done", "Pricing page")).toBe(
      `Closes by itself when “Pricing page” reaches ${resolveStatusLabel("done", "en")}`
    );
    const goal = resolveObjectNoun("track", "en").toLowerCase();
    expect(say(`track:${SESSION}`)).toBe(
      `Closes by itself when the ${goal} it waits on moves`
    );
    const job = resolveObjectNoun("session", "en").toLowerCase();
    expect(say(`focus_session:${SESSION}`)).toBe(
      `Closes by itself when the ${job} it waits on moves`
    );
  });

  it("never guesses: a shape it cannot read says nothing", () => {
    expect(say("pr:nope")).toBeNull();
    expect(describeResolvesWhen(null)).toBeNull();
    expect(describeResolvesWhen(undefined)).toBeNull();
  });

  it("speaks French from the same catalog", () => {
    expect(
      describeResolvesWhen(
        { moves: "pr:synap-core/backend#1694" },
        { locale: "fr", now: NOW }
      )
    ).toBe("Se ferme seule quand backend#1694 est fusionnée");
  });
});

describe("ASK_TEMPLATE_TEXTS", () => {
  it("holds the hand-over default and every cause line, matched loosely", () => {
    expect(ASK_TEMPLATE_TEXTS).toContain(ASK_UNBLOCKS_DEFAULT);
    expect(ASK_TEMPLATE_TEXTS.length).toBeGreaterThan(2);
    expect(isAskTemplateText(`  ${ASK_UNBLOCKS_DEFAULT.toUpperCase()}. `)).toBe(
      true
    );
    expect(isAskTemplateText("The EU launch deploy")).toBe(false);
    expect(isAskTemplateText(undefined)).toBe(false);
  });
});
