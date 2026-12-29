/**
 * The two sentences `update_session` / `start_session` say back when an
 * outcome was not filed (finding 45163b76). Pure; the wiring that sends them
 * is proven through the handler in `update-session-silent-drop.door.pglite.test.ts`.
 */
import { describe, it, expect } from "vitest";
import { AskSchema, ASK_MODES } from "@synap-core/types/ask";
import type { ExpectedOutput } from "@synap/playbooks";
import { unfiledOutcomeWarnings } from "../outcome-declarations.js";
import {
  expectedOutputWireSchema,
  unknownAskKeyWarnings,
} from "../update-session.js";

const slot = (over: Record<string, unknown>) =>
  ({
    kind: "access",
    label: "Rotate a",
    owner: "human",
    ...over,
  }) as ExpectedOutput;
const declared = (key: string, label = "Rotate a") => ({
  key,
  kind: "access",
  label,
  owner: "human",
});
const run = (
  d: ReturnType<typeof declared>[],
  written: ExpectedOutput[],
  before: ExpectedOutput[]
) => unfiledOutcomeWarnings(d as never, written, before);

describe("unfiledOutcomeWarnings", () => {
  it("says nothing for a live slot", () => {
    expect(run([declared("a")], [slot({ key: "a" })], [])).toEqual([]);
  });

  it("names a withdrawn key, with the reason", () => {
    expect(
      run(
        [declared("a")],
        [slot({ key: "a", retiredAt: "t", retiredReason: "withdrawn" })],
        []
      )
    ).toEqual([
      `"Rotate a": not filed — key "a" names a slot this session withdrew (withdrawn), and a withdrawn slot stays withdrawn. Declare it again under a NEW key and label.`,
    ]);
  });

  it("names the card an earlier merge folded it into", () => {
    const merged = slot({
      key: "a",
      retiredAt: "t",
      retiredReason: "merged",
      mergedInto: { sessionId: "s-1", key: "k-1" },
    });
    expect(run([declared("a")], [merged], [merged])).toEqual([
      `"Rotate a": not handed to the person again — it is merged into session s-1's "k-1", which is their one card for it.`,
    ]);
    // A merge made by THIS call is said elsewhere (`mergedIntoOpenAskMessage`).
    expect(run([declared("a")], [merged], [slot({ key: "a" })])).toEqual([]);
  });

  it("says a declared outcome no slot carries was not filed", () => {
    expect(run([declared("z", "Other")], [slot({ key: "a" })], [])).toEqual([
      `"Other": not filed — no slot of this session carries it after this call. Nothing was written for it.`,
    ]);
  });

  it("a live slot of the label wins over a withdrawn namesake that comes first", () => {
    const written = [
      slot({ key: "a", retiredAt: "t", retiredReason: "withdrawn" }),
      slot({ key: "a2" }),
    ];
    expect(run([declared("a3")], written, written)).toEqual([]);
  });

  it("does not judge a fact (a criterion has no slot)", () => {
    expect(run([{ ...declared("f"), kind: "fact" } as never], [], [])).toEqual(
      []
    );
  });
});

describe("unknownAskKeyWarnings", () => {
  it("a choice's question is read, and stays on the slot every ask door files", () => {
    const item = {
      kind: "output",
      label: "Brumelle decision",
      owner: "human" as const,
      blockedReason: "decision" as const,
      ask: {
        mode: "choose" as const,
        prompt: "Pursue, nurture or drop Brumelle?",
        options: [{ label: "Pursue" }, { label: "Drop" }],
      },
    };
    expect(unknownAskKeyWarnings(item)).toEqual([]);
    // One schema for start, update_session and ask_person.
    expect(expectedOutputWireSchema.parse(item).ask).toMatchObject({
      prompt: "Pursue, nurture or drop Brumelle?",
    });
  });

  it("a mode that takes no question still says so", () => {
    expect(
      unknownAskKeyWarnings({ label: "x", ask: { mode: "act", prompt: "?" } })
    ).toHaveLength(1);
  });

  it("names a misspelt field without the 'belongs on the outcome' hint", () => {
    expect(
      unknownAskKeyWarnings({ label: "x", ask: { mode: "act", stepz: [] } })
    ).toEqual([
      '"x": ask.stepz is not an ask field and was not read (`stepz`).',
    ]);
  });
  it("is silent on a clean ask, a missing ask and an unknown mode", () => {
    expect(
      unknownAskKeyWarnings({ label: "x", ask: { mode: "act", steps: [] } })
    ).toEqual([]);
    expect(unknownAskKeyWarnings({ label: "x" })).toEqual([]);
    expect(
      unknownAskKeyWarnings({ label: "x", ask: { mode: "zzz", q: 1 } })
    ).toEqual([]);
  });
});

describe("unknownAskKeyWarnings is not vacuous", () => {
  // `if (!arm) return []` turns a schema refactor into silent "no warnings":
  // every mode the schema declares must resolve to an arm, so a stray key in
  // it is named.
  it.each([...ASK_MODES])(
    "mode %s yields an arm and names a stray key",
    (mode) => {
      expect(
        unknownAskKeyWarnings({ label: "x", ask: { mode, zzStray: 1 } })
      ).toEqual([
        '"x": ask.zzStray is not an ask field and was not read (`zzStray`).',
      ]);
    }
  );

  it("the modes the schema declares are exactly ASK_MODES, none missing", () => {
    const arms = (
      AskSchema as unknown as {
        options?: Array<{ shape: { mode: { value?: unknown } } }>;
      }
    ).options;
    expect(arms?.length).toBeGreaterThan(3);
    expect(arms!.map((o) => o.shape.mode.value).sort()).toEqual(
      [...ASK_MODES].sort()
    );
  });
});
