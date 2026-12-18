import { describe, it, expect } from "vitest";
import { ASK_LIMITS, AskSchema, askFingerprint, askHandBack } from "./index.js";

/**
 * The hand-back (decision 79eb0b7b, D1): `did` (one line) and `show` (1-3 refs,
 * the first is the picture) ride beside the question in the ONE ask schema,
 * so every door that takes an ask takes them.
 */
const ref = (i: number) => ({ kind: "entity" as const, id: `e-${i}` });

describe("ask hand-back: did + show", () => {
  it("rides beside every mode", () => {
    const handBack = {
      did: "Drew the seven states at 104 and 34 px.",
      show: [ref(1), { kind: "document" as const, id: "d-1" }],
    };
    for (const ask of [
      { mode: "confirm" },
      { mode: "choose", options: [{ label: "A" }] },
      {
        mode: "form",
        form: { fields: [{ key: "k", label: "K", type: "text" }] },
      },
      { mode: "act" },
      { mode: "provide", provide: { kind: "file" } },
    ]) {
      const parsed = AskSchema.safeParse({ ...ask, ...handBack });
      expect(parsed.success, ask.mode).toBe(true);
      expect(parsed.success && parsed.data.did, ask.mode).toBe(handBack.did);
      expect(parsed.success && parsed.data.show, ask.mode).toEqual(
        handBack.show
      );
    }
  });

  it("show: 1 to 3 refs; more, or none, is refused (never clipped)", () => {
    const three = [ref(1), ref(2), ref(3)];
    expect(ASK_LIMITS.showMax).toBe(3);
    expect(AskSchema.safeParse({ mode: "confirm", show: three }).success).toBe(
      true
    );
    expect(
      AskSchema.safeParse({ mode: "confirm", show: [...three, ref(4)] }).success
    ).toBe(false);
    expect(AskSchema.safeParse({ mode: "confirm", show: [] }).success).toBe(
      false
    );
  });

  it("show refs are {kind, id} of a citable kind; a title sent is dropped", () => {
    expect(
      AskSchema.safeParse({
        mode: "confirm",
        show: [{ kind: "url", id: "https://x.test" }],
      }).success
    ).toBe(false);
    const parsed = AskSchema.parse({
      mode: "confirm",
      show: [{ kind: "entity", id: "e-1", title: "Trust me" }],
    });
    expect(parsed.show).toEqual([{ kind: "entity", id: "e-1" }]);
  });

  it("did: one line, trimmed, at most 200 characters", () => {
    expect(AskSchema.parse({ mode: "confirm", did: "  Made it.  " }).did).toBe(
      "Made it."
    );
    expect(
      AskSchema.safeParse({
        mode: "confirm",
        did: "x".repeat(ASK_LIMITS.didMaxChars + 1),
      }).success
    ).toBe(false);
    expect(AskSchema.safeParse({ mode: "confirm", did: "  " }).success).toBe(
      false
    );
  });

  it("is outside the fingerprint: the read names `show`, the question is unchanged", () => {
    const question = { mode: "confirm" as const, prompt: "Readable at 34 px?" };
    const bare = askFingerprint(question);
    expect(
      askFingerprint({
        ...question,
        did: "Drew it.",
        show: [{ kind: "entity", id: "e-1" }],
      })
    ).toBe(bare);
    // As the owed read hands it to a reader: each ref named.
    expect(
      askFingerprint({
        ...question,
        did: "Drew it.",
        show: [{ kind: "entity", id: "e-1", title: "Contact sheet" }],
      } as never)
    ).toBe(bare);
  });
});

describe("askHandBack", () => {
  it("is null for an ask with no hand-back", () => {
    expect(askHandBack(null)).toBeNull();
    expect(askHandBack({})).toBeNull();
    expect(askHandBack({ did: "  " })).toBeNull();
  });

  it("reads did and show, the first ref first", () => {
    expect(askHandBack({ did: " Drew it. ", show: [ref(2), ref(1)] })).toEqual({
      did: "Drew it.",
      show: [ref(2), ref(1)],
    });
    expect(askHandBack({ show: [ref(1)] })).toEqual({
      did: null,
      show: [ref(1)],
    });
  });
});
